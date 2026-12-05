import type { BrowserContext } from "@playwright/test";

function utcHour(value: string) {
  const millis = Date.parse(`${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T${value.slice(8)}:00:00Z`);
  return Number.isFinite(millis) && new Date(millis).toISOString().slice(0, 13).replace(/[-T]/g, "") === value
    ? millis : NaN;
}

/** Candidate artifacts are served without an API. Only declared same-origin feeds get fixtures. */
export async function guardStaticApi(context: BrowserContext, {
  unexpected = (url: string): void => { throw new Error("Unexpected Legacy request: " + url); },
  notamStatus = 200,
} = {}) {
  const release = await context.request.get("/release.json");
  if (!release.ok() && release.status() !== 404) throw new Error("Cannot read release configuration");
  const configuration = release.ok() ? (await release.json()).configuration ?? {} : {};
  const origin = new URL(release.url()).origin;
  await context.route(url => url.pathname.startsWith("/api/"), async route => {
    const request = route.request();
    const url = new URL(request.url());
    const fir = url.pathname === "/api/notam/fir/RJJJ.json";
    const enabled = (/^\/api\/notam\/airports\/[A-Z]{4}\.json$/.test(url.pathname)
      && configuration.VITE_NOTAM_AIRPORTS === "1")
      || (fir && configuration.VITE_NOTAM_FIR === "1");
    if (url.origin !== origin || request.method() !== "GET" || !enabled
      || (url.search !== "" && !/^\?from=\d{10}&to=\d{10}$/.test(url.search))) {
      try { unexpected(url.href); } finally { await route.abort(); }
      return;
    }
    const now = Date.now();
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const start = from ? utcHour(from) : now;
    const end = to ? utcHour(to) : now + 24 * 3600_000;
    const duration = end - start;
    if (!(duration > 0 && duration <= 48 * 3600_000)) {
      await route.fulfill({ status: 404, json: { status: "failed" } });
      return;
    }
    if (notamStatus === 503) {
      await route.fulfill({ status: 503, json: { status: "failed" } });
      return;
    }
    await route.fulfill({ json: {
      version: 1, status: fir ? "partial" : "complete", notices: [],
      retrievedAtUtc: new Date(now).toISOString(),
      expiresAtUtc: new Date(now + (fir ? 30 : 15) * 60_000).toISOString(),
      coverage: { fromUtc: new Date(start).toISOString(), toUtc: new Date(end).toISOString() },
    } });
  });
}
