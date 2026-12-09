// Self-Managed Building. Cloudflare Turnstile, the check that a person and
// not a script is using the Sign in and Request access forms.
//
// TURNSTILE_SITE_KEY goes to the page, which shows the check, and
// TURNSTILE_SECRET_KEY lets this side confirm the answer with Cloudflare.
// Until both are set the check is off, so the site works before the keys
// exist. Each answer is good once, and only for the form it was made for.

const VERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export const turnstileOn = (env) => !!(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY);

/** The site key for the page, or null while the check is off. */
export const turnstileSiteKey = (env) => (turnstileOn(env) ? String(env.TURNSTILE_SITE_KEY) : null);

/**
 * Whether the answer the page sent passes, for the form named by action
 * ("login" or "request"). True while the check is off. False when
 * Cloudflare cannot be reached, so the forms fail closed.
 */
export async function passesTurnstile(env, request, token, action) {
  if (!turnstileOn(env)) return true;
  const answer = String(token || "");
  if (!answer || answer.length > 2048) return false;
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET_KEY);
  form.append("response", answer);
  const ip = request.headers.get("CF-Connecting-IP");
  if (ip) form.append("remoteip", ip);
  const resp = await fetch(VERIFY, { method: "POST", body: form }).catch(() => null);
  const data = resp && resp.ok ? await resp.json().catch(() => null) : null;
  if (!data || data.success !== true) return false;
  // An answer made for one form does not open the other.
  return !data.action || data.action === action;
}
