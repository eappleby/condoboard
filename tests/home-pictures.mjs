// Self-Managed Building. Makes the pictures on the homepage: home-dashboard.png
// and the four in pictures/, one for each section.
//
// Each is a screenshot of demo mode, with the sample names in app.js swapped
// for ordinary ones before the page runs, so every name, first name and
// initial agrees. Run it again whenever the look of those pages changes,
// with the site served from the repo's folder:
//
//   python3 tests/serve.py 8765 &
//   node tests/home-pictures.mjs /path/to/playwright/index.mjs
import { fileURLToPath } from "node:url";
const { chromium } = await import(process.argv[2] || "playwright");
const at = (p) => fileURLToPath(new URL("../" + p, import.meta.url));
const NAMES = {
  "Sample President": "Sam Rivera",
  "Sample Treasurer": "Maya Chen",
  "president@example.com": "sam@example.com",
  "treasurer@example.com": "maya@example.com",
  "resident@example.com": "dana@example.com",
  "Sample Resident": "Dana Brooks",
  "Sample Landlord": "Priya Shah",
  "Sample Owner Three": "Marcus Lee",
  "Sample overdue project": "Roof drain repair",
  "This is demo data.": "Clear the drains and reseal the flashing.",
  "Sample inspection": "Boiler inspection",
  "Sample filing": "Annual property registration",
  "Sample completed item": "Insurance renewal",
  "Sample item with no date": "Hallway painting",
  "Sample document": "Contractor estimate",
  "Sample Cleaning Co": "Northside Boiler Service",
  "Sample Electric": "Park Electric",
  "Sample City Portal": "City housing portal",
  "Sample Water Account": "Water and sewer",
  "Sample rotation.": "Each apartment takes two months.",
  "Sample common charges": "Common charges",
  "Sample Bank checking x4321": "Chase checking x4321",
  "Sample Manager": "Ray Ortiz",
};
const browser = await chromium.launch();
async function shoot(view, file, size, opts = {}) {
  const page = await browser.newPage({ viewport: size, deviceScaleFactor: opts.scale || 2 });
  await page.route("**/cdn.jsdelivr.net/**", (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
  await page.route("**/gravatar.com/**", (r) => r.fulfill({ status: 404, body: "" }));
  await page.route("**/config.js", (r) => r.fulfill({ status: 200, contentType: "text/javascript",
    body: 'window.CONDOBOARD_CONFIG = { SUPABASE_URL: "", SUPABASE_ANON_KEY: "", BUILDING_NAME: "14 Maple Street" };' }));
  await page.route("**/app.js", async (r) => {
    let js = await (await r.fetch()).text();
    for (const [from, to] of Object.entries(NAMES)) js = js.split(JSON.stringify(from)).join(JSON.stringify(to));
    await r.fulfill({ status: 200, contentType: "text/javascript", body: js });
  });
  await page.goto("http://localhost:8765/" + view);
  await page.waitForSelector("#stats .stat", { state: "attached" });
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    document.getElementById("demo-banner").hidden = true;
    document.getElementById("guide").hidden = true;
    document.querySelectorAll(".tab-admin").forEach((t) => { t.hidden = true; });
  });
  // The page itself, without the menu: from the top of the page to the end
  // of what it shows, or to the element named in opts.until.
  let clip;
  if (opts.page) {
    const box = await page.evaluate((until) => {
      const main = document.getElementById("main").getBoundingClientRect();
      const view = document.querySelector(".view:not([hidden])").getBoundingClientRect();
      const end = until ? document.querySelector(until).getBoundingClientRect().top - 8 : view.bottom + 24;
      return { x: main.left, y: main.top, width: main.width, height: end - main.top };
    }, opts.until || null);
    clip = box;
  }
  await page.screenshot({ path: at(file), clip });
  await page.close();
  console.log("wrote " + file);
}
await shoot("", "home-dashboard.png", { width: 1400, height: 860 }, { scale: 1.5 });
const size = { width: 1180, height: 1000 };
await shoot("tasks", "pictures/responsibilities.png", size, { page: true });
await shoot("billing", "pictures/billing.png", size, { page: true });
await shoot("schedules", "pictures/schedules.png", size, { page: true });
await shoot("people", "pictures/people.png", size, { page: true, until: "#resident-heading" });
await browser.close();
