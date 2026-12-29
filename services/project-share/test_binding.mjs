const root = "projects/navmate-6b281/databases/(default)/documents";
const base = "https://firestore.googleapis.com/v1/" + root;
const key = prefix => prefix + "a".repeat(42);
const account = "account_v2_00000000-0000-4000-8000-000000000001";

const project = "00000000-0000-4000-8000-000000000002";
const createTime = "2026-12-01T00:00:00Z";
const statuses = new Map([
  [root + "/projectShares/" + key("b"), 401],
  [root + "/projectShares/" + key("c"), 403],
  [root + "/projectShares/" + key("d"), 307],
]);
const returned = [];

export default {
  async test(_controller, env) {
    for (const [prefix, expected] of [["a", 200], ["b", 503], ["c", 503], ["d", 503]]) {
      const body = JSON.stringify({ action: "check", key: key(prefix) });
      const response = await env.API.getByName("shares").fetch("https://internal/api", {
        method: "POST", body: JSON.stringify({ body, auth: null, after: "" }),
      });
      if (response.status !== expected || await response.text() !== "{}")
        throw Error("unexpected check response " + prefix + " " + response.status);
    }
    if (returned.join() !== "401,403,307") throw Error("missing provider response");
  },

  async fetch(request) {
    if (request.method !== "POST" || !request.url.startsWith(base + ":") ||
        request.headers.has("Authorization") || request.headers.has("Cookie")) {
      throw Error("unexpected binding request");
    }
    const body = await request.json();
    const action = request.url.slice(base.length);
    if (action === ":beginTransaction") return Response.json({ transaction: "demo" });
    if (body.transaction !== "demo") throw Error("unexpected transaction");
    if (action === ":rollback" || (action === ":commit" && body.writes.length === 0))
      return Response.json({});
    if (action !== ":batchGet" || body.documents.length !== 1) throw Error("unexpected action");
    const [name] = body.documents;
    if (name === root + "/googleAccounts/demo") {
      return Response.json([{ found: { name, fields: {
        schema: { integerValue: "1" }, accountId: { stringValue: account },
        state: { stringValue: "ACTIVE" },
      } } }]);
    }
    if (name === root + "/googleAccounts/demo/generations/" + account + "/projects/" + project) {
      return Response.json([{ found: { name, createTime, fields: {
        id: { stringValue: project }, schema: { integerValue: "1" }, deletion: { stringValue: "ACTIVE" },
      } } }]);
    }
    if (name === root + "/projectShares/" + key("a")) {
      return Response.json([{ found: { name, createTime, fields: {
        project: { stringValue: project },
        owner: { stringValue: "demo" }, account: { stringValue: account },
        issuedAt: { integerValue: String(Date.now()) }, deleteWithProject: { integerValue: "0" },
        expires: { nullValue: null }, lastViewed: { nullValue: null },
      } } }]);
    }
    const status = statuses.get(name);
    if (!status) throw Error("unexpected document");
    const response = status === 307 ? Response.redirect(base + ":batchGet", status)
      : new Response("private provider diagnostics", { status });
    returned.push(response.status);
    return response;
  },
};
