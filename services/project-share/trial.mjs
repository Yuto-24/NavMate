import { reservedBytes } from "./quota.mjs";
export { ShareQuota } from "./quota.mjs";

export default {
  async test(_controller, env) {
    const yesterday = { day: "2000-01-01", reservedBytes: 80 };
    if (reservedBytes(undefined, 80, 100) !== 80 || reservedBytes(yesterday, 21, 100) !== null ||
        reservedBytes(yesterday, 20, 100) !== 100 || reservedBytes({}, 0, 100) !== null)
      throw Error("storage");
    const daily = env.QUOTA.get(env.QUOTA.newUniqueId());
    if (!await daily.reserve(3, 3, 0, 9_999_999)) throw Error("daily prefill");
    const last = await Promise.all(Array.from({ length: 8 }, () => daily.reserve(3, 3, 0, 1)));
    if (last.filter(Boolean).length !== 1 || await daily.reserve(3, 3, 0, 1) ||
        !await daily.reserve(4, 1, 0, 0) || !await daily.reserve(3, 1, 2, 0, 0, true) ||
        await daily.reserve(3, 3, 0, 1)) throw Error("daily capacity and revoke");

    const quota = env.QUOTA.get(env.QUOTA.newUniqueId());
    const { reads, writes, deletes, issuedBytes } = env.SHARE_BUDGET;
    if (await quota.reserve(0, 0, 0, 0, -1) || await quota.reserve(reads, 0, 0, 0, 1) ||
        await quota.reserve(-1, 0, 0, 0) || await quota.reserve(0, 0, 0, issuedBytes + 1) ||
        !await quota.reserve(reads, writes - 2, deletes, issuedBytes)) throw Error("reservation");
    const results = await Promise.all(Array.from({ length: 20 }, () => quota.reserve(0, 1, 0, 0)));
    if (results.filter(Boolean).length !== 2 || await quota.reserve(1, 0, 0, 0) ||
        await quota.reserve(0, 0, 1, 0) || await quota.reserve(0, 0, 0, 1)) throw Error("overrun");
    if (!await quota.reserve(400, 500, 500, 0, 0, true) ||
        await quota.reserve(1, 0, 0, 0, 0, true) ||
        await quota.reserve(0, 0, 0, 1, 0, true)) throw Error("maintenance");
  },
  async fetch(request, env) {
    if (request.method !== "POST" || request.headers.get("Content-Type") !== "application/json" ||
        request.headers.has("Origin")) return new Response(null, { status: 403 });
    const units = await request.json();
    if (!Array.isArray(units) || ![4, 5, 6].includes(units.length)) return new Response(null, { status: 400 });
    return Response.json(await env.QUOTA.getByName("demo-only").reserve(...units));
  },
};
