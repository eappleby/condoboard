// 372 12th board tracker. The site's way into Supabase once logins are on.
//
// The site sends its Supabase requests here instead of to supabase.co. This
// checks the Cloudflare Access login, then forwards the request with the
// service key, which only this function knows. That lets supabase/lockdown.sql
// close the database to the anon key without breaking the site.
//
// Only the database, storage, the email function and the billing function
// are reachable, and how much of them depends on who is signed in. See
// _role.js. A board member reaches all of it, but only the person
// responsible for banking may change a billing table. An owner who is not
// on the board reaches the billing function alone, which shows and charges
// only that owner's apartment.
//
// Environment variables, set on the Pages project:
//   SUPABASE_URL                for example https://abcdefgh.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY   the service_role key. Keep it secret.
//   ACCESS_TEAM_DOMAIN, ACCESS_AUD   see _access.js
//   ADMIN_EMAILS                see _role.js

import { checkAccess } from "../../_access.js";
import { whoami } from "../../_role.js";

const ALLOWED = [/^\/rest\/v1\//, /^\/storage\/v1\//, /^\/functions\/v1\/send-reminders$/];
// The billing function's routes for a signed in person. Its webhook and its
// hourly run are called by Stripe and the cron, never through here.
const BILLING = /^\/functions\/v1\/billing\/(me|setup|pay|confirm|autopay|forget|profile|charge|send|preview)$/;
const BILLING_TABLE = /^\/rest\/v1\/billing_/;
const BILLING_RPC = /^\/rest\/v1\/rpc\/billing_/;

// Never forwarded: the browser's own credentials and Cloudflare's headers.
const DROP = new Set(["host", "cookie", "authorization", "apikey", "content-length",
  "x-forwarded-for", "x-forwarded-proto", "x-real-ip"]);

function text(status, body) {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}

export async function onRequest({ request, env, params, waitUntil }) {
  const base = String(env.SUPABASE_URL || "").replace(/\/+$/, "");
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) return text(503, "The proxy is not set up. See README.md, Logins.");

  const access = await checkAccess(request, env);
  if (!access.user) return text(403, "Sign in through Cloudflare Access. " + access.reason);

  const path = [].concat(params.path || []).join("/");
  if (/(^|\/)\.\.?(\/|$)|\\|%2e|%2f|%5c/i.test(path)) return text(404, "Not found.");
  const target = new URL(base + "/" + path + new URL(request.url).search);
  // An encoded path could spell a table name the checks below would miss.
  let plain = null;
  try { plain = decodeURIComponent(target.pathname); } catch { /* refused below */ }
  if (plain !== target.pathname) return text(404, "Not found.");
  const billing = BILLING.test(target.pathname);
  if (target.origin !== new URL(base).origin || !(billing || ALLOWED.some((r) => r.test(target.pathname)))) {
    return text(404, "Not found.");
  }

  const who = await whoami(env, access.user.email);
  if (!who.board && !who.owner) return text(403, "This login cannot open the site. " + who.reason);
  if (!who.board && !billing) {
    return text(403, "This login is for an apartment's billing only.");
  }
  // The database functions behind billing are for the server side alone.
  if (BILLING_RPC.test(target.pathname)) return text(404, "Not found.");
  const reading = request.method === "GET" || request.method === "HEAD";
  if (BILLING_TABLE.test(target.pathname) && !reading && !who.manager) {
    return text(403, "Only the person responsible for banking can change billing.");
  }
  // The banking responsibility has a new holder. Have the billing function
  // email the board now, without waiting for its hourly run.
  if (who.managerChanged && typeof waitUntil === "function") {
    waitUntil(fetch(base + "/functions/v1/billing/run?only=manager", {
      method: "POST", headers: { apikey: key, Authorization: "Bearer " + key },
    }).catch(() => {}));
  }

  const headers = new Headers();
  for (const [k, v] of request.headers) {
    const name = k.toLowerCase();
    if (!DROP.has(name) && !name.startsWith("cf-") && !name.startsWith("x-372-")) headers.set(k, v);
  }
  headers.set("apikey", key);
  headers.set("Authorization", "Bearer " + key);
  // Who is asking, for the billing function. Only this proxy holds the
  // service key, so the function can trust these when the key is right.
  headers.set("x-372-email", who.email);
  if (who.admin) headers.set("x-372-admin", "1");

  const init = { method: request.method, headers, redirect: "manual" };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = await request.arrayBuffer();

  const resp = await fetch(target.toString(), init);
  const out = new Headers(resp.headers);
  out.delete("set-cookie");
  out.set("Cache-Control", "no-store");
  return new Response(resp.body, { status: resp.status, headers: out });
}
