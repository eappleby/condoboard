import assert from "node:assert/strict";
import { test, before, beforeEach } from "node:test";
import { cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The Pages Functions are plain modules with no package.json of their own.
// Copy them next to one that marks them as ES modules.
const dir = mkdtempSync(join(tmpdir(), "pages-fn-"));
cpSync(fileURLToPath(new URL("../functions", import.meta.url)), dir + "/functions", { recursive: true });
writeFileSync(dir + "/package.json", '{"type":"module"}');
const proxy = await import(dir + "/functions/api/sb/[[path]].js");
const role = await import(dir + "/functions/_role.js");

const TEAM = "team.cloudflareaccess.com", AUD = "aud123";
const env = { SUPABASE_URL: "https://proj.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-key", ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };
let keys, jwk, upstream, people, rpcDown, waited;

const b64 = (buf) => Buffer.from(buf).toString("base64url");
async function token(email) {
  const head = b64(JSON.stringify({ alg: "RS256", kid: "k1" }));
  const body = b64(JSON.stringify({ aud: [AUD], iss: "https://" + TEAM, exp: Date.now() / 1000 + 600, email }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(head + "." + body));
  return head + "." + body + "." + b64(sig);
}

before(async () => {
  keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  jwk = { ...(await crypto.subtle.exportKey("jwk", keys.publicKey)), kid: "k1" };
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    if (url.endsWith("/cdn-cgi/access/certs")) return Response.json({ keys: [jwk] });
    if (url.endsWith("/rest/v1/rpc/billing_whoami") && init.headers.Authorization === "Bearer service-key" && !init.viaProxy) {
      if (rpcDown) return new Response("{}", { status: 404 });
      const email = JSON.parse(init.body).p_email;
      return Response.json(people[email] || { member_id: null, on_board: false, unit_id: null, manager_id: "m1", is_manager: false, notified_manager_id: "m1" });
    }
    upstream.push({ url, method: init.method, headers: Object.fromEntries(new Headers(init.headers)) });
    return Response.json({ ok: true });
  };
});
beforeEach(() => {
  upstream = []; rpcDown = false; waited = 0;
  role.clearRoleCache();
  people = {
    "evan@x.com": { member_id: "m1", on_board: true, unit_id: "u1", manager_id: "m1", is_manager: true, notified_manager_id: "m1" },
    "mitch@x.com": { member_id: "m2", on_board: true, unit_id: "u2", manager_id: "m1", is_manager: false, notified_manager_id: "m1" },
    "ali@x.com": { member_id: "m4", on_board: false, unit_id: "u3", manager_id: "m1", is_manager: false, notified_manager_id: "m1" },
    "tenant@x.com": { member_id: "m9", on_board: false, unit_id: null, manager_id: "m1", is_manager: false, notified_manager_id: "m1" },
  };
});

async function call(email, method, path, { headers = {}, e = env } = {}) {
  const h = new Headers(headers);
  if (email) h.set("Cf-Access-Jwt-Assertion", await token(email));
  const request = new Request("https://site.test/api/sb/" + path, { method, headers: h, body: method === "GET" ? undefined : "{}" });
  const res = await proxy.onRequest({ request, env: e, params: { path: path.split("?")[0].split("/") }, waitUntil: (p) => { waited++; return p; } });
  return [res.status, await res.text()];
}

test("no login, no access", async () => {
  assert.equal((await call(null, "GET", "rest/v1/vendors"))[0], 403);
  assert.equal(upstream.length, 0);
});

test("a board member reads everything and writes everything but billing", async () => {
  assert.equal((await call("mitch@x.com", "GET", "rest/v1/vendors?select=*"))[0], 200);
  assert.equal((await call("mitch@x.com", "POST", "rest/v1/vendors"))[0], 200);
  assert.equal((await call("mitch@x.com", "GET", "rest/v1/billing_invoices?select=*"))[0], 200);
  assert.equal((await call("mitch@x.com", "GET", "rest/v1/account_secrets"))[0], 200);
  for (const m of ["POST", "PATCH", "DELETE", "PUT"]) {
    const [status, text] = await call("mitch@x.com", m, "rest/v1/billing_plan_amounts?id=eq.1");
    assert.equal(status, 403, m);
    assert.match(text, /Only the person responsible for banking/);
  }
  assert.equal((await call("mitch@x.com", "PATCH", "rest/v1/billing_settings?id=eq.1"))[0], 403);
  assert.equal(upstream.length, 4);
  assert.equal(upstream[0].headers.authorization, "Bearer service-key");
  assert.equal(upstream[0].headers["x-372-email"], "mitch@x.com");
});

test("the banking holder changes billing", async () => {
  assert.equal((await call("evan@x.com", "PATCH", "rest/v1/billing_plan_amounts?id=eq.1"))[0], 200);
  assert.equal((await call("evan@x.com", "POST", "rest/v1/billing_invoices"))[0], 200);
});

test("nobody reaches the billing database functions, or dodges the check with an encoded path", async () => {
  assert.equal((await call("evan@x.com", "POST", "rest/v1/rpc/billing_whoami"))[0], 404);
  assert.equal((await call("evan@x.com", "POST", "rest/v1/rpc/billing_apply_increases"))[0], 404);
  assert.equal((await call("mitch@x.com", "PATCH", "rest/v1/%62illing_settings?id=eq.1"))[0], 404);
  assert.equal((await call("mitch@x.com", "PATCH", "rest/v1/billing%5Fsettings?id=eq.1"))[0], 404);
  assert.equal((await call("mitch@x.com", "GET", "rest/v1/../auth/v1/admin/users"))[0], 404);
  assert.equal(upstream.length, 0);
});

test("an owner reaches the billing function and nothing else", async () => {
  for (const p of ["rest/v1/vendors", "rest/v1/billing_invoices", "rest/v1/account_secrets", "storage/v1/object/x", "functions/v1/send-reminders"]) {
    const [status, text] = await call("ali@x.com", "GET", p);
    assert.equal(status, 403, p);
    assert.match(text, /apartment's billing only/);
  }
  assert.equal(upstream.length, 0);
  assert.equal((await call("ali@x.com", "GET", "functions/v1/billing/me"))[0], 200);
  assert.equal((await call("ali@x.com", "POST", "functions/v1/billing/pay"))[0], 200);
  assert.equal((await call("ali@x.com", "POST", "functions/v1/billing/profile"))[0], 200);
  assert.equal(upstream[0].url, "https://proj.supabase.co/functions/v1/billing/me");
  assert.equal(upstream[0].headers["x-372-email"], "ali@x.com");
  assert.equal(upstream[0].headers["x-372-admin"], undefined);
  // The cron's and Stripe's routes are not offered through the site.
  assert.equal((await call("ali@x.com", "POST", "functions/v1/billing/run"))[0], 404);
  assert.equal((await call("evan@x.com", "POST", "functions/v1/billing/webhook"))[0], 404);
  assert.equal((await call("evan@x.com", "POST", "functions/v1/billing/me/extra"))[0], 404);
});

test("a login that is nobody's is refused, and cannot claim to be someone", async () => {
  let [status, text] = await call("stranger@x.com", "GET", "rest/v1/vendors");
  assert.equal(status, 403);
  assert.match(text, /stranger@x\.com is not on the People tab/);
  assert.equal((await call("tenant@x.com", "GET", "functions/v1/billing/me"))[0], 403);
  await call("ali@x.com", "GET", "functions/v1/billing/me", { headers: { "x-372-email": "evan@x.com", "x-372-admin": "1", apikey: "mine", Authorization: "Bearer mine" } });
  assert.equal(upstream[0].headers["x-372-email"], "ali@x.com");
  assert.equal(upstream[0].headers["x-372-admin"], undefined);
  assert.equal(upstream[0].headers.apikey, "service-key");
});

test("an admin email is never locked out, but does not manage billing while someone holds banking", async () => {
  const e = { ...env, ADMIN_EMAILS: "Boss@x.com, other@x.com" };
  assert.equal((await call("boss@x.com", "GET", "rest/v1/vendors", { e }))[0], 200);
  assert.equal(upstream[0].headers["x-372-admin"], "1");
  assert.equal((await call("boss@x.com", "PATCH", "rest/v1/billing_settings?id=eq.1", { e }))[0], 403);
  role.clearRoleCache();
  people["boss@x.com"] = { member_id: null, on_board: false, unit_id: null, manager_id: null, is_manager: false, notified_manager_id: null };
  assert.equal((await call("boss@x.com", "PATCH", "rest/v1/billing_settings?id=eq.1", { e }))[0], 200);
  // The lookup itself failing, as before the migration is applied.
  role.clearRoleCache(); rpcDown = true;
  assert.equal((await call("boss@x.com", "GET", "rest/v1/vendors", { e }))[0], 200);
  const [status, text] = await call("evan@x.com", "GET", "rest/v1/vendors", { e });
  assert.equal(status, 403);
  assert.match(text, /billing migration/);
});

test("a new banking holder sets off the email to the board", async () => {
  await call("mitch@x.com", "GET", "rest/v1/vendors");
  assert.equal(waited, 0);
  role.clearRoleCache();
  people["mitch@x.com"].notified_manager_id = "m0";
  await call("mitch@x.com", "GET", "rest/v1/vendors");
  assert.equal(waited, 1);
  assert.ok(upstream.some((u) => u.url === "https://proj.supabase.co/functions/v1/billing/run?only=manager" && u.method === "POST"));
});

test("it stays shut without its settings", async () => {
  assert.equal((await call("evan@x.com", "GET", "rest/v1/vendors", { e: { ...env, SUPABASE_SERVICE_ROLE_KEY: "" } }))[0], 503);
});
