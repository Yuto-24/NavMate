import geographiclib from "geographiclib-geodesic";
import { checkPointRulerAt } from "./checkPointRuler";
import { scanTerrainSection, TILE_SIZE, type LonLat, type TileInput } from "./terrain";
import type { Project, VerticalProfile } from "./types";

const geodesic = geographiclib.Geodesic.WGS84;
interface Cut {
  leg: number; fraction: number; valid: boolean;
  peaks: Map<string, number | null>;
}
interface Rows { cut: Cut; ranges: number[] }

export function routeGeometry(project?: Project | null) {
  return JSON.stringify([...(project?.route_nodes ?? [])].sort((a, b) => a.sequence - b.sequence)
    .map(node => [node.longitude_deg, node.latitude_deg]));
}

// Collect maxima while SEA and WX have the decoded tile. No tile retention or extra DEM requests.
export class WxTerrainEnvelope {
  private readonly rows = new Map<string, Rows[]>();
  private readonly cuts: Cut[] = [];
  private readonly nodes: LonLat[];
  private revision = 0;
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  version = () => this.revision;

  constructor(readonly geometry: string) {
    this.nodes = JSON.parse(geometry);
    const legs = this.nodes.slice(1).map(([lon, lat], i) => {
      const [x, y] = this.nodes[i]!;
      return geodesic.InverseLine(y, x, lat, lon);
    });
    if (legs.some(line => !(line.s13 > 0))) return;
    const spacing = Math.max(1852, legs.reduce((sum, line) => sum + line.s13, 0) / 160);
    for (const [leg, line] of legs.entries()) {
      const steps = Math.ceil(line.s13 / spacing);
      for (let i = leg ? 1 : 0; i <= steps; i++) {
        const fraction = i / steps;
        const p = line.Position(line.s13 * fraction);
        const cut: Cut = { leg, fraction, valid: true, peaks: new Map() };
        this.cuts.push(cut);
        const center: LonLat = [p.lon2!, p.lat2!];
        const crossSection = (course: number) => {
          const axis = checkPointRulerAt([center[1], center[0]], course).axis;
          const points = axis.map(([lat, lon]): LonLat => [lon, lat]);
          for (let j = 1; j < points.length; j++) this.add(cut, [points[j - 1]!, points[j]!]);
        };
        crossSection(p.azi2!);
        const next = legs[leg + 1];
        if (i !== steps || !next) continue;
        const outgoing = next.Position(0).azi2!;
        const turn = (outgoing - p.azi2! + 540) % 360 - 180;
        if (Math.abs(turn) < 1e-6) continue;
        crossSection(outgoing);
        const start = p.azi2! - Math.sign(turn) * 90;
        const n = Math.ceil(Math.abs(turn) / 2);
        const arc = Array.from({ length: n + 1 }, (_, j): LonLat => {
          const a = geodesic.Direct(center[1], center[0], start + turn * j / n, 3 * 1852);
          return [a.lon2!, a.lat2!];
        });
        this.add(cut, [center, ...arc]);
      }
    }
  }

  private add(cut: Cut, shape: LonLat[]) {
    if (shape.some(([, lat]) => Math.abs(lat) > 50) || !scanTerrainSection(shape, (left, right, y) => {
      for (let x = left; x <= right;) {
        const tx = Math.floor(x / TILE_SIZE);
        const key = `${tx}/${Math.floor(y / TILE_SIZE)}`;
        const rows = this.rows.get(key) ?? [];
        if (rows.at(-1)?.cut !== cut) {
          rows.push({ cut, ranges: [] });
          cut.peaks.set(key, null);
          this.rows.set(key, rows);
        }
        const end = Math.min(right + 1, (tx + 1) * TILE_SIZE);
        const pixel = (y % TILE_SIZE) * TILE_SIZE + x % TILE_SIZE;
        rows.at(-1)!.ranges.push(pixel, pixel + end - x);
        x = end;
      }
    })) cut.valid = false;
  }

  observe = (x: number, y: number, tile: TileInput) => {
    const key = `${x}/${y}`;
    const rows = this.rows.get(key);
    if (!rows) return;
    let changed = false;
    for (const { cut, ranges } of rows) {
      let peak = -Infinity;
      if (tile.status === "available") {
        for (let i = 0; i < ranges.length; i += 2) {
          for (let j = ranges[i]!; j < ranges[i + 1]!; j++) {
            peak = Math.max(peak, tile.elevations[j] ?? NaN);
          }
        }
      }
      const value = Number.isFinite(peak) ? peak : null;
      if (cut.peaks.get(key) === value) continue;
      const ready = !Array.from(cut.peaks.values()).includes(null);
      cut.peaks.set(key, value);
      if (ready || !Array.from(cut.peaks.values()).includes(null)) changed = true;
    }
    if (!changed) return;
    this.revision++;
    this.listeners.forEach(listener => listener());
  };

  profile(visual: VerticalProfile) {
    const endpoints = visual.segments.flatMap(s => [s.points[0]!, s.points.at(-1)!]);
    let index = 0;
    const distances = this.nodes.map(([lon, lat]) => {
      while (index < endpoints.length) {
        const point = endpoints[index++]!;
        if (Math.abs(point.latitude_deg - lat) < 1e-6 && Math.abs(point.longitude_deg - lon) < 1e-6)
          return point.distance_nm;
      }
      return NaN;
    });
    return this.cuts.map(({ leg, fraction, valid, peaks }) => {
      const a = distances[leg]!, b = distances[leg + 1]!;
      const max = Math.max(...Array.from(peaks.values(), value => value ?? NaN));
      return valid && b > a && Number.isFinite(max)
        ? { fraction: (a + (b - a) * fraction) / endpoints.at(-1)!.distance_nm, feet: max / 0.3048 } : null;
    });
  }
}
