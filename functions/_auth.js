// Self-Managed Building. Who is asking.
//
// Supabase Auth proves an email with a link or code it sends there, and keeps the
// session. Its two tokens live in HttpOnly cookies set by /auth, so page
// scripts never see them:
//
//   smb_at   the access token, good for about an hour
//   smb_rt   the refresh token, swapped for a new pair when smb_at runs out
//
// Every request asks Supabase Auth whether the access token is still good,
// and keeps the answer for a minute. A Supabase token alone opens nothing
// in the database. The proxy signs its own short lived token naming one
// building, with mintToken(), and row level security reads that.
//
// While Cloudflare Access is still in front of the site, its login counts
// too, so nobody is locked out during the change. Remove ACCESS_AUD and
// ACCESS_TEAM_DOMAIN from the Pages project to switch that off.
//
// Environment variables, set on the Pages project:
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
//   SUPABASE_JWT_SECRET   the project's JWT secret, which signs the
//                         building token. Keep it secret.
//   SUPERADMIN_EMAILS     comma separated emails that may open /admin and
//                         any building. ADMIN_EMAILS is read when it is unset.
//   SECRETS_KEY           see _secrets.js. Without it nobody can read or
//                         save an account password.

import { checkAccess } from "./_access.js";

const MONTH = 30 * 24 * 60 * 60;
const SEEN_TTL = 60 * 1000;
const seen = new Map();        // hash of access token -> { at, email }
const refreshing = new Map();  // refresh token -> promise of a session

const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function base(env) { return String(env.SUPABASE_URL || "").replace(/\/+$/, ""); }

export function configured(env) {
  return !!(base(env) && env.SUPABASE_SERVICE_ROLE_KEY && env.SUPABASE_JWT_SECRET);
}

export function readCookies(request) {
  const out = {};
  for (const part of String(request.headers.get("Cookie") || "").split(/;\s*/)) {
    const at = part.indexOf("=");
    if (at > 0) out[part.slice(0, at)] = part.slice(at + 1);
  }
  return out;
}

function cookie(name, value, maxAge, httpOnly = true) {
  return name + "=" + value + "; Path=/; Max-Age=" + maxAge + "; Secure; SameSite=Lax" + (httpOnly ? "; HttpOnly" : "");
}
export function sessionCookies(session) {
  return [cookie("smb_at", session.access_token, MONTH), cookie("smb_rt", session.refresh_token, MONTH)];
}
export function clearCookies() {
  return [cookie("smb_at", "", 0), cookie("smb_rt", "", 0), cookie("smb_building", "", 0, false)];
}
export function buildingCookie(id) { return cookie("smb_building", id, MONTH, false); }
// The new address someone asked to change their email to, until its link comes back.
export function pendingEmailCookie(email) {
  return email ? cookie("smb_new_email", encodeURIComponent(email), 3600) : cookie("smb_new_email", "", 0);
}

/** A request to Supabase Auth. With a token it speaks for that user, without one for the service. */
export function authFetch(env, path, { method = "GET", body, token } = {}) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const headers = { apikey: key, Authorization: "Bearer " + (token || key) };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return fetch(base(env) + "/auth/v1/" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function sha(text) {
  return b64url(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

function expiry(token) {
  try {
    const part = String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return Number(JSON.parse(atob(part)).exp) || 0;
  } catch { return 0; }
}

function emailOf(user) {
  const email = String((user && user.email) || "").trim().toLowerCase();
  // An address nobody has proved is not a login.
  return email && (user.email_confirmed_at || user.confirmed_at) ? email : null;
}

async function emailForToken(env, token) {
  const key = await sha(token);
  const hit = seen.get(key);
  if (hit && Date.now() - hit.at < SEEN_TTL) return hit.email;
  const resp = await authFetch(env, "user", { token });
  if (!resp.ok) return null;
  const email = emailOf(await resp.json().catch(() => null));
  if (email) {
    if (seen.size > 5000) seen.clear();
    seen.set(key, { at: Date.now(), email });
  }
  return email;
}

function refresh(env, rt) {
  let p = refreshing.get(rt);
  if (!p) {
    // One swap per refresh token, however many requests arrive together.
    p = (async () => {
      const resp = await authFetch(env, "token?grant_type=refresh_token", { method: "POST", body: { refresh_token: rt } });
      if (!resp.ok) return null;
      const s = await resp.json().catch(() => null);
      return s && s.access_token && s.refresh_token && emailOf(s.user) ? s : null;
    })();
    refreshing.set(rt, p);
    const t = setTimeout(() => refreshing.delete(rt), 10 * 1000);
    if (t && t.unref) t.unref();
  }
  return p;
}

/**
 * Returns { email, via, setCookies }. email is null for nobody, and reason
 * then says why. setCookies holds new cookies to send back when the
 * session was refreshed, or the cookies to clear when it has ended.
 */
export async function identify(request, env) {
  const c = readCookies(request);
  const at = c.smb_at, rt = c.smb_rt;
  if (at && expiry(at) > Date.now() / 1000 + 20) {
    const email = await emailForToken(env, at);
    if (email) return { email, via: "session", setCookies: [] };
  }
  if (rt) {
    const s = await refresh(env, rt);
    if (s) return { email: emailOf(s.user), via: "session", setCookies: sessionCookies(s) };
  }
  if (env.ACCESS_AUD && env.ACCESS_TEAM_DOMAIN) {
    const access = await checkAccess(request, env);
    if (access.user && access.user.email) {
      return { email: String(access.user.email).trim().toLowerCase(), via: "access", setCookies: [] };
    }
  }
  return { email: null, via: null, setCookies: at || rt ? clearCookies().slice(0, 2) : [], reason: "Not signed in." };
}

export function forgetToken() { seen.clear(); refreshing.clear(); }

export function superadmins(env) {
  return String(env.SUPERADMIN_EMAILS || env.ADMIN_EMAILS || "").toLowerCase().split(/[\s,;]+/).filter(Boolean);
}
export function isSuperadmin(env, email) {
  return !!email && superadmins(env).includes(String(email).toLowerCase());
}

/**
 * The token the database trusts: one building, two minutes. Row level
 * security compares smb_building with each row's building_id. Pass reader,
 * a People row's id, for someone who may only read.
 */
export async function mintToken(env, buildingId, email, guest = false, reader = null) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64url(enc.encode(JSON.stringify({
    role: "authenticated", aud: "authenticated", iss: "smb-proxy",
    smb_building: buildingId, email, iat: now, exp: now + 120,
    // A superadmin who is not on the building's own board. Row level
    // security keeps the stored passwords from a guest.
    ...(guest ? { smb_guest: true } : {}),
    // Someone on People who is not on the board, named by their row
    // there. Row level security refuses every write with this mark but
    // marking their own responsibility done.
    ...(reader ? { smb_ro: true, smb_member: reader } : {}),
  })));
  const key = await crypto.subtle.importKey("raw", enc.encode(env.SUPABASE_JWT_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(head + "." + body));
  return head + "." + body + "." + b64url(sig);
}

/** A request that changes something must come from the site's own pages. */
export function sameOrigin(request) {
  const origin = request.headers.get("Origin");
  return !origin || origin === new URL(request.url).origin;
}

/** Calls a database function with the service key. Returns null when it fails. */
export async function rpc(env, name, args) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    const resp = await fetch(base(env) + "/rest/v1/rpc/" + name, {
      method: "POST",
      headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify(args || {}),
    });
    if (!resp.ok) return { error: (await resp.json().catch(() => ({}))).message || "The database refused that." };
    return { data: await resp.json() };
  } catch {
    return { error: "The database could not be reached." };
  }
}

/** Sends one email through the email function, which holds the mail keys. */
export async function sendMail(env, message) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    const resp = await fetch(base(env) + "/functions/v1/send-reminders?mail=1", {
      method: "POST",
      headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify(message),
    });
    return resp.ok;
  } catch { return false; }
}

export function json(body, status = 200, cookies = []) {
  const headers = new Headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(JSON.stringify(body), { status, headers });
}
