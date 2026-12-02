// 372 12th board tracker. What a signed in person may do.
//
// Cloudflare Access says who someone is. This says what they are:
//
//   board    on the People tab with "On the board" ticked. Reads everything.
//   manager  the board member who holds the banking responsibility named on
//            the Billing tab. The only one who may change billing.
//   owner    tied to an apartment on the Billing tab but not on the board.
//            Reaches the billing function only, for that apartment.
//
// Anyone else is refused, even with a valid Access login. The answer comes
// from billing_whoami() in the database and is kept for half a minute.
//
// Environment variables, set on the Pages project:
//   ADMIN_EMAILS   optional. Comma separated emails that always count as on
//                  the board, so a mismatch between an Access email and the
//                  People tab cannot lock the site. They manage billing only
//                  while nobody holds the banking responsibility.

const TTL = 30 * 1000;
const cache = new Map();   // email -> { at, who }

function admins(env) {
  return String(env.ADMIN_EMAILS || "").toLowerCase().split(/[\s,;]+/).filter(Boolean);
}

/**
 * Returns { email, board, manager, owner, admin, memberId, unitId, managerChanged }.
 * board and owner are both false for someone who may not use the site, and
 * reason then says why.
 */
export async function whoami(env, email) {
  const key = String(email || "").trim().toLowerCase();
  const admin = !!key && admins(env).includes(key);
  const none = { email: key, board: admin, manager: false, owner: false, admin, memberId: null, unitId: null, managerChanged: false };
  if (!key) return Object.assign(none, { board: false, admin: false, reason: "The Access login has no email." });

  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.who;

  const base = String(env.SUPABASE_URL || "").replace(/\/+$/, "");
  const service = env.SUPABASE_SERVICE_ROLE_KEY;
  let row = null;
  try {
    const resp = await fetch(base + "/rest/v1/rpc/billing_whoami", {
      method: "POST",
      headers: { apikey: service, Authorization: "Bearer " + service, "Content-Type": "application/json" },
      body: JSON.stringify({ p_email: key }),
    });
    if (resp.ok) row = await resp.json();
  } catch { /* handled below */ }

  // Not kept, so the next request asks again.
  if (!row || typeof row !== "object") {
    return Object.assign(none, {
      reason: "Could not look up " + key + ". Check that the billing migration has been applied.",
    });
  }

  const board = admin || row.on_board === true;
  const who = {
    email: key, admin, board,
    manager: board && (row.is_manager === true || (admin && !row.manager_id)),
    owner: !board && !!row.unit_id,
    memberId: row.member_id || null,
    unitId: row.unit_id || null,
    // The holder of the banking responsibility is not who the board was
    // last told about, so the email to the board is due.
    managerChanged: (row.manager_id || null) !== (row.notified_manager_id || null),
  };
  if (!who.board && !who.owner) {
    who.reason = key + " is not on the People tab and is not tied to an apartment on the Billing tab. " +
      "Ask a board member to add this email.";
  }
  cache.set(key, { at: Date.now(), who });
  return who;
}

/** For tests. */
export function clearRoleCache() { cache.clear(); }
