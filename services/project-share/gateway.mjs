export { ShareQuota } from "./quota.mjs";

const decode = part => {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) throw Error("token");
  return Uint8Array.from(atob(part.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
};
const parse = part => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decode(part)));
const reject = status => Response.json({}, { status, headers: { "Cache-Control": "no-store" } });

async function authenticate(env, authorization) {
  const [scheme, token, ...extra] = authorization.split(" ");
  if (scheme !== "Bearer" || !token || extra.length) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  const { alg, kid } = parse(header);
  if (alg !== "RS256" || typeof kid !== "string" || !kid) return null;
  const keys = await env.IDENTITY.fetch(
    "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com",
    { redirect: "manual" },
  );
  if (!keys.ok) throw Error("keys");
  const jwk = (await keys.json()).keys.find(k => k.kid === kid && k.kty === "RSA");
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  if (!await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, decode(signature),
    new TextEncoder().encode(header + "." + payload))) return null;
  const claims = parse(payload);
  const now = Date.now() / 1000;
  if (claims.iss !== "https://securetoken.google.com/" + env.PROJECT || claims.aud !== env.PROJECT ||
      typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 128 ||
      ![claims.exp, claims.iat, claims.auth_time].every(Number.isSafeInteger) ||
      claims.exp <= now || claims.iat > now || claims.auth_time > now ||
      (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > now))) return null;
  if (!env.FIREBASE_API_KEY) return null;
  const url = new URL("https://identitytoolkit.googleapis.com/v1/accounts:lookup");
  url.searchParams.set("key", env.FIREBASE_API_KEY);
  const result = await env.IDENTITY.fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, redirect: "manual",
    body: JSON.stringify({ idToken: token }),
  });
  if (!result.ok) return null;
  const { sub, auth_time, firebase } = claims;
  const subjects = firebase?.identities?.["google.com"];
  const { users } = await result.json();
  if (!Array.isArray(subjects) || !Array.isArray(users) || users.length !== 1) return null;
  const { localId, disabled, validSince, providerUserInfo } = users[0];
  if (!Array.isArray(providerUserInfo)) return null;
  return {
    claims: { sub, auth_time, firebase: {
      sign_in_provider: firebase.sign_in_provider, identities: { "google.com": subjects },
    } },
    lookup: { users: [{ localId, disabled, validSince,
      providerUserInfo: providerUserInfo.map(({ providerId, rawId }) => ({ providerId, rawId })),
    }] },
  };
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== "/project-share" || request.method !== "POST") return reject(404);
    let body, action;
    try {
      body = await request.text();
      action = JSON.parse(body)?.action;
    } catch {
      return reject(422);
    }
    let auth = null;
    const authorization = request.headers.get("Authorization");
    if (authorization && action !== "read" && action !== "check") {
      try { auth = await authenticate(env, authorization); } catch { return reject(401); }
      if (!auth) return reject(401);
    }
    try {
      const api = env.API.getByName("shares");
      const links = [];
      let after = "";
      do {
        const response = await api.fetch("https://internal/api", {
          method: "POST", body: JSON.stringify({ body, auth, after }),
        });
        if (!response.ok || !["list", "purge", "reconcile"].includes(action)) return response;
        const { items, next } = await response.json();
        if (typeof next !== "string" || (next && next <= after)) return reject(503);
        links.push(...items);
        after = next;
      } while (after);
      return Response.json(action === "list" ? links.sort((a, b) => b.issuedAt - a.issuedAt) : {},
        { headers: { "Cache-Control": "no-store" } });
    } catch {
      return reject(503);
    }
  },
};
