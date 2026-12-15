// Self-Managed Building. The site's only way into Supabase.
//
// The site sends its Supabase requests here instead of to supabase.co. This
// works out who is signed in and which building is open, then forwards the
// request:
//
//   /rest/v1/        with a token this function signs, naming that one
//                    building. Row level security lets it see and change
//                    that building's rows and nothing else.
//   /storage/v1/     with the service key, for a board member's uploads.
//   /functions/v1/   with the service key and headers saying who is asking
//                    and for which building.
//
// How much is reachable depends on who is signed in. See _role.js. A board
// member reaches all of it, but only the person responsible for banking may
// change a billing table, except that any board member may choose who that
// is (handsOn below). A resident or an owner, who is on People but not
// on the board, may read the tables in READER_TABLES and nothing else, and
// change nothing but the done state of a responsibility, which the database
// keeps to the ones they hold. An owner also reaches the billing function,
// which shows and charges only that owner's apartment. Billing is refused
// for a building that does not have it.
//
// It refuses everything when its environment variables are missing. Never
// let it fall open. The variables are listed in _auth.js.

import { configured, base as baseOf, mintToken, sameOrigin } from "../../_auth.js";
import { context } from "../../_role.js";
import { seal, secretsReady, unseal } from "../../_secrets.js";

const REST = /^\/rest\/v1\//;
const ALLOWED = [REST, /^\/storage\/v1\//, /^\/functions\/v1\/send-reminders$/];
// The billing function's routes for a signed in person. Its webhook and its
// hourly run are called by Stripe and the cron, never through here.
const BILLING = /^\/functions\/v1\/billing\/(me|setup|pay|confirm|autopay|forget|profile|charge|send|preview|connect|connected|disconnect)$/;
const BILLING_TABLE = /^\/rest\/v1\/billing_/;
// Account passwords. Encrypted on the way in and decrypted on the way out,
// for the building's own board alone. See _secrets.js.
const SECRETS = /^\/rest\/v1\/account_secrets$/;
// What a resident or an owner may read. Accounts, passwords, the billing
// tables, storage and the email previews are not here.
const READER_TABLES = new Set(["board_members", "board_roles", "responsibilities", "vendors", "vendor_contacts", "links",
  "reminder_settings", "schedules", "schedule_slots", "schedule_slot_ranges", "schedule_slot_people", "fixtures"]);
// Database functions are for the server side alone.
const RPC = /^\/rest\/v1\/rpc\//;

// Never forwarded: the browser's own credentials and Cloudflare's headers.
const DROP = new Set(["host", "cookie", "authorization", "apikey", "content-length", "origin", "referer",
  "x-forwarded-for", "x-forwarded-proto", "x-real-ip"]);

function text(status, body, cookies = []) {
  const headers = new Headers({ "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(body, { status, headers });
}

export async function onRequest({ request, env, params, waitUntil }) {
  if (!configured(env)) return text(503, "The proxy is not set up. See README.md, Logins.");
  const base = baseOf(env);
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const reading = request.method === "GET" || request.method === "HEAD";
  if (!reading && !sameOrigin(request)) return text(403, "That request did not come from this site.");

  const ctx = await context(request, env);
  const cookies = ctx.id.setCookies;
  if (!ctx.id.email) return text(401, "Sign in to continue.", cookies);

  const path = [].concat(params.path || []).join("/");
  if (/(^|\/)\.\.?(\/|$)|\\|%2e|%2f|%5c/i.test(path)) return text(404, "Not found.", cookies);
  const target = new URL(base + "/" + path + new URL(request.url).search);
  // An encoded path could spell a table name the checks below would miss.
  let plain = null;
  try { plain = decodeURIComponent(target.pathname); } catch { /* refused below */ }
  if (plain !== target.pathname) return text(404, "Not found.", cookies);
  const billing = BILLING.test(target.pathname);
  if (target.origin !== new URL(base).origin || !(billing || ALLOWED.some((r) => r.test(target.pathname)))) {
    return text(404, "Not found.", cookies);
  }
  if (RPC.test(target.pathname)) return text(404, "Not found.", cookies);

  const who = ctx.who;
  if (!who) return text(403, "This login is not on any building. Ask a board member to add this email.", cookies);
  if (!who.board && !who.reader) return text(403, "This login cannot open the site. " + who.reason, cookies);
  const reader = !who.board;
  if (reader && billing && !who.owner) return text(403, "This login is not tied to an apartment.", cookies);
  if (reader && !billing) {
    const table = (target.pathname.match(/^\/rest\/v1\/([a-z_]+)$/) || [])[1];
    // Marking a responsibility done. The database checks whose it is and
    // that nothing else about it changes.
    const done = request.method === "PATCH" && table === "responsibilities";
    if (!table || !READER_TABLES.has(table) || !(reading || done)) return text(403, "Only the building's board can do that.", cookies);
    // The secret in a reminder's mute link is never searched, sorted by or
    // asked for under another name. The query is read as the database
    // will read it, decoded.
    let query = null;
    try { query = decodeURIComponent(target.search); } catch { /* refused below */ }
    if (query === null || /mute_token/i.test(query)) return text(400, "That cannot be searched.", cookies);
  }
  if ((billing || BILLING_TABLE.test(target.pathname)) && !who.building.billing) {
    return text(403, "Billing is not switched on for " + who.building.name + ".", cookies);
  }
  // Any board member may hand billing to another board member, and change
  // nothing else, so a building is not stuck when its manager is away. The
  // board is emailed. Evan's rule, 2026-12-15. Not the platform admin.
  let sent = null;
  if (BILLING_TABLE.test(target.pathname) && !reading && !who.manager) {
    sent = await request.arrayBuffer();
    if (!handsOn(target, request.method, sent, who)) {
      return text(403, "Only the person responsible for banking can change billing.", cookies);
    }
  }
  const secrets = SECRETS.test(target.pathname);
  if (secrets) {
    if (who.guest) return text(403, "Stored passwords are open only to the building's own board.", cookies);
    if (!secretsReady(env)) return text(503, "Passwords are not set up. SECRETS_KEY is missing on the Pages project.", cookies);
    // Asking the database to compare passwords would say what one is.
    if (target.searchParams.has("password")) return text(400, "Passwords cannot be searched.", cookies);
  }
  // Billing has a new manager. Have the billing function
  // email the board now, without waiting for its hourly run.
  if (who.managerChanged && who.building.billing && typeof waitUntil === "function") {
    waitUntil(fetch(base + "/functions/v1/billing/run?only=manager", {
      method: "POST", headers: { apikey: key, Authorization: "Bearer " + key },
    }).catch(() => {}));
  }

  const headers = new Headers();
  for (const [k, v] of request.headers) {
    const name = k.toLowerCase();
    if (!DROP.has(name) && !name.startsWith("cf-") && !name.startsWith("x-372-") && !name.startsWith("x-smb-")) headers.set(k, v);
  }
  headers.set("apikey", key);
  if (REST.test(target.pathname)) {
    // The database decides from this token alone, so a mistake in the
    // site's own queries cannot reach another building.
    headers.set("Authorization", "Bearer " + await mintToken(env, who.building.id, who.email, who.guest, reader ? who.memberId : null));
  } else {
    headers.set("Authorization", "Bearer " + key);
    // Who is asking and for which building, for the functions. Only this
    // proxy holds the service key, so they can trust these when the key is
    // right.
    headers.set("x-smb-building", who.building.id);
    headers.set("x-smb-email", who.email);
    headers.set("x-372-email", who.email);
    if (who.admin) { headers.set("x-smb-admin", "1"); headers.set("x-372-admin", "1"); }
  }

  const init = { method: request.method, headers, redirect: "manual" };
  if (!reading) init.body = sent || await request.arrayBuffer();
  if (secrets && !reading && request.method !== "DELETE") {
    // Encrypt each password before it leaves for the database.
    let rows;
    try { rows = JSON.parse(new TextDecoder().decode(init.body)); } catch { return text(400, "That is not a password to save.", cookies); }
    for (const row of [].concat(rows)) {
      if (row && typeof row === "object" && "password" in row) row.password = await seal(env, who.building.id, row.password);
    }
    init.body = JSON.stringify(rows);
  }

  const resp = await fetch(target.toString(), init);
  const out = new Headers(resp.headers);
  out.delete("set-cookie");
  out.set("Cache-Control", "no-store");
  for (const c of cookies) out.append("Set-Cookie", c);
  if (secrets && resp.ok) {
    // Decrypt what comes back. A value this building's key cannot open is
    // left out, never passed on as it is stored.
    const body = await resp.text();
    let rows;
    try { rows = JSON.parse(body); } catch { return new Response(body, { status: resp.status, headers: out }); }
    for (const row of [].concat(rows || [])) {
      if (row && typeof row === "object" && typeof row.password === "string") row.password = await unseal(env, who.building.id, row.password);
    }
    out.delete("content-length");
    out.delete("content-encoding");
    return new Response(JSON.stringify(rows), { status: resp.status, headers: out });
  }
  if (reader && REST.test(target.pathname) && resp.ok && resp.status !== 204 && request.method !== "HEAD") {
    // The secret in each reminder's mute link stays with the board.
    const body = await resp.text();
    let rows;
    try { rows = JSON.parse(body); } catch { return new Response(body, { status: resp.status, headers: out }); }
    // Rows can hold other tables' rows inside them, so look all the way down.
    const strip = (x) => {
      if (Array.isArray(x)) x.forEach(strip);
      else if (x && typeof x === "object") { delete x.mute_token; Object.values(x).forEach(strip); }
    };
    strip(rows);
    out.delete("content-length");
    out.delete("content-encoding");
    return new Response(JSON.stringify(rows), { status: resp.status, headers: out });
  }
  return new Response(resp.body, { status: resp.status, headers: out });
}

// A change of who manages billing alone: a PATCH of billing_settings whose
// body names a person and nothing else. The database counts that person only
// while they are on this building's board.
function handsOn(target, method, body, who) {
  if (method !== "PATCH" || target.pathname !== "/rest/v1/billing_settings" || !who.board || who.guest) return false;
  let row;
  try { row = JSON.parse(new TextDecoder().decode(body)); } catch { return false; }
  return !!row && typeof row === "object" && !Array.isArray(row) &&
    Object.keys(row).length === 1 && typeof row.manager_person_id === "string" && row.manager_person_id !== "";
}
