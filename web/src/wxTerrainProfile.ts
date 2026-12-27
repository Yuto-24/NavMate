import geographiclib from "geographiclib-geodesic";
import { projectTerrainCoordinate, TILE_SIZE, type LonLat, type TileInput } from "./terrain";
import { GsiDemSource } from "./terrainTransport";
import type { Project, VerticalProfile } from "./types";

interface Sample { fraction: number; coordinate: LonLat }
interface Ground { fraction: number; feet: number }

export function wxTerrainSamples(nodes: Project["route_nodes"], profile?: VerticalProfile): Sample[] {
  const geodesic = geographiclib.Geodesic.WGS84;
  const route = profile
    ? profile.segments.flatMap(segment => segment.points)
    : [...nodes].sort((a, b) => a.sequence - b.sequence);
  const legs: { start: number; end: number; a: typeof route[number]; metres: number; azimuth: number }[] = [];
  let distance = 0;
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1]!, b = route[i]!;
    const inverse = geodesic.Inverse(a.latitude_deg, a.longitude_deg, b.latitude_deg, b.longitude_deg);
    const length = "distance_nm" in a && "distance_nm" in b
      ? b.distance_nm - a.distance_nm : (inverse.s12 ?? 0) / 1852;
    if (!(length > 0) || inverse.s12 === undefined || inverse.azi1 === undefined) continue;
    legs.push({ start: distance, end: distance + length, a, metres: inverse.s12, azimuth: inverse.azi1 });
    distance += length;
  }
  if (!distance) return [];
  const steps = Math.min(160, Math.ceil(distance));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const fraction = i / steps;
    const at = fraction * distance;
    const leg = legs.find(l => at <= l.end) ?? legs.at(-1)!;
    const p = geodesic.Direct(leg.a.latitude_deg, leg.a.longitude_deg, leg.azimuth,
      leg.metres * (at - leg.start) / (leg.end - leg.start));
    return { fraction, coordinate: [p.lon2!, p.lat2!] };
  });
}

// Route edits and recalculation can revisit the same DEM tiles within one session.
const source = new GsiDemSource((url, init) => fetch(url, { ...init, priority: "low" }));

export async function wxTerrainProfile(samples: Sample[], signal: AbortSignal,
  onTile?: (x: number, y: number, tile: TileInput) => void): Promise<(Ground | null)[]> {
  const tiles = new Map<string, { x: number; y: number; points: { index: number; pixel: number }[] }>();
  for (const [index, s] of samples.entries()) {
    const [x, y] = projectTerrainCoordinate(s.coordinate).map(Math.floor) as [number, number];
    const tx = Math.floor(x / TILE_SIZE), ty = Math.floor(y / TILE_SIZE);
    const key = `${tx}/${ty}`;
    const tile = tiles.get(key) ?? { x: tx, y: ty, points: [] };
    tile.points.push({ index, pixel: (y % TILE_SIZE) * TILE_SIZE + x % TILE_SIZE });
    tiles.set(key, tile);
  }
  const remaining = [...tiles.values()];
  const output: (Ground | null)[] = samples.map(() => null);
  await Promise.all(Array.from({ length: Math.min(6, remaining.length) }, async () => {
    while (remaining.length && !signal.aborted) {
      const tile = remaining.shift()!;
      const dem = await source.tile(tile.x, tile.y, signal);
      onTile?.(tile.x, tile.y, dem);
      if (dem.status !== "available") continue;
      for (const { index, pixel } of tile.points) {
        const elevation = dem.elevations[pixel];
        if (typeof elevation === "number" && Number.isFinite(elevation)) {
          output[index] = { fraction: samples[index]!.fraction, feet: elevation / 0.3048 };
        }
      }
    }
  }));
  return output;
}
