import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const approved = "c4aa6a1326053bf50abafe304076d941bb05ee4d917f8ca4e705afaeaa552565";
const source = readFileSync(process.argv[2]);
if (createHash("sha256").update(source).digest("hex") !== approved) {
  throw new Error("TCA GeoJSON SHA-256 mismatch");
}

const lines = JSON.parse(source).features.map(({ properties, geometry }) => {
  const { region, name } = properties;
  // The separately approved southern frequency line has no role in the source.
  const role = properties.role ?? (name === "鹿児島・宮崎 周波数分界" ? "frequency" : undefined);
  if (geometry.type !== "LineString" || !region || !role) throw new Error("Invalid TCA feature");
  return { region, role, positions: geometry.coordinates.map(([lon, lat]) => [lat, lon]) };
});

writeFileSync(new URL("../src/tcaOverview.json", import.meta.url),
  "[\n" + lines.map(line => JSON.stringify(line)).join(",\n") + "\n]\n");
