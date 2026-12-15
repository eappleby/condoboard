// Self-Managed Building. Billing, a Supabase Edge Function.
//
// Turns the repeating charges on the Billing tab into invoices, emails them,
// collects payment through Stripe and records what Stripe reports back.
//
// Routes, after /functions/v1/billing:
//
//   /webhook   Stripe calls this. Checked against the webhook signing
//              secret, so nothing else can report a payment.
//   /run       The hourly cron in supabase/reminders-cron.sql calls this.
//              Every step is safe to repeat.
//   the rest   Called by the site through the Cloudflare Pages proxy, which
//              checks the Cloudflare Access login, sends the service key and
//              names the person in x-372-email. A request without the
//              service key is refused.
//
//   /me        what the signed in person may see: their apartment, its
//              invoices and payments
//   /setup     a Stripe page for linking a bank account, which turns
//              autopay on
//   /pay       pays invoices by bank or by card
//   /confirm   called when the person comes back from Stripe, so the page
//              is right without waiting for the webhook
//   /autopay   turns autopay on or off
//   /forget    removes the linked bank account
//   /charge    banking holder only. Debits an apartment's bank now.
//   /send      banking holder only. Emails an invoice now.
//   /preview   board only. The invoice email, without sending it.
//   /connect   banking holder only. The address of Stripe's page for
//              connecting the building's own Stripe account.
//   /connected banking holder only. Finishes that, with the code Stripe
//              sends back.
//   /disconnect  banking holder only. Disconnects the building's account.
//
// Each building's payments go to its own Stripe account, connected to the
// platform's account through Stripe Connect. Charges are made on the
// building's account, so its owners, their banks and its payouts live
// there. A building with stripe_legacy, 372 12th before it connects, still
// uses STRIPE_SECRET_KEY, its own account's key. Any other building can
// take no payment until it connects.
//
// What the hourly run does, on the New York calendar:
//
//   any hour   emails the board when the banking responsibility has a new
//              holder, applies a yearly increase on its date, and makes the
//              invoices that are within their plan's lead time
//   from 9AM   emails new invoices, debits the apartments on autopay for
//              invoices that are due, reminds the owners about an unpaid
//              invoice 1, 3 and 7 days after it was due, and tells the
//              banking holder once about any still unpaid after 7 days
//
// Nothing past the banking email happens while billing is switched off on
// the Billing tab.
//
// Card and bank numbers never reach this function. The person enters them
// on Stripe's own pages.
//
// Secrets:
//   STRIPE_PLATFORM_KEY     the platform account's secret key.
//   STRIPE_CONNECT_CLIENT_ID  ca_..., from the platform's Connect settings.
//   STRIPE_CONNECT_WEBHOOK_SECRET  whsec_..., from the platform's webhook
//                           endpoint for events on connected accounts.
//   STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
//                           372 12th's own account and its webhook, until it
//                           connects. Remove both once it has.
//   CLOUDMAILIN_USERNAME, CLOUDMAILIN_API_KEY, FROM_EMAIL, APP_URL
//                           shared with send-reminders
//
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided automatically.
//
// There are no imports, so the logic can be tested under Node with a
// stand in database, Stripe and mailer. See CLAUDE.md, Testing.

// deno-lint-ignore-file no-explicit-any

export const ZONE = "America/New_York";
/** The hour, New York time, from which emails and autopay go out. */
export const SEND_HOUR = 9;
/** Days after the due date on which an unpaid invoice's owners are reminded. */
export const REMIND_AFTER = [1, 3, 7];
/** Days after the due date at which the banking holder is told it is still unpaid. */
export const ALERT_AFTER = 7;
/** Most invoices in one payment. Stripe caps a metadata value at 500 characters. */
export const MAX_PER_PAYMENT = 10;

const DEFAULT_APP_URL = "https://www.selfmanagedbuilding.com";
const DEFAULT_FROM = "372board@forourschool.org";
const PRODUCT = "Self-Managed Building";
const MONTHS = ["January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"];
const STEP: Record<string, number> = { monthly: 1, quarterly: 3, annual: 12 };

// ---------------------------------------------------------------------------
// Dates and money. Dates are YYYY-MM-DD strings on the New York calendar.
// Money is whole cents.
// ---------------------------------------------------------------------------

export function localParts(now: Date) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false,
  });
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(now)) p[x.type] = x.value;
  return { ymd: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24 };
}
function asDate(ymd: string): Date { return new Date(ymd + "T00:00:00Z"); }
export function addDays(ymd: string, n: number): string {
  const d = asDate(ymd);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** n months on, keeping the day of the month where the month has it. */
export function addMonths(ymd: string, n: number): string {
  const y = Number(ymd.slice(0, 4)), m = Number(ymd.slice(5, 7)), d = Number(ymd.slice(8, 10));
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}
export function dayDiff(a: string, b: string): number {
  return Math.round((asDate(b).getTime() - asDate(a).getTime()) / 864e5);
}
export function prettyDate(s: string): string {
  return `${MONTHS[Number(s.slice(5, 7)) - 1]} ${Number(s.slice(8, 10))}, ${s.slice(0, 4)}`;
}
function monthYear(s: string): string { return `${MONTHS[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}`; }

export function money(cents: number): string {
  const n = Math.abs(Math.round(cents));
  const whole = String(Math.floor(n / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (cents < 0 ? "-$" : "$") + whole + "." + String(n % 100).padStart(2, "0");
}

// A percent such as 2.9 as a whole number of thousandths of a percent, so
// the sums below stay in whole numbers.
function milli(percent: unknown): number { return Math.round(Number(percent || 0) * 1000); }

/**
 * What a card payer is charged so the building receives `cents` after
 * Stripe's fee of percent plus fixedCents. The fee is taken on the total,
 * fee included, which is why this divides and does not multiply.
 */
export function cardTotal(cents: number, percent: unknown, fixedCents: unknown): number {
  const p = milli(percent);
  return Math.ceil((cents + Number(fixedCents || 0)) * 100000 / (100000 - p));
}

/** An amount after one yearly increase, rounded to the cent as Postgres rounds. */
export function increased(cents: number, percent: unknown): number {
  return Math.floor((cents * (100000 + milli(percent)) + 50000) / 100000);
}

export type Plan = {
  id: string; name: string; frequency: string; first_due: string; issue_days_before: number;
  ends_on: string | null; increase_percent: number | string | null; next_increase_on: string | null; active: boolean;
  /** How often the increase repeats, in months. Twelve before 2026-12-03. */
  increase_months?: number | null;
  /** A percent of each amount, or a dollar amount added to each. */
  increase_kind?: "percent" | "amount" | null;
  increase_cents?: number | null;

};

/** Whether a charge increases on its own, by the kind it is set to. */
export function increases(plan: Plan): boolean {
  if (!plan.next_increase_on) return false;
  return plan.increase_kind === "amount" ? plan.increase_cents != null : plan.increase_percent != null;
}

/**
 * The amount for a cycle due on dueDate. An invoice made before the date of
 * an increase but due on or after it already carries the increase. The
 * increase repeats every increase_months, and is a percent or a dollar
 * amount, the same rule as billing_apply_increases() in the database.
 */
export function amountDue(base: number, plan: Plan, dueDate: string): number {
  let cents = base;
  let next = plan.next_increase_on;
  if (!increases(plan) || !next) return cents;
  const months = Math.max(1, Number(plan.increase_months) || 12);
  for (let i = 0; i < 600 && next <= dueDate; i++) {
    cents = plan.increase_kind === "amount" ? cents + Number(plan.increase_cents || 0) : increased(cents, plan.increase_percent);
    next = addMonths(next, months);
  }
  return cents;
}

/**
 * The due dates whose invoices should exist today: every cycle from
 * first_due whose lead time has started and whose due date has not passed.
 * A cycle that was missed entirely is left for the board to bill by hand,
 * so switching billing on late never charges for a month already collected.
 */
export function dueDates(plan: Plan, today: string): string[] {
  const step = STEP[plan.frequency] || 1;
  const out: string[] = [];
  for (let k = 0; k < 2400; k++) {
    const due = addMonths(plan.first_due, k * step);
    if (addDays(due, -Number(plan.issue_days_before || 0)) > today) break;
    if (plan.ends_on && due > plan.ends_on) break;
    if (due >= today) out.push(due);
  }
  return out;
}

/** The next due date on or after today, for showing on the site. */
export function nextDueDate(plan: Plan, today: string): string | null {
  const step = STEP[plan.frequency] || 1;
  for (let k = 0; k < 2400; k++) {
    const due = addMonths(plan.first_due, k * step);
    if (plan.ends_on && due > plan.ends_on) return null;
    if (due >= today) return due;
  }
  return null;
}

export type Upcoming = { plan_id: string; description: string; due_date: string; issue_on: string; amount_cents: number };

/**
 * What the repeating charges will bill one apartment next, before the
 * invoices exist, for the owner's page: the soonest `count` cycles across
 * the active plans with an amount for it, skipping any period already
 * invoiced, voided ones included, since a period is only ever invoiced once.
 */
export function upcomingCharges(plans: Plan[], amounts: any[], invoices: Invoice[], unitId: string, today: string, count = 3): Upcoming[] {
  const out: Upcoming[] = [];
  for (const plan of plans) {
    if (plan.active === false) continue;
    const a = amounts.find((x) => x.plan_id === plan.id && x.unit_id === unitId);
    if (!a || !a.amount_cents) continue;
    const step = STEP[plan.frequency] || 1;
    let found = 0;
    for (let k = 0; k < 2400 && found < count; k++) {
      const due = addMonths(plan.first_due, k * step);
      if (plan.ends_on && due > plan.ends_on) break;
      if (due < today || invoices.some((i) => i.plan_id === plan.id && i.period === due)) continue;
      out.push({ plan_id: plan.id, description: `${plan.name}, ${monthYear(due)}`, due_date: due,
        issue_on: addDays(due, -Number(plan.issue_days_before || 0)), amount_cents: amountDue(a.amount_cents, plan, due) });
      found++;
    }
  }
  return out.sort((x, y) => x.due_date.localeCompare(y.due_date)).slice(0, count);
}

// ---------------------------------------------------------------------------
// The database, through PostgREST. Kept behind a small interface so the
// tests can stand in for it.
// ---------------------------------------------------------------------------

export type Filter = {
  eq?: Record<string, unknown>;
  in?: Record<string, unknown[]>;
  lt?: Record<string, unknown>;
  lte?: Record<string, unknown>;
  isNull?: string[];
  order?: string;
};
export interface Db {
  select(table: string, f?: Filter): Promise<any[]>;
  /** Returns the rows actually inserted, so none for a skipped duplicate. */
  insert(table: string, rows: any | any[], opts?: { onConflict?: string }): Promise<any[]>;
  /** Returns the rows changed. A filter is required. */
  update(table: string, patch: any, f: Filter): Promise<any[]>;
  rpc(fn: string, args?: any): Promise<any>;
}

function lit(v: unknown): string {
  const s = String(v);
  return /^[A-Za-z0-9_.:@+-]+$/.test(s) ? s : '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}
export function toQuery(f: Filter = {}): string {
  const q: string[] = [];
  const add = (k: string, v: string) => q.push(encodeURIComponent(k) + "=" + encodeURIComponent(v));
  for (const [k, v] of Object.entries(f.eq || {})) add(k, v === null ? "is.null" : "eq." + v);
  for (const [k, v] of Object.entries(f.in || {})) add(k, "in.(" + v.map(lit).join(",") + ")");
  for (const [k, v] of Object.entries(f.lt || {})) add(k, "lt." + v);
  for (const [k, v] of Object.entries(f.lte || {})) add(k, "lte." + v);
  for (const k of f.isNull || []) add(k, "is.null");
  if (f.order) add("order", f.order);
  return q.join("&");
}

export function restDb(url: string, key: string, fetchFn: typeof fetch = fetch): Db {
  const base = url.replace(/\/+$/, "") + "/rest/v1/";
  const head = { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" };
  async function call(method: string, path: string, body?: unknown, prefer?: string) {
    const resp = await fetchFn(base + path, {
      method, headers: prefer ? { ...head, Prefer: prefer } : head,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await resp.text();
    const data = text ? JSON.parse(text) : null;
    if (!resp.ok) throw new Error(`Database ${method} ${path.split("?")[0]}: ${data?.message || resp.status}`);
    return data;
  }
  // PostgREST rejects an empty list, and an empty list matches nothing.
  const nothing = (f?: Filter) => Object.values(f?.in || {}).some((v) => !v.length);
  return {
    select: (table, f) => nothing(f) ? Promise.resolve([]) : call("GET", table + "?" + toQuery(f)),
    insert: (table, rows, opts) => call("POST",
      table + (opts?.onConflict ? "?on_conflict=" + encodeURIComponent(opts.onConflict) : ""), rows,
      "return=representation" + (opts?.onConflict ? ",resolution=ignore-duplicates" : "")).then((r) => r || []),
    update: (table, patch, f) => {
      const q = toQuery(f);
      if (!q) throw new Error("An update needs a filter.");
      if (nothing(f)) return Promise.resolve([]);
      return call("PATCH", table + "?" + q, patch, "return=representation").then((r) => r || []);
    },
    rpc: (fn, args) => call("POST", "rpc/" + fn, args || {}),
  };
}

/** One building, as the buildings table has it. */
export type Building = {
  id: string; name: string; billing?: boolean; paused?: boolean;
  /** The building's own Stripe account, acct_..., once connected. Kept after a disconnect. */
  stripe_account?: string | null;
  stripe_connected?: boolean;
  stripe_name?: string | null;
  /** Uses STRIPE_SECRET_KEY until it connects. Only 372 12th. */
  stripe_legacy?: boolean;
  /** The platform's fee on each payment, taken from what the building receives. */
  fee_percent?: number | string | null;
  fee_fixed_cents?: number | null;
};

/** Whether a building can take payments: connected, or 372 12th on its own key. */
export function canCharge(b: Building): boolean {
  return !!((b.stripe_connected && b.stripe_account) || b.stripe_legacy);
}

/** The platform's fee on a payment of `cents`, or 0. Never the whole payment. */
export function platformFee(b: Building, cents: number): number {
  if (!(b.stripe_connected && b.stripe_account)) return 0;
  const fee = Math.round(cents * milli(b.fee_percent) / 100000) + Math.max(0, Math.round(Number(b.fee_fixed_cents || 0)));
  return fee > 0 ? Math.min(fee, cents - 1) : 0;
}

// Stripe's event ids are unique everywhere, so this table has no building.
const NO_BUILDING = new Set(["billing_events", "buildings"]);

/**
 * The same database, narrowed to one building. The service key sees every
 * building's rows, so every read and change names the building here, once,
 * and no query in the billing code can forget it.
 */
export function scopedDb(db: Db, buildingId: string): Db {
  const within = (table: string, f: Filter = {}): Filter =>
    NO_BUILDING.has(table) ? f : { ...f, eq: { ...(f.eq || {}), building_id: buildingId } };
  const stamp = (table: string, rows: any) => NO_BUILDING.has(table) ? rows
    : Array.isArray(rows) ? rows.map((r) => ({ ...r, building_id: buildingId })) : { ...rows, building_id: buildingId };
  return {
    select: (table, f) => db.select(table, within(table, f)),
    insert: (table, rows, opts) => db.insert(table, stamp(table, rows), opts),
    update: (table, patch, f) => db.update(table, patch, within(table, f)),
    rpc: (fn, args) => db.rpc(fn, { ...(args || {}), p_building: buildingId }),
  };
}

// ---------------------------------------------------------------------------
// Stripe, over its REST API.
// ---------------------------------------------------------------------------

/** Nested values as Stripe's form fields, such as a[b][0]=c. */
export function form(obj: any, prefix = ""): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const name = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") out.push(...form(v, name));
    else out.push(encodeURIComponent(name) + "=" + encodeURIComponent(String(v)));
  }
  return out;
}

// Stripe's API version 2026-09-30.endive removed payment_method_types from
// Checkout Sessions, PaymentIntents and SetupIntents. Every call here uses
// allowed_payment_method_types, which only narrows what the Dashboard has
// switched on, so ACH Direct Debit must be on under Payment methods there.
export type Stripe = (method: string, path: string, params?: any, idempotencyKey?: string) => Promise<any>;

/**
 * account makes the call on a connected account, through the Stripe-Account
 * header. base is connect.stripe.com/oauth/ for connecting one.
 */
export function makeStripe(secret: string, fetchFn: typeof fetch = fetch,
  opts: { account?: string; base?: string } = {}): Stripe {
  const root = opts.base || "https://api.stripe.com/v1/";
  return async (method, path, params, idempotencyKey) => {
    // Stripe's own reply to a publishable key does not say which setting is wrong.
    if (secret.startsWith("pk_")) {
      throw new Error("STRIPE_SECRET_KEY holds the publishable key. Set it to the secret key, which starts with sk_.");
    }
    const body = params ? form(params).join("&") : "";
    const get = method === "GET";
    const headers: Record<string, string> = { Authorization: "Bearer " + secret };
    if (!get) headers["Content-Type"] = "application/x-www-form-urlencoded";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    if (opts.account) headers["Stripe-Account"] = opts.account;
    const resp = await fetchFn(root + path + (get && body ? "?" + body : ""),
      { method, headers, body: get ? undefined : body });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      // Connect's OAuth answers { error, error_description }.
      const e: any = new Error(data?.error?.message || data?.error_description || "Stripe returned " + resp.status);
      e.stripe = data?.error || {};
      throw e;
    }
    return data;
  };
}

function hex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Checks a Stripe-Signature header: t is the time, and each v1 is an HMAC
 * SHA-256 of "t.body" under the endpoint's signing secret. A signature
 * older than five minutes is refused, so a captured request cannot be
 * replayed later.
 */
export async function verifyStripeSignature(
  raw: string, header: string, secret: string, nowSeconds: number, tolerance = 300,
): Promise<boolean> {
  if (!secret || !header) return false;
  let t = "";
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
    if (k === "t") t = v;
    else if (k === "v1") v1.push(v);
  }
  if (!/^\d+$/.test(t) || !v1.length) return false;
  if (Math.abs(nowSeconds - Number(t)) > tolerance) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const want = hex(await crypto.subtle.sign("HMAC", key, enc.encode(t + "." + raw)));
  // Compared without stopping at the first difference.
  return v1.some((got) => {
    if (got.length !== want.length) return false;
    let diff = 0;
    for (let i = 0; i < want.length; i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i);
    return diff === 0;
  });
}

// ---------------------------------------------------------------------------
// Emails. The look copies send-reminders: the site's colours, a header with
// the logo and a card with a coloured left edge. Keep the two in step.
// ---------------------------------------------------------------------------

export type Message = { to: string; subject: string; html: string; fromName?: string };
/** The site's address and the building an email is for. A bare address means no building. */
export type Site = { url: string; building: string };
function siteOf(site: string | Site): Site {
  return typeof site === "string" ? { url: site, building: PRODUCT } : site;
}
/** "372 12th <board@example.org>" from a building's name and FROM_EMAIL, which may hold a name of its own. */
export function senderFor(name: string | undefined, from: string): string {
  const address = (String(from).match(/<([^>]+)>/) || [null, String(from)])[1]!.trim();
  const shown = String(name || PRODUCT).replace(/[<>"\r\n]/g, "").trim() || PRODUCT;
  return `${shown} <${address}>`;
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const TONE = {
  red:   { fg: "#b3261e", bg: "#fdeceb", line: "#e8b4b0" },
  amber: { fg: "#8a4b08", bg: "#fdf1e1", line: "#e0bd8c" },
  blue:  { fg: "#16389f", bg: "#e8eefc", line: "#b7c9f2" },
  green: { fg: "#15662f", bg: "#e6f4ea", line: "#a9d5b7" },
};
type ToneName = keyof typeof TONE;

export function escapeHtml(s: unknown): string {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
function firstName(name: string): string { return String(name || "").trim().split(/\s+/)[0] || ""; }

/** A plain text part, for mail clients that do not show HTML. */
export function toPlain(html: string): string {
  return html
    .replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (_m, url, text) => {
      const t = text.replace(/<br\s*\/?>/g, " ").replace(/<[^>]+>/g, "").trim();
      return /\/(billing|mine)$/.test(url) && t ? `${t}: ${url.replace(/&amp;/g, "&")}` : t;
    })
    .replace(/<br\s*\/?>/g, "\n")
    .replace(/<\/(p|div|tr|h2|table)>/g, "\n")
    .replace(/<\/td>/g, "  ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&amp;/g, "&")
    .split("\n").map((l) => l.replace(/[ \t]+/g, " ").trim()).filter(Boolean).join("\n");
}

type Note = {
  site: string | Site;
  /** Top right of the header, a label over a bold line. */
  right: [string, string];
  greeting?: string;
  tone: ToneName;
  title: string;
  pill: string;
  /** Lines under the title. Already escaped. */
  lines: string[];
  /** The words on a button that links to the site. */
  button?: string;
  /**
   * Where the email's links go. "mine" is the reader's own apartment, which
   * is what an owner wants. "billing" is the board's view.
   */
  to?: "mine" | "billing";
};

export function noteHtml(n: Note): string {
  const brand = siteOf(n.site);
  const site = brand.url.replace(/\/$/, "");
  const billing = escapeHtml(site + "/" + (n.to || "mine"));
  const home = escapeHtml(site + "/");
  const c = TONE[n.tone];
  const link = (href: string, inner: string) => `<a href="${href}" style="color:inherit;text-decoration:none">${inner}</a>`;
  const header = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>` +
    `<td width="56" valign="middle">${link(home, `<img src="${escapeHtml(site)}/mute/logo.png" width="48" height="48" alt="${PRODUCT}" style="display:block;border:0;border-radius:11px">`)}</td>` +
    `<td valign="middle" style="font-size:22px;font-weight:800;letter-spacing:-.01em;line-height:1.15;color:#16202b">${link(home, escapeHtml(brand.building))}</td>` +
    `<td valign="middle" align="right" style="font-size:14px;color:#47576a;line-height:1.4">${link(billing, `${escapeHtml(n.right[0])}<br><strong style="color:#16202b;font-size:16px">${escapeHtml(n.right[1])}</strong>`)}</td>` +
    `</tr></table>`;
  const card = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;margin:0 0 12px"><tr>` +
    `<td style="background:#ffffff;border:1px solid #cfd8e3;border-left:6px solid ${c.fg};border-radius:10px;padding:14px 16px">` +
    `<div style="font-weight:bold;font-size:17px;color:#16202b">${link(billing, escapeHtml(n.title))}</div>` +
    `<div style="margin-top:8px"><span style="display:inline-block;background:${c.bg};color:${c.fg};border:1px solid ${c.line};` +
    `border-radius:6px;padding:3px 10px;font-size:13px;font-weight:bold;white-space:nowrap">${escapeHtml(n.pill)}</span></div>` +
    n.lines.map((l) => `<div style="color:#47576a;font-size:15px;line-height:1.5;margin-top:8px">${l}</div>`).join("") +
    (n.button ? `<div style="margin-top:14px"><a href="${billing}" style="display:inline-block;background:#1d4ed8;color:#ffffff;` +
      `font-weight:bold;font-size:16px;text-decoration:none;border-radius:8px;padding:11px 18px">${escapeHtml(n.button)}</a></div>` : "") +
    `</td></tr></table>`;
  return `<div style="background:#f4f6f9;padding:24px 12px;font-family:${FONT};font-size:16px;color:#16202b;line-height:1.5">
<div style="max-width:640px;margin:0 auto">
${header}
<div style="height:20px"></div>
${n.greeting ? `<p style="margin:0 0 12px;color:#16202b;font-size:16px;line-height:1.5">${escapeHtml(n.greeting)}</p>` : ""}
${card}
</div>
</div>`;
}

type Unit = {
  id: string; name: string; apartment: string | null; stripe_customer_id: string | null;
  autopay: boolean; pm_id: string | null; pm_label: string | null; pm_mandate: string | null;
};
type Invoice = {
  id: string; number: number; unit_id: string; plan_id: string | null; period: string | null;
  description: string; amount_cents: number; issued_on: string; due_date: string; status: string;
  paid_on: string | null; emailed_at: string | null; autopay_tried_on: string | null; reminded_on: string | null;
  alerted_on?: string | null;
};
type Person = { id: string; name: string; email: string | null; on_board?: boolean; billing_unit_id?: string | null };

/**
 * The reminder due for an invoice on day, as the number of days late it
 * stands for, or null. Each step in REMIND_AFTER is sent once. A run that
 * missed a step, such as when billing was switched on late, sends the latest
 * one that has come due and none before it, and nothing goes out after the
 * last step.
 */
export function reminderStep(due: string, day: string, remindedOn: string | null): number | null {
  const late = dayDiff(due, day);
  const step = REMIND_AFTER.filter((s) => s <= late).pop();
  if (step === undefined) return null;
  if (remindedOn && remindedOn >= addDays(due, step)) return null;
  return step;
}

/**
 * A linked bank as people say it, such as "Citibank checking x7890": the
 * bank's name in title case, the kind of account and the last four digits.
 */
export function bankLabel(b: { bank_name?: string | null; account_type?: string | null; last4?: string | null }): string {
  const name = String(b.bank_name || "").trim().toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) || "Bank account";
  return [name, b.account_type ? String(b.account_type).toLowerCase() : "", b.last4 ? "x" + b.last4 : ""].filter(Boolean).join(" ");
}

export function unitLabel(u: { name: string; apartment: string | null }): string {
  const apt = String(u.apartment || "").replace(/^\s*apt\.?\s*/i, "").trim();
  return apt ? "Apt " + apt : u.name;
}
function onAutopay(u: Unit): boolean { return !!(u.autopay && u.pm_id); }

function hello(p: Person): string | undefined {
  const f = firstName(p.name);
  return f ? `Hi ${f},` : undefined;
}

export function invoiceEmail(inv: Invoice, unit: Unit, to: Person, site: string | Site): Message {
  const auto = onAutopay(unit);
  return {
    to: to.email!,
    subject: `${inv.description}: ${money(inv.amount_cents)} due ${prettyDate(inv.due_date)}`,
    html: noteHtml({
      site, right: ["Invoice " + inv.number, unitLabel(unit)], greeting: hello(to), tone: "blue",
      title: inv.description, pill: `${money(inv.amount_cents)} due ${prettyDate(inv.due_date)}`,
      lines: [auto
        ? `Autopay will take ${escapeHtml(money(inv.amount_cents))} from ${escapeHtml(unit.pm_label || "your bank account")} on ${escapeHtml(prettyDate(inv.due_date))}.`
        : "Autopay is off for this apartment."],
      button: auto ? undefined : "Pay now",
    }),
  };
}

export function receiptEmail(invs: Invoice[], unit: Unit, to: Person, how: string, site: string | Site): Message {
  const total = invs.reduce((n, i) => n + i.amount_cents, 0);
  return {
    to: to.email!,
    subject: `Payment received: ${money(total)}`,
    html: noteHtml({
      site, right: ["Receipt", unitLabel(unit)], greeting: hello(to), tone: "green",
      title: invs.map((i) => i.description).join(", "), pill: `${money(total)} paid`,
      lines: [escapeHtml(how), ...invs.map((i) => `Invoice ${i.number}, ${escapeHtml(money(i.amount_cents))}`)],
    }),
  };
}

export function failedEmail(invs: Invoice[], unit: Unit, to: Person, reason: string, site: string | Site): Message {
  const total = invs.reduce((n, i) => n + i.amount_cents, 0);
  return {
    to: to.email!,
    subject: `Payment failed: ${money(total)} for ${unitLabel(unit)}`,
    html: noteHtml({
      site, right: ["Payment failed", unitLabel(unit)], greeting: hello(to), tone: "red",
      title: invs.map((i) => i.description).join(", "), pill: `${money(total)} not paid`,
      lines: [escapeHtml(reason || "The bank did not complete the payment."),
        "Autopay will not try these invoices again."],
      button: "Pay now",
    }),
  };
}

export function pastDueEmail(inv: Invoice, unit: Unit, to: Person, today: string, site: string | Site): Message {
  const days = dayDiff(inv.due_date, today);
  return {
    to: to.email!,
    subject: `Past due: ${inv.description}, ${money(inv.amount_cents)}`,
    html: noteHtml({
      site, right: ["Invoice " + inv.number, unitLabel(unit)], greeting: hello(to), tone: "red",
      title: inv.description, pill: `${money(inv.amount_cents)} past due`,
      lines: [`Due ${escapeHtml(prettyDate(inv.due_date))}, ${days} ${days === 1 ? "day" : "days"} ago.`],
      button: "Pay now",
    }),
  };
}

export function autopayOffEmail(unit: Unit, to: Person, site: string | Site): Message {
  return {
    to: to.email!,
    subject: `Autopay is off for ${unitLabel(unit)}`,
    html: noteHtml({
      site, right: ["Autopay", unitLabel(unit)], greeting: hello(to), tone: "amber",
      title: "Autopay is off", pill: "Bank authorization ended",
      lines: ["The bank no longer allows debits from the linked account. Link a bank account again to turn autopay back on."],
      button: "Open billing",
    }),
  };
}

export function managerEmail(to: Person, oldName: string | null, newName: string | null, site: string | Site): Message {
  return {
    to: to.email!,
    subject: newName ? `Billing is now managed by ${newName}` : "Nobody is managing billing",
    html: noteHtml({
      site, to: "billing", right: ["Billing", siteOf(site).building], greeting: hello(to), tone: "amber",
      title: "Billing has a new manager",
      pill: newName ? `Now ${newName}` : "Now unassigned",
      lines: [
        `Before: ${escapeHtml(oldName || "nobody")}.`,
        newName
          ? `${escapeHtml(newName)} is now the only person who can change charges, invoices and billing settings.`
          : "Until someone is chosen, every board member can change charges, invoices and billing settings.",
        "Every board member gets this email whenever that changes.",
      ],
      button: "Open billing",
    }),
  };
}

export function boardAlertEmail(to: Person, title: string, pill: string, lines: string[], site: string | Site): Message {
  return {
    to: to.email!, subject: `${title}: ${pill}`,
    html: noteHtml({ site, to: "billing", right: ["Billing", siteOf(site).building], greeting: hello(to), tone: "red", title, pill,
      lines: lines.map(escapeHtml), button: "Open billing" }),
  };
}

// ---------------------------------------------------------------------------
// The billing logic
// ---------------------------------------------------------------------------

export type Who = {
  email: string; name: string | null; board: boolean; manager: boolean;
  memberId: string | null; unitId: string | null;
};

/** The platform's side of Stripe Connect. */
export type Connect = {
  /** ca_..., the platform's Connect client id. */
  clientId: string;
  /** Stripe calls made on a building's connected account. */
  as: (account: string) => Stripe;
  /** POST connect.stripe.com/oauth/token or /deauthorize, with the platform's key. */
  oauth: (path: "token" | "deauthorize", params: Record<string, string>) => Promise<any>;
  /** Signs the state that goes through Stripe's connect page. */
  stateKey: string;
  /** True with a test key. */
  test: boolean;
};

export type Deps = {
  db: Db;
  /** STRIPE_SECRET_KEY: 372 12th's own account, for a building with stripe_legacy. */
  stripe: Stripe;
  connect?: Connect | null;
  /** Sends one email. False when it could not be sent. */
  mail: (m: Message) => Promise<boolean>;
  appUrl?: string | null;
  now?: () => Date;
  /** True with a test key, so the site links payments to Stripe's test dashboard. */
  stripeTest?: boolean;
};

class UserError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

/** Where a Stripe payment stands, in this app's words. Null means nothing to record yet. */
export function paymentState(pi: any): "succeeded" | "processing" | "failed" | null {
  if (pi.status === "succeeded") return "succeeded";
  if (pi.status === "processing") return "processing";
  if (pi.status === "canceled") return "failed";
  if (pi.status === "requires_payment_method" && pi.last_payment_error) return "failed";
  return null;
}
// A payment row only moves forward. A late "processing" never undoes a
// result, and a result is recorded once, by whichever caller gets there
// first, which is also the caller that sends the email.
const FROM: Record<string, string[]> = {
  processing: ["failed"],
  succeeded: ["processing", "failed"],
  failed: ["processing"],
};

/**
 * Billing for one building. Every read and change goes through a database
 * narrowed to that building, and every email carries its name.
 */
/** The Stripe calls for a building, or null while it cannot take payments. */
export function stripeFor(deps: Deps, b: Building): Stripe | null {
  if (b.stripe_connected && b.stripe_account) return deps.connect ? deps.connect.as(b.stripe_account) : null;
  return b.stripe_legacy ? deps.stripe : null;
}

const NOT_CONNECTED = "Connect the building's Stripe account on Billing, Settings first.";

async function hmacHex(key: string, text: string): Promise<string> {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, enc.encode(text)));
}

export function createBilling(deps: Deps, building: Building) {
  const { mail } = deps;
  const stripe: Stripe = stripeFor(deps, building) || (() => Promise.reject(new UserError(NOT_CONNECTED, 409)));
  const live = !!(building.stripe_connected && building.stripe_account);
  const db = scopedDb(deps.db, building.id);
  const siteUrl = (deps.appUrl || DEFAULT_APP_URL).replace(/\/$/, "");
  const site: Site = { url: siteUrl, building: building.name };
  const clock = deps.now || (() => new Date());
  const today = () => localParts(clock()).ymd;

  async function settings() {
    return (await db.select("billing_settings"))[0] ||
      { enabled: false, cards_enabled: true, card_percent: 2.9, card_fixed_cents: 30 };
  }
  async function unitById(id: string): Promise<Unit | null> {
    return (await db.select("billing_units", { eq: { id } }))[0] || null;
  }
  async function peopleOf(unitId: string): Promise<Person[]> {
    return (await db.select("board_members", { eq: { billing_unit_id: unitId } }))
      .filter((p: Person) => String(p.email || "").trim());
  }
  async function boardPeople(): Promise<Person[]> {
    return (await db.select("board_members", { eq: { on_board: true } }))
      .filter((p: Person) => String(p.email || "").trim());
  }
  async function manager(): Promise<Person | null> {
    const s = await settings();
    if (!s.manager_member_id) return null;
    return (await db.select("board_members", { eq: { id: s.manager_member_id } }))[0] || null;
  }
  async function send(msgs: Message[]): Promise<number> {
    let n = 0;
    for (const m of msgs) if (await mail({ ...m, fromName: building.name }).catch(() => false)) n++;
    return n;
  }
  async function tellManager(title: string, pill: string, lines: string[]) {
    const m = await manager();
    if (m && m.email) await send([boardAlertEmail(m, title, pill, lines, site)]);
  }

  /** What an email may do, worked out the same way as the proxy in functions/_role.js. */
  async function whoFor(email: string, admin: boolean): Promise<Who> {
    const row = (await db.rpc("smb_whoami", { p_email: email })) || {};
    const board = admin || row.on_board === true;
    return {
      email, name: row.name || null, board,
      // While nobody is chosen to manage billing, every board member does,
      // so a new building's board can set it up. Evan's rule, 2026-12-14.
      manager: board && (row.is_manager === true || !row.manager_id),
      memberId: row.member_id || null, unitId: row.unit_id || null,
    };
  }

  // ---------- what the signed in person sees ----------

  async function me(who: Who) {
    const s = await settings();
    const unit = who.unitId ? await unitById(who.unitId) : null;
    const all: Invoice[] = unit ? await db.select("billing_invoices", { eq: { unit_id: unit.id }, order: "due_date.desc" }) : [];
    const invoices = all.filter((i) => i.status !== "void").slice(0, 120);
    const payments = unit
      ? (await db.select("billing_payments", { eq: { unit_id: unit.id }, order: "created_at.desc" })).slice(0, 240)
      : [];
    const plans: Plan[] = unit ? await db.select("billing_plans", { eq: { active: true } }) : [];
    const amounts = plans.length ? await db.select("billing_plan_amounts", { eq: { unit_id: unit!.id } }) : [];
    // The apartment's people and the banking holder, since an owner cannot
    // read the People tab.
    const owners = unit ? await db.select("board_members", { eq: { billing_unit_id: unit.id }, order: "name.asc" }) : [];
    const contact = unit ? await manager() : null;
    const self = who.memberId ? (await db.select("board_members", { eq: { id: who.memberId } }))[0] : null;
    return {
      role: who.board ? "board" : "owner", manager: who.manager, name: who.name, email: who.email, member_id: who.memberId,
      phone: (self && self.phone) || null,
      stripe_test: live && deps.connect ? deps.connect.test : deps.stripeTest !== false,
      stripe: {
        connected: live, legacy: !live && !!building.stripe_legacy, name: live ? building.stripe_name || null : null,
        account: who.board && live ? building.stripe_account : null, available: !!deps.connect,
      },
      enabled: !!s.enabled,
      card: { enabled: !!s.cards_enabled, percent: Number(s.card_percent), fixed_cents: Number(s.card_fixed_cents) },
      unit: unit && {
        id: unit.id, name: unit.name, apartment: unit.apartment,
        autopay: onAutopay(unit), bank: unit.pm_id ? unit.pm_label || "Bank account" : null,
        owners: owners.map((p: any) => ({ id: p.id, name: p.name, email: p.email || null, phone: p.phone || null })),
      },
      upcoming: unit ? upcomingCharges(plans, amounts, all, unit.id, today()) : [],
      contact: contact && { name: contact.name, email: contact.email || null, phone: (contact as any).phone || null },
      invoices: invoices.map((i: Invoice) => ({
        id: i.id, number: i.number, description: i.description, amount_cents: i.amount_cents,
        issued_on: i.issued_on, due_date: i.due_date, status: i.status, paid_on: i.paid_on,
      })),
      payments: payments.map((p: any) => ({
        id: p.id, invoice_id: p.invoice_id, amount_cents: p.amount_cents, fee_cents: p.fee_cents,
        method: p.method, status: p.status, failure: p.failure, created_at: p.created_at, settled_at: p.settled_at,
      })),
    };
  }

  async function myUnit(who: Who): Promise<Unit> {
    const unit = who.unitId ? await unitById(who.unitId) : null;
    if (!unit) throw new UserError("This login is not tied to an apartment.", 403);
    return unit;
  }

  async function customerFor(unit: Unit, email: string): Promise<string> {
    if (unit.stripe_customer_id) return unit.stripe_customer_id;
    const c = await stripe("POST", "customers",
      { name: unit.name, email, description: unitLabel(unit), metadata: { unit_id: unit.id } }, "customer-" + unit.id);
    await db.update("billing_units", { stripe_customer_id: c.id }, { eq: { id: unit.id }, isNull: ["stripe_customer_id"] });
    unit.stripe_customer_id = c.id;
    return c.id;
  }

  // ---------- linking a bank ----------

  // Adding a bank leaves autopay as it was. Setting up autopay links a bank
  // and turns autopay on, recorded as autopay "1" on the setup intent.
  async function setup(who: Who, body: any = {}) {
    const unit = await myUnit(who);
    const customer = await customerFor(unit, who.email);
    const meta = { unit_id: unit.id, autopay: body.autopay ? "1" : "0" };
    const s = await stripe("POST", "checkout/sessions", {
      mode: "setup", customer,
      allowed_payment_method_types: ["us_bank_account"],
      payment_method_options: { us_bank_account: { financial_connections: { permissions: ["payment_method"] } } },
      setup_intent_data: { metadata: meta },
      metadata: meta,
      success_url: siteUrl + "/mine?linked={CHECKOUT_SESSION_ID}",
      cancel_url: siteUrl + "/mine",
    });
    return { url: s.url };
  }

  // Autopay turns on only when the owner asked for it. Adding a bank, or a
  // bank kept from a one time payment, leaves it as it was.
  async function saveBank(unit: Unit, pmId: string, mandate: string | null, autopay: boolean, pm?: any) {
    if (unit.pm_id === pmId) {
      const patch: any = {};
      if (mandate && unit.pm_mandate !== mandate) patch.pm_mandate = mandate;
      if (autopay && !unit.autopay) patch.autopay = true;
      if (Object.keys(patch).length) await db.update("billing_units", patch, { eq: { id: unit.id } });
      return;
    }
    const detail = pm && pm.us_bank_account ? pm : await stripe("GET", "payment_methods/" + pmId);
    const b = detail.us_bank_account || {};
    const label = bankLabel(b);
    const old = unit.pm_id;
    await db.update("billing_units",
      { pm_id: pmId, pm_label: label, pm_mandate: mandate, autopay: autopay || unit.autopay }, { eq: { id: unit.id } });
    // The bank it replaces is forgotten at Stripe too.
    if (old) await stripe("POST", `payment_methods/${old}/detach`).catch(() => {});
  }

  async function syncSetupIntent(si: any) {
    const unitId = si.metadata && si.metadata.unit_id;
    if (!unitId) return { ignored: true };
    if (si.status !== "succeeded" || !si.payment_method) {
      // Entered by hand, so the bank is checked with two small deposits first.
      return { pending: si.status === "requires_action" };
    }
    const unit = await unitById(unitId);
    if (!unit) return { ignored: true };
    const pm = typeof si.payment_method === "object" ? si.payment_method : null;
    // Sessions from before the split carry no autopay value and meant autopay.
    const auto = si.metadata.autopay !== "0";
    await saveBank(unit, pm ? pm.id : si.payment_method, si.mandate ? String(si.mandate.id || si.mandate) : null, auto, pm);
    return { linked: true, autopay: auto || !!unit.autopay };
  }

  // ---------- the signed in person's own details ----------

  /**
   * Changes the signed in person's own name and phone. The email is not
   * changed here, since it is the sign in: Cloudflare Access lets in only
   * the emails on its list, so a board member changes it on the People tab.
   * A new name reaches the apartment through the board_members_sync_units
   * trigger.
   */
  async function saveProfile(who: Who, body: any) {
    if (!who.memberId) throw new UserError("This login is not on the People tab.", 403);
    const name = String(body.name ?? "").trim().replace(/\s+/g, " ");
    const phone = String(body.phone ?? "").trim();
    if (!name) throw new UserError("Enter your name.");
    if (name.length > 120) throw new UserError("That name is too long.");
    if (phone.length > 40) throw new UserError("That phone number is too long.");
    const rows = await db.update("board_members", { name, phone: phone || null }, { eq: { id: who.memberId } });
    if (!rows.length) throw new UserError("This login is not on the People tab.", 403);
    return { name, phone: phone || null };
  }

  async function setAutopay(who: Who, on: boolean) {
    const unit = await myUnit(who);
    if (on && !unit.pm_id) throw new UserError("Link a bank account first.");
    await db.update("billing_units", { autopay: !!on }, { eq: { id: unit.id } });
    return { autopay: !!on };
  }

  async function forget(who: Who) {
    const unit = await myUnit(who);
    if (unit.pm_id) await stripe("POST", `payment_methods/${unit.pm_id}/detach`).catch(() => {});
    await db.update("billing_units",
      { pm_id: null, pm_label: null, pm_mandate: null, autopay: false }, { eq: { id: unit.id } });
    return { ok: true };
  }

  // ---------- paying ----------

  async function recompute(invoiceId: string) {
    const inv: Invoice = (await db.select("billing_invoices", { eq: { id: invoiceId } }))[0];
    if (!inv || inv.status === "void") return;
    const pays = await db.select("billing_payments", { eq: { invoice_id: invoiceId } });
    const next = pays.some((p: any) => p.status === "succeeded") ? "paid"
      : pays.some((p: any) => p.status === "processing") ? "processing" : "open";
    if (next === inv.status) return;
    await db.update("billing_invoices",
      { status: next, paid_on: next === "paid" ? today() : null }, { eq: { id: invoiceId }, in: { status: ["open", "processing", "paid"] } });
  }

  function failureText(pi: any): string {
    const e = pi.last_payment_error || {};
    return String(e.message || (pi.status === "canceled" ? "The payment was canceled." : "The payment failed."));
  }

  /** Records where a Stripe payment stands against the invoices it names. Safe to repeat. */
  async function syncPaymentIntent(pi: any) {
    const ids = String((pi.metadata && pi.metadata.invoices) || "").split(",").filter(Boolean);
    const state = paymentState(pi);
    if (!ids.length || !state) return { ignored: true };
    const method = pi.metadata.method === "card" ? "card" : "bank";
    const fee = Number(pi.metadata.fee_cents || 0);
    const invoices: Invoice[] = (await db.select("billing_invoices", { in: { id: ids }, order: "number.asc" }));
    const moved: Invoice[] = [];
    for (const [i, inv] of invoices.entries()) {
      const fields = {
        status: state,
        failure: state === "failed" ? failureText(pi) : null,
        settled_at: state === "succeeded" ? clock().toISOString() : null,
      };
      let rows = await db.update("billing_payments", fields,
        { eq: { stripe_pi: pi.id, invoice_id: inv.id }, in: { status: FROM[state] } });
      // A failure is only recorded against a payment that was under way.
      // A card declined on Stripe's page is not one: the person is still
      // there and can try again.
      if (!rows.length && state !== "failed" &&
          !(await db.select("billing_payments", { eq: { stripe_pi: pi.id, invoice_id: inv.id } })).length) {
        rows = await db.insert("billing_payments", {
          invoice_id: inv.id, unit_id: inv.unit_id, amount_cents: inv.amount_cents,
          fee_cents: i === 0 ? fee : 0, method, stripe_pi: pi.id, ...fields,
        }, { onConflict: "stripe_pi,invoice_id" });
      }
      if (rows.length) moved.push(inv);
      await recompute(inv.id);
    }
    if (!invoices.length) return { ignored: true };
    const unit = await unitById(invoices[0].unit_id);

    // A bank used on Stripe's payment page is kept for autopay.
    const pmId = pi.payment_method && (pi.payment_method.id || pi.payment_method);
    if (unit && method === "bank" && pmId && state !== "failed" && pi.setup_future_usage) {
      const ch = pi.latest_charge && typeof pi.latest_charge === "object" ? pi.latest_charge : null;
      const mandate = ch?.payment_method_details?.us_bank_account?.mandate || null;
      await saveBank(unit, pmId, mandate, false).catch(() => {});
    }

    if (moved.length && unit && state !== "processing") {
      const people = await peopleOf(unit.id);
      if (state === "succeeded") {
        const how = method === "card" ? `Paid by card, with a card fee of ${money(fee)}.` : "Paid from your bank account.";
        await send(people.map((p) => receiptEmail(moved, unit, p, how, site)));
      } else {
        const why = failureText(pi);
        await send(people.map((p) => failedEmail(moved, unit, p, why, site)));
        await tellManager("Payment failed", unitLabel(unit),
          [moved.map((v) => `Invoice ${v.number}, ${money(v.amount_cents)}`).join(". "), why]);
      }
    }
    return { state, invoices: invoices.length };
  }

  /** Takes invoices from open to processing. Null when any of them was not open. */
  async function claim(ids: string[], patch: any = {}): Promise<Invoice[] | null> {
    const got: Invoice[] = [];
    for (const id of ids) {
      const rows = await db.update("billing_invoices", { status: "processing", ...patch }, { eq: { id, status: "open" } });
      if (!rows.length) { await release(got.map((g) => g.id)); return null; }
      got.push(rows[0]);
    }
    return got;
  }
  async function release(ids: string[]) {
    for (const id of ids) await db.update("billing_invoices", { status: "open" }, { eq: { id, status: "processing" } });
  }

  /** Debits the apartment's linked bank for invoices already claimed. */
  async function debit(unit: Unit, invs: Invoice[], key: string) {
    const total = invs.reduce((n, i) => n + i.amount_cents, 0);
    const pi = await stripe("POST", "payment_intents", {
      amount: total, currency: "usd",
      customer: unit.stripe_customer_id, payment_method: unit.pm_id,
      allowed_payment_method_types: ["us_bank_account"],
      confirm: "true",
      description: invs.map((i) => i.description).join(", ").slice(0, 300),
      metadata: { invoices: invs.map((i) => i.id).join(","), unit_id: unit.id, method: "bank", fee_cents: 0 },
      application_fee_amount: platformFee(building, total) || undefined,
    }, key);
    await syncPaymentIntent(pi);
    // Stripe took the request but the payment is not under way.
    const state = paymentState(pi);
    if (state !== "processing" && state !== "succeeded") {
      await release(invs.map((i) => i.id));
      throw new Error(state === "failed" ? failureText(pi)
        : "The bank needs the account to be confirmed again. Link the bank account again.");
    }
    return pi;
  }

  function lineItems(invs: Invoice[], fee: number) {
    const items: any[] = invs.map((i) => ({
      quantity: 1,
      price_data: { currency: "usd", unit_amount: i.amount_cents, product_data: { name: `${i.description}, invoice ${i.number}` } },
    }));
    if (fee > 0) {
      items.push({ quantity: 1, price_data: { currency: "usd", unit_amount: fee, product_data: { name: "Card fee" } } });
    }
    return items;
  }

  async function openInvoices(unit: Unit, ids: unknown): Promise<Invoice[]> {
    const list = Array.isArray(ids) ? ids.map(String).filter(Boolean) : [];
    if (!list.length) throw new UserError("Choose an invoice to pay.");
    if (list.length > MAX_PER_PAYMENT) throw new UserError(`Pay at most ${MAX_PER_PAYMENT} invoices at once.`);
    const invs: Invoice[] = await db.select("billing_invoices", { in: { id: list }, order: "number.asc" });
    if (invs.length !== new Set(list).size || invs.some((i) => i.unit_id !== unit.id)) {
      throw new UserError("Those invoices are not this apartment's.", 403);
    }
    if (invs.some((i) => i.status !== "open")) throw new UserError("One of those invoices is already paid or being paid.");
    return invs;
  }

  async function pay(who: Who, body: any) {
    const unit = await myUnit(who);
    const invs = await openInvoices(unit, body.invoices);
    const total = invs.reduce((n, i) => n + i.amount_cents, 0);
    const meta = { invoices: invs.map((i) => i.id).join(","), unit_id: unit.id };

    if (body.method === "card") {
      const s = await settings();
      if (!s.cards_enabled) throw new UserError("Card payments are switched off.");
      const fee = cardTotal(total, s.card_percent, s.card_fixed_cents) - total;
      const customer = await customerFor(unit, who.email);
      const session = await stripe("POST", "checkout/sessions", {
        mode: "payment", customer, allowed_payment_method_types: ["card"],
        line_items: lineItems(invs, fee),
        payment_intent_data: { metadata: { ...meta, method: "card", fee_cents: fee },
          application_fee_amount: platformFee(building, total) || undefined },
        metadata: meta,
        success_url: siteUrl + "/mine?paid={CHECKOUT_SESSION_ID}",
        cancel_url: siteUrl + "/mine",
      });
      return { url: session.url };
    }

    if (unit.pm_id) {
      const held = await claim(invs.map((i) => i.id));
      if (!held) throw new UserError("One of those invoices is already paid or being paid.");
      try {
        await debit(unit, held, "pay-" + crypto.randomUUID());
      } catch (e) {
        await release(held.map((i) => i.id));
        throw new UserError("The bank payment could not be started. " + (e as Error).message);
      }
      return { started: true };
    }

    const customer = await customerFor(unit, who.email);
    const session = await stripe("POST", "checkout/sessions", {
      mode: "payment", customer, allowed_payment_method_types: ["us_bank_account"],
      payment_method_options: { us_bank_account: { financial_connections: { permissions: ["payment_method"] } } },
      line_items: lineItems(invs, 0),
      payment_intent_data: { setup_future_usage: "off_session", metadata: { ...meta, method: "bank", fee_cents: 0 },
        application_fee_amount: platformFee(building, total) || undefined },
      metadata: meta,
      success_url: siteUrl + "/mine?paid={CHECKOUT_SESSION_ID}",
      cancel_url: siteUrl + "/mine",
    });
    return { url: session.url };
  }

  async function syncSession(s: any) {
    if (s.mode === "setup" && s.setup_intent) {
      const id = s.setup_intent.id || s.setup_intent;
      return await syncSetupIntent(await stripe("GET", "setup_intents/" + id, { expand: ["payment_method"] }));
    }
    if (s.mode === "payment" && s.payment_intent) {
      const id = s.payment_intent.id || s.payment_intent;
      return await syncPaymentIntent(await stripe("GET", "payment_intents/" + id, { expand: ["latest_charge"] }));
    }
    return { ignored: true };
  }

  /** The person is back from Stripe's page. Bring the records up to date now. */
  async function confirm(who: Who, body: any) {
    const id = String(body.session || "");
    if (!/^cs_[A-Za-z0-9_]+$/.test(id)) throw new UserError("That is not a Stripe session.");
    const s = await stripe("GET", "checkout/sessions/" + id);
    const unitId = s.metadata && s.metadata.unit_id;
    if (!unitId || (unitId !== who.unitId && !who.manager)) throw new UserError("That session is not this apartment's.", 403);
    return await syncSession(s);
  }

  // ---------- banking holder ----------

  async function charge(who: Who, body: any) {
    if (!who.manager) throw new UserError("Only the person responsible for banking can do that.", 403);
    const inv: Invoice = (await db.select("billing_invoices", { eq: { id: String(body.invoice || "") } }))[0];
    if (!inv) throw new UserError("No such invoice.", 404);
    const unit = await unitById(inv.unit_id);
    if (!unit || !unit.pm_id) throw new UserError("That apartment has no linked bank account.");
    const held = await claim([inv.id]);
    if (!held) throw new UserError("That invoice is already paid or being paid.");
    try {
      await debit(unit, held, "charge-" + crypto.randomUUID());
    } catch (e) {
      await release([inv.id]);
      throw new UserError("The bank payment could not be started. " + (e as Error).message);
    }
    return { started: true };
  }

  async function sendInvoice(who: Who, body: any) {
    if (!who.manager) throw new UserError("Only the person responsible for banking can do that.", 403);
    const inv: Invoice = (await db.select("billing_invoices", { eq: { id: String(body.invoice || "") } }))[0];
    if (!inv) throw new UserError("No such invoice.", 404);
    const unit = await unitById(inv.unit_id);
    const people = unit ? await peopleOf(unit.id) : [];
    if (!unit || !people.length) throw new UserError("Nobody with an email is tied to that apartment.");
    // Past its due date the owners get the reminder, not the invoice again.
    const day = today();
    const late = inv.status === "open" && inv.due_date < day;
    const sent = await send(people.map((p) => late ? pastDueEmail(inv, unit, p, day, site) : invoiceEmail(inv, unit, p, site)));
    if (sent) {
      await db.update("billing_invoices", late ? { reminded_on: day, emailed_at: inv.emailed_at || clock().toISOString() }
        : { emailed_at: clock().toISOString() }, { eq: { id: inv.id } });
    }
    return { sent, to: people.map((p) => p.email), reminder: late };
  }

  /** The invoice email, from a real open invoice when there is one, otherwise a sample. */
  async function preview(who: Who) {
    if (!who.board) throw new UserError("Previews need a board login.", 403);
    const open: Invoice[] = await db.select("billing_invoices", { eq: { status: "open" }, order: "due_date.asc" });
    let inv = open[0];
    let note = "";
    let unit: Unit | null = inv ? await unitById(inv.unit_id) : null;
    if (!inv || !unit) {
      unit = (await db.select("billing_units", { order: "position.asc" }))[0] || null;
      const plan: Plan = (await db.select("billing_plans", { eq: { active: true } }))[0];
      const amt = unit && plan
        ? (await db.select("billing_plan_amounts", { eq: { plan_id: plan.id, unit_id: unit.id } }))[0] : null;
      if (!unit || !plan || !amt) return { note: "There is no apartment with a charge to make a sample from.", html: "" };
      const due = nextDueDate(plan, today()) || today();
      inv = {
        id: "sample", number: 0, unit_id: unit.id, plan_id: plan.id, period: due,
        description: `${plan.name}, ${monthYear(due)}`, amount_cents: amountDue(amt.amount_cents, plan, due),
        issued_on: today(), due_date: due, status: "open", paid_on: null, emailed_at: null,
        autopay_tried_on: null, reminded_on: null,
      };
      note = "No invoice is open, so this is a sample of the next one.";
    }
    const people = await peopleOf(unit.id);
    const to = people[0] || { id: "", name: unit.name, email: "nobody, no email is tied to this apartment" };
    const m = invoiceEmail(inv, unit, to, site);
    return { note, to: people.length ? people.map((p) => p.email).join(", ") : to.email, subject: m.subject, html: m.html };
  }

  // ---------- Stripe events ----------

  async function onDispute(d: any) {
    const piId = d.payment_intent && (d.payment_intent.id || d.payment_intent);
    if (!piId) return;
    const rows = await db.update("billing_payments", { status: "disputed", failure: "Disputed at the bank: " + (d.reason || "no reason given") },
      { eq: { stripe_pi: piId }, in: { status: ["processing", "succeeded"] } });
    for (const r of rows) await recompute(r.invoice_id);
    if (rows.length) {
      const unit = await unitById(rows[0].unit_id);
      await tellManager("Payment disputed", unit ? unitLabel(unit) : "an apartment", [
        `${money(rows.reduce((n: number, r: any) => n + r.amount_cents, 0))} was taken back by the bank. The invoices are open again.`,
        "Stripe charges a dispute fee and a bank dispute cannot be contested.",
      ]);
    }
  }
  async function onRefund(ch: any) {
    const piId = ch.payment_intent && (ch.payment_intent.id || ch.payment_intent);
    if (!piId || !ch.refunded) return;
    const rows = await db.update("billing_payments", { status: "refunded" },
      { eq: { stripe_pi: piId }, in: { status: ["processing", "succeeded"] } });
    for (const r of rows) await recompute(r.invoice_id);
  }
  async function onMandate(m: any) {
    if (m.status !== "inactive") return;
    const units: Unit[] = await db.update("billing_units",
      { pm_id: null, pm_label: null, pm_mandate: null, autopay: false }, { eq: { pm_mandate: m.id } });
    for (const u of units) await send((await peopleOf(u.id)).map((p) => autopayOffEmail(u, p, site)));
  }

  /** One verified Stripe event. Handled at most once, and each handler is safe to repeat anyway. */
  async function handleEvent(event: any) {
    if (!event || !event.id || !event.type) throw new UserError("Not a Stripe event.");
    if ((await db.select("billing_events", { eq: { id: event.id } })).length) return { duplicate: true };
    const o = event.data && event.data.object;
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
      case "checkout.session.async_payment_failed":
        await syncSession(o); break;
      case "payment_intent.processing":
      case "payment_intent.succeeded":
      case "payment_intent.payment_failed":
      case "payment_intent.canceled":
        await syncPaymentIntent(await stripe("GET", "payment_intents/" + o.id, { expand: ["latest_charge"] })); break;
      case "setup_intent.succeeded":
        await syncSetupIntent(await stripe("GET", "setup_intents/" + o.id, { expand: ["payment_method"] })); break;
      case "charge.dispute.created": await onDispute(o); break;
      case "charge.refunded": await onRefund(o); break;
      case "mandate.updated": await onMandate(o); break;
      default: return { ignored: event.type };
    }
    await db.insert("billing_events", { id: event.id, type: event.type }, { onConflict: "id" });
    return { handled: event.type };
  }

  // ---------- the hourly run ----------

  async function announceManager() {
    const r = (await db.rpc("billing_claim_manager")) || {};
    // Choosing someone where nobody was is not news to the board. Evan,
    // 2026-12-14. The claim above still records them.
    if (!r.changed || !r.old) return 0;
    const board = await boardPeople();
    const all: Person[] = await db.select("board_members", { in: { id: [r.old, r.new].filter(Boolean) } });
    const nameOf = (id: string | null) => (id && all.find((p) => p.id === id)?.name) || null;
    return await send(board.map((p) => managerEmail(p, nameOf(r.old), nameOf(r.new), site)));
  }

  async function makeInvoices(day: string) {
    const plans: Plan[] = await db.select("billing_plans", { eq: { active: true } });
    if (!plans.length) return 0;
    const amounts = await db.select("billing_plan_amounts");
    let made = 0;
    for (const plan of plans) {
      for (const due of dueDates(plan, day)) {
        const rows = amounts.filter((a: any) => a.plan_id === plan.id).map((a: any) => ({
          unit_id: a.unit_id, plan_id: plan.id, period: due, due_date: due, issued_on: day,
          description: `${plan.name}, ${monthYear(due)}`, amount_cents: amountDue(a.amount_cents, plan, due),
        }));
        if (rows.length) made += (await db.insert("billing_invoices", rows, { onConflict: "plan_id,unit_id,period" })).length;
      }
    }
    return made;
  }

  async function emailNewInvoices(units: Map<string, Unit>) {
    const fresh: Invoice[] = await db.select("billing_invoices", { eq: { status: "open" }, isNull: ["emailed_at"], order: "number.asc" });
    let sent = 0;
    for (const inv of fresh) {
      const unit = units.get(inv.unit_id);
      const people = unit ? await peopleOf(unit.id) : [];
      // Left unsent, and shown that way on the Billing tab, until someone
      // with an email is tied to the apartment.
      if (!unit || !people.length) continue;
      if (await send(people.map((p) => invoiceEmail(inv, unit, p, site)))) {
        await db.update("billing_invoices", { emailed_at: clock().toISOString() }, { eq: { id: inv.id } });
        sent++;
      }
    }
    return sent;
  }

  async function runAutopay(units: Map<string, Unit>, day: string) {
    const due: Invoice[] = await db.select("billing_invoices",
      { eq: { status: "open" }, lte: { due_date: day }, isNull: ["autopay_tried_on"], order: "number.asc" });
    const byUnit = new Map<string, Invoice[]>();
    for (const inv of due) {
      const unit = units.get(inv.unit_id);
      if (!unit || !onAutopay(unit)) continue;
      const list = byUnit.get(unit.id) || [];
      if (list.length < MAX_PER_PAYMENT) list.push(inv);
      byUnit.set(unit.id, list);
    }
    let started = 0;
    for (const [unitId, list] of byUnit) {
      const unit = units.get(unitId)!;
      // One debit per apartment for everything due, since Stripe's bank fee
      // is capped per payment.
      const held = await claim(list.map((i) => i.id), { autopay_tried_on: day });
      if (!held) continue;
      try {
        // The same invoices on the same day are the same payment to Stripe,
        // so a run that is cut short and repeated cannot debit twice.
        await debit(unit, held, "autopay-" + day + "-" + held.map((i) => i.number).join("-"));
        started++;
      } catch (e) {
        await release(held.map((i) => i.id));
        const why = (e as Error).message;
        await send((await peopleOf(unit.id)).map((p) => failedEmail(held, unit, p, why, site)));
        await tellManager("Autopay failed", unitLabel(unit),
          [held.map((v) => `Invoice ${v.number}, ${money(v.amount_cents)}`).join(". "), why]);
      }
    }
    return started;
  }

  async function remindPastDue(units: Map<string, Unit>, day: string) {
    const late: Invoice[] = await db.select("billing_invoices", { eq: { status: "open" }, lt: { due_date: day }, order: "number.asc" });
    let sent = 0;
    for (const inv of late) {
      if (reminderStep(inv.due_date, day, inv.reminded_on) === null) continue;
      const unit = units.get(inv.unit_id);
      const people = unit ? await peopleOf(unit.id) : [];
      if (!unit || !people.length) continue;
      if (await send(people.map((p) => pastDueEmail(inv, unit, p, day, site)))) {
        await db.update("billing_invoices", { reminded_on: day }, { eq: { id: inv.id } });
        sent++;
      }
    }
    return sent;
  }

  /** One email to the banking holder listing what is still unpaid ALERT_AFTER days on. Each invoice once. */
  async function alertManager(units: Map<string, Unit>, day: string) {
    const late: Invoice[] = (await db.select("billing_invoices",
      { eq: { status: "open" }, lte: { due_date: addDays(day, -ALERT_AFTER) }, isNull: ["alerted_on"], order: "due_date.asc" }));
    if (!late.length) return 0;
    const m = await manager();
    if (!m || !m.email) return 0;
    const total = late.reduce((n, i) => n + i.amount_cents, 0);
    const lines = late.map((i) => {
      const u = units.get(i.unit_id);
      return `${u ? unitLabel(u) : "An apartment"}, invoice ${i.number}, ${money(i.amount_cents)}, due ${prettyDate(i.due_date)}`;
    });
    const ok = await send([boardAlertEmail(m, "Payment not received",
      `${money(total)} ${ALERT_AFTER} days late`, lines, site)]);
    if (!ok) return 0;
    for (const i of late) await db.update("billing_invoices", { alerted_on: day }, { eq: { id: i.id } });
    return late.length;
  }

  async function run(opts: { only?: string | null } = {}) {
    const local = localParts(clock());
    const out: Record<string, unknown> = { day: local.ymd, hour: local.hour };
    out.manager_emails = await announceManager();
    if (opts.only === "manager") return out;

    const s = await settings();
    out.enabled = !!s.enabled;
    if (!s.enabled) return out;

    out.increases = await db.rpc("billing_apply_increases", { p_today: local.ymd });
    out.invoices_made = await makeInvoices(local.ymd);
    if (local.hour < SEND_HOUR) return out;

    const units = new Map<string, Unit>((await db.select("billing_units")).map((u: Unit) => [u.id, u]));
    out.invoices_emailed = await emailNewInvoices(units);
    out.autopay_started = await runAutopay(units, local.ymd);
    out.reminders = await remindPastDue(units, local.ymd);
    out.alerted = await alertManager(units, local.ymd);
    return out;
  }

  // ---------- the building's own Stripe account ----------

  // The state Stripe hands back names nothing itself. It is a time and a
  // signature over the time, the building and the person, so a code only
  // finishes a connection started by the same person for the same building
  // within the hour.
  async function connectState(who: Who, at: number): Promise<string> {
    return at + "." + (await hmacHex(deps.connect!.stateKey, `connect.${building.id}.${who.email}.${at}`)).slice(0, 40);
  }
  async function stateOk(who: Who, state: unknown): Promise<boolean> {
    const m = /^(\d{9,12})\.([0-9a-f]{40})$/.exec(String(state || ""));
    if (!m) return false;
    const at = Number(m[1]), now = Math.floor(clock().getTime() / 1000);
    if (now - at > 3600 || at - now > 300) return false;
    return (await connectState(who, at)) === m[0];
  }
  // Only the banking holder on the building's own People tab. The platform
  // admin looking in does not choose where a building's money goes.
  function mustConnect(who: Who): Connect {
    if (!who.manager || !who.memberId) throw new UserError("Only the person responsible for banking can do that.", 403);
    if (!deps.connect) throw new UserError("Stripe Connect is not set up on the billing function. See README.md, Billing.", 503);
    return deps.connect;
  }
  async function tellBoard(title: string, pill: string, lines: string[]) {
    await send((await boardPeople()).map((p) => boardAlertEmail(p, title, pill, lines, site)));
  }

  /** The address of Stripe's page, where the board signs in to its account or opens one. */
  async function connectStart(who: Who) {
    const c = mustConnect(who);
    const q: Record<string, string> = {
      response_type: "code", client_id: c.clientId, scope: "read_write",
      state: await connectState(who, Math.floor(clock().getTime() / 1000)),
      redirect_uri: siteUrl + "/billing",
      "stripe_user[email]": who.email, "stripe_user[country]": "US",
      "stripe_user[business_name]": building.name,
      "stripe_user[product_description]": "Common charges for the apartments of " + building.name,
    };
    return { url: "https://connect.stripe.com/oauth/authorize?" + new URLSearchParams(q).toString() };
  }

  /** Stripe sent the board back with a code. It becomes the building's connected account. */
  async function connectFinish(who: Who, body: any) {
    const c = mustConnect(who);
    if (!(await stateOk(who, body.state))) {
      throw new UserError("That connection was started elsewhere or more than an hour ago. Press Connect Stripe again.");
    }
    const code = String(body.code || "");
    if (!/^[A-Za-z0-9_]{6,200}$/.test(code)) throw new UserError("Stripe did not send a code back.");
    const t = await c.oauth("token", { grant_type: "authorization_code", code });
    const acct = String((t && t.stripe_user_id) || "");
    if (!/^acct_[A-Za-z0-9]+$/.test(acct)) throw new UserError("Stripe did not say which account was connected.", 502);
    const undo = async (msg: string) => {
      await c.oauth("deauthorize", { client_id: c.clientId, stripe_user_id: acct }).catch(() => null);
      throw new UserError(msg);
    };
    const taken = (await deps.db.select("buildings", { eq: { stripe_account: acct } })).find((b: Building) => b.id !== building.id);
    if (taken) await undo("That Stripe account is already connected to " + taken.name + ". Each building needs its own.");
    // Owners' saved banks live in the account they were saved in. A
    // different account would not have them.
    const saved = (await db.select("billing_units")).some((u: Unit) => u.stripe_customer_id);
    let before = building.stripe_account || null;
    if (!before && building.stripe_legacy && saved) before = (await deps.stripe("GET", "account").catch(() => null))?.id || null;
    if (saved && before && before !== acct) {
      await undo("Connect the Stripe account the building already uses" + (building.stripe_name ? ", " + building.stripe_name : "") +
        " (" + before + "). The owners' saved bank accounts are in it.");
    }
    const a = await c.as(acct)("GET", "account").catch(() => null);
    const name = String((a && ((a.settings && a.settings.dashboard && a.settings.dashboard.display_name) ||
      (a.business_profile && a.business_profile.name) || a.email)) || acct).slice(0, 200);
    const patch = { stripe_account: acct, stripe_connected: true, stripe_name: name, stripe_legacy: false,
      stripe_connected_at: clock().toISOString() };
    await deps.db.update("buildings", patch, { eq: { id: building.id } });
    Object.assign(building, patch);
    await tellBoard("Stripe account connected", "Billing",
      [`${who.name || who.email} connected the Stripe account ${name}. ${building.name}'s payments now go to it.`]);
    return { connected: true, name };
  }

  async function disconnect(who: Who) {
    const c = mustConnect(who);
    if (!live) throw new UserError("No Stripe account is connected.");
    await c.oauth("deauthorize", { client_id: c.clientId, stripe_user_id: building.stripe_account! }).catch((e: Error) => {
      // Already disconnected from Stripe's side is the same outcome.
      if (!/not connected|invalid_client/i.test(e.message)) throw new UserError("Stripe would not disconnect it. " + e.message, 502);
    });
    return await onDeauthorized(who.name || who.email);
  }

  /** The account is no longer connected, from here or from Stripe. Safe to repeat. */
  async function onDeauthorized(by?: string) {
    const rows = await deps.db.update("buildings", { stripe_connected: false },
      { eq: { id: building.id, stripe_connected: true } });
    if (rows.length) {
      building.stripe_connected = false;
      await tellBoard("Stripe account disconnected", "Billing", [
        `${by ? by + " disconnected" : "Stripe reports that it disconnected"} the Stripe account ${building.stripe_name || building.stripe_account}. ` +
        `${building.name} can take no payments until a Stripe account is connected again on Billing, Settings.`]);
    }
    return { disconnected: true };
  }

  return {
    whoFor, me, setup, pay, confirm, setAutopay, forget, saveProfile, charge, sendInvoice, preview,
    handleEvent, syncPaymentIntent, syncSetupIntent, run, connectStart, connectFinish, disconnect, onDeauthorized,
  };
}

// ---------------------------------------------------------------------------
// The HTTP handler
// ---------------------------------------------------------------------------

export type Env = {
  /** True when the request carries the service key, which only the proxy and the cron's caller hold. */
  isService: (req: Request) => Promise<boolean>;
  /** 372 12th's own webhook, until it connects. */
  webhookSecret: string;
  /** The platform's webhook for events on connected accounts. */
  connectWebhookSecret?: string;
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export function createHandler(deps: Deps, env: Env) {
  const clock = deps.now || (() => new Date());
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const billingFor = (b: Building) => createBilling(deps, b);
  // Buildings with billing that can take payments, oldest first. The
  // service key reads them all.
  async function billed(): Promise<Building[]> {
    return (await deps.db.select("buildings", { eq: { billing: true }, order: "created_at.asc" }))
      .filter((b: Building) => !b.paused && canCharge(b));
  }

  /**
   * The building a Stripe event belongs to, found from the apartment,
   * payment or bank authorization it names. While one building has
   * billing, an event that names none of them is that building's.
   */
  async function buildingOfEvent(event: any): Promise<Building | null> {
    const all = (await billed()).filter((b) => b.stripe_legacy);
    const o = (event && event.data && event.data.object) || {};
    const byId = (id: unknown) => all.find((b) => b.id === id) || null;
    const unitId = o.metadata && o.metadata.unit_id;
    if (unitId) {
      const u = (await deps.db.select("billing_units", { eq: { id: String(unitId) } }))[0];
      if (u) return byId(u.building_id);
    }
    const pi = o.object === "payment_intent" ? o.id : typeof o.payment_intent === "string" ? o.payment_intent : o.payment_intent && o.payment_intent.id;
    if (pi) {
      const p = (await deps.db.select("billing_payments", { eq: { stripe_pi: String(pi) } }))[0];
      if (p) return byId(p.building_id);
    }
    if (o.object === "mandate" && o.id) {
      const u = (await deps.db.select("billing_units", { eq: { pm_mandate: String(o.id) } }))[0];
      if (u) return byId(u.building_id);
    }
    return all.length === 1 ? all[0] : null;
  }

  return async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const route = url.pathname.replace(/\/+$/, "").split("/").pop() || "";
    try {
      if (route === "webhook") {
        if (req.method !== "POST") return json({ error: "POST only." }, 405);
        const raw = await req.text();
        const sig = req.headers.get("stripe-signature") || "";
        const now = Math.floor(clock().getTime() / 1000);
        const viaConnect = await verifyStripeSignature(raw, sig, env.connectWebhookSecret || "", now);
        const viaOwn = !viaConnect && await verifyStripeSignature(raw, sig, env.webhookSecret, now);
        if (!viaConnect && !viaOwn) {
          return json({ error: "The signature matches neither STRIPE_CONNECT_WEBHOOK_SECRET nor STRIPE_WEBHOOK_SECRET." }, 400);
        }
        const event = JSON.parse(raw);
        // An event on a connected account names the account.
        if (viaConnect) {
          const acct = String(event.account || "");
          const b: Building | undefined = acct ? (await deps.db.select("buildings", { eq: { stripe_account: acct } }))[0] : undefined;
          if (!b) return json({ ignored: "No building has that Stripe account." });
          if (event.type === "account.application.deauthorized") return json(await billingFor(b).onDeauthorized());
          if (!b.billing || b.paused || !b.stripe_connected) return json({ ignored: "Billing is off for " + b.name + "." });
          return json(await billingFor(b).handleEvent(event));
        }
        const building = await buildingOfEvent(event);
        if (!building) return json({ ignored: "No building with billing matches this event." });
        return json(await billingFor(building).handleEvent(event));
      }

      if (route === "run") {
        // One building's trouble must not stop the next one's invoices.
        const runs: Record<string, unknown>[] = [];
        for (const b of await billed()) {
          try {
            runs.push({ building: b.name, ...(await billingFor(b).run({ only: url.searchParams.get("only") })) });
          } catch (e) {
            console.error(e);
            runs.push({ building: b.name, error: (e as Error).message || String(e) });
          }
        }
        return json({ buildings: runs });
      }

      if (!(await env.isService(req))) {
        return json({ error: "Open the site and sign in." }, 401);
      }
      const email = String(req.headers.get("x-smb-email") || req.headers.get("x-372-email") || "").trim().toLowerCase();
      if (!email) return json({ error: "The request does not say who is signed in." }, 401);
      const buildingId = String(req.headers.get("x-smb-building") || "");
      const building: Building | null = UUID.test(buildingId)
        ? (await deps.db.select("buildings", { eq: { id: buildingId } }))[0] || null : null;
      if (!building) return json({ error: "The request does not say which building it is for." }, 400);
      if (!building.billing) return json({ error: "Billing is not switched on for " + building.name + "." }, 403);
      const b = billingFor(building);
      const admin = (req.headers.get("x-smb-admin") || req.headers.get("x-372-admin")) === "1";
      const who = await b.whoFor(email, admin);
      if (!who.board && !who.unitId) return json({ error: "This login is not tied to an apartment." }, 403);

      if (route === "me") return json(await b.me(who));
      if (route === "preview") return json(await b.preview(who));
      if (req.method !== "POST") return json({ error: "POST only." }, 405);
      const body = await req.json().catch(() => ({}));
      switch (route) {
        case "setup": return json(await b.setup(who, body));
        case "pay": return json(await b.pay(who, body));
        case "confirm": return json(await b.confirm(who, body));
        case "autopay": return json(await b.setAutopay(who, !!body.on));
        case "forget": return json(await b.forget(who));
        case "profile": return json(await b.saveProfile(who, body));
        case "charge": return json(await b.charge(who, body));
        case "send": return json(await b.sendInvoice(who, body));
        case "connect": return json(await b.connectStart(who));
        case "connected": return json(await b.connectFinish(who, body));
        case "disconnect": return json(await b.disconnect(who));
      }
      return json({ error: "Not found." }, 404);
    } catch (e) {
      const status = e instanceof UserError ? e.status : 500;
      if (status === 500) console.error(e);
      return json({ error: (e as Error).message || String(e) }, status);
    }
  };
}

if (import.meta.main) {
  // Read off globalThis so the file also loads under Node for the tests.
  const Deno = (globalThis as any).Deno;
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
  const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const mailUser = Deno.env.get("CLOUDMAILIN_USERNAME");
  const mailKey = Deno.env.get("CLOUDMAILIN_API_KEY");
  const from = Deno.env.get("FROM_EMAIL") ?? DEFAULT_FROM;
  const PLATFORM = String(Deno.env.get("STRIPE_PLATFORM_KEY") ?? "");
  const CLIENT_ID = String(Deno.env.get("STRIPE_CONNECT_CLIENT_ID") ?? "");
  const checked = new Map<string, boolean>();

  const handle = createHandler({
    db: restDb(SUPABASE_URL, SERVICE),
    // Without the key every Stripe call fails with a message that says so.
    stripe: (method, path, params, key) => {
      const secret = Deno.env.get("STRIPE_SECRET_KEY");
      if (!secret) return Promise.reject(new Error("STRIPE_SECRET_KEY is not set on the billing function."));
      return makeStripe(secret)(method, path, params, key);
    },
    mail: async (m) => {
      if (!mailUser || !mailKey) { console.error("CLOUDMAILIN_USERNAME and CLOUDMAILIN_API_KEY must both be set"); return false; }
      const resp = await fetch(`https://api.cloudmailin.com/api/v0.1/${encodeURIComponent(mailUser)}/messages`, {
        method: "POST",
        headers: { Authorization: `Bearer ${mailKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: senderFor(m.fromName, from), to: m.to, subject: m.subject, html: m.html, plain: toPlain(m.html) }),
      });
      if (!resp.ok) console.error("CloudMailin refused an email", resp.status, await resp.text().catch(() => ""));
      return resp.ok;
    },
    connect: PLATFORM && CLIENT_ID ? {
      clientId: CLIENT_ID,
      as: (account: string) => makeStripe(PLATFORM, fetch, { account }),
      oauth: (path, params) => makeStripe(PLATFORM, fetch, { base: "https://connect.stripe.com/oauth/" })("POST", path, params),
      stateKey: PLATFORM,
      test: !PLATFORM.startsWith("sk_live_"),
    } : null,
    appUrl: Deno.env.get("APP_URL") ?? null,
    stripeTest: !String(Deno.env.get("STRIPE_SECRET_KEY") ?? "").startsWith("sk_live_"),
  }, {
    webhookSecret: Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "",
    connectWebhookSecret: Deno.env.get("STRIPE_CONNECT_WEBHOOK_SECRET") ?? "",
    // This function is deployed without the gateway's JWT check, because
    // Stripe cannot send one. So the service key is checked here: either it
    // is the key this function was given, or it reads the buildings table,
    // which no other key can.
    isService: async (req) => {
      const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      if (!bearer) return false;
      if (bearer === SERVICE) return true;
      if (checked.has(bearer)) return checked.get(bearer)!;
      let ok = false;
      try {
        const r = await fetch(SUPABASE_URL + "/rest/v1/buildings?select=id&limit=1",
          { headers: { apikey: bearer, Authorization: `Bearer ${bearer}` } });
        const rows = r.ok ? await r.json() : [];
        ok = Array.isArray(rows) && rows.length > 0;
      } catch { ok = false; }
      if (checked.size > 50) checked.clear();
      checked.set(bearer, ok);
      return ok;
    },
  });
  Deno.serve(handle);
}
