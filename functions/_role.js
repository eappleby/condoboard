// Self-Managed Building. What a signed in person may do.
//
// _auth.js says who someone is. This says what they are, in one building:
//
//   board    on the People tab with "On the board" ticked. Reads everything.
//   manager  the board member who holds the banking responsibility named on
//            the Billing tab. The only one who may change billing. While
//            nobody holds it, every board member may, so a new building's
//            board can choose who does and connect its Stripe account.
//   reader   on the People tab with an email but not on the board: a
//            resident or an owner. Reads the responsibilities, schedules,
//            people, vendors and fixtures, and changes nothing but their
//            own details and marking their own responsibility done.
//   owner    a reader tied to an apartment on the Billing tab. Also
//            reaches the billing function, for that apartment.
//
// Anyone else is refused, even with a valid login. A person can be in more
// than one building, and the smb_building cookie says which one is open.
// It is only a choice among the buildings the database lists for the email,
// so changing it by hand opens nothing new. A superadmin may open any
// building and counts as on its board, so it too manages billing only while
// nobody holds the banking responsibility.
//
// The answers come from smb_buildings_of() and smb_whoami() in the
// database and are kept for half a minute.

import { identify, isSuperadmin, readCookies, rpc } from "./_auth.js";

const TTL = 30 * 1000;
const cache = new Map();   // key -> { at, value }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function kept(key, load) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const value = await load();
  // A failed lookup is not kept, so the next request asks again.
  if (value !== null) {
    if (cache.size > 5000) cache.clear();
    cache.set(key, { at: Date.now(), value });
  }
  return value;
}

/** The buildings an email can open, as [{ id, name, paused }]. Null when the lookup failed. */
export function buildingsOf(env, email) {
  return kept("b:" + email, async () => {
    const r = await rpc(env, "smb_buildings_of", { p_email: email });
    return Array.isArray(r.data) ? r.data : null;
  });
}

/**
 * Returns { email, building, board, manager, owner, reader, admin, guest,
 * memberId, unitId, name, signedIn, managerChanged }. board and reader are
 * both false for someone who may not use the building, and reason then
 * says why.
 */
export async function whoami(env, email, buildingId) {
  const key = String(email || "").trim().toLowerCase();
  const admin = isSuperadmin(env, key);
  const none = { email: key, building: null, board: false, manager: false, owner: false, reader: false, admin, guest: false,
    memberId: null, unitId: null, name: null, signedIn: true, managerChanged: false };
  if (!key) return Object.assign(none, { reason: "The login has no email." });
  if (!UUID.test(String(buildingId || ""))) return Object.assign(none, { reason: "No building is open." });

  const row = await kept("w:" + key + ":" + buildingId, async () => {
    const r = await rpc(env, "smb_whoami", { p_email: key, p_building: buildingId });
    return r.data && typeof r.data === "object" ? r.data : null;
  });
  if (!row) {
    return Object.assign(none, { reason: "Could not look up " + key + ". Check that the migrations have been applied." });
  }
  if (!row.building) return Object.assign(none, { reason: "That building does not exist." });

  const board = admin || row.on_board === true;
  const who = {
    email: key, admin, board, building: row.building,
    // A superadmin looking in, who is not on this building's own board.
    // A guest sees what the board sees except the stored passwords.
    guest: admin && row.on_board !== true,
    manager: board && (row.is_manager === true || !row.manager_id),
    owner: !board && !!row.unit_id,
    reader: !board && !!row.member_id,
    memberId: row.member_id || null,
    unitId: row.unit_id || null,
    name: row.name || null,
    // False only when the database says this person has not opened the
    // building before. /auth/me then records the first time.
    signedIn: row.signed_in !== false,
    // The holder of the banking responsibility is not who the board was
    // last told about, so the email to the board is due.
    managerChanged: (row.manager_id || null) !== (row.notified_manager_id || null),
  };
  if (!who.board && !who.reader) {
    who.reason = key + " is not on the People tab of " + row.building.name + ". Ask a board member to add this email.";
  } else if (row.building.paused && !admin) {
    Object.assign(who, { board: false, owner: false, reader: false, manager: false, reason: row.building.name + " is paused." });
  }
  return who;
}

/**
 * Everything about the request's login: { id, superadmin, buildings,
 * building, who }. who is null when no building can be opened.
 */
export async function context(request, env) {
  const id = await identify(request, env);
  if (!id.email) return { id, superadmin: false, buildings: [], building: null, who: null };
  const superadmin = isSuperadmin(env, id.email);
  const buildings = (await buildingsOf(env, id.email)) || [];
  const want = readCookies(request).smb_building;
  let building = null;
  if (UUID.test(want || "") && (superadmin || buildings.some((b) => b.id === want))) building = want;
  else if (buildings.length) building = buildings[0].id;
  let who = building ? await whoami(env, id.email, building) : null;
  // A superadmin's cookie can name a building that is gone.
  if (who && !who.building && buildings.length && building !== buildings[0].id) {
    building = buildings[0].id;
    who = await whoami(env, id.email, building);
  }
  return { id, superadmin, buildings, building: who && who.building ? building : null, who };
}

/** For tests, and after a change that the next request must see. */
export function clearRoleCache() { cache.clear(); }
