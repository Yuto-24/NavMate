import geographiclib from "geographiclib-geodesic";
import { checkPointRulerAt } from "./checkPointRuler";
import { readWxTiles, WxGround } from "./wxTerrainProfile";
import type { GsiDemSource } from "./terrainTransport";
import { projectTerrainCoordinate, scanTerrainSection, TILE_SIZE, type LonLat, type TileInput } from "./terrain";
import type { Project, VerticalProfile } from "./types";

const geodesic = geographiclib.Geodesic.WGS84;
interface Cut {
  leg: number; fraction: number; valid: boolean;
  center: { tile: string; pixel: number; metres?: number | null };
  peaks: Map<string, number | null>;
}
interface Rows { cut: Cut; ranges: number[] }

export function routeGeometry(project?: Project | null) {
  return JSON.stringify([...(project?.route_nodes ?? [])].sort((a, b) => a.sequence - b.sequence)
    .map(node => [node.longitude_deg, node.latitude_deg]));
}

// Keep only the samples needed for this route, including known gaps.
export class WxTerrainEnvelope {
  private readonly rows = new Map<string, Rows[]>();
  readonly ground = new WxGround();
  private readonly evaluated = new Set<string>();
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
        const center: LonLat = [p.lon2!, p.lat2!];
        const [x, y] = projectTerrainCoordinate(center).map(Math.floor) as [number, number];
        const cut: Cut = { leg, fraction, valid: true, peaks: new Map(), center: {
          tile: `${Math.floor(x / TILE_SIZE)}/${Math.floor(y / TILE_SIZE)}`,
          pixel: (y % TILE_SIZE) * TILE_SIZE + x % TILE_SIZE,
        } };
        this.cuts.push(cut);
        const a = this.nodes[leg]!, b = this.nodes[leg + 1]!;
        if (Math.max(Math.abs(a[1]), Math.abs(b[1])) > 50 || Math.abs(a[0] - b[0]) >= 180) {
          cut.valid = false;
          continue;
        }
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
        if (Math.abs(turn) < 1e-8) continue;
        crossSection(outgoing);
        const start = p.azi2! - Math.sign(turn) * 90;
        const n = Math.ceil(Math.abs(turn) / 5);
        const radius = (3 * 1852 + 2) / Math.cos(Math.abs(turn) * Math.PI / (360 * n));
        const arc = Array.from({ length: n + 1 }, (_, j): LonLat => {
          const a = geodesic.Direct(center[1], center[0], start + turn * j / n, radius);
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

  async fillMissing(signal: AbortSignal, source?: Pick<GsiDemSource, "tile">) {
    const needed = [...this.rows].flatMap(([key, rows]) => {
      if (this.evaluated.has(key) || !rows.some(row => row.cut.valid)) return [];
      const [x, y] = key.split("/").map(Number);
      return [{ x: x!, y: y! }];
    });
    await readWxTiles(needed, signal, (tile, dem) => this.observe(tile.x, tile.y, dem), source);
  }

  observe = (x: number, y: number, tile: TileInput) => {
    if (tile.status === "not-acquired") return;
    const key = `${x}/${y}`;
    this.ground.observe(key, tile);
    const rows = this.rows.get(key);
    if (!rows) return;
    if (tile.status === "available" || (tile.status === "missing" && tile.reason === "http-404")) {
      this.evaluated.add(key);
    } else this.evaluated.delete(key);
    let changed = false;
    for (const { cut, ranges } of rows) {
      if (cut.center.tile === key) {
        const value = tile.status === "available" ? tile.elevations[cut.center.pixel] : null;
        if (value !== cut.center.metres) changed = true;
        cut.center.metres = value;
      }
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

  profile(visual: VerticalProfile, direct = false) {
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
    return this.cuts.map(({ leg, fraction, valid, peaks, center }) => {
      const a = distances[leg]!, b = distances[leg + 1]!;
      const max = direct ? center.metres ?? NaN : Math.max(...Array.from(peaks.values(), value => value ?? NaN));
      return valid && b > a && Number.isFinite(max)
        ? { fraction: (a + (b - a) * fraction) / endpoints.at(-1)!.distance_nm, feet: max / 0.3048 } : null;
    });
  }
}
