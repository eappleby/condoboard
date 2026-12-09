// Self-Managed Building. Sends visitors from the Pages project's own
// address, such as 37212th.pages.dev, to the site's address in
// CANONICAL_URL, such as https://www.selfmanagedbuilding.com, keeping the
// path and query, so links in emails already sent still work.
//
// Only page loads move. A POST is left alone, because the one click mute
// in older emails posts to the old address and a mail provider may not
// follow a redirect. A preview deployment's address, which has one more
// label (abc123.37212th.pages.dev), and local testing are left alone too.
// Without CANONICAL_URL nothing moves.

export function canonicalTarget(requestUrl, method, canonical) {
  if (method !== "GET" && method !== "HEAD") return null;
  let site;
  try { site = new URL(String(canonical || "")); } catch { return null; }
  if (site.protocol !== "https:") return null;
  const url = new URL(requestUrl);
  const host = url.hostname.toLowerCase();
  if (!host.endsWith(".pages.dev") || host.split(".").length !== 3) return null;
  if (host === site.hostname) return null;
  return site.origin + url.pathname + url.search;
}

export async function onRequest({ request, env, next }) {
  const target = canonicalTarget(request.url, request.method, env.CANONICAL_URL);
  return target ? Response.redirect(target, 301) : next();
}
