// Self-Managed Building. Signing in and out, and the waitlist.
//
//   POST /auth/start     { email, turnstile }  emails a sign-in link and
//                        code, when
//                        the email is on a building. The answer is the
//                        same either way, so it never says which emails
//                        exist.
//   POST /auth/verify    { email, code } typed, or { token_hash } from the
//                        link. Sets the session cookies, or finishes an
//                        email change.
//   POST /auth/logout    ends the session.
//   GET  /auth/me        who is signed in, their buildings and their role.
//   POST /auth/building  { id }  opens another of the person's buildings.
//   POST /auth/request   the homepage's request to join the waitlist.
//
// Both take turnstile, the answer from the bot check, once its keys are
// set. See _turnstile.js. GET /auth/me tells a signed out page the site key.
//   POST /auth/profile   { name, phone }  the signed in person's own
//                        details, in the open building.
//   POST /auth/email     { email }  emails a link and code to a new address.
//   POST /auth/email/verify  { email, code }  moves the person to it.
//
// There are no passwords. A new address is proved the way a login is: the
// code typed back, or the link opened in the same browser. /auth/email
// remembers the new address in the smb_new_email cookie, and when that
// address's link comes back to /auth/verify with the old session still
// there, the change is made. Either way the person's rows on People move
// to it in every building they are in, and the session becomes the new
// address's.
//
// Supabase Auth makes the code and the link's token, checks them, and
// keeps the session. This only decides who may be sent one, and keeps the
// tokens in HttpOnly cookies. Signed out, the page the link opens has a
// button, because mail scanners open links.

import { authFetch, buildingCookie, clearCookies, configured, isSuperadmin, json, readCookies, rpc,
  sameOrigin, sendMail, sessionCookies, superadmins, forgetToken, pendingEmailCookie } from "../_auth.js";
import { buildingsOf, clearRoleCache, context } from "../_role.js";
import { secretsReady } from "../_secrets.js";
import { passesTurnstile, turnstileSiteKey } from "../_turnstile.js";

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const NOT_A_BOT = "The check that you are not a bot did not pass. Try again.";

async function start(env, request, body) {
  const email = String(body.email || "").trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 320) return json({ error: "Enter your email address." }, 400);
  if (!(await passesTurnstile(env, request, body.turnstile, "login"))) return json({ error: NOT_A_BOT }, 400);
  let may = isSuperadmin(env, email);
  if (!may) may = (await rpc(env, "smb_may_sign_in", { p_email: email })).data === true;
  if (may) {
    // The person exists on a People tab, so Supabase Auth gets a matching
    // user. Public sign-ups stay off there. An existing user is left as is.
    await authFetch(env, "admin/users", { method: "POST", body: { email, email_confirm: true } }).catch(() => {});
    await authFetch(env, "otp", { method: "POST", body: { email, create_user: false } }).catch(() => {});
  }
  return json({ ok: true });
}

async function verify(env, request, body) {
  const hash = String(body.token_hash || "").trim();
  const email = String(body.email || "").trim().toLowerCase();
  const code = String(body.code || "").replace(/\s+/g, "");
  let payload;
  if (hash) {
    if (!/^[A-Za-z0-9_-]{16,200}$/.test(hash)) return json({ error: "That link is not valid." }, 400);
    payload = { type: "email", token_hash: hash };
  } else {
    if (!EMAIL.test(email) || !/^\d{6,10}$/.test(code)) return json({ error: "Enter the code from the email." }, 400);
    payload = { type: "email", email, token: code };
  }
  const resp = await authFetch(env, "verify", { method: "POST", body: payload });
  const s = resp.ok ? await resp.json().catch(() => null) : null;
  if (!s || !s.access_token || !s.refresh_token || !s.user || !s.user.email) {
    return json({ error: hash ? "That link has expired or was already used. Ask for a new one."
      : "That code is not right, or it has expired. Check it or ask for a new one." }, 401);
  }
  const who = String(s.user.email).toLowerCase();
  let pending = "";
  try { pending = decodeURIComponent(readCookies(request).smb_new_email || ""); } catch (e) { /* a mangled cookie */ }
  if (hash && pending && pending === who) return finishEmailChange(env, request, s, who);
  const list = (await buildingsOf(env, who)) || [];
  if (!list.length && !isSuperadmin(env, who)) {
    await authFetch(env, "logout?scope=local", { method: "POST", token: s.access_token }).catch(() => {});
    return json({ error: "That email is not on a building. To change your email, use the code or open the link in the browser where you asked for the change." }, 403);
  }
  const cookies = sessionCookies(s);
  // Keep the building that was open, when it is still one of theirs.
  const want = readCookies(request).smb_building;
  if (list.length && !list.some((b) => b.id === want) && !isSuperadmin(env, who)) cookies.push(buildingCookie(list[0].id));
  return json({ ok: true }, 200, cookies);
}

async function logout(env, request) {
  const at = readCookies(request).smb_at;
  if (at) await authFetch(env, "logout?scope=local", { method: "POST", token: at }).catch(() => {});
  forgetToken();
  return json({ ok: true }, 200, clearCookies());
}

async function me(env, request) {
  const ctx = await context(request, env);
  // The signed out pages learn here whether to show the bot check.
  if (!ctx.id.email) return json({ error: "Not signed in.", turnstile: turnstileSiteKey(env) }, 401, ctx.id.setCookies);
  const who = ctx.who;
  // The first time someone opens a building of theirs, People stops
  // showing them as invited.
  if (who && who.memberId && !who.signedIn && ((who.board && !who.guest) || who.reader)) {
    await rpc(env, "smb_mark_signed_in", { p_email: ctx.id.email, p_building: who.building.id }).catch(() => null);
  }
  return json({
    email: ctx.id.email,
    via: ctx.id.via,
    superadmin: ctx.superadmin,
    buildings: ctx.buildings,
    building: who && who.building ? who.building : null,
    // Whether this person may open the building's stored passwords: its
    // own board, never a superadmin looking in.
    secrets: !!(who && who.board && !who.guest && secretsReady(env)),
    guest: !!(who && who.guest),
    // first: this person has never opened this building before, so the
    // site starts its tour.
    role: who ? { board: who.board, manager: who.manager, owner: who.owner, reader: who.reader, name: who.name,
      member_id: who.memberId, unit_id: who.unitId, reason: who.reason || null,
      first: !!(who.memberId && !who.signedIn && !who.guest) } : null,
  }, 200, ctx.id.setCookies);
}

async function openBuilding(env, request, body) {
  const ctx = await context(request, env);
  if (!ctx.id.email) return json({ error: "Not signed in." }, 401, ctx.id.setCookies);
  const id = String(body.id || "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return json({ error: "That is not a building." }, 400);
  if (!ctx.superadmin && !ctx.buildings.some((b) => b.id === id)) return json({ error: "That is not one of your buildings." }, 403);
  return json({ ok: true }, 200, ctx.id.setCookies.concat(buildingCookie(id)));
}

// A person's own name and phone, in the open building.
async function profile(env, request, body) {
  const ctx = await context(request, env);
  const cookies = ctx.id.setCookies;
  if (!ctx.id.email) return json({ error: "Not signed in." }, 401, cookies);
  const who = ctx.who;
  if (!who || !who.building || !who.memberId || !(who.board || who.reader)) return json({ error: "This login is not on People here." }, 403, cookies);
  const r = await rpc(env, "smb_update_self", { p_email: ctx.id.email, p_building: who.building.id,
    p_name: String(body.name || ""), p_phone: String(body.phone || "") });
  if (r.error || !r.data) return json({ error: "That could not be saved. Try again later." }, 503, cookies);
  if (!r.data.ok) {
    return json({ error: r.data.reason === "name" ? "Enter your name." : r.data.reason === "phone" ? "That phone number is too long."
      : "This login is not on People here." }, 400, cookies);
  }
  clearRoleCache();
  const m = r.data.member;
  return json({ ok: true, member: { id: m.id, name: m.name, phone: m.phone } }, 200, cookies);
}

// Changing an email: a link and code go to the new address, and the new
// address is remembered in a cookie until the link comes back to
// /auth/verify or the code to /auth/email/verify. Only a login made by
// email can do this.
async function emailStart(env, request, body) {
  const ctx = await context(request, env);
  const cookies = ctx.id.setCookies;
  if (!ctx.id.email) return json({ error: "Not signed in." }, 401, cookies);
  if (ctx.id.via !== "session") return json({ error: "Sign in with an email link to change your email." }, 400, cookies);
  // SUPERADMIN_EMAILS names the platform admin, and would not follow.
  if (ctx.superadmin) return json({ error: "The platform admin's email is set on the Pages project." }, 400, cookies);
  const email = String(body.email || "").trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 320) return json({ error: "Enter the new email address." }, 400, cookies);
  if (email === ctx.id.email) return json({ error: "That is your email already." }, 400, cookies);
  if (!ctx.buildings.length) return json({ error: "This login is not on People in any building." }, 403, cookies);
  const taken = await rpc(env, "smb_email_taken", { p_email: email });
  if (taken.error) return json({ error: "That could not be checked. Try again later." }, 503, cookies);
  if (taken.data === true) return json({ error: "That email is already in use." }, 400, cookies);
  await authFetch(env, "admin/users", { method: "POST", body: { email, email_confirm: true } }).catch(() => {});
  const sent = await authFetch(env, "otp", { method: "POST", body: { email, create_user: false } }).catch(() => null);
  if (!sent || !sent.ok) return json({ error: "The email could not be sent. Try again in a minute." }, 502, cookies);
  return json({ ok: true }, 200, cookies.concat(pendingEmailCookie(email)));
}

// The code or link proved the new address. The old session must still be
// here, so the change is made by the person who asked for it.
async function finishEmailChange(env, request, s, email) {
  const ctx = await context(request, env);
  const fail = (msg, status) => {
    authFetch(env, "logout?scope=local", { method: "POST", token: s.access_token }).catch(() => {});
    return json({ error: msg }, status, ctx.id.setCookies.concat(pendingEmailCookie("")));
  };
  if (!ctx.id.email || ctx.id.via !== "session" || ctx.superadmin || ctx.id.email === email) {
    return fail("Enter the code, or open the link in the browser where you asked to change your email.", 400);
  }
  const moved = await rpc(env, "smb_change_email", { p_old: ctx.id.email, p_new: email });
  if (moved.error || !moved.data) return fail("The email could not be changed. Try again later.", 503);
  if (!moved.data.ok) return fail(moved.data.reason === "taken" ? "That email is already in use." : "The email could not be changed.", 400);
  // The old address's session ends here.
  const old = readCookies(request).smb_at;
  if (old) await authFetch(env, "logout?scope=local", { method: "POST", token: old }).catch(() => {});
  forgetToken();
  clearRoleCache();
  // The old address hears of it, in case it was not the person's doing.
  await sendMail(env, { to: [ctx.id.email], subject: "Your email was changed",
    html: "<p>The email for your Self-Managed Building login was changed to " + esc(email) +
      ". If you did not do this, tell your building's board.</p>" });
  return json({ ok: true, email }, 200, sessionCookies(s).concat(pendingEmailCookie("")));
}

async function requestAccess(env, request, body) {
  // A field people never see. Only a script fills it in.
  if (String(body.website || "").trim()) return json({ ok: true });
  if (!(await passesTurnstile(env, request, body.turnstile, "request"))) return json({ error: NOT_A_BOT }, 400);
  const r = await rpc(env, "smb_request_access", {
    p_building: String(body.building || ""), p_address: String(body.address || ""),
    p_units: Number.isInteger(Number(body.units)) ? Number(body.units) : null,
    p_name: String(body.name || ""), p_email: String(body.email || ""), p_note: String(body.note || ""),
  });
  if (r.error || !r.data) return json({ error: "That could not be saved. Try again later." }, 503);
  if (!r.data.ok) {
    return json({ error: r.data.reason === "busy" ? "The waitlist is busy today. Try again tomorrow."
      : "Enter the building's name, your name and your email." }, 400);
  }
  if (r.data.new && superadmins(env).length) {
    const site = new URL(request.url).origin;
    await sendMail(env, {
      to: superadmins(env),
      subject: "Waitlist request: " + String(body.building || "").trim().slice(0, 120),
      html: "<p><b>" + esc(body.building) + "</b> asked to join Self-Managed Building.</p>" +
        "<p>" + esc(body.name) + ", " + esc(body.email) + "</p>" +
        (String(body.note || "").trim() ? "<p>" + esc(body.note) + "</p>" : "") +
        '<p><a href="' + site + '/admin">Open the admin dashboard</a></p>',
    });
  }
  return json({ ok: true });
}

// The typed code from the email sent to the new address.
async function emailVerify(env, request, body) {
  if (!readCookies(request).smb_at) return json({ error: "Not signed in." }, 401);
  const email = String(body.email || "").trim().toLowerCase();
  const code = String(body.code || "").replace(/\s+/g, "");
  if (!EMAIL.test(email) || !/^\d{6,10}$/.test(code)) return json({ error: "Enter the code from the email." }, 400);
  const resp = await authFetch(env, "verify", { method: "POST", body: { type: "email", email, token: code } });
  const s = resp.ok ? await resp.json().catch(() => null) : null;
  if (!s || !s.access_token || !s.refresh_token || !s.user || String(s.user.email).toLowerCase() !== email) {
    return json({ error: "That code is not right, or it has expired. Check it or ask for a new one." }, 401);
  }
  return finishEmailChange(env, request, s, email);
}

export async function onRequest({ request, env, params }) {
  if (!configured(env)) return json({ error: "The login is not set up. See README.md, Logins." }, 503);
  const route = [].concat(params.route || []).join("/");
  if (route === "me" && request.method === "GET") return me(env, request);
  if (request.method !== "POST") return json({ error: "Not found." }, 404);
  if (!sameOrigin(request)) return json({ error: "That request did not come from this site." }, 403);
  const body = await request.json().catch(() => ({})) || {};
  if (route === "start") return start(env, request, body);
  if (route === "verify") return verify(env, request, body);
  if (route === "logout") { clearRoleCache(); return logout(env, request); }
  if (route === "building") return openBuilding(env, request, body);
  if (route === "request") return requestAccess(env, request, body);
  if (route === "profile") return profile(env, request, body);
  if (route === "email") return emailStart(env, request, body);
  if (route === "email/verify") return emailVerify(env, request, body);
  return json({ error: "Not found." }, 404);
}
