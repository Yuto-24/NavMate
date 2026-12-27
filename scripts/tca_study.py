from __future__ import annotations

import hashlib
import json
import sys
from math import ceil
from pathlib import Path
from zipfile import ZipFile

import numpy as np
import pymupdf
from pyproj import Geod, Proj
from scipy.optimize import brentq

GEOD = Geod(ellps="WGS84")
NM = 1852
AD2_SHA256 = "cd78ee9b415c4334e9277c22ef1a19c682e0df06407b622b99108ea41dfcd844"


def dms(number):
    return number // 10000 + (number // 100) % 100 / 60 + number % 100 / 3600


def ne(lat, lon):
    return dms(lon), dms(lat)


STATIONS = {
    "MZE": ne(315243.42, 1312614.88),
    "KGE": ne(314751.15, 1304333.97),
    "SDE": ne(380818.86, 1405517.34),
    "KUE": ne(325005.29, 1305029.45),
    "OLE": ne(325418.89, 1295504.73),
    "KTE": ne(341244.99, 1340121.33),
    "MIS": ne(404213.76, 1412251.99),
    "KCC": ne(351554.96, 1365453.73),
    "CBE": ne(345128.82, 1364811.41),
    "DGC": ne(334034.35, 1302322.66),
    "KMC": ne(362347.29, 1362415.31),
}


def polar(origin, azimuth, radius):
    return GEOD.fwd(*origin, azimuth, radius * NM)[:2]


def bearing(origin, point):
    return GEOD.inv(*origin, *point)[0] % 360


def distance(origin, point):
    return GEOD.inv(*origin, *point)[2] / NM


def hit(origin, azimuth, center, radius, lo=0, hi=10):
    return brentq(lambda r: distance(center, polar(origin, azimuth, r)) - radius, lo, hi)


def arc(origin, radius, start, end):
    return [
        polar(origin, a, radius) for a in np.linspace(start, end, ceil(abs(end - start) * 2) + 1)
    ]


def line(start, end):
    return [start, *GEOD.npts(*start, *end, 16), end]


def fan(station, rays, arcs, offset=0):
    origin = STATIONS[station]
    lines = [line(polar(origin, a - offset, r), polar(origin, a - offset, s)) for a, r, s in rays]
    return lines + [arc(origin, r, a - offset, b - offset) for r, a, b in arcs]


def kagoshima():
    m, k = STATIONS["MZE"], STATIONS["KGE"]
    miyazaki, nyuta, kagoshima_arp = ne(315238, 1312655), ne(320501, 1312705), ne(314812, 1304310)
    rays = [
        (a, hit(m, a, miyazaki, 5), r)
        for a, r in [(23, 30), (153, 30), (193, 10), (268, 20), (298, 12)]
    ]
    rays += [(343, 20, 30), (13, hit(m, 13, nyuta, 5, 12, 20), 30), (283, 10, 20), (298, 14, 20)]
    arcs = [(30, 343, 513), (20, 343, 383), (10, 153, 193), (10, 268, 283), (20, 268, 298)]
    for radius in (12, 14):
        end = brentq(lambda a, r=radius: distance(nyuta, polar(m, a, r)) - 5, 300, 355)
        arcs.append((radius, 298, end))
    return fan("MZE", rays, arcs) + fan(
        "KGE",
        [
            (289, 13, 30),
            (314, 13, 25),
            (334, 13, 18),
            (359, hit(k, 359, kagoshima_arp, 5), 18),
            (181, 16, 30),
            (154, 16, 20),
            (120, 20, 30),
        ],
        [
            (13, 289, 314),
            (13, 334, 359),
            (18, 289, 359),
            (25, 289, 314),
            (30, 181, 289),
            (16, 154, 181),
            (20, 120, 154),
        ],
    )


def sendai(offset):
    s = STATIONS["SDE"]
    pivot = polar(s, 265 - offset, 11.4)
    west = polar(s, 260 - offset, 16.4)
    south = 180 - offset
    edges = [line(west, polar(s, 249 - offset, 20))]
    for direction, radius in [(180, 13.3), (200, 17)]:
        az = direction - offset
        point = polar(pivot, az, hit(pivot, az, s, radius, 0, 15))
        edges.extend([line(pivot, point), arc(s, radius, south, bearing(s, point))])

    def crossing(start, end, radius):
        az = bearing(start, end)
        return polar(start, az, hit(start, az, s, radius, 0, distance(start, end)))

    north = ne(381923, 1403955), ne(381611, 1404935)
    east = ne(381216, 1410120), ne(375555, 1414937)
    east12, east30 = (crossing(*east, r) for r in (12, 30))
    edges += [line(east12, east30), arc(s, 12, bearing(s, east12), south)]
    west30 = crossing(ne(380911, 1402751), ne(373324, 1402751), 30)
    r260 = brentq(lambda r: polar(s, 260 - offset, r)[0] - west30[0], 16.4, 30)
    edges += [
        line(west30, polar(s, 260 - offset, r260)),
        line(*[crossing(*north, r) for r in (15, 11.4)]),
        arc(s, 30, bearing(s, east30), bearing(s, west30)),
    ]
    return edges + fan(
        "SDE",
        [(220, 20, 30), (260, 15, r260), (280, 11.4, 15), (180, 12, 17)],
        [
            (11.4, 265, bearing(s, crossing(*north, 11.4)) + offset),
            (15, 260, bearing(s, crossing(*north, 15)) + offset),
            (20, 220, 249),
        ],
        offset,
    )


def hamamatsu():
    k, c = STATIONS["KCC"], STATIONS["CBE"]
    a = brentq(lambda a: distance(c, polar(k, a, 40)) - 33, 110, 150)
    join = polar(k, a, 40)
    return [
        arc(k, 40, bearing(k, ne(345851, 1373905)), a),
        arc(c, 33, bearing(c, join), bearing(c, ne(343836, 1372508))),
        line(ne(350353, 1373514), ne(345851, 1373905)),
        line(ne(343836, 1372508), ne(343846, 1374614)),
    ]


def matsushima():
    s = STATIONS["SDE"]
    curves = []
    for az, offset, lo, hi in [(7, 4, 5, 11), (113, -5.5, 0, 6)]:

        def parallel(d, az=az, offset=offset):
            lon, lat, back = GEOD.fwd(*s, az, d * NM)
            return polar((lon, lat), back - 90, offset)

        start = brentq(lambda d: distance(parallel(d), ne(381408, 1405523)) - 5, lo, hi)
        end = brentq(lambda d: distance(parallel(d), ne(382400, 1411300)) - 30, 20, 55)
        curves.append([parallel(d) for d in np.linspace(start, end, 101)])
    return curves


def candidates(magnetic):
    return {
        "RJNH": hamamatsu(),
        "RJST": matsushima(),
        "RJFK": kagoshima(),
        "RJSS": sendai(9 if magnetic else 0),
        "RJFF": fan(
            "DGC",
            [(2, 10, 30), (352, 10, 20), (67, 10, 20), (118, 10, 20), (168, 15, 30)],
            [(10, 352, 362), (15, 67, 138), (20, 352, 362), (25, 138, 168), (30, 293, 397)],
        )
        + fan(
            "KUE",
            [(187, 10, 30), (210, 10, 30), (133, 10, 14), (333, 10, 16), (293, 16, 23)],
            [(10, 133, 246), (14, 133, 187), (30, 187, 210), (16, 293, 333)],
        )
        + fan(
            "OLE",
            [(292, 15, 25), (332, 15, 25), (2, 15, 20), (128, 15, 20)],
            [(15, 92, 292), (15, 332, 382), (20, 332, 382), (25, 292, 332)],
        ),
        "RJBB": fan(
            "KTE",
            [(333, 30, 50), (3, 40, 45), (23, 35, 45)],
            [(40, 353, 383), (45, 333, 383), (50, 333, 363)],
        ),
        "RJSM": fan(
            "MIS",
            [(150, 15, 30), (160, 19, 30), (245, 15, 30)],
            [(30, 30, 245), (19, 160, 245)],
            8 if magnetic else 0,
        ),
        "RJNK": fan(
            "KMC",
            [(90, 15, 30), (155, 15, 25), (180, 15, 25), (30, 5, 30), (40, 20, 30)],
            [(15, 90, 180), (25, 155, 195), (30, 215, 450), (20, 30, 40)],
            8 if magnetic else 0,
        ),
    }


def sample(item):
    kind, *points = item
    t = np.linspace(0, 1, 101)
    if kind == "l":
        return np.linspace(*points, 101)
    if kind != "c":
        raise ValueError(kind)
    return np.column_stack(
        [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t**2, t**3]
    ) @ np.array(points)


def align(center, controls):
    projection = Proj(proj="aeqd", ellps="WGS84", lon_0=center[0], lat_0=center[1])
    xy, coords = zip(*controls, strict=True)
    x = np.array(xy) @ [1, -1j]
    y = np.array(projection(*np.array(coords).T)).T @ [1, 1j]
    u = x - x.mean()
    scale = np.vdot(u, y - y.mean()) / np.vdot(u, u)

    def transform(points, _index=None):
        z = (np.asarray(points) @ [1, -1j] - x.mean()) * scale + y.mean()
        return np.array(projection(z.real, z.imag, inverse=True)).T

    return transform


def chart(code, drawings):
    def vertex(i, j=0, end=-1):
        return drawings[i]["items"][j][end]

    if code == "RJST":
        return align(
            STATIONS["SDE"],
            [((268.56, 353.95), ne(382400, 1411300)), ((172.59, 419.05), ne(381408, 1405523))],
        ), [13, 14, 15]
    if code == "RJNH":
        return align(
            (137.6, 34.8),
            [
                ((273.86, 338.71), ne(344501, 1374211)),
                (vertex(19, 0, 1), ne(350353, 1373514)),
                (vertex(34, 0, 1), ne(343836, 1372508)),
                (vertex(34), ne(343846, 1374614)),
            ],
        ), [4, 18, 19, 34, 39]
    if code == "RJFK":
        controls = list(
            zip(
                [
                    vertex(826, 2),
                    vertex(826, 1),
                    vertex(826),
                    vertex(827, 0, 1),
                    vertex(803, 0, 1),
                    vertex(803),
                    vertex(804),
                    vertex(804, 0, 1),
                ],
                [
                    ne(314513, 1304753),
                    ne(313902, 1305204),
                    ne(313702, 1304800),
                    ne(314313, 1304349),
                    ne(315604, 1313112),
                    ne(315706, 1314352),
                    ne(315106, 1314430),
                    ne(315004, 1313158),
                ],
                strict=True,
            )
        )
        return align((131.1, 31.85), controls), [
            *range(767, 780),
            *range(787, 790),
            *range(796, 803),
            *range(805, 815),
            816,
            819,
            822,
            833,
            834,
            835,
            837,
            838,
            839,
            842,
            843,
            845,
        ]
    if code == "RJSS":
        controls = [
            ((224.34, 215.99), STATIONS["SDE"]),
            (vertex(5, 5), ne(381611, 1404935)),
            (vertex(19, 0, 1), ne(380911, 1402751)),
            (vertex(5, 7), ne(381236, 1404920)),
            (vertex(5, 8), ne(381216, 1410120)),
        ]
        return align(STATIONS["SDE"], controls), [
            4,
            5,
            6,
            7,
            8,
            10,
            12,
            13,
            14,
            17,
            29,
            30,
            31,
            77,
            78,
        ]
    if code == "RJFF":

        def local(center, arp, other, other_arp, radius):
            north = np.array(other) - center
            target = polar(arp, bearing(arp, other_arp), 5)
            return align(
                arp, [(center, arp), (center + north / np.linalg.norm(north) * radius, target)]
            )

        a, b = ne(325014, 1305119), ne(325501, 1295449)
        x, y = np.array([409.10, 427.93]), np.array([208.32, 403.25])
        kumamoto = local(x, a, y, b, 19.934)
        nagasaki = local(y, b, x, a, 22.04)
        fukuoka = align(
            STATIONS["DGC"],
            [((327.45, 239.83), ne(333504, 1302706)), ((313.45, 217.36), STATIONS["DGC"])],
        )

        def project(points, index):
            if index >= 180:
                return fukuoka(points)
            return (kumamoto if index < 50 else nagasaki)(points)

        return project, [
            *range(26, 47),
            96,
            102,
            103,
            118,
            119,
            184,
            185,
            187,
            190,
            191,
            195,
            196,
            197,
            234,
        ]
    if code == "RJBB":
        return align(
            STATIONS["KTE"],
            [((344.05, 568.22), ne(341251, 1340056)), ((210.48, 604.15), ne(344525, 1335119))],
        ), [56, 69, 70, 75, 77]
    if code == "RJSM":
        return align(
            STATIONS["MIS"],
            [((313.45, 335.73), ne(404211, 1412206)), ((336.12, 399.53), ne(403307, 1412802))],
        ), [7, 9, 10, 12, 13, 66, 69, 70]
    if code == "RJNK":
        return align(
            STATIONS["KMC"],
            [((272.31, 357.75), ne(362338, 1362427)), ((213.60, 434.42), ne(360834, 1361326))],
        ), [6, 9, 11, 12, 14]
    raise ValueError(code)


def pack(points):
    return np.asarray(points)[:, ::-1].round(8).tolist()


def references(archive):
    paths = {}
    measurements = {}
    for code, number in {
        "RJNH": 8,
        "RJST": 10,
        "RJFK": 11,
        "RJSS": 12,
        "RJFF": 24,
        "RJBB": 19,
        "RJSM": 9,
        "RJNK": 10,
    }.items():
        entry = next(f for f in archive.namelist() if f.startswith("AD2_Combine/" + code + "__"))
        with pymupdf.open(stream=archive.read(entry), filetype="pdf") as pdf:
            drawings = pdf[number - 1].get_drawings()
        transform, indices = chart(code, drawings)
        paths[code] = [
            pack(transform(sample(item)[::5], i)) for i in indices for item in drawings[i]["items"]
        ]
        if code == "RJFK":
            for station, i, j, angle in [
                ("MZE", 796, 0, 23),
                ("MZE", 806, 0, 153),
                ("KGE", 833, 0, 289),
                ("KGE", 833, 2, 314),
                ("KGE", 835, 0, 334),
                ("KGE", 834, 0, 359),
            ]:
                origin = STATIONS[station]
                segment = transform(sample(drawings[i]["items"][j]))
                errors = [
                    distance(origin, p) * NM * np.sin(np.radians(bearing(origin, p) - angle))
                    for p in segment
                ]
                measurements[f"{station}:{angle}T"] = rms(errors)
        if code == "RJST":
            for i, az, offset in [(13, 7, 4), (15, 113, -5.5)]:
                points = transform(sample(drawings[i]["items"][0]))
                origin = STATIONS["SDE"]
                measurements[f"SDE:{az}T_parallel"] = rms(
                    [
                        (distance(origin, p) * np.sin(np.radians(bearing(origin, p) - az)) - offset)
                        * NM
                        for p in points
                    ]
                )
        if code == "RJFF":
            center = transform(np.array([[324.64, 238.66]]), 197)[0]
            measurements["DGC:origin"] = round(distance(STATIONS["DGC"], center) * NM, 1)
        if code == "RJSS":
            pixel_points = [drawings[i]["items"][j][-1] for i, j in [(29, 2), (17, 4), (17, 2)]]
            pca = align(
                STATIONS["SDE"],
                [
                    ((224.34, 215.99), STATIONS["SDE"]),
                    (drawings[13]["items"][0][1], ne(381052, 1410032)),
                    (drawings[6]["items"][0][-1], ne(380918, 1411013)),
                    (drawings[10]["items"][0][1], ne(380324, 1405541)),
                ],
            )
            for label, registration in [("", transform), (":PCA", pca)]:
                points = registration(pixel_points)
                for offset in (0, 9):
                    errors = [
                        distance(p, polar(STATIONS["SDE"], a - offset, r)) * NM
                        for p, (a, r) in zip(
                            points, [(265, 11.4), (260, 16.4), (249, 20)], strict=True
                        )
                    ]
                    measurements[f"SDE:{offset}W{label}"] = rms(errors)
        for station, i, radius, parts in {
            "RJNH": [("KCC", 18, 40, [0]), ("CBE", 18, 33, [1])],
            "RJST": [],
            "RJFK": [("MZE", 769, 30, [0, 1, 2]), ("KGE", 837, 18, [0])],
            "RJSS": [("SDE", 5, 30, [0, 10]), ("SDE", 29, 13.3, [0, 1]), ("SDE", 30, 17, [0, 1])],
            "RJFF": [("DGC", 234, 30, [0, 1, 2, 3]), ("KUE", 30, 30, [2]), ("OLE", 103, 25, [2])],
            "RJBB": [("KTE", 77, 50, [10, 11])],
            "RJSM": [("MIS", 13, 30, [0, 1, 2, 3])],
            "RJNK": [("KMC", 11, 30, [6, 7, 8])],
        }[code]:
            points = transform(np.vstack([sample(drawings[i]["items"][j]) for j in parts]), i)
            measurements[f"{station}:{radius}NM"] = rms(
                [(distance(STATIONS[station], p) - radius) * NM for p in points]
            )
    return paths, measurements


def rms(errors):
    return round(float(np.sqrt(np.mean(np.square(errors)))), 1)


def generate(source):
    with source.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != AD2_SHA256:
            raise ValueError("AD2_Combine.zip SHA-256")
    if pymupdf.__version__ != "1.26.7":
        raise ValueError("PyMuPDF 1.26.7")
    with ZipFile(source) as archive:
        traces, measurements = references(archive)
    result = {
        "study": "20261224",
        "rms_m": measurements,
        "trace": traces,
        "stations": {k: p[::-1] for k, p in STATIONS.items()},
    }
    for name, magnetic in [("true", False), ("magnetic", True)]:
        result[name] = {
            k: [pack(line) for line in lines] for k, lines in candidates(magnetic).items()
        }
    return result


if __name__ == "__main__":
    print(json.dumps(generate(Path(sys.argv[1])), allow_nan=False, separators=(",", ":")))
