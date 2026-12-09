import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

// Synthetic responses for the isolated Vite preview only. No upstream requests.
export function notamDeliveryPreview() {
  return {
    name: "navmate-notam-delivery-preview",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const path = /^\/api\/notam\/(?:airports\/([A-Z]{4})|fir\/(RJJJ))\.json$/.exec(url.pathname);
        if (req.method !== "GET" || !path) return next();
        const window = /^\?from=([0-9]{10})&to=([0-9]{10})$/.exec(url.search);
        if (url.search && !window) { res.writeHead(404).end(); return; }
        const isoHour = utc => `${utc.slice(0, 4)}-${utc.slice(4, 6)}-${utc.slice(6, 8)}T${utc.slice(8, 10)}:00:00.000Z`;
        const now = Date.now();
        const iso = (delta) => new Date(now + delta).toISOString();
        const hour = 3600000;
        // Reacquiring a synthetic NOTAM does not change its original B/C items.
        const validityAt = (delta) => new Date(Math.floor(now / (24 * hour)) * 24 * hour + delta).toISOString();
        const notice = (id, text, areaText) => ({
          id, text, areaText,
          source: { header: `${id} NOTAMN`, q: "RJJJ/QXXXX/IV/NBO/A/000/999/3153N13126E005",
            ...(areaText && { a: areaText }), b: validityAt(-12 * hour), c: validityAt(48 * hour) },
          validity: { startUtc: validityAt(-12 * hour), end: { kind: "fixed", utc: validityAt(48 * hour) } },
          location: { kind: "unresolved", reason: areaText ? "aerodrome" : "unsupported" },
        });
        const nearCorridor = { kind: "geographic", geometries: [{ kind: "point", at: [31.85, 131.3], radiusM: 0 }] };
        const airport = path[1];
        const demo = airport ? [
          (() => {
            const n = notice(`DEMO-${airport}-1`, "RWY 09/27 CLSD", airport);
            return { ...n, source: { ...n.source, header: `${n.id} NOTAMR A1233/26` } };
          })(),
          notice(`DEMO-${airport}-2`,
            "OBST DAY MARKING ERASED\nPSN: 315330.25N1312601.50E ELEV: 250FT AMSL", airport),
          { ...notice(`DEMO-${airport}-3`, "TWY B CLSD NEAR 315300N1312600E", airport),
            validity: { startUtc: validityAt(-12 * hour), end: { kind: "fixed", utc: validityAt(-8 * hour) } } },
        ] : [
          { ...notice("DEMO-RJJJ-1", "AREA BOUNDED BY FLW POINTS 315000N1311000E - 315100N1312000E - 314800N1311600E", ""), location: nearCorridor },
          notice("DEMO-RJJJ-WIDE", "FIR INFORMATION", ""),
          notice("DEMO-RJJJ-FAR", "PSN 3600N13800E", ""),
          { ...notice("DEMO-RJJJ-2", "OBS REPORTED NEAR 315100N1311800E", ""), location: nearCorridor },
        ];
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-store");
        res.end(JSON.stringify({ version: 1, status: airport ? "complete" : "partial", retrievedAtUtc: iso(0),
          expiresAtUtc: iso(0.25 * hour), coverage: window ? { fromUtc: isoHour(window[1]), toUtc: isoHour(window[2]) }
            : { fromUtc: iso(-24 * hour), toUtc: iso(24 * hour) }, notices: demo }));
      });
    },
  };
}

// Today’s private airport snapshots are never bundled or exposed by the ordinary dev mode.
export function notamAirportReview(snapshotDir) {
  return {
    name: "navmate-notam-airport-review",
    async configureServer(server) {
      if (server.config.server.host !== "127.0.0.1" || !snapshotDir) {
        throw new Error("Airport NOTAM review requires a snapshot directory and IPv4 loopback");
      }
      const repository = await realpath(resolve(server.config.root, ".."));
      const directory = await realpath(snapshotDir);
      const fromRepository = relative(repository, directory);
      if (!(fromRepository.startsWith(".." + sep)
        || fromRepository === ".." || isAbsolute(fromRepository))) {
        throw new Error("Airport NOTAM snapshots must be outside the repository");
      }
      const port = server.config.server.port;
      const loopbackHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith("/api/notam/")) return next();
        const match = /^\/api\/notam\/airports\/(RJFM|RJFU)\.json$/.exec(req.url);
        const fetchSite = req.headers["sec-fetch-site"];
        const origin = req.headers.origin;
        const host = req.headers.host;
        if (!match || req.method !== "GET" || !loopbackHosts.has(host)
          || (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none")
          || (origin && origin !== `http://${host}`)) {
          res.writeHead(404).end();
          return;
        }
        try {
          const requested = join(directory, match[1] + ".json");
          const file = await realpath(requested);
          if (file !== requested) { res.writeHead(404).end(); return; }
          const data = await readFile(file);
          res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "private, no-store" }).end(data);
        } catch {
          res.writeHead(404).end();
        }
      });
    },
  };
}
