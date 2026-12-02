import masks from "./seaMask2021.json" with { type: "json" };
import { DEM_ZOOM, TILE_SIZE } from "./terrain";

const world = TILE_SIZE * 2 ** DEM_ZOOM;
const byMesh = new Map(Object.entries(masks).map(([key, bits]) => [Number(key), atob(bits)]));

// A mask block includes a one-source-cell ocean margin (~100 m), wider than
// the entire z14 pixel. This also protects footprints touching block edges.
export function seaPixelClassifier(tileX: number, tileY: number) {
  const longitude = (pixelX: number) => (tileX * TILE_SIZE + pixelX + 0.5) / world * 360 - 180;
  const firstCol = Math.floor(longitude(0));
  if (firstCol > 131 || longitude(255) < 131) return () => false;
  const columns = Array.from({ length: TILE_SIZE }, (_, x) => Math.floor((longitude(x) - 131) * 200));
  const rows = Array.from({ length: TILE_SIZE }, (_, y) => {
    const mercator = Math.PI * (1 - 2 * (tileY * TILE_SIZE + y + 0.5) / world);
    const latitude = Math.atan(Math.sinh(mercator)) * 180 / Math.PI;
    const row = Math.floor(latitude * 300);
    return { bits: byMesh.get(Math.floor(row / 200) * 100 + 31), offset: (row % 200) * 200 };
  });
  return (pixel: number) => {
    const col = columns[pixel % TILE_SIZE]!;
    const { bits, offset } = rows[Math.floor(pixel / TILE_SIZE)]!;
    if (!bits || col < 0 || col >= 200) return false;
    const index = offset + col;
    return Boolean(bits.charCodeAt(Math.floor(index / 8)) & (1 << (index % 8)));
  };
}
