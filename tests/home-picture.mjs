// Self-Managed Building. Makes home-dashboard.png, the picture on the homepage.
//
// It is a screenshot of the Home page in demo mode, with the sample names
// swapped for ordinary ones. Run it again whenever the look of the Home
// page changes, with the site served from the repo's folder:
//
//   python3 tests/serve.py 8765 &
//   node tests/home-picture.mjs /path/to/playwright/index.mjs
import { fileURLToPath } from "node:url";
const { chromium } = await import(process.argv[2] || "playwright");
const out = fileURLToPath(new URL("../home-dashboard.png", import.meta.url));
const NAMES = {
  "Sample overdue project": "Roof drain repair",
  "Sample inspection": "Boiler inspection",
  "Sample filing": "Annual property registration",
  "Sample completed item": "Insurance renewal",
  "Sample item with no date": "Hallway painting",
  "Sample President": "Sam Rivera",
  "Sample Treasurer": "Sofia Chen",
  "Sample Cleaning Co": "Northside Boiler Service",
  "Sample City Portal": "City housing portal",
};
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 860 }, deviceScaleFactor: 1.5 });
await page.route("**/cdn.jsdelivr.net/**", (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
await page.route("**/gravatar.com/**", (r) => r.fulfill({ status: 404, body: "" }));
await page.route("**/config.js", (r) => r.fulfill({ status: 200, contentType: "text/javascript",
  body: 'window.CONDOBOARD_CONFIG = { SUPABASE_URL: "", SUPABASE_ANON_KEY: "", BUILDING_NAME: "14 Maple Street" };' }));
await page.goto("http://localhost:8765/");
await page.waitForSelector("#stats .stat");
await page.evaluate((names) => {
  document.getElementById("demo-banner").hidden = true;
  document.querySelectorAll(".tab-admin").forEach((t) => { t.hidden = true; });
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    for (const [from, to] of Object.entries(names)) if (n.nodeValue.includes(from)) n.nodeValue = n.nodeValue.replace(from, to);
  }
  // The account button's initials were drawn from the sample name.
  document.querySelectorAll("#user-btn .avatar").forEach((a) => { a.textContent = "SR"; });
}, NAMES);
await page.screenshot({ path: out });
await browser.close();
console.log("wrote " + out);
