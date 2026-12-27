export { ShareQuota } from "./quota.mjs";

export default {
  async test(_controller, env) {
    const quota = env.QUOTA.get(env.QUOTA.newUniqueId());
    const { reads, writes, deletes, issuedBytes } = env.SHARE_BUDGET;
    if (await quota.reserve(-1, 0, 0, 0) || await quota.reserve(0, 0, 0, issuedBytes + 1) ||
        !await quota.reserve(reads, writes - 2, deletes, issuedBytes)) throw Error("reservation");
    const results = await Promise.all(Array.from({ length: 20 }, () => quota.reserve(0, 1, 0, 0)));
    if (results.filter(Boolean).length !== 2 || await quota.reserve(1, 0, 0, 0) ||
        await quota.reserve(0, 0, 1, 0) || await quota.reserve(0, 0, 0, 1)) throw Error("overrun");
  },
  async fetch(request, env) {
    if (request.method !== "POST" || request.headers.get("Content-Type") !== "application/json" ||
        request.headers.has("Origin")) return new Response(null, { status: 403 });
    const units = await request.json();
    if (!Array.isArray(units) || units.length !== 4) return new Response(null, { status: 400 });
    return Response.json(await env.QUOTA.getByName("demo-only").reserve(...units));
  },
};
