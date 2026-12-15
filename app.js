/* 372 12th board tracker.
   Runs against Supabase when config.js is filled in, otherwise runs in demo
   mode with in-memory sample data so the interface can be previewed. */

(function () {
  "use strict";

  const CFG = window.CONDOBOARD_CONFIG || {};
  const CATEGORIES = [
    "Maintenance", "Inspections", "Financial", "Insurance",
    "Legal & Compliance", "Meetings", "Vendors & Contracts", "Other",
  ];
  const RECUR_LABEL = {
    none: "", monthly: "Monthly", quarterly: "Quarterly",
    semiannual: "Every 6 months", annual: "Yearly",
    biennial: "Every 2 years", three_year: "Every 3 years",
    four_year: "Every 4 years", five_year: "Every 5 years", ongoing: "Ongoing",
  };
  const RECUR_MONTHS = {
    monthly: 1, quarterly: 3, semiannual: 6, annual: 12,
    biennial: 24, three_year: 36, four_year: 48, five_year: 60,
  };
  // Stored values are open, done and canceled. The board sees them as
  // Active, Complete and Canceled. in_progress is a retired value that a
  // migration folds into open, and it reads as Active until then.
  const STATUS_LABEL = { open: "Active", in_progress: "Active", done: "Complete", canceled: "Canceled" };
  function isActive(t) { return t.status === "open" || t.status === "in_progress"; }
  // Ongoing work has no due date and is never marked done, only ended by
  // completing or canceling it in its dialog.
  function isOngoing(t) { return t.recurrence === "ongoing"; }
  const VENDOR_STATUS_LABEL = { contracted: "Under contract", recommended: "Recommended", past: "No longer used" };

  // ------------------------------------------------------------------
  // Data stores
  // ------------------------------------------------------------------
  const demoMode = !CFG.SUPABASE_URL || !CFG.SUPABASE_ANON_KEY;
  // Who is signed in, from /auth/me: their email, their buildings, the one
  // that is open and what they are in it. Null until start() has asked.
  let SESSION = null;
  const PRODUCT = "Self-Managed Building";
  function buildingName() { return (SESSION && SESSION.building && SESSION.building.name) || PRODUCT; }
  function buildingAddress() { return (SESSION && SESSION.building && SESSION.building.address) || ""; }
  function buildingSlug() { return buildingName().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "building"; }
  // A superadmin with no building open sees the admin page and nothing else.
  let adminOnlyMode = false;
  const adminOnly = () => adminOnlyMode;
  const MONTHS_SEED = ["January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"];

  function demoData() {
    const uid = () => crypto.randomUUID();
    const today = new Date();
    const d = (offsetDays) => {
      const x = new Date(today);
      x.setDate(x.getDate() + offsetDays);
      return ymd(x);
    };
    const members = [
      { id: uid(), name: "Sample President", email: "president@example.com", phone: "", apartment: "1" },
      { id: uid(), name: "Sample Treasurer", email: "treasurer@example.com", phone: "", apartment: "2" },
      { id: uid(), name: "Sample Resident", email: "resident@example.com", phone: "", apartment: "2", on_board: false },
    ];
    members.forEach((x) => { if (x.on_board === undefined) x.on_board = true; });
    const vendors = [
      { id: uid(), name: "Sample Cleaning Co", service: "Janitorial", website: "", notes: "", status: "contracted", cost: 500, cost_period: "monthly" },
      { id: uid(), name: "Sample Electric", service: "Electrician", website: "", notes: "", status: "recommended", cost: null, cost_period: null },
    ];
    const accounts = [
      { id: uid(), name: "Sample Water Account", category: "Utilities", account_number: "0000000000", portal_url: "https://example.com", username: "building@example.com", notes: "" },
      { id: uid(), name: "Sample City Portal", category: "City portal", account_number: null, portal_url: "https://example.com", username: "board@example.com", notes: "" },
    ];
    const roles = [
      { id: uid(), name: "President", member_id: members[0].id, position: 0 },
      { id: uid(), name: "Treasurer", member_id: members[1].id, position: 1 },
    ];
    const m = (i) => roles[i].id, v = (i) => vendors[i].id;
    const tasks = [
      { id: uid(), title: "Sample overdue project", description: "This is demo data.", category: "Maintenance", status: "open", priority: "high", due_date: d(-40), last_completed_on: "2019-01-01", recurrence: "none", estimated_cost: 4000, role_id: m(0), vendor_id: null, completed_at: null },
      { id: uid(), title: "Sample inspection", description: "", category: "Inspections", status: "open", priority: "normal", due_date: d(12), send_reminders: true, last_completed_on: null, recurrence: "annual", estimated_cost: 1500, role_id: m(1), vendor_id: v(0), completed_at: null },
      { id: uid(), title: "Sample filing", description: "", category: "Legal & Compliance", status: "open", priority: "high", due_date: d(60), last_completed_on: null, recurrence: "annual", estimated_cost: null, role_id: m(0), vendor_id: null, account_id: null, completed_at: null },
      { id: uid(), title: "Sample completed item", description: "", category: "Financial", status: "done", priority: "normal", due_date: d(-90), last_completed_on: null, recurrence: "none", estimated_cost: null, role_id: m(1), vendor_id: null, completed_at: new Date(today.getTime() - 88 * 864e5).toISOString() },
      { id: uid(), title: "Sample canceled item", description: "", category: "Maintenance", status: "canceled", priority: "normal", due_date: d(20), last_completed_on: null, recurrence: "none", estimated_cost: null, role_id: null, vendor_id: null, completed_at: null },
      { id: uid(), title: "Sample item with no date", description: "", category: "Financial", status: "open", priority: "normal", due_date: null, last_completed_on: null, recurrence: "annual", estimated_cost: 150, role_id: null, vendor_id: null, completed_at: null },
    ];
    const links = [
      { id: uid(), title: "Sample document", url: "https://example.com", kind: "document", responsibility_id: tasks[0].id, vendor_id: null, account_id: null },
    ];
    const settings = { id: 1, reminders_enabled: false, due_notices_enabled: false, schedule_reminders_enabled: false,
      frequency: "monthly", send_weekday: 1, send_day_of_month: 1, delivery_mode: "digest",
      digest_email: "board@example.com", last_sent_at: null };
    const schedules = [{ id: uid(), name: "Trash and recycling", description: "Sample rotation.", position: 0,
      remind_days: [2, 5], remind_hour: 7 }];
    const scheduleSlots = [1, 3, 5, 7, 9, 11].map((mo, i) => ({
      id: uid(), schedule_id: schedules[0].id,
      label: MONTHS_SEED[mo - 1] + "/" + MONTHS_SEED[mo],
      responsible: String(i + 1), description: null, repeats_yearly: true, position: i,
    }));
    const slotRanges = scheduleSlots.map((x, i) => ({
      id: uid(), slot_id: x.id, position: 0,
      start_date: "2024-" + String(2 * i + 1).padStart(2, "0") + "-01",
      end_date: ymd(new Date(2024, 2 * i + 2, 0)),
    }));
    const slotPeople = [
      { id: uid(), slot_id: scheduleSlots[1].id, member_id: members[1].id, muted: false, position: 0 },
      { id: uid(), slot_id: scheduleSlots[1].id, member_id: members[2].id, muted: false, position: 1 },
    ];
    const secrets = [{ account_id: accounts[0].id, password: "sample-password" }];
    const fixtures = [
      { id: uid(), name: "Sample Paint", category: "Paint", brand: "Sample Brand", code: "123",
        location: "Walls", url: "https://example.com", image_url: null, color_hex: "#E0DFD7", notes: "", position: 0 },
      { id: uid(), name: "Sample Light", category: "Lighting", brand: "Sample Brand", code: null,
        location: "Hallway", url: "https://example.com", color_hex: null, notes: "", position: 1 },
    ];
    const contacts = [
      { id: uid(), vendor_id: vendors[0].id, name: "Sample Manager", email: "office@example.com", phone: "(555) 010-4411", is_primary: true, position: 0 },
      { id: uid(), vendor_id: vendors[0].id, name: "Sample Billing", label: "Billing", email: "billing@example.com", phone: null, is_primary: false, position: 1 },
      { id: uid(), vendor_id: vendors[1].id, name: "Sample Electrician", email: "info@example.com", phone: null, is_primary: true, position: 0 },
    ];
    tasks[2].account_id = accounts[1].id;

    // Billing. Three sample apartments, one repeating charge, and invoices
    // in every state.
    // The building's apartments, each with its billing record, as the
    // database's apartments_after() makes them.
    const apartments = ["1", "2", "3", "4", "5", "6"].map((name) => ({ id: uid(), name }));
    const units = apartments.map((a, i) => ({
      id: uid(), name: ["Sample Owner One", "Sample Owner Two", "Sample Owner Three"][i] || "",
      apartment: a.name, apartment_id: a.id, position: i, autopay: i === 1,
      pm_id: i === 1 ? "demo" : null, pm_label: i === 1 ? "Sample Bank checking x4321" : null,
    }));
    members[0].billing_unit_id = units[0].id;
    members.push({ id: uid(), name: "Sample Landlord", email: "landlord@example.com", phone: "", apartment: "1",
      on_board: false, lives_here: false, billing_unit_id: units[0].id });
    members[1].billing_unit_id = units[1].id;
    members[2].billing_unit_id = units[1].id;
    const plans = [{ id: uid(), name: "Sample common charges", frequency: "monthly", first_due: d(-50),
      issue_days_before: 10, ends_on: null, increase_percent: 2.2, next_increase_on: d(200), active: true,
      increase_months: 12, increase_kind: "percent", increase_cents: null, increase_starts_on: d(200) }];
    const planAmounts = units.slice(0, 3).map((u, i) => ({ id: uid(), plan_id: plans[0].id, unit_id: u.id, amount_cents: 40000 + i * 5000 }));
    let num = 1000;
    const inv = (u, days, status, extra) => Object.assign({
      id: uid(), number: ++num, unit_id: units[u].id, plan_id: plans[0].id, description: "Sample common charges",
      amount_cents: planAmounts[u].amount_cents, issued_on: d(days - 10), due_date: d(days), status,
      paid_on: status === "paid" ? d(days) : null, emailed_at: today.toISOString(),
    }, extra || {});
    const invoices = [
      inv(0, -50, "paid"), inv(1, -50, "paid"), inv(2, -50, "paid"),
      inv(0, -20, "open"), inv(1, -20, "paid"), inv(2, -20, "processing"),
      inv(0, 10, "open"), inv(1, 10, "open"), inv(2, 10, "open", { emailed_at: null }),
      inv(2, 30, "void", { plan_id: null, description: "Sample assessment", amount_cents: 120000 }),
    ];
    const payments = invoices.filter((i) => i.status === "paid" || i.status === "processing").map((i, k) => ({
      id: uid(), invoice_id: i.id, unit_id: i.unit_id, amount_cents: i.amount_cents, fee_cents: 0,
      method: k === 0 ? "manual" : "bank", note: k === 0 ? "Check 1042" : null,
      status: i.status === "paid" ? "succeeded" : "processing",
      created_at: new Date(i.due_date + "T12:00:00").toISOString(),
      settled_at: i.status === "paid" ? new Date(i.due_date + "T12:00:00").toISOString() : null,
    }));
    const billing = { id: 1, enabled: false, cards_enabled: true, card_percent: 2.9, card_fixed_cents: 30,
      manager_person_id: members[1].id };

    return { members, roles, vendors, contacts, tasks, links, accounts, settings, schedules, scheduleSlots,
      slotRanges, slotPeople, secrets, fixtures, units, plans, planAmounts, invoices, payments, billing, apartments };
  }

  const TABLE = {
    members: "board_members", roles: "board_roles", vendors: "vendors",
    tasks: "responsibilities", links: "links", accounts: "accounts",
    settings: "reminder_settings", apartments: "apartments",
    schedules: "schedules", scheduleSlots: "schedule_slots", fixtures: "fixtures",
    contacts: "vendor_contacts", slotRanges: "schedule_slot_ranges", slotPeople: "schedule_slot_people",
    secrets: "account_secrets",
    units: "billing_units", plans: "billing_plans", planAmounts: "billing_plan_amounts",
    invoices: "billing_invoices", payments: "billing_payments", billing: "billing_settings",
  };

  function makeDemoStore() {
    // In demo mode the app state (S) is the only copy of the data and the UI
    // maintains it after each operation, so the store just hands back rows.
    return {
      async load() { return demoData(); },
      async loadBilling() { return {}; },
      async insert(_kind, row) { return Object.assign({ id: crypto.randomUUID() }, row); },
      async update(_kind, _id, patch) { return patch; },
      async upsert(_kind, row) { return row; },
      async remove(_kind, _id) {},
      // Nothing is stored in demo mode, so the picture lives for this page only.
      async upload(_bucket, file) { return URL.createObjectURL(file); },
    };
  }

  function makeSupabaseStore() {
    if (!window.supabase || !window.supabase.createClient) {
      throw new Error("The Supabase library did not load. Check the network connection, " +
        "or whether the script tag at the bottom of index.html is being blocked.");
    }
    const client = window.supabase.createClient(apiBase(), CFG.SUPABASE_ANON_KEY);
    async function q(promise) {
      const { data, error } = await promise;
      if (error) throw new Error(error.message);
      return data;
    }
    return {
      async load() {
        const [members, vendors, tasks, links, accounts, settings, schedules, scheduleSlots, fixtures, roles, contacts,
          slotRanges, slotPeople, secrets, apartments] = await Promise.all([
          q(client.from(TABLE.members).select("*").order("name")),
          q(client.from(TABLE.vendors).select("*").order("name")),
          q(client.from(TABLE.tasks).select("*").order("due_date", { ascending: true, nullsFirst: false })),
          q(client.from(TABLE.links).select("*")),
          reader() ? Promise.resolve([]) : q(client.from(TABLE.accounts).select("*").order("name")),
          // Non fatal: if the settings migration has not been applied yet the
          // rest of the app should still load, with defaults in the form.
          q(client.from(TABLE.settings).select("*")).catch(() => []),
          q(client.from(TABLE.schedules).select("*").order("position")).catch(() => []),
          q(client.from(TABLE.scheduleSlots).select("*").order("position")).catch(() => []),
          q(client.from(TABLE.fixtures).select("*").order("position")).catch(() => []),
          q(client.from(TABLE.roles).select("*").order("position")).catch(() => []),
          q(client.from(TABLE.contacts).select("*").order("position")).catch(() => []),
          q(client.from(TABLE.slotRanges).select("*").order("position")).catch(() => []),
          q(client.from(TABLE.slotPeople).select("*").order("position")).catch(() => []),
          // Empty without the proxy, since the anon key cannot read this table.
          secretsAvailable && !reader() ? q(client.from(TABLE.secrets).select("*")).catch(() => []) : Promise.resolve([]),
          reader() ? Promise.resolve([]) : q(client.from(TABLE.apartments).select("*")).catch(() => []),
        ]);
        return Object.assign({
          members, roles, vendors, contacts, tasks, links, accounts,
          settings: settings[0] || null, schedules, scheduleSlots, fixtures, slotRanges, slotPeople, secrets, apartments,
        }, billingAvailable && !reader() ? await this.loadBilling() : {});
      },
      // The billing tables, which only the proxy can read. Loaded again
      // after anything changes at Stripe.
      async loadBilling() {
        const none = () => [];
        const [units, plans, planAmounts, invoices, payments, billing] = await Promise.all([
          q(client.from(TABLE.units).select("*").order("position")).catch(none),
          q(client.from(TABLE.plans).select("*").order("created_at")).catch(none),
          q(client.from(TABLE.planAmounts).select("*")).catch(none),
          q(client.from(TABLE.invoices).select("*").order("due_date", { ascending: false })).catch(none),
          q(client.from(TABLE.payments).select("*").order("created_at")).catch(none),
          q(client.from(TABLE.billing).select("*")).catch(none),
        ]);
        return { units, plans, planAmounts, invoices, payments, billing: billing[0] || null };
      },
      async insert(kind, row) {
        return (await q(client.from(TABLE[kind]).insert(row).select()))[0];
      },
      async update(kind, id, patch) {
        return (await q(client.from(TABLE[kind]).update(patch).eq("id", id).select()))[0];
      },
      async upsert(kind, row) {
        return (await q(client.from(TABLE[kind]).upsert(row).select()))[0];
      },
      async remove(kind, id) {
        await q(client.from(TABLE[kind]).delete().eq("id", id));
      },
      // Puts a file in a public Storage bucket and returns its address.
      async upload(bucket, file) {
        const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
        const path = crypto.randomUUID() + "." + ext;
        const { error } = await client.storage.from(bucket).upload(path, file, { contentType: file.type });
        if (error) throw new Error(error.message);
        // Saved with the real Supabase address, so the picture also shows
        // where the proxy is not in the way, such as in an email.
        return client.storage.from(bucket).getPublicUrl(path).data.publicUrl
          .replace(apiBase(), CFG.SUPABASE_URL.replace(/\/$/, ""));
      },
    };
  }

  // The site reaches Supabase only through the Pages Function at /api/sb,
  // which checks the login and names the building. Row level security
  // shows each request its own building's rows, so no query here filters
  // by building. The anon key in config.js opens nothing.
  function apiBase() {
    return location.origin + "/api/sb";
  }
  // Passwords are only shown and saved where the anon key is not in use.
  // Stored passwords are for the building's own board. start() sets this:
  // false for a superadmin looking in, and when the site has no key for them.
  let secretsAvailable = true;

  // Built lazily, on first use.
  let store = null;
  function getStore() {
    if (!store) store = demoMode ? makeDemoStore() : makeSupabaseStore();
    return store;
  }

  // ------------------------------------------------------------------
  // State and helpers
  // ------------------------------------------------------------------
  let S = { members: [], roles: [], vendors: [], contacts: [], tasks: [], links: [], accounts: [], apartments: [],
    settings: null, schedules: [], scheduleSlots: [], slotRanges: [], slotPeople: [], secrets: [], fixtures: [],
    units: [], plans: [], planAmounts: [], invoices: [], payments: [], billing: null };
  const $ = (id) => document.getElementById(id);

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  // Dates are local, so "today" does not roll over early in the evening.
  function ymd(d) {
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") +
      "-" + String(d.getDate()).padStart(2, "0");
  }
  function todayStr() { return ymd(new Date()); }
  function daysUntil(dateStr) {
    if (!dateStr) return null;
    const a = new Date(todayStr() + "T00:00:00");
    const b = new Date(dateStr + "T00:00:00");
    return Math.round((b - a) / 864e5);
  }
  function fmtDate(dateStr) {
    if (!dateStr) return "";
    return new Date(dateStr + "T00:00:00")
      .toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  }
  function fmtMoney(n) {
    if (n == null || n === "") return "";
    return Number(n).toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 2 });
  }
  function dueText(t) {
    if (t.status === "canceled") return { text: "Canceled", cls: "" };
    if (isOngoing(t) && isActive(t)) return { text: "Ongoing", cls: "" };
    if (t.status === "done") {
      const when = t.completed_at ? ymd(new Date(t.completed_at)) : t.due_date;
      return { text: when ? "Completed " + fmtDate(when) : "Completed", cls: "" };
    }
    const n = daysUntil(t.due_date);
    if (n == null) return { text: "No date set", cls: "" };
    if (n < 0) {
      const yrs = Math.floor(Math.abs(n) / 365);
      const how = yrs >= 1 ? yrs + (yrs === 1 ? " year" : " years") + " overdue"
                           : Math.abs(n) + " days overdue";
      return { text: how + ", was due " + fmtDate(t.due_date), cls: "overdue" };
    }
    if (n === 0) return { text: "Due today", cls: "soon" };
    if (n === 1) return { text: "Due tomorrow", cls: "soon" };
    if (n <= 30) return { text: "Due in " + n + " days, " + fmtDate(t.due_date), cls: "soon" };
    return { text: "Due " + fmtDate(t.due_date), cls: "" };
  }
  function memberById(id) { return S.members.find((m) => m.id === id); }
  // Residents are people records that are not on the board. They can be on
  // schedules but cannot hold roles. A person who is not on the board and
  // does not live in the building is a non-resident owner: shown in their
  // own group and never offered on a schedule.
  function onBoard(m) { return m.on_board !== false; }
  function livesHere(m) { return onBoard(m) || m.lives_here !== false; }
  function boardMembers() { return S.members.filter(onBoard); }
  // Someone on People who is not on the board, a resident or an owner,
  // reads the building's pages and changes nothing but their own details
  // and the done state of a responsibility they hold. The proxy and the
  // database enforce that. This only decides what to draw.
  function reader() { return !!(SESSION && SESSION.role && !SESSION.role.board && SESSION.role.reader); }
  function myId() { return (SESSION && SESSION.role && SESSION.role.member_id) || null; }
  function myTasks() { const id = myId(); return id ? S.tasks.filter((t) => isActive(t) && memberOfTask(t) === id) : []; }
  function mySlotPeople() { const id = myId(); return id ? S.slotPeople.filter((p) => p.member_id === id) : []; }
  // The Notifications page is the board's, and also shows a resident or
  // an owner what they are emailed, once there is something to show.
  function seesNotices() { return !reader() || myTasks().length > 0 || mySlotPeople().length > 0; }
  function applyRole() {
    const ro = reader();
    document.body.classList.toggle("read-only", ro);
    const hide = (tab, off) => document.querySelectorAll('.tab[data-tab="' + tab + '"]').forEach((t) => { t.hidden = off; });
    hide("accounts", ro);
    hide("apartments", ro);
    hide("general", ro);
    hide("notifications", !seesNotices());
    syncNavGroups();
  }

  // ---------------- menu groups ----------------
  // Tasks, Directory, Building and Settings open and close, and only the
  // group holding the open page starts open. Opening a page opens its
  // group, and otherwise a group stays as it was left. The left menu and
  // the phone's menu follow the same state.
  function setNavGroup(name, open) {
    document.querySelectorAll('.nav-group[data-group="' + name + '"]').forEach((g) => {
      g.querySelector(".nav-toggle").setAttribute("aria-expanded", String(open));
      g.querySelector(".nav-items").hidden = !open;
    });
  }
  // A group with none of its pages left for this person is hidden, and a
  // closed group holding the open page is marked.
  function syncNavGroups() {
    document.querySelectorAll(".nav-group").forEach((g) => {
      g.hidden = ![...g.querySelectorAll(".tab")].some((t) => !t.hidden);
      g.classList.toggle("has-active", !!g.querySelector(".tab.active"));
    });
  }
  document.querySelectorAll(".nav-toggle").forEach((b) => b.addEventListener("click", () => {
    setNavGroup(b.closest(".nav-group").dataset.group, b.getAttribute("aria-expanded") !== "true");
  }));
  function roleById(id) { return S.roles.find((r) => r.id === id); }
  function sortedRoles() {
    return S.roles.slice().sort((a, b) =>
      (a.position || 0) - (b.position || 0) || a.name.localeCompare(b.name));
  }
  function roleLabel(r) {
    const m = memberById(r.member_id);
    return r.name + ", " + (m ? m.name : "vacant");
  }
  function rolesOf(memberId) { return sortedRoles().filter((r) => r.member_id === memberId); }
  function tasksOfMember(memberId) {
    const ids = rolesOf(memberId).map((r) => r.id);
    return S.tasks.filter((t) => isActive(t) && ids.includes(t.role_id));
  }
  function vendorById(id) { return S.vendors.find((v) => v.id === id); }
  function accountById(id) { return S.accounts.find((a) => a.id === id); }
  // People's pictures come from Gravatar, keyed by a SHA-256 of the email.
  // The first letter of the first name sits underneath and shows whenever
  // there is no picture, the request fails, or hashing is unavailable.
  const gravatar = new Map();     // email -> hash
  const noGravatar = new Set();   // hashes that came back with no picture
  function emailKey(m) { return String((m && m.email) || "").trim().toLowerCase(); }
  async function hashEmails() {
    if (!window.crypto || !crypto.subtle) return;
    // The signed in person too, for the account menu. An owner who is not
    // on the board is not among the members this page can load.
    for (const m of S.members.concat(ME && ME.email ? [{ email: ME.email }] : [])) {
      const key = emailKey(m);
      if (!key || gravatar.has(key)) continue;
      try {
        const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
        gravatar.set(key, Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join(""));
      } catch (e) { return; }
    }
  }
  function avatar(m, cls) {
    const hash = gravatar.get(emailKey(m));
    const img = hash && !noGravatar.has(hash)
      ? '<img src="https://gravatar.com/avatar/' + hash + '?s=128&d=404" data-h="' + hash +
        '" alt="" loading="lazy" referrerpolicy="no-referrer">'
      : "";
    return '<span class="avatar' + (cls ? " " + cls : "") + '" aria-hidden="true">' +
      esc(String(m.name || "").trim().charAt(0).toUpperCase()) + img + "</span>";
  }
  // Error events do not bubble, so this listens in the capture phase.
  document.addEventListener("error", (e) => {
    const el = e.target;
    if (el && el.tagName === "IMG" && el.dataset.h) { noGravatar.add(el.dataset.h); el.remove(); }
  }, true);
  function advanceDate(dateStr, recurrence, steps) {
    const months = RECUR_MONTHS[recurrence];
    if (!months || !dateStr) return null;
    const d = new Date(dateStr + "T00:00:00");
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + months * (steps || 1));
    const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, lastDay));
    return ymd(d);
  }
  // The next due date after completing a repeating item today. Steps from the
  // old due date so the day of the month holds, and skips any cycles already
  // in the past. With no due date it counts from today.
  function nextDue(dueDate, recurrence) {
    const from = dueDate || todayStr();
    for (let k = 1; k < 600; k++) {
      const d = advanceDate(from, recurrence, k);
      if (!d || d > todayStr()) return d;
    }
    return null;
  }
  function isRecurring(t) { return !!RECUR_MONTHS[t.recurrence]; }
  function safeUrl(u) {
    const s = String(u || "").trim();
    return /^https?:\/\//i.test(s) ? s : "https://" + s;
  }

  let toastTimer = null;
  // A toast hides itself after four seconds, unless it says something is
  // under way, such as Processing, which stays until the next toast.
  function toast(msg, isErr, stay) {
    const el = $("toast");
    el.textContent = msg;
    el.className = "toast" + (isErr ? " err" : "");
    el.hidden = false;
    clearTimeout(toastTimer);
    if (!stay) toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
  }
  function fail(err) {
    console.error(err);
    toast("Something went wrong. " + err.message, true);
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------
  // Home's tables. Each row opens its responsibility: the title is a
  // button for the keyboard, and the whole row answers the mouse.
  function holderName(t) {
    const r = roleById(t.role_id);
    const m = r && memberById(r.member_id);
    return m ? m.name : r ? r.name + ", vacant" : "Unassigned";
  }
  // How far off a date is, in words, for the Needs attention table.
  function dueWords(t) {
    const n = daysUntil(t.due_date);
    if (n == null) return "";
    if (n < 0) {
      const yrs = Math.floor(-n / 365);
      return yrs >= 1 ? yrs + (yrs === 1 ? " year" : " years") + " overdue" : -n + (n === -1 ? " day" : " days") + " overdue";
    }
    return n === 0 ? "Due today" : n === 1 ? "Due tomorrow" : "Due in " + n + " days";
  }
  function doneButton(t) {
    return !isActive(t) || isOngoing(t) || (reader() && memberOfTask(t) !== myId()) ? ""
      : '<button type="button" class="btn-done" data-done="' + t.id + '" aria-label="Mark done">' +
        '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">' +
        '<path d="M2.5 8.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="2.2" ' +
        'stroke-linecap="round" stroke-linejoin="round"/></svg>Done</button>';
  }
  // cols: the headings after Responsibility, and a cell for each.
  function dashTable(id, rows, cols, empty) {
    const h = $(id + "-h");
    h.innerHTML = h.textContent.replace(/\s*\d+$/, "") + (rows.length ? ' <span class="dash-count">' + rows.length + "</span>" : "");
    $(id).innerHTML = !rows.length ? '<p class="none">' + empty + "</p>"
      : '<div class="table-wrap"><table class="table dash-table"><thead><tr><th scope="col">Responsibility</th>' +
        cols.map((c) => '<th scope="col"' + (c.cls ? ' class="' + c.cls + '"' : "") + ">" + c.head + "</th>").join("") +
        "</tr></thead><tbody>" + rows.map((x) => {
          const t = x.t || x;
          return '<tr data-task="' + t.id + '"><td><button type="button" class="row-open">' + esc(t.title) + "</button></td>" +
            cols.map((c) => "<td" + (c.cls ? ' class="' + c.cls + '"' : "") + ">" + c.cell(x) + "</td>").join("") + "</tr>";
        }).join("") + "</tbody></table></div>";
  }

  // ---------------- getting started ----------------
  // A short list on Home of what someone new has to do, by role, that ticks
  // itself off from the data: the board's setup of the building, an owner's
  // bank and autopay, and for anyone the pages that are theirs. Evan asked
  // for it on 2026-12-11. Hide puts it away in this browser. Once everything
  // is done it goes away by itself. The tour restarts it: the pages to look
  // at count again, and it stays up, ticked or not, until Hide.
  function guideKey() {
    return "smb-guide:" + ((SESSION && SESSION.building && SESSION.building.id) || "demo") + ":" + (myId() || "me");
  }
  function guideState() {
    try { return JSON.parse(localStorage.getItem(guideKey()) || "{}") || {}; } catch (e) { return {}; }
  }
  function guideSave(st) {
    try { localStorage.setItem(guideKey(), JSON.stringify(st)); } catch (e) { /* storage is off */ }
  }
  function guideSeen(view) {
    const st = guideState();
    if (st.seen && st.seen[view]) return;
    st.seen = Object.assign({}, st.seen, { [view]: 1 });
    guideSave(st);
  }
  function guideSteps() {
    const steps = [];
    const add = (title, done, path, label) => steps.push({ title, done: !!done, path, label });
    const me = myId() ? memberById(myId()) : null;
    const seen = guideState().seen || {};
    if (adminOnly()) return steps;
    if (me) add("Add your phone number", me.phone, "account", "Your account");
    if (!reader()) {
      add("Add the building's apartments", S.apartments.length, "apartments", "Apartments");
      add("Add the board's roles and who holds each", S.roles.some((r) => r.member_id), "people", "People");
      add("Invite your board, owners and residents",
        S.members.some((m) => m.id !== myId() && (m.invited_at || m.signed_in_at)), "people", "People");
      add("Add the building's responsibilities", S.tasks.length, "tasks", "Responsibilities");
      add("Add your vendors", S.vendors.length, "vendors", "Vendors");
      add("Choose which emails go out", S.settings &&
        (S.settings.reminders_enabled || S.settings.due_notices_enabled || S.settings.schedule_reminders_enabled), "notifications", "Notifications");
      if (billingAvailable) {
        add("Choose who manages billing", managerMember(), "billing/settings", "Billing settings");
        add("Connect the building's Stripe account", demoMode || (ME && ME.stripe && (ME.stripe.connected || ME.stripe.legacy)),
          "billing/settings", "Billing settings");
        add("Add each apartment's owners", (S.units || []).some((u) => peopleOfUnit(u.id).length), "billing", "Billing");
      }
    } else {
      if (myTasks().length) add("See the responsibilities you hold", seen.tasks, "tasks", "Responsibilities");
      if (mySlotPeople().length) add("See your turns on the schedules", seen.schedules, "schedules", "Schedules");
      add("Look through the building's directory", seen.board, "people", "People");
    }
    if (billingAvailable && ME && ME.unit) {
      add("Add your bank account for common charges", ME.unit.bank, "mine/account", "Your apartment");
      add("Turn on autopay", ME.unit.autopay, "mine/account", "Your apartment");
    }
    return steps;
  }
  // The foot of the menu has Take the tour. Getting started on Home is a
  // line with how many steps are done and the next one, over a full width
  // bar. Pressing the title or the bar shows the steps, each step left a row
  // that goes where it is done. Evan's design, 2026-12-15.
  function renderNavGuide() {
    document.querySelectorAll("[data-nav-guide]").forEach((box) => { box.hidden = adminOnly(); });
  }
  document.querySelectorAll("[data-guide-tour]").forEach((b) => b.addEventListener("click", () => { closeSidebar(); startTour(); }));
  const GUIDE_CHECK = '<svg viewBox="0 0 16 16" focusable="false"><path d="M2.5 8.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  function renderGuide() {
    const steps = guideSteps();
    const done = steps.filter((x) => x.done).length;
    renderNavGuide();
    const st = guideState();
    $("guide").hidden = !steps.length || (done === steps.length && !st.restarted);
    if ($("guide").hidden) return;
    $("guide-count").textContent = done + " of " + steps.length;
    $("guide-fill").style.width = Math.round(100 * done / steps.length) + "%";
    const next = steps.find((x) => !x.done);
    $("guide-next").innerHTML = next
      ? 'Next step: <button type="button" class="guide-next-go" data-guide-go="' + esc(next.path) + '">' + esc(next.title) + "</button>"
      : "All done.";
    const open = !!st.open;
    $("guide-list").hidden = !open;
    $("guide-toggle").setAttribute("aria-expanded", String(open));
    $("guide-list").innerHTML = steps.map((x, i) => {
      const inner = '<span class="guide-mark" aria-hidden="true">' + (x.done ? GUIDE_CHECK : i + 1) + "</span>" +
        '<span class="guide-title">' + esc(x.title) + (x.done ? '<span class="visually-hidden">, done</span>' : "") + "</span>";
      return '<li class="guide-step' + (x.done ? " done" : "") + '">' + (x.done ? '<span class="guide-row">' + inner + "</span>"
        : '<button type="button" class="guide-row" data-guide-go="' + esc(x.path) + '">' + inner + "</button>") + "</li>";
    }).join("");
  }
  $("guide").addEventListener("click", (e) => {
    if (e.target.closest("#guide-toggle, #guide-bar")) {
      const st = guideState();
      if (st.open) delete st.open; else st.open = true;
      guideSave(st);
      renderGuide();
      return;
    }
    const b = e.target.closest("[data-guide-go]");
    if (!b) return;
    if (b.dataset.guideGo === "account") { openMeModal(); return; }
    try { history.pushState(null, "", "/" + b.dataset.guideGo + location.search); } catch (err) { /* file:// */ }
    route();
  });

  // ---------------- the tour ----------------
  // A walk through the site for the person's role, asked for by Evan on
  // 2026-12-11 when the checklist alone was not a tutorial. Each step opens
  // a page, rings one part of it and says in a sentence or two what it is
  // for. It starts by itself the first time someone opens their building
  // (role.first from /auth/me), and Take the tour at the foot of the menu
  // starts it again. It ends on Home with Getting started showing. While it runs
  // the mask takes every click and the card holds the focus.
  function tourSteps() {
    const board = !reader();
    const T = (path, target, title, text) => ({ path, target, title, text });
    const steps = [
      T("", null, "Welcome to " + buildingName(), board
        ? "A short tour of where things are and what the board does here. Skip it any time, and find it again at the foot of the menu."
        : "A short tour of what you can see and do here. Skip it any time, and find it again at the foot of the menu."),
      T("", "#stats", "Home", "What needs attention across the building: what is overdue, what is due soon, and what was done recently."),
      T(null, ["#tabs", "#menu-open"], "The menu", "Every page is here, in groups. Press a group's name to open it."),
      T("tasks", ["#view-tasks .table-wrap", "#btn-new-task"], "Responsibilities", board
        ? "Every job the building has to do. Each is assigned to a board role, so it stays put when the board changes, and whoever holds it is emailed before it is due. Marking a repeating one done moves it to its next date."
        : "What the building has to do and who has it. When one is yours, mark it done here."),
      T("schedules", ["#schedule-list > *", "#btn-new-schedule", "#view-schedules"], "Schedules", board
        ? "Rotations like trash, by apartment. The people on duty get a reminder email on the days you choose."
        : "Rotations like trash, by apartment. When it is your turn, a reminder email comes to you."),
    ];
    if (board) steps.push(T("apartments", ["#apartment-wrap", "#btn-new-apartment"], "Apartments",
      "Every apartment in the building. Add them first, since each person's apartment is chosen from this list."));
    steps.push(
      T("people", board ? ["#btn-invite"] : ["#member-grid"], "People", board
        ? "The board, owners and residents. Invite someone here and they sign in with their email. Roles say who holds what."
        : "Who is on the board, and who lives in the building."),
      T("vendors", board ? ["#btn-new-vendor"] : ["#vendor-grid-contracted", "#view-vendors"], "Vendors", board
        ? "Contractors and service companies, with their contacts, costs and documents."
        : "The contractors and service companies the building uses, with how to reach them."),
      T(null, ['#tabs .nav-group[data-group="building"]', "#menu-open"], "Building", board
        ? "Fixtures lists the paint colors, fittings and appliances. Accounts keeps the building's utility and city logins, with passwords hidden until someone on the board opens them."
        : "Fixtures lists the paint colors, fittings and appliances, for repairs and touch ups."));
    if (billingAvailable && board) {
      steps.push(T("billing", "#billing-tabs", "Billing", "Common charges for each apartment: invoices, payments and recurring charges. Settings is where the banking holder connects the building's Stripe account."));
    } else if (billingAvailable && ME && ME.unit) {
      steps.push(T("mine", ["#billing-mine .bill-top", "#billing-mine"], "Billing", "Your apartment's common charges. Add a bank account and turn on autopay, or pay an invoice by bank or card."));
    }
    if (seesNotices()) {
      steps.push(board
        ? T("notifications", "#settings-form", "Notifications", "Choose which emails go out: a monthly summary, notices when something is due, and schedule reminders.")
        : T("notifications", ["#my-notices", "#view-notifications"], "Notifications", "The reminder emails that come to you."));
    }
    steps.push(T(null, "#global-search", "Search", "Find anything in the building, or any page, by typing here. Press / to jump to it."));
    steps.push(T(null, "#user-btn", "Your account", "Change your name, phone or email, or sign out."));
    if (guideSteps().length) {
      steps.push(T("", "#guide", "Getting started", board
        ? "What is left to set up the building. Press it to see the steps. Each ticks itself off once it is done, and goes where it is done."
        : "What is left for you to do. Each step ticks itself off once it is done."));
      steps.push(T(null, ["#sidenav [data-nav-guide]", "#menu-open"], "This tour", "Take it again any time from the foot of the menu."));
    }
    return steps;
  }
  let tour = null;
  function tourGo(path) {
    if (path === null) return;
    // route() leaves Home's address alone, so Home is opened directly.
    if (path === "") {
      if (viewAs === "owner") { viewAs = "board"; renderBilling(); }
      if (currentView !== "dashboard") showView("dashboard");
      return;
    }
    try { history.pushState(null, "", "/" + path + location.search); } catch (e) { /* file:// */ }
    route();
  }
  function tourTarget(step) {
    for (const sel of [].concat(step.target || [])) {
      const el = document.querySelector(sel);
      if (el && el.getClientRects().length && el.getBoundingClientRect().width > 0) return el;
    }
    return null;
  }
  function startTour() {
    if (adminOnly()) return;
    closeUserMenu(false);
    // Getting started shows at the end, even when everything on it is done.
    guideSave({ restarted: true, toured: guideState().toured });
    tour = { steps: tourSteps(), i: 0, el: null };
    $("tour-mask").hidden = false;
    $("tour-card").hidden = false;
    document.addEventListener("keydown", tourKey, true);
    window.addEventListener("resize", placeTour);
    window.addEventListener("scroll", placeTour, true);
    showTourStep();
  }
  function showTourStep() {
    const step = tour.steps[tour.i], n = tour.steps.length;
    tourGo(step.path);
    $("tour-count").textContent = "Step " + (tour.i + 1) + " of " + n;
    $("tour-title").textContent = step.title;
    $("tour-text").textContent = step.text;
    $("tour-back").hidden = tour.i === 0;
    $("tour-next").textContent = tour.i === n - 1 ? "Finish" : "Next";
    tour.el = null;
    placeTour();
    requestAnimationFrame(() => {
      if (!tour) return;
      const el = tourTarget(step);
      if (el && !el.closest(".sidenav, .topbar")) {
        const b = el.getBoundingClientRect();
        if (b.top < 70 || b.bottom > innerHeight - 16) el.scrollIntoView({ block: b.height < innerHeight - 200 ? "center" : "start" });
      }
      tour.el = el;
      placeTour();
      $("tour-title").focus();
    });
  }
  // The ring goes round the step's part of the page, and the card beside it
  // where it covers nothing: below, above, right, left, else the corner.
  // With nothing to ring the card sits in the middle over a dimmed page. On
  // a phone the stylesheet puts the card at the bottom.
  function placeTour() {
    if (!tour) return;
    const el = tour.el, ring = $("tour-ring"), card = $("tour-card");
    $("tour-mask").classList.toggle("dim", !el);
    ring.hidden = !el;
    let r = null;
    if (el) {
      const b = el.getBoundingClientRect(), pad = 6;
      r = { left: Math.max(4, b.left - pad), top: Math.max(4, b.top - pad),
        right: Math.min(innerWidth - 4, b.right + pad), bottom: Math.min(innerHeight - 4, b.bottom + pad) };
      Object.assign(ring.style, { left: r.left + "px", top: r.top + "px",
        width: Math.max(0, r.right - r.left) + "px", height: Math.max(0, r.bottom - r.top) + "px" });
    }
    const cw = card.offsetWidth, ch = card.offsetHeight, m = 16;
    const clampX = (x) => Math.min(Math.max(m, x), innerWidth - cw - m);
    const clampY = (y) => Math.min(Math.max(m, y), innerHeight - ch - m);
    const fits = (p) => p.x >= m && p.y >= m && p.x + cw <= innerWidth - m && p.y + ch <= innerHeight - m;
    const clear = (p) => !r || p.x >= r.right || p.x + cw <= r.left || p.y >= r.bottom || p.y + ch <= r.top;
    const corner = { x: innerWidth - cw - m, y: innerHeight - ch - m };
    const pos = !r ? { x: (innerWidth - cw) / 2, y: (innerHeight - ch) / 2 }
      : [{ x: clampX(r.left), y: r.bottom + 12 }, { x: clampX(r.left), y: r.top - ch - 12 },
        { x: r.right + 12, y: clampY(r.top) }, { x: r.left - cw - 12, y: clampY(r.top) }, corner]
        .find((p) => fits(p) && clear(p)) || corner;
    card.style.left = Math.max(m, pos.x) + "px";
    card.style.top = Math.max(m, pos.y) + "px";
  }
  function tourKey(e) {
    if (!tour) return;
    // Nothing underneath reacts to a key while the tour runs.
    e.stopPropagation();
    if (e.key === "Escape") { e.preventDefault(); endTour(); return; }
    if (e.key === "Tab") {
      const stops = [...$("tour-card").querySelectorAll("button")].filter((b) => !b.hidden);
      const at = stops.indexOf(document.activeElement);
      const next = e.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : (at + 1) % stops.length;
      e.preventDefault();
      stops[next].focus();
    }
  }
  function endTour() {
    if (!tour) return;
    tour = null;
    document.removeEventListener("keydown", tourKey, true);
    window.removeEventListener("resize", placeTour);
    window.removeEventListener("scroll", placeTour, true);
    $("tour-mask").hidden = true;
    $("tour-ring").hidden = true;
    $("tour-card").hidden = true;
    guideSave(Object.assign(guideState(), { toured: 1 }));
    tourGo("");
    renderGuide();
    const h = $("guide").hidden ? $("page-title") : $("guide-h");
    h.setAttribute("tabindex", "-1");
    h.focus();
  }
  $("tour-next").addEventListener("click", () => {
    if (tour.i === tour.steps.length - 1) { endTour(); return; }
    tour.i++;
    showTourStep();
  });
  $("tour-back").addEventListener("click", () => { tour.i = Math.max(0, tour.i - 1); showTourStep(); });
  $("tour-skip").addEventListener("click", endTour);

  function renderDashboard() {
    renderGuide();
    const open = S.tasks.filter(isActive);
    const overdue = open.filter((t) => daysUntil(t.due_date) != null && daysUntil(t.due_date) < 0)
      .sort((a, b) => a.due_date.localeCompare(b.due_date));
    const soon = open.filter((t) => { const n = daysUntil(t.due_date); return n != null && n >= 0 && n <= 30; })
      .sort((a, b) => a.due_date.localeCompare(b.due_date));
    const later = open.filter((t) => { const n = daysUntil(t.due_date); return n != null && n > 30; })
      .sort((a, b) => a.due_date.localeCompare(b.due_date));
    const nodate = open.filter((t) => !t.due_date && !isOngoing(t));
    const ongoing = open.filter(isOngoing).sort((a, b) => a.title.localeCompare(b.title));
    const done = S.tasks.map((t) => ({
      t: t,
      on: t.status === "done" ? (t.completed_at ? ymd(new Date(t.completed_at)) : t.due_date)
        : isActive(t) && isRecurring(t) ? t.last_completed_on : null,
    })).filter((x) => x.on).sort((a, b) => b.on.localeCompare(a.on)).slice(0, 6);

    // Expected cost over the next twelve months. A repeating item counts as
    // many times as it comes round in a year, so a monthly $100 is $1,200.
    // A one time item counts if it is overdue or due within the year.
    // Ongoing items and one time items with no date have no cadence to go
    // on, so they are left out.
    const yearOut = ymd(new Date(new Date().setFullYear(new Date().getFullYear() + 1)));
    const annualCost = open.reduce((sum, t) => {
      const cost = Number(t.estimated_cost) || 0;
      if (!cost) return sum;
      if (isRecurring(t)) return sum + cost * 12 / RECUR_MONTHS[t.recurrence];
      if (!isOngoing(t) && t.due_date && t.due_date <= yearOut) return sum + cost;
      return sum;
    }, 0);
    $("stats").innerHTML = [
      ["stat-red", overdue.length, "Overdue"],
      ["", soon.length, "Due in 30 days"],
      ["", open.length, "Active responsibilities"],
      ["", S.vendors.filter((v) => v.status !== "past").length, "Vendors on file"],
      ["", fmtMoney(Math.round(annualCost)) || "$0", "Expected annual cost"],
    ].map(([cls, num, lbl]) => '<div class="stat ' + cls + '"><div class="lbl">' + lbl + '</div><div class="num">' + esc(String(num)) + "</div></div>").join("");

    const who = { head: "Assigned to", cell: (x) => esc(holderName(x.t || x)) };
    dashTable("dash-attention", overdue.concat(soon), [
      who,
      { head: "Due", cls: "t-date t-wide", cell: (t) => esc(fmtDate(t.due_date)) },
      { head: "Status", cell: (t) => '<span class="' + (daysUntil(t.due_date) < 0 ? "due-overdue" : "due-soon") + '">' + esc(dueWords(t)) + "</span>" },
      { head: '<span class="visually-hidden">Mark done</span>', cls: "t-act", cell: doneButton },
    ], "Nothing is overdue or due in the next 30 days.");
    dashTable("dash-later", later.slice(0, 8), [who, { head: "Due", cls: "t-date", cell: (t) => esc(fmtDate(t.due_date)) }],
      "Nothing is scheduled further out.");
    dashTable("dash-done", done, [who, { head: "Completed", cls: "t-date", cell: (x) => esc(fmtDate(x.on)) }],
      "Nothing completed yet.");
    dashTable("dash-ongoing", ongoing, [who], "Nothing ongoing.");
    dashTable("dash-nodate", nodate, [who], "Everything has a date.");
  }

  function linksFor(kind, id) {
    const key = kind === "task" ? "responsibility_id"
      : kind === "vendor" ? "vendor_id"
      : kind === "fixture" ? "fixture_id" : "account_id";
    return S.links.filter((l) => l[key] === id)
      .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  }

  function linkChips(links) {
    if (!links.length) return "";
    return '<span class="link-chips">' + links.map((l) =>
      '<a class="link-chip" href="' + esc(safeUrl(l.url)) + '" target="_blank" rel="noopener" ' +
      'onclick="event.stopPropagation()">' + esc(l.title || l.kind) + "</a>").join("") + "</span>";
  }

  // Table dates stay short: the day in the current year, otherwise the year.
  function shortDate(dateStr) {
    if (!dateStr) return "";
    const d = new Date(dateStr + "T00:00:00");
    return d.getFullYear() === new Date().getFullYear()
      ? d.toLocaleDateString(undefined, { month: "short", day: "numeric" })
      : String(d.getFullYear());
  }
  // The person behind a responsibility, through its role. Null when it is
  // unassigned or the role is vacant.
  function memberOfTask(t) {
    const r = roleById(t.role_id);
    return (r && memberById(r.member_id) && r.member_id) || null;
  }
  function firstName(t) {
    const r = roleById(t.role_id);
    const m = r && memberById(r.member_id);
    return m ? m.name.trim().split(/\s+/)[0] : "";
  }
  // Every table sorts by clicking a column heading, then reverses on a
  // second click. A table keeps its key and direction in a sort state, and
  // maps each key to a function giving a row's value. Empty values go last
  // whichever way the column is sorted. Rows arrive in the table's usual
  // order and the sort is stable, so ties keep it. Strings compare with
  // numbers inside them read as numbers, so Apt 2 comes before Apt 10.
  function compareVals(x, y) {
    if (x == null || y == null) return (x == null) - (y == null);
    return typeof x === "number" && typeof y === "number" ? x - y
      : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: "base" });
  }
  function sortRows(rows, sort, values) {
    const val = sort.key && values[sort.key];
    if (!val) return rows;
    return rows.sort((a, b) => {
      const x = val(a), y = val(b);
      return x == null || y == null ? compareVals(x, y) : compareVals(x, y) * sort.dir;
    });
  }
  function markSort(table, sort) {
    table.querySelectorAll("th[data-sort]").forEach((th) => {
      const on = th.dataset.sort === sort.key;
      th.setAttribute("aria-sort", on ? (sort.dir > 0 ? "ascending" : "descending") : "none");
    });
  }
  // Headings are found by delegation, so tables drawn later work too. A
  // table rebuilt by the render loses focus, so it goes back to the same
  // heading, found through the table's data-sort-table name.
  function onSortClick(root, sortOf, render) {
    root.addEventListener("click", (e) => {
      const b = e.target.closest("th[data-sort] button");
      if (!b) return;
      const table = b.closest("table");
      const sort = sortOf(table);
      const key = b.parentElement.dataset.sort;
      if (sort.key === key) sort.dir = -sort.dir;
      else { sort.key = key; sort.dir = 1; }
      render();
      if (!document.body.contains(b)) {
        const again = root.querySelector('table[data-sort-table="' + table.dataset.sortTable + '"] th[data-sort="' + key + '"] button');
        if (again) again.focus();
      }
    });
  }

  // With no key the task table keeps its usual order: open items by due
  // date, then done ones.
  const taskSort = { key: null, dir: 1 };
  const SORT_VALUE = {
    title: (t) => t.title.toLowerCase(),
    assignee: (t) => firstName(t).toLowerCase() || null,
    due: (t) => t.due_date || null,
    last: (t) => t.last_completed_on || null,
    cost: (t) => (t.estimated_cost == null ? null : Number(t.estimated_cost)),
    status: (t) => ({ open: 0, in_progress: 0, done: 1, canceled: 2 })[t.status],
  };

  // The vendor and account a responsibility is done with, each linking to
  // its record. The links go through route(), so the dialog opens on top.
  function refLinks(t) {
    const v = vendorById(t.vendor_id);
    const a = accountById(t.account_id);
    const bits = [];
    if (v) bits.push('<span class="t-ref"><span class="t-ref-lbl">Vendor</span> <a href="/vendor/' + v.id + '" data-route>' + esc(v.name) + "</a></span>");
    if (a) bits.push('<span class="t-ref"><span class="t-ref-lbl">Account</span> <a href="/account/' + a.id + '" data-route>' + esc(a.name) + "</a></span>");
    return bits.length ? '<div class="t-refs">' + bits.join("") + "</div>" : "";
  }

  function renderTaskTable() {
    const search = $("task-search").value.trim().toLowerCase();
    const fStatus = $("filter-status").value;
    const fCat = $("filter-category").value;
    const fAss = $("filter-assignee").value;

    let rows = S.tasks.slice();
    if (search) rows = rows.filter((t) => (t.title + " " + (t.description || "")).toLowerCase().includes(search));
    if (fStatus === "open") rows = rows.filter(isActive);
    else if (fStatus !== "all") rows = rows.filter((t) => t.status === fStatus);
    if (fCat) rows = rows.filter((t) => (t.category || "Other") === fCat);
    if (fAss) rows = rows.filter((t) => (memberOfTask(t) || "none") === fAss);
    // Active is the default, so only another status counts as a filter.
    const active = [fStatus !== "open", fCat, fAss].filter(Boolean).length;
    $("filter-toggle").textContent = active ? "Filter (" + active + ")" : "Filter";

    // The status badge only appears when every status is listed, since
    // otherwise each row has the status the filter names. The last column
    // then holds just the done button, and goes away entirely for the
    // complete and canceled lists.
    const showStatus = fStatus === "all";
    $("task-table").dataset.view = fStatus;
    $("th-status-sort").hidden = !showStatus;
    $("th-status-plain").hidden = showStatus;
    if (!showStatus && taskSort.key === "status") taskSort.key = null;

    const rank = { open: 0, in_progress: 0, done: 1, canceled: 2 };
    rows.sort((a, b) => (rank[a.status] - rank[b.status]) ||
      ((a.due_date || "9999").localeCompare(b.due_date || "9999")));
    sortRows(rows, taskSort, SORT_VALUE);
    markSort($("task-table"), taskSort);

    $("task-tbody").innerHTML = rows.map((t) => {
      const due = dueText(t);
      const done = !isActive(t);
      const rowCls = done ? "row-plain" : due.cls ? "row-" + due.cls : "row-plain";
      const when = t.status === "done" && t.completed_at ? ymd(new Date(t.completed_at)) : t.due_date;
      const flag = !done && due.cls === "overdue" ? '<span class="visually-hidden">Overdue </span>' : "";
      return '<tr class="' + rowCls + '" data-task="' + t.id + '">' +
        '<td><div class="t-title">' + esc(t.title) + "</div>" +
          (t.description ? '<div class="t-desc">' + esc(t.description) + "</div>" : "") +
          refLinks(t) +
          linkChips(linksFor("task", t.id)) + "</td>" +
        "<td>" + esc(firstName(t)) + "</td>" +
        '<td class="t-date ' + (!done && due.cls ? "due-" + due.cls : "") + '" title="' + esc(due.text) + '">' +
          flag + esc(isOngoing(t) && !done ? "Ongoing" : shortDate(when)) + "</td>" +
        '<td class="t-date">' + esc(shortDate(t.last_completed_on)) + "</td>" +
        "<td>" + (t.estimated_cost != null ? esc(fmtMoney(t.estimated_cost)) : "") + "</td>" +
        '<td class="t-status">' + (showStatus ? '<span class="badge badge-' + (isActive(t) ? "open" : t.status) + '">' +
          STATUS_LABEL[t.status] + "</span>" : "") +
          (!done && !isOngoing(t) && (!reader() || memberOfTask(t) === myId()) ? '<button type="button" class="btn-done" data-done="' + t.id + '" aria-label="Mark done">' +
            '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">' +
            '<path d="M2.5 8.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="2.2" ' +
            'stroke-linecap="round" stroke-linejoin="round"/></svg>Done</button>' : "") +
        "</td></tr>";
    }).join("");
    $("task-empty").hidden = rows.length > 0;
  }

  // Section colours, from the same palette as the dashboard. Red is left
  // out because it means overdue.
  const ACCOUNT_TONE = { "utilities": "amber", "city portal": "blue", "financial": "green",
    "communications": "purple", "building systems": "slate" };
  const FIXTURE_TONE = { "paint": "purple", "lighting": "amber", "hardware": "slate",
    "intercom": "blue", "appliances": "green" };
  function toneFor(map, key) { return map[String(key || "").trim().toLowerCase()] || "blue"; }

  // A vendor's contacts, the primary one first.
  function contactsFor(vendorId) {
    return S.contacts.filter((c) => c.vendor_id === vendorId).sort((a, b) =>
      (b.is_primary ? 1 : 0) - (a.is_primary ? 1 : 0) || (a.position || 0) - (b.position || 0));
  }

  // Cards carry only what identifies the record. Everything else is in the
  // dialog the card opens.
  function siteLink(url) {
    return '<div class="contact-line"><a href="' + esc(safeUrl(url)) + '" target="_blank" rel="noopener">' +
      esc(String(url).trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/.*$/, "")) + "</a></div>";
  }

  function vendorCard(v) {
    const primary = contactsFor(v.id)[0];
    const tone = v.status === "recommended" ? "blue" : v.status === "past" ? "slate" : "green";
    return '<button type="button" class="info-card tone-' + tone + '" data-vendor="' + v.id + '">' +
      "<h3>" + esc(v.name) + "</h3>" +
      '<div class="sub">' + esc(v.service || VENDOR_STATUS_LABEL[v.status] || "") + "</div>" +
      (v.website ? siteLink(v.website) : "") +
      (primary && primary.email ? '<div class="contact-line"><a href="mailto:' + esc(primary.email) + '">' +
        esc(primary.email) + "</a></div>" : "") + "</button>";
  }

  function renderVendors() {
    const contracted = S.vendors.filter((v) => v.status !== "recommended");
    const recommended = S.vendors.filter((v) => v.status === "recommended");
    $("vendor-grid-contracted").innerHTML = contracted.length
      ? contracted.map(vendorCard).join("")
      : '<p class="none">No vendors under contract yet.</p>';
    $("vendor-grid-recommended").innerHTML = recommended.length
      ? recommended.map(vendorCard).join("")
      : '<p class="none">No recommended vendors yet.</p>';
    $("vendor-empty").hidden = S.vendors.length > 0;
  }

  function renderAccounts() {
    $("account-grid").innerHTML = S.accounts.map((a) =>
      '<button type="button" class="info-card tone-' + toneFor(ACCOUNT_TONE, a.category) + '" data-account="' + a.id + '">' +
        "<h3>" + esc(a.name) + "</h3>" +
        '<div class="sub">' + esc(a.category || "Account") + "</div>" +
        (a.portal_url ? siteLink(a.portal_url) : "") + "</button>").join("");
    $("account-empty").hidden = S.accounts.length > 0;
  }

  function renderMembers() {
    $("role-grid").innerHTML = sortedRoles().map((r) => {
      const m = memberById(r.member_id);
      return '<button type="button" class="info-card tone-purple" data-role="' + r.id + '">' +
        "<h3>" + esc(r.name) + "</h3>" +
        '<div class="sub">' + esc(m ? m.name : "Vacant") + "</div></button>";
    }).join("") || '<p class="none">No roles yet.</p>';

    // The whole tile opens the member through the name button, whose hit area
    // is stretched over the card. The email and phone links sit above it.
    const tile = (m, tone) =>
      '<div class="info-card card-stretch tone-' + tone + '">' +
        '<div class="member-head">' + avatar(m, "avatar-lg") +
        '<div><h3><button type="button" class="card-open" data-member="' + m.id + '">' + esc(m.name) + "</button></h3>" +
        (m.apartment ? '<div class="sub">Apartment ' + esc(m.apartment) + "</div>" : "") +
        (invitePending(m) ? '<div class="invite-tag"><span class="badge badge-cat">Invited</span></div>' : "") + "</div></div>" +
        (m.email ? '<div class="contact-line"><a href="mailto:' + esc(m.email) + '">' + esc(m.email) + "</a></div>" : "") +
        (m.phone ? '<div class="contact-line"><a href="tel:' + esc(m.phone) + '">' + esc(m.phone) + "</a></div>" : "") +
        "</div>";
    const board = boardMembers();
    const residents = S.members.filter((m) => !onBoard(m) && livesHere(m));
    const owners = S.members.filter((m) => !livesHere(m));
    $("member-grid").innerHTML = board.map((m) => tile(m, "blue")).join("");
    $("member-empty").hidden = board.length > 0;
    $("resident-grid").innerHTML = residents.map((m) => tile(m, "slate")).join("");
    $("resident-heading").hidden = !residents.length;
    $("owner-grid").innerHTML = owners.map((m) => tile(m, "amber")).join("");
    $("owner-heading").hidden = !owners.length;
  }

  function renderFilterOptions() {
    $("filter-category").innerHTML = '<option value="">All categories</option>' +
      CATEGORIES.map((c) => "<option>" + esc(c) + "</option>").join("");
    $("filter-assignee").innerHTML =
      '<option value="">Everyone</option><option value="none">Unassigned</option>' +
      S.members.filter((m) => onBoard(m) || rolesOf(m.id).length).map((m) => '<option value="' + m.id + '">' + esc(m.name) + "</option>").join("");
  }

  function renderAll() {
    applyRole();
    renderDashboard();
    renderTaskTable();
    renderVendors();
    renderAccounts();
    renderMembers();
    renderApartments();
    renderGeneral();
    renderFixtures();
    renderSchedules();
    renderSettings();
    renderBilling();
  }

  // ------------------------------------------------------------------
  // Completing a responsibility
  // ------------------------------------------------------------------
  // A repeating item is never left done. Completing it records today as the
  // last time it was done and moves the due date to the next cycle.
  function rollForward(dueDate, recurrence) {
    return {
      status: "open", completed_at: null,
      last_completed_on: todayStr(),
      due_date: nextDue(dueDate, recurrence),
    };
  }

  async function completeTask(t) {
    try {
      const patch = isRecurring(t)
        ? rollForward(t.due_date, t.recurrence)
        : { status: "done", completed_at: new Date().toISOString() };
      await getStore().update("tasks", t.id, patch);
      Object.assign(t, patch);
      toast(isRecurring(t) ? "Marked done. Next due " + fmtDate(t.due_date) + "." : "Marked done.");
      renderAll();
    } catch (e) { fail(e); }
  }

  // ------------------------------------------------------------------
  // Modals
  // ------------------------------------------------------------------
  let lastFocused = null;
  // A record's dialog shows the same fields to a resident or an owner,
  // with nothing to type in and nothing to press but Close.
  const RECORD_MODALS = new Set(["task-modal", "vendor-modal", "fixture-modal", "schedule-modal", "member-modal", "role-modal"]);
  function lockModal(id) {
    const m = $(id);
    m.classList.add("locked");
    m.querySelectorAll(".modal-body input, .modal-body select, .modal-body textarea").forEach((el) => { el.disabled = true; });
    m.querySelectorAll(".modal-body button").forEach((b) => { b.hidden = true; });
    const h = m.querySelector(".modal-head h2");
    h.textContent = h.textContent.replace(/^Edit /, "").replace(/^./, (c) => c.toUpperCase());
    setTimeout(() => m.querySelector(".btn-close").focus(), 0);
  }
  function openModal(id) {
    lastFocused = document.activeElement;
    $(id).hidden = false;
    if (reader() && RECORD_MODALS.has(id)) lockModal(id);
  }
  function closeModal(id) {
    $(id).hidden = true;
    if (lastFocused && lastFocused.focus) lastFocused.focus();
  }
  document.querySelectorAll("[data-close]").forEach((b) =>
    b.addEventListener("click", () => closeModal(b.dataset.close)));
  document.querySelectorAll(".modal-backdrop").forEach((bd) =>
    bd.addEventListener("mousedown", (e) => { if (e.target === bd) closeModal(bd.id); }));
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    let closedAny = false;
    document.querySelectorAll(".modal-backdrop").forEach((bd) => {
      if (!bd.hidden) { closeModal(bd.id); closedAny = true; }
    });
    // Only fall through to the menu when no dialog was open.
    if (!closedAny && !$("sidebar").hidden) { closeSidebar(); $("menu-open").focus(); }
  });

  // Document editor, shared by the responsibility, vendor and account modals.
  // Rows can be edited in place, reordered by dragging the handle or with the
  // up and down buttons, and removed. The buttons exist because dragging is
  // not usable with a keyboard or a screen reader.
  function makeLinkEditor(containerId, addBtnId) {
    let draft = [];
    let removed = [];
    let dragFrom = null;

    function move(from, to) {
      if (to < 0 || to >= draft.length) return;
      draft.splice(to, 0, draft.splice(from, 1)[0]);
      render(to);
    }

    function render(focusIndex) {
      const el = $(containerId);
      if (!draft.length) {
        el.innerHTML = '<p class="link-none">Nothing added yet.</p>';
        return;
      }
      el.innerHTML = draft.map((l, i) =>
        '<div class="doc-row" draggable="true" data-i="' + i + '">' +
          '<span class="doc-grip" aria-hidden="true" title="Drag to reorder">' +
            '<svg viewBox="0 0 16 16" width="16" height="16"><circle cx="6" cy="4" r="1.4" fill="currentColor"/>' +
            '<circle cx="10" cy="4" r="1.4" fill="currentColor"/><circle cx="6" cy="8" r="1.4" fill="currentColor"/>' +
            '<circle cx="10" cy="8" r="1.4" fill="currentColor"/><circle cx="6" cy="12" r="1.4" fill="currentColor"/>' +
            '<circle cx="10" cy="12" r="1.4" fill="currentColor"/></svg></span>' +
          '<div class="doc-fields">' +
            '<label class="field"><span class="visually-hidden">Document label</span>' +
              '<input class="input" data-f="title" data-i="' + i + '" placeholder="Label" value="' + esc(l.title || "") + '"></label>' +
            '<label class="field"><span class="visually-hidden">Web address</span>' +
              '<input class="input" data-f="url" data-i="' + i + '" placeholder="https://" value="' + esc(l.url || "") + '"></label>' +
          "</div>" +
          '<div class="doc-buttons">' +
            '<button type="button" class="doc-btn" data-move="up" data-i="' + i + '" ' +
              (i === 0 ? "disabled " : "") + 'aria-label="Move up">Up</button>' +
            '<button type="button" class="doc-btn" data-move="down" data-i="' + i + '" ' +
              (i === draft.length - 1 ? "disabled " : "") + 'aria-label="Move down">Down</button>' +
            '<button type="button" class="doc-btn doc-rm" data-rm="' + i + '" aria-label="Remove">Remove</button>' +
            ((l.url || "").trim() ? '<a class="doc-btn doc-open" href="' + esc(safeUrl(l.url)) +
              '" target="_blank" rel="noopener">Open</a>' : "") +
          "</div></div>").join("");

      el.querySelectorAll("input[data-f]").forEach((input) =>
        input.addEventListener("input", () => {
          draft[Number(input.dataset.i)][input.dataset.f] = input.value;
        }));
      el.querySelectorAll("[data-move]").forEach((b) =>
        b.addEventListener("click", () => {
          const i = Number(b.dataset.i);
          move(i, b.dataset.move === "up" ? i - 1 : i + 1);
        }));
      el.querySelectorAll("[data-rm]").forEach((b) =>
        b.addEventListener("click", () => {
          const i = Number(b.dataset.rm);
          if (draft[i].id) removed.push(draft[i].id);
          draft.splice(i, 1);
          render();
        }));

      el.querySelectorAll(".doc-row").forEach((row) => {
        row.addEventListener("dragstart", (e) => {
          dragFrom = Number(row.dataset.i);
          row.classList.add("dragging");
          e.dataTransfer.effectAllowed = "move";
          // Firefox will not start a drag without data set.
          e.dataTransfer.setData("text/plain", String(dragFrom));
        });
        row.addEventListener("dragend", () => { row.classList.remove("dragging"); dragFrom = null; });
        row.addEventListener("dragover", (e) => { e.preventDefault(); row.classList.add("drag-over"); });
        row.addEventListener("dragleave", () => row.classList.remove("drag-over"));
        row.addEventListener("drop", (e) => {
          e.preventDefault();
          row.classList.remove("drag-over");
          const to = Number(row.dataset.i);
          if (dragFrom != null && dragFrom !== to) move(dragFrom, to);
        });
      });

      if (focusIndex != null) {
        const btn = el.querySelector('.doc-row[data-i="' + focusIndex + '"] [data-move]:not([disabled])');
        if (btn) btn.focus();
      }
    }

    $(addBtnId).addEventListener("click", () => {
      draft.push({ title: "", url: "" });
      render();
      const inputs = $(containerId).querySelectorAll('input[data-f="title"]');
      if (inputs.length) inputs[inputs.length - 1].focus();
    });

    return {
      reset(existing) {
        draft = existing
          .slice()
          .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
          .map((l) => ({ id: l.id, title: l.title, url: l.url }));
        removed = [];
        render();
      },
      // Drops rows with no address at all, so an empty row added by accident
      // does not get saved.
      rows: () => draft.filter((l) => (l.url || "").trim()),
      removed: () => removed,
    };
  }

  const taskLinkEditor = makeLinkEditor("tf-links", "tf-link-add");
  const vendorLinkEditor = makeLinkEditor("vf-links", "vf-link-add");
  const accountLinkEditor = makeLinkEditor("af-links", "af-link-add");

  async function saveLinks(editor, ownerKey, ownerId) {
    for (const id of editor.removed()) {
      await getStore().remove("links", id);
      S.links = S.links.filter((l) => l.id !== id);
    }
    const rows = editor.rows();
    for (let i = 0; i < rows.length; i++) {
      const l = rows[i];
      const url = safeUrl(l.url);
      const title = (l.title || "").trim() || url;
      if (l.id) {
        const existing = S.links.find((x) => x.id === l.id);
        const patch = { title: title, url: url, sort_order: i };
        await getStore().update("links", l.id, patch);
        if (existing) Object.assign(existing, patch);
      } else {
        const row = {
          title: title, url: url, kind: "document", sort_order: i,
          responsibility_id: null, vendor_id: null, account_id: null,
        };
        row[ownerKey] = ownerId;
        S.links.push(await getStore().insert("links", row));
      }
    }
  }

  function fillSelect(sel, items, current, emptyLabel) {
    sel.innerHTML = '<option value="">' + emptyLabel + "</option>" +
      items.map((x) => '<option value="' + x.id + '"' + (x.id === current ? " selected" : "") + ">" +
        esc(x.name) + "</option>").join("");
  }

  // ---------------- task modal ----------------
  function openTaskModal(t) {
    $("task-modal-title").textContent = t ? "Edit responsibility" : "New responsibility";
    $("tf-id").value = t ? t.id : "";
    $("tf-title").value = t ? t.title : "";
    $("tf-desc").value = t ? (t.description || "") : "";
    $("tf-category").innerHTML = CATEGORIES.map((c) =>
      "<option" + (t && t.category === c ? " selected" : "") + ">" + esc(c) + "</option>").join("");
    if (!t) $("tf-category").value = "Maintenance";
    $("tf-priority").value = t ? t.priority : "normal";
    $("tf-due").value = t ? (t.due_date || "") : "";
    $("tf-lastdone").value = t ? (t.last_completed_on || "") : "";
    $("tf-cost").value = t && t.estimated_cost != null ? t.estimated_cost : "";
    $("tf-recurrence").value = t ? (t.recurrence || "none") : "none";
    syncOngoing();
    fillSelect($("tf-assignee"), sortedRoles().map((r) => ({ id: r.id, name: roleLabel(r) })),
      t ? t.role_id : "", "Unassigned");
    fillSelect($("tf-vendor"), S.vendors, t ? t.vendor_id : "", "None");
    fillSelect($("tf-account"), S.accounts, t ? t.account_id : "", "None");
    $("tf-status").value = t && !isActive(t) ? t.status : "open";
    $("tf-remind").checked = !!(t && t.send_reminders);
    syncOngoing();
    $("tf-delete").hidden = !t;
    taskLinkEditor.reset(t ? linksFor("task", t.id) : []);
    openModal("task-modal");
    $("tf-title").focus();
  }

  // An ongoing item has no due date, so the field is cleared and disabled,
  // and there is nothing to send reminders about.
  function syncOngoing() {
    const on = $("tf-recurrence").value === "ongoing";
    $("tf-due").disabled = on;
    $("tf-remind").disabled = on;
    if (on) $("tf-due").value = "";
  }
  $("tf-recurrence").addEventListener("change", syncOngoing);

  $("task-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = $("tf-id").value;
    const existing = id ? S.tasks.find((t) => t.id === id) : null;
    const wasDone = existing && existing.status === "done";
    let nowDone = $("tf-status").value === "done";
    const costVal = $("tf-cost").value.trim();
    const row = {
      title: $("tf-title").value.trim(),
      description: $("tf-desc").value.trim() || null,
      category: $("tf-category").value,
      priority: $("tf-priority").value,
      due_date: $("tf-recurrence").value === "ongoing" ? null : ($("tf-due").value || null),
      last_completed_on: $("tf-lastdone").value || null,
      estimated_cost: costVal === "" ? null : Number(costVal),
      recurrence: $("tf-recurrence").value,
      role_id: $("tf-assignee").value || null,
      vendor_id: $("tf-vendor").value || null,
      account_id: $("tf-account").value || null,
      status: $("tf-status").value,
      send_reminders: $("tf-remind").checked && $("tf-recurrence").value !== "ongoing",
      completed_at: nowDone ? (existing && existing.completed_at) || new Date().toISOString() : null,
    };
    // Same rule as the Mark done button.
    const rolled = !wasDone && nowDone && isRecurring(row);
    if (rolled) { Object.assign(row, rollForward(row.due_date, row.recurrence)); nowDone = false; }
    try {
      let saved;
      if (existing) {
        const patch = await getStore().update("tasks", id, row);
        Object.assign(existing, patch || row);
        saved = existing;
      } else {
        saved = await getStore().insert("tasks", row);
        S.tasks.push(saved);
      }
      await saveLinks(taskLinkEditor, "responsibility_id", saved.id);
      closeModal("task-modal");
      toast(rolled ? "Saved. Next due " + fmtDate(row.due_date) + "." : "Saved.");
      renderAll();
    } catch (err) { fail(err); }
  });

  $("tf-delete").addEventListener("click", async () => {
    const id = $("tf-id").value;
    if (!id || !confirm("Delete this responsibility? This cannot be undone.")) return;
    try {
      await getStore().remove("tasks", id);
      S.tasks = S.tasks.filter((t) => t.id !== id);
      S.links = S.links.filter((l) => l.responsibility_id !== id);
      closeModal("task-modal");
      toast("Deleted.");
      renderAll();
    } catch (e) { fail(e); }
  });

  // ---------------- vendor contacts ----------------
  // Rows of name, email and phone, with one marked primary. There is always
  // exactly one primary while any contact exists.
  const contactEditor = (function () {
    let draft = [];
    let removed = [];

    function fixPrimary() {
      if (draft.length && !draft.some((c) => c.is_primary)) draft[0].is_primary = true;
    }
    function render() {
      const el = $("vf-contacts");
      if (!draft.length) { el.innerHTML = '<p class="link-none">Nothing added yet.</p>'; return; }
      el.innerHTML = draft.map((c, i) =>
        '<div class="doc-row contact-row">' +
          '<div class="doc-fields contact-fields">' +
            '<label class="field"><span class="visually-hidden">Name</span>' +
              '<input class="input" data-f="name" data-i="' + i + '" placeholder="Name" value="' + esc(c.name || "") + '"></label>' +
            '<label class="field"><span class="visually-hidden">Label, optional</span>' +
              '<input class="input" data-f="label" data-i="' + i + '" placeholder="Label (optional)" value="' + esc(c.label || "") + '"></label>' +
            '<label class="field"><span class="visually-hidden">Email</span>' +
              '<input class="input" type="email" data-f="email" data-i="' + i + '" placeholder="Email" value="' + esc(c.email || "") + '"></label>' +
            '<label class="field"><span class="visually-hidden">Phone, optional</span>' +
              '<input class="input" type="tel" data-f="phone" data-i="' + i + '" placeholder="Phone (optional)" value="' + esc(c.phone || "") + '"></label>' +
          "</div>" +
          '<div class="doc-buttons">' +
            '<label class="radio-row contact-primary"><input type="radio" name="vf-primary" data-primary="' + i + '"' +
              (c.is_primary ? " checked" : "") + "><span>Primary</span></label>" +
            '<button type="button" class="doc-btn doc-rm" data-rm="' + i + '" aria-label="Remove contact">Remove</button>' +
          "</div></div>").join("");
      el.querySelectorAll("input[data-f]").forEach((input) =>
        input.addEventListener("input", () => {
          draft[Number(input.dataset.i)][input.dataset.f] = input.value;
        }));
      el.querySelectorAll("[data-primary]").forEach((r) =>
        r.addEventListener("change", () => {
          draft.forEach((c, i) => { c.is_primary = i === Number(r.dataset.primary); });
        }));
      el.querySelectorAll("[data-rm]").forEach((b) =>
        b.addEventListener("click", () => {
          const i = Number(b.dataset.rm);
          if (draft[i].id) removed.push(draft[i].id);
          draft.splice(i, 1);
          fixPrimary();
          render();
        }));
    }
    $("vf-contact-add").addEventListener("click", () => {
      draft.push({ name: "", label: "", email: "", phone: "", is_primary: false });
      fixPrimary();
      render();
      const inputs = $("vf-contacts").querySelectorAll('input[data-f="name"]');
      inputs[inputs.length - 1].focus();
    });
    return {
      reset(existing) {
        draft = existing.map((c) => ({ id: c.id, name: c.name, label: c.label, email: c.email, phone: c.phone, is_primary: !!c.is_primary }));
        removed = [];
        fixPrimary();
        render();
      },
      // Rows with no name are dropped, and the primary mark moves if its row went.
      rows() {
        const kept = draft.filter((c) => (c.name || "").trim());
        if (kept.length && !kept.some((c) => c.is_primary)) kept[0].is_primary = true;
        return kept;
      },
      removed: () => removed,
    };
  })();

  async function saveContacts(vendorId) {
    for (const id of contactEditor.removed()) {
      await getStore().remove("contacts", id);
      S.contacts = S.contacts.filter((c) => c.id !== id);
    }
    const rows = contactEditor.rows();
    for (let i = 0; i < rows.length; i++) {
      const c = rows[i];
      const patch = {
        name: c.name.trim(), label: (c.label || "").trim() || null,
        email: (c.email || "").trim() || null,
        phone: (c.phone || "").trim() || null, is_primary: !!c.is_primary, position: i,
      };
      if (c.id) {
        const existing = S.contacts.find((x) => x.id === c.id);
        await getStore().update("contacts", c.id, patch);
        if (existing) Object.assign(existing, patch);
      } else {
        S.contacts.push(await getStore().insert("contacts", Object.assign({ vendor_id: vendorId }, patch)));
      }
    }
  }

  // ---------------- vendor modal ----------------
  function openVendorModal(v) {
    $("vendor-modal-title").textContent = v ? "Edit vendor" : "Add vendor";
    $("vf-id").value = v ? v.id : "";
    $("vf-name").value = v ? v.name : "";
    $("vf-service").value = v ? (v.service || "") : "";
    $("vf-status").value = v ? (v.status || "contracted") : "contracted";
    $("vf-cost").value = v && v.cost != null ? v.cost : "";
    $("vf-costperiod").value = v ? (v.cost_period || "") : "";
    $("vf-website").value = v ? (v.website || "") : "";
    $("vf-notes").value = v ? (v.notes || "") : "";
    $("vf-delete").hidden = !v;
    vendorLinkEditor.reset(v ? linksFor("vendor", v.id) : []);
    contactEditor.reset(v ? contactsFor(v.id) : []);
    openModal("vendor-modal");
    $("vf-name").focus();
  }

  $("vendor-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = $("vf-id").value;
    const costVal = $("vf-cost").value.trim();
    const row = {
      name: $("vf-name").value.trim(),
      service: $("vf-service").value.trim() || null,
      status: $("vf-status").value,
      cost: costVal === "" ? null : Number(costVal),
      cost_period: $("vf-costperiod").value.trim() || null,
      website: $("vf-website").value.trim() || null,
      notes: $("vf-notes").value.trim() || null,
    };
    try {
      let saved;
      if (id) {
        const existing = S.vendors.find((v) => v.id === id);
        const patch = await getStore().update("vendors", id, row);
        Object.assign(existing, patch || row);
        saved = existing;
      } else {
        saved = await getStore().insert("vendors", row);
        S.vendors.push(saved);
      }
      await saveLinks(vendorLinkEditor, "vendor_id", saved.id);
      await saveContacts(saved.id);
      closeModal("vendor-modal");
      toast("Saved.");
      renderAll();
    } catch (err) { fail(err); }
  });

  $("vf-delete").addEventListener("click", async () => {
    const id = $("vf-id").value;
    if (!id || !confirm("Delete this vendor? Responsibilities linked to it stay, but lose the link.")) return;
    try {
      await getStore().remove("vendors", id);
      S.vendors = S.vendors.filter((v) => v.id !== id);
      S.links = S.links.filter((l) => l.vendor_id !== id);
      S.contacts = S.contacts.filter((c) => c.vendor_id !== id);
      S.tasks.forEach((t) => { if (t.vendor_id === id) t.vendor_id = null; });
      closeModal("vendor-modal");
      toast("Deleted.");
      renderAll();
    } catch (e) { fail(e); }
  });

  // ---------------- account modal ----------------
  function secretOf(accountId) {
    const x = S.secrets.find((s) => s.account_id === accountId);
    return x ? x.password : null;
  }
  // The password stays hidden until the eye button is pressed.
  function showPassword(show) {
    $("af-password").type = show ? "text" : "password";
    $("af-password-toggle").setAttribute("aria-pressed", String(show));
    $("af-password-toggle").setAttribute("aria-label", show ? "Hide password" : "Show password");
    $("af-eye-open").hidden = show;
    $("af-eye-shut").hidden = !show;
  }
  $("af-password-toggle").addEventListener("click", () =>
    showPassword($("af-password").type === "password"));

  async function saveSecret(accountId) {
    if (!secretsAvailable) return;
    const password = $("af-password").value || null;
    if ((secretOf(accountId) || null) === password) return;
    const row = { account_id: accountId, password, updated_at: new Date().toISOString() };
    await getStore().upsert("secrets", row);
    const existing = S.secrets.find((x) => x.account_id === accountId);
    if (existing) existing.password = password;
    else S.secrets.push({ account_id: accountId, password });
  }

  function openAccountModal(a) {
    $("account-modal-title").textContent = a ? "Edit account" : "Add account";
    $("af-id").value = a ? a.id : "";
    $("af-name").value = a ? a.name : "";
    $("af-category").value = a ? (a.category || "") : "";
    $("af-number").value = a ? (a.account_number || "") : "";
    $("af-username").value = a ? (a.username || "") : "";
    $("af-url").value = a ? (a.portal_url || "") : "";
    $("af-notes").value = a ? (a.notes || "") : "";
    $("af-password-field").hidden = !secretsAvailable;
    $("af-password").value = (a && secretOf(a.id)) || "";
    showPassword(false);
    $("af-delete").hidden = !a;
    accountLinkEditor.reset(a ? linksFor("account", a.id) : []);
    openModal("account-modal");
    $("af-name").focus();
  }

  $("account-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = $("af-id").value;
    const row = {
      name: $("af-name").value.trim(),
      category: $("af-category").value.trim() || null,
      account_number: $("af-number").value.trim() || null,
      username: $("af-username").value.trim() || null,
      portal_url: $("af-url").value.trim() || null,
      notes: $("af-notes").value.trim() || null,
    };
    try {
      if (id) {
        const existing = accountById(id);
        const patch = await getStore().update("accounts", id, row);
        Object.assign(existing, patch || row);
        await saveLinks(accountLinkEditor, "account_id", id);
        await saveSecret(id);
      } else {
        const created = await getStore().insert("accounts", row);
        S.accounts.push(created);
        await saveLinks(accountLinkEditor, "account_id", created.id);
        await saveSecret(created.id);
      }
      closeModal("account-modal");
      toast("Saved.");
      renderAll();
    } catch (err) { fail(err); }
  });

  $("af-delete").addEventListener("click", async () => {
    const id = $("af-id").value;
    if (!id || !confirm("Delete this account? This cannot be undone.")) return;
    try {
      await getStore().remove("accounts", id);
      S.accounts = S.accounts.filter((a) => a.id !== id);
      S.secrets = S.secrets.filter((x) => x.account_id !== id);
      S.links = S.links.filter((l) => l.account_id !== id);
      S.tasks.forEach((t) => { if (t.account_id === id) t.account_id = null; });
      closeModal("account-modal");
      toast("Deleted.");
      renderAll();
    } catch (e) { fail(e); }
  });

  // ---------------- general ----------------
  // The board names its own building, through /api/building. The name is
  // in the menu, the page titles and every email the building sends.
  function renderGeneral() {
    if (document.activeElement !== $("gf-name")) $("gf-name").value = buildingName();
  }
  $("general-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("gf-name").value.replace(/\s+/g, " ").trim();
    if (!name) { toast("Enter the building's name.", true); $("gf-name").focus(); return; }
    if (name === buildingName()) { toast("Nothing to save."); return; }
    try {
      let saved = name;
      if (!demoMode) {
        const resp = await fetch("/api/building", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
        const out = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(out.error || "The name could not be saved.");
        saved = out.name;
      }
      SESSION.building.name = saved;
      (SESSION.buildings || []).forEach((b) => { if (b.id === SESSION.building.id) b.name = saved; });
      applySession();
      setPageTitle(currentView);
      renderGeneral();
      toast("Saved.");
    } catch (err) { fail(err); }
  });

  // ---------------- apartments ----------------
  // The building's apartments, added by the board. A person's apartment and
  // a schedule row's are chosen from this list. The database gives each one
  // its billing record and carries a new name to the people, the schedule
  // rows and billing, in apartments_after(). applyApartment() does the same
  // to the page's copy, so demo mode behaves alike.
  function sortedApartments() { return S.apartments.slice().sort((a, b) => compareVals(a.name, b.name)); }
  function sameApt(a, b) { return apartment(a).toLowerCase() === apartment(b).toLowerCase(); }
  function unitOfApartment(a) { return (S.units || []).find((u) => u.apartment_id === a.id) || null; }
  function peopleOfApartment(a) {
    const u = unitOfApartment(a);
    return S.members.filter((m) => sameApt(m.apartment, a.name) || (u && m.billing_unit_id === u.id))
      .sort((x, y) => x.name.localeCompare(y.name));
  }
  // A select's options: the list, and the value already saved even when it
  // is not on the list, so opening and saving never loses it.
  function apartmentOptions(current, emptyLabel) {
    const cur = apartment(current);
    const names = sortedApartments().map((a) => a.name);
    if (cur && !names.some((n) => sameApt(n, cur))) names.push(cur);
    return '<option value="">' + esc(emptyLabel) + "</option>" + names.map((n) =>
      '<option value="' + esc(n) + '"' + (cur && sameApt(n, cur) ? " selected" : "") + ">" + esc(n) + "</option>").join("");
  }
  function apartmentRemovable(a) {
    const u = unitOfApartment(a);
    return !peopleOfApartment(a).length && !(u && S.invoices.some((i) => i.unit_id === u.id));
  }
  function renderApartments() {
    const list = sortedApartments();
    $("apartment-tbody").innerHTML = list.map((a) =>
      '<tr class="row-plain" data-apartment="' + a.id + '"><td><button type="button" class="row-open">Apt ' + esc(a.name) + "</button></td>" +
      "<td>" + esc(peopleOfApartment(a).map((m) => m.name).join(", ")) + "</td></tr>").join("");
    $("apartment-wrap").hidden = !list.length;
    $("apartment-empty").hidden = list.length > 0;
  }
  function openApartmentModal(a) {
    $("apf-id").value = a ? a.id : "";
    $("apf-name").value = a ? a.name : "";
    $("apartment-modal-title").textContent = a ? "Apt " + a.name : "Add apartments";
    $("apf-label").firstChild.textContent = a ? "Apartment " : "Apartments ";
    $("apf-hint").hidden = !!a;
    $("apf-delete").hidden = !a || !apartmentRemovable(a);
    openModal("apartment-modal");
    $("apf-name").focus();
  }
  // What the database does after an apartment is added or renamed.
  function applyApartment(a, oldName) {
    if (oldName == null) {
      if (!demoMode) return;
      const u = S.units.find((x) => !x.apartment_id && sameApt(x.apartment, a.name));
      if (u) Object.assign(u, { apartment_id: a.id, apartment: a.name });
      else S.units.push({ id: crypto.randomUUID(), apartment_id: a.id, apartment: a.name, name: "", position: 0, autopay: false });
      return;
    }
    S.members.forEach((m) => { if (sameApt(m.apartment, oldName)) m.apartment = a.name; });
    S.scheduleSlots.forEach((x) => { if (sameApt(x.responsible, oldName)) x.responsible = a.name; });
    S.units.forEach((u) => { if (u.apartment_id === a.id) u.apartment = a.name; });
  }
  $("apartment-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = $("apf-id").value;
    const a = id && S.apartments.find((x) => x.id === id);
    const names = [];
    $("apf-name").value.split(",").map(apartment).filter(Boolean)
      .forEach((n) => { if (!names.some((x) => sameApt(x, n))) names.push(n); });
    if (!names.length || (a && names.length > 1)) {
      toast(a ? "Enter one apartment." : "Enter an apartment.", true); $("apf-name").focus(); return;
    }
    const taken = names.filter((n) => S.apartments.some((x) => x !== a && sameApt(x.name, n)));
    if (taken.length) {
      toast((taken.length > 1 ? "These apartments are" : "Apt " + taken[0] + " is") + " already on the list" +
        (taken.length > 1 ? ": " + taken.join(", ") : "") + ".", true);
      $("apf-name").focus();
      return;
    }
    try {
      if (a) {
        const old = a.name;
        Object.assign(a, (await getStore().update("apartments", a.id, { name: names[0] })) || { name: names[0] });
        applyApartment(a, old);
      } else {
        for (const n of names) {
          const row = await getStore().insert("apartments", { name: n });
          S.apartments.push(row);
          applyApartment(row, null);
        }
      }
      closeModal("apartment-modal");
      toast("Saved.");
      if (!a && !demoMode && billingAvailable) await refreshBilling();
      renderAll();
    } catch (err) { fail(err); }
  });
  $("apf-delete").addEventListener("click", async () => {
    const a = S.apartments.find((x) => x.id === $("apf-id").value);
    if (!a || !confirm("Remove Apt " + a.name + "?")) return;
    try {
      await getStore().remove("apartments", a.id);
      S.apartments = S.apartments.filter((x) => x !== a);
      S.units = S.units.filter((u) => u.apartment_id !== a.id);
      closeModal("apartment-modal");
      toast("Removed.");
      renderAll();
    } catch (err) { fail(err); }
  });

  // ---------------- member modal ----------------
  // The dialog's title follows its two boxes.
  function memberKind() {
    return $("mf-board").checked ? "board member" : $("mf-lives").checked ? "resident" : "non-resident owner";
  }
  function syncMemberKind() {
    // Only someone off the board can live elsewhere.
    $("mf-lives-row").hidden = $("mf-board").checked;
    $("member-modal-title").textContent = ($("mf-id").value ? "Edit " : "Add ") + memberKind();
  }
  function openMemberModal(m, resident) {
    const board = m ? onBoard(m) : !resident;
    $("mf-board").checked = board;
    $("mf-lives").checked = m ? livesHere(m) : true;
    $("mf-id").value = m ? m.id : "";
    $("mf-name").value = m ? m.name : "";
    $("mf-apartment").innerHTML = apartmentOptions(m && m.apartment, "None");
    $("mf-apartment-hint").hidden = S.apartments.length > 0;
    $("mf-email").value = m ? (m.email || "") : "";
    $("mf-phone").value = m ? (m.phone || "") : "";
    $("mf-delete").hidden = !m;
    syncInviteRow(m);
    syncMemberKind();
    openModal("member-modal");
    $("mf-name").focus();
  }

  $("mf-board").addEventListener("change", syncMemberKind);
  $("mf-lives").addEventListener("change", syncMemberKind);

  $("member-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = $("mf-id").value;
    const row = {
      name: $("mf-name").value.trim(),
      apartment: $("mf-apartment").value || null,
      email: $("mf-email").value.trim() || null,
      phone: $("mf-phone").value.trim() || null,
      on_board: $("mf-board").checked,
      lives_here: $("mf-board").checked || $("mf-lives").checked,
    };
    try {
      if (id) {
        const existing = memberById(id);
        const patch = await getStore().update("members", id, row);
        Object.assign(existing, patch || row);
      } else {
        S.members.push(await getStore().insert("members", row));
      }
      await hashEmails();
      syncUnits();
      closeModal("member-modal");
      toast("Saved.");
      renderFilterOptions();
      renderAll();
    } catch (err) { fail(err); }
  });

  // ---------------- your account ----------------
  // Anyone on People changes their own name, phone and email here, from
  // the account menu. There are no passwords: a new email is proved with a
  // link and code sent to it, the way a login is. The code is typed here,
  // or the link opened in this browser, where start() finishes the change.
  function meEmailStep(n) {
    $("me-email-change").hidden = n !== 0 || !!(SESSION && SESSION.superadmin && !demoMode);
    $("me-email-step1").hidden = n !== 1;
    $("me-email-step2").hidden = n !== 2;
    $("me-email-new").required = n === 1;
    $("me-email-code").required = n === 2;
  }
  function openMeModal() {
    const m = myId() ? memberById(myId()) : null;
    const who = whoAmI();
    $("me-name").value = (m && m.name) || who.name || "";
    $("me-phone").value = (m && m.phone) || "";
    $("me-email-now").textContent = who.email;
    $("me-email-form").reset();
    meEmailStep(0);
    openModal("me-modal");
    $("me-name").focus();
  }
  $("me-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("me-name").value.trim().replace(/\s+/g, " ");
    const phone = $("me-phone").value.trim();
    if (!name) { toast("Enter your name.", true); $("me-name").focus(); return; }
    $("me-save").disabled = true;
    try {
      const r = demoMode ? { member: { name, phone: phone || null } } : await post("/auth/profile", { name, phone });
      const m = myId() ? memberById(myId()) : null;
      if (m) { m.name = r.member.name; m.phone = r.member.phone; }
      if (SESSION.role) SESSION.role.name = r.member.name;
      if (ME) { ME.name = r.member.name; ME.phone = r.member.phone; }
      syncUnits();
      closeModal("me-modal");
      toast("Saved.");
      renderFilterOptions();
      renderAll();
    } catch (err) { toast(err.message, true); }
    $("me-save").disabled = false;
  });
  $("me-email-change").addEventListener("click", () => { meEmailStep(1); $("me-email-new").focus(); });
  $("me-email-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("me-email-new").value.trim().toLowerCase();
    const confirming = !$("me-email-step2").hidden;
    const btn = $(confirming ? "me-email-confirm" : "me-email-send");
    btn.disabled = true;
    try {
      if (!confirming) {
        if (!demoMode) await post("/auth/email", { email });
        $("me-email-sent").textContent = demoMode ? "Demo mode. Nothing is sent."
          : "We emailed " + email + " a link and a code. Open the link in this browser, or enter the code here.";
        meEmailStep(2);
        $("me-email-code").focus();
      } else if (demoMode) {
        const m = myId() ? memberById(myId()) : null;
        if (m) m.email = email;
        await hashEmails();
        closeModal("me-modal");
        toast("Email changed.");
        renderAll();
      } else {
        await post("/auth/email/verify", { email, code: $("me-email-code").value });
        location.reload();
        return;
      }
    } catch (err) { toast(err.message, true); }
    btn.disabled = false;
  });

  // ---------------- invitations ----------------
  // Invite adds a person and emails them a link to sign in. The server
  // does both, in functions/api/invite.js, and demo mode acts it out.
  function invitePending(m) { return !!m.invited_at && !m.signed_in_at && !!String(m.email || "").trim(); }
  function invalid(msg) { const err = new Error(msg); err.invalid = true; return err; }

  function demoInvite(body) {
    const at = new Date().toISOString();
    if (body.member_id) {
      return { ok: true, new: false, emailed: true, member: Object.assign({}, memberById(body.member_id), { invited_at: at }) };
    }
    const email = body.email.trim().toLowerCase();
    if (S.members.some((m) => String(m.email || "").trim().toLowerCase() === email)) {
      throw invalid("Someone with that email is already on People. Open them to send the invitation.");
    }
    const u = body.kind === "owner" && body.unit_id ? unitById(body.unit_id) : null;
    return { ok: true, new: true, emailed: true, member: { id: crypto.randomUUID(), name: body.name.trim(), email, phone: null,
      apartment: (u ? apartment(u.apartment) : apartment(body.apartment)) || null, on_board: body.kind === "board",
      lives_here: body.kind !== "owner" || body.lives_here === true, billing_unit_id: u ? u.id : null,
      invited_at: at, signed_in_at: null } };
  }
  async function inviteCall(body) {
    if (demoMode) return demoInvite(body);
    const resp = await fetch("/api/invite", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const err = new Error(data.error || "The invitation returned " + resp.status + ".");
      err.invalid = resp.status < 500;
      throw err;
    }
    return data;
  }

  // Where the building bills, an owner is invited to one of its
  // apartments, which is what shows them its billing.
  function syncInviteKind() {
    const owner = $("iv-kind").value === "owner";
    const pick = owner && $("iv-unit").options.length > 0;
    $("iv-unit-field").hidden = !pick;
    $("iv-lives-row").hidden = !owner;
    $("iv-apartment-field").hidden = pick;
    $("iv-unit").required = pick;
  }
  function openInviteModal() {
    $("invite-form").reset();
    const units = billingAvailable ? sortedUnits() : [];
    $("iv-apartment").innerHTML = apartmentOptions("", "None");
    $("iv-unit").innerHTML = units.map((u) => '<option value="' + u.id + '">' + esc(unitLabel(u)) + "</option>").join("");
    syncInviteKind();
    openModal("invite-modal");
    $("iv-name").focus();
  }
  $("iv-kind").addEventListener("change", syncInviteKind);

  $("invite-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const kind = $("iv-kind").value;
    const owner = kind === "owner";
    $("iv-send").disabled = true;
    try {
      const r = await inviteCall({ name: $("iv-name").value.trim(), email: $("iv-email").value.trim(), kind,
        unit_id: owner && $("iv-unit").value ? $("iv-unit").value : null, lives_here: owner && $("iv-lives").checked,
        apartment: owner && $("iv-unit").value ? "" : $("iv-apartment").value });
      S.members.push(r.member);
      await hashEmails();
      syncUnits();
      closeModal("invite-modal");
      toast(r.emailed ? "Invitation sent." : "Added, but the email could not be sent. Open them to send it again.", !r.emailed);
      renderFilterOptions();
      renderAll();
      if (owner && billingAvailable) await refreshBilling();
    } catch (err) { billFail(err); }
    $("iv-send").disabled = false;
  });

  // The person's dialog sends the invitation again, until they sign in.
  function syncInviteRow(m) {
    const show = !!m && !!String(m.email || "").trim() && !m.signed_in_at;
    $("mf-invite-row").hidden = !show;
    if (!show) return;
    $("mf-invite-state").textContent = m.invited_at ? "Invited " + fmtDate(ymd(new Date(m.invited_at))) : "";
    $("mf-invite").textContent = m.invited_at ? "Send again" : "Send invitation";
  }
  $("mf-invite").addEventListener("click", async () => {
    const m = memberById($("mf-id").value);
    if (!m) return;
    if ($("mf-email").value.trim() !== String(m.email || "").trim()) { toast("Save the new email first.", true); return; }
    $("mf-invite").disabled = true;
    try {
      const r = await inviteCall({ member_id: m.id });
      if (r.member && r.member.invited_at) m.invited_at = r.member.invited_at;
      syncInviteRow(m);
      renderMembers();
      toast(r.emailed ? "Invitation sent." : "The email could not be sent.", !r.emailed);
    } catch (err) { billFail(err); }
    $("mf-invite").disabled = false;
  });

  $("mf-delete").addEventListener("click", async () => {
    const id = $("mf-id").value;
    const m = memberById(id);
    const ask = m && !onBoard(m) ? "Remove this " + (livesHere(m) ? "resident" : "owner") + "?"
      : "Remove this board member? Their roles become vacant.";
    if (!id || !confirm(ask)) return;
    try {
      await getStore().remove("members", id);
      S.members = S.members.filter((x) => x.id !== id);
      S.slotPeople = S.slotPeople.filter((p) => p.member_id !== id);
      S.roles.forEach((r) => { if (r.member_id === id) r.member_id = null; });
      syncUnits();
      closeModal("member-modal");
      toast("Removed.");
      renderFilterOptions();
      renderAll();
    } catch (e) { fail(e); }
  });

  // ---------------- role modal ----------------
  function openRoleModal(r) {
    $("role-modal-title").textContent = r ? "Edit role" : "Add role";
    $("rf-id").value = r ? r.id : "";
    $("rf-name").value = r ? r.name : "";
    fillSelect($("rf-member"), S.members.slice().sort((a, b) => a.name.localeCompare(b.name)), r ? r.member_id : "", "Vacant");
    $("rf-delete").hidden = !r;
    openModal("role-modal");
    $("rf-name").focus();
  }

  $("role-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = $("rf-id").value;
    const row = { name: $("rf-name").value.trim(), member_id: $("rf-member").value || null };
    try {
      if (id) {
        const existing = roleById(id);
        const patch = await getStore().update("roles", id, row);
        Object.assign(existing, patch || row);
      } else {
        S.roles.push(await getStore().insert("roles", Object.assign({ position: S.roles.length }, row)));
      }
      closeModal("role-modal");
      toast("Saved.");
      renderFilterOptions();
      renderAll();
    } catch (err) { fail(err); }
  });

  $("rf-delete").addEventListener("click", async () => {
    const id = $("rf-id").value;
    if (!id || !confirm("Delete this role? Its responsibilities become unassigned.")) return;
    try {
      await getStore().remove("roles", id);
      S.roles = S.roles.filter((r) => r.id !== id);
      S.tasks.forEach((t) => { if (t.role_id === id) t.role_id = null; });
      closeModal("role-modal");
      toast("Deleted.");
      renderFilterOptions();
      renderAll();
    } catch (e) { fail(e); }
  });

  // ------------------------------------------------------------------
  // Fixtures, the building's paint colours, fittings and hardware
  // ------------------------------------------------------------------
  const fixtureLinkEditor = makeLinkEditor("xf-links", "xf-link-add");

  function renderFixtures() {
    const list = S.fixtures.slice().sort((a, b) =>
      (a.category || "").localeCompare(b.category || "") ||
      (a.position || 0) - (b.position || 0));
    const groups = [];
    for (const f of list) {
      const cat = f.category || "Other";
      const last = groups[groups.length - 1];
      if (last && last.cat === cat) last.items.push(f);
      else groups.push({ cat: cat, items: [f] });
    }
    $("fixture-list").innerHTML = groups.map((g) =>
      '<h2 class="group-heading tone-' + toneFor(FIXTURE_TONE, g.cat) + '">' + esc(g.cat) + "</h2>" +
      '<div class="card-grid tone-' + toneFor(FIXTURE_TONE, g.cat) + '">' + g.items.map(fixtureCard).join("") + "</div>").join("");
    $("fixture-empty").hidden = S.fixtures.length > 0;
  }

  function fixtureCard(f) {
    const swatch = f.color_hex
      ? '<span class="swatch" style="background:' + esc(f.color_hex) + '" aria-hidden="true"></span>'
      : "";
    const pic = f.image_url
      ? '<img class="fixture-pic" src="' + esc(picUrl(f.image_url)) + '" alt="" loading="lazy">'
      : "";
    return '<button type="button" class="info-card fixture-card" data-fixture="' + f.id + '">' + pic +
      '<span class="fixture-text"><h3 class="fixture-title">' + swatch + esc(f.name) + "</h3>" +
      '<div class="sub">' + esc([f.brand, f.code].filter(Boolean).join(", ") || f.category || "") + "</div></span></button>";
  }

  function openFixtureModal(f) {
    $("fixture-modal-title").textContent = f ? "Edit fixture" : "Add fixture";
    $("xf-id").value = f ? f.id : "";
    $("xf-name").value = f ? f.name : "";
    $("xf-category").value = f ? (f.category || "") : "";
    $("xf-brand").value = f ? (f.brand || "") : "";
    $("xf-code").value = f ? (f.code || "") : "";
    $("xf-location").value = f ? (f.location || "") : "";
    $("xf-url").value = f ? (f.url || "") : "";
    $("xf-notes").value = f ? (f.notes || "") : "";
    const hex = f && f.color_hex ? f.color_hex : "";
    $("xf-has-color").checked = !!hex;
    $("xf-color").value = hex || "#cccccc";
    $("xf-color").disabled = !hex;
    $("xf-image").value = f ? (f.image_url || "") : "";
    $("xf-image-file").value = "";
    showFixturePreview();
    $("xf-delete").hidden = !f;
    fixtureLinkEditor.reset(f ? linksFor("fixture", f.id) : []);
    openModal("fixture-modal");
    $("xf-name").focus();
  }

  // A picture is either uploaded or linked. Both end up as an address in
  // image_url. An upload is shrunk first, since a phone photo is far larger
  // than a card needs.
  const FIXTURE_BUCKET = "fixture-images";
  // Demo mode hands back a blob address, which must not gain an https prefix.
  function picUrl(u) { return /^blob:/.test(u) ? u : safeUrl(u); }
  function showFixturePreview() {
    const url = $("xf-image").value.trim();
    const file = $("xf-image-file").files[0];
    const img = $("xf-image-preview");
    img.hidden = !(url || file);
    if (file) img.src = URL.createObjectURL(file);
    else if (url) img.src = picUrl(url);
    $("xf-image-remove").hidden = img.hidden;
  }
  function shrinkImage(file, max) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        c.toBlob((blob) => resolve(blob
          ? new File([blob], file.name.replace(/\.[^.]*$/, "") + ".jpg", { type: "image/jpeg" })
          : file), "image/jpeg", 0.85);
      };
      img.onerror = () => resolve(file);
      img.src = URL.createObjectURL(file);
    });
  }
  $("xf-image").addEventListener("input", () => { $("xf-image-file").value = ""; showFixturePreview(); });
  $("xf-image-file").addEventListener("change", () => { $("xf-image").value = ""; showFixturePreview(); });
  $("xf-image-remove").addEventListener("click", () => {
    $("xf-image").value = "";
    $("xf-image-file").value = "";
    showFixturePreview();
  });
  $("xf-image-preview").addEventListener("error", () => { $("xf-image-preview").hidden = true; });

  $("xf-has-color").addEventListener("change", () => {
    $("xf-color").disabled = !$("xf-has-color").checked;
  });

  $("fixture-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = $("xf-id").value;
    const row = {
      name: $("xf-name").value.trim(),
      category: $("xf-category").value.trim() || "Other",
      brand: $("xf-brand").value.trim() || null,
      code: $("xf-code").value.trim() || null,
      location: $("xf-location").value.trim() || null,
      url: $("xf-url").value.trim() ? safeUrl($("xf-url").value.trim()) : null,
      color_hex: $("xf-has-color").checked ? $("xf-color").value : null,
      notes: $("xf-notes").value.trim() || null,
    };
    const typed = $("xf-image").value.trim();
    row.image_url = typed ? picUrl(typed) : null;
    try {
      const file = $("xf-image-file").files[0];
      if (file) row.image_url = await getStore().upload(FIXTURE_BUCKET, await shrinkImage(file, 1200));
      let saved;
      if (id) {
        const existing = S.fixtures.find((x) => x.id === id);
        const patch = await getStore().update("fixtures", id, row);
        Object.assign(existing, patch || row);
        saved = existing;
      } else {
        saved = await getStore().insert("fixtures", Object.assign({ position: S.fixtures.length }, row));
        S.fixtures.push(saved);
      }
      await saveLinks(fixtureLinkEditor, "fixture_id", saved.id);
      closeModal("fixture-modal");
      toast("Saved.");
      renderFixtures();
    } catch (err) { fail(err); }
  });

  $("xf-delete").addEventListener("click", async () => {
    const id = $("xf-id").value;
    if (!id || !confirm("Delete this fixture?")) return;
    try {
      await getStore().remove("fixtures", id);
      S.fixtures = S.fixtures.filter((x) => x.id !== id);
      S.links = S.links.filter((l) => l.fixture_id !== id);
      closeModal("fixture-modal");
      toast("Deleted.");
      renderFixtures();
    } catch (e) { fail(e); }
  });

  $("btn-new-fixture").addEventListener("click", () => openFixtureModal(null));

  // ------------------------------------------------------------------
  // Schedules, such as the trash rotation
  // ------------------------------------------------------------------
  const MONTHS = ["January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"];
  const byPosition = (a, b) => (a.position || 0) - (b.position || 0);

  function slotsFor(scheduleId) {
    return S.scheduleSlots.filter((x) => x.schedule_id === scheduleId).sort(byPosition);
  }
  function rangesFor(slotId) { return S.slotRanges.filter((r) => r.slot_id === slotId).sort(byPosition); }
  function peopleFor(slotId) { return S.slotPeople.filter((p) => p.slot_id === slotId).sort(byPosition); }

  // A row covers one or more date ranges. When it repeats every year the
  // year is ignored, a range may wrap past December, and a range ending on
  // February 28 also covers the 29th. The email function in
  // supabase/functions/send-reminders applies the same rules, so keep the
  // two in step.
  function dayDiff(a, b) {
    return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
  }
  function rangeCovers(r, yearly, day) {
    if (!r.start_date || !r.end_date) return false;
    if (!yearly) return day >= r.start_date && day <= r.end_date;
    if (dayDiff(r.start_date, r.end_date) >= 365) return true;
    const s = r.start_date.slice(5);
    const e = r.end_date.slice(5) === "02-28" ? "02-29" : r.end_date.slice(5);
    const t = day.slice(5);
    return s <= e ? t >= s && t <= e : t >= s || t <= e;
  }
  function lastDay(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
  function dateParts(s) { return { y: Number(s.slice(0, 4)), m: Number(s.slice(5, 7)), d: Number(s.slice(8, 10)) }; }

  // "November", "January/February", "March 3 to 20", with the year when the
  // row does not repeat.
  function rangeLabel(r, yearly) {
    if (!r.start_date || !r.end_date) return "";
    const a = dateParts(r.start_date), b = dateParts(r.end_date);
    const yr = (p) => yearly ? "" : " " + p.y;
    const wholeEnd = b.d === lastDay(b.y, b.m) || (yearly && b.m === 2 && b.d === 28);
    if (a.d === 1 && wholeEnd) {
      if (a.m === b.m && a.y === b.y) return MONTHS[a.m - 1] + yr(a);
      const span = (b.y - a.y) * 12 + b.m - a.m;
      const join = span === 1 || (yearly && span === -11) ? "/" : " to ";
      if (yearly || a.y === b.y) return MONTHS[a.m - 1] + join + MONTHS[b.m - 1] + yr(b);
      return MONTHS[a.m - 1] + yr(a) + join + MONTHS[b.m - 1] + yr(b);
    }
    if (r.start_date === r.end_date) return MONTHS[a.m - 1] + " " + a.d + (yearly ? "" : ", " + a.y);
    const end = a.m === b.m && a.y === b.y ? String(b.d) : MONTHS[b.m - 1] + " " + b.d;
    if (yearly) return MONTHS[a.m - 1] + " " + a.d + " to " + end;
    if (a.y === b.y) return MONTHS[a.m - 1] + " " + a.d + " to " + end + ", " + b.y;
    return MONTHS[a.m - 1] + " " + a.d + ", " + a.y + " to " + MONTHS[b.m - 1] + " " + b.d + ", " + b.y;
  }
  function periodOf(ranges, yearly) {
    return ranges.map((r) => rangeLabel(r, yearly)).filter(Boolean).join(", ");
  }
  function slotPeriod(s) { return periodOf(rangesFor(s.id), s.repeats_yearly !== false) || s.label || ""; }
  function isCurrentSlot(slot, day) {
    const yearly = slot.repeats_yearly !== false;
    return rangesFor(slot.id).some((r) => rangeCovers(r, yearly, day));
  }
  // Apartment numbers are stored bare. Older rows may still say "Apt 6".
  function apartment(v) { return String(v || "").replace(/^\s*apt\.?\s*/i, "").trim(); }
  function namesOf(slotId) {
    return peopleFor(slotId).map((p) => memberById(p.member_id)).filter(Boolean).map((m) => m.name);
  }
  function andList(names) {
    return names.length > 1 ? names.slice(0, -1).join(", ") + " and " + names[names.length - 1] : names[0] || "";
  }
  function hourLabel(h) {
    const n = Number(h) || 0;
    return (n % 12 || 12) + (n < 12 ? "AM" : "PM");
  }
  function remindLabel(sc) {
    const days = (sc.remind_days || []).slice().sort((a, b) => a - b);
    if (!days.length) return "";
    return "Reminders " + andList(days.map((d) => WEEKDAYS[d])) + " at " + hourLabel(sc.remind_hour == null ? 7 : sc.remind_hour);
  }

  // Each schedule's table sorts on its own. Its usual order is the one the
  // board set by dragging, and a heading only changes the view. A yearly
  // period sorts by where it falls in this year.
  const scheduleSorts = {};
  function scheduleSort(id) { return scheduleSorts[id] || (scheduleSorts[id] = { key: null, dir: 1 }); }
  const SLOT_VALUE = {
    period: (s) => {
      const r = rangesFor(s.id)[0];
      if (!r || !r.start_date) return null;
      return s.repeats_yearly !== false ? todayStr().slice(0, 4) + r.start_date.slice(4) : r.start_date;
    },
    apt: (s) => apartment(s.responsible) || null,
    people: (s) => namesOf(s.id).join(", ") || null,
  };
  function renderSchedules() {
    const today = todayStr();
    const list = S.schedules.slice().sort(byPosition);
    $("schedule-list").innerHTML = list.map((sc) => {
      const sort = scheduleSort(sc.id);
      const slots = slotsFor(sc.id);
      const sortTh = (key, label) => '<th scope="col" data-sort="' + key + '" aria-sort="' +
        (sort.key === key ? (sort.dir > 0 ? "ascending" : "descending") : "none") +
        '"><button type="button">' + label + "</button></th>";
      const rows = sortRows(slots.slice(), sort, SLOT_VALUE).map((s) => {
        const on = isCurrentSlot(s, today);
        return '<tr class="' + (on ? "slot-current" : "") + '">' +
          "<td>" + esc(slotPeriod(s)) + (on ? ' <span class="badge badge-open">Now</span>' : "") + "</td>" +
          "<td>" + esc(apartment(s.responsible)) + "</td>" +
          "<td>" + esc(namesOf(s.id).join(", ")) +
            (s.description ? '<div class="sub">' + esc(s.description) + "</div>" : "") + "</td></tr>";
      }).join("");
      const reminders = remindLabel(sc);
      return '<article class="schedule-card tone-green">' +
        '<div class="schedule-head">' +
          "<div><h3>" + esc(sc.name) + "</h3>" +
          (sc.description ? '<p class="sub">' + esc(sc.description) + "</p>" : "") +
          (reminders ? '<p class="sub">' + esc(reminders) + "</p>" : "") + "</div>" +
          '<button type="button" class="btn" data-schedule="' + sc.id + '">Edit</button>' +
        "</div>" +
        (slots.length
          ? '<div class="table-wrap"><table class="table schedule-table" data-sort-table="' + sc.id + '"><thead><tr>' +
            sortTh("period", "Period") + sortTh("apt", "Apartment") + sortTh("people", "People") +
            "</tr></thead><tbody>" + rows + "</tbody></table></div>"
          : '<p class="link-none">No rows yet.</p>') +
        "</article>";
    }).join("");
    $("schedule-empty").hidden = S.schedules.length > 0;
  }

  // Editor for the rows of a schedule. A row is an apartment, an optional
  // description, one or more date ranges, and the people on it. Rows reorder
  // by dragging only and remove with the x, by Evan's choice.
  const slotEditor = (function () {
    let draft = [];
    let removed = [];
    let dragFrom = null;
    const el = $("cf-slots");
    const X_ICON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">' +
      '<path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    const GRIP = '<span class="doc-grip" aria-hidden="true"><svg viewBox="0 0 16 16" width="16" height="16">' +
      '<circle cx="6" cy="4" r="1.4" fill="currentColor"/><circle cx="10" cy="4" r="1.4" fill="currentColor"/>' +
      '<circle cx="6" cy="8" r="1.4" fill="currentColor"/><circle cx="10" cy="8" r="1.4" fill="currentColor"/>' +
      '<circle cx="6" cy="12" r="1.4" fill="currentColor"/><circle cx="10" cy="12" r="1.4" fill="currentColor"/>' +
      "</svg></span>";

    function move(from, to) {
      if (to < 0 || to >= draft.length) return;
      draft.splice(to, 0, draft.splice(from, 1)[0]);
      render();
    }
    function personLabel(m) {
      return m.name + (m.apartment ? ", apartment " + apartment(m.apartment) : "");
    }
    function slotHtml(s, i) {
      const n = i + 1;
      const ranges = s.ranges.map((r, j) =>
        '<div class="range-row">' +
          '<label class="field"><span class="visually-hidden">Row ' + n + ", from</span>" +
            '<input class="input" type="date" data-r="start_date" data-i="' + i + '" data-j="' + j + '" value="' + esc(r.start_date || "") + '"></label>' +
          '<span class="range-to" aria-hidden="true">to</span>' +
          '<label class="field"><span class="visually-hidden">Row ' + n + ", to</span>" +
            '<input class="input" type="date" data-r="end_date" data-i="' + i + '" data-j="' + j + '" value="' + esc(r.end_date || "") + '"></label>' +
          '<button type="button" class="row-x" data-rmr="' + i + ":" + j + '" aria-label="Remove these dates">' + X_ICON + "</button>" +
        "</div>").join("");
      const people = s.people.map((p, k) => {
        const m = memberById(p.member_id);
        const name = m ? m.name : "Removed person";
        return '<div class="person-row">' +
          '<span class="person-name">' + esc(name) + "</span>" +
          '<label class="checkbox-row"><input type="checkbox" data-pm="' + i + ":" + k + '"' + (p.muted ? "" : " checked") + ">" +
            '<span>Emails<span class="visually-hidden"> for ' + esc(name) + "</span></span></label>" +
          '<button type="button" class="row-x" data-rmp="' + i + ":" + k + '" aria-label="Remove ' + esc(name) + '">' + X_ICON + "</button>" +
        "</div>";
      }).join("");
      const taken = new Set(s.people.map((p) => p.member_id));
      const choices = S.members.filter((m) => !taken.has(m.id) && livesHere(m))
        .sort((a, b) => apartment(a.apartment).localeCompare(apartment(b.apartment), undefined, { numeric: true }) || a.name.localeCompare(b.name));
      return '<div class="doc-row slot-row" draggable="true" data-i="' + i + '">' + GRIP +
        '<div class="slot-body">' +
          '<div class="doc-fields slot-fields">' +
            '<label class="field"><span class="visually-hidden">Row ' + n + ", apartment</span>" +
              '<select class="input" data-f="responsible" data-i="' + i + '">' + apartmentOptions(s.responsible, "Apartment") + "</select></label>" +
            '<label class="field"><span class="visually-hidden">Row ' + n + ", description</span>" +
              '<input class="input" data-f="description" data-i="' + i + '" placeholder="Description (optional)" value="' + esc(s.description || "") + '"></label>' +
          "</div>" +
          '<div class="slot-ranges">' + ranges +
            '<div class="slot-line">' +
              '<button type="button" class="btn" data-addr="' + i + '">Add dates</button>' +
              '<label class="checkbox-row"><input type="checkbox" data-yearly="' + i + '"' + (s.repeats_yearly ? " checked" : "") + ">" +
                "<span>Repeats every year</span></label>" +
            "</div>" +
          "</div>" +
          '<div class="slot-people">' + people +
            (choices.length
              ? '<label class="field"><span class="visually-hidden">Row ' + n + ", add a person</span>" +
                '<select class="input" data-addp="' + i + '"><option value="">Add a person</option>' +
                choices.map((m) => '<option value="' + m.id + '">' + esc(personLabel(m)) + "</option>").join("") +
                "</select></label>"
              : "") +
          "</div>" +
        "</div>" +
        '<button type="button" class="row-x" data-rm="' + i + '" aria-label="Remove row ' + n + '">' + X_ICON + "</button>" +
        "</div>";
    }
    function render(focus) {
      if (!draft.length) { el.innerHTML = '<p class="link-none">No rows yet.</p>'; return; }
      el.innerHTML = draft.map(slotHtml).join("");
      el.querySelectorAll(".slot-row").forEach((row) => {
        row.addEventListener("dragstart", (e) => {
          if (e.target !== row) return;
          dragFrom = Number(row.dataset.i);
          row.classList.add("dragging");
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", String(dragFrom));
        });
        row.addEventListener("dragend", () => { row.classList.remove("dragging"); dragFrom = null; });
        row.addEventListener("dragover", (e) => { e.preventDefault(); row.classList.add("drag-over"); });
        row.addEventListener("dragleave", () => row.classList.remove("drag-over"));
        row.addEventListener("drop", (e) => {
          e.preventDefault();
          row.classList.remove("drag-over");
          const to = Number(row.dataset.i);
          if (dragFrom != null && dragFrom !== to) move(dragFrom, to);
        });
      });
      if (focus) { const f = el.querySelector(focus); if (f) f.focus(); }
    }
    const pair = (v) => v.split(":").map(Number);

    el.addEventListener("input", (e) => {
      const t = e.target;
      if (t.dataset.f) draft[Number(t.dataset.i)][t.dataset.f] = t.value;
      if (t.dataset.r) draft[Number(t.dataset.i)].ranges[Number(t.dataset.j)][t.dataset.r] = t.value;
    });
    el.addEventListener("change", (e) => {
      const t = e.target;
      if (t.dataset.yearly) draft[Number(t.dataset.yearly)].repeats_yearly = t.checked;
      if (t.dataset.pm) { const [i, k] = pair(t.dataset.pm); draft[i].people[k].muted = !t.checked; }
      if (t.dataset.addp && t.value) {
        const i = Number(t.dataset.addp);
        draft[i].people.push({ member_id: t.value, muted: false });
        render('[data-addp="' + i + '"]');
      }
    });
    el.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.rm) {
        const i = Number(b.dataset.rm);
        if (draft[i].id) removed.push(draft[i].id);
        draft.splice(i, 1);
        render();
      } else if (b.dataset.addr) {
        const i = Number(b.dataset.addr);
        draft[i].ranges.push({ start_date: "", end_date: "" });
        render('[data-r="start_date"][data-i="' + i + '"][data-j="' + (draft[i].ranges.length - 1) + '"]');
      } else if (b.dataset.rmr) {
        const [i, j] = pair(b.dataset.rmr);
        const r = draft[i].ranges.splice(j, 1)[0];
        if (r.id) draft[i].removedRanges.push(r.id);
        render('[data-addr="' + i + '"]');
      } else if (b.dataset.rmp) {
        const [i, k] = pair(b.dataset.rmp);
        const p = draft[i].people.splice(k, 1)[0];
        if (p.id) draft[i].removedPeople.push(p.id);
        render();
      }
    });
    $("cf-slot-add").addEventListener("click", () => {
      draft.push({ responsible: "", description: "", repeats_yearly: true,
        ranges: [{ start_date: "", end_date: "" }], people: [], removedRanges: [], removedPeople: [] });
      render('[data-f="responsible"][data-i="' + (draft.length - 1) + '"]');
    });

    // Ranges with neither date are dropped. Rows with no dates, apartment or
    // people are dropped too.
    function cleaned(s) {
      return Object.assign({}, s, { ranges: s.ranges.filter((r) => r.start_date || r.end_date) });
    }
    return {
      reset(existing) {
        draft = existing.map((s) => ({
          id: s.id, responsible: s.responsible, description: s.description || "",
          repeats_yearly: s.repeats_yearly !== false,
          ranges: rangesFor(s.id).map((r) => ({ id: r.id, start_date: r.start_date, end_date: r.end_date })),
          people: peopleFor(s.id).map((p) => ({ id: p.id, member_id: p.member_id, muted: !!p.muted })),
          removedRanges: [], removedPeople: [],
        }));
        removed = [];
        render();
      },
      rows: () => draft.map(cleaned)
        .filter((s) => s.id || s.ranges.length || apartment(s.responsible) || s.people.length || (s.description || "").trim()),
      removed: () => removed,
      problem() {
        for (const s of this.rows()) {
          for (const r of s.ranges) {
            if (!r.start_date || !r.end_date) return "Each date range needs a start and an end.";
            if (!s.repeats_yearly && r.end_date < r.start_date) return "A date range ends before it starts.";
          }
        }
        return null;
      },
    };
  })();

  const remindDayBoxes = () => Array.from(document.querySelectorAll("#cf-days input[type=checkbox]"));
  $("cf-hour").innerHTML = Array.from({ length: 24 }, (_, h) =>
    '<option value="' + h + '">' + hourLabel(h) + "</option>").join("");

  function openScheduleModal(sc) {
    $("schedule-modal-title").textContent = sc ? "Edit schedule" : "Add schedule";
    $("cf-id").value = sc ? sc.id : "";
    $("cf-name").value = sc ? sc.name : "";
    $("cf-desc").value = sc ? (sc.description || "") : "";
    const days = (sc && sc.remind_days) || [];
    remindDayBoxes().forEach((b) => { b.checked = days.includes(Number(b.value)); });
    $("cf-hour").value = String(sc && sc.remind_hour != null ? sc.remind_hour : 7);
    $("cf-delete").hidden = !sc;
    slotEditor.reset(sc ? slotsFor(sc.id) : []);
    openModal("schedule-modal");
    $("cf-name").focus();
  }

  $("schedule-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const problem = slotEditor.problem();
    if (problem) { toast(problem, true); return; }
    const id = $("cf-id").value;
    const row = {
      name: $("cf-name").value.trim(),
      description: $("cf-desc").value.trim() || null,
      remind_days: remindDayBoxes().filter((b) => b.checked).map((b) => Number(b.value)),
      remind_hour: Number($("cf-hour").value),
    };
    const store = getStore();
    try {
      let saved;
      if (id) {
        const existing = S.schedules.find((x) => x.id === id);
        const patch = await store.update("schedules", id, row);
        Object.assign(existing, patch || row);
        saved = existing;
      } else {
        saved = await store.insert("schedules", Object.assign({ position: S.schedules.length }, row));
        S.schedules.push(saved);
      }
      for (const rid of slotEditor.removed()) {
        await store.remove("scheduleSlots", rid);
        S.scheduleSlots = S.scheduleSlots.filter((x) => x.id !== rid);
        S.slotRanges = S.slotRanges.filter((x) => x.slot_id !== rid);
        S.slotPeople = S.slotPeople.filter((x) => x.slot_id !== rid);
      }
      const rows = slotEditor.rows();
      for (let i = 0; i < rows.length; i++) {
        const s = rows[i];
        const patch = {
          label: periodOf(s.ranges, s.repeats_yearly),
          responsible: apartment(s.responsible) || null,
          description: (s.description || "").trim() || null,
          repeats_yearly: !!s.repeats_yearly,
          position: i,
        };
        let slotId = s.id;
        if (s.id) {
          const existing = S.scheduleSlots.find((x) => x.id === s.id);
          await store.update("scheduleSlots", s.id, patch);
          if (existing) Object.assign(existing, patch);
        } else {
          const created = await store.insert("scheduleSlots", Object.assign({ schedule_id: saved.id }, patch));
          S.scheduleSlots.push(created);
          slotId = created.id;
        }

        for (const rid of s.removedRanges) {
          await store.remove("slotRanges", rid);
          S.slotRanges = S.slotRanges.filter((x) => x.id !== rid);
        }
        for (let j = 0; j < s.ranges.length; j++) {
          const r = s.ranges[j];
          const rp = { start_date: r.start_date, end_date: r.end_date, position: j };
          if (r.id) {
            const existing = S.slotRanges.find((x) => x.id === r.id);
            await store.update("slotRanges", r.id, rp);
            if (existing) Object.assign(existing, rp);
          } else {
            S.slotRanges.push(await store.insert("slotRanges", Object.assign({ slot_id: slotId }, rp)));
          }
        }

        for (const pid of s.removedPeople) {
          await store.remove("slotPeople", pid);
          S.slotPeople = S.slotPeople.filter((x) => x.id !== pid);
        }
        for (let k = 0; k < s.people.length; k++) {
          const p = s.people[k];
          const pp = { member_id: p.member_id, muted: !!p.muted, position: k };
          if (p.id) {
            const existing = S.slotPeople.find((x) => x.id === p.id);
            await store.update("slotPeople", p.id, pp);
            if (existing) Object.assign(existing, pp);
          } else {
            S.slotPeople.push(await store.insert("slotPeople", Object.assign({ slot_id: slotId }, pp)));
          }
        }
      }
      closeModal("schedule-modal");
      toast("Saved.");
      renderSchedules();
    } catch (err) { fail(err); }
  });

  $("cf-delete").addEventListener("click", async () => {
    const id = $("cf-id").value;
    if (!id || !confirm("Delete this schedule and all of its rows?")) return;
    try {
      await getStore().remove("schedules", id);
      S.schedules = S.schedules.filter((x) => x.id !== id);
      const gone = new Set(S.scheduleSlots.filter((x) => x.schedule_id === id).map((x) => x.id));
      S.scheduleSlots = S.scheduleSlots.filter((x) => x.schedule_id !== id);
      S.slotRanges = S.slotRanges.filter((x) => !gone.has(x.slot_id));
      S.slotPeople = S.slotPeople.filter((x) => !gone.has(x.slot_id));
      closeModal("schedule-modal");
      toast("Deleted.");
      renderSchedules();
    } catch (e) { fail(e); }
  });

  $("btn-new-schedule").addEventListener("click", () => openScheduleModal(null));

  // ------------------------------------------------------------------
  // Billing: common charges and other invoices, paid through Stripe
  // ------------------------------------------------------------------
  // Billing is switched on per building by a superadmin. start() sets this
  // once it knows the building.
  let billingAvailable = demoMode;
  // Who is signed in, from the billing function: their role, whether they
  // hold the banking responsibility, and their own apartment with its
  // invoices and payments. Null when the function could not be reached.
  let ME = null;
  let billingError = "";
  const isManager = () => !!(ME && ME.manager);
  // An owner who is not on the board sees their own apartment and nothing
  // else. The proxy enforces that. This only decides what to draw.
  const ownerMode = () => !!(ME && ME.role === "owner");
  // A board member tied to an apartment has Billing as a group in the
  // menu, as Evan asked on 2026-12-09: All apartments is the building's
  // billing and Your apartment is exactly what an owner sees. The address
  // reads /mine there, which the billing emails link to.
  let viewAs = "board";
  let currentView = "dashboard";
  const canSwitch = () => !!(ME && ME.role === "board" && ME.unit);
  const ownerView = () => ownerMode() || (viewAs === "owner" && canSwitch());
  function setOwnerView(on) {
    const want = !!on && canSwitch();
    if (want !== (viewAs === "owner")) { viewAs = want ? "owner" : "board"; renderBilling(); }
    showView("billing");
    window.scrollTo(0, 0);
  }

  // ---------------- account menu ----------------
  // The signed in person's picture, from Gravatar, over their initials. It
  // opens a menu with the person's other buildings, Your account, Admin for
  // a superadmin, and Sign out.
  function initials(name) {
    const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    return ((parts[0] || "").charAt(0) + (parts.length > 1 ? parts[parts.length - 1].charAt(0) : "")).toUpperCase();
  }
  function whoAmI() {
    const m = ME && ME.member_id ? memberById(ME.member_id) : null;
    const role = (SESSION && SESSION.role) || {};
    const mine = myId() ? memberById(myId()) : null;
    return { name: (mine && mine.name) || (ME && ME.name) || (m && m.name) || role.name || "",
      email: (mine && mine.email) || (ME && ME.email) || (m && m.email) || (SESSION && SESSION.email) || "" };
  }
  const TICK = '<svg class="tick" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M2.5 8.5l3.5 3.5 7.5-8" ' +
    'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const PERSON = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><circle cx="12" cy="8.5" r="4" ' +
    'fill="currentColor"/><path d="M4 20.5c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5z" fill="currentColor"/></svg>';
  function renderUserMenu() {
    const signOut = !demoMode && !!SESSION;
    const others = SESSION ? (SESSION.buildings || []) : [];
    const here = SESSION && SESSION.building ? SESSION.building.id : null;
    // The buildings to choose from. A superadmin's open building is listed
    // too, when it is not one of their own.
    const list = others.slice();
    if (here && !list.some((b) => b.id === here)) list.unshift(SESSION.building);
    const admin = !!(SESSION && SESSION.superadmin);
    const me = !!myId() || demoMode;
    $("user-menu-wrap").hidden = !(signOut || admin || me);
    const who = whoAmI();
    const hash = gravatar.get(emailKey(who));
    const letters = initials(who.name || who.email);
    $("user-btn").innerHTML = '<span class="avatar avatar-menu" aria-hidden="true">' + (letters ? esc(letters) : PERSON) +
      (hash && !noGravatar.has(hash) ? '<img src="https://gravatar.com/avatar/' + hash + '?s=128&d=404" data-h="' + hash +
        '" alt="" referrerpolicy="no-referrer">' : "") + "</span>";
    $("user-btn").setAttribute("aria-label", who.name ? "Account menu, " + who.name : "Account menu");
    const sep = '<div class="user-sep" role="separator"></div>';
    $("user-menu").innerHTML =
      // The name only: everyone knows their own email.
      (who.name || who.email ? '<div class="user-who"><div class="user-name">' + esc(who.name || who.email) + "</div></div>" : "") +
      (list.length > 1 ? list.map((b) => '<button type="button" class="user-item" role="menuitemradio" data-building="' +
        esc(b.id) + '" aria-checked="' + (b.id === here) + '">' + TICK + esc(b.name) + "</button>").join("") : "") +
      (me ? sep + '<button type="button" class="user-item" role="menuitem" data-account>Your account</button>' : "") +
      (admin ? (me ? "" : sep) + '<a class="user-item" role="menuitem" href="/admin" data-route>Admin</a>' : "") +
      (signOut ? sep + '<button type="button" class="user-item user-signout" role="menuitem" data-signout>Sign out</button>' : "");
  }
  function userMenuOpen() { return !$("user-menu").hidden; }
  function closeUserMenu(refocus) {
    if (!userMenuOpen()) return;
    $("user-menu").hidden = true;
    $("user-btn").setAttribute("aria-expanded", "false");
    if (refocus) $("user-btn").focus();
  }
  function openUserMenu() {
    $("user-menu").hidden = false;
    $("user-btn").setAttribute("aria-expanded", "true");
    const items = Array.from($("user-menu").querySelectorAll(".user-item"));
    const start = items.find((x) => x.getAttribute("aria-checked") === "true") || items[0];
    if (start) start.focus();
  }
  $("user-btn").addEventListener("click", () => { if (userMenuOpen()) closeUserMenu(true); else openUserMenu(); });
  $("user-menu").addEventListener("click", (e) => {
    const other = e.target.closest("[data-building]");
    if (other) { closeUserMenu(true); openBuilding(other.dataset.building); return; }
    if (e.target.closest("a[data-route]")) { closeUserMenu(false); return; }
    if (e.target.closest("[data-account]")) { closeUserMenu(true); openMeModal(); }
  });
  // Arrow keys move through the menu, Escape closes it and hands focus back,
  // and Tab or a click anywhere else closes it. It does not close on losing
  // focus, because Safari does not focus a button that is clicked, so the
  // menu would vanish under the pointer before the click landed.
  $("user-menu-wrap").addEventListener("keydown", (e) => {
    if (e.key === "Escape" && userMenuOpen()) { e.stopPropagation(); closeUserMenu(true); return; }
    if (e.key === "Tab") { closeUserMenu(false); return; }
    if (e.key === "ArrowDown" && !userMenuOpen()) { e.preventDefault(); openUserMenu(); return; }
    if (!userMenuOpen() || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const items = Array.from($("user-menu").querySelectorAll(".user-item"));
    const at = items.indexOf(document.activeElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1
      : (at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    if (items[next]) items[next].focus();
  });
  document.addEventListener("click", (e) => { if (!$("user-menu-wrap").contains(e.target)) closeUserMenu(false); });

  // A mistake in a form is said plainly. Anything else went wrong.
  function invalid(message, el) {
    if (el) el.focus();
    const e = new Error(message);
    e.invalid = true;
    return e;
  }
  function billFail(err) { if (err && err.invalid) toast(err.message, true); else fail(err); }

  // Money is whole cents in the billing tables.
  function fmtCents(c) { return fmtMoney((c || 0) / 100); }
  function centsInput(c) { return c == null ? "" : (c / 100).toFixed(2); }
  /** Cents from typed dollars. Null when empty, NaN when it is not an amount. */
  function toCents(str) {
    const s = String(str || "").replace(/[$,\s]/g, "");
    if (!s) return null;
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
    return Math.round(Number(s) * 100);
  }
  function unitById(id) { return S.units.find((u) => u.id === id); }
  function unitLabel(u) { const a = apartment(u.apartment); return a ? "Apt " + a : u.name; }
  // Apartments list by number everywhere, with any lacking one last.
  function sortedUnits() {
    return S.units.slice().sort((a, b) =>
      compareVals(apartment(a.apartment) || null, apartment(b.apartment) || null) || a.name.localeCompare(b.name));
  }
  function peopleOfUnit(id) { return S.members.filter((m) => m.billing_unit_id === id); }
  // An apartment's owners come from the people tied to it, so an edit on
  // the People tab shows here, and its number from the Apartments list. The
  // database does the same for its own copy, through billing_sync_unit(),
  // which the emails read. Keep the two rules alike: names sorted and joined
  // with a slash. With nobody tied, an apartment keeps the names it had.
  function syncUnit(u) {
    const people = peopleOfUnit(u.id).filter((m) => String(m.name || "").trim());
    if (people.length) {
      u.name = people.map((m) => m.name.trim())
        .sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0)).join(" / ");
    }
    // The number comes from the building's apartments list, as in
    // billing_sync_unit(). Only a record from before the list goes by its people.
    const a = u.apartment_id && S.apartments.find((x) => x.id === u.apartment_id);
    if (a) { u.apartment = a.name; return; }
    const apts = people.map((m) => apartment(m.apartment)).filter(Boolean).sort();
    if (apts.length) u.apartment = apts[0];
  }
  function syncUnits() { (S.units || []).forEach(syncUnit); }

  // An unpaid invoice past its due date reads as past due. That is worked
  // out here, never stored.
  function invoiceState(i) {
    if (i.status !== "open") return i.status;
    return i.due_date < todayStr() ? "pastdue" : "open";
  }
  const INVOICE_LABEL = { open: "Due", pastdue: "Past due", processing: "Processing", paid: "Paid", void: "Void" };
  const INVOICE_BADGE = { open: "open", pastdue: "high", processing: "cat", paid: "done", void: "canceled" };
  const INVOICE_RANK = { pastdue: 0, open: 1, processing: 2, paid: 3, void: 4 };
  function invoiceBadge(i) {
    const st = invoiceState(i);
    return '<span class="badge badge-' + INVOICE_BADGE[st] + '">' + INVOICE_LABEL[st] + "</span>";
  }
  const METHOD_LABEL = { bank: "by bank", card: "by card", manual: "recorded by the board" };
  const PAYMENT_LABEL = { processing: "Processing", succeeded: "Paid", failed: "Failed", refunded: "Refunded", disputed: "Disputed" };
  // One line per payment, such as "Paid 12/02/2026 (Fee: $0.34)", in the
  // invoice dialogs of the board and of an owner.
  function mdy(d) { return d ? d.slice(5, 7) + "/" + d.slice(8, 10) + "/" + d.slice(0, 4) : ""; }
  function paymentLine(p) {
    const extra = [p.fee_cents ? "Fee: " + fmtCents(p.fee_cents) : "", p.note || "", p.failure || ""].filter(Boolean);
    const bad = p.status === "failed" || p.status === "disputed";
    return '<li class="pay-line' + (bad ? " is-late" : "") + '">' + esc((PAYMENT_LABEL[p.status] || p.status) + " " +
      mdy(ymd(new Date(p.settled_at || p.created_at))) + (extra.length ? " (" + extra.join(", ") + ")" : "")) + "</li>";
  }

  // What a card payer is charged so the building receives the invoice
  // amount after Stripe's fee. The fee is taken on the total, fee included,
  // so this divides. The billing function does the same sum and is the one
  // that counts.
  function cardRates() {
    if (ME && ME.card) return ME.card;
    const s = S.billing || {};
    return { enabled: s.cards_enabled !== false, percent: s.card_percent == null ? 2.9 : s.card_percent,
      fixed_cents: s.card_fixed_cents == null ? 30 : s.card_fixed_cents };
  }
  function cardTotal(cents) {
    const r = cardRates();
    return Math.ceil((cents + Number(r.fixed_cents || 0)) * 100000 / (100000 - Math.round(Number(r.percent || 0) * 1000)));
  }

  // A charge's automatic increase, the same rule as amountDue() in the
  // billing function: every increase_months, by a percent or a dollar
  // amount added to each apartment.
  function planIncreases(p) {
    if (!p.next_increase_on) return false;
    return p.increase_kind === "amount" ? p.increase_cents != null : p.increase_percent != null;
  }
  function monthsAfter(dateStr, n) {
    const d = new Date(dateStr + "T00:00:00");
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + n);
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
    return ymd(d);
  }
  function planAmountOn(p, base, due) {
    let cents = base;
    if (!planIncreases(p)) return cents;
    const months = Math.max(1, Number(p.increase_months) || 12);
    for (let n = p.next_increase_on, i = 0; n && n <= due && i < 600; n = monthsAfter(n, months), i++) {
      cents = p.increase_kind === "amount" ? cents + Number(p.increase_cents || 0)
        : Math.floor((cents * (100000 + Math.round(Number(p.increase_percent) * 1000)) + 50000) / 100000);
    }
    return cents;
  }
  function increaseLabel(p) {
    if (!planIncreases(p)) return "None";
    const by = p.increase_kind === "amount" ? fmtCents(p.increase_cents) : Number(p.increase_percent) + "%";
    const months = Number(p.increase_months) || 12;
    return by + " every " + (months === 12 ? "year" : months === 1 ? "month" : months + " months") + ", next on " + fmtDate(p.next_increase_on);
  }
  /** The next due date of a repeating charge, or null once it has ended. */
  function planNextDue(p) {
    for (let k = 0; k < 2400; k++) {
      const due = k ? advanceDate(p.first_due, p.frequency, k) : p.first_due;
      if (!due || (p.ends_on && due > p.ends_on)) return null;
      if (due >= todayStr()) return due;
    }
    return null;
  }
  const PLAN_LABEL = { monthly: "Monthly", quarterly: "Quarterly", annual: "Yearly" };
  // Payment terms: the invoice goes out this many days before it is due.
  // Stored as billing_plans.issue_days_before.
  const TERMS = [0, 5, 10, 15, 30];
  function termsLabel(days) { return Number(days) ? "Net " + Number(days) : "On the due date"; }
  /** The 1st of next month, the default due date. */
  function firstOfNextMonth() {
    const d = new Date();
    return ymd(new Date(d.getFullYear(), d.getMonth() + 1, 1));
  }

  // ---------------- the billing function ----------------
  async function billingCall(route, body) {
    if (demoMode) return demoBilling(route, body || {});
    const resp = await fetch(apiBase() + "/functions/v1/billing/" + route, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await resp.text();
    let data;
    try { data = JSON.parse(text); } catch (e) { data = { error: text || "The billing function did not answer." }; }
    if (!resp.ok || data.error) throw new Error(data.error || data.message || "The billing function returned " + resp.status + ".");
    return data;
  }

  // Demo mode has no Stripe, so each action just changes the sample data.
  function demoMe() {
    const as = new URLSearchParams(location.search).get("as");
    const u = sortedUnits()[0];
    const invoices = S.invoices.filter((i) => i.unit_id === u.id && i.status !== "void")
      .sort((a, b) => b.due_date.localeCompare(a.due_date));
    return {
      role: as === "owner" ? "owner" : "board", manager: as !== "owner" && as !== "board",
      name: S.members[0].name, email: S.members[0].email, member_id: S.members[0].id, phone: S.members[0].phone || null,
      enabled: !!S.billing.enabled, card: { enabled: !!S.billing.cards_enabled, percent: 2.9, fixed_cents: 30 },
      unit: { id: u.id, name: u.name, apartment: u.apartment, autopay: !!(u.autopay && u.pm_id), bank: u.pm_id ? u.pm_label : null,
        owners: peopleOfUnit(u.id).map((m) => ({ id: m.id, name: m.name, email: m.email || null, phone: m.phone || null }))
          .sort((a, b) => a.name.localeCompare(b.name)) },
      invoices, payments: S.payments.filter((p) => p.unit_id === u.id),
      upcoming: demoUpcoming(u),
      contact: managerMember() && { name: managerMember().name, email: managerMember().email || null, phone: managerMember().phone || null },
    };
  }
  // A rough copy of upcomingCharges() in the billing function, for demo
  // mode only. The function's own answer is what the real site shows.
  function demoUpcoming(u) {
    const out = [];
    S.plans.filter((p) => p.active !== false).forEach((p) => {
      const a = S.planAmounts.find((x) => x.plan_id === p.id && x.unit_id === u.id);
      if (!a) return;
      for (let k = 0, found = 0; k < 600 && found < 3; k++) {
        const due = k ? advanceDate(p.first_due, p.frequency, k) : p.first_due;
        if (!due || (p.ends_on && due > p.ends_on)) break;
        if (due < todayStr() || S.invoices.some((i) => i.unit_id === u.id && i.plan_id === p.id && (i.period || i.due_date) === due)) continue;
        const cents = planAmountOn(p, a.amount_cents, due);
        out.push({ plan_id: p.id, due_date: due, amount_cents: cents, description: p.name + ", " +
          new Date(due + "T00:00:00").toLocaleDateString("en-US", { month: "long", year: "numeric" }) });
        found++;
      }
    });
    return out.sort((x, y) => x.due_date.localeCompare(y.due_date)).slice(0, 3);
  }
  function demoBilling(route, body) {
    const u = sortedUnits()[0];
    const settle = (ids, method) => ids.forEach((id) => {
      const inv = S.invoices.find((i) => i.id === id);
      if (!inv || inv.status !== "open") return;
      Object.assign(inv, { status: "paid", paid_on: todayStr() });
      S.payments.push({ id: crypto.randomUUID(), invoice_id: inv.id, unit_id: inv.unit_id, amount_cents: inv.amount_cents,
        fee_cents: method === "card" ? cardTotal(inv.amount_cents) - inv.amount_cents : 0, method, status: "succeeded",
        created_at: new Date().toISOString(), settled_at: new Date().toISOString() });
    });
    if (route === "setup") Object.assign(u, { pm_id: "demo", pm_label: "Sample Bank checking x6789", autopay: !!body.autopay || !!u.autopay });
    if (route === "forget") Object.assign(u, { pm_id: null, pm_label: null, autopay: false });
    if (route === "autopay") u.autopay = !!body.on;
    if (route === "pay") settle(body.invoices || [], body.method === "card" ? "card" : "bank");
    if (route === "charge") settle([body.invoice], "bank");
    if (route === "send") return { sent: 1, to: ["owner@example.com"] };
    if (route === "profile") {
      const name = String(body.name || "").trim();
      if (!name) throw new Error("Enter your name.");
      Object.assign(S.members[0], { name, phone: String(body.phone || "").trim() || null });
      syncUnits();
      return { name, phone: S.members[0].phone };
    }
    if (route === "preview") return { note: "Connect Supabase to build the real email.", html: "" };
    return route === "me" ? demoMe() : {};
  }

  /** Fetches the latest after something changed at Stripe or in the billing function. */
  async function refreshBilling() {
    if (!ownerMode() && !demoMode && billingAvailable) Object.assign(S, await getStore().loadBilling());
    try { ME = await billingCall("me"); billingError = ""; } catch (e) { billingError = "Billing is not available. " + e.message; }
    renderBilling();
  }

  // ---------------- my apartment ----------------
  // What an owner sees, and what a board member sees in the owner's view.
  // A summary on top: the owners, the apartment, the balance due with its
  // pay buttons, and the next payment. Then three tabs. The address carries
  // the tab, as "/mine/payments", so a reload stays put, and plain "/mine",
  // which the emails link to, is Invoices.
  const MINE_TABS = ["invoices", "payments", "totals", "account"];
  const MINE_TAB_LABEL = { invoices: "Invoices", payments: "Payments", totals: "Totals", account: "Account" };
  let mineTab = "invoices";
  const mineInvoiceSort = { key: null, dir: 1 };
  const minePaymentSort = { key: null, dir: 1 };
  const PAY_METHOD = { bank: "Bank", card: "Card", manual: "Recorded by the board" };

  function setMineTab(name, focus) {
    mineTab = MINE_TABS.includes(name) ? name : "invoices";
    MINE_TABS.forEach((t) => {
      const tab = $("mine-tab-" + t);
      if (!tab) return;
      const on = t === mineTab;
      tab.setAttribute("aria-selected", String(on));
      // Only the tab in use is a Tab stop. The arrow keys reach the others.
      tab.tabIndex = on ? 0 : -1;
      $("mine-panel-" + t).hidden = !on;
    });
    if (focus && $("mine-tab-" + mineTab)) $("mine-tab-" + mineTab).focus();
    if (currentView === "billing" && ownerView()) showView("billing");
  }
  function paidOn(p) { return ymd(new Date(p.settled_at || p.created_at)); }
  function myInvoice(id) { return ME.invoices.find((i) => i.id === id); }
  function payButtons(i) {
    if (i.status === "processing") return invoiceBadge(i);
    if (i.status !== "open") return "";
    return '<button type="button" class="btn btn-primary" data-bill="bank" data-inv="' + i.id + '">Pay ' + esc(fmtCents(i.amount_cents)) + " by bank</button>" +
      (cardRates().enabled ? '<button type="button" class="btn" data-bill="card" data-inv="' + i.id + '">Pay ' +
        esc(fmtCents(cardTotal(i.amount_cents))) + " by card</button>" : "");
  }
  function sortHead(sort, key, label, cls) {
    return '<th scope="col"' + (cls ? ' class="' + cls + '"' : "") + ' data-sort="' + key + '" aria-sort="' +
      (sort.key === key ? (sort.dir > 0 ? "ascending" : "descending") : "none") + '"><button type="button">' + label + "</button></th>";
  }

  function mineInvoices() {
    const rows = ME.invoices.slice().sort((a, b) => b.due_date.localeCompare(a.due_date) || b.number - a.number);
    if (!rows.length) return '<p class="empty-note">No invoices yet.</p>';
    sortRows(rows, mineInvoiceSort, {
      number: (i) => Number(i.number), due: (i) => i.due_date, amount: (i) => i.amount_cents,
      status: (i) => INVOICE_RANK[invoiceState(i)],
    });
    const s = mineInvoiceSort;
    return '<div class="table-wrap"><table class="table table-mine" id="mine-invoice-table" data-sort-table="mine-invoices"><thead><tr>' +
      sortHead(s, "number", "Invoice") + sortHead(s, "due", "Due") + sortHead(s, "amount", "Amount", "t-num") + sortHead(s, "status", "Status") +
      "</tr></thead><tbody>" + rows.map((i) => {
        const late = invoiceState(i) === "pastdue";
        return '<tr class="' + (late ? "row-overdue" : "row-plain") + '" data-mine-invoice="' + i.id + '">' +
          '<td><button type="button" class="row-open" data-mine-invoice="' + i.id + '">' + esc(i.description) + "</button>" +
            '<div class="t-desc">Invoice ' + esc(i.number) + "</div></td>" +
          '<td class="t-date' + (late ? " due-overdue" : "") + '">' + (late ? '<span class="visually-hidden">Past due </span>' : "") +
            esc(fmtDate(i.due_date)) + "</td>" +
          '<td class="t-num">' + esc(fmtCents(i.amount_cents)) + "</td>" +
          "<td>" + invoiceBadge(i) + "</td></tr>";
      }).join("") + "</tbody></table></div>";
  }

  function minePayments() {
    const rows = ME.payments.slice().sort((a, b) => String(b.settled_at || b.created_at).localeCompare(String(a.settled_at || a.created_at)));
    if (!rows.length) return '<p class="empty-note">No payments yet.</p>';
    const anyFees = rows.some((p) => p.fee_cents);
    sortRows(rows, minePaymentSort, {
      date: (p) => paidOn(p), what: (p) => { const i = myInvoice(p.invoice_id); return i ? Number(i.number) : null; },
      method: (p) => PAY_METHOD[p.method], amount: (p) => p.amount_cents, fee: (p) => p.fee_cents || null,
      status: (p) => PAYMENT_LABEL[p.status],
    });
    const s = minePaymentSort;
    return '<div class="toolbar"><button type="button" class="btn toolbar-end" data-bill="csv">Download CSV</button></div>' +
      '<div class="table-wrap"><table class="table table-mine" id="mine-payment-table" data-sort-table="mine-payments"><thead><tr>' +
      sortHead(s, "date", "Date") + sortHead(s, "what", "For") + sortHead(s, "method", "Method") +
      sortHead(s, "amount", "Amount", "t-num") + (anyFees ? sortHead(s, "fee", "Card fee", "t-num") : "") + sortHead(s, "status", "Status") +
      "</tr></thead><tbody>" + rows.map((p) => {
        const i = myInvoice(p.invoice_id);
        const bad = p.status === "failed" || p.status === "disputed";
        return '<tr class="' + (bad ? "row-overdue" : "row-plain") + '">' +
          '<td class="t-date">' + esc(fmtDate(paidOn(p))) + "</td>" +
          "<td>" + (i ? '<button type="button" class="row-open" data-mine-invoice="' + i.id + '">' + esc(i.description) + "</button>" +
            '<div class="t-desc">Invoice ' + esc(i.number) + "</div>" : "") + "</td>" +
          "<td>" + esc(PAY_METHOD[p.method] || "") + (p.note ? '<div class="t-desc">' + esc(p.note) + "</div>" : "") + "</td>" +
          '<td class="t-num">' + esc(fmtCents(p.amount_cents)) + "</td>" +
          (anyFees ? '<td class="t-num">' + (p.fee_cents ? esc(fmtCents(p.fee_cents)) : "") + "</td>" : "") +
          "<td>" + esc(PAYMENT_LABEL[p.status] || p.status) + (p.failure ? '<div class="t-desc">' + esc(p.failure) + "</div>" : "") + "</td></tr>";
      }).join("") + "</tbody></table></div>";
  }

  // Totals by year, on a tab of their own, for taxes and the owner's own
  // books. Only money that reached the building counts, so processing,
  // failed and refunded payments are left out.
  function mineTotals() {
    const years = {};
    ME.payments.filter((p) => p.status === "succeeded").forEach((p) => {
      const y = paidOn(p).slice(0, 4);
      years[y] = years[y] || { paid: 0, fees: 0 };
      years[y].paid += p.amount_cents;
      years[y].fees += p.fee_cents || 0;
    });
    const list = Object.keys(years).sort().reverse();
    if (!list.length) return '<p class="empty-note">No payments yet.</p>';
    const anyFees = list.some((y) => years[y].fees);
    return '<div class="table-wrap year-wrap"><table class="table table-years"><thead><tr><th scope="col">Year</th>' +
      '<th scope="col" class="t-num">Paid</th>' + (anyFees ? '<th scope="col" class="t-num">Card fees</th>' : "") +
      "</tr></thead><tbody>" + list.map((y) => "<tr><td>" + y + '</td><td class="t-num">' + esc(fmtCents(years[y].paid)) + "</td>" +
        (anyFees ? '<td class="t-num">' + esc(fmtCents(years[y].fees)) + "</td>" : "") + "</tr>").join("") + "</tbody></table></div>";
  }

  function mineAccount(u) {
    const owners = u.owners || [];
    const mail = (p) => p.email ? '<a href="mailto:' + esc(p.email) + '">' + esc(p.email) + "</a>" : '<span class="muted">No email</span>';
    const phone = (p) => p.phone ? '<div class="contact-line"><a href="tel:' + esc(String(p.phone).replace(/[^\d+]/g, "")) + '">' +
      esc(p.phone) + "</a></div>" : "";
    const person = (p) => '<li class="bill-row"><div class="bill-what"><div class="t-title">' + esc(p.name) + "</div>" +
      '<div class="contact-line">' + mail(p) + "</div>" + phone(p) + "</div></li>";
    // The email is the sign in, which Cloudflare Access checks against its
    // own list, so it is shown here and changed by the board. The info
    // button says who to ask, in a tooltip shown on hover, on focus and on a
    // tap, which focuses it.
    const key = (e) => String(e || "").trim().toLowerCase();
    const selfContact = !!ME.contact && !!ME.email && key(ME.contact.email) === key(ME.email);
    const ask = selfContact ? "To change it, edit your entry on the People tab."
      : ME.contact ? "To change it, ask " + ME.contact.name + "." : "To change it, ask a board member.";
    const INFO = '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false">' +
      '<circle cx="10" cy="10" r="8.5" fill="none" stroke="currentColor" stroke-width="1.8"/>' +
      '<circle cx="10" cy="6.2" r="1.2" fill="currentColor"/><path d="M10 9v5.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    const details = ME.member_id
      ? '<h3 class="bill-sub">Your details</h3><form id="mine-profile" class="mine-profile" novalidate>' +
        '<div class="mine-email"><span class="mine-email-lbl">Email' +
          '<span class="info-wrap"><button type="button" class="info-btn" aria-label="About changing your email" aria-describedby="mp-email-tip">' +
          INFO + '</button><span class="info-tip" role="tooltip" id="mp-email-tip">' + esc(ask) + "</span></span></span>" +
          "<span>" + esc(ME.email || "") + "</span></div>" +
        '<label class="field"><span>Name <span class="req">(required)</span></span>' +
          '<input class="input" id="mp-name" required maxlength="120" autocomplete="name" value="' + esc(ME.name || "") + '"></label>' +
        '<label class="field"><span>Phone</span>' +
          '<input class="input" id="mp-phone" type="tel" maxlength="40" autocomplete="tel" value="' + esc(ME.phone || "") + '"></label>' +
        '<div><button type="submit" class="btn btn-primary" id="mp-save">Save</button></div></form>'
      : "";
    // Only the other owners, since Your details already shows this person,
    // and no billing contact when that is this person too.
    const others = owners.filter((p) => p.id !== ME.member_id && !(ME.email && key(p.email) === key(ME.email)));
    // Adding a bank and setting up autopay are separate: a bank alone lets
    // the owner pay by bank without retyping it, and autopay is a choice.
    return '<section class="bill-panel tone-blue"><h3 class="bill-sub bill-sub-first">Bank account</h3>' +
      '<div class="bill-auto">' + (u.bank
        ? "<b>" + esc(u.bank) + "</b>" + '<button type="button" class="btn" data-bill="forget">Remove bank</button>'
        : '<button type="button" class="btn" data-bill="add-bank">Add bank account</button>') + "</div>" +
      '<h3 class="bill-sub">Autopay</h3><div class="bill-auto">' + (u.bank
        ? '<label class="switch-row switch-center"><input type="checkbox" id="bill-autopay"' + (u.autopay ? " checked" : "") + ">" +
          "<span><b>Autopay</b></span></label>"
        : '<button type="button" class="btn btn-primary" data-bill="setup">Set up autopay</button>') + "</div>" +
      details +
      (others.length ? '<h3 class="bill-sub">Other owners</h3><ul class="bill-list">' + others.map(person).join("") + "</ul>" : "") +
      (ME.contact && !selfContact ? '<h3 class="bill-sub">Billing contact</h3><ul class="bill-list">' + person(ME.contact) + "</ul>" : "") +
      "</section>";
  }

  // The open invoices a pay button covers: the oldest first, as many as the
  // billing function takes in one payment.
  function payableInvoices() {
    return ME.invoices.filter((i) => i.status === "open")
      .sort((a, b) => a.due_date.localeCompare(b.due_date)).slice(0, 10);
  }
  // The next payment is the soonest open invoice not yet past due, or else
  // the next charge a repeating charge will bill.
  function nextPayment() {
    const today = todayStr();
    const inv = ME.invoices.filter((i) => i.status === "open" && i.due_date >= today)
      .sort((a, b) => a.due_date.localeCompare(b.due_date))[0];
    if (inv) return { amount_cents: inv.amount_cents, due_date: inv.due_date };
    return (ME.upcoming || [])[0] || null;
  }
  // The summary is a list of four facts. It is a row of four on a wide
  // screen and a list of label and value rows on a phone, through CSS.
  function mineSummary(u) {
    const owed = ME.invoices.filter((i) => i.status === "open");
    const total = owed.reduce((n, i) => n + i.amount_cents, 0);
    const late = owed.some((i) => invoiceState(i) === "pastdue");
    const next = nextPayment();
    const pay = payableInvoices();
    const payTotal = pay.reduce((n, i) => n + i.amount_cents, 0);
    const ids = pay.map((i) => i.id).join(",");
    const many = (u.owners && u.owners.length > 1) || / \/ /.test(u.name || "");
    const fact = (label, value, note, cls) => '<div class="sum-item' + (cls ? " " + cls : "") + '"><dt>' + label + "</dt><dd>" +
      '<span class="sum-value">' + value + "</span>" + (note ? '<span class="sum-note">' + note + "</span>" : "") + "</dd></div>";
    return '<section class="bill-panel bill-top tone-blue" aria-label="' + esc(unitLabel(u)) + '"><dl class="sum-list">' +
      // One owner to a line, rather than a wrap in the middle of a name.
      fact(many ? "Owners" : "Owner", String(u.name || "").split(" / ").map((n) => '<span class="sum-name">' + esc(n) + "</span>").join("")) +
      fact("Apartment", esc(apartment(u.apartment) || "Not set")) +
      fact("Balance due", esc(fmtCents(total)), late ? "Past due" : "", late ? "is-late" : "") +
      fact("Next payment", next ? esc(fmtCents(next.amount_cents)) : "None scheduled",
        next ? "Due " + esc(fmtDate(next.due_date)) + (u.autopay ? ", by autopay" : "") : "") +
      "</dl>" +
      (pay.length ? '<div class="bill-actions sum-actions">' +
        '<button type="button" class="btn btn-primary" data-bill="bank" data-invs="' + ids + '">Pay ' + esc(fmtCents(payTotal)) + " by bank</button>" +
        (cardRates().enabled ? '<button type="button" class="btn" data-bill="card" data-invs="' + ids + '">Pay ' +
          esc(fmtCents(cardTotal(payTotal))) + " by card</button>" : "") + "</div>" : "") +
      "</section>";
  }

  function renderMine() {
    const el = $("billing-mine");
    const u = ME && ME.unit;
    if (!u) {
      el.innerHTML = ownerMode() ? '<p class="empty-note">This login is not tied to an apartment yet.</p>' : "";
      return;
    }
    const label = unitLabel(u);
    const panels = { invoices: mineInvoices(), payments: minePayments(), totals: mineTotals(), account: mineAccount(u) };
    // A reload after a save rebuilds the page, so focus goes back to the
    // control that had it, found by its id.
    const had = el.contains(document.activeElement) && document.activeElement.id;
    el.innerHTML = mineSummary(u) +
      '<div class="subtabs" id="mine-tabs" role="tablist" aria-label="' + esc(label) + '">' + MINE_TABS.map((t) =>
        '<button type="button" class="subtab" role="tab" id="mine-tab-' + t + '" data-mine-tab="' + t + '" aria-controls="mine-panel-' + t +
        '">' + MINE_TAB_LABEL[t] + "</button>").join("") + "</div>" +
      MINE_TABS.map((t) => '<div class="subpanel mine-panel" id="mine-panel-' + t + '" role="tabpanel" aria-labelledby="mine-tab-' + t + '">' +
        panels[t] + "</div>").join("");
    setMineTab(mineTab);
    if (had && $(had)) $(had).focus();
  }

  // One invoice, for the owner: what it was for, its dates and payments,
  // the pay buttons while it is open, and Print, which prints only the
  // dialog, as a receipt or for the owner's records.
  function openMineInvoice(i) {
    const u = ME.unit;
    const pays = ME.payments.filter((p) => p.invoice_id === i.id);
    const row = (k, v) => "<div><dt>" + k + "</dt><dd>" + v + "</dd></div>";
    $("mine-invoice-title").textContent = "Invoice " + i.number;
    $("mine-invoice-body").innerHTML =
      '<div class="print-only receipt-brand">' + esc(buildingName()) + "</div>" +
      '<dl class="receipt">' + row("For", esc(i.description)) + row("Apartment", esc(unitLabel(u) + (unitLabel(u) !== u.name ? ", " + u.name : ""))) +
        (i.issued_on ? row("Issued", esc(fmtDate(i.issued_on))) : "") + row("Due", esc(fmtDate(i.due_date))) +
        row("Amount", "<b>" + esc(fmtCents(i.amount_cents)) + "</b>") +
        row("Status", invoiceBadge(i) + (i.status === "paid" && i.paid_on ? " " + esc(fmtDate(i.paid_on)) : "")) + "</dl>" +
      (pays.length ? '<h3 class="bill-sub">Payments</h3><ul class="pay-list">' + pays.map(paymentLine).join("") + "</ul>" : "") +
      '<div class="modal-actions">' + (i.status === "open" ? '<div class="bill-actions">' + payButtons(i) + "</div>" : "") +
        '<span class="spacer"></span><button type="button" class="btn" data-print="mine-invoice-modal">Print</button></div>';
    openModal("mine-invoice-modal");
    $("mine-invoice-modal").querySelector(".btn-close").focus();
  }

  // Printing a dialog hides the rest of the page for the length of the print.
  function printDialog(id) {
    $(id).classList.add("print-target");
    document.body.classList.add("print-dialog");
    window.print();
  }
  window.addEventListener("afterprint", () => {
    document.body.classList.remove("print-dialog");
    document.querySelectorAll(".print-target").forEach((x) => x.classList.remove("print-target"));
  });

  // A spreadsheet file made in the browser, for the owner's or the board's
  // books.
  function dollars(c) { return c ? (c / 100).toFixed(2) : "0.00"; }
  function downloadCsv(name, header, rows) {
    const q = (v) => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"';
    const lines = [header, ...rows].map((r) => r.map(q).join(","));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([lines.join("\r\n") + "\r\n"], { type: "text/csv" }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  function downloadPaymentsCsv() {
    const rows = ME.payments.slice().sort((a, b) => paidOn(a).localeCompare(paidOn(b))).map((p) => {
      const i = myInvoice(p.invoice_id);
      return [paidOn(p), i ? i.number : "", i ? i.description : "", PAY_METHOD[p.method] || p.method, dollars(p.amount_cents),
        dollars(p.fee_cents), dollars(p.amount_cents + (p.fee_cents || 0)), PAYMENT_LABEL[p.status] || p.status, p.note || p.failure || ""];
    });
    downloadCsv(buildingSlug() + "-" + unitLabel(ME.unit).toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-payments.csv",
      ["Date", "Invoice", "For", "Method", "Amount", "Card fee", "Charged", "Status", "Note"], rows);
  }

  // Stripe's pages collect the bank or card, then send the person back here.
  async function leaveForStripe(route, body) {
    const r = await billingCall(route, body);
    if (r.url) { location.href = r.url; return true; }
    return false;
  }
  async function billAction(e) {
    const tabBtn = e.target.closest("[data-mine-tab]");
    if (tabBtn) { setMineTab(tabBtn.dataset.mineTab); return; }
    const pr = e.target.closest("[data-print]");
    if (pr) { printDialog(pr.dataset.print); return; }
    const open = e.target.closest("[data-mine-invoice]");
    if (open && !e.target.closest("[data-bill]")) {
      const inv = myInvoice(open.dataset.mineInvoice);
      if (inv) openMineInvoice(inv);
      return;
    }
    const b = e.target.closest("[data-bill]");
    if (!b || !ME || !ME.unit) return;
    const what = b.dataset.bill;
    if (what === "csv") { downloadPaymentsCsv(); return; }
    // One invoice from its dialog, or every open one from the summary.
    const invs = (b.dataset.invs ? b.dataset.invs.split(",") : [b.dataset.inv]).map(myInvoice).filter(Boolean);
    const inv = invs.length ? { ids: invs.map((i) => i.id), amount_cents: invs.reduce((n, i) => n + i.amount_cents, 0) } : null;
    if (!$("mine-invoice-modal").hidden) closeModal("mine-invoice-modal");
    b.disabled = true;
    try {
      if (what === "setup" || what === "add-bank") {
        const autopay = what === "setup";
        toast("Processing...", false, true);
        if (!(await leaveForStripe("setup", { autopay }))) { await refreshBilling(); toast(autopay ? "Bank linked. Autopay is on." : "Bank linked."); }
      } else if (what === "forget") {
        if (confirm("Remove " + ME.unit.bank + "? Autopay turns off.")) { await billingCall("forget", {}); await refreshBilling(); toast("Bank removed."); }
      } else if (what === "card" && inv) {
        const total = cardTotal(inv.amount_cents);
        const ok = confirm("Pay " + fmtCents(total) + " by card? That is " + fmtCents(inv.amount_cents) + " plus a card fee of " +
          fmtCents(total - inv.amount_cents) + ". Paying by bank has no fee.");
        if (ok) toast("Processing...", false, true);
        if (ok && !(await leaveForStripe("pay", { invoices: inv.ids, method: "card" }))) { await refreshBilling(); toast("Paid."); }
      } else if (what === "bank" && inv) {
        const ok = !ME.unit.bank || confirm("Take " + fmtCents(inv.amount_cents) + " from " + ME.unit.bank + "?");
        if (ok) toast("Processing...", false, true);
        if (ok && !(await leaveForStripe("pay", { invoices: inv.ids, method: "bank" }))) {
          await refreshBilling();
          toast("Payment started. It shows as processing until the bank completes it.");
        }
      }
    } catch (err) { billFail(err); }
    b.disabled = false;
  }
  $("billing-mine").addEventListener("click", billAction);
  $("mine-invoice-body").addEventListener("click", billAction);
  $("billing-mine").addEventListener("keydown", (e) => {
    if (!e.target.closest("#mine-tabs") || !["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const at = MINE_TABS.indexOf(mineTab), n = MINE_TABS.length;
    setMineTab(MINE_TABS[e.key === "Home" ? 0 : e.key === "End" ? n - 1
      : (at + (e.key === "ArrowRight" ? 1 : -1) + n) % n], true);
  });
  onSortClick($("billing-mine"), (table) => (table.id === "mine-invoice-table" ? mineInvoiceSort : minePaymentSort), renderMine);
  // Saving the person's own name and phone, through the billing function,
  // since an owner cannot write to the People tab. A board member's copy of
  // the People tab is patched too, so it shows the change at once.
  $("billing-mine").addEventListener("submit", async (e) => {
    if (e.target.id !== "mine-profile") return;
    e.preventDefault();
    const name = $("mp-name").value.trim().replace(/\s+/g, " ");
    const phone = $("mp-phone").value.trim();
    if (!name) { toast("Enter your name.", true); $("mp-name").focus(); return; }
    $("mp-save").disabled = true;
    try {
      const r = await billingCall("profile", { name, phone });
      const m = ME.member_id && memberById(ME.member_id);
      if (m) { m.name = r.name; m.phone = r.phone; syncUnits(); }
      await refreshBilling();
      if (m) renderAll();
      toast("Saved.");
      if ($("mp-save")) $("mp-save").focus();
    } catch (err) { billFail(err); if ($("mp-save")) $("mp-save").disabled = false; }
  });
  // The switch is disabled while the change is saved, with Saving in the
  // toast, so a second click cannot race the first. The page shows the new
  // state as soon as the function answers, then reloads in the background.
  $("billing-mine").addEventListener("change", async (e) => {
    if (e.target.id !== "bill-autopay") return;
    const on = e.target.checked;
    e.target.disabled = true;
    toast("Saving", false, true);
    try {
      await billingCall("autopay", { on });
      ME.unit.autopay = on;
      const u = unitById(ME.unit.id);
      if (u) u.autopay = on;
      renderBilling();
      toast(on ? "Autopay is on." : "Autopay is off.");
      if ($("bill-autopay")) $("bill-autopay").focus();
      refreshBilling().catch(() => {});
    } catch (err) {
      fail(err);
      await refreshBilling();
      if ($("bill-autopay")) $("bill-autopay").focus();
    }
  });

  // The person is back from Stripe. The address says which page they were on.
  function stripeReturn() {
    const q = new URLSearchParams(location.search);
    // Back from connecting the building's Stripe account.
    if (firstPath() === "billing" && q.has("state") && (q.has("code") || q.has("error"))) {
      try { history.replaceState(null, "", "/billing"); } catch (e) { /* file:// in some browsers */ }
      return { kind: "connect", code: q.get("code"), state: q.get("state"), error: q.get("error"), why: q.get("error_description") };
    }
    const kind = q.has("paid") ? "paid" : q.has("linked") ? "linked" : null;
    if (!kind) return null;
    const session = q.get(kind);
    try { history.replaceState(null, "", "/mine"); } catch (e) { /* file:// in some browsers */ }
    return { kind, session };
  }
  async function finishReturn(back) {
    if (!back) return;
    if (back.kind === "connect") {
      setOwnerView(false);
      showView("billing");
      setBillTab("settings");
      // Stripe sends the board back with access_denied when they cancel.
      if (back.error) { toast(back.error === "access_denied" ? "Stripe was not connected." : "Stripe was not connected. " + (back.why || back.error), true); return; }
      // Finishing takes a few seconds: Stripe, then an email to each board
      // member. Say so at once, so the old Connect button does not show.
      stripeBusy = "Connecting the Stripe account.";
      renderStripe();
      let done = "";
      try { done = "Connected " + (await billingCall("connected", { code: back.code, state: back.state })).name + "."; }
      catch (err) { billFail(err); }
      stripeBusy = "";
      // Whatever the answer, show what the building has now.
      await refreshBilling();
      if (done) toast(done);
      return;
    }
    // Only an owner's own actions go to Stripe, so that is the view to land
    // on: Account after linking a bank, where autopay shows, else Upcoming.
    mineTab = back.kind === "linked" ? "account" : "invoices";
    if (canSwitch()) setOwnerView(true); else showView("billing");
    setMineTab(mineTab);
    try {
      const r = await billingCall("confirm", { session: back.session });
      await refreshBilling();
      toast(back.kind === "paid" ? "Payment received. A bank payment shows as processing until the bank completes it."
        : r.pending ? "Your bank will show a small deposit in 1 to 2 days. Stripe will email a link to confirm it."
        : r.autopay === false ? "Bank linked." : "Bank linked. Autopay is on.");
    } catch (err) { billFail(err); }
  }

  // ---------------- the board's view ----------------
  // The counters stay on top, and the rest is split over four tabs so the
  // page is not one long scroll. The address carries the tab, as
  // "#billing/invoices", so a reload stays put.
  const BILL_TABS = ["units", "invoices", "payments", "plans", "settings"];
  let billTab = "units";
  function setBillTab(name, focus) {
    billTab = BILL_TABS.includes(name) ? name : "units";
    if (invoicePage) closeInvoicePage();
    if (chargePage) closeChargePage();
    if (unitPage) closeUnitPage();
    BILL_TABS.forEach((t) => {
      const on = t === billTab;
      $("bill-tab-" + t).setAttribute("aria-selected", String(on));
      // Only the tab in use is a Tab stop. The arrow keys reach the others.
      $("bill-tab-" + t).tabIndex = on ? 0 : -1;
      $("bill-panel-" + t).hidden = !on;
    });
    if (focus) $("bill-tab-" + billTab).focus();
    if (currentView === "billing") showView("billing");
  }
  $("billing-tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-bill-tab]");
    if (b) setBillTab(b.dataset.billTab);
  });
  $("billing-tabs").addEventListener("keydown", (e) => {
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const at = BILL_TABS.indexOf(billTab), n = BILL_TABS.length;
    setBillTab(BILL_TABS[e.key === "Home" ? 0 : e.key === "End" ? n - 1
      : (at + (e.key === "ArrowRight" ? 1 : -1) + n) % n], true);
  });

  function renderBillingStats() {
    const sum = (list) => list.reduce((n, i) => n + i.amount_cents, 0);
    const late = S.invoices.filter((i) => invoiceState(i) === "pastdue");
    const due = S.invoices.filter((i) => invoiceState(i) === "open");
    const moving = S.invoices.filter((i) => i.status === "processing");
    const year = todayStr().slice(0, 4);
    const paid = S.invoices.filter((i) => i.status === "paid" && String(i.paid_on || "").slice(0, 4) === year);
    const tile = (cls, list, lbl) => '<div class="stat ' + cls + '"><div class="lbl">' + lbl + '</div><div class="num">' +
      esc(fmtCents(sum(list))) + "</div></div>";
    $("billing-stats").innerHTML = tile("stat-red", late, "Past due") + tile("stat-amber", due, "Due") +
      tile("stat-blue", moving, "Processing") + tile("stat-green", paid, "Paid in " + year);
  }

  const unitSort = { key: null, dir: 1 };
  function autopayLabel(u) {
    // The board sees only On or Off, never the owner's bank, by Evan's choice.
    return u.pm_id && u.autopay ? "On" : "Off";
  }
  // Whether a bank is linked, as Yes or No, again without naming it.
  function bankLinked(u) { return u.pm_id ? "Yes" : "No"; }
  function yesPill(text, on) { return '<span class="badge ' + (on ? "badge-done" : "badge-canceled") + '">' + esc(text) + "</span>"; }
  function renderUnits() {
    const monthly = new Set(S.plans.filter((p) => p.active !== false && p.frequency === "monthly" && planNextDue(p)).map((p) => p.id));
    const rows = sortedUnits().map((u) => {
      const owed = S.invoices.filter((i) => i.unit_id === u.id && i.status === "open");
      return { u, owed,
        each: S.planAmounts.filter((a) => a.unit_id === u.id && monthly.has(a.plan_id)).reduce((n, a) => n + a.amount_cents, 0),
        balance: owed.reduce((n, i) => n + i.amount_cents, 0) };
    });
    sortRows(rows, unitSort, {
      apt: (r) => apartment(r.u.apartment) || null,
      each: (r) => r.each || null,
      balance: (r) => r.balance,
      bank: (r) => bankLinked(r.u),
      autopay: (r) => autopayLabel(r.u),
    });
    markSort($("unit-table"), unitSort);
    $("unit-tbody").innerHTML = rows.map(({ u, owed, each, balance }) => {
      const late = owed.some((i) => invoiceState(i) === "pastdue");
      const label = unitLabel(u);
      const logins = peopleOfUnit(u.id).filter((m) => m.email).length;
      return '<tr class="' + (late ? "row-overdue" : "row-plain") + '" data-unit="' + u.id + '">' +
        '<td><div class="t-title">' + esc(label) + "</div>" +
          (label !== u.name ? '<div class="t-desc">' + esc(u.name) + "</div>" : "") +
          (logins ? "" : '<div class="t-desc">Nobody can sign in for it yet</div>') + "</td>" +
        '<td class="t-num">' + (each ? esc(fmtCents(each)) : "") + "</td>" +
        '<td class="t-num' + (late ? " due-overdue" : "") + '">' +
          (late ? '<span class="visually-hidden">Past due </span>' : "") + esc(fmtCents(balance)) + "</td>" +
        // Green for yes or on and grey for no or off, the same pills as the statuses.
        "<td>" + yesPill(bankLinked(u), !!u.pm_id) + "</td>" +
        "<td>" + yesPill(autopayLabel(u), autopayLabel(u) === "On") + "</td></tr>";
    }).join("");
  }

  const invoiceSort = { key: null, dir: 1 };
  // Status, apartment, year due and a search of the description, number,
  // apartment and owners, all together.
  function renderInvoices() {
    const f = $("invoice-filter").value, fu = $("invoice-unit").value, fy = $("invoice-year").value;
    const words = $("invoice-search").value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let rows = S.invoices.filter((i) =>
      f === "all" ? true : f === "unpaid" ? (i.status === "open" || i.status === "processing") : i.status === f)
      .filter((i) => (!fu || i.unit_id === fu) && (!fy || String(i.due_date).slice(0, 4) === fy))
      .filter((i) => {
        if (!words.length) return true;
        const u = unitById(i.unit_id);
        const hay = [i.description, i.number, u ? unitLabel(u) : "", u ? u.name : ""].join(" ").toLowerCase();
        return words.every((w) => hay.includes(w));
      });
    rows.sort((a, b) => f === "unpaid" ? a.due_date.localeCompare(b.due_date) || a.number - b.number
      : b.due_date.localeCompare(a.due_date) || b.number - a.number);
    sortRows(rows, invoiceSort, {
      number: (i) => Number(i.number),
      apt: (i) => { const u = unitById(i.unit_id); return u ? apartment(u.apartment) || u.name : null; },
      customer: (i) => { const u = unitById(i.unit_id); return u ? u.name : null; },
      type: (i) => (i.plan_id ? "Recurring" : "One time"), issued: (i) => i.issued_on || null, due: (i) => i.due_date || null,
      status: (i) => payStatus(i).rank, total: (i) => i.amount_cents, amount: (i) => dueOf(i),
    });
    markSort($("invoice-table"), invoiceSort);
    // Like Bill.com's list: one row per invoice, with what is still due.
    $("invoice-tbody").innerHTML = rows.map((i) => {
      const u = unitById(i.unit_id);
      const late = payStatus(i).badge === "high";
      return '<tr class="' + (late ? "row-overdue" : "row-plain") + '" data-invoice="' + i.id + '">' +
        '<td><button type="button" class="row-open" data-invoice="' + i.id + '">' + esc(i.number) + "</button></td>" +
        "<td>" + esc(u ? unitLabel(u) : "") + "</td>" +
        "<td>" + esc(u ? u.name : "") + "</td>" +
        "<td>" + esc(i.plan_id ? "Recurring" : "One time") + "</td>" +
        '<td class="t-date">' + esc(fmtDate(i.issued_on)) + "</td>" +
        '<td class="t-date' + (late ? " due-overdue" : "") + '">' + (late ? '<span class="visually-hidden">Past due </span>' : "") + esc(fmtDate(i.due_date)) + "</td>" +
        "<td>" + payBadge(i) + (i.status === "open" && !i.emailed_at ? '<div class="t-desc">Not emailed</div>' : "") + "</td>" +
        '<td class="t-num">' + esc(fmtCents(i.amount_cents)) + "</td>" +
        '<td class="t-num">' + esc(fmtCents(dueOf(i))) + "</td></tr>";
    }).join("");
    $("invoice-empty").hidden = rows.length > 0;
  }
  ["invoice-filter", "invoice-unit", "invoice-year", "invoice-search"].forEach((id) => $(id).addEventListener("input", renderInvoices));

  // ---------------- the board's payments ----------------
  // Every payment, filtered by apartment and year. Each apartment's own
  // totals are on its page.
  const paymentSort = { key: null, dir: 1 };
  function paidDay(p) { return ymd(new Date(p.settled_at || p.created_at)); }
  function billYears() {
    const ys = new Set([todayStr().slice(0, 4)]);
    S.invoices.forEach((i) => i.due_date && ys.add(i.due_date.slice(0, 4)));
    S.payments.forEach((p) => ys.add(paidDay(p).slice(0, 4)));
    return [...ys].sort().reverse();
  }
  // The apartment and year selects, rebuilt from the data and keeping what
  // was chosen.
  function fillBillFilters() {
    // By apartment only, so the list holds when owners change.
    const units = sortedUnits().map((u) => ({ id: u.id, name: unitLabel(u) }));
    const years = billYears().map((y) => ({ id: y, name: y }));
    [["invoice-unit", units, "All apartments"], ["payment-unit", units, "All apartments"],
      ["invoice-year", years, "All years"], ["payment-year", years, "All years"]].forEach(([id, items, empty]) => {
      const keep = $(id).value;
      fillSelect($(id), items, items.some((x) => x.id === keep) ? keep : "", empty);
    });
  }
  function renderBoardPayments() {
    const rows = boardPaymentRows();
    sortRows(rows, paymentSort, {
      date: (p) => paidDay(p),
      apt: (p) => { const u = unitById(p.unit_id); return u ? apartment(u.apartment) || u.name : null; },
      what: (p) => { const i = S.invoices.find((x) => x.id === p.invoice_id); return i ? Number(i.number) : null; },
      method: (p) => PAY_METHOD[p.method], amount: (p) => p.amount_cents, status: (p) => PAYMENT_LABEL[p.status],
    });
    markSort($("payment-table"), paymentSort);
    $("payment-tbody").innerHTML = rows.map((p) => {
      const u = unitById(p.unit_id);
      const i = S.invoices.find((x) => x.id === p.invoice_id);
      const bad = p.status === "failed" || p.status === "disputed";
      return '<tr class="' + (bad ? "row-overdue" : "row-plain") + '"' + (i ? ' data-invoice="' + i.id + '"' : "") + ">" +
        '<td class="t-date">' + esc(fmtDate(paidDay(p))) + "</td>" +
        "<td>" + (u ? '<div class="t-title">' + esc(unitLabel(u)) + "</div>" +
          (unitLabel(u) !== u.name ? '<div class="t-desc">' + esc(u.name) + "</div>" : "") : "") + "</td>" +
        "<td>" + (i ? esc(i.description) + '<div class="t-desc">Invoice ' + esc(i.number) + "</div>" : "") + "</td>" +
        "<td>" + esc(PAY_METHOD[p.method] || "") + (p.note ? '<div class="t-desc">' + esc(p.note) + "</div>" : "") + "</td>" +
        '<td class="t-num">' + esc(fmtCents(p.amount_cents)) + "</td>" +
        "<td>" + esc(PAYMENT_LABEL[p.status] || p.status) + (p.failure ? '<div class="t-desc">' + esc(p.failure) + "</div>" : "") + "</td></tr>";
    }).join("");
    $("payment-empty").hidden = rows.length > 0;
    $("btn-payments-csv").hidden = !rows.length;
  }
  function boardPaymentRows() {
    const fu = $("payment-unit").value, fy = $("payment-year").value;
    return S.payments.filter((p) => (!fu || p.unit_id === fu) && (!fy || paidDay(p).slice(0, 4) === fy))
      .sort((a, b) => paidDay(b).localeCompare(paidDay(a)));
  }
  ["payment-unit", "payment-year"].forEach((id) => $(id).addEventListener("input", renderBoardPayments));
  $("btn-payments-csv").addEventListener("click", () => {
    const rows = boardPaymentRows().slice().reverse().map((p) => {
      const u = unitById(p.unit_id);
      const i = S.invoices.find((x) => x.id === p.invoice_id);
      return [paidDay(p), u ? unitLabel(u) : "", u ? u.name : "", i ? i.number : "", i ? i.description : "", PAY_METHOD[p.method] || p.method,
        dollars(p.amount_cents), dollars(p.fee_cents), PAYMENT_LABEL[p.status] || p.status, p.note || p.failure || ""];
    });
    downloadCsv(buildingSlug() + "-payments.csv", ["Date", "Apartment", "Owners", "Invoice", "For", "Method", "Amount", "Card fee", "Status", "Note"], rows);
  });



  // Recurring charges are a table, by Evan's choice. A charge is paused
  // with the Pause button in its dialog, and stays in the table as Paused.
  const planSort = { key: null, dir: 1 };
  function planStatus(p) { return p.active === false ? "Paused" : planNextDue(p) ? "Active" : "Ended"; }
  function renderPlans() {
    const rows = S.plans.map((p) => ({ p, next: p.active === false ? null : planNextDue(p),
      total: S.planAmounts.filter((a) => a.plan_id === p.id).reduce((n, a) => n + a.amount_cents, 0) }));
    rows.sort((a, b) => a.p.name.localeCompare(b.p.name));
    sortRows(rows, planSort, {
      name: (r) => r.p.name, frequency: (r) => PLAN_LABEL[r.p.frequency], terms: (r) => Number(r.p.issue_days_before) || 0,
      next: (r) => r.next, total: (r) => r.total, status: (r) => planStatus(r.p),
    });
    markSort($("plan-table"), planSort);
    $("plan-tbody").innerHTML = rows.map(({ p, next, total }) => {
      const st = planStatus(p);
      return '<tr class="row-plain" data-plan="' + p.id + '">' +
        '<td><div class="t-title">' + esc(p.name) + "</div></td>" +
        "<td>" + esc(PLAN_LABEL[p.frequency] || p.frequency) + "</td>" +
        "<td>" + esc(termsLabel(p.issue_days_before)) + "</td>" +
        '<td class="t-date">' + (next ? esc(fmtDate(next)) : "") + "</td>" +
        '<td class="t-num">' + esc(fmtCents(total)) + "</td>" +
        '<td><span class="badge ' + (st === "Active" ? "badge-done" : "badge-canceled") + '">' + st + "</span></td></tr>";
    }).join("");
    $("plan-empty").hidden = rows.length > 0;
  }
  onSortClick($("plan-table"), () => planSort, renderPlans);

  // The person chosen on Billing, Settings, while they are on the board.
  // The database works that out for real. This is for showing it.
  function managerMember() {
    const m = S.billing && memberById(S.billing.manager_person_id);
    return m && onBoard(m) ? m : null;
  }
  function renderBillingSettings() {
    const s = S.billing || {};
    $("bf-on").checked = !!s.enabled;
    $("bf-off").checked = !s.enabled;
    $("bf-cards").checked = s.cards_enabled !== false;
    const people = boardMembers().slice().sort((a, b) => a.name.localeCompare(b.name));
    const m = managerMember();
    fillSelect($("bf-manager"), people, m ? m.id : "", "Nobody");
    // Once someone is chosen the board can hand it on but not drop it.
    if (m) $("bf-manager").querySelector('option[value=""]').remove();
    renderStripe();
    // Evan's wording, 2026-12-15.
    $("bf-manager-line").textContent = m ? "Every board member is emailed when the billing lead is changed."
      : "Until someone is chosen, every board member can change billing.";
    lockForm("billing-form", !isManager());
    // Any board member may hand billing on, and change nothing else, so the
    // building is not stuck when its manager is away. Evan, 2026-12-15. The
    // proxy allows exactly this, in handsOn().
    const hand = handsOnBilling();
    if (hand) $("bf-manager").disabled = false;
    $("bf-submit").classList.toggle("manager-only", !hand);
  }
  function handsOnBilling() { return !isManager() && !reader() && !(SESSION && SESSION.guest) && !!managerMember(); }

  // Where the building's payments go. The billing function says, in ME.
  let stripeBusy = "";
  function renderStripe() {
    const st = (ME && ME.stripe) || {};
    if (stripeBusy) {
      $("stripe-line").textContent = stripeBusy;
      $("stripe-connect").hidden = $("stripe-disconnect").hidden = true;
      return;
    }
    $("stripe-line").textContent = demoMode ? "Demo mode has no Stripe account."
      : st.connected ? "Payments go to the Stripe account " + (st.name || st.account) + "."
      : st.legacy ? "Payments go to the Stripe account the site was first set up with. Connect that account to keep it."
      : "Connect the building's Stripe account to take payments.";
    $("stripe-connect").hidden = demoMode || !!st.connected;
    $("stripe-disconnect").hidden = demoMode || !st.connected;
    $("stripe-actions").hidden = demoMode;
  }
  $("stripe-connect").addEventListener("click", async () => {
    $("stripe-connect").disabled = true;
    try { location.href = (await billingCall("connect", {})).url; return; }
    catch (err) { billFail(err); }
    $("stripe-connect").disabled = false;
  });
  $("stripe-disconnect").addEventListener("click", async () => {
    const st = (ME && ME.stripe) || {};
    if (!confirm("Disconnect " + (st.name || "the Stripe account") + "? The building takes no payments until an account is connected again. Every board member is emailed.")) return;
    $("stripe-disconnect").disabled = true;
    let done = false;
    try { await billingCall("disconnect", {}); done = true; }
    catch (err) { billFail(err); }
    await refreshBilling();
    if (done) toast("Disconnected.");
    $("stripe-disconnect").disabled = false;
  });

  /** Everything in a form becomes read only for someone who cannot change billing. */
  function lockForm(formId, locked) {
    $(formId).querySelectorAll("input, select, textarea").forEach((el) => { el.disabled = locked; });
  }

  function renderBilling() {
    renderUserMenu();
    // A resident who owns nothing has no Billing page.
    const shut = !billingAvailable || (reader() && !ownerMode());
    document.querySelectorAll('.tab[data-tab="billing"]').forEach((t) => { t.hidden = shut; });
    // One Billing entry, or a Billing group for a board member who owns.
    const both = !shut && canSwitch();
    document.querySelectorAll(".tab-billing-one").forEach((t) => { t.hidden = shut || both; });
    document.querySelectorAll('.nav-group[data-group="billing"] .tab').forEach((t) => { t.hidden = !both; });
    syncNavGroups();
    if (shut) return;
    document.body.classList.toggle("is-manager", isManager());
    const mine = ownerView();
    const st = (ME && ME.stripe) || null;
    const missing = !ownerMode() && !S.billing ? "The billing tables are missing. Apply the migrations. See the README."
      : !ownerView() && st && !st.connected && !st.legacy ? "Payments need the building's Stripe account. Connect it on Settings." : "";
    $("billing-note").textContent = billingError || missing;
    $("billing-note").hidden = !(billingError || missing);
    // The board's view and an owner's view are never on screen together.
    $("billing-mine").hidden = !mine;
    if (mine) renderMine();
    $("billing-board").hidden = mine || !S.billing;
    if (mine || !S.billing) return;
    // An invoice's page, then an apartment's page, then the list.
    const charge = !invoicePage && chargePage;
    $("billing-invoice").hidden = !invoicePage;
    $("billing-charge").hidden = !charge || chargeEdit;
    $("billing-charge-edit").hidden = !charge || !chargeEdit;
    $("billing-unit").hidden = !unitPage || !!invoicePage || !!charge;
    $("billing-main").hidden = !!(unitPage || invoicePage || charge);
    if (invoicePage) renderInvoicePage();
    else if (charge && chargeEdit) { if (!$("billing-charge-edit").dataset.for || $("billing-charge-edit").dataset.for !== chargePage) fillChargeForm(S.plans.find((x) => x.id === chargePage)); $("billing-charge-edit").dataset.for = chargePage; }
    else if (charge) renderChargePage();
    else if (unitPage) renderUnitPage();
    if (!charge || !chargeEdit) delete $("billing-charge-edit").dataset.for;
    renderBillingStats();
    renderUnits();
    fillBillFilters();
    renderInvoices();
    renderBoardPayments();
    renderPlans();
    renderBillingSettings();
  }

  $("billing-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const row = handsOnBilling() ? { manager_person_id: $("bf-manager").value }
      : { enabled: $("bf-on").checked, cards_enabled: $("bf-cards").checked, manager_person_id: $("bf-manager").value || null };
    if (handsOnBilling() && row.manager_person_id === managerMember().id) { toast("Nothing to save."); return; }
    if (row.enabled && !S.billing.enabled &&
        !confirm("Turn billing on? Invoices are emailed, and apartments on autopay are debited on each due date.")) return;
    const was = (managerMember() || {}).id || null;
    if (was && row.manager_person_id !== was &&
        !confirm("Change who manages billing? Every board member is emailed.")) return;
    try {
      const patch = await getStore().update("billing", (S.billing && S.billing.id) || 1, row);
      Object.assign(S.billing, patch || row);
      toast("Saved.");
      await refreshBilling();
    } catch (err) { billFail(err); }
  });

  $("bf-preview").addEventListener("click", async () => {
    const body = $("sf-preview-body");
    showPreviewEmail("");
    $("preview-modal-title").textContent = "Email preview";
    body.innerHTML = '<p class="muted">Working.</p>';
    openModal("preview-modal");
    try {
      const d = await billingCall("preview");
      body.innerHTML = (d.note ? '<p class="muted">' + esc(d.note) + "</p>" : "") +
        (d.html ? "<p><b>To:</b> " + esc(d.to || "nobody") + "<br><b>Subject:</b> " + esc(d.subject || "") + "</p>" : "");
      showPreviewEmail(d.html || "");
    } catch (err) {
      body.innerHTML = '<p class="muted">Could not build the preview. ' + esc(err.message) + "</p>";
    }
  });

  // ---------------- an apartment's page ----------------
  // Opening an apartment on the Billing tab shows its own page in place of
  // the list, at "/apartment/<id>" and "/apartment/<id>/<tab>": a summary,
  // then Members, Bank account, Invoices and Totals. Evan asked for it on
  // 2026-12-02 in place of the apartment dialog. People are added and edited
  // on the People tab, so Members only ties them to the apartment.
  const UNIT_TABS = ["members", "bank", "invoices", "totals"];
  const UNIT_TAB_LABEL = { members: "Members", bank: "Bank account", invoices: "Invoices", totals: "Totals" };
  let unitPage = null, unitTab = "members";
  const unitInvoiceSort = { key: null, dir: 1 };
  const CHEVRON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">' +
    '<path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  function openUnitPage(u, tab) {
    unitPage = u.id;
    invoicePage = null;
    chargePage = null;
    chargeEdit = false;
    unitTab = UNIT_TABS.includes(tab) ? tab : "members";
    renderBilling();
    showView("billing");
    window.scrollTo(0, 0);
  }
  function closeUnitPage() {
    if (!unitPage) return;
    unitPage = null;
    renderBilling();
  }
  function setUnitTab(name, focus) {
    unitTab = UNIT_TABS.includes(name) ? name : "members";
    UNIT_TABS.forEach((t) => {
      const tab = $("unit-tab-" + t);
      if (!tab) return;
      const on = t === unitTab;
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
      $("unit-panel-" + t).hidden = !on;
    });
    if (focus && $("unit-tab-" + unitTab)) $("unit-tab-" + unitTab).focus();
    if (currentView === "billing") showView("billing");
  }

  // Only the people tied to the apartment, as Evan asked. The banking
  // holder removes one with Remove, and adds anyone else from the select,
  // which says in grey where a person is tied now. Each change saves at once.
  // The select lists, with a line between each group: the people whose
  // apartment on People is this one, then people with no apartment, then
  // everyone else by apartment number and name.
  function unitMembers(u) {
    const tied = peopleOfUnit(u.id).sort((a, b) => a.name.localeCompare(b.name));
    const mgr = isManager();
    const list = tied.length ? '<ul class="bill-list">' + tied.map((m) => '<li class="bill-row"><div class="bill-what"><div class="t-title">' +
      esc(m.name) + "</div></div>" + (mgr ? '<button type="button" class="btn" data-unit-remove="' + m.id + '">Remove<span class="visually-hidden"> ' +
      esc(m.name) + "</span></button>" : "") + "</li>").join("") + "</ul>" : '<p class="none">Nobody is tied to this apartment yet.</p>';
    if (!mgr) return list;
    const here = apartment(u.apartment);
    const tiedTo = (m) => (m.billing_unit_id ? unitById(m.billing_unit_id) : null);
    const aptOf = (m) => apartment(m.apartment) || (tiedTo(m) ? apartment(tiedTo(m).apartment) || tiedTo(m).name : "");
    const byName = (a, b) => a.name.localeCompare(b.name);
    const others = S.members.filter((m) => m.billing_unit_id !== u.id);
    const mine = others.filter((m) => here && apartment(m.apartment) === here).sort(byName);
    const none = others.filter((m) => !mine.includes(m) && !aptOf(m)).sort(byName);
    const rest = others.filter((m) => !mine.includes(m) && !none.includes(m))
      .sort((a, b) => aptOf(a).localeCompare(aptOf(b), undefined, { numeric: true }) || byName(a, b));
    const option = (m) => {
      const other = tiedTo(m);
      const note = other ? "now " + unitLabel(other) : apartment(m.apartment) && apartment(m.apartment) !== here ? "Apt " + apartment(m.apartment) : "";
      return '<option value="' + m.id + '">' + esc(m.name) + (note ? " (" + esc(note) + ")" : "") + "</option>";
    };
    const groups = [mine, none, rest].filter((g) => g.length).map((g) => g.map(option).join(""));
    return list + (others.length ? '<form class="field-row unit-add" id="unit-add-form"><label class="field"><span>Add a member</span>' +
      '<select class="input" id="unit-add">' + groups.join("<hr>") +
      '</select></label><button type="submit" class="btn field-btn">Add</button></form>' : "");
  }
  // The apartment's page names the bank, such as "Citibank checking x7890",
  // which Evan asked for. The Apartments table still says only On or Off.
  function unitBank(u) {
    const on = !!(u.pm_id && u.autopay);
    return '<dl class="unit-facts">' +
      '<div><dt>Autopay</dt><dd><span class="badge ' + (on ? "badge-done" : "badge-canceled") + '">' + (on ? "On" : "Off") + "</span></dd></div>" +
      "<div><dt>Bank account</dt><dd>" + (u.pm_id ? esc(u.pm_label || "Linked") : "Not linked") + "</dd></div></dl>";
  }
  function unitInvoices(u) {
    const rows = S.invoices.filter((i) => i.unit_id === u.id)
      .sort((a, b) => b.due_date.localeCompare(a.due_date) || b.number - a.number);
    if (!rows.length) return '<p class="empty-note">No invoices yet.</p>';
    sortRows(rows, unitInvoiceSort, {
      number: (i) => Number(i.number), due: (i) => i.due_date, amount: (i) => i.amount_cents, status: (i) => INVOICE_RANK[invoiceState(i)],
    });
    const s = unitInvoiceSort;
    return '<div class="table-wrap"><table class="table" data-sort-table="unit-invoices"><thead><tr>' +
      sortHead(s, "number", "Invoice") + sortHead(s, "due", "Due") + sortHead(s, "amount", "Amount", "t-num") + sortHead(s, "status", "Status") +
      "</tr></thead><tbody>" + rows.map((i) => {
        const late = invoiceState(i) === "pastdue";
        return '<tr class="' + (late ? "row-overdue" : "row-plain") + '" data-invoice="' + i.id + '">' +
          '<td><div class="t-title">' + esc(i.description) + '</div><div class="t-desc">Invoice ' + esc(i.number) + "</div></td>" +
          '<td class="t-date' + (late ? " due-overdue" : "") + '">' + (late ? '<span class="visually-hidden">Past due </span>' : "") + esc(fmtDate(i.due_date)) + "</td>" +
          '<td class="t-num">' + esc(fmtCents(i.amount_cents)) + "</td><td>" + invoiceBadge(i) + "</td></tr>";
      }).join("") + "</tbody></table></div>";
  }
  // By year: what was invoiced, by due date, and what reached the building,
  // by the day it was paid. Voided invoices and payments that did not go
  // through are left out.
  function unitTotals(u) {
    const years = {};
    const at = (y) => (years[y] = years[y] || { billed: 0, paid: 0 });
    S.invoices.filter((i) => i.unit_id === u.id && i.status !== "void").forEach((i) => { at(i.due_date.slice(0, 4)).billed += i.amount_cents; });
    S.payments.filter((p) => p.unit_id === u.id && p.status === "succeeded").forEach((p) => { at(paidDay(p).slice(0, 4)).paid += p.amount_cents; });
    const list = Object.keys(years).sort().reverse();
    if (!list.length) return '<p class="empty-note">Nothing billed yet.</p>';
    return '<div class="table-wrap year-wrap"><table class="table table-years"><thead><tr><th scope="col">Year</th>' +
      '<th scope="col" class="t-num">Invoiced</th><th scope="col" class="t-num">Paid</th></tr></thead><tbody>' +
      list.map((y) => "<tr><td>" + y + '</td><td class="t-num">' + esc(fmtCents(years[y].billed)) + '</td><td class="t-num">' +
        esc(fmtCents(years[y].paid)) + "</td></tr>").join("") + "</tbody></table></div>";
  }
  function renderUnitPage() {
    const el = $("billing-unit");
    const u = unitById(unitPage);
    if (!u) { unitPage = null; el.innerHTML = ""; return; }
    const owed = S.invoices.filter((i) => i.unit_id === u.id && i.status === "open");
    const total = owed.reduce((n, i) => n + i.amount_cents, 0);
    const late = owed.some((i) => invoiceState(i) === "pastdue");
    const year = todayStr().slice(0, 4);
    const paid = S.payments.filter((p) => p.unit_id === u.id && p.status === "succeeded" && paidDay(p).slice(0, 4) === year)
      .reduce((n, p) => n + p.amount_cents, 0);
    const names = String(u.name || "").split(" / ");
    const fact = (label, value, note, cls) => '<div class="sum-item' + (cls ? " " + cls : "") + '"><dt>' + label + "</dt><dd>" +
      '<span class="sum-value">' + value + "</span>" + (note ? '<span class="sum-note">' + note + "</span>" : "") + "</dd></div>";
    const panels = { members: unitMembers(u), bank: unitBank(u), invoices: unitInvoices(u), totals: unitTotals(u) };
    const had = el.contains(document.activeElement) && document.activeElement.id;
    el.innerHTML = '<button type="button" class="btn btn-back" id="unit-back">' + CHEVRON + "All apartments</button>" +
      '<section class="bill-panel bill-top tone-blue" aria-label="' + esc(unitLabel(u)) + '"><dl class="sum-list">' +
        fact(names.length > 1 ? "Owners" : "Owner", names.map((n) => '<span class="sum-name">' + esc(n) + "</span>").join("")) +
        fact("Apartment", esc(apartment(u.apartment) || "Not set")) +
        fact("Balance due", esc(fmtCents(total)), late ? "Past due" : "", late ? "is-late" : "") +
        fact("Paid in " + year, esc(fmtCents(paid))) + "</dl></section>" +
      '<div class="subtabs" id="unit-tabs" role="tablist" aria-label="' + esc(unitLabel(u)) + '">' + UNIT_TABS.map((t) =>
        '<button type="button" class="subtab" role="tab" id="unit-tab-' + t + '" data-unit-tab="' + t + '" aria-controls="unit-panel-' + t + '">' +
        UNIT_TAB_LABEL[t] + "</button>").join("") + "</div>" +
      UNIT_TABS.map((t) => '<div class="subpanel" id="unit-panel-' + t + '" role="tabpanel" aria-labelledby="unit-tab-' + t + '">' +
        (t === "members" || t === "bank" ? '<section class="bill-panel tone-blue">' + panels[t] + "</section>" : panels[t]) + "</div>").join("");
    setUnitTab(unitTab);
    if (had && $(had)) $(had).focus();
  }
  $("billing-unit").addEventListener("click", (e) => {
    if (e.target.closest("#unit-back")) { closeUnitPage(); showView("billing"); $("bill-tab-units").focus(); return; }
    const t = e.target.closest("[data-unit-tab]");
    if (t) setUnitTab(t.dataset.unitTab);
  });
  $("billing-unit").addEventListener("keydown", (e) => {
    if (!e.target.closest("#unit-tabs") || !["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const at = UNIT_TABS.indexOf(unitTab), n = UNIT_TABS.length;
    setUnitTab(UNIT_TABS[e.key === "Home" ? 0 : e.key === "End" ? n - 1 : (at + (e.key === "ArrowRight" ? 1 : -1) + n) % n], true);
  });
  onSortClick($("billing-unit"), () => unitInvoiceSort, renderUnitPage);
  async function tieMember(id, unitId) {
    const m = memberById(id);
    if (!m || !isManager()) return;
    try {
      await getStore().update("members", m.id, { billing_unit_id: unitId });
      m.billing_unit_id = unitId;
      syncUnits();
      renderMembers();
      await refreshBilling();
      toast(unitId ? "Added." : "Removed.");
    } catch (err) { billFail(err); }
  }
  $("billing-unit").addEventListener("submit", (e) => {
    if (e.target.id !== "unit-add-form") return;
    e.preventDefault();
    if ($("unit-add").value) tieMember($("unit-add").value, unitPage);
  });
  $("billing-unit").addEventListener("click", (e) => {
    const b = e.target.closest("[data-unit-remove]");
    if (b) tieMember(b.dataset.unitRemove, null);
  });

  // Rows of one amount per apartment, used by a new invoice and by a
  // repeating charge.
  function amountRows(containerId, valueOf) {
    $(containerId).innerHTML = sortedUnits().map((u) => {
      const label = unitLabel(u);
      return '<label class="amount-row"><span>' + esc(label) +
        (label !== u.name ? '<span class="muted">, ' + esc(u.name) + "</span>" : "") + "</span>" +
        '<input class="input" inputmode="decimal" placeholder="0.00" data-unit-amount="' + u.id + '" value="' +
        esc(centsInput(valueOf(u))) + '"></label>';
    }).join("");
  }
  /** { unitId: cents } from those rows. Throws on anything that is not an amount. */
  function readAmounts(containerId) {
    const out = {};
    for (const el of $(containerId).querySelectorAll("[data-unit-amount]")) {
      const c = toCents(el.value);
      if (c === null) continue;
      if (!(c > 0)) throw invalid("Enter an amount such as 415.70.", el);
      out[el.dataset.unitAmount] = c;
    }
    return out;
  }

  // ---------------- invoice modal ----------------
  function paymentsOf(invoiceId) {
    return S.payments.filter((p) => p.invoice_id === invoiceId)
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  }
  // The form for a new invoice, or for editing one from its page. Viewing
  // an invoice is its page, not this dialog.
  function openInvoiceModal(inv) {
    $("invoice-modal-title").textContent = inv ? "Edit invoice " + inv.number : "Add invoice";
    $("if-id").value = inv ? inv.id : "";
    $("if-description").value = inv ? inv.description : "";
    $("if-due").value = inv ? inv.due_date : firstOfNextMonth();
    $("if-amount").value = inv ? centsInput(inv.amount_cents) : "";
    $("if-amount-field").hidden = !inv;
    $("if-amount").required = !!inv;
    $("if-units-field").hidden = !!inv;
    if (!inv) amountRows("if-units", () => null);
    openModal("invoice-modal");
    $("if-description").focus();
  }
  $("btn-new-invoice").addEventListener("click", () => openInvoiceModal(null));

  $("invoice-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!isManager()) return;
    const id = $("if-id").value;
    const description = $("if-description").value.trim(), due_date = $("if-due").value;
    try {
      if (id) {
        const inv = S.invoices.find((i) => i.id === id);
        const cents = toCents($("if-amount").value);
        if (!(cents > 0)) throw invalid("Enter an amount such as 415.70.", $("if-amount"));
        const row = { description, due_date, amount_cents: cents };
        Object.assign(inv, (await getStore().update("invoices", id, row)) || row);
      } else {
        const amounts = readAmounts("if-units");
        if (!Object.keys(amounts).length) throw invalid("Enter an amount for at least one apartment.");
        for (const [unit_id, amount_cents] of Object.entries(amounts)) {
          const row = { unit_id, description, due_date, amount_cents, issued_on: todayStr() };
          const made = await getStore().insert("invoices", row);
          S.invoices.push(Object.assign({ status: "open", number: nextInvoiceNumber(), plan_id: null, emailed_at: null }, made));
        }
      }
      closeModal("invoice-modal");
      toast("Saved.");
      await refreshBilling();
    } catch (err) { billFail(err); }
  });
  // Only demo mode needs this. The database numbers real invoices.
  function nextInvoiceNumber() { return S.invoices.reduce((n, i) => Math.max(n, Number(i.number) || 0), 1000) + 1; }

  // ---------------- an invoice's page ----------------
  // Opening an invoice on the board's side shows its page in place of the
  // list, at "/invoice/<id>", modelled on Bill.com's invoice page as Evan
  // asked on 2026-12-02: the amount due and status on top with the actions,
  // then the details, the apartment's balance, the payments with a link to
  // each in Stripe, and the history. Back returns to where it was opened.
  let invoicePage = null;
  // What has reached the building against an invoice, and what is left.
  function paidOf(inv) {
    return S.payments.filter((p) => p.invoice_id === inv.id && p.status === "succeeded").reduce((n, p) => n + p.amount_cents, 0);
  }
  function dueOf(inv) {
    return inv.status === "void" || inv.status === "paid" ? 0 : Math.max(0, inv.amount_cents - paidOf(inv));
  }
  // The status a person reads, which also covers a payment that left part
  // of an invoice owed.
  function payStatus(inv) {
    if (inv.status === "void") return { label: "Void", badge: "canceled", rank: 6 };
    if (inv.status === "paid") return { label: "Paid", badge: "done", rank: 5 };
    if (inv.status === "processing") return { label: "Processing", badge: "cat", rank: 4 };
    const late = inv.due_date < todayStr();
    if (paidOf(inv) > 0) return { label: late ? "Partly paid, past due" : "Partly paid", badge: late ? "high" : "open", rank: late ? 0 : 2 };
    return late ? { label: "Past due", badge: "high", rank: 1 } : { label: "Unpaid", badge: "open", rank: 3 };
  }
  function payBadge(inv) { const s = payStatus(inv); return '<span class="badge badge-' + s.badge + '">' + s.label + "</span>"; }
  function invoiceType(inv) {
    const plan = inv.plan_id && S.plans.find((p) => p.id === inv.plan_id);
    return inv.plan_id ? "Recurring" + (plan ? ", " + plan.name : "") : "One time";
  }
  function stripeLink(p) {
    if (!p.stripe_pi) return "";
    const test = !ME || ME.stripe_test !== false;
    return "https://dashboard.stripe.com/" + (test ? "test/" : "") + "payments/" + encodeURIComponent(p.stripe_pi);
  }
  function openInvoicePage(inv) {
    invoicePage = inv.id;
    if (chargeEdit) { chargePage = null; chargeEdit = false; }
    renderBilling();
    showView("billing");
    window.scrollTo(0, 0);
  }
  function closeInvoicePage() {
    if (!invoicePage) return;
    invoicePage = null;
    renderBilling();
  }
  function renderInvoicePage() {
    const el = $("billing-invoice");
    const inv = S.invoices.find((i) => i.id === invoicePage);
    if (!inv) { invoicePage = null; el.innerHTML = ""; return; }
    const u = unitById(inv.unit_id);
    const st = payStatus(inv);
    const due = dueOf(inv), paid = paidOf(inv);
    const open = inv.status === "open";
    const late = open && inv.due_date < todayStr();
    const balance = S.invoices.filter((i) => i.unit_id === inv.unit_id).reduce((n, i) => n + dueOf(i), 0);
    const pays = paymentsOf(inv.id);
    const fact = (label, value, note, cls) => '<div class="sum-item' + (cls ? " " + cls : "") + '"><dt>' + label + "</dt><dd>" +
      '<span class="sum-value">' + value + "</span>" + (note ? '<span class="sum-note">' + note + "</span>" : "") + "</dd></div>";
    const row = (k, v) => "<div><dt>" + k + "</dt><dd>" + v + "</dd></div>";
    const mgr = isManager();
    // The actions, for the banking holder only, while there is something to do.
    const actions = mgr && open ? '<div class="bill-actions sum-actions">' +
      '<button type="button" class="btn" data-inv-act="edit">Edit</button>' +
      '<button type="button" class="btn" data-inv-act="send">' + (late ? "Send reminder" : inv.emailed_at ? "Email again" : "Email invoice") + "</button>" +
      (u && u.pm_id ? '<button type="button" class="btn" data-inv-act="charge">Debit the bank now</button>' : "") +
      '<button type="button" class="btn btn-danger" data-inv-act="void">Void</button></div>' +
      '<form class="field-row inv-record" id="inv-record"><label class="field"><span>Paid outside the site, by</span>' +
      '<input class="input" id="inv-note" placeholder="Check 1042"></label>' +
      '<button type="submit" class="btn field-btn">Record payment</button></form>' : "";
    // History, from the invoice's own dates and its payments, newest first.
    const hist = [];
    if (inv.issued_on) hist.push([inv.issued_on, "Issued"]);
    if (inv.emailed_at) hist.push([ymd(new Date(inv.emailed_at)), "Emailed to the owners"]);
    if (inv.autopay_tried_on) hist.push([inv.autopay_tried_on, "Autopay tried"]);
    if (inv.reminded_on) hist.push([inv.reminded_on, "Reminder sent"]);
    if (inv.alerted_on) hist.push([inv.alerted_on, "Banking holder told it is unpaid"]);
    pays.forEach((p) => hist.push([paidDay(p), (PAYMENT_LABEL[p.status] || p.status) + ", " + fmtCents(p.amount_cents) + ", " +
      (PAY_METHOD[p.method] || p.method).toLowerCase() + (p.failure ? ". " + p.failure : "")]));
    if (inv.status === "paid" && inv.paid_on) hist.push([inv.paid_on, "Paid in full"]);
    hist.sort((a, b) => b[0].localeCompare(a[0]));
    el.innerHTML = '<button type="button" class="btn btn-back" id="inv-back">' + CHEVRON + "Back</button>" +
      '<section class="bill-panel bill-top tone-blue" aria-label="Invoice ' + esc(inv.number) + '"><dl class="sum-list">' +
        fact("Invoice", esc(inv.number), esc(invoiceType(inv))) +
        fact("Apartment", u ? '<a href="/apartment/' + u.id + '" data-route>' + esc(unitLabel(u)) + "</a>" : "") +
        fact("Customer", String(u ? u.name : "").split(" / ").map((n) => '<span class="sum-name">' + esc(n) + "</span>").join("")) +
        fact("Amount due", esc(fmtCents(due)), st.label, st.badge === "high" ? "is-late" : "") + "</dl>" + actions + "</section>" +
      // The invoice itself, laid out like a printed one.
      '<article class="invoice-doc" aria-label="Invoice ' + esc(inv.number) + '">' +
        '<header class="doc-head"><div class="doc-from"><div><div class="doc-org">' +
          esc(buildingName()) + "</div>" + (buildingAddress() ? '<div class="muted">' + esc(buildingAddress()) + "</div>" : "") + "</div></div>" +
          '<div class="doc-title"><div class="doc-word">Invoice</div><div class="muted">No. ' + esc(inv.number) + "</div></div></header>" +
        '<div class="doc-meta"><div><div class="doc-label">Bill to</div>' +
          String(u ? u.name : "").split(" / ").map((n) => "<div>" + esc(n) + "</div>").join("") +
          (u ? "<div>" + esc(unitLabel(u)) + "</div>" : "") + "</div>" +
          '<dl class="doc-dates">' + row("Invoice date", esc(fmtDate(inv.issued_on))) + row("Due date", esc(fmtDate(inv.due_date))) +
          row("Type", esc(invoiceType(inv))) + row("Status", payBadge(inv) + (open && !inv.emailed_at ? ' <span class="muted">Not emailed</span>' : "")) + "</dl></div>" +
        '<table class="doc-lines"><thead><tr><th scope="col">Description</th><th scope="col" class="t-num">Amount</th></tr></thead>' +
          "<tbody><tr><td>" + esc(inv.description) + '</td><td class="t-num">' + esc(fmtCents(inv.amount_cents)) + "</td></tr></tbody></table>" +
        '<dl class="doc-totals">' + row("Total", esc(fmtCents(inv.amount_cents))) + row("Paid", esc(fmtCents(paid))) +
          '<div class="doc-due"><dt>Amount due</dt><dd>' + esc(fmtCents(due)) + "</dd></div></dl>" +
      "</article>" +
      '<p class="acct-balance">Account balance for ' + esc(u ? unitLabel(u) : "this apartment") + ": <b>" + esc(fmtCents(balance)) + "</b></p>" +
      '<h3 class="bill-sub">Payments</h3>' + (pays.length
        ? '<div class="table-wrap"><table class="table table-plain" id="inv-payments"><thead><tr><th scope="col">Date</th>' +
          '<th scope="col" class="t-num">Amount</th><th scope="col">Method</th><th scope="col">Status</th><th scope="col">View</th></tr></thead><tbody>' +
          pays.map((p) => {
            const bad = p.status === "failed" || p.status === "disputed";
            const link = stripeLink(p);
            return '<tr class="' + (bad ? "row-overdue" : "row-plain") + '"><td class="t-date">' + esc(fmtDate(paidDay(p))) + "</td>" +
              '<td class="t-num">' + esc(fmtCents(p.amount_cents)) + "</td>" +
              "<td>" + esc(PAY_METHOD[p.method] || p.method) + (p.note ? '<div class="t-desc">' + esc(p.note) + "</div>" : "") + "</td>" +
              "<td>" + esc(PAYMENT_LABEL[p.status] || p.status) + (p.failure ? '<div class="t-desc">' + esc(p.failure) + "</div>" : "") + "</td>" +
              "<td>" + (link ? '<a href="' + esc(link) + '" target="_blank" rel="noopener">View in Stripe<span class="visually-hidden"> (opens in a new tab)</span></a>' : "") + "</td></tr>";
          }).join("") + "</tbody></table></div>"
        : '<p class="none">No payments yet.</p>') +
      '<h3 class="bill-sub">History</h3><ul class="pay-list">' +
        hist.map((h) => '<li class="pay-line"><span class="hist-date">' + esc(fmtDate(h[0])) + "</span> " + esc(h[1]) + "</li>").join("") + "</ul>";
  }
  async function invoiceAct(what) {
    const inv = S.invoices.find((i) => i.id === invoicePage);
    if (!inv || !isManager()) return;
    if (what === "edit") { openInvoiceModal(inv); return; }
    const late = inv.due_date < todayStr();
    try {
      if (what === "void") {
        if (!confirm("Void invoice " + inv.number + "? It will no longer be owed.")) return;
        Object.assign(inv, (await getStore().update("invoices", inv.id, { status: "void" })) || { status: "void" });
        toast("Voided.");
      } else if (what === "send") {
        toast("Sending...", false, true);
        const r = await billingCall("send", { invoice: inv.id });
        if (!r.sent) throw new Error("The email could not be sent.");
        inv.emailed_at = inv.emailed_at || new Date().toISOString();
        if (late) inv.reminded_on = todayStr();
        toast(late ? "Reminder sent." : "Emailed.");
      } else if (what === "charge") {
        if (!confirm("Take " + fmtCents(dueOf(inv)) + " from the linked bank account now?")) return;
        toast("Processing...", false, true);
        await billingCall("charge", { invoice: inv.id });
        toast("Payment started.");
      }
      await refreshBilling();
    } catch (err) { billFail(err); }
  }
  $("billing-invoice").addEventListener("click", (e) => {
    if (e.target.closest("#inv-back")) { closeInvoicePage(); showView("billing"); return; }
    const b = e.target.closest("[data-inv-act]");
    if (b) invoiceAct(b.dataset.invAct);
  });
  $("billing-invoice").addEventListener("submit", async (e) => {
    if (e.target.id !== "inv-record") return;
    e.preventDefault();
    const inv = S.invoices.find((i) => i.id === invoicePage);
    if (!inv || !isManager()) return;
    try {
      const note = $("inv-note").value.trim();
      if (!note) throw invalid("Say how it was paid, such as Check 1042.", $("inv-note"));
      const now = new Date().toISOString();
      S.payments.push(await getStore().insert("payments", { invoice_id: inv.id, unit_id: inv.unit_id,
        amount_cents: dueOf(inv), method: "manual", status: "succeeded", note, settled_at: now, created_at: now }));
      const patch = { status: "paid", paid_on: todayStr() };
      Object.assign(inv, (await getStore().update("invoices", inv.id, patch)) || patch);
      toast("Recorded.");
      await refreshBilling();
    } catch (err) { billFail(err); }
  });

  // ---------------- a recurring charge's pages ----------------
  // Opening a charge shows a read only page at "/charge/<id>", like Bill.com's
  // recurring invoice, with Edit recurring, Pause or Resume and Delete. Edit
  // recurring, and Add recurring charge, open the form as a page of its own
  // at "/charge/<id>/edit" and "/charge/new". Evan asked for both on
  // 2026-12-02 in place of the dialog.
  let chargePage = null, chargeEdit = false;
  // The next few cycles a charge will bill, with the day each invoice goes out.
  function planCycles(p, count) {
    const out = [];
    for (let k = 0; k < 2400 && out.length < count; k++) {
      const due = k ? advanceDate(p.first_due, p.frequency, k) : p.first_due;
      if (!due || (p.ends_on && due > p.ends_on)) break;
      if (due < todayStr()) continue;
      const d = new Date(due + "T00:00:00");
      d.setDate(d.getDate() - (Number(p.issue_days_before) || 0));
      const total = S.planAmounts.filter((a) => a.plan_id === p.id).reduce((n, a) => n + planAmountOn(p, a.amount_cents, due), 0);
      out.push({ due, out: ymd(d), total });
    }
    return out;
  }
  function openChargePage(p, edit) {
    chargePage = p ? p.id : "new";
    chargeEdit = !!edit || !p;
    invoicePage = null;
    renderBilling();
    showView("billing");
    window.scrollTo(0, 0);
    if (chargeEdit && isManager()) $("pf-name").focus();
  }
  function closeChargePage() {
    if (!chargePage) return;
    chargePage = null;
    chargeEdit = false;
    renderBilling();
  }
  function renderChargePage() {
    const el = $("billing-charge");
    const p = S.plans.find((x) => x.id === chargePage);
    if (!p) { chargePage = null; el.innerHTML = ""; return; }
    const st = planStatus(p);
    const amounts = S.planAmounts.filter((a) => a.plan_id === p.id);
    const total = amounts.reduce((n, a) => n + a.amount_cents, 0);
    const cycles = p.active === false ? [] : planCycles(p, 3);
    const made = S.invoices.filter((i) => i.plan_id === p.id).sort((a, b) => b.due_date.localeCompare(a.due_date) || b.number - a.number);
    const fact = (label, value, note, cls) => '<div class="sum-item' + (cls ? " " + cls : "") + '"><dt>' + label + "</dt><dd>" +
      '<span class="sum-value">' + value + "</span>" + (note ? '<span class="sum-note">' + note + "</span>" : "") + "</dd></div>";
    const row = (k, v) => "<div><dt>" + k + "</dt><dd>" + v + "</dd></div>";
    const mgr = isManager();
    el.innerHTML = '<button type="button" class="btn btn-back" id="charge-back">' + CHEVRON + "All recurring charges</button>" +
      '<section class="bill-panel bill-top tone-blue" aria-label="' + esc(p.name) + '"><dl class="sum-list">' +
        fact("Charge", esc(p.name), esc(PLAN_LABEL[p.frequency] + ", " + termsLabel(p.issue_days_before))) +
        fact("Status", '<span class="badge ' + (st === "Active" ? "badge-done" : "badge-canceled") + '">' + st + "</span>") +
        fact("Next due", cycles[0] ? esc(fmtDate(cycles[0].due)) : "None", cycles[0] ? "Invoice goes out " + esc(fmtDate(cycles[0].out)) : "") +
        fact("Total", esc(fmtCents(total)), "each time") + "</dl>" +
        (mgr ? '<div class="bill-actions sum-actions"><button type="button" class="btn btn-primary" data-charge-act="edit">Edit recurring</button>' +
          '<button type="button" class="btn" data-charge-act="pause">' + (p.active === false ? "Resume" : "Pause") + "</button>" +
          '<button type="button" class="btn btn-danger" data-charge-act="delete">Delete</button></div>' : "") + "</section>" +
      '<section class="bill-panel tone-blue"><h3 class="bill-sub bill-sub-first">Schedule</h3><dl class="receipt">' +
        row("Repeats", esc(PLAN_LABEL[p.frequency])) + row("Payment terms", esc(termsLabel(p.issue_days_before))) +
        row("Ends", p.ends_on ? esc(fmtDate(p.ends_on)) : "Never") +
        row("Automatic increase", esc(increaseLabel(p))) + "</dl></section>" +
      '<h3 class="bill-sub">Amounts</h3><div class="table-wrap"><table class="table table-plain"><thead><tr><th scope="col">Apartment</th>' +
        '<th scope="col">Customer</th><th scope="col" class="t-num">Amount</th></tr></thead><tbody>' +
        sortedUnits().filter((u) => amounts.some((a) => a.unit_id === u.id)).map((u) => {
          const a = amounts.find((x) => x.unit_id === u.id);
          return '<tr class="row-plain"><td><a href="/apartment/' + u.id + '" data-route>' + esc(unitLabel(u)) + "</a></td><td>" + esc(u.name) + "</td>" +
            '<td class="t-num">' + esc(fmtCents(a.amount_cents)) + "</td></tr>";
        }).join("") + '</tbody><tfoot><tr><th scope="row" colspan="2">Total</th><td class="t-num">' + esc(fmtCents(total)) + "</td></tr></tfoot></table></div>" +
      (cycles.length ? '<h3 class="bill-sub">Coming up</h3><div class="table-wrap"><table class="table table-plain"><thead><tr><th scope="col">Due date</th>' +
        '<th scope="col">Invoice goes out</th><th scope="col" class="t-num">Total</th></tr></thead><tbody>' +
        cycles.map((c) => '<tr class="row-plain"><td class="t-date">' + esc(fmtDate(c.due)) + '</td><td class="t-date">' + esc(fmtDate(c.out)) +
          '</td><td class="t-num">' + esc(fmtCents(c.total)) + "</td></tr>").join("") + "</tbody></table></div>" : "") +
      '<h3 class="bill-sub">Invoices made</h3>' + (made.length ? '<div class="table-wrap"><table class="table"><thead><tr><th scope="col">Invoice</th>' +
        '<th scope="col">Apartment</th><th scope="col">Due date</th><th scope="col">Status</th><th scope="col" class="t-num">Amount due</th></tr></thead><tbody>' +
        made.map((i) => {
          const u = unitById(i.unit_id);
          return '<tr class="' + (payStatus(i).badge === "high" ? "row-overdue" : "row-plain") + '" data-invoice="' + i.id + '"><td><button type="button" class="row-open" data-invoice="' + i.id + '">' +
            esc(i.number) + "</button></td><td>" + esc(u ? unitLabel(u) : "") + '</td><td class="t-date">' + esc(fmtDate(i.due_date)) + "</td><td>" +
            payBadge(i) + '</td><td class="t-num">' + esc(fmtCents(dueOf(i))) + "</td></tr>";
        }).join("") + "</tbody></table></div>" : '<p class="none">None yet.</p>');
  }
  $("billing-charge").addEventListener("click", async (e) => {
    if (e.target.closest("#charge-back")) { closeChargePage(); showView("billing"); return; }
    const b = e.target.closest("[data-charge-act]");
    const p = b && S.plans.find((x) => x.id === chargePage);
    if (!p || !isManager()) return;
    const what = b.dataset.chargeAct;
    if (what === "edit") { openChargePage(p, true); return; }
    try {
      if (what === "pause") {
        const active = p.active === false;
        Object.assign(p, (await getStore().update("plans", p.id, { active })) || { active });
        p.active = active;
        toast(active ? "Resumed." : "Paused.");
        renderBilling();
      } else if (what === "delete") {
        if (!confirm("Delete this recurring charge? Invoices already made stay.")) return;
        await getStore().remove("plans", p.id);
        S.plans = S.plans.filter((x) => x.id !== p.id);
        S.planAmounts = S.planAmounts.filter((a) => a.plan_id !== p.id);
        S.invoices.forEach((i) => { if (i.plan_id === p.id) i.plan_id = null; });
        toast("Deleted.");
        closeChargePage();
        showView("billing");
      }
    } catch (err) { billFail(err); }
  });

  // The form page. Amounts are a table of apartment, customer and amount,
  // with a total that follows the typing.
  function fillChargeForm(p) {
    $("plan-page-title").textContent = p ? "Edit " + p.name : "Add recurring charge";
    $("pf-id").value = p ? p.id : "";
    $("pf-name").value = p ? p.name : "";
    $("pf-frequency").value = p ? p.frequency : "monthly";
    $("pf-first").value = p ? p.first_due : firstOfNextMonth();
    // A value set before the choices were fixed stays selectable.
    const lead = String(p ? Number(p.issue_days_before) || 0 : 10);
    $("pf-terms").querySelectorAll("option[data-extra]").forEach((o) => o.remove());
    if (!TERMS.includes(Number(lead))) {
      $("pf-terms").insertAdjacentHTML("beforeend", '<option value="' + lead + '" data-extra>' + lead + " days</option>");
    }
    $("pf-terms").value = lead;
    $("pf-ends").value = p ? (p.ends_on || "") : "";
    // The increase sits behind Automatically increase, as Evan asked.
    const auto = !!p && planIncreases(p);
    $("pf-auto").checked = auto;
    $("pf-auto-fields").hidden = !auto;
    $("pf-months").value = auto ? Number(p.increase_months) || 12 : 12;
    $("pf-kind").value = auto && p.increase_kind === "amount" ? "amount" : "percent";
    $("pf-by").value = !auto ? "" : p.increase_kind === "amount" ? centsInput(p.increase_cents) : Number(p.increase_percent);
    // The first increase as it was entered, which never changes on its own.
    // The next one is on the charge's page.
    $("pf-increase").value = auto ? p.increase_starts_on || p.next_increase_on : "";
    increaseKindChanged();
    // A new charge starts Active or Paused. An existing one is paused and
    // resumed from its page.
    $("pf-status-field").hidden = !!p;
    $("pf-status").value = "active";
    lockForm("plan-form", !isManager());
    $("pf-units").innerHTML = sortedUnits().map((u) => {
      const a = p && S.planAmounts.find((x) => x.plan_id === p.id && x.unit_id === u.id);
      return '<tr class="row-plain"><td>' + esc(unitLabel(u)) + "</td><td>" + esc(u.name) + '</td><td class="t-num">' +
        '<input class="input amount-input" inputmode="decimal" placeholder="0.00" aria-label="Amount for ' + esc(unitLabel(u)) +
        '" data-unit-amount="' + u.id + '" value="' + esc(centsInput(a ? a.amount_cents : null)) + '"></td></tr>';
    }).join("");
    chargeTotal();
  }
  function chargeTotal() {
    let n = 0;
    $("pf-units").querySelectorAll("[data-unit-amount]").forEach((el) => { const c = toCents(el.value); if (c > 0) n += c; });
    $("pf-total").textContent = fmtCents(n);
  }
  $("pf-units").addEventListener("input", chargeTotal);
  function increaseKindChanged() {
    $("pf-by").placeholder = $("pf-kind").value === "amount" ? "10.00" : "2.2";
  }
  $("pf-kind").addEventListener("input", increaseKindChanged);
  $("pf-auto").addEventListener("change", () => {
    $("pf-auto-fields").hidden = !$("pf-auto").checked;
    if ($("pf-auto").checked) $("pf-months").focus();
  });
  $("pf-back").addEventListener("click", () => {
    const p = S.plans.find((x) => x.id === chargePage);
    if (p) openChargePage(p, false); else { closeChargePage(); showView("billing"); }
  });
  $("btn-new-plan").addEventListener("click", () => openChargePage(null, true));

  $("plan-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!isManager()) return;
    const id = $("pf-id").value;
    try {
      const inc = { increase_percent: null, increase_cents: null, next_increase_on: null, increase_starts_on: null };
      if ($("pf-auto").checked) {
        const months = Number($("pf-months").value);
        if (!Number.isInteger(months) || months < 1 || months > 120) throw invalid("Enter how often it increases, in months, such as 12.", $("pf-months"));
        const kind = $("pf-kind").value === "amount" ? "amount" : "percent";
        const by = $("pf-by").value.trim();
        if (kind === "percent") {
          const pct = Number(by);
          if (by === "" || !(pct > 0 && pct <= 100)) throw invalid("Enter the increase as a percent, such as 2.2.", $("pf-by"));
          inc.increase_percent = pct;
        } else {
          const cents = toCents(by);
          if (!(cents > 0)) throw invalid("Enter the increase in dollars, such as 10.00.", $("pf-by"));
          inc.increase_cents = cents;
        }
        const start = $("pf-increase").value;
        if (!start) throw invalid("Choose the date of the first increase.", $("pf-increase"));
        // The next increase to apply is kept as it is unless the start or
        // the number of months changed. Then it is the first date on that
        // schedule from today, so an increase already past is not applied
        // again.
        const old = id && S.plans.find((x) => x.id === id);
        const same = old && planIncreases(old) && (old.increase_starts_on || old.next_increase_on) === start &&
          (Number(old.increase_months) || 12) === months;
        let next = same ? old.next_increase_on : start;
        for (let i = 0; !same && next < todayStr() && i < 1200; i++) next = monthsAfter(start, months * (i + 1));
        Object.assign(inc, { increase_kind: kind, increase_months: months, increase_starts_on: start, next_increase_on: next });
      }
      const amounts = readAmounts("pf-units");
      const row = {
        name: $("pf-name").value.trim(), frequency: $("pf-frequency").value, first_due: $("pf-first").value,
        issue_days_before: Math.max(0, Math.min(60, Number($("pf-terms").value) || 0)),
        ends_on: $("pf-ends").value || null, ...inc,
      };
      if (!id) row.active = $("pf-status").value !== "paused";
      let plan = id && S.plans.find((x) => x.id === id);
      if (plan) Object.assign(plan, (await getStore().update("plans", id, row)) || row);
      else { plan = await getStore().insert("plans", row); S.plans.push(plan); }
      for (const u of S.units) {
        const have = S.planAmounts.find((a) => a.plan_id === plan.id && a.unit_id === u.id);
        const want = amounts[u.id];
        if (have && want == null) {
          await getStore().remove("planAmounts", have.id);
          S.planAmounts = S.planAmounts.filter((a) => a.id !== have.id);
        } else if (have && have.amount_cents !== want) {
          await getStore().update("planAmounts", have.id, { amount_cents: want });
          have.amount_cents = want;
        } else if (!have && want != null) {
          S.planAmounts.push(await getStore().insert("planAmounts", { plan_id: plan.id, unit_id: u.id, amount_cents: want }));
        }
      }
      toast("Saved.");
      openChargePage(plan, false);
    } catch (err) { billFail(err); }
  });


  // ------------------------------------------------------------------
  // Reminder settings
  // ------------------------------------------------------------------
  const DEFAULT_SETTINGS = {
    id: 1, reminders_enabled: false, due_notices_enabled: false, schedule_reminders_enabled: false,
    frequency: "monthly", send_weekday: 1, send_day_of_month: 1, delivery_mode: "digest",
    digest_email: null, last_sent_at: null,
  };
  const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  function settingsFromForm() {
    const monthly = $("sf-monthly").checked;
    return {
      reminders_enabled: monthly,
      frequency: "monthly",
      send_day_of_month: Number($("sf-monthday").value) || 1,
      due_notices_enabled: $("sf-due-on").checked,
      schedule_reminders_enabled: $("sf-sched-on").checked,
    };
  }

  // What a resident or an owner is emailed: a due notice for each
  // responsibility they hold, and a reminder for each schedule row they
  // are on. On means it will be sent, which takes the building's switch
  // and the item's own.
  function renderMyNotices() {
    const ro = reader();
    $("settings-form").hidden = ro;
    $("my-notices").hidden = !ro;
    if (!ro) return;
    const s = S.settings || DEFAULT_SETTINGS;
    const me = memberById(myId());
    const onOff = (on) => '<span class="badge ' + (on ? "badge-done" : "badge-canceled") + '">' + (on ? "On" : "Off") + "</span>";
    const tasks = myTasks().sort((a, b) => (a.due_date || "9999").localeCompare(b.due_date || "9999"));
    const rows = mySlotPeople().map((p) => {
      const slot = S.scheduleSlots.find((x) => x.id === p.slot_id);
      const sc = slot && S.schedules.find((x) => x.id === slot.schedule_id);
      return sc ? { p, slot, sc } : null;
    }).filter(Boolean);
    $("my-notices").innerHTML =
      (me && me.email ? '<p class="sub">Sent to ' + esc(me.email) + "</p>" : "") +
      (tasks.length ? '<h2 class="group-heading">Due notices</h2><div class="table-wrap"><table class="table"><thead><tr>' +
        '<th scope="col">Responsibility</th><th scope="col">Due</th><th scope="col">Emails</th></tr></thead><tbody>' +
        tasks.map((t) => '<tr class="row-plain" data-task="' + t.id + '"><td><div class="t-title">' + esc(t.title) + "</div></td>" +
          '<td class="t-date">' + esc(isOngoing(t) ? "Ongoing" : t.due_date ? fmtDate(t.due_date) : "No date set") + "</td>" +
          "<td>" + onOff(!!s.due_notices_enabled && !!t.send_reminders && !isOngoing(t) && !!t.due_date) + "</td></tr>").join("") +
        "</tbody></table></div>" : "") +
      (rows.length ? '<h2 class="group-heading">Schedule reminders</h2><div class="table-wrap"><table class="table"><thead><tr>' +
        '<th scope="col">Schedule</th><th scope="col">Period</th><th scope="col">Sent</th><th scope="col">Emails</th></tr></thead><tbody>' +
        rows.map((r) => '<tr class="row-plain"><td><div class="t-title">' + esc(r.sc.name) + "</div></td>" +
          "<td>" + esc(slotPeriod(r.slot)) + "</td>" +
          "<td>" + esc(remindLabel(r.sc).replace(/^Reminders /, "")) + "</td>" +
          "<td>" + onOff(!!s.schedule_reminders_enabled && !r.p.muted && !!remindLabel(r.sc)) + "</td></tr>").join("") +
        "</tbody></table></div>" : "");
  }

  function renderSettings() {
    renderMyNotices();
    const s = S.settings || DEFAULT_SETTINGS;
    $("sf-monthly").checked = !!s.reminders_enabled;
    $("sf-never").checked = !s.reminders_enabled;
    $("sf-monthday").value = s.send_day_of_month || 1;
    $("sf-due-on").checked = !!s.due_notices_enabled;
    $("sf-due-off").checked = !s.due_notices_enabled;
    $("sf-sched-on").checked = !!s.schedule_reminders_enabled;
    $("sf-sched-off").checked = !s.schedule_reminders_enabled;
    refreshSettingsVisibility();
  }

  function refreshSettingsVisibility() {
    const monthly = $("sf-monthly").checked;
    $("sf-monthday-field").hidden = !monthly;
    const to = (S.settings && S.settings.digest_email) || "";
    $("sf-recipient-line").innerHTML = monthly
      ? (to ? "Emails go to <b>" + esc(to) + "</b> at 9AM Eastern."
            : "No recipient is set yet.")
      : "";
    $("sf-test").disabled = !to;
  }

  ["sf-monthly", "sf-never", "sf-monthday"].forEach((id) =>
    $(id).addEventListener("change", refreshSettingsVisibility));

  $("settings-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const row = settingsFromForm();
    try {
      const patch = await getStore().update("settings", (S.settings && S.settings.id) || 1, row);
      Object.assign(S.settings, patch || row);
      renderSettings();
      toast("Saved.");
    } catch (err) { fail(err); }
  });

  // Calls the Edge Function. Preview shows the real email in a dialog and
  // never sends. Send now delivers immediately.
  // Shows an email in the preview dialog, in a frame made new each time.
  // Chrome draws a sandboxed frame blank when it is given a second email,
  // after showing the first for a moment, so a frame is never reused.
  function showPreviewEmail(html) {
    const old = $("sf-preview-frame");
    const frame = old.cloneNode(false);
    frame.removeAttribute("srcdoc");
    frame.hidden = !html;
    if (html) frame.srcdoc = html;
    old.replaceWith(frame);
  }

  async function callReminderFunction(mode, kind) {
    const body = $("sf-preview-body");
    showPreviewEmail("");
    $("preview-modal-title").textContent = mode === "dry" ? "Email preview" : "Sending";
    openModal("preview-modal");

    if (demoMode) {
      body.innerHTML = '<p class="muted">Connect Supabase to build the real email.</p>';
      return;
    }
    body.innerHTML = '<p class="muted">Working.</p>';
    try {
      const url = apiBase() + "/functions/v1/send-reminders?" +
        (mode === "dry" ? "dry=1&kind=" + encodeURIComponent(kind || "summary") : "force=1");
      const resp = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + CFG.SUPABASE_ANON_KEY,
          "Content-Type": "application/json",
        },
      });
      const data = await resp.json();
      if (data.error) {
        body.innerHTML = '<p class="muted">The function returned an error: ' + esc(String(data.error)) + "</p>";
        return;
      }
      if (mode === "dry") {
        if (!data.preview) {
          body.innerHTML = '<p class="muted">' + esc(data.skipped || "No preview came back.") +
            " If that looks wrong, the deployed function may be out of date. " +
            "Run <code>supabase functions deploy send-reminders</code>.</p>";
          return;
        }
        const to = (data.recipients || []).map((r) => r.to).join(", ");
        const others = (data.wouldSend || 0) > 1 ? " This is the first of " + data.wouldSend + " emails." : "";
        body.innerHTML = (data.note || others ? '<p class="muted">' + esc((data.note || "") + others) + "</p>" : "") +
          (data.html
            ? "<p><b>To:</b> " + esc(to || "nobody") + "<br><b>Subject:</b> " + esc(data.subject || "") + "</p>"
            : "");
        showPreviewEmail(data.html || "");
      } else {
        const sent = data.sent || 0;
        body.innerHTML = sent
          ? "<p>Sent to " + esc((data.results || []).map((r) => r.to).join(", ")) + ".</p>"
          : "<p>Nothing sent. " + esc(data.skipped || "No recipient is set.") + "</p>";
        if (sent) {
          if (S.settings) S.settings.last_sent_at = new Date().toISOString();
          toast("Email sent.");
        }
      }
    } catch (err) {
      // A browser fetch that fails outright is nearly always CORS, which here
      // means the deployed function predates the headers that allow the site
      // to call it.
      body.innerHTML = '<p class="muted">Could not reach the function. If it is deployed, it is ' +
        "probably an older build without the headers that let this page call it. " +
        "Run <code>supabase functions deploy send-reminders</code> and try again.</p>" +
        '<p class="muted">Error: ' + esc(err.message) + "</p>";
    }
  }

  $("sf-preview").addEventListener("click", () => callReminderFunction("dry", "summary"));
  $("sf-preview-due").addEventListener("click", () => callReminderFunction("dry", "due"));
  $("sf-preview-schedule").addEventListener("click", () => callReminderFunction("dry", "schedule"));
  $("sf-test").addEventListener("click", () => {
    const to = (S.settings && S.settings.digest_email) || "the address on file";
    if (!confirm("Send the summary to " + to + " now?")) return;
    callReminderFunction("force");
  });

  const VIEWS = ["dashboard", "tasks", "vendors", "accounts", "billing", "board", "apartments", "fixtures", "schedules", "general", "notifications", "admin"];

  // The tabs appear twice, once in the left menu and once in the phone's
  // menu, so both copies are kept in step. A board member's own apartment
  // is the Billing view with its own menu entry, "mine".
  function showView(name) {
    currentView = name;
    guideSeen(name);
    renderGuide();
    const key = name === "billing" && canSwitch() && ownerView() ? "mine" : name;
    document.querySelectorAll(".tab").forEach((t) => {
      const on = t.dataset.tab === key;
      t.classList.toggle("active", on);
      if (on) t.setAttribute("aria-current", "page");
      else t.removeAttribute("aria-current");
    });
    const group = document.querySelector('.tab[data-tab="' + key + '"]:not([hidden])');
    if (group && group.closest(".nav-group")) setNavGroup(group.closest(".nav-group").dataset.group, true);
    syncNavGroups();
    VIEWS.forEach((v) => { $("view-" + v).hidden = v !== name; });
    setPageTitle(name);
    if (name === "admin") loadAdmin();
    // Keep the address in step so a tab can be linked to and reloaded.
    // The People tab is still "board" inside, its name before 2026-12-02.
    // The dashboard is plain "/".
    const tag = name === "board" ? "people" : name === "admin" ? (adminTab === "buildings" ? "admin" : "admin/" + adminTab) : name !== "billing" ? name
      : ownerView() ? (mineTab === "invoices" ? "mine" : "mine/" + mineTab)
      : invoicePage ? "invoice/" + invoicePage
      : chargePage ? "charge/" + chargePage + (chargeEdit && chargePage !== "new" ? "/edit" : "")
      : unitPage ? "apartment/" + unitPage + (unitTab === "members" ? "" : "/" + unitTab)
      : billTab === "units" ? "billing" : "billing/" + billTab;
    setAddress(tag === "dashboard" ? "" : tag);
  }

  // The page's name, over its content.
  function setPageTitle(name) {
    const tab = document.querySelector('.tab[data-tab="' + name + '"]');
    $("page-title").textContent = tab ? tab.textContent : "";
  }

  // Links into the site, used by the emails. "/vendors" opens a tab, and
  // "/vendor/<id>" opens that tab with the record's dialog on top.
  const ROUTES = {
    task: ["tasks", (id) => S.tasks.find((x) => x.id === id), (x) => openTaskModal(x)],
    vendor: ["vendors", (id) => vendorById(id), (x) => openVendorModal(x)],
    account: ["accounts", (id) => accountById(id), (x) => openAccountModal(x)],
    member: ["board", (id) => memberById(id), (x) => openMemberModal(x)],
    role: ["board", (id) => roleById(id), (x) => openRoleModal(x)],
    fixture: ["fixtures", (id) => S.fixtures.find((y) => y.id === id), (x) => openFixtureModal(x)],
    schedule: ["schedules", (id) => S.schedules.find((y) => y.id === id), (x) => openScheduleModal(x)],
    invoice: ["billing", (id) => S.invoices.find((y) => y.id === id), (x) => openInvoicePage(x)],
  };
  // Addresses are paths, such as /tasks, /billing/invoices or /task/<id>,
  // since Evan wanted a reload to stay put without a "#". Cloudflare Pages
  // serves index.html for any path that is not a file, because the site has
  // no 404.html, so do not add one, and keep every file the page loads on
  // an absolute address. Emails sent before 2026-12-02 link to "#tasks"
  // and the like, which adoptOldHash() turns into the path. A "#" that is
  // not a route, such as the skip link's "#main", is left alone.
  const ROUTE_KINDS = new Set([...VIEWS, "people", "mine", "apartment", "charge", ...Object.keys(ROUTES)]);
  function setAddress(path) {
    try { history.replaceState(null, "", "/" + path + location.search); } catch (e) { /* file:// in some browsers */ }
  }
  function adoptOldHash() {
    const h = decodeURIComponent(location.hash.replace(/^#/, ""));
    if (!h || !ROUTE_KINDS.has(h.split("/")[0])) return false;
    setAddress(h);
    return true;
  }
  function route() {
    let [kind, id, sub] = decodeURIComponent(location.pathname.replace(/^\/+/, "")).split("/");
    // A superadmin with no building open has only the admin page, and
    // nobody else has it at all.
    if (adminOnly()) kind = "admin";
    else if (kind === "admin" && !(SESSION && SESSION.superadmin)) kind = "";
    // A resident or an owner has no accounts and none of the board's
    // billing. An owner's billing is their own apartment.
    if (reader()) {
      if (["billing", "mine", "apartment", "charge", "invoice"].includes(kind)) kind = ownerMode() ? "mine" : "dashboard";
      else if (kind === "accounts" || kind === "account" || kind === "apartments" || kind === "general" || (kind === "notifications" && !seesNotices())) kind = "dashboard";
    }
    if (!kind) return;
    // "/board" was the People tab's address, and old links still use it.
    if (kind === "people") kind = "board";
    // "/mine" is a person's own apartment: the owner's view for a board
    // member who has one, and the only page there is for an owner.
    if (kind === "mine") {
      mineTab = MINE_TABS.includes(id) ? id : "invoices";
      if (canSwitch()) setOwnerView(true); else showView("billing");
      setMineTab(mineTab);
      return;
    }
    if (viewAs === "owner") { viewAs = "board"; renderBilling(); }
    if (kind === "apartment") {
      const u = unitById(id);
      invoicePage = null;
      if (u) openUnitPage(u, sub); else { unitPage = null; showView("billing"); }
      return;
    }
    if (kind === "charge") {
      const p = S.plans.find((x) => x.id === id);
      unitPage = null;
      if (p || id === "new") openChargePage(p || null, sub === "edit" || !p); else { chargePage = null; showView("billing"); }
      return;
    }
    if (kind === "billing") { unitPage = null; invoicePage = null; chargePage = null; renderBilling(); }
    if (kind === "billing" && id) setBillTab(id);
    if (kind === "admin") { setAdminTab(id); showView("admin"); return; }
    if (VIEWS.includes(kind)) { showView(kind); return; }
    const r = ROUTES[kind];
    if (!r) return;
    const rec = r[1](id);
    showView(r[0]);
    if (rec) r[2](rec);
  }
  const loaded = () => !!(S.tasks.length || S.members.length || ownerMode() || adminOnly());
  // Setting a "#" fires popstate before hashchange, so popstate adopts it
  // first, and hashchange then finds nothing left to do.
  window.addEventListener("popstate", () => { adoptOldHash(); if (loaded()) route(); });
  window.addEventListener("hashchange", () => { if (adoptOldHash() && loaded()) route(); });
  // Links inside the site change the address without reloading the page.
  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[data-route]");
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    // A link inside a dialog leaves the dialog.
    const dlg = a.closest(".modal-backdrop");
    if (dlg) closeModal(dlg.id);
    try { history.pushState(null, "", a.getAttribute("href")); } catch (err) { /* file:// */ }
    route();
  }, true);

  document.querySelectorAll(".tab").forEach((tab) =>
    tab.addEventListener("click", () => {
      if (tab.dataset.tab === "mine") { setOwnerView(true); closeSidebar(); return; }
      // The Billing tab goes back to the list from an apartment's page,
      // and from a board member's own apartment to the building's.
      if (tab.dataset.tab === "billing") {
        invoicePage = null; chargePage = null; chargeEdit = false; closeUnitPage();
        if (viewAs === "owner") viewAs = "board";
        renderBilling();
      }
      showView(tab.dataset.tab);
      closeSidebar();
      window.scrollTo(0, 0);
    }));

  // ---------------- mobile sidebar ----------------
  // Matches the breakpoint in style.css below which the tabs move into the menu.
  const MENU_BELOW = 1024;
  let sidebarTimer = null;
  function openSidebar() {
    clearTimeout(sidebarTimer);   // a close still animating must not hide it again
    $("sidebar-backdrop").hidden = false;
    $("sidebar").hidden = false;
    // Let the element render before animating it in.
    requestAnimationFrame(() => $("sidebar").classList.add("open"));
    $("menu-open").setAttribute("aria-expanded", "true");
    $("menu-close").focus();
  }
  function closeSidebar() {
    const sb = $("sidebar");
    if (sb.hidden) return;
    sb.classList.remove("open");
    $("menu-open").setAttribute("aria-expanded", "false");
    $("sidebar-backdrop").hidden = true;
    const finish = () => { sb.hidden = true; };
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) finish();
    else sidebarTimer = setTimeout(finish, 220);
  }
  // The logo and name go back to the dashboard, from the top bar or the menu.
  document.querySelectorAll(".brand-home").forEach((a) =>
    a.addEventListener("click", (e) => {
      e.preventDefault();
      showView(adminOnly() ? "admin" : "dashboard");
      closeSidebar();
      window.scrollTo(0, 0);
    }));
  $("menu-open").addEventListener("click", openSidebar);
  $("menu-close").addEventListener("click", () => { closeSidebar(); $("menu-open").focus(); });
  $("sidebar-backdrop").addEventListener("click", () => { closeSidebar(); $("menu-open").focus(); });
  // Keep the sidebar from being left open and hidden when rotating to a wide screen.
  window.addEventListener("resize", () => { if (window.innerWidth > MENU_BELOW) closeSidebar(); });

  document.body.addEventListener("click", (e) => {
    const doneBtn = e.target.closest("[data-done]");
    if (doneBtn) {
      e.stopPropagation();
      const t = S.tasks.find((x) => x.id === doneBtn.dataset.done);
      if (t) completeTask(t);
      return;
    }
    if (e.target.closest("a")) return;
    const card = e.target.closest("[data-task]");
    if (card) { const t = S.tasks.find((x) => x.id === card.dataset.task); if (t) openTaskModal(t); return; }
    const vc = e.target.closest("[data-vendor]");
    if (vc) { const v = vendorById(vc.dataset.vendor); if (v) openVendorModal(v); return; }
    const ac = e.target.closest("[data-account]");
    if (ac) { const a = accountById(ac.dataset.account); if (a) openAccountModal(a); return; }
    const fx = e.target.closest("[data-fixture]");
    if (fx) { const x = S.fixtures.find((y) => y.id === fx.dataset.fixture); if (x) openFixtureModal(x); return; }
    const sc = e.target.closest("[data-schedule]");
    if (sc) { const x = S.schedules.find((y) => y.id === sc.dataset.schedule); if (x) openScheduleModal(x); return; }
    const rc = e.target.closest("[data-role]");
    if (rc) { const r = roleById(rc.dataset.role); if (r) openRoleModal(r); return; }
    const mc = e.target.closest("[data-member]");
    if (mc) { const m = memberById(mc.dataset.member); if (m) openMemberModal(m); return; }
    const apc = e.target.closest("[data-apartment]");
    if (apc) { const a = S.apartments.find((y) => y.id === apc.dataset.apartment); if (a) openApartmentModal(a); return; }
    const uc = e.target.closest("[data-unit]");
    if (uc) { const u = unitById(uc.dataset.unit); if (u) openUnitPage(u); return; }
    const ic = e.target.closest("[data-invoice]");
    if (ic) { const i = S.invoices.find((y) => y.id === ic.dataset.invoice); if (i) openInvoicePage(i); return; }
    const pc = e.target.closest("[data-plan]");
    if (pc) { const p = S.plans.find((y) => y.id === pc.dataset.plan); if (p) openChargePage(p, false); return; }
  });

  $("btn-new-task").addEventListener("click", () => openTaskModal(null));
  $("btn-new-vendor").addEventListener("click", () => openVendorModal(null));
  $("btn-new-apartment").addEventListener("click", () => openApartmentModal(null));
  $("btn-new-account").addEventListener("click", () => openAccountModal(null));
  $("btn-new-member").addEventListener("click", () => openMemberModal(null));
  $("btn-new-resident").addEventListener("click", () => openMemberModal(null, true));
  $("btn-invite").addEventListener("click", openInviteModal);
  $("btn-new-role").addEventListener("click", () => openRoleModal(null));
  $("filter-toggle").addEventListener("click", () => {
    const open = $("filter-panel").hidden;
    $("filter-panel").hidden = !open;
    $("filter-toggle").setAttribute("aria-expanded", String(open));
    if (open) $("filter-status").focus();
  });

  onSortClick($("task-table"), () => taskSort, renderTaskTable);
  onSortClick($("unit-table"), () => unitSort, renderUnits);
  onSortClick($("invoice-table"), () => invoiceSort, renderInvoices);
  onSortClick($("payment-table"), () => paymentSort, renderBoardPayments);
  onSortClick($("schedule-list"), (table) => scheduleSort(table.dataset.sortTable), renderSchedules);

  ["task-search", "filter-status", "filter-category", "filter-assignee"].forEach((id) =>
    $(id).addEventListener("input", renderTaskTable));

  // ------------------------------------------------------------------
  // Signed out: the homepage, signing in, and the waitlist
  // ------------------------------------------------------------------
  const firstPath = () => decodeURIComponent(location.pathname.replace(/^\/+/, "")).split("/")[0];
  const PUBLIC_PATHS = ["login", "request", "home"];
  async function post(path, body) {
    const resp = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || "That did not work. Try again.");
    return data;
  }
  function formMsg(id, text, isErr) {
    const el = $(id);
    el.textContent = text || "";
    el.hidden = !text;
    el.classList.toggle("err", !!isErr);
  }
  // ---------------- bot check ----------------
  // Cloudflare Turnstile on Sign in and Request access, once its keys are
  // set (functions/_turnstile.js). /auth/me names the site key to a signed
  // out page. The check shows only when Cloudflare wants something from the
  // person, and each answer is good for one send.
  let TURNSTILE = null, tsScript = null;
  const tsWidgets = {};
  function loadTurnstile() {
    if (!tsScript) {
      tsScript = new Promise((resolve, reject) => {
        const el = document.createElement("script");
        el.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        el.async = true;
        el.onload = resolve;
        el.onerror = reject;
        document.head.appendChild(el);
      });
    }
    return tsScript;
  }
  async function showTurnstile(box, action) {
    if (!TURNSTILE || tsWidgets[box] !== undefined) return;
    try { await loadTurnstile(); } catch (e) { return; }
    tsWidgets[box] = window.turnstile.render("#" + box, { sitekey: TURNSTILE, action, appearance: "interaction-only", theme: "light" });
  }
  // The form's answer, waiting up to ten seconds for one. Null while the
  // check is off. An empty answer is refused by the server with its reason.
  async function turnstileAnswer(box) {
    if (!TURNSTILE) return null;
    for (let i = 0; i < 40; i++) {
      const id = tsWidgets[box];
      const answer = id !== undefined && window.turnstile ? window.turnstile.getResponse(id) : "";
      if (answer) return answer;
      await new Promise((r) => setTimeout(r, 250));
    }
    return "";
  }
  function resetTurnstile(box) {
    if (tsWidgets[box] !== undefined && window.turnstile) window.turnstile.reset(tsWidgets[box]);
  }

  // The link in a sign-in email carries a one time token. start() takes
  // it out of the address at once. Signed out, it is used only when the
  // button is pressed, since mail scanners open links and are never signed
  // in. Signed in, it is used at once: that is someone opening the link
  // that finishes changing their email. linkMsg is what to tell them.
  let linkToken = null;
  let linkMsg = null;
  function takeLinkToken() {
    const hash = new URLSearchParams(location.search).get("token_hash");
    if (!hash) return;
    linkToken = hash;
    try { history.replaceState(null, "", "/login"); } catch (e) { /* file:// */ }
  }
  function showPublic(which) {
    document.body.classList.add("signed-out");
    $("public").hidden = false;
    $("pub-home").hidden = which !== "home";
    $("pub-login").hidden = which !== "login";
    $("pub-request").hidden = which !== "request";
    $("pub-to-request").hidden = which !== "login";
    $("pub-signin").hidden = which === "login";
    document.title = (which === "request" ? "Request access | " : which === "login" ? "Sign in | " : "") + PRODUCT;
    doneLoading();
    if (which === "request") { showTurnstile("rq-ts", "request"); $("rq-building").focus(); return; }
    if (which !== "login") return;
    showTurnstile("login-ts", "login");
    loginStep(linkToken ? "link" : "email");
  }
  // Which signed out page an address is. Anything else is a link into the
  // site, which needs the login.
  const publicPage = () => ({ "": "home", home: "home", request: "request" }[firstPath()] || "login");
  function loginStep(step) {
    $("login-email-form").hidden = step !== "email";
    $("login-code-form").hidden = step !== "code";
    $("login-link-form").hidden = step !== "link";
    formMsg("login-msg", "");
    const focus = { email: "login-email", code: "login-code", link: "login-link" }[step];
    $(focus).focus();
  }
  // After signing in, a link from an email lands where it pointed.
  function signedIn() {
    const at = firstPath();
    if (PUBLIC_PATHS.includes(at) || at === "") location.href = "/";
    else location.reload();
  }
  $("login-email-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("login-email").value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { formMsg("login-msg", "Enter your email address.", true); $("login-email").focus(); return; }
    if (demoMode) { formMsg("login-msg", "Demo mode. Nothing is sent."); return; }
    $("login-send").disabled = true;
    try {
      const turnstile = await turnstileAnswer("login-ts");
      try { await post("/auth/start", { email, turnstile }); } finally { resetTurnstile("login-ts"); }
      $("login-sent").textContent = "If " + email + " is on a building, an email is on its way with a sign-in link and a code. Open the link, or enter the code here.";
      $("login-code").value = "";
      loginStep("code");
    } catch (err) { formMsg("login-msg", err.message, true); }
    $("login-send").disabled = false;
  });
  $("login-code-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = $("login-code").value.replace(/\s+/g, "");
    if (!/^\d{6,10}$/.test(code)) { formMsg("login-msg", "Enter the code from the email.", true); $("login-code").focus(); return; }
    $("login-verify").disabled = true;
    try { await post("/auth/verify", { email: $("login-email").value.trim(), code }); signedIn(); return; }
    catch (err) { formMsg("login-msg", err.message, true); $("login-code").focus(); }
    $("login-verify").disabled = false;
  });
  $("login-again").addEventListener("click", () => loginStep("email"));
  $("login-link-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("login-link").disabled = true;
    try { await post("/auth/verify", { token_hash: linkToken }); signedIn(); return; }
    catch (err) { linkToken = null; loginStep("email"); formMsg("login-msg", err.message, true); }
    $("login-link").disabled = false;
  });
  $("request-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const need = [["rq-building", "Enter the building's name or address."], ["rq-name", "Enter your name."]];
    for (const [id, msg] of need) if (!$(id).value.trim()) { formMsg("rq-msg", msg, true); $(id).focus(); return; }
    const email = $("rq-email").value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { formMsg("rq-msg", "Enter your email address.", true); $("rq-email").focus(); return; }
    $("rq-send").disabled = true;
    try {
      if (!demoMode) {
        const turnstile = await turnstileAnswer("rq-ts");
        try {
          await post("/auth/request", { building: $("rq-building").value, address: $("rq-address").value, units: $("rq-units").value || null,
            name: $("rq-name").value, email, note: $("rq-note").value, website: $("rq-website").value, turnstile });
        } finally { resetTurnstile("rq-ts"); }
      }
      $("request-form").reset();
      $("request-form").hidden = true;
      formMsg("rq-msg", "Request received. " + email + " gets an email once the building is approved.");
      $("rq-msg").focus();
    } catch (err) { formMsg("rq-msg", err.message, true); }
    $("rq-send").disabled = false;
  });
  $("rq-msg").tabIndex = -1;
  // Moving between the homepage and Sign in without reloading.
  $("public").addEventListener("click", (e) => {
    const a = e.target.closest("a[data-pub]");
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    try { history.pushState(null, "", a.getAttribute("href")); } catch (err) { /* file:// */ }
    showPublic(a.dataset.pub);
    window.scrollTo(0, 0);
  });
  window.addEventListener("popstate", () => {
    if (document.body.classList.contains("signed-out")) showPublic(publicPage());
  });

  // Signing out ends the session. While Cloudflare Access is still in
  // front of the site, its session ends too.
  async function signOut() {
    if (demoMode) return;
    try { await post("/auth/logout"); } catch (e) { /* the cookies may already be gone */ }
    location.href = SESSION && SESSION.via === "access" ? "/cdn-cgi/access/logout" : "/";
  }
  document.addEventListener("click", (e) => { if (e.target.closest("[data-signout]")) signOut(); });
  // Opening another building reloads the site, so nothing of the last one
  // stays on the page.
  async function openBuilding(id) {
    if (demoMode) { toast("Demo mode has one building."); return; }
    try { await post("/auth/building", { id }); location.href = "/"; }
    catch (e) { fail(e); }
  }

  // ------------------------------------------------------------------
  // Search: one box in the top bar that finds anything in the building
  // ------------------------------------------------------------------
  // Each result opens the record's own address, the same ones the emails
  // link to, so route() does the opening. Passwords are never searched.
  function searchItems() {
    const out = [];
    const add = (type, label, sub, path, more) => out.push({ type, label: String(label || ""), sub: sub || "", path,
      text: [label, sub].concat(more || []).filter(Boolean).join(" ").toLowerCase() });
    S.tasks.forEach((t) => add("Responsibility", t.title, [t.category, isOngoing(t) ? "Ongoing" : t.due_date ? "Due " + fmtDate(t.due_date) : ""].filter(Boolean).join(", "),
      "task/" + t.id, [t.description, t.notes, STATUS_LABEL[t.status]]));
    S.vendors.forEach((v) => add("Vendor", v.name, v.service, "vendor/" + v.id,
      [v.notes, v.website].concat(S.contacts.filter((c) => c.vendor_id === v.id).map((c) => [c.name, c.label, c.email, c.phone].join(" ")))));
    S.accounts.forEach((a) => add("Account", a.name, a.category, "account/" + a.id, [a.account_number, a.username, a.portal_url, a.notes]));
    S.members.forEach((m) => add("Person", m.name, [apartment(m.apartment) ? "Apt " + apartment(m.apartment) : "", m.on_board === false ? "Resident" : ""].filter(Boolean).join(", "),
      "member/" + m.id, [m.email, m.phone]));
    S.roles.forEach((r) => { const m = r.member_id ? memberById(r.member_id) : null; add("Role", r.name, m ? m.name : "Vacant", "role/" + r.id); });
    S.fixtures.forEach((f) => add("Fixture", f.name, [f.category, f.brand].filter(Boolean).join(", "), "fixture/" + f.id, [f.code, f.notes, f.location]));
    S.schedules.forEach((sc) => add("Schedule", sc.name, "", "schedule/" + sc.id, [sc.description]));
    if (billingAvailable && !reader()) {
      S.units.forEach((u) => add("Apartment", unitLabel(u), unitLabel(u) !== u.name ? u.name : "", "apartment/" + u.id));
      S.plans.forEach((p) => add("Recurring charge", p.name, "", "charge/" + p.id));
      S.invoices.forEach((i) => { const u = unitById(i.unit_id); add("Invoice", "Invoice " + i.number, [i.description, u ? unitLabel(u) : ""].filter(Boolean).join(", "), "invoice/" + i.id, [u ? u.name : ""]); });
    }
    searchPages(add);
    return out;
  }
  // The pages are found too, so "vendors" or "waitlist" goes there. Only
  // pages this person can open are offered, read from the menu itself.
  const PAGE_WORDS = { dashboard: ["dashboard", "overview"], tasks: ["to do"], schedules: ["trash", "rotation"],
    billing: ["payments", "invoices", "dues", "charges"], board: ["directory", "residents", "owners", "members"],
    vendors: ["contractors"], apartments: ["units"], general: ["building name", "rename"], accounts: ["passwords", "logins", "portals", "utilities"], fixtures: ["paint", "colors"],
    notifications: ["emails", "reminders"], admin: ["platform"] };
  function searchPages(add) {
    const page = (label, path, sub, more) => add("Page", label, sub, path, more);
    document.querySelectorAll("#tabs .tab").forEach((t) => {
      const g = t.closest(".nav-group");
      if (t.hidden || (g && g.hidden) || (adminOnly() && !t.classList.contains("tab-admin"))) return;
      const name = t.dataset.tab;
      page(t.textContent.trim(), name === "dashboard" ? "" : name === "board" ? "people" : name,
        g ? g.querySelector(".nav-toggle").textContent.trim() : "", PAGE_WORDS[name]);
    });
    const billing = [...document.querySelectorAll('#tabs .tab[data-tab="billing"]')].some((t) => !t.hidden && !t.closest(".nav-group[hidden]"));
    if (billing && !adminOnly()) {
      if (reader()) MINE_TABS.forEach((t) => page(MINE_TAB_LABEL[t], t === "invoices" ? "mine" : "mine/" + t, "Billing"));
      else {
        [["units", "Apartments"], ["invoices", "Invoices"], ["payments", "Payments"], ["plans", "Recurring charges"], ["settings", "Billing settings"]]
          .forEach(([k, l]) => page(l, k === "units" ? "billing" : "billing/" + k, "Billing"));
      }
    }
    if (SESSION && SESSION.superadmin) {
      [["buildings", "Buildings"], ["waitlist", "Waitlist"], ["payments", "Payments"]]
        .forEach(([k, l]) => page(l, k === "buildings" ? "admin" : "admin/" + k, "Admin"));
    }
    if (myId() || demoMode) add("Page", "Your account", "Name, phone and email", null, ["profile", "email", "phone"]);
  }
  function searchFor(query) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const q = words.join(" ");
    const rank = (it) => { const l = it.label.toLowerCase(); return l.startsWith(q) ? 0 : l.includes(q) ? 1 : 2; };
    // A page comes before a record that matches as well.
    return searchItems().filter((it) => words.every((w) => it.text.includes(w)))
      .sort((a, b) => rank(a) - rank(b) || (a.type !== "Page") - (b.type !== "Page") || a.label.localeCompare(b.label)).slice(0, 12);
  }
  let searchHits = [], searchAt = -1;
  function closeSearch() {
    $("search-results").hidden = true;
    $("global-search").setAttribute("aria-expanded", "false");
    $("global-search").removeAttribute("aria-activedescendant");
    searchAt = -1;
  }
  function renderSearch() {
    const q = $("global-search").value.trim();
    if (!q) { closeSearch(); return; }
    searchHits = searchFor(q);
    searchAt = searchHits.length ? 0 : -1;
    $("search-results").innerHTML = searchHits.length
      ? searchHits.map((it, i) => '<div class="search-item' + (i === searchAt ? " is-active" : "") + '" role="option" id="search-hit-' + i +
          '" aria-selected="' + (i === searchAt) + '" data-hit="' + i + '"><span class="search-text"><span class="search-label">' + esc(it.label) +
          "</span>" + (it.sub ? '<span class="search-sub">' + esc(it.sub) + "</span>" : "") + '</span><span class="search-type">' + esc(it.type) + "</span></div>").join("")
      : '<div class="search-none">Nothing found</div>';
    $("search-results").hidden = false;
    $("global-search").setAttribute("aria-expanded", "true");
    if (searchAt >= 0) $("global-search").setAttribute("aria-activedescendant", "search-hit-" + searchAt);
    else $("global-search").removeAttribute("aria-activedescendant");
  }
  function moveSearch(step) {
    if (!searchHits.length) return;
    searchAt = (searchAt + step + searchHits.length) % searchHits.length;
    $("search-results").querySelectorAll(".search-item").forEach((el, i) => {
      el.classList.toggle("is-active", i === searchAt);
      el.setAttribute("aria-selected", String(i === searchAt));
      if (i === searchAt) el.scrollIntoView({ block: "nearest" });
    });
    $("global-search").setAttribute("aria-activedescendant", "search-hit-" + searchAt);
  }
  function openSearchHit(i) {
    const it = searchHits[i];
    if (!it) return;
    $("global-search").value = "";
    closeSearch();
    $("global-search").blur();
    // Your account is a dialog, not an address.
    if (it.path === null) { openMeModal(); return; }
    try { history.pushState(null, "", "/" + it.path + location.search); } catch (e) { /* file:// */ }
    route();
  }
  $("global-search").addEventListener("input", renderSearch);
  $("global-search").addEventListener("focus", renderSearch);
  $("global-search").addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); if ($("search-results").hidden) renderSearch(); else moveSearch(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); moveSearch(-1); }
    else if (e.key === "Enter") { e.preventDefault(); openSearchHit(searchAt); }
    else if (e.key === "Escape" && !$("search-results").hidden) { e.stopPropagation(); closeSearch(); }
  });
  // A press, not a click, so the box does not lose focus first.
  $("search-results").addEventListener("mousedown", (e) => {
    const hit = e.target.closest("[data-hit]");
    if (!hit) return;
    e.preventDefault();
    openSearchHit(Number(hit.dataset.hit));
  });
  document.addEventListener("click", (e) => { if (!$("search-wrap").contains(e.target)) closeSearch(); });
  // "/" jumps to the search box from anywhere that is not a field.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (document.querySelector(".modal-backdrop:not([hidden])") || getComputedStyle($("search-wrap")).display === "none") return;
    e.preventDefault();
    $("global-search").focus();
  });

  // ------------------------------------------------------------------
  // Admin: every building and the waitlist, for a superadmin
  // ------------------------------------------------------------------
  let ADMIN = null;
  const ADMIN_TABS = ["buildings", "waitlist", "payments"];
  let adminTab = "buildings";
  // What the Payments tab shows: grouped by building or by apartment, or
  // each payment, narrowed by building, apartment and year.
  const adminPay = { view: "building", building: "", unit: "", year: "" };
  async function adminCall(path, method, body) {
    const resp = await fetch("/api/admin/" + path, { method: method || "GET",
      headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || "The admin page returned " + resp.status + ".");
    return data;
  }
  function demoAdmin() {
    const pay = (u, building, id) => (p) => ({ id: p.id, created_at: p.created_at, amount_cents: p.amount_cents, fee_cents: p.fee_cents, method: p.method,
      status: p.status, stripe_pi: null, building_id: id, building, unit_id: u.id, apartment: u.apartment, owners: u.name,
      invoice_number: (S.invoices.find((i) => i.id === p.invoice_id) || {}).number || null, description: (S.invoices.find((i) => i.id === p.invoice_id) || {}).description || "" });
    const payments = [];
    S.units.forEach((u) => S.payments.filter((p) => p.unit_id === u.id).forEach((p) => payments.push(pay(u, buildingName(), "demo")(p))));
    payments.push({ id: "demo-p", created_at: new Date().toISOString(), amount_cents: 25000, fee_cents: 0, method: "bank", status: "succeeded", stripe_pi: null,
      building_id: "demo-2", building: "Sample House", unit_id: "demo-u", apartment: "3", owners: "Sample Neighbor", invoice_number: 2001, description: "Sample dues" });
    return {
      buildings: [
        { id: "demo", name: buildingName(), address: "Sample Street", billing: true, paused: false, stripe_connected: true, stripe_name: "Sample Stripe account", people: S.members.length,
          board: S.members.filter((m) => m.on_board !== false).length, responsibilities: S.tasks.length, apartments: S.units.length },
        { id: "demo-2", name: "Sample House", address: null, billing: false, paused: true, people: 3, board: 3, responsibilities: 12, apartments: 0 },
      ],
      requests: [
        { id: "demo-r", building_name: "Sample Court", address: "Brooklyn, NY", units: 8, contact_name: "Sample Person",
          email: "person@example.com", note: "", status: "pending", created_at: new Date().toISOString() },
        { id: "demo-r2", building_name: "Sample Terrace", address: null, units: null, contact_name: "Sample Asker",
          email: "asker@example.com", note: "", status: "declined", created_at: new Date(Date.now() - 864e5 * 20).toISOString(), decided_at: new Date(Date.now() - 864e5 * 19).toISOString() },
      ],
      payments,
    };
  }
  async function loadAdmin() {
    if (!(SESSION && SESSION.superadmin)) return;
    if (demoMode) ADMIN = ADMIN || demoAdmin();
    else {
      try {
        const o = await adminCall("overview");
        ADMIN = Object.assign({ payments: ADMIN ? ADMIN.payments : null }, o);
        if (adminTab === "payments") ADMIN.payments = (await adminCall("payments")).payments;
      } catch (e) { fail(e); return; }
    }
    renderAdmin();
  }
  function setAdminTab(name, focus) {
    adminTab = ADMIN_TABS.includes(name) ? name : "buildings";
    ADMIN_TABS.forEach((t) => {
      const on = t === adminTab;
      $("admin-tab-" + t).setAttribute("aria-selected", String(on));
      $("admin-tab-" + t).tabIndex = on ? 0 : -1;
      $("admin-panel-" + t).hidden = !on;
    });
    if (focus) $("admin-tab-" + adminTab).focus();
  }
  function openAdminTab(name, focus) {
    setAdminTab(name, focus);
    showView("admin");
  }
  $("admin-tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-admin-tab]");
    if (b) openAdminTab(b.dataset.adminTab);
  });
  $("admin-tabs").addEventListener("keydown", (e) => {
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const at = ADMIN_TABS.indexOf(adminTab), n = ADMIN_TABS.length;
    openAdminTab(ADMIN_TABS[e.key === "Home" ? 0 : e.key === "End" ? n - 1 : (at + (e.key === "ArrowRight" ? 1 : -1) + n) % n], true);
  });
  const pillOf = (text, on) => '<span class="badge ' + (on ? "badge-done" : "badge-canceled") + '">' + esc(text) + "</span>";
  const dayOf = (iso) => fmtDate(ymd(new Date(iso)));
  function renderAdmin() {
    if (!ADMIN) return;
    // Everyone who asked to join: those waiting first, then the newest.
    const asked = ADMIN.requests.slice().sort((a, b) => (a.status === "pending" ? 0 : 1) - (b.status === "pending" ? 0 : 1) ||
      String(b.created_at).localeCompare(String(a.created_at)));
    const waiting = asked.filter((r) => r.status === "pending").length;
    $("admin-tab-waitlist").textContent = waiting ? "Waitlist (" + waiting + ")" : "Waitlist";
    $("request-tbody").innerHTML = asked.length ? asked.map((r) =>
      '<tr class="row-plain"><td><div class="t-title">' + esc(r.building_name) + "</div>" +
        (r.address ? '<div class="t-desc">' + esc(r.address) + "</div>" : "") +
        (r.note ? '<div class="t-desc">' + esc(r.note) + "</div>" : "") + "</td>" +
      "<td>" + esc(r.contact_name) + '<div class="t-desc">' + esc(r.email) + "</div></td>" +
      '<td class="t-num">' + (r.units ? esc(r.units) : "") + "</td>" +
      "<td>" + esc(dayOf(r.created_at)) + "</td>" +
      (r.status === "pending"
        ? '<td class="t-actions"><button type="button" class="btn btn-primary" data-admin="approve" data-id="' + esc(r.id) + '">Approve</button> ' +
          '<button type="button" class="btn" data-admin="decline" data-id="' + esc(r.id) + '">Decline</button></td>'
        : "<td>" + pillOf(r.status === "approved" ? "Approved" : "Declined", r.status === "approved") +
          (r.decided_at ? '<div class="t-desc">' + esc(dayOf(r.decided_at)) + "</div>" : "") + "</td>") + "</tr>").join("")
      : '<tr class="row-plain"><td colspan="5" class="muted">Nobody has asked to join yet.</td></tr>';
    const here = SESSION.building ? SESSION.building.id : null;
    $("building-tbody").innerHTML = ADMIN.buildings.map((b) =>
      '<tr class="row-plain"><td><div class="t-title">' + esc(b.name) + (b.id === here ? ' <span class="muted">(open)</span>' : "") + "</div>" +
        (b.address ? '<div class="t-desc">' + esc(b.address) + "</div>" : "") + "</td>" +
      '<td class="t-num">' + esc(b.people) + "</td>" +
      '<td class="t-num">' + esc(b.responsibilities) + "</td>" +
      '<td class="t-num">' + esc(b.apartments) + "</td>" +
      "<td>" + switchBtn("billing", b, b.billing, "On", "Off", "Billing for " + b.name) + "</td>" +
      "<td>" + (b.stripe_connected ? esc(b.stripe_name || "Connected") : b.stripe_legacy ? "Own key" : '<span class="muted">Not connected</span>') +
        (feeText(b) ? '<div class="t-desc">Fee ' + esc(feeText(b)) + "</div>" : "") + "</td>" +
      "<td>" + switchBtn("pause", b, !b.paused, "Active", "Paused", "Active: " + b.name) + "</td>" +
      '<td class="t-actions"><button type="button" class="btn" data-admin="open" data-id="' + esc(b.id) + '">View as admin</button> ' +
        '<button type="button" class="btn" data-admin="fee" data-id="' + esc(b.id) + '">Fee<span class="visually-hidden"> for ' + esc(b.name) + "</span></button></td></tr>").join("");
    renderAdminPayments();
  }

  // Money through the site. "Processed" is what Stripe collected, by bank
  // or card. A payment a board recorded itself never passed through, so it
  // is counted apart.
  const aptOf = (p) => (apartment(p.apartment) ? "Apt " + apartment(p.apartment) : p.owners || "");
  function renderAdminPayments() {
    const all = (ADMIN && ADMIN.payments) || [];
    const fill = (id, first, options, value) => {
      $(id).innerHTML = '<option value="">' + first + "</option>" + options.map(([v, label]) => '<option value="' + esc(v) + '">' + esc(label) + "</option>").join("");
      $(id).value = options.some(([v]) => v === value) ? value : "";
      return $(id).value;
    };
    const uniq = (rows, key, label) => [...new Map(rows.map((p) => [p[key], label(p)])).entries()].filter(([v]) => v)
      .sort((a, b) => String(a[1]).localeCompare(String(b[1]), undefined, { numeric: true }));
    adminPay.building = fill("ap-building", "All buildings", uniq(all, "building_id", (p) => p.building), adminPay.building);
    const inBuilding = all.filter((p) => !adminPay.building || p.building_id === adminPay.building);
    adminPay.unit = fill("ap-unit", "All apartments", uniq(inBuilding, "unit_id", (p) => (adminPay.building ? "" : p.building + ", ") + aptOf(p)), adminPay.unit);
    adminPay.year = fill("ap-year", "All years", [...new Set(all.map((p) => String(p.created_at).slice(0, 4)))].sort().reverse().map((y) => [y, y]), adminPay.year);
    $("ap-view").value = adminPay.view;

    const rows = inBuilding.filter((p) => (!adminPay.unit || p.unit_id === adminPay.unit) && (!adminPay.year || String(p.created_at).slice(0, 4) === adminPay.year));
    const paid = rows.filter((p) => p.status === "succeeded");
    const sum = (list, f) => list.reduce((n, p) => n + (f(p) ? p.amount_cents : 0), 0);
    const through = (p) => p.method === "bank" || p.method === "card";
    const stat = (num, lbl) => '<div class="stat"><div class="lbl">' + esc(lbl) + '</div><div class="num">' + esc(num) + "</div></div>";
    $("admin-pay-stats").innerHTML = stat(fmtCents(sum(paid, through)), "Processed") + stat(fmtCents(sum(paid, (p) => p.method === "bank")), "By bank") +
      stat(fmtCents(sum(paid, (p) => p.method === "card")), "By card") + stat(fmtCents(sum(paid, (p) => p.method === "manual")), "Recorded by the board");

    const th = (label, num) => '<th scope="col"' + (num ? ' class="t-num"' : "") + ">" + label + "</th>";
    const num = (v) => '<td class="t-num">' + esc(v) + "</td>";
    let head, body;
    if (adminPay.view === "payment") {
      head = th("Date") + th("Building") + th("Apartment") + th("For") + th("Method") + th("Amount", true) + th("Status");
      body = rows.map((p) => '<tr class="row-plain"><td class="t-date">' + esc(dayOf(p.created_at)) + "</td><td>" + esc(p.building) + "</td>" +
        "<td>" + esc(aptOf(p)) + (p.owners && aptOf(p) !== p.owners ? '<div class="t-desc">' + esc(p.owners) + "</div>" : "") + "</td>" +
        "<td>" + (p.invoice_number ? "Invoice " + esc(p.invoice_number) : "") + (p.description ? '<div class="t-desc">' + esc(p.description) + "</div>" : "") + "</td>" +
        "<td>" + esc(PAY_METHOD[p.method] || p.method) + "</td>" + num(fmtCents(p.amount_cents)) +
        "<td>" + pillOf(PAYMENT_LABEL[p.status] || p.status, p.status === "succeeded") + "</td></tr>");
    } else {
      // One row per building, or per apartment, of the payments that went through.
      const byUnit = adminPay.view === "unit";
      const groups = new Map();
      paid.forEach((p) => {
        const key = byUnit ? p.unit_id : p.building_id;
        const g = groups.get(key) || { p, count: 0, through: 0, hand: 0 };
        g.count++;
        if (through(p)) g.through += p.amount_cents; else g.hand += p.amount_cents;
        groups.set(key, g);
      });
      head = th("Building") + (byUnit ? th("Apartment") : "") + th("Payments", true) + th("Processed", true) + th("Recorded by the board", true);
      body = [...groups.values()].sort((a, b) => b.through + b.hand - (a.through + a.hand)).map((g) =>
        '<tr class="row-plain" tabindex="0" data-pay-building="' + esc(g.p.building_id) + '"' + (byUnit ? ' data-pay-unit="' + esc(g.p.unit_id) + '"' : "") + ">" +
        '<td><div class="t-title">' + esc(g.p.building) + "</div></td>" +
        (byUnit ? "<td>" + esc(aptOf(g.p)) + (g.p.owners && aptOf(g.p) !== g.p.owners ? '<div class="t-desc">' + esc(g.p.owners) + "</div>" : "") + "</td>" : "") +
        num(g.count) + num(fmtCents(g.through)) + num(fmtCents(g.hand)) + "</tr>");
    }
    $("admin-pay-head").innerHTML = "<tr>" + head + "</tr>";
    $("admin-pay-tbody").innerHTML = body.length ? body.join("")
      : '<tr class="row-plain"><td colspan="7" class="muted">' + (ADMIN && ADMIN.payments ? "No payments." : "Loading") + "</td></tr>";
  }
  [["ap-view", "view"], ["ap-building", "building"], ["ap-unit", "unit"], ["ap-year", "year"]].forEach(([id, key]) =>
    $(id).addEventListener("change", () => {
      adminPay[key] = $(id).value;
      if (key === "building") adminPay.unit = "";
      renderAdminPayments();
    }));
  // A building's row opens its apartments, and an apartment's row its payments.
  function drillPayments(e) {
    const tr = e.target.closest("tr[data-pay-building]");
    if (!tr || (e.type === "keydown" && e.key !== "Enter")) return;
    adminPay.building = tr.dataset.payBuilding;
    adminPay.unit = tr.dataset.payUnit || "";
    adminPay.view = tr.dataset.payUnit ? "payment" : "unit";
    renderAdminPayments();
  }
  $("admin-pay-tbody").addEventListener("click", drillPayments);
  $("admin-pay-tbody").addEventListener("keydown", drillPayments);

  $("view-admin").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-admin]");
    if (!btn || !ADMIN) return;
    const id = btn.dataset.id, what = btn.dataset.admin;
    const b = ADMIN.buildings.find((x) => x.id === id), r = ADMIN.requests.find((x) => x.id === id);
    if (what === "open") { openBuilding(id); return; }
    btn.disabled = true;
    try {
      if (what === "approve" || what === "decline") {
        const approve = what === "approve";
        if (!approve && !confirm("Decline " + r.building_name + "?")) { btn.disabled = false; return; }
        if (demoMode) {
          Object.assign(r, { status: approve ? "approved" : "declined", decided_at: new Date().toISOString() });
          if (approve) ADMIN.buildings.push({ id: uidLocal(), name: r.building_name, address: r.address, billing: false, paused: false, people: 1, board: 1, responsibilities: 0, apartments: 0 });
          toast(approve ? "Approved." : "Declined.");
        } else {
          const out = await adminCall("requests/" + id, "POST", { approve });
          toast(!approve ? "Declined." : out.emailed ? "Approved. " + r.email + " was emailed." : "Approved, but the email to " + r.email + " could not be sent.", approve && !out.emailed);
        }
      } else if (b) {
        if (what === "fee") { openFeeModal(b); btn.disabled = false; return; }
        const patch = what === "billing" ? { billing: !b.billing } : { paused: !b.paused };
        if (patch.paused && !confirm("Pause " + b.name + "? Nobody there can sign in to it, and its emails stop.")) { btn.disabled = false; return; }
        if (demoMode) Object.assign(b, patch);
        else await adminCall("buildings/" + id, "PATCH", patch);
        toast("Saved.");
      }
      if (demoMode) renderAdmin(); else await loadAdmin();
    } catch (err) { fail(err); btn.disabled = false; }
  });
  const uidLocal = () => crypto.randomUUID();
  // An on or off setting as a switch: the state in words, with a check mark
  // on its right and a green outline when on. Evan asked for it on
  // 2026-12-14 in place of buttons that named the opposite state.
  function switchBtn(what, b, on, onText, offText, name) {
    return '<button type="button" class="btn switch' + (on ? " on" : "") + '" role="switch" aria-checked="' + on + '" aria-label="' + esc(name) +
      '" data-admin="' + what + '" data-id="' + esc(b.id) + '">' + esc(on ? onText : offText) +
      (on ? '<svg class="switch-check" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3 8.5l3.2 3.2L13 4.8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>' : "") +
      "</button>";
  }
  // The platform's fee, as "1.5% + $0.25". Empty when there is none.
  function feeText(b) {
    const pct = Number(b.fee_percent || 0), fixed = Number(b.fee_fixed_cents || 0);
    return [pct ? pct + "%" : "", fixed ? fmtCents(fixed) : ""].filter(Boolean).join(" + ");
  }
  let feeBuilding = null;
  function openFeeModal(b) {
    feeBuilding = b;
    $("fee-for").textContent = b.name;
    $("fee-percent").value = Number(b.fee_percent || 0) || "";
    $("fee-fixed").value = Number(b.fee_fixed_cents || 0) ? (Number(b.fee_fixed_cents) / 100).toFixed(2) : "";
    openModal("fee-modal");
    $("fee-percent").focus();
  }
  $("fee-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const b = feeBuilding;
    const patch = { fee_percent: Number($("fee-percent").value || 0), fee_fixed_cents: Math.round(Number($("fee-fixed").value || 0) * 100) };
    if (!(patch.fee_percent >= 0 && patch.fee_percent <= 20) || !(patch.fee_fixed_cents >= 0 && patch.fee_fixed_cents <= 1000)) {
      toast("The fee is a percent from 0 to 20, plus up to $10.", true); return;
    }
    $("fee-save").disabled = true;
    try {
      if (demoMode) Object.assign(b, patch);
      else await adminCall("buildings/" + b.id, "PATCH", patch);
      closeModal("fee-modal");
      toast("Saved.");
      if (demoMode) renderAdmin(); else await loadAdmin();
    } catch (err) { toast(err.message, true); }
    $("fee-save").disabled = false;
  });
  $("btn-new-building").addEventListener("click", () => {
    $("building-form").reset();
    openModal("building-modal");
    $("bf-name").focus();
  });
  $("building-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("bf-name").value.trim(), email = $("bf-member-email").value.trim();
    if (!name) { toast("Enter the building's name.", true); $("bf-name").focus(); return; }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { toast("Enter the first board member's email.", true); $("bf-member-email").focus(); return; }
    $("bf-save").disabled = true;
    try {
      if (demoMode) {
        ADMIN.buildings.push({ id: uidLocal(), name, address: $("bf-address").value.trim() || null, billing: false, paused: false, people: 1, board: 1, responsibilities: 0, apartments: 0 });
        toast("Added.");
        renderAdmin();
      } else {
        const out = await adminCall("buildings", "POST", { name, address: $("bf-address").value, member_name: $("bf-member-name").value, member_email: email });
        toast(out.emailed ? "Added. " + email + " was emailed." : "Added, but the email to " + email + " could not be sent.", !out.emailed);
        await loadAdmin();
      }
      closeModal("building-modal");
    } catch (err) { fail(err); }
    $("bf-save").disabled = false;
  });

  // ------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------
  // The names and links that depend on who is signed in and which building
  // is open.
  function applySession() {
    const name = buildingName();
    document.querySelectorAll("[data-building-name]").forEach((el) => { el.textContent = SESSION && SESSION.building ? name : PRODUCT; });
    document.title = SESSION && SESSION.building ? name + " | " + PRODUCT : PRODUCT;
    const admin = !!(SESSION && SESSION.superadmin);
    document.querySelectorAll(".tab-admin").forEach((t) => { t.hidden = !admin; });
    syncNavGroups();
    document.querySelectorAll(".signout").forEach((a) => { a.hidden = demoMode; });
    // A superadmin inside a building that is not their own is told so.
    const guest = admin && SESSION.building && !(SESSION.buildings || []).some((b) => b.id === SESSION.building.id) && !demoMode;
    $("admin-banner").hidden = !guest;
    if (guest) $("admin-banner").innerHTML = "Viewing <strong>" + esc(name) + '</strong> as its admin. <a href="/admin" data-route>Back to Admin</a>';
    renderUserMenu();
  }
  // Signed in, but with nothing to open.
  function showNone(message) {
    document.body.classList.add("owner-mode");
    VIEWS.forEach((v) => { $("view-" + v).hidden = true; });
    $("view-none").hidden = false;
    $("none-msg").textContent = message;
    doneLoading();
  }

  async function start() {
    $("demo-banner").hidden = !demoMode;
    adoptOldHash();
    if (demoMode) {
      // Demo mode has no login. /home, /login and /request show the signed out pages.
      // "?as=owner" and "?as=resident" show what someone off the board sees.
      const as = new URLSearchParams(location.search).get("as");
      const off = as === "owner" || as === "resident";
      SESSION = { email: "", via: "demo", superadmin: !off, buildings: [],
        building: { id: "demo", name: CFG.BUILDING_NAME || "Sample Building", billing: true, paused: false },
        role: { board: !off, reader: off, owner: as === "owner" } };
      if (PUBLIC_PATHS.includes(firstPath())) { showPublic(publicPage()); return; }
    } else {
      takeLinkToken();
      let resp = null, me = null;
      const whoIsIn = async () => {
        resp = null; me = null;
        try {
          resp = await fetch("/auth/me", { headers: { Accept: "application/json" } });
          me = await resp.json().catch(() => null);
        } catch (e) { /* handled below */ }
      };
      await whoIsIn();
      if (resp && resp.ok && me && linkToken) {
        try {
          const r = await post("/auth/verify", { token_hash: linkToken });
          if (r && r.email) linkMsg = ["Your email is now " + r.email + ".", false];
          await whoIsIn();
        } catch (err) { linkMsg = [err.message, true]; }
        linkToken = null;
      }
      // Nobody is signed in. A link into the site, such as one from an
      // email, asks for the login and keeps its address for afterwards.
      if (resp && resp.status === 401) { TURNSTILE = (me && me.turnstile) || null; showPublic(publicPage()); return; }
      if (!resp || !resp.ok || !me) {
        showNone("The site could not check who is signed in. " + ((me && me.error) || "Try again in a minute."));
        return;
      }
      SESSION = me;
      if (PUBLIC_PATHS.includes(firstPath())) setAddress("");
      if (linkMsg) { const [text, bad] = linkMsg; setTimeout(() => toast(text, bad), 0); }
    }
    applySession();
    const role = SESSION.role || {};
    if (!SESSION.building || (!role.board && !role.reader)) {
      if (SESSION.superadmin) {
        adminOnlyMode = true;
        document.body.classList.add("admin-only");
        showView("admin");
        doneLoading();
        return;
      }
      showNone(role.reason || SESSION.email + " is not on any building. Ask a board member of your building to add this email on the People tab.");
      return;
    }
    billingAvailable = demoMode || !!SESSION.building.billing;
    secretsAvailable = demoMode || !!SESSION.secrets;
    const back = stripeReturn();
    try {
      // The billing function says who this is to billing: the board, or
      // the owner of one apartment. A resident tied to no apartment has
      // no billing, and the proxy would refuse the question.
      if (billingAvailable && !demoMode && (role.board || role.owner)) {
        try { ME = await billingCall("me"); }
        catch (e) { billingError = "Billing is not available. " + e.message; }
      }
      S = await getStore().load();
      S.accounts = S.accounts || [];
      S.roles = S.roles || [];
      S.contacts = S.contacts || [];
      S.settings = Object.assign({}, DEFAULT_SETTINGS, S.settings || {});
      S.schedules = S.schedules || [];
      S.scheduleSlots = S.scheduleSlots || [];
      S.slotRanges = S.slotRanges || [];
      S.slotPeople = S.slotPeople || [];
      S.secrets = S.secrets || [];
      S.fixtures = S.fixtures || [];
      ["units", "plans", "planAmounts", "invoices", "payments"].forEach((k) => { S[k] = S[k] || []; });
      S.billing = S.billing || null;
      syncUnits();
      if (demoMode) {
        // The sample resident is on a schedule, and the sample owner holds
        // a role, so each has something of their own to see.
        const who = role.reader && !role.owner ? S.members.find((m) => m.on_board === false) : S.members[0];
        role.member_id = who.id;
        ME = role.reader && !role.owner ? null : demoMe();
        // As on the real site, the accounts stay with the board.
        if (role.reader) { S.accounts = []; S.secrets = []; S.links = S.links.filter((l) => !l.account_id); }
      }
      await hashEmails();
      renderFilterOptions();
      renderAll();
      setPageTitle(currentView);
      route();
      doneLoading();
      await finishReturn(back);
      // The first time someone opens their building, the tour starts.
      if (!demoMode && !back && SESSION.role && SESSION.role.first && !guideState().toured) startTour();
    } catch (e) {
      doneLoading();
      fail(e);
      renderSettings();
      $("stats").innerHTML = '<div class="stat" style="grid-column:1/-1"><div class="lbl">' +
        "Could not load the data. Make sure the migrations have been applied. See the README. Error: " +
        esc(e.message) + "</div></div>";
    }
  }

  // The page starts with "is-loading" on the body, which hides the menu and
  // every view behind a Loading line until start() knows who this is and
  // has drawn the right page, so an owner never sees the board's tabs and
  // nobody signed out sees the app.
  function doneLoading() { document.body.classList.remove("is-loading"); }

  start();
})();
