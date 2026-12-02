// Synthetic responses for the isolated Vite preview only. No upstream requests.
export function notamDeliveryPreview() {
  return {
    name: "navmate-notam-delivery-preview",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = /^\/api\/notam\/(?:airports\/([A-Z]{4})|fir\/(RJJJ))\.json$/.exec(req.url ?? "");
        if (req.method !== "GET" || !path) return next();
        const now = Date.now();
        const iso = (delta) => new Date(now + delta).toISOString();
        const hour = 3600000;
        const notice = (id, text, areaText) => ({
          id, text, areaText, validity: { startUtc: iso(-12 * hour), end: { kind: "fixed", utc: iso(48 * hour) } },
          location: { kind: "unresolved", reason: areaText ? "aerodrome" : "unsupported" },
        });
        const airport = path[1];
        const demo = airport ? [
          notice(`DEMO-${airport}-1`, "RWY 09/27 CLSD", airport),
          notice(`DEMO-${airport}-2`, "LIGHT TEST NEAR 315300N1312600E", airport),
        ] : [
          notice("DEMO-RJJJ-1", "AREA BOUNDED BY FLW POINTS 315000N1311000E - 315100N1312000E - 314800N1311600E", ""),
          notice("DEMO-RJJJ-2", "OBS REPORTED NEAR 315100N1311800E", ""),
        ];
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-store");
        res.end(JSON.stringify({ version: 1, status: airport ? "complete" : "partial", retrievedAtUtc: iso(0),
          expiresAtUtc: iso(0.25 * hour), coverage: { fromUtc: iso(-60_000), toUtc: iso(24 * hour) }, notices: demo }));
      });
    },
  };
}
