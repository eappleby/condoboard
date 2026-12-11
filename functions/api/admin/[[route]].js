// Self-Managed Building. The superadmin's dashboard.
//
// Only an email in SUPERADMIN_EMAILS gets in. That list is a setting on the
// Pages project and not a row in the database, so no building's board can
// add to it.
//
//   GET   /api/admin/overview          buildings with counts, and the waitlist
//   GET   /api/admin/payments          every payment, with its building and apartment
//   POST  /api/admin/buildings         { name, address, member_name, member_email }
//   PATCH /api/admin/buildings/<id>    { name, address, billing, paused, fee_percent, fee_fixed_cents }
//   POST  /api/admin/requests/<id>     { approve: true or false }
//
// Adding or approving a building emails its first board member. Nothing
// here deletes a building. Pause one instead.

import { base, configured, json, rpc, sameOrigin, sendMail } from "../../_auth.js";
import { clearRoleCache, context } from "../../_role.js";
import { sealAll } from "../../_secrets.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function rest(env, path, init = {}) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  return fetch(base(env) + "/rest/v1/" + path, Object.assign({}, init, {
    headers: Object.assign({ apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" }, init.headers || {}),
  }));
}

function welcome(env, site, building, name, email) {
  return sendMail(env, {
    to: [email],
    subject: building + " is set up on Self-Managed Building",
    html: "<p>Hello " + esc(name || "") + ",</p><p><b>" + esc(building) + "</b> is ready. Sign in with this email address, " +
      esc(email) + ", and a sign-in link and code will be sent to it.</p>" +
      '<p><a href="' + site + '/login">Sign in to Self-Managed Building</a></p>',
  });
}

export async function onRequest({ request, env, params, waitUntil }) {
  if (!configured(env)) return json({ error: "The site is not set up. See README.md, Logins." }, 503);
  const reading = request.method === "GET";
  if (!reading && !sameOrigin(request)) return json({ error: "That request did not come from this site." }, 403);
  const ctx = await context(request, env);
  if (!ctx.id.email) return json({ error: "Not signed in." }, 401, ctx.id.setCookies);
  if (!ctx.superadmin) return json({ error: "Not found." }, 404);

  const parts = [].concat(params.route || []);
  const site = new URL(request.url).origin;
  const body = reading ? {} : (await request.json().catch(() => ({})) || {});

  if (reading && parts.join("/") === "overview") {
    const [b, r] = await Promise.all([
      rpc(env, "smb_admin_buildings", {}),
      rest(env, "signup_requests?select=*&order=created_at.desc&limit=200").then((x) => x.ok ? x.json() : null).catch(() => null),
    ]);
    if (b.error || !r) return json({ error: b.error || "The waitlist could not be read." }, 503);
    // Any password stored before encryption is encrypted now. Nothing of
    // it comes back here.
    if (typeof waitUntil === "function") waitUntil(sealAll(env).catch(() => 0));
    return json({ buildings: b.data, requests: r });
  }

  // Every payment in every building, newest first, for the totals.
  if (reading && parts.join("/") === "payments") {
    const p = await rpc(env, "smb_admin_payments", {});
    if (p.error) return json({ error: p.error }, 503);
    return json({ payments: p.data });
  }

  if (request.method === "POST" && parts.join("/") === "buildings") {
    const made = await rpc(env, "smb_admin_add_building", {
      p_name: String(body.name || ""), p_address: String(body.address || ""),
      p_member_name: String(body.member_name || ""), p_member_email: String(body.member_email || ""),
    });
    if (made.error) return json({ error: made.error }, 400);
    clearRoleCache();
    const emailed = await welcome(env, site, made.data.name, body.member_name, String(body.member_email).trim().toLowerCase());
    return json({ ok: true, building: made.data, emailed });
  }

  if (request.method === "PATCH" && parts[0] === "buildings" && UUID.test(parts[1] || "") && parts.length === 2) {
    const patch = {};
    if (typeof body.name === "string" && body.name.trim()) patch.name = body.name.trim().slice(0, 200);
    if (typeof body.address === "string") patch.address = body.address.trim().slice(0, 300) || null;
    if (typeof body.billing === "boolean") patch.billing = body.billing;
    if (typeof body.paused === "boolean") patch.paused = body.paused;
    // The platform's fee, taken only on a building's connected account.
    if (body.fee_percent !== undefined || body.fee_fixed_cents !== undefined) {
      const pct = Number(body.fee_percent ?? 0), fixed = Number(body.fee_fixed_cents ?? 0);
      if (!(pct >= 0 && pct <= 20) || !Number.isInteger(fixed) || fixed < 0 || fixed > 1000) {
        return json({ error: "The fee is a percent from 0 to 20 and a fixed amount from 0 to 1000 cents." }, 400);
      }
      patch.fee_percent = Math.round(pct * 1000) / 1000;
      patch.fee_fixed_cents = fixed;
    }
    if (!Object.keys(patch).length) return json({ error: "Nothing to change." }, 400);
    const resp = await rest(env, "buildings?id=eq." + parts[1], { method: "PATCH", body: JSON.stringify(patch), headers: { Prefer: "return=representation" } });
    const rows = resp.ok ? await resp.json().catch(() => []) : null;
    if (!rows || !rows.length) return json({ error: "That building could not be changed." }, 400);
    clearRoleCache();
    return json({ ok: true, building: rows[0] });
  }

  if (request.method === "POST" && parts[0] === "requests" && UUID.test(parts[1] || "") && parts.length === 2) {
    const r = await rpc(env, "smb_admin_decide_request", { p_id: parts[1], p_approve: body.approve === true });
    if (r.error) return json({ error: r.error }, 400);
    if (!r.data || !r.data.ok) return json({ error: "That request was already decided." }, 409);
    let emailed = false;
    if (r.data.approved) {
      clearRoleCache();
      emailed = await welcome(env, site, r.data.building.name, r.data.name, r.data.email);
    }
    return json({ ok: true, approved: !!r.data.approved, emailed });
  }

  return json({ error: "Not found." }, 404);
}
