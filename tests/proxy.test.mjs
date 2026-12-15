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
const authFn = await import(dir + "/functions/auth/[[route]].js");
const adminFn = await import(dir + "/functions/api/admin/[[route]].js");
const inviteFn = await import(dir + "/functions/api/invite.js");
const buildingFn = await import(dir + "/functions/api/building.js");
const role = await import(dir + "/functions/_role.js");
const auth = await import(dir + "/functions/_auth.js");
const vault = await import(dir + "/functions/_secrets.js");

const TEAM = "team.cloudflareaccess.com", AUD = "aud123";
const B1 = "00000000-0000-4000-8000-0000000000b1", B2 = "00000000-0000-4000-8000-0000000000b2";
const SECRET = "jwt-secret-for-tests";
const env = { SUPABASE_URL: "https://proj.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-key", SUPABASE_JWT_SECRET: SECRET,
  SECRETS_KEY: Buffer.alloc(32, 7).toString("base64") };
const withAccess = { ...env, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };
let keys, jwk, upstream, people, buildings, rpcDown, waited, authCalls, tokens, refreshes, mails, requests, decided, stored, patched, invites, marked, mailDown, restRows, selfUpdates, moved, taken, checks, turnstileDown;

const b64 = (buf) => Buffer.from(buf).toString("base64url");
async function accessToken(email) {
  const head = b64(JSON.stringify({ alg: "RS256", kid: "k1" }));
  const body = b64(JSON.stringify({ aud: [AUD], iss: "https://" + TEAM, exp: Date.now() / 1000 + 600, email }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(head + "." + body));
  return head + "." + body + "." + b64(sig);
}
// A Supabase access token as this code sees it: only the expiry is read
// here, and Supabase Auth is asked whether the token is good.
function sessionToken(email, life = 3600) {
  const t = "h." + b64(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + life, n: Math.random() })) + ".s";
  tokens[t] = { email, email_confirmed_at: "2026-01-01" };
  return t;
}
const cookieOf = (o) => Object.entries(o).map(([k, v]) => k + "=" + v).join("; ");

before(async () => {
  keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  jwk = { ...(await crypto.subtle.exportKey("jwk", keys.publicKey)), kid: "k1" };
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    const bearer = String((init.headers && (init.headers.Authorization || (init.headers.get && init.headers.get("Authorization")))) || "").replace("Bearer ", "");
    const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
    if (url.endsWith("/cdn-cgi/access/certs")) return Response.json({ keys: [jwk] });
    if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      const f = init.body;
      checks.push({ secret: f.get("secret"), response: f.get("response"), remoteip: f.get("remoteip") });
      if (turnstileDown) return new Response("{}", { status: 502 });
      const [ok, action] = String(f.get("response")).split(":");
      return Response.json({ success: ok === "good" && f.get("secret") === "ts-secret", action: action || "" });
    }

    // ---- Supabase Auth ----
    if (url.includes("/auth/v1/")) {
      const path = url.split("/auth/v1/")[1];
      authCalls.push({ path, method: init.method || "GET", body, bearer });
      if (path === "user") return tokens[bearer] ? Response.json(tokens[bearer]) : new Response("{}", { status: 401 });
      if (path.startsWith("token?grant_type=refresh_token")) {
        const email = refreshes[body.refresh_token];
        if (!email) return new Response("{}", { status: 400 });
        return Response.json({ access_token: sessionToken(email), refresh_token: "rt-new", user: tokens[Object.keys(tokens).at(-1)] });
      }
      if (path === "verify") {
        const fresh = body.token_hash === "newhashnewhashnewhash" || (body.email === "ali.new@x.com" && body.token === "654321");
        const good = fresh || body.token_hash === "hashhashhashhashhash" || (body.email === "mitch@x.com" && body.token === "123456");
        if (!good) return new Response("{}", { status: 403 });
        const at = sessionToken(fresh ? "ali.new@x.com" : "mitch@x.com");
        return Response.json({ access_token: at, refresh_token: "rt-1", user: tokens[at] });
      }
      return Response.json({});
    }

    // ---- database functions, called with the service key ----
    const rpcName = (url.match(/\/rest\/v1\/rpc\/(smb_\w+)$/) || [])[1];
    if (rpcName && bearer === "service-key") {
      if (rpcDown) return new Response("{}", { status: 404 });
      if (rpcName === "smb_buildings_of") return Response.json(buildings[body.p_email] || []);
      if (rpcName === "smb_may_sign_in") return Response.json(!!buildings[body.p_email]);
      if (rpcName === "smb_whoami") {
        const b = { [B1]: { id: B1, name: "372 12th", billing: true, paused: false }, [B2]: { id: B2, name: "Second House", billing: false, paused: false } }[body.p_building];
        const p = (people[body.p_building] || {})[body.p_email];
        return Response.json({ building: b || null, member_id: null, name: null, on_board: false, unit_id: null,
          manager_id: "m1", is_manager: false, notified_manager_id: "m1", ...(p || {}) });
      }
      if (rpcName === "smb_request_access") { requests.push(body); return Response.json(body.p_building ? { ok: true, new: true } : { ok: false, reason: "missing" }); }
      if (rpcName === "smb_invite") {
        invites.push(body);
        if (body.p_email === "taken@x.com") return Response.json({ ok: false, reason: "exists" });
        const kind = body.p_member ? "board" : body.p_kind;
        return Response.json({ ok: true, new: !body.p_member, kind, building: "372 12th", apartment: kind === "owner" ? "5" : null,
          member: { id: body.p_member || "00000000-0000-4000-8000-00000000aaaa", name: body.p_name || "Old Hand", email: body.p_email || "old@x.com", invited_at: null } });
      }
      if (rpcName === "smb_update_self") {
        selfUpdates.push(body);
        return Response.json(body.p_name ? { ok: true, member: { id: "m4", name: body.p_name, phone: body.p_phone || null, email: body.p_email, building_id: B1 } } : { ok: false, reason: "name" });
      }
      if (rpcName === "smb_email_taken") return Response.json(taken.has(body.p_email));
      if (rpcName === "smb_change_email") { moved.push(body); return Response.json({ ok: true, rows: 1 }); }
      if (rpcName === "smb_mark_signed_in") { marked.push(body); return new Response(null, { status: 204 }); }
      if (rpcName === "smb_admin_buildings") return Response.json([{ id: B1, name: "372 12th" }]);
      if (rpcName === "smb_admin_payments") return Response.json([{ id: "p1", amount_cents: 100, building: "372 12th" }]);
      if (rpcName === "smb_admin_add_building") {
        return body.p_name ? Response.json({ id: B2, name: body.p_name }) : Response.json({ message: "The building needs a name." }, { status: 400 });
      }
      if (rpcName === "smb_admin_decide_request") {
        if (decided) return Response.json({ ok: false });
        decided = true;
        return Response.json(body.p_approve ? { ok: true, approved: true, building: { id: B2, name: "Third House" }, email: "sam@x.com", name: "Sam" } : { ok: true, approved: false });
      }
    }
    if (url.includes("/functions/v1/send-reminders?mail=1") && bearer === "service-key") {
      if (mailDown) return new Response("{}", { status: 502 });
      mails.push(body); return Response.json({ sent: 1 });
    }
    if (/\/rest\/v1\/board_members\?id=eq\./.test(url) && bearer === "service-key" && init.method === "PATCH") { patched.push({ url, body }); return new Response(null, { status: 204 }); }
    if (!restRows && /\/rest\/v1\/buildings\?id=eq\./.test(url) && bearer === "service-key" && init.method === "PATCH") {
      patched.push({ url, body });
      return Response.json([{ id: decodeURIComponent(url.split("eq.")[1]), ...body }]);
    }
    // The stored passwords, as the database holds them.
    if (url.includes("/rest/v1/account_secrets")) {
      upstream.push({ url, method: init.method, headers: Object.fromEntries(new Headers(init.headers)), body });
      if (init.method === "PATCH" && bearer === "service-key") { patched.push({ url, body }); return Response.json([]); }
      if (init.method && init.method !== "GET") return Response.json([].concat(body));
      return Response.json(stored);
    }
    if (url.includes("/rest/v1/signup_requests") && bearer === "service-key") return Response.json([{ id: "r1", building_name: "Third House", status: "pending" }]);
    if (/\/rest\/v1\/buildings\?id=eq\./.test(url) && bearer === "service-key" && init.method === "PATCH") return Response.json([{ id: B2, ...body }]);

    upstream.push({ url, method: init.method, headers: Object.fromEntries(new Headers(init.headers)), raw: init.body });
    if (restRows && url.includes("/rest/v1/")) return Response.json(restRows);
    return Response.json({ ok: true });
  };
});
beforeEach(() => {
  upstream = []; rpcDown = false; waited = 0; authCalls = []; tokens = {}; refreshes = {}; mails = []; requests = []; decided = false; stored = []; patched = []; invites = []; marked = []; mailDown = false; restRows = null; selfUpdates = []; moved = []; taken = new Set(['evan@x.com']); checks = []; turnstileDown = false;
  role.clearRoleCache(); auth.forgetToken();
  buildings = {
    "evan@x.com": [{ id: B1, name: "372 12th", paused: false }, { id: B2, name: "Second House", paused: false }],
    "mitch@x.com": [{ id: B1, name: "372 12th", paused: false }],
    "ali@x.com": [{ id: B1, name: "372 12th", paused: false }],
    "pat@x.com": [{ id: B2, name: "Second House", paused: false }],
  };
  people = {
    [B1]: {
      "evan@x.com": { member_id: "m1", on_board: true, unit_id: "u1", is_manager: true },
      "mitch@x.com": { member_id: "m2", on_board: true, unit_id: "u2" },
      "ali@x.com": { member_id: "m4", on_board: false, unit_id: "u3" },
      "tenant@x.com": { member_id: "m9", on_board: false, unit_id: null },
    },
    [B2]: { "pat@x.com": { member_id: "x1", on_board: true }, "evan@x.com": { member_id: "x2", on_board: true } },
  };
});

/** A request through the proxy as a signed in person. cookies adds to or replaces the session cookie. */
async function call(email, method, path, { headers = {}, e = env, cookies = {}, access = false, body = "{}" } = {}) {
  const h = new Headers(headers);
  const c = { ...cookies };
  if (email && access) h.set("Cf-Access-Jwt-Assertion", await accessToken(email));
  else if (email && !c.smb_at) c.smb_at = sessionToken(email);
  if (Object.keys(c).length) h.set("Cookie", cookieOf(c));
  const request = new Request("https://site.test/api/sb/" + path, { method, headers: h, body: method === "GET" ? undefined : body });
  const res = await proxy.onRequest({ request, env: e, params: { path: path.split("?")[0].split("/") }, waitUntil: (p) => { waited++; return p; } });
  return [res.status, await res.text(), res];
}
function claims(u) {
  return JSON.parse(Buffer.from(u.headers.authorization.replace("Bearer ", "").split(".")[1], "base64url").toString());
}
async function signedBy(u, secret) {
  const [h, b, s] = u.headers.authorization.replace("Bearer ", "").split(".");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, Buffer.from(s, "base64url"), new TextEncoder().encode(h + "." + b));
}

test("no login, no access", async () => {
  const [status, text] = await call(null, "GET", "rest/v1/vendors");
  assert.equal(status, 401);
  assert.match(text, /Sign in/);
  // A cookie that Supabase Auth does not know is nobody.
  assert.equal((await call(null, "GET", "rest/v1/vendors", { cookies: { smb_at: "h." + b64(JSON.stringify({ exp: Date.now() / 1000 + 600 })) + ".s" } }))[0], 401);
  assert.equal(upstream.length, 0);
});

test("the database gets a token for one building, signed with the project's secret", async () => {
  assert.equal((await call("mitch@x.com", "GET", "rest/v1/vendors?select=*"))[0], 200);
  const u = upstream[0];
  assert.equal(u.url, "https://proj.supabase.co/rest/v1/vendors?select=*");
  assert.notEqual(u.headers.authorization, "Bearer service-key", "never the service key for the database");
  const c = claims(u);
  assert.deepEqual([c.role, c.smb_building, c.email, c.aud], ["authenticated", B1, "mitch@x.com", "authenticated"]);
  assert.ok(c.exp - c.iat <= 120 && c.exp > Date.now() / 1000);
  assert.equal(await signedBy(u, SECRET), true);
  assert.equal(await signedBy(u, "another-secret"), false);
  assert.equal(u.headers.cookie, undefined);
  assert.equal(u.headers["x-smb-building"], undefined);
});

test("a person in two buildings opens one at a time, and the cookie cannot pick a building that is not theirs", async () => {
  await call("evan@x.com", "GET", "rest/v1/vendors");
  assert.equal(claims(upstream[0]).smb_building, B1, "the first one by default");
  await call("evan@x.com", "GET", "rest/v1/vendors", { cookies: { smb_building: B2 } });
  assert.equal(claims(upstream[1]).smb_building, B2);
  // Mitch is only in the first building. Asking for the second changes nothing.
  await call("mitch@x.com", "GET", "rest/v1/vendors", { cookies: { smb_building: B2 } });
  assert.equal(claims(upstream[2]).smb_building, B1);
  await call("mitch@x.com", "GET", "rest/v1/vendors", { cookies: { smb_building: "x' or 1=1" } });
  assert.equal(claims(upstream[3]).smb_building, B1);
  // Pat is only in the second, and is nobody in the first.
  await call("pat@x.com", "GET", "rest/v1/vendors", { cookies: { smb_building: B1 } });
  assert.equal(claims(upstream[4]).smb_building, B2);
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
});

test("any board member may choose who manages billing, and change nothing else with it", async () => {
  const hand = (email, body, opts = {}) => call(email, "PATCH", "rest/v1/billing_settings?id=eq.1", { body: JSON.stringify(body), ...opts });
  assert.equal((await hand("mitch@x.com", { manager_person_id: "m9" }))[0], 200);
  assert.equal(new TextDecoder().decode(upstream.at(-1).raw), '{"manager_person_id":"m9"}', "the body is passed on as sent");
  for (const body of [{ manager_person_id: null }, { manager_person_id: "" }, { manager_person_id: "m9", enabled: true }, [{ manager_person_id: "m9" }], { enabled: true }]) {
    assert.equal((await hand("mitch@x.com", body))[0], 403, JSON.stringify(body));
  }
  assert.equal((await call("mitch@x.com", "PATCH", "rest/v1/billing_plans?id=eq.1", { body: '{"manager_person_id":"m9"}' }))[0], 403, "only billing_settings");
  assert.equal((await call("mitch@x.com", "POST", "rest/v1/billing_settings", { body: '{"manager_person_id":"m9"}' }))[0], 403, "only a PATCH");
  assert.equal((await hand("ali@x.com", { manager_person_id: "m9" }))[0], 403, "not a resident");
  const e = { ...env, SUPERADMIN_EMAILS: "boss@x.com" };
  assert.equal((await hand("boss@x.com", { manager_person_id: "m9" }, { e, cookies: { smb_building: B1 } }))[0], 403, "not the platform admin");
});

test("while nobody holds banking, every board member may set billing up, but no resident", async () => {
  people[B1]["mitch@x.com"].manager_id = null;
  people[B1]["ali@x.com"].manager_id = null;
  try {
    assert.equal((await call("mitch@x.com", "PATCH", "rest/v1/billing_settings?id=eq.1"))[0], 200);
    assert.equal((await call("ali@x.com", "PATCH", "rest/v1/billing_settings?id=eq.1"))[0], 403);
  } finally {
    delete people[B1]["mitch@x.com"].manager_id;
    delete people[B1]["ali@x.com"].manager_id;
  }
});

test("the banking holder changes billing", async () => {
  assert.equal((await call("evan@x.com", "PATCH", "rest/v1/billing_plan_amounts?id=eq.1"))[0], 200);
  assert.equal((await call("evan@x.com", "POST", "rest/v1/billing_invoices"))[0], 200);
});

test("a building without billing has no billing, for anyone", async () => {
  for (const [m, p] of [["GET", "rest/v1/billing_invoices"], ["GET", "functions/v1/billing/me"], ["POST", "functions/v1/billing/pay"]]) {
    const [status, text] = await call("pat@x.com", m, p);
    assert.equal(status, 403, p);
    assert.match(text, /Billing is not switched on for Second House/);
  }
  assert.equal((await call("pat@x.com", "GET", "rest/v1/vendors"))[0], 200);
  assert.equal(upstream.length, 1);
});

test("nobody reaches a database function, or dodges the check with an encoded path", async () => {
  for (const fn of ["billing_whoami", "billing_apply_increases", "smb_whoami", "smb_admin_add_building", "anything"]) {
    assert.equal((await call("evan@x.com", "POST", "rest/v1/rpc/" + fn))[0], 404, fn);
  }
  assert.equal((await call("mitch@x.com", "PATCH", "rest/v1/%62illing_settings?id=eq.1"))[0], 404);
  assert.equal((await call("mitch@x.com", "PATCH", "rest/v1/billing%5Fsettings?id=eq.1"))[0], 404);
  assert.equal((await call("mitch@x.com", "GET", "rest/v1/../auth/v1/admin/users"))[0], 404);
  assert.equal((await call("mitch@x.com", "GET", "auth/v1/admin/users"))[0], 404);
  assert.equal(upstream.length, 0);
});

test("an owner reads the building's pages and reaches the billing function, and nothing more", async () => {
  for (const p of ["rest/v1/accounts", "rest/v1/account_secrets", "rest/v1/billing_invoices", "rest/v1/billing_units", "rest/v1/buildings",
    "rest/v1/notifications_sent", "rest/v1/", "rest/v1/vendors/x", "storage/v1/object/x", "functions/v1/send-reminders"]) {
    const [status, text] = await call("ali@x.com", "GET", p);
    assert.equal(status, 403, p);
    assert.match(text, /Only the building's board/);
  }
  assert.equal(upstream.length, 0);
  for (const t of ["board_members", "board_roles", "responsibilities", "vendors", "vendor_contacts", "links", "reminder_settings",
    "schedules", "schedule_slots", "schedule_slot_ranges", "schedule_slot_people", "fixtures"]) {
    assert.equal((await call("ali@x.com", "GET", "rest/v1/" + t + "?select=*"))[0], 200, t);
  }
  // The token says read only and names the person, and the database goes by that.
  const c = claims(upstream[0]);
  assert.deepEqual([c.role, c.smb_building, c.smb_ro, c.smb_member, c.smb_guest], ["authenticated", B1, true, "m4", undefined]);
  assert.equal(await signedBy(upstream[0], SECRET), true);
  upstream = [];
  assert.equal((await call("ali@x.com", "GET", "functions/v1/billing/me"))[0], 200);
  assert.equal((await call("ali@x.com", "POST", "functions/v1/billing/pay"))[0], 200);
  assert.equal((await call("ali@x.com", "POST", "functions/v1/billing/profile"))[0], 200);
  for (const r of ["connect", "connected", "disconnect"]) assert.equal((await call("evan@x.com", "POST", "functions/v1/billing/" + r))[0], 200);
  const u = upstream[0];
  assert.equal(u.url, "https://proj.supabase.co/functions/v1/billing/me");
  // The functions get the service key and are told who and which building.
  assert.equal(u.headers.authorization, "Bearer service-key");
  assert.deepEqual([u.headers["x-smb-email"], u.headers["x-smb-building"], u.headers["x-smb-admin"]], ["ali@x.com", B1, undefined]);
  // The cron's and Stripe's routes are not offered through the site.
  assert.equal((await call("ali@x.com", "POST", "functions/v1/billing/run"))[0], 404);
  assert.equal((await call("evan@x.com", "POST", "functions/v1/billing/webhook"))[0], 404);
  assert.equal((await call("evan@x.com", "POST", "functions/v1/billing/me/extra"))[0], 404);
});

test("a resident reads the same pages, has no billing, and changes nothing but a responsibility's done state", async () => {
  buildings["tenant@x.com"] = [{ id: B1, name: "372 12th" }];
  assert.equal((await call("tenant@x.com", "GET", "rest/v1/vendors"))[0], 200);
  assert.deepEqual([claims(upstream[0]).smb_ro, claims(upstream[0]).smb_member], [true, "m9"]);
  let [status, text] = await call("tenant@x.com", "GET", "functions/v1/billing/me");
  assert.deepEqual([status, text], [403, "This login is not tied to an apartment."]);
  for (const [method, p] of [["POST", "rest/v1/vendors"], ["PATCH", "rest/v1/vendors?id=eq.1"], ["DELETE", "rest/v1/vendors?id=eq.1"],
    ["PATCH", "rest/v1/board_members?id=eq.m9"], ["POST", "rest/v1/responsibilities"], ["DELETE", "rest/v1/responsibilities?id=eq.1"],
    ["PUT", "rest/v1/responsibilities?id=eq.1"], ["POST", "storage/v1/object/fixture-images/x.jpg"]]) {
    assert.equal((await call("tenant@x.com", method, p))[0], 403, method + " " + p);
  }
  upstream = [];
  // Marking done goes to the database, which checks whose it is and what changed.
  assert.equal((await call("tenant@x.com", "PATCH", "rest/v1/responsibilities?id=eq.t1", { body: '{"status":"done"}' }))[0], 200);
  assert.deepEqual([upstream.length, upstream[0].method, claims(upstream[0]).smb_member], [1, "PATCH", "m9"]);
  // A board member's token carries neither mark.
  upstream = [];
  await call("mitch@x.com", "GET", "rest/v1/vendors");
  assert.deepEqual([claims(upstream[0]).smb_ro, claims(upstream[0]).smb_member], [undefined, undefined]);
});

test("the secret in a mute link never reaches a resident or an owner, and cannot be searched for", async () => {
  restRows = [{ id: "t1", title: "Garden", mute_token: "secret-1" }, { id: "t2", title: "Roof", mute_token: "secret-2" }];
  let [status, text] = await call("ali@x.com", "GET", "rest/v1/responsibilities?select=*");
  assert.equal(status, 200);
  assert.deepEqual(JSON.parse(text), [{ id: "t1", title: "Garden" }, { id: "t2", title: "Roof" }]);
  [status, text] = await call("ali@x.com", "PATCH", "rest/v1/responsibilities?id=eq.t1", { body: '{"status":"done"}' });
  assert.ok(!text.includes("secret"), "nor in the row a change returns");
  restRows = [{ id: "r1", responsibilities: [{ id: "t1", mute_token: "secret-1", role: { mute_token: "secret-3" } }] }];
  [status, text] = await call("ali@x.com", "GET", "rest/v1/board_roles?select=*,responsibilities(*)");
  assert.ok(!text.includes("secret"), "nor inside another table's rows");
  for (const q of ["?mute_token=like.s*", "?order=mute_token", "?or=(mute_token.like.a*)", "?select=id&MUTE_TOKEN=eq.x",
    "?select=x:mute%5Ftoken", "?select=id,x:mute_token::text", "?select=%E0%A4%A"]) {
    assert.equal((await call("ali@x.com", "GET", "rest/v1/schedule_slot_people" + q))[0], 400, q);
  }
  // The board still gets it, since the board can see every reminder anyway.
  [status, text] = await call("mitch@x.com", "GET", "rest/v1/responsibilities?select=*");
  assert.match(text, /secret-1/);
});

test("a login that is nobody's is refused, and cannot claim to be someone", async () => {
  let [status, text] = await call("stranger@x.com", "GET", "rest/v1/vendors");
  assert.equal(status, 403);
  assert.match(text, /not on any building/);
  buildings["ghost@x.com"] = [{ id: B1, name: "372 12th" }];
  [status, text] = await call("ghost@x.com", "GET", "rest/v1/vendors");
  assert.equal(status, 403);
  assert.match(text, /ghost@x\.com is not on the People tab of 372 12th/);
  await call("ali@x.com", "GET", "functions/v1/billing/me", { headers: { "x-smb-email": "evan@x.com", "x-smb-admin": "1", "x-smb-building": B2,
    "x-372-email": "evan@x.com", apikey: "mine", Authorization: "Bearer mine" } });
  assert.deepEqual([upstream[0].headers["x-smb-email"], upstream[0].headers["x-372-email"], upstream[0].headers["x-smb-building"]], ["ali@x.com", "ali@x.com", B1]);
  assert.equal(upstream[0].headers["x-smb-admin"], undefined);
  assert.equal(upstream[0].headers.apikey, "service-key");
});

test("a superadmin opens any building, but does not manage billing while someone holds banking", async () => {
  const e = { ...env, SUPERADMIN_EMAILS: "Boss@x.com, other@x.com" };
  assert.equal((await call("boss@x.com", "GET", "rest/v1/vendors", { e }))[0], 403, "no building is open yet");
  assert.equal((await call("boss@x.com", "GET", "rest/v1/vendors", { e, cookies: { smb_building: B2 } }))[0], 200);
  assert.equal(claims(upstream[0]).smb_building, B2);
  assert.equal((await call("boss@x.com", "GET", "functions/v1/billing/me", { e, cookies: { smb_building: B1 } }))[0], 200);
  assert.equal(upstream[1].headers["x-smb-admin"], "1");
  assert.equal((await call("boss@x.com", "PATCH", "rest/v1/billing_settings?id=eq.1", { e, cookies: { smb_building: B1 } }))[0], 403);
  // ADMIN_EMAILS still counts, from before the name changed.
  assert.equal((await call("boss@x.com", "GET", "rest/v1/vendors", { e: { ...env, ADMIN_EMAILS: "boss@x.com" }, cookies: { smb_building: B1 } }))[0], 200);
  // The lookup itself failing, as before the migration is applied.
  role.clearRoleCache(); rpcDown = true;
  const [status, text] = await call("evan@x.com", "GET", "rest/v1/vendors", { e });
  assert.equal(status, 403);
  assert.match(text, /not on any building|migrations/);
});

test("a paused building is closed to its people and open to a superadmin", async () => {
  const pausedFetch = globalThis.fetch;
  people[B2]["pat@x.com"].on_board = true;
  globalThis.fetch = async (url, init) => {
    const r = await pausedFetch(url, init);
    if (String(url).endsWith("/rpc/smb_whoami")) { const j = await r.json(); if (j.building) j.building.paused = true; return Response.json(j); }
    return r;
  };
  try {
    const [status, text] = await call("pat@x.com", "GET", "rest/v1/vendors");
    assert.equal(status, 403);
    assert.match(text, /Second House is paused/);
    role.clearRoleCache();
    assert.equal((await call("boss@x.com", "GET", "rest/v1/vendors", { e: { ...env, SUPERADMIN_EMAILS: "boss@x.com" }, cookies: { smb_building: B2 } }))[0], 200);
  } finally { globalThis.fetch = pausedFetch; }
});

test("a new banking holder sets off the email to the board", async () => {
  await call("mitch@x.com", "GET", "rest/v1/vendors");
  assert.equal(waited, 0);
  role.clearRoleCache();
  people[B1]["mitch@x.com"].notified_manager_id = "m0";
  await call("mitch@x.com", "GET", "rest/v1/vendors");
  assert.equal(waited, 1);
  assert.ok(upstream.some((u) => u.url === "https://proj.supabase.co/functions/v1/billing/run?only=manager" && u.method === "POST"));
});

test("a change must come from the site's own pages", async () => {
  assert.equal((await call("mitch@x.com", "POST", "rest/v1/vendors", { headers: { Origin: "https://evil.test" } }))[0], 403);
  assert.equal((await call("mitch@x.com", "POST", "rest/v1/vendors", { headers: { Origin: "https://site.test" } }))[0], 200);
  assert.equal((await call("mitch@x.com", "GET", "rest/v1/vendors", { headers: { Origin: "https://evil.test" } }))[0], 200, "reading sends no cookie cross site anyway");
  assert.equal(upstream.length, 2);
});

test("it stays shut without its settings", async () => {
  assert.equal((await call("evan@x.com", "GET", "rest/v1/vendors", { e: { ...env, SUPABASE_SERVICE_ROLE_KEY: "" } }))[0], 503);
  assert.equal((await call("evan@x.com", "GET", "rest/v1/vendors", { e: { ...env, SUPABASE_JWT_SECRET: "" } }))[0], 503);
  assert.equal(upstream.length, 0);
});

test("an expired session is refreshed once and the new cookies are sent back", async () => {
  refreshes["rt-old"] = "mitch@x.com";
  const old = sessionToken("mitch@x.com", -10);
  const [status, , res] = await call(null, "GET", "rest/v1/vendors", { cookies: { smb_at: old, smb_rt: "rt-old" } });
  assert.equal(status, 200);
  const set = res.headers.getSetCookie();
  assert.equal(set.length, 2);
  assert.match(set[0], /^smb_at=h\..+; Path=\/; Max-Age=\d+; Secure; SameSite=Lax; HttpOnly$/);
  assert.match(set[1], /^smb_rt=rt-new; .*HttpOnly$/);
  assert.equal(authCalls.filter((c) => c.path.startsWith("token")).length, 1);
  // A refresh token Supabase Auth refuses is nobody, and the dead cookies are cleared.
  auth.forgetToken();
  const [st2, , res2] = await call(null, "GET", "rest/v1/vendors", { cookies: { smb_at: old, smb_rt: "rt-bad" } });
  assert.equal(st2, 401);
  assert.ok(res2.headers.getSetCookie().every((c) => /Max-Age=0/.test(c)));
});

test("Supabase Auth is asked about a token once a minute, not on every request", async () => {
  const at = sessionToken("mitch@x.com");
  for (let i = 0; i < 5; i++) await call(null, "GET", "rest/v1/vendors", { cookies: { smb_at: at } });
  assert.equal(authCalls.filter((c) => c.path === "user").length, 1);
  assert.equal(upstream.length, 5);
});

test("a Cloudflare Access login still counts while Access is set up, and not after", async () => {
  assert.equal((await call("mitch@x.com", "GET", "rest/v1/vendors", { access: true, e: withAccess }))[0], 200);
  assert.equal(claims(upstream[0]).email, "mitch@x.com");
  assert.equal((await call("mitch@x.com", "GET", "rest/v1/vendors", { access: true }))[0], 401, "ignored once the Access settings are removed");
});

// ---------- stored passwords ----------
test("a password is encrypted before it is stored and decrypted for the building's own board", async () => {
  const [status, text] = await call("mitch@x.com", "POST", "rest/v1/account_secrets", { body: JSON.stringify({ account_id: "a1", password: "hunter2" }) });
  assert.equal(status, 200);
  const sent = upstream[0].body;
  assert.match(sent.password, /^enc:v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
  assert.ok(!JSON.stringify(sent).includes("hunter2"), "the password itself never reaches the database");
  assert.deepEqual(JSON.parse(text), [{ account_id: "a1", password: "hunter2" }], "the board gets back what it saved");
  // The same password is stored differently each time, and an empty one is left empty.
  await call("mitch@x.com", "POST", "rest/v1/account_secrets", { body: JSON.stringify([{ account_id: "a1", password: "hunter2" }, { account_id: "a2", password: "" }, { account_id: "a3", password: null }]) });
  assert.notEqual(upstream[1].body[0].password, sent.password);
  assert.deepEqual(upstream[1].body.slice(1).map((r) => r.password), ["", null]);

  // Reading: encrypted rows come back readable, and one from before encryption still reads.
  stored = [{ account_id: "a1", password: sent.password }, { account_id: "a2", password: "older plain one" }];
  const [, read] = await call("mitch@x.com", "GET", "rest/v1/account_secrets?select=*");
  assert.deepEqual(JSON.parse(read).map((r) => r.password), ["hunter2", "older plain one"]);
  assert.equal(claims(upstream.at(-1)).smb_guest, undefined);

  // Another building's key cannot open it, and the stored form is never passed on.
  assert.equal(await vault.unseal(env, B2, sent.password), null);
  assert.equal(await vault.unseal({ ...env, SECRETS_KEY: Buffer.alloc(32, 9).toString("base64") }, B1, sent.password), null);
  const [, other] = await call("pat@x.com", "GET", "rest/v1/account_secrets?select=*");
  assert.deepEqual(JSON.parse(other).map((r) => r.password), [null, "older plain one"]);
});

test("a superadmin who opens a building never gets its passwords", async () => {
  const e = { ...env, SUPERADMIN_EMAILS: "boss@x.com, evan@x.com" };
  stored = [{ account_id: "a1", password: "older plain one" }];
  for (const m of ["GET", "POST", "PATCH", "DELETE"]) {
    const [status, text] = await call("boss@x.com", m, "rest/v1/account_secrets", { e, cookies: { smb_building: B1 } });
    assert.equal(status, 403, m);
    assert.match(text, /open only to the building's own board/);
  }
  assert.equal(upstream.length, 0);
  // Everything else is open to them, with a token the database knows is a guest's.
  assert.equal((await call("boss@x.com", "GET", "rest/v1/accounts?select=*,account_secrets(*)", { e, cookies: { smb_building: B1 } }))[0], 200);
  assert.equal(claims(upstream[0]).smb_guest, true);
  // A superadmin who is on the building's own board is not a guest there.
  assert.equal((await call("evan@x.com", "GET", "rest/v1/account_secrets", { e }))[0], 200);
  assert.equal(claims(upstream.at(-1)).smb_guest, undefined);
  const guest = await authCall("me", { method: "GET", cookies: { smb_at: sessionToken("boss@x.com"), smb_building: B1 }, e });
  assert.deepEqual([guest[1].secrets, guest[1].guest, guest[1].role.board], [false, true, true]);
  const own = await authCall("me", { method: "GET", cookies: { smb_at: sessionToken("mitch@x.com") }, e });
  assert.deepEqual([own[1].secrets, own[1].guest], [true, false]);
});

test("passwords stay shut without their key, and cannot be searched", async () => {
  const noKey = { ...env, SECRETS_KEY: "" };
  const [status, text] = await call("mitch@x.com", "GET", "rest/v1/account_secrets", { e: noKey });
  assert.equal(status, 503);
  assert.match(text, /SECRETS_KEY is missing/);
  assert.equal((await call("mitch@x.com", "POST", "rest/v1/account_secrets", { e: { ...env, SECRETS_KEY: "dG9vIHNob3J0" } }))[0], 503);
  assert.equal((await call("mitch@x.com", "GET", "rest/v1/vendors", { e: noKey }))[0], 200, "the rest of the site still works");
  assert.equal((await authCall("me", { method: "GET", cookies: { smb_at: sessionToken("mitch@x.com") }, e: noKey }))[1].secrets, false);
  assert.equal((await call("mitch@x.com", "GET", "rest/v1/account_secrets?password=eq.hunter2"))[0], 400);
  assert.equal((await call("mitch@x.com", "POST", "rest/v1/account_secrets", { body: "not json" }))[0], 400);
  assert.equal(upstream.length, 1);
});

// ---------- /auth ----------
async function authCall(route, { method = "POST", body, cookies = {}, headers = {}, e = env } = {}) {
  const h = new Headers(headers);
  if (Object.keys(cookies).length) h.set("Cookie", cookieOf(cookies));
  const request = new Request("https://site.test/auth/" + route, { method, headers: h, body: method === "GET" ? undefined : JSON.stringify(body || {}) });
  const res = await authFn.onRequest({ request, env: e, params: { route: route.split("/") } });
  return [res.status, await res.json(), res.headers.getSetCookie()];
}

test("a link is sent only to an email on a building, and the answer never says which", async () => {
  assert.deepEqual((await authCall("start", { body: { email: " Mitch@X.com " } })).slice(0, 2), [200, { ok: true }]);
  assert.deepEqual(authCalls.map((c) => [c.path, c.body.email, c.bearer]), [["admin/users", "mitch@x.com", "service-key"], ["otp", "mitch@x.com", "service-key"]]);
  assert.equal(authCalls[1].body.create_user, false);
  authCalls.length = 0;
  assert.deepEqual((await authCall("start", { body: { email: "stranger@x.com" } })).slice(0, 2), [200, { ok: true }]);
  assert.equal(authCalls.length, 0, "nothing is sent to a stranger");
  assert.equal((await authCall("start", { body: { email: "nonsense" } }))[0], 400);
  // A superadmin is on no People tab and still gets a link.
  await authCall("start", { body: { email: "boss@x.com" }, e: { ...env, SUPERADMIN_EMAILS: "boss@x.com" } });
  assert.equal(authCalls.at(-1).path, "otp");
  assert.equal((await authCall("start", { body: { email: "mitch@x.com" }, headers: { Origin: "https://evil.test" } }))[0], 403);
});

test("the code or the link signs in, with HttpOnly cookies, and only an email on a building", async () => {
  assert.equal((await authCall("verify", { body: { token_hash: "wrongwrongwrongwrong" } }))[0], 401);
  assert.equal((await authCall("verify", { body: { email: "mitch@x.com", code: "000000" } }))[0], 401);
  assert.equal((await authCall("verify", { body: { email: "mitch@x.com", code: "12" } }))[0], 400);
  let [status, body, set] = await authCall("verify", { body: { email: "Mitch@x.com", code: " 123 456 " } });
  assert.deepEqual([status, body], [200, { ok: true }]);
  assert.deepEqual(authCalls.at(-1).body, { type: "email", email: "mitch@x.com", token: "123456" });
  [status, body, set] = await authCall("verify", { body: { token_hash: "hashhashhashhashhash" } });
  assert.deepEqual([status, body], [200, { ok: true }]);
  assert.match(set[0], /^smb_at=.+HttpOnly$/);
  assert.match(set[1], /^smb_rt=rt-1; .*HttpOnly$/);
  assert.match(set[2], new RegExp("^smb_building=" + B1 + "; "));
  assert.deepEqual(authCalls.at(-1).body, { type: "email", token_hash: "hashhashhashhashhash" });
  assert.equal((await authCall("verify", { body: { token_hash: "nope<script>" } }))[0], 400);
  // A new address's link opened without the change pending signs nobody in.
  const [s2, r2, c2] = await authCall("verify", { body: { token_hash: "newhashnewhashnewhash" } });
  assert.equal(s2, 403);
  assert.match(r2.error, /not on a building/);
  assert.equal(c2.length, 0);
});

test("me says who is signed in, and signing out ends it", async () => {
  assert.equal((await authCall("me", { method: "GET" }))[0], 401);
  const at = sessionToken("evan@x.com");
  let [status, me] = await authCall("me", { method: "GET", cookies: { smb_at: at } });
  assert.equal(status, 200);
  assert.deepEqual([me.email, me.via, me.superadmin, me.buildings.length, me.building.id, me.role.board, me.role.manager, me.role.owner],
    ["evan@x.com", "session", false, 2, B1, true, true, false]);
  [status, me] = await authCall("me", { method: "GET", cookies: { smb_at: at, smb_building: B2 } });
  assert.deepEqual([me.building.name, me.building.billing, me.role.manager], ["Second House", false, false]);
  [status, me] = await authCall("me", { method: "GET", cookies: { smb_at: sessionToken("ali@x.com") } });
  assert.deepEqual([me.role.board, me.role.owner, me.role.reader, me.role.unit_id], [false, true, true, "u3"]);
  buildings["tenant@x.com"] = [{ id: B1, name: "372 12th" }];
  [status, me] = await authCall("me", { method: "GET", cookies: { smb_at: sessionToken("tenant@x.com") } });
  assert.deepEqual([me.role.board, me.role.owner, me.role.reader, me.secrets], [false, false, true, false]);
  [status, me] = await authCall("me", { method: "GET", cookies: { smb_at: sessionToken("stranger@x.com") } });
  assert.deepEqual([status, me.buildings, me.building, me.role], [200, [], null, null]);

  // Opening another building is a choice among the person's own.
  let [st, , set] = await authCall("building", { body: { id: B2 }, cookies: { smb_at: at } });
  assert.equal(st, 200);
  assert.match(set.at(-1), new RegExp("^smb_building=" + B2 + "; "));
  assert.equal((await authCall("building", { body: { id: B2 }, cookies: { smb_at: sessionToken("mitch@x.com") } }))[0], 403);
  assert.equal((await authCall("building", { body: { id: "x" }, cookies: { smb_at: at } }))[0], 400);

  [st, , set] = await authCall("logout", { cookies: { smb_at: at } });
  assert.equal(st, 200);
  assert.equal(set.length, 3);
  assert.ok(set.every((c) => /Max-Age=0/.test(c)));
  assert.deepEqual([authCalls.at(-1).path, authCalls.at(-1).bearer], ["logout?scope=local", at]);
});

test("the waitlist takes a request, tells the superadmins, and ignores a script", async () => {
  const e = { ...env, SUPERADMIN_EMAILS: "boss@x.com" };
  const form = { building: "Third House", address: "2 Oak", units: 8, name: "Sam", email: "sam@x.com", note: "<b>hi</b>" };
  assert.deepEqual((await authCall("request", { body: form, e })).slice(0, 2), [200, { ok: true }]);
  assert.equal(requests.length, 1);
  assert.deepEqual(mails[0].to, ["boss@x.com"]);
  assert.match(mails[0].html, /Third House/);
  assert.ok(!mails[0].html.includes("<b>hi</b>"), "what a stranger typed is escaped");
  assert.equal((await authCall("request", { body: { ...form, website: "http://spam" }, e }))[0], 200);
  assert.equal(requests.length, 1, "the hidden field was filled in, so nothing was saved");
  assert.equal((await authCall("request", { body: { name: "x" }, e }))[0], 400);
});

// ---------- /api/admin ----------
async function adminCall(route, email, { method = "GET", body, e = { ...env, SUPERADMIN_EMAILS: "boss@x.com" } } = {}) {
  const h = new Headers();
  if (email) h.set("Cookie", cookieOf({ smb_at: sessionToken(email) }));
  const request = new Request("https://site.test/api/admin/" + route, { method, headers: h, body: method === "GET" ? undefined : JSON.stringify(body || {}) });
  const pending = [];
  const res = await adminFn.onRequest({ request, env: e, params: { route: route.split("/") }, waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);
  return [res.status, await res.json()];
}

test("only a superadmin reaches the admin dashboard", async () => {
  assert.equal((await adminCall("overview", null))[0], 401);
  assert.equal((await adminCall("overview", "evan@x.com"))[0], 404, "a banking holder is not a superadmin");
  assert.equal((await adminCall("buildings", "evan@x.com", { method: "POST", body: { name: "X", member_email: "a@x.com" } }))[0], 404);
  const [status, o] = await adminCall("overview", "boss@x.com");
  assert.deepEqual([status, o.buildings.length, o.requests[0].building_name], [200, 1, "Third House"]);
});

test("a superadmin adds, changes and approves buildings, and the first board member is emailed", async () => {
  let [status, r] = await adminCall("buildings", "boss@x.com", { method: "POST", body: { name: "Second House", member_name: "Pat", member_email: " Pat@x.com " } });
  assert.deepEqual([status, r.building.name, r.emailed], [200, "Second House", true]);
  assert.deepEqual(mails[0].to, ["pat@x.com"]);
  assert.match(mails[0].html, /https:\/\/site\.test\/login/);
  assert.equal((await adminCall("buildings", "boss@x.com", { method: "POST", body: { name: "" } }))[0], 400);
  [status, r] = await adminCall("buildings/" + B2, "boss@x.com", { method: "PATCH", body: { paused: true, billing: "yes", id: "x" } });
  assert.deepEqual([status, r.building], [200, { id: B2, paused: true }]);
  assert.equal((await adminCall("buildings/" + B2, "boss@x.com", { method: "PATCH", body: {} }))[0], 400);
  [status, r] = await adminCall("buildings/" + B2, "boss@x.com", { method: "PATCH", body: { fee_percent: "1.5", fee_fixed_cents: 25 } });
  assert.deepEqual([status, r.building], [200, { id: B2, fee_percent: 1.5, fee_fixed_cents: 25 }]);
  assert.equal((await adminCall("buildings/" + B2, "boss@x.com", { method: "PATCH", body: { fee_percent: 30 } }))[0], 400);
  assert.equal((await adminCall("buildings/" + B2, "boss@x.com", { method: "PATCH", body: { fee_fixed_cents: 2.5 } }))[0], 400);
  assert.equal((await adminCall("buildings/nope", "boss@x.com", { method: "PATCH", body: { paused: true } }))[0], 404);
  [status, r] = await adminCall("requests/" + B1, "boss@x.com", { method: "POST", body: { approve: true } });
  assert.deepEqual([status, r.approved, r.emailed], [200, true, true]);
  assert.deepEqual(mails.at(-1).to, ["sam@x.com"]);
  assert.equal((await adminCall("requests/" + B1, "boss@x.com", { method: "POST", body: { approve: true } }))[0], 409);
});

test("opening Admin encrypts any password stored before encryption, and lists the payments", async () => {
  const sealed = await vault.seal(env, B1, "already");
  stored = [{ account_id: "a1", building_id: B1, password: "older plain one" }, { account_id: "a2", building_id: B2, password: sealed },
    { account_id: "a3", building_id: B1, password: null }];
  const [status, o] = await adminCall("overview", "boss@x.com");
  assert.equal(status, 200);
  assert.ok(!JSON.stringify(o).includes("older plain one"), "nothing of a password comes back");
  assert.equal(patched.length, 1);
  assert.match(patched[0].url, /account_id=eq\.a1&password=not\.like\.enc:v1:\*$/);
  assert.ok(!patched[0].url.includes("older"), "the password is never in an address");
  assert.equal(await vault.unseal(env, B1, patched[0].body.password), "older plain one");
  const [ps, pay] = await adminCall("payments", "boss@x.com");
  assert.deepEqual([ps, pay.payments.length], [200, 1]);
  assert.equal((await adminCall("payments", "evan@x.com"))[0], 404);
});

async function inviteCall(email, body, { e = env, origin } = {}) {
  const h = new Headers({ "Content-Type": "application/json" });
  if (email) h.set("Cookie", cookieOf({ smb_at: sessionToken(email), smb_building: B1 }));
  if (origin) h.set("Origin", origin);
  const request = new Request("https://site.test/api/invite", { method: "POST", headers: h, body: JSON.stringify(body || {}) });
  const res = await inviteFn.onRequest({ request, env: e });
  return [res.status, await res.json()];
}
const UNIT = "00000000-0000-4000-8000-0000000000c5";

test("a board member invites a board member, an owner and a resident, and each is emailed", async () => {
  let [status, r] = await inviteCall("mitch@x.com", { name: "New Hand", email: "new@x.com", kind: "board" });
  assert.deepEqual([status, r.new, r.kind, r.emailed], [200, true, "board", true]);
  assert.equal(invites[0].p_building, B1, "the building comes from the login, not from the request");
  assert.deepEqual(mails[0].to, ["new@x.com"]);
  assert.match(mails[0].html, /as a board member/);
  assert.match(mails[0].html, /https:\/\/site\.test\/login/);
  assert.match(patched[0].url, new RegExp("board_members\\?id=eq\\.[0-9a-f-]+&building_id=eq\\." + B1 + "$"));
  assert.ok(r.member.invited_at, "the date is stamped once the email has left");

  [status, r] = await inviteCall("mitch@x.com", { name: "Own Er", email: "owner@x.com", kind: "owner", unit_id: UNIT, lives_here: true });
  assert.deepEqual([status, r.kind, invites[1].p_unit, invites[1].p_lives_here], [200, "owner", UNIT, true]);
  assert.match(mails[1].html, /for Apt 5/);
  assert.equal((await inviteCall("mitch@x.com", { name: "Own Er", email: "o2@x.com", kind: "owner" }))[0], 400, "an owner needs an apartment");

  [status, r] = await inviteCall("mitch@x.com", { name: "Ten Ant", email: "t@x.com", kind: "resident", unit_id: UNIT });
  assert.deepEqual([status, r.kind, invites.at(-1).p_unit], [200, "resident", null]);
  assert.match(mails.at(-1).html, /as a resident[\s\S]*https:\/\/site\.test\/login/);
});

test("an invitation is escaped, refused for a known email, and not dated when the email fails", async () => {
  let [status, r] = await inviteCall("mitch@x.com", { name: "<b>x</b>", email: "x@x.com", kind: "board" });
  assert.equal(status, 200);
  assert.ok(!mails[0].html.includes("<b>x</b>"));
  [status, r] = await inviteCall("mitch@x.com", { name: "Dup", email: "taken@x.com", kind: "board" });
  assert.equal(status, 400);
  assert.match(r.error, /already on People/);
  mailDown = true; patched = [];
  [status, r] = await inviteCall("mitch@x.com", { member_id: "00000000-0000-4000-8000-00000000bbbb" });
  assert.deepEqual([status, r.emailed, r.new, patched.length, r.member.invited_at], [200, false, false, 0, null]);
  assert.equal(invites.at(-1).p_member, "00000000-0000-4000-8000-00000000bbbb");
});

test("only the board invites: not an owner, a stranger, another site, or someone signed out", async () => {
  const body = { name: "New Hand", email: "new@x.com", kind: "board" };
  assert.equal((await inviteCall(null, body))[0], 401);
  assert.equal((await inviteCall("ali@x.com", body))[0], 403, "an owner");
  assert.equal((await inviteCall("tenant@x.com", body))[0], 403, "a resident");
  assert.equal((await inviteCall("nobody@x.com", body))[0], 403);
  assert.equal((await inviteCall("mitch@x.com", body, { origin: "https://evil.test" }))[0], 403);
  assert.equal(invites.length, 0);
  assert.equal(mails.length, 0);
  // The superadmin looking in may, and the email is signed by the site.
  const [status] = await inviteCall("boss@x.com", body, { e: { ...env, SUPERADMIN_EMAILS: "boss@x.com" } });
  assert.equal(status, 200);
  assert.match(mails[0].html, /Self-Managed Building invited you/);
});

test("the first time a person opens their building is recorded, once it is known to be the first", async () => {
  people[B1]["mitch@x.com"].signed_in = false;
  const h = new Headers({ Cookie: cookieOf({ smb_at: sessionToken("mitch@x.com") }) });
  let res = await authFn.onRequest({ request: new Request("https://site.test/auth/me", { headers: h }), env, params: { route: ["me"] } });
  assert.equal(res.status, 200);
  assert.deepEqual(marked, [{ p_email: "mitch@x.com", p_building: B1 }]);
  assert.equal((await res.json()).role.first, true, "the site starts its tour");
  // A database from before this change says nothing, and nothing is written.
  marked = []; role.clearRoleCache();
  delete people[B1]["mitch@x.com"].signed_in;
  res = await authFn.onRequest({ request: new Request("https://site.test/auth/me", { headers: h }), env, params: { route: ["me"] } });
  assert.equal(marked.length, 0);
  assert.equal((await res.json()).role.first, false);
});

test("a person changes their own name and phone, in the building that is open", async () => {
  let [status, r] = await authCall("profile", { body: { name: " Ali B ", phone: "555" }, cookies: { smb_at: sessionToken("ali@x.com") } });
  assert.deepEqual([status, r.member], [200, { id: "m4", name: " Ali B ", phone: "555" }]);
  assert.deepEqual(selfUpdates[0], { p_email: "ali@x.com", p_building: B1, p_name: " Ali B ", p_phone: "555" }, "who and where come from the login");
  assert.equal((await authCall("profile", { body: { name: "" }, cookies: { smb_at: sessionToken("ali@x.com") } }))[0], 400);
  assert.equal((await authCall("profile", { body: { name: "X" } }))[0], 401);
  assert.equal((await authCall("profile", { body: { name: "X" }, cookies: { smb_at: sessionToken("stranger@x.com") } }))[0], 403);
});

test("a new email is proved with its code, or its link opened where the change was asked for", async () => {
  const at = sessionToken("ali@x.com");
  const as = (route, body, cookies = { smb_at: at }) => authCall(route, { body, cookies });
  assert.equal((await as("email", { email: "nope" }))[0], 400);
  assert.equal((await as("email", { email: "ali@x.com" }))[0], 400, "the same address");
  assert.match((await as("email", { email: "evan@x.com" }))[1].error, /already in use/);
  assert.equal((await as("email", { email: "ali.new@x.com" }, {}))[0], 401);
  assert.equal(authCalls.filter((c) => c.path === "otp").length, 0);
  const [s1, , c1] = await as("email", { email: " Ali.New@x.com " });
  assert.equal(s1, 200);
  assert.deepEqual(authCalls.filter((c) => c.path === "otp").map((c) => c.body), [{ email: "ali.new@x.com", create_user: false }]);
  const pending = c1.find((c) => c.startsWith("smb_new_email="));
  assert.match(pending, /^smb_new_email=ali\.new%40x\.com; .*Max-Age=3600.*HttpOnly$/);
  assert.equal(moved.length, 0, "nothing moves until the link comes back");

  // The link in another browser: the change is pending there, but nobody is signed in.
  let [status, r, set] = await as("verify", { token_hash: "newhashnewhashnewhash" }, { smb_new_email: "ali.new%40x.com" });
  assert.equal(status, 400);
  assert.match(r.error, /same browser|browser where/);
  assert.equal(moved.length, 0);
  assert.ok(set.some((c) => /^smb_new_email=; /.test(c)), "the pending change is dropped");

  [status, r, set] = await as("verify", { token_hash: "newhashnewhashnewhash" }, { smb_at: at, smb_new_email: "ali.new%40x.com" });
  assert.deepEqual([status, r.email], [200, "ali.new@x.com"]);
  assert.deepEqual(moved, [{ p_old: "ali@x.com", p_new: "ali.new@x.com" }]);
  assert.ok(set.some((c) => /^smb_at=/.test(c) && /HttpOnly/.test(c)), "the session becomes the new address's");
  assert.ok(set.some((c) => /^smb_new_email=; /.test(c)), "and nothing is left pending");
  assert.ok(authCalls.some((c) => c.path === "logout?scope=local" && c.bearer === at), "and the old one ends");
  assert.deepEqual(mails.at(-1).to, ["ali@x.com"], "the old address is told");
  // Or the code, typed in Your account.
  moved.length = 0;
  assert.equal((await as("email/verify", { email: "ali.new@x.com", code: "654321" }, {}))[0], 401);
  assert.equal((await as("email/verify", { email: "ali.new@x.com", code: "000000" }))[0], 401);
  assert.equal(moved.length, 0);
  [status, r] = await as("email/verify", { email: "ali.new@x.com", code: "654321" });
  assert.deepEqual([status, r.email], [200, "ali.new@x.com"]);
  assert.deepEqual(moved, [{ p_old: "ali@x.com", p_new: "ali.new@x.com" }]);
  // The platform admin's address is a setting, so it does not change here.
  const boss = { ...env, SUPERADMIN_EMAILS: "evan@x.com" };
  assert.equal((await authCall("email", { body: { email: "e2@x.com" }, cookies: { smb_at: sessionToken("evan@x.com") }, e: boss }))[0], 400);
});

const TS = { ...env, TURNSTILE_SITE_KEY: "ts-site", TURNSTILE_SECRET_KEY: "ts-secret" };

test("the bot check is off until both its keys are set, and a signed out page learns the site key", async () => {
  assert.deepEqual((await authCall("me", { method: "GET" }))[1], { error: "Not signed in.", turnstile: null });
  assert.deepEqual((await authCall("me", { method: "GET", e: { ...env, TURNSTILE_SITE_KEY: "ts-site" } }))[1].turnstile, null, "a site key alone does nothing");
  assert.equal((await authCall("me", { method: "GET", e: TS }))[1].turnstile, "ts-site");
  assert.equal((await authCall("start", { body: { email: "mitch@x.com" } }))[0], 200);
  assert.equal(checks.length, 0, "nothing is asked of Cloudflare while it is off");
});

test("with the check on, a link is sent only after Cloudflare passes an answer made for Sign in", async () => {
  const start = (turnstile, headers) => authCall("start", { body: { email: "mitch@x.com", turnstile }, headers, e: TS });
  for (const bad of [undefined, "", "bad:login", "good:request", "x".repeat(3000)]) {
    const [status, r] = await start(bad);
    assert.deepEqual([status, r.error], [400, "The check that you are not a bot did not pass. Try again."], String(bad).slice(0, 20));
  }
  assert.equal(authCalls.length, 0, "no code was sent");
  turnstileDown = true;
  assert.equal((await start("good:login"))[0], 400, "fails closed when Cloudflare cannot be reached");
  turnstileDown = false;
  checks = [];
  assert.equal((await start("good:login", { "CF-Connecting-IP": "203.0.113.9" }))[0], 200);
  assert.deepEqual(checks, [{ secret: "ts-secret", response: "good:login", remoteip: "203.0.113.9" }]);
  assert.deepEqual(authCalls.map((c) => c.path), ["admin/users", "otp"]);
  // A bad email is refused before Cloudflare is asked.
  checks = [];
  assert.equal((await authCall("start", { body: { email: "nope", turnstile: "good:login" }, e: TS }))[0], 400);
  assert.equal(checks.length, 0);
});

test("with the check on, Request access needs an answer made for it", async () => {
  const body = (turnstile) => ({ building: "Test House", name: "Pat Lee", email: "pat@x.com", turnstile });
  assert.equal((await authCall("request", { body: body("good:login"), e: TS }))[0], 400);
  assert.equal((await authCall("request", { body: body(undefined), e: TS }))[0], 400);
  assert.equal(requests.length, 0, "nothing reached the waitlist");
  assert.equal((await authCall("request", { body: body("good:request"), e: TS }))[0], 200);
  assert.equal(requests.length, 1);
  // The hidden field still turns a script away quietly, without asking Cloudflare.
  checks = [];
  assert.deepEqual((await authCall("request", { body: { ...body(undefined), website: "x" }, e: TS })).slice(0, 2), [200, { ok: true }]);
  assert.equal(checks.length, 0);
});

async function renameCall(email, body, { method = "POST", origin } = {}) {
  const h = new Headers({ "Content-Type": "application/json" });
  if (email) h.set("Cookie", cookieOf({ smb_at: sessionToken(email), smb_building: B1 }));
  if (origin) h.set("Origin", origin);
  const request = new Request("https://site.test/api/building", { method, headers: h, body: method === "GET" ? undefined : JSON.stringify(body || {}) });
  const res = await buildingFn.onRequest({ request, env });
  return [res.status, await res.json()];
}

test("the board renames its own building, and nobody else can", async () => {
  const [status, out] = await renameCall("mitch@x.com", { name: "  372   12th St " });
  assert.equal(status, 200);
  assert.equal(out.name, "372 12th St");
  assert.equal(patched.length, 1);
  assert.match(patched[0].url, new RegExp("/rest/v1/buildings\\?id=eq\\." + B1 + "$"));
  assert.deepEqual(patched[0].body, { name: "372 12th St" }, "only the name changes");
  assert.equal((await renameCall("mitch@x.com", { name: "   " }))[0], 400);
  assert.equal((await renameCall("ali@x.com", { name: "Mine now" }))[0], 403, "not a resident");
  assert.equal((await renameCall(null, { name: "Anyone" }))[0], 401);
  assert.equal((await renameCall("mitch@x.com", { name: "Elsewhere" }, { origin: "https://evil.test" }))[0], 403);
  assert.equal((await renameCall("mitch@x.com", {}, { method: "GET" }))[0], 404);
  assert.equal(patched.length, 1);
});
