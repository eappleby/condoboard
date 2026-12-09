// Self-Managed Building. Inviting a person to the open building.
//
//   POST /api/invite   { name, email, kind, unit_id, lives_here, apartment }
//                      adds the person and emails them. kind is board,
//                      owner or resident.
//   POST /api/invite   { member_id }  emails someone already on People.
//
// Only the building's board may, and the superadmin looking in. Every
// invitation has a link to sign in, since a resident and an owner can read
// the building's pages. The date is stamped after the email leaves, so a
// failed email shows as not invited.

import { base, configured, json, rpc, sameOrigin, sendMail } from "../_auth.js";
import { clearRoleCache, context } from "../_role.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRODUCT = "Self-Managed Building";

const REASON = {
  building: "That building does not exist.",
  busy: "That is enough invitations for one day. Try again tomorrow.",
  missing: "That person is no longer on People.",
  name: "Enter the person's name.",
  email: "Enter the person's email address.",
  kind: "Choose what to invite them as.",
  exists: "Someone with that email is already on People. Open them to send the invitation.",
  unit: "Choose the owner's apartment.",
};

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/** The subject and body for one invitation. */
export function letter(site, d, inviter) {
  const from = esc(inviter || PRODUCT);
  const building = "<b>" + esc(d.building) + "</b>";
  const hello = "<p>Hello " + esc(d.member.name) + ",</p>";
  const email = esc(d.member.email);
  const link = '<p><a href="' + site + '/login">Sign in to ' + PRODUCT + "</a></p>";
  const as = d.kind === "board" ? " as a board member" : d.kind === "owner" ? (d.apartment ? " for Apt " + esc(d.apartment) : " as an owner") : " as a resident";
  return { subject: "Invitation to " + d.building,
    html: hello + "<p>" + from + " invited you to " + building + as + ". Sign in with this email address, " +
      email + ", and a sign-in link and code will be sent to it.</p>" + link };
}

export async function onRequest({ request, env }) {
  if (!configured(env)) return json({ error: "The site is not set up. See README.md, Logins." }, 503);
  if (request.method !== "POST") return json({ error: "Not found." }, 404);
  if (!sameOrigin(request)) return json({ error: "That request did not come from this site." }, 403);
  const ctx = await context(request, env);
  const cookies = ctx.id.setCookies;
  if (!ctx.id.email) return json({ error: "Not signed in." }, 401, cookies);
  const who = ctx.who;
  if (!who || !who.building || !who.board) return json({ error: "Only the building's board can invite people." }, 403, cookies);

  const body = await request.json().catch(() => ({})) || {};
  const again = body.member_id != null;
  if (again && !UUID.test(String(body.member_id))) return json({ error: REASON.missing }, 400, cookies);
  const kind = String(body.kind || "");
  // Where the building bills, an owner is invited to an apartment, which
  // is what shows them its billing.
  const tied = !again && kind === "owner" && who.building.billing;
  if (tied && !UUID.test(String(body.unit_id || ""))) return json({ error: REASON.unit }, 400, cookies);

  const r = await rpc(env, "smb_invite", {
    p_building: who.building.id,
    p_member: again ? String(body.member_id) : null,
    p_name: again ? null : String(body.name || ""),
    p_email: again ? null : String(body.email || ""),
    p_kind: again ? null : kind,
    p_unit: tied ? String(body.unit_id) : null,
    p_lives_here: body.lives_here === true,
    p_apartment: again ? null : String(body.apartment || "").slice(0, 40),
  });
  if (r.error || !r.data) return json({ error: "That could not be saved. Check that the migrations have been applied." }, 503, cookies);
  if (!r.data.ok) return json({ error: REASON[r.data.reason] || "That could not be saved." }, r.data.reason === "busy" ? 429 : 400, cookies);

  const d = r.data;
  // The next sign in must see the new person.
  if (d.new) clearRoleCache();
  const mail = letter(new URL(request.url).origin, d, who.guest ? null : who.name);
  const emailed = await sendMail(env, { to: [d.member.email], subject: mail.subject, html: mail.html });
  if (emailed) {
    const at = new Date().toISOString();
    const key = env.SUPABASE_SERVICE_ROLE_KEY;
    const resp = await fetch(base(env) + "/rest/v1/board_members?id=eq." + d.member.id + "&building_id=eq." + who.building.id, {
      method: "PATCH",
      headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify({ invited_at: at }),
    }).catch(() => null);
    if (resp && resp.ok) d.member.invited_at = at;
  }
  return json({ ok: true, new: !!d.new, kind: d.kind, member: d.member, emailed }, 200, cookies);
}
