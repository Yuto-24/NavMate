// Bind only /api/notam/* on the NavMate hostname. No runtime secrets in web builds.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const unavailable = (status) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
    if (request.method !== "GET" || (url.search && !/^\?from=[0-9]{10}&to=[0-9]{10}$/.test(url.search))
      || !/^\/api\/notam\/(?:airports\/[A-Z]{4}|fir\/RJJJ)\.json$/.test(url.pathname)) return unavailable(404);
    if (!env.NOTAM_ORIGIN || !env.NOTAM_ORIGIN_TOKEN) return unavailable(503);
    try {
      const origin = new URL(env.NOTAM_ORIGIN);
      if (origin.protocol !== "https:" || origin.username || origin.password || origin.origin === url.origin) {
        return unavailable(503);
      }
      const response = await fetch(new URL(url.pathname + url.search, origin), {
        headers: { Authorization: `Bearer ${env.NOTAM_ORIGIN_TOKEN}` },
        redirect: "error", signal: AbortSignal.timeout(8000),
      });
      const headers = new Headers({ "Cache-Control": "private, no-store", "Content-Type": "application/json" });
      if (response.status === 202) headers.set("Retry-After", "3");
      return new Response(response.body, { status: response.status, headers });
    } catch {
      return unavailable(503);
    }
  },
};
