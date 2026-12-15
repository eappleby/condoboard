// Self-Managed Building. Stand ins for the database, Stripe and the mailer,
// so the billing function can be tested under Node. See CLAUDE.md, Testing.
const UNIQUE = {
  billing_invoices: ["plan_id", "unit_id", "period"],
  billing_payments: ["stripe_pi", "invoice_id"],
  billing_events: ["id"],
};

// The building every seeded row belongs to. A row with no building_id is
// in it, the way the column's default puts a row in the only building.
export const BUILDING = { id: "00000000-0000-4000-8000-0000000000b1", name: "372 12th", billing: true, paused: false, created_at: "2026-01-01", stripe_legacy: true };
const cell = (row, k) => (k === "building_id" ? row[k] ?? BUILDING.id : row[k]);

function matches(row, f = {}) {
  for (const [k, v] of Object.entries(f.eq || {})) if ((cell(row, k) ?? null) !== (v ?? null)) return false;
  for (const [k, v] of Object.entries(f.in || {})) if (!v.includes(row[k])) return false;
  for (const [k, v] of Object.entries(f.lt || {})) if (!(row[k] < v)) return false;
  for (const [k, v] of Object.entries(f.lte || {})) if (!(row[k] <= v)) return false;
  for (const k of f.isNull || []) if (row[k] != null) return false;
  return true;
}

export function fakeDb(tables, rpcs = {}) {
  let n = 1000;
  const db = {
    tables,
    async select(table, f = {}) {
      let rows = (tables[table] || []).filter((r) => matches(r, f)).map((r) => ({ ...r }));
      if (f.order) {
        const [col, dir] = f.order.split(".");
        rows.sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (dir === "desc" ? -1 : 1));
      }
      return rows;
    },
    async insert(table, rows, opts = {}) {
      const list = Array.isArray(rows) ? rows : [rows];
      const out = [];
      tables[table] = tables[table] || [];
      for (const r of list) {
        const key = UNIQUE[table];
        const dup = key && tables[table].some((x) => key.every((k) => x[k] != null && x[k] === r[k]));
        if (dup) { if (opts.onConflict) continue; throw new Error("duplicate key in " + table); }
        const row = { id: "id" + (++n), created_at: new Date(n).toISOString(), ...r };
        if (table === "billing_invoices") {
          Object.assign(row, { number: n, status: "open", paid_on: null, emailed_at: null, autopay_tried_on: null, reminded_on: null, ...r, id: row.id });
        }
        tables[table].push(row);
        out.push({ ...row });
      }
      return out;
    },
    async update(table, patch, f) {
      if (!f || !Object.keys(f).length) throw new Error("update without filter");
      const out = [];
      for (const r of tables[table] || []) if (matches(r, f)) { Object.assign(r, patch); out.push({ ...r }); }
      return out;
    },
    async rpc(fn, args) {
      if (!rpcs[fn]) throw new Error("no rpc " + fn);
      return rpcs[fn](args, db);
    },
  };
  return db;
}

export function fakeStripe() {
  const calls = [];
  const objects = {};
  let n = 0;
  const stripe = async (method, path, params, key) => {
    calls.push({ method, path, params, key });
    if (stripe.fail && stripe.fail(method, path, params)) throw new Error(stripe.failMessage || "Stripe said no");
    if (method === "POST" && path === "customers") return { id: "cus_" + (++n) };
    if (method === "POST" && path === "checkout/sessions") {
      const s = { id: "cs_test_" + (++n), url: "https://checkout.stripe.test/" + n, mode: params.mode, metadata: params.metadata };
      objects[s.id] = s;
      return s;
    }
    if (method === "POST" && path === "payment_intents") {
      if (key && stripe.byKey[key]) return stripe.byKey[key];
      const pi = { id: "pi_" + (++n), status: stripe.nextStatus || "processing", amount: params.amount,
        metadata: Object.fromEntries(Object.entries(params.metadata).map(([k, v]) => [k, String(v)])),
        payment_method: params.payment_method };
      objects[pi.id] = pi;
      if (key) stripe.byKey[key] = pi;
      return pi;
    }
    if (method === "GET" && objects[path.split("/").pop()]) return objects[path.split("/").pop()];
    if (method === "GET" && path.startsWith("payment_methods/")) return { id: path.split("/")[1], us_bank_account: { bank_name: "TEST BANK", last4: "6789" } };
    if (method === "POST" && path.endsWith("/detach")) return {};
    if (method === "GET" && path === "account") return { id: stripe.accountId || "acct_372" };
    throw new Error("fake stripe: unhandled " + method + " " + path);
  };
  stripe.calls = calls;
  stripe.objects = objects;
  stripe.byKey = {};
  return stripe;
}

// The platform's side of Connect. Calls on a connected account land in the
// same fake, with the account recorded on the call.
export function fakeConnect(stripe) {
  const oauthCalls = [];
  const connect = {
    clientId: "ca_test", stateKey: "sk_test_platform", test: true,
    as: (account) => async (method, path, params, key) => {
      if (method === "GET" && path === "account") { calls(stripe).push({ method, path, account }); return { id: account, settings: { dashboard: { display_name: "Acct " + account.slice(5) } } }; }
      const n = stripe.calls.length;
      const out = await stripe(method, path, params, key);
      stripe.calls[n].account = account;
      return out;
    },
    oauth: async (path, params) => {
      oauthCalls.push({ path, params });
      if (connect.oauthFail) throw new Error(connect.oauthFail);
      if (path === "token") return { stripe_user_id: connect.nextAccount || "acct_new", scope: "read_write" };
      return { stripe_user_id: params.stripe_user_id };
    },
  };
  connect.oauthCalls = oauthCalls;
  return connect;
}
const calls = (stripe) => stripe.calls;

export function fakeMail() {
  const sent = [];
  const mail = async (m) => { if (mail.down) return false; sent.push(m); return true; };
  mail.sent = sent;
  return mail;
}

// 372's six apartments, as the migration seeds them.
export function seed() {
  const units = [
    ["u1", "Evan Appleby", "2", 41570], ["u2", "Amanda Lim / Mitch Herrera", "3", 49195],
    ["u3", "Ali Bahrampour", null, 49195], ["u4", "Nancy Capozza", null, 34364],
    ["u5", "Meredith O'Boyle", "4", 48569], ["u6", "Oscar Bastidas / Beatriz Hollensteiner", "5", 38959],
  ];
  const tables = {
    billing_units: units.map(([id, name, apartment], i) => ({ id, name, apartment, position: i,
      stripe_customer_id: null, autopay: false, pm_id: null, pm_label: null, pm_mandate: null })),
    billing_plans: [{ id: "p1", name: "Common charges", frequency: "monthly", first_due: "2027-01-10",
      issue_days_before: 10, ends_on: null, increase_percent: "2.200", next_increase_on: "2027-02-01", active: true }],
    billing_plan_amounts: units.map(([id, , , cents]) => ({ id: "a" + id, plan_id: "p1", unit_id: id, amount_cents: cents })),
    billing_invoices: [], billing_payments: [], billing_events: [],
    buildings: [{ ...BUILDING }],
    billing_settings: [{ id: 1, enabled: true, cards_enabled: true, card_percent: "2.900", card_fixed_cents: 30,
      manager_person_id: "m1", manager_member_id: "m1" }],
    board_members: [
      { id: "m1", name: "Evan Appleby", email: "evan@example.com", on_board: true, billing_unit_id: "u1" },
      { id: "m2", name: "Mitch Herrera", email: "mitch@example.com", on_board: true, billing_unit_id: "u2" },
      { id: "m3", name: "Amanda Lim", email: "amanda@example.com", on_board: true, billing_unit_id: "u2" },
      { id: "m4", name: "Ali Bahrampour", email: "ali@example.com", on_board: false, billing_unit_id: "u3" },
      { id: "m5", name: "No Email", email: null, on_board: false, billing_unit_id: "u4" },
    ],
  };
  const state = { managerNow: "m1", increases: [] };
  const rpcs = {
    smb_whoami: ({ p_email, p_building }, db) => {
      const m = db.tables.board_members.find((x) => x.email && x.email === p_email && (x.building_id ?? BUILDING.id) === p_building);
      if (p_building !== BUILDING.id) return { member_id: m?.id ?? null, name: m?.name ?? null, on_board: !!m?.on_board, unit_id: m?.billing_unit_id ?? null, manager_id: null, is_manager: false, notified_manager_id: null };
      return { member_id: m?.id ?? null, name: m?.name ?? null, on_board: !!m?.on_board, unit_id: m?.billing_unit_id ?? null,
        manager_id: state.managerNow, is_manager: !!m && m.id === state.managerNow,
        notified_manager_id: db.tables.billing_settings[0].manager_member_id };
    },
    billing_claim_manager: (_a, db) => {
      const s = db.tables.billing_settings[0];
      if (s.manager_member_id === state.managerNow) return { changed: false };
      const old = s.manager_member_id;
      s.manager_member_id = state.managerNow;
      return { changed: true, old, new: state.managerNow };
    },
    billing_apply_increases: ({ p_today }, db) => {
      let n = 0;
      for (const p of db.tables.billing_plans.filter((x) => (x.building_id ?? BUILDING.id) === BUILDING.id)) {
        while (p.next_increase_on && p.next_increase_on <= p_today) {
          for (const a of db.tables.billing_plan_amounts) if (a.plan_id === p.id) a.amount_cents = Math.round(a.amount_cents * 1.022);
          p.next_increase_on = String(Number(p.next_increase_on.slice(0, 4)) + 1) + p.next_increase_on.slice(4);
          n++;
        }
      }
      state.increases.push(p_today);
      return n;
    },
  };
  return { tables, rpcs, state };
}

/** A moment at a New York date and hour, in winter. */
export function ny(ymd, hour) { return new Date(`${ymd}T${String(hour + 5).padStart(2, "0")}:00:00Z`); }
