// Load the product TypeScript serializer and its shared geometry via Vite.
// Run from the repository root; output directory contains generate.py results.
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { createRequire } from "node:module";
const require = createRequire(new URL("../../../web/package.json", import.meta.url));
const { createServer } = await import(require.resolve("vite"));
const server = await createServer({ root: resolve("web"), configFile: false, server: { middlewareMode: true, ws: false } });
const { exportVerticalProfileKml } = await server.ssrLoadModule("/src/verticalProfileKml.ts");
const directory = process.argv[2];
for (const file of readdirSync(directory).filter(name => name.endsWith(".profile.json"))) {
  const profile = JSON.parse(readFileSync(resolve(directory, file), "utf8"));
  writeFileSync(resolve(directory, file.replace(".profile.json", ".kml")), exportVerticalProfileKml(profile, false).content);
}
await server.close();
