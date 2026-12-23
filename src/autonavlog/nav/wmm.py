from functools import lru_cache
from importlib.resources import files
from math import atan2, cos, degrees, factorial, hypot, radians, sin, sqrt


def _load_model() -> list[tuple[int, int, float, float, float, float]]:
    rows = files("autonavlog.nav").joinpath("data/WMM2025.COF").read_text().splitlines()
    model = []
    for row in rows[1:]:
        if row.startswith("9999"):
            break
        degree, order, g, h, dg, dh = row.split()
        n, m = int(degree), int(order)
        # Schmidt quasi-normalization, applied to coefficients rather than P.
        scale = sqrt((2 if m else 1) * factorial(n - m) / factorial(n + m))
        model.append(
            (n, m, float(g) * scale, float(h) * scale, float(dg) * scale, float(dh) * scale)
        )
    return model


_MODEL = _load_model()


@lru_cache(maxsize=512)
def declination(latitude: float, longitude: float, height_km: float, year: float) -> float:
    """WMM2025 east-positive magnetic declination, WGS84 geodetic coordinates."""
    lat, lon = radians(latitude), radians(longitude)
    a, b = 6378.137, 6356.752314245
    normal = hypot(a * cos(lat), b * sin(lat))
    x = (a * a / normal + height_km) * cos(lat)
    z = (b * b / normal + height_km) * sin(lat)
    phi = atan2(z, x)
    s, c = sin(phi), cos(phi)
    ratio = 6371.2 / hypot(x, z)
    dt = year - 2025
    # Associated Legendre functions without Condon-Shortley phase, and dP/dphi.
    p = [[0.0] * 13 for _ in range(13)]
    dp = [[0.0] * 13 for _ in range(13)]
    p[0][0] = 1.0
    north = east = radial = 0.0
    for n, m, g, h, dg, dh in _MODEL:
        prev, dprev = p[n - 1], dp[n - 1]
        k = 2 * n - 1
        if n == m:
            p[n][m] = k * c * prev[m - 1]
            dp[n][m] = k * (c * dprev[m - 1] - s * prev[m - 1])
        else:
            j = n + m - 1
            p[n][m] = (k * s * prev[m] - j * p[n - 2][m]) / (n - m)
            dp[n][m] = (k * (c * prev[m] + s * dprev[m]) - j * dp[n - 2][m]) / (n - m)
        g += dt * dg
        h += dt * dh
        u, v = cos(m * lon), sin(m * lon)
        weight = ratio ** (n + 2)
        field = weight * (g * u + h * v)
        radial += (n + 1) * field * p[n][m]
        north -= field * dp[n][m]
        east += weight * m * (g * v - h * u) * p[n][m] / c
    return degrees(atan2(east, north * cos(lat - phi) - radial * sin(lat - phi)))
