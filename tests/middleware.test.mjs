// The redirect from the Pages project's own address to the site's address.
// Run with: node --test tests/middleware.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";

const mw = await import(new URL("../functions/_middleware.js", import.meta.url));
const SITE = "https://www.selfmanagedbuilding.com";

test("a page load on the project's own address moves to the site, keeping path and query", () => {
  assert.equal(mw.canonicalTarget("https://37212th.pages.dev/task/abc?x=1", "GET", SITE), SITE + "/task/abc?x=1");
  assert.equal(mw.canonicalTarget("https://37212th.pages.dev/", "HEAD", SITE + "/"), SITE + "/");
  assert.equal(mw.canonicalTarget("https://37212th.pages.dev/mute?t=tok", "GET", SITE), SITE + "/mute?t=tok");
});

test("posts, previews, the site itself, local testing and a missing setting stay put", () => {
  assert.equal(mw.canonicalTarget("https://37212th.pages.dev/mute?t=tok", "POST", SITE), null);
  assert.equal(mw.canonicalTarget("https://abc123.37212th.pages.dev/", "GET", SITE), null);
  assert.equal(mw.canonicalTarget(SITE + "/login", "GET", SITE), null);
  assert.equal(mw.canonicalTarget("http://localhost:8788/", "GET", SITE), null);
  assert.equal(mw.canonicalTarget("https://37212th.pages.dev/", "GET", undefined), null);
  assert.equal(mw.canonicalTarget("https://37212th.pages.dev/", "GET", "not a url"), null);
  assert.equal(mw.canonicalTarget("https://37212th.pages.dev/", "GET", "http://www.selfmanagedbuilding.com"), null);
});

test("the handler redirects with 301 and otherwise passes the request on", async () => {
  const env = { CANONICAL_URL: SITE };
  let passed = 0;
  const next = async () => { passed++; return new Response("ok"); };
  const res = await mw.onRequest({ request: new Request("https://37212th.pages.dev/login"), env, next });
  assert.deepEqual([res.status, res.headers.get("location"), passed], [301, SITE + "/login", 0]);
  const same = await mw.onRequest({ request: new Request(SITE + "/login"), env, next });
  assert.deepEqual([same.status, passed], [200, 1]);
});
