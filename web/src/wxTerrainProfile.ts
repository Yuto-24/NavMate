import geographiclib from "geographiclib-geodesic";
import { projectTerrainCoordinate, TILE_SIZE, type LonLat, type TileInput } from "./terrain";
import { demSource as sharedSource, type GsiDemSource } from "./terrainTransport";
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

export async function readWxTiles<T extends { x: number; y: number }>(
  remaining: T[], signal: AbortSignal, consume: (tile: T, dem: TileInput) => void,
  demSource: Pick<GsiDemSource, "tile"> = sharedSource,
) {
  await Promise.all(Array.from({ length: Math.min(6, remaining.length) }, async () => {
    while (remaining.length && !signal.aborted) {
      const tile = remaining.shift()!;
      const dem = await demSource.tile(tile.x, tile.y, signal, "low");
      if (!signal.aborted) consume(tile, dem);
    }
  }));
}

interface GroundTile {
  x: number; y: number;
  values: Map<number, number | null | undefined>;
}

// Only retain the sampled pixels on the current route. A changed pixel within
// the same tile still needs the DEM, even if another pixel was already read.
export class WxGround {
  onChange?: () => void;
  private readonly tiles = new Map<string, GroundTile>();
  private points: { tile: GroundTile; pixel: number; fraction: number }[] = [];

  setSamples(samples: Sample[]) {
    const previous = new Map(this.tiles);
    this.tiles.clear();
    this.points = samples.map(({ coordinate, fraction }) => {
      const [x, y] = projectTerrainCoordinate(coordinate).map(Math.floor) as [number, number];
      const tx = Math.floor(x / TILE_SIZE), ty = Math.floor(y / TILE_SIZE);
      const key = `${tx}/${ty}`;
      const tile = this.tiles.get(key) ?? { x: tx, y: ty, values: new Map() };
      const pixel = (y % TILE_SIZE) * TILE_SIZE + x % TILE_SIZE;
      tile.values.set(pixel, previous.get(key)?.values.get(pixel));
      this.tiles.set(key, tile);
      return { tile, pixel, fraction };
    });
  }

  observe(key: string, dem: TileInput) {
    const tile = this.tiles.get(key);
    if (!tile) return;
    for (const pixel of tile.values.keys()) {
      const value = dem.status === "available" ? dem.elevations[pixel]
        : dem.status === "missing" ? null : undefined;
      tile.values.set(pixel, value);
    }
    this.onChange?.();
  }

  missingTiles() {
    return [...this.tiles.values()].filter(tile => [...tile.values.values()].includes(undefined));
  }

  profile(): (Ground | null)[] {
    return this.points.map(({ tile, pixel, fraction }) => {
      const metres = tile.values.get(pixel);
      return typeof metres === "number" && Number.isFinite(metres) ? { fraction, feet: metres / 0.3048 } : null;
    });
  }
}
