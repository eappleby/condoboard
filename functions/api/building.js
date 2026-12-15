// Self-Managed Building. The board names its own building.
//
//   POST /api/building   { name }
//
// Only the building's board may, and the platform admin looking in, never
// a resident or an owner. The name shows across the site and in every
// email the building sends.

import { base, configured, json, sameOrigin } from "../_auth.js";
import { clearRoleCache, context } from "../_role.js";

export async function onRequest({ request, env }) {
  if (!configured(env)) return json({ error: "The site is not set up. See README.md, Logins." }, 503);
  if (request.method !== "POST") return json({ error: "Not found." }, 404);
  if (!sameOrigin(request)) return json({ error: "That request did not come from this site." }, 403);
  const ctx = await context(request, env);
  const cookies = ctx.id.setCookies;
  if (!ctx.id.email) return json({ error: "Not signed in." }, 401, cookies);
  const who = ctx.who;
  if (!who || !who.building || !who.board) return json({ error: "Only the building's board can rename it." }, 403, cookies);

  const body = await request.json().catch(() => ({})) || {};
  const name = String(body.name == null ? "" : body.name).replace(/\s+/g, " ").trim().slice(0, 200);
  if (!name) return json({ error: "Enter the building's name." }, 400, cookies);
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const resp = await fetch(base(env) + "/rest/v1/buildings?id=eq." + encodeURIComponent(who.building.id), {
    method: "PATCH",
    headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json", Prefer: "return=representation" },
    body: JSON.stringify({ name }),
  });
  const rows = resp.ok ? await resp.json().catch(() => []) : [];
  if (!rows.length) return json({ error: "The name could not be saved. Try again." }, 502, cookies);
  clearRoleCache();
  return json({ ok: true, name: rows[0].name }, 200, cookies);
}
