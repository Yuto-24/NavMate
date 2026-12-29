const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");

async function send(url, method, body, token) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = "Bearer " + token;
  const response = await fetch(url, {
    method, body: JSON.stringify(body), headers, redirect: "error",
  });
  const text = await response.text();
  return { status: response.status, bytes: Buffer.byteLength(text), data: text && JSON.parse(text) };
}
async function ok(promise) {
  const r = await promise;
  assert.equal(r.status, 200);
  return r.data;
}

async function login(auth) {
  const credentials = {
    email: randomUUID() + "@example.invalid", password: randomBytes(32).toString("hex"),
    returnSecureToken: true,
  };
  const sign = action => send(auth + "/identitytoolkit.googleapis.com/v1/accounts:" +
    action + "?key=demo", "POST", credentials);
  const created = await ok(sign("signUp"));
  const session = await ok(sign("signInWithPassword"));
  const refreshed = await ok(send(auth + "/securetoken.googleapis.com/v1/token?key=demo", "POST", {
    grant_type: "refresh_token", refresh_token: session.refreshToken,
  }));
  assert.equal(created.localId, session.localId);
  assert.equal(refreshed.user_id, created.localId);
  assert.ok(refreshed.id_token);
  return { uid: created.localId, token: refreshed.id_token };
}

module.exports = { send, ok, login };
