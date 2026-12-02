// Export actual product KML and the same snapshots with the pre-change serializer.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { resolve } from "node:path";
const directory = resolve(process.argv[2]);
const base = process.argv[3];
if (!/^[0-9a-f]{40}$/.test(base ?? "")) throw new Error("Pass the full base commit SHA");
const original = stripTypeScriptTypes(execFileSync("git", ["show", `${base}:web/src/verticalProfileKml.ts`], { encoding: "utf8" }));
const before = await import(`data:text/javascript;base64,${Buffer.from(original).toString("base64")}`);
const require = createRequire(new URL("../../../web/package.json", import.meta.url));
const { createServer } = await import(require.resolve("vite"));
const server = await createServer({ root: resolve("web"), configFile: false, server: { middlewareMode: true, ws: false } });
try {
  const { exportVerticalProfileKml } = await server.ssrLoadModule("/src/verticalProfileKml.ts");
  for (const file of readdirSync(directory).filter(name => name.endsWith(".profile.json"))) {
    const name = file.replace(".profile.json", "");
    const profile = JSON.parse(readFileSync(resolve(directory, file), "utf8"));
    for (const [suffix, exporter] of [["", exportVerticalProfileKml], [".before", before.exportVerticalProfileKml]]) {
      writeFileSync(resolve(directory, `${name}${suffix}.kml`), exporter(profile, name === "stale").content);
    }
  }
} finally {
  await server.close();
}
