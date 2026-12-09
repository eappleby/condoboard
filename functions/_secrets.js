// Self-Managed Building. Account passwords, encrypted before they are stored.
//
// A board can keep the password of a building account, such as a utility's
// site. The database only ever holds it encrypted, as "enc:v1:<iv>:<data>",
// with AES-256-GCM and a key made for that one building from SECRETS_KEY.
// The proxy encrypts on the way in and decrypts on the way out, and only
// for someone on that building's own board. A superadmin who opens a
// building is refused, here and by row level security.
//
// A value without the prefix is from before this, and is still readable.
// sealAll() encrypts those, and runs whenever a superadmin opens Admin.
//
// Environment variable, set on the Pages project:
//   SECRETS_KEY   32 random bytes in base64, from: openssl rand -base64 32
//                 Losing it loses every stored password. Keep a copy.

import { base } from "./_auth.js";

const PREFIX = "enc:v1:";
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
function raw(text) {
  try { return Uint8Array.from(atob(String(text || "").trim()), (c) => c.charCodeAt(0)); } catch { return new Uint8Array(); }
}

export function secretsReady(env) { return raw(env.SECRETS_KEY).length >= 32; }
export function isSealed(value) { return typeof value === "string" && value.startsWith(PREFIX); }

// One key per building, so one building's stored value means nothing in another.
async function keyFor(env, buildingId) {
  const master = await crypto.subtle.importKey("raw", raw(env.SECRETS_KEY), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode("smb account secrets"), info: enc.encode(String(buildingId)) },
    master, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function seal(env, buildingId, plain) {
  if (plain === null || plain === undefined || plain === "" || isSealed(plain)) return plain;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFor(env, buildingId), enc.encode(String(plain)));
  return PREFIX + b64(iv) + ":" + b64(data);
}

/** The password behind a stored value. Null when it cannot be opened with this building's key. */
export async function unseal(env, buildingId, value) {
  if (!isSealed(value)) return value;
  const [iv, data] = value.slice(PREFIX.length).split(":");
  try {
    return dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw(iv) }, await keyFor(env, buildingId), raw(data)));
  } catch { return null; }
}

/** Encrypts every stored password that is not yet. Returns how many. Nothing is read back out. */
export async function sealAll(env) {
  if (!secretsReady(env)) return 0;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const headers = { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" };
  const resp = await fetch(base(env) + "/rest/v1/account_secrets?select=account_id,building_id,password&password=not.like.enc:v1:*", { headers });
  const rows = resp.ok ? await resp.json().catch(() => []) : [];
  let n = 0;
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r.password || isSealed(r.password)) continue;
    const sealed = await seal(env, r.building_id, r.password);
    // Only while it is still not encrypted, so a save in between wins. The
    // password itself is never put in an address, where logs would keep it.
    const put = await fetch(base(env) + "/rest/v1/account_secrets?account_id=eq." + r.account_id + "&password=not.like.enc:v1:*",
      { method: "PATCH", headers, body: JSON.stringify({ password: sealed }) });
    if (put.ok) n++;
  }
  return n;
}
