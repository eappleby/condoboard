import assert from "node:assert/strict";
import { test } from "node:test";
import crypto from "node:crypto";
import * as B from "../supabase/functions/billing/index.ts";
import { fakeDb, fakeStripe, fakeConnect, fakeMail, seed, ny, BUILDING } from "./fakes.mjs";

function world(at) {
  const s = seed();
  const db = fakeDb(s.tables, s.rpcs);
  const stripe = fakeStripe();
  const mail = fakeMail();
  const clock = { at };
  const connect = fakeConnect(stripe);
  const deps = { db, stripe, connect, mail, appUrl: "https://site.test", now: () => clock.at };
  return { ...s, db, stripe, connect, mail, clock, deps, b: B.createBilling(deps, BUILDING) };
}
const stripeFee = (total) => Math.round(total * 0.029) + 30;

test("card total leaves the building whole", () => {
  assert.equal(B.cardTotal(41570, 2.9, 30), 42843);
  for (let cents = 1; cents <= 300000; cents += 37) {
    const total = B.cardTotal(cents, "2.900", 30);
    assert.ok(total - stripeFee(total) >= cents, "short at " + cents);
    assert.ok(total - stripeFee(total) <= cents + 1, "more than a cent over at " + cents);
  }
});

test("yearly increase matches the database rounding", () => {
  assert.deepEqual([41570, 49195, 34364, 48569, 38959].map((c) => B.increased(c, "2.200")), [42485, 50277, 35120, 49638, 39816]);
  const plan = { first_due: "2027-01-10", frequency: "monthly", issue_days_before: 10, increase_percent: "2.200", next_increase_on: "2027-02-01", ends_on: null };
  assert.equal(B.amountDue(41570, plan, "2027-01-10"), 41570);
  assert.equal(B.amountDue(41570, plan, "2027-02-10"), 42485);
  assert.equal(B.amountDue(41570, plan, "2028-02-10"), B.increased(42485, 2.2));
  assert.equal(B.amountDue(41570, { ...plan, increase_percent: null }, "2030-01-01"), 41570);
});

test("due dates and month arithmetic", () => {
  assert.equal(B.addMonths("2027-01-31", 1), "2027-02-28");
  assert.equal(B.addMonths("2027-12-10", 1), "2028-01-10");
  const plan = { first_due: "2027-01-10", frequency: "monthly", issue_days_before: 10, ends_on: null };
  assert.deepEqual(B.dueDates(plan, "2026-12-30"), []);
  assert.deepEqual(B.dueDates(plan, "2026-12-31"), ["2027-01-10"]);
  assert.deepEqual(B.dueDates(plan, "2027-01-10"), ["2027-01-10"]);
  assert.deepEqual(B.dueDates(plan, "2027-01-11"), []);          // a missed cycle is not billed late
  assert.deepEqual(B.dueDates(plan, "2027-01-31"), ["2027-02-10"]);
  assert.deepEqual(B.dueDates({ ...plan, ends_on: "2027-01-31" }, "2027-01-31"), []);
  assert.deepEqual(B.dueDates({ ...plan, frequency: "quarterly" }, "2027-04-01"), ["2027-04-10"]);
  assert.equal(B.nextDueDate(plan, "2027-01-11"), "2027-02-10");
  assert.equal(B.money(261852), "$2,618.52");
  assert.equal(B.money(5), "$0.05");
});

test("an increase can repeat every few months and add dollars instead of a percent", () => {
  const plan = { first_due: "2027-01-10", frequency: "monthly", issue_days_before: 10, ends_on: null,
    increase_percent: null, increase_kind: "amount", increase_cents: 1000, increase_months: 6, next_increase_on: "2027-02-01" };
  assert.equal(B.amountDue(41570, plan, "2027-01-10"), 41570);
  assert.equal(B.amountDue(41570, plan, "2027-02-10"), 42570);
  assert.equal(B.amountDue(41570, plan, "2027-08-10"), 43570, "again six months on");
  assert.equal(B.amountDue(41570, { ...plan, increase_cents: null }, "2030-01-01"), 41570, "no amount, no increase");
  const pct = { ...plan, increase_kind: "percent", increase_percent: "2.200", increase_cents: null, increase_months: 3 };
  assert.equal(B.amountDue(41570, pct, "2027-05-10"), B.increased(B.increased(41570, 2.2), 2.2));
  assert.equal(B.amountDue(41570, { ...pct, increase_months: null }, "2027-05-10"), B.increased(41570, 2.2), "twelve months when unset");
});

test("upcoming charges skip what is invoiced and carry the increase", () => {
  const plans = [{ id: "p1", name: "Common charges", frequency: "monthly", first_due: "2027-01-10", issue_days_before: 10,
    ends_on: null, increase_percent: "2.200", next_increase_on: "2027-02-01", active: true }];
  const amounts = [{ plan_id: "p1", unit_id: "u1", amount_cents: 41570 }];
  const up = B.upcomingCharges(plans, amounts, [], "u1", "2026-12-02");
  assert.deepEqual(up.map((u) => [u.description, u.due_date, u.issue_on, u.amount_cents]), [
    ["Common charges, January 2027", "2027-01-10", "2026-12-31", 41570],
    ["Common charges, February 2027", "2027-02-10", "2027-01-31", 42485],
    ["Common charges, March 2027", "2027-03-10", "2027-02-28", 42485],
  ]);
  const billed = [{ plan_id: "p1", period: "2027-01-10", status: "void" }];
  assert.equal(B.upcomingCharges(plans, amounts, billed, "u1", "2026-12-02")[0].due_date, "2027-02-10");
  assert.deepEqual(B.upcomingCharges(plans, amounts, [], "u2", "2026-12-02"), []);
  assert.deepEqual(B.upcomingCharges([{ ...plans[0], active: false }], amounts, [], "u1", "2026-12-02"), []);
  assert.equal(B.upcomingCharges([{ ...plans[0], ends_on: "2027-01-31" }], amounts, [], "u1", "2026-12-02").length, 1);
});

test("a bank reads as its name, kind and last four", () => {
  assert.equal(B.bankLabel({ bank_name: "CITIBANK NA", account_type: "checking", last4: "7890" }), "Citibank Na checking x7890");
  assert.equal(B.bankLabel({ bank_name: "STRIPE TEST BANK", account_type: "savings", last4: "6789" }), "Stripe Test Bank savings x6789");
  assert.equal(B.bankLabel({}), "Bank account");
});

test("emailing a past due invoice sends the reminder and records it", async () => {
  const w = world(ny("2027-01-25", 10));
  addInvoice(w, "i9", "u3", 49195);
  const r = await w.b.sendInvoice({ manager: true }, { invoice: "i9" });
  assert.equal(r.reminder, true);
  assert.match(w.mail.sent.at(-1).subject, /past due|Past due|late/i);
  assert.equal(w.tables.billing_invoices.find((i) => i.id === "i9").reminded_on, "2027-01-25");
});

test("form fields and queries", () => {
  assert.deepEqual(B.form({ a: 1, b: { c: ["x", "y"], d: { e: "f g" } }, n: null }),
    ["a=1", "b%5Bc%5D%5B0%5D=x", "b%5Bc%5D%5B1%5D=y", "b%5Bd%5D%5Be%5D=f%20g"]);
  assert.equal(B.toQuery({ eq: { id: "x", status: "open" }, in: { id: ["a", "b c"] }, lte: { due_date: "2027-01-10" }, isNull: ["emailed_at"], order: "number.asc" }),
    "id=eq.x&status=eq.open&id=in.(a%2C%22b%20c%22)&due_date=lte.2027-01-10&emailed_at=is.null&order=number.asc");
});

async function sign(body, secret, t) {
  return `t=${t},v1=${crypto.createHmac("sha256", secret).update(t + "." + body).digest("hex")},v0=junk`;
}
test("webhook signature", async () => {
  const body = '{"id":"evt_1"}', now = 1800000000;
  const good = await sign(body, "whsec_a", now);
  assert.equal(await B.verifyStripeSignature(body, good, "whsec_a", now), true);
  assert.equal(await B.verifyStripeSignature(body, good, "whsec_b", now), false);
  assert.equal(await B.verifyStripeSignature(body + " ", good, "whsec_a", now), false);
  assert.equal(await B.verifyStripeSignature(body, good, "whsec_a", now + 301), false);
  assert.equal(await B.verifyStripeSignature(body, "v1=abc", "whsec_a", now), false);
  assert.equal(await B.verifyStripeSignature(body, good, "", now), false);
});

test("the run does nothing while billing is off", async () => {
  const w = world(ny("2026-12-31", 10));
  w.tables.billing_settings[0].enabled = false;
  const out = await w.b.run();
  assert.equal(out.enabled, false);
  assert.equal(w.tables.billing_invoices.length, 0);
  assert.equal(w.mail.sent.length, 0);
});

test("invoices are made once, emailed from 9AM, and never twice", async () => {
  const w = world(ny("2026-12-30", 10));
  await w.b.run();
  assert.equal(w.tables.billing_invoices.length, 0);

  w.clock.at = ny("2026-12-31", 8);
  let out = await w.b.run();
  assert.equal(out.invoices_made, 6);
  assert.equal(w.mail.sent.length, 0, "nothing before 9AM");
  assert.deepEqual(w.tables.billing_invoices.map((i) => i.amount_cents).sort(), [34364, 38959, 41570, 48569, 49195, 49195]);
  assert.ok(w.tables.billing_invoices.every((i) => i.due_date === "2027-01-10" && i.description === "Common charges, January 2027"));

  w.clock.at = ny("2026-12-31", 9);
  out = await w.b.run();
  assert.equal(out.invoices_made, 0);
  // Evan, Mitch, Amanda and Ali have emails. Nancy's person has none, and nobody is tied to the last two.
  assert.deepEqual(w.mail.sent.map((m) => m.to).sort(), ["ali@example.com", "amanda@example.com", "evan@example.com", "mitch@example.com"]);
  assert.equal(out.invoices_emailed, 3);
  assert.match(w.mail.sent[0].subject, /Common charges, January 2027: \$415\.70 due January 10, 2027/);
  assert.match(w.mail.sent[0].html, /Autopay is off/);
  assert.equal(w.tables.billing_invoices.filter((i) => i.emailed_at).length, 3);

  w.clock.at = ny("2026-12-31", 10);
  out = await w.b.run();
  assert.equal(out.invoices_emailed, 0);
  assert.equal(w.mail.sent.length, 4);
  assert.equal(w.stripe.calls.length, 0, "nothing is charged before the due date");
});

test("an email that could not be sent is tried again", async () => {
  const w = world(ny("2026-12-31", 9));
  w.mail.down = true;
  await w.b.run();
  assert.equal(w.tables.billing_invoices.filter((i) => i.emailed_at).length, 0);
  w.mail.down = false;
  w.clock.at = ny("2026-12-31", 10);
  await w.b.run();
  assert.equal(w.tables.billing_invoices.filter((i) => i.emailed_at).length, 3);
});

test("autopay debits once on the due date and the webhook settles it", async () => {
  const w = world(ny("2026-12-31", 9));
  Object.assign(w.tables.billing_units[0], { autopay: true, pm_id: "pm_evan", pm_label: "TEST BANK ending 6789", stripe_customer_id: "cus_evan" });
  await w.b.run();
  const evanMail = w.mail.sent.find((m) => m.to === "evan@example.com");
  assert.match(evanMail.html, /Autopay will take \$415\.70 from TEST BANK ending 6789 on January 10, 2027/);
  assert.doesNotMatch(evanMail.html, /Pay now/);

  w.clock.at = ny("2027-01-09", 12);
  await w.b.run();
  assert.equal(w.stripe.calls.filter((c) => c.path === "payment_intents").length, 0);

  w.clock.at = ny("2027-01-10", 8);
  await w.b.run();
  assert.equal(w.stripe.calls.filter((c) => c.path === "payment_intents").length, 0, "not before 9AM");

  w.clock.at = ny("2027-01-10", 9);
  let out = await w.b.run();
  assert.equal(out.autopay_started, 1);
  const call = w.stripe.calls.find((c) => c.path === "payment_intents");
  assert.equal(call.params.amount, 41570);
  assert.equal(call.params.customer, "cus_evan");
  assert.equal(call.params.payment_method, "pm_evan");
  assert.deepEqual(call.params.allowed_payment_method_types, ["us_bank_account"]);
  const inv = w.tables.billing_invoices.find((i) => i.unit_id === "u1");
  assert.equal(call.params.metadata.invoices, inv.id);
  assert.equal(inv.status, "processing");
  assert.equal(inv.autopay_tried_on, "2027-01-10");
  assert.equal(w.tables.billing_payments.length, 1);
  assert.equal(w.tables.billing_payments[0].status, "processing");

  w.clock.at = ny("2027-01-10", 10);
  out = await w.b.run();
  assert.equal(out.autopay_started, 0);
  assert.equal(w.stripe.calls.filter((c) => c.path === "payment_intents" && c.method === "POST").length, 1, "one debit only");

  const pi = Object.values(w.stripe.objects).find((o) => o.id.startsWith("pi_"));
  const before = w.mail.sent.length;
  pi.status = "succeeded";
  assert.deepEqual(await w.b.handleEvent({ id: "evt_1", type: "payment_intent.succeeded", data: { object: { id: pi.id } } }), { handled: "payment_intent.succeeded" });
  assert.equal(inv.status, "paid");
  assert.equal(inv.paid_on, "2027-01-10");
  assert.equal(w.tables.billing_payments[0].status, "succeeded");
  assert.equal(w.mail.sent.length, before + 1);
  assert.match(w.mail.sent.at(-1).subject, /Payment received: \$415\.70/);

  // Stripe redelivers, and also sends the event under a new id.
  assert.deepEqual(await w.b.handleEvent({ id: "evt_1", type: "payment_intent.succeeded", data: { object: { id: pi.id } } }), { duplicate: true });
  await w.b.handleEvent({ id: "evt_2", type: "payment_intent.succeeded", data: { object: { id: pi.id } } });
  assert.equal(w.mail.sent.length, before + 1, "one receipt");
  // A late "processing" does not undo the result.
  pi.status = "processing";
  await w.b.handleEvent({ id: "evt_3", type: "payment_intent.processing", data: { object: { id: pi.id } } });
  assert.equal(inv.status, "paid");
});

test("a failed bank payment reopens the invoice, tells the owner and the banking holder, and is not retried", async () => {
  const w = world(ny("2027-01-10", 9));
  w.tables.billing_plans[0].active = false;
  Object.assign(w.tables.billing_units[1], { autopay: true, pm_id: "pm_mitch", pm_label: "TEST BANK ending 1111", stripe_customer_id: "cus_m" });
  w.tables.billing_invoices.push({ id: "inv1", number: 1001, unit_id: "u2", plan_id: "p1", period: "2027-01-10", description: "Common charges, January 2027",
    amount_cents: 49195, issued_on: "2026-12-31", due_date: "2027-01-10", status: "open", paid_on: null, emailed_at: "x", autopay_tried_on: null, reminded_on: null });
  await w.b.run();
  const inv = w.tables.billing_invoices[0];
  assert.equal(inv.status, "processing");
  const pi = Object.values(w.stripe.objects).find((o) => o.id.startsWith("pi_"));
  Object.assign(pi, { status: "requires_payment_method", last_payment_error: { message: "Insufficient funds." } });
  w.mail.sent.length = 0;
  await w.b.handleEvent({ id: "evt_f", type: "payment_intent.payment_failed", data: { object: { id: pi.id } } });
  assert.equal(inv.status, "open");
  assert.equal(w.tables.billing_payments[0].status, "failed");
  assert.equal(w.tables.billing_payments[0].failure, "Insufficient funds.");
  // Mitch and Amanda own it, and Evan holds banking.
  assert.deepEqual(w.mail.sent.map((m) => m.to).sort(), ["amanda@example.com", "evan@example.com", "mitch@example.com"]);
  assert.match(w.mail.sent.find((m) => m.to === "mitch@example.com").subject, /Payment failed: \$491\.95 for Apt 3/);

  w.clock.at = ny("2027-01-10", 11);
  await w.b.run();
  assert.equal(w.stripe.calls.filter((c) => c.path === "payment_intents" && c.method === "POST").length, 1, "autopay tries once");

  // Past due 1, 3 and 7 days after, and the banking holder told at 7.
  w.mail.sent.length = 0;
  const day = async (d) => { w.clock.at = ny(d, 9); return await w.b.run(); };
  let out = await day("2027-01-11");
  assert.deepEqual([out.reminders, out.alerted], [1, 0]);
  assert.match(w.mail.sent[0].subject, /Past due: Common charges, January 2027, \$491\.95/);
  assert.equal((await day("2027-01-12")).reminders, 0);
  assert.equal((await day("2027-01-13")).reminders, 1);
  assert.equal((await day("2027-01-14")).reminders, 0);
  assert.equal((await day("2027-01-16")).reminders, 0);
  w.mail.sent.length = 0;
  out = await day("2027-01-17");
  assert.deepEqual([out.reminders, out.alerted], [1, 1]);
  const alert = w.mail.sent.find((m) => m.to === "evan@example.com" && /Payment not received/.test(m.subject));
  assert.ok(alert, "the banking holder is told");
  assert.equal(alert.subject, "Payment not received: $491.95 7 days late");
  assert.match(alert.html, /Apt 3, invoice 1001, \$491\.95, due January 10, 2027/);
  for (const d of ["2027-01-18", "2027-01-24", "2027-02-07"]) {
    out = await day(d);
    assert.deepEqual([out.reminders, out.alerted], [0, 0], d);
  }
});

test("reminder steps", () => {
  assert.equal(B.reminderStep("2027-01-10", "2027-01-10", null), null);
  assert.equal(B.reminderStep("2027-01-10", "2027-01-11", null), 1);
  assert.equal(B.reminderStep("2027-01-10", "2027-01-12", "2027-01-11"), null);
  assert.equal(B.reminderStep("2027-01-10", "2027-01-13", "2027-01-11"), 3);
  assert.equal(B.reminderStep("2027-01-10", "2027-01-17", "2027-01-13"), 7);
  assert.equal(B.reminderStep("2027-01-10", "2027-02-20", "2027-01-17"), null);
  // Switched on late: only the latest step that has come due, once.
  assert.equal(B.reminderStep("2027-01-10", "2027-01-30", null), 7);
  assert.equal(B.reminderStep("2027-01-10", "2027-01-31", "2027-01-30"), null);
});

test("an unpaid invoice is reported to the banking holder once, and not while a payment is under way", async () => {
  const w = world(ny("2027-01-20", 9));
  w.tables.billing_plans[0].active = false;
  addInvoice(w, "late", "u3", 49195, { due_date: "2027-01-10", reminded_on: "2027-01-17" });
  addInvoice(w, "moving", "u4", 34364, { due_date: "2027-01-10", status: "processing" });
  addInvoice(w, "recent", "u4", 1000, { due_date: "2027-01-15" });
  let out = await w.b.run();
  assert.equal(out.alerted, 1);
  assert.equal(w.tables.billing_invoices.find((i) => i.id === "late").alerted_on, "2027-01-20");
  w.clock.at = ny("2027-01-21", 9);
  assert.equal((await w.b.run()).alerted, 0);
  // Nobody holds banking: nothing is marked, so it goes out once someone does.
  w.tables.billing_invoices.find((i) => i.id === "recent").due_date = "2027-01-13";
  w.tables.billing_settings[0].manager_member_id = null;
  w.state.managerNow = null;
  w.clock.at = ny("2027-01-22", 9);
  assert.equal((await w.b.run()).alerted, 0);
  assert.ok(!w.tables.billing_invoices.find((i) => i.id === "recent").alerted_on);
});

test("a debit Stripe refuses outright leaves the invoice open and does not loop", async () => {
  const w = world(ny("2027-01-10", 9));
  w.tables.billing_plans[0].active = false;
  Object.assign(w.tables.billing_units[0], { autopay: true, pm_id: "pm_evan", stripe_customer_id: "cus_e" });
  w.tables.billing_invoices.push({ id: "inv1", number: 1001, unit_id: "u1", plan_id: "p1", period: "2027-01-10", description: "Common charges, January 2027",
    amount_cents: 41570, issued_on: "2026-12-31", due_date: "2027-01-10", status: "open", paid_on: null, emailed_at: "x", autopay_tried_on: null, reminded_on: null });
  w.stripe.fail = (m, p) => p === "payment_intents";
  w.stripe.failMessage = "This bank account is blocked.";
  const out = await w.b.run();
  assert.equal(out.autopay_started, 0);
  assert.equal(w.tables.billing_invoices[0].status, "open");
  assert.equal(w.tables.billing_invoices[0].autopay_tried_on, "2027-01-10");
  assert.match(w.mail.sent[0].html, /This bank account is blocked\./);
  w.clock.at = ny("2027-01-10", 10);
  await w.b.run();
  assert.equal(w.stripe.calls.filter((c) => c.path === "payment_intents").length, 1);
});

test("the increase is on invoices due after February 1 even when made before it", async () => {
  const w = world(ny("2027-01-31", 9));
  await w.b.run();
  assert.equal(w.tables.billing_invoices.find((i) => i.unit_id === "u1").amount_cents, 42485);
  assert.equal(w.tables.billing_plan_amounts[0].amount_cents, 41570, "stored amounts wait for the date");
  w.clock.at = ny("2027-02-01", 9);
  await w.b.run();
  assert.equal(w.tables.billing_plan_amounts[0].amount_cents, 42485);
  assert.equal(w.tables.billing_invoices.length, 6, "no second February invoice");
  w.clock.at = ny("2027-02-28", 9);
  await w.b.run();
  assert.equal(w.tables.billing_invoices.filter((i) => i.unit_id === "u1" && i.due_date === "2027-03-10")[0].amount_cents, 42485);
});

const WHO = (w, email, admin = false) => w.b.whoFor(email, admin);
function addInvoice(w, id, unit, cents, extra = {}) {
  w.tables.billing_invoices.push({ id, number: 1000 + w.tables.billing_invoices.length + 1, unit_id: unit, plan_id: null, period: null, description: "Roof assessment",
    amount_cents: cents, issued_on: "2027-01-01", due_date: "2027-01-20", status: "open", paid_on: null, emailed_at: "x", autopay_tried_on: null, reminded_on: null, ...extra });
}

test("roles", async () => {
  const w = world(ny("2027-01-05", 10));
  assert.deepEqual(await WHO(w, "evan@example.com"), { email: "evan@example.com", name: "Evan Appleby", board: true, manager: true, memberId: "m1", unitId: "u1" });
  assert.equal((await WHO(w, "mitch@example.com")).manager, false);
  const ali = await WHO(w, "ali@example.com");
  assert.equal(ali.board, false); assert.equal(ali.unitId, "u3");
  const stranger = await WHO(w, "x@example.com");
  assert.equal(stranger.board || !!stranger.unitId, false);
  // An admin email manages billing only while nobody holds banking.
  assert.equal((await WHO(w, "x@example.com", true)).manager, false);
  w.state.managerNow = null;
  assert.equal((await WHO(w, "x@example.com", true)).manager, true);
});

test("paying by card adds the fee, and only for your own apartment", async () => {
  const w = world(ny("2027-01-05", 10));
  addInvoice(w, "i1", "u3", 49195);
  addInvoice(w, "i2", "u1", 41570);
  const ali = await WHO(w, "ali@example.com");
  await assert.rejects(w.b.pay(ali, { invoices: ["i2"], method: "card" }), /not this apartment/);
  await assert.rejects(w.b.pay(ali, { invoices: [], method: "card" }), /Choose an invoice/);
  const r = await w.b.pay(ali, { invoices: ["i1"], method: "card" });
  assert.match(r.url, /^https:\/\/checkout\.stripe\.test\//);
  const s = w.stripe.calls.find((c) => c.path === "checkout/sessions").params;
  assert.deepEqual(s.allowed_payment_method_types, ["card"]);
  const total = s.line_items.reduce((n, l) => n + l.price_data.unit_amount, 0);
  assert.equal(total, B.cardTotal(49195, 2.9, 30));
  assert.equal(s.line_items[1].price_data.product_data.name, "Card fee");
  assert.equal(s.payment_intent_data.metadata.fee_cents, total - 49195);
  assert.equal(s.payment_intent_data.metadata.method, "card");
  assert.equal(s.success_url, "https://site.test/mine?paid={CHECKOUT_SESSION_ID}");
  assert.equal(w.tables.billing_units[2].stripe_customer_id, "cus_1");
  assert.equal(w.tables.billing_invoices[0].status, "open", "open until Stripe says otherwise");

  w.tables.billing_settings[0].cards_enabled = false;
  await assert.rejects(w.b.pay(ali, { invoices: ["i1"], method: "card" }), /switched off/);
});

test("a card payment coming back from Stripe is recorded with its fee, and a declined card is not", async () => {
  const w = world(ny("2027-01-05", 10));
  addInvoice(w, "i1", "u3", 49195);
  const ali = await WHO(w, "ali@example.com");
  await w.b.pay(ali, { invoices: ["i1"], method: "card" });
  const session = Object.values(w.stripe.objects)[0];
  const fee = B.cardTotal(49195, 2.9, 30) - 49195;
  const pi = { id: "pi_card", status: "requires_payment_method", last_payment_error: { message: "Your card was declined." },
    metadata: { invoices: "i1", unit_id: "u3", method: "card", fee_cents: String(fee) } };
  w.stripe.objects.pi_card = pi;
  session.payment_intent = "pi_card";
  await w.b.handleEvent({ id: "e1", type: "payment_intent.payment_failed", data: { object: { id: "pi_card" } } });
  assert.equal(w.tables.billing_payments.length, 0);
  assert.equal(w.mail.sent.length, 0, "no failure email while they are still on Stripe's page");

  pi.status = "succeeded"; delete pi.last_payment_error;
  await assert.rejects(w.b.confirm(await WHO(w, "mitch@example.com"), { session: session.id }), /not this apartment/);
  await assert.rejects(w.b.confirm(ali, { session: "nope" }), /not a Stripe session/);
  await w.b.confirm(ali, { session: session.id });
  assert.equal(w.tables.billing_invoices[0].status, "paid");
  assert.deepEqual([w.tables.billing_payments[0].method, w.tables.billing_payments[0].fee_cents, w.tables.billing_payments[0].amount_cents], ["card", fee, 49195]);
  assert.match(w.mail.sent[0].html, /Paid by card, with a card fee of \$15\.01/);
  await w.b.handleEvent({ id: "e2", type: "checkout.session.completed", data: { object: session } });
  assert.equal(w.tables.billing_payments.length, 1);
  assert.equal(w.mail.sent.length, 1);
});

test("paying by bank: Stripe's page without a linked bank, a direct debit with one, never twice", async () => {
  const w = world(ny("2027-01-05", 10));
  addInvoice(w, "i1", "u3", 49195);
  addInvoice(w, "i2", "u3", 20000);
  const ali = await WHO(w, "ali@example.com");
  let r = await w.b.pay(ali, { invoices: ["i1"], method: "bank" });
  assert.ok(r.url);
  const s = w.stripe.calls.find((c) => c.path === "checkout/sessions").params;
  assert.deepEqual(s.allowed_payment_method_types, ["us_bank_account"]);
  assert.equal(s.line_items.length, 1);
  assert.equal(s.payment_intent_data.setup_future_usage, "off_session");

  Object.assign(w.tables.billing_units[2], { pm_id: "pm_ali", pm_label: "TEST BANK ending 6789" });
  r = await w.b.pay(ali, { invoices: ["i1", "i2"], method: "bank" });
  assert.deepEqual(r, { started: true });
  const call = w.stripe.calls.find((c) => c.path === "payment_intents");
  assert.equal(call.params.amount, 69195, "one debit for both");
  assert.equal(call.params.metadata.invoices, "i1,i2");
  assert.deepEqual(w.tables.billing_invoices.map((i) => i.status), ["processing", "processing"]);
  assert.equal(w.tables.billing_payments.length, 2);
  await assert.rejects(w.b.pay(ali, { invoices: ["i1"], method: "bank" }), /already paid or being paid/);

  // The banking holder can debit another apartment's linked bank, nobody else.
  addInvoice(w, "i3", "u3", 1000);
  await assert.rejects(w.b.charge(await WHO(w, "mitch@example.com"), { invoice: "i3" }), /Only the person responsible for banking/);
  assert.deepEqual(await w.b.charge(await WHO(w, "evan@example.com"), { invoice: "i3" }), { started: true });
  await assert.rejects(w.b.charge(await WHO(w, "evan@example.com"), { invoice: "i3" }), /already paid or being paid/);
});

test("linking a bank turns autopay on, a mandate ending turns it off", async () => {
  const w = world(ny("2027-01-05", 10));
  const ali = await WHO(w, "ali@example.com");
  const r = await w.b.setup(ali, { autopay: true });
  assert.ok(r.url);
  const s = w.stripe.calls.find((c) => c.path === "checkout/sessions").params;
  assert.equal(s.mode, "setup");
  assert.deepEqual(s.setup_intent_data.metadata, { unit_id: "u3", autopay: "1" });
  const session = Object.values(w.stripe.objects)[0];
  w.stripe.objects.seti_1 = { id: "seti_1", status: "succeeded", mandate: "mandate_1", metadata: { unit_id: "u3" },
    payment_method: { id: "pm_new", us_bank_account: { bank_name: "CHASE", last4: "4242" } } };
  session.setup_intent = "seti_1";
  assert.deepEqual(await w.b.confirm(ali, { session: session.id }), { linked: true, autopay: true });
  const u = w.tables.billing_units[2];
  assert.deepEqual([u.pm_id, u.pm_label, u.pm_mandate, u.autopay], ["pm_new", "Chase x4242", "mandate_1", true]);
  const mine = await w.b.me(ali);
  assert.deepEqual(mine.unit, { id: "u3", name: "Ali Bahrampour", apartment: null, autopay: true, bank: "Chase x4242",
    owners: [{ id: "m4", name: "Ali Bahrampour", email: "ali@example.com", phone: null }] });
  assert.equal(mine.role, "owner");

  assert.deepEqual(await w.b.setAutopay(ali, false), { autopay: false });
  assert.equal(u.autopay, false);
  await w.b.setAutopay(ali, true);
  await w.b.handleEvent({ id: "e9", type: "mandate.updated", data: { object: { id: "mandate_1", status: "inactive" } } });
  assert.deepEqual([u.pm_id, u.autopay], [null, false]);
  assert.match(w.mail.sent.at(-1).subject, /Autopay is off for Ali Bahrampour/);
  await assert.rejects(w.b.setAutopay(ali, true), /Link a bank account first/);

  // Deposits still to be confirmed.
  w.stripe.objects.seti_2 = { id: "seti_2", status: "requires_action", metadata: { unit_id: "u3" }, payment_method: "pm_x" };
  session.setup_intent = "seti_2";
  assert.deepEqual(await w.b.confirm(ali, { session: session.id }), { pending: true });
  assert.equal(u.pm_id, null);
});

test("adding a bank leaves autopay off", async () => {
  const w = world(ny("2027-01-05", 10));
  const ali = await WHO(w, "ali@example.com");
  await w.b.setup(ali, {});
  const s = w.stripe.calls.find((c) => c.path === "checkout/sessions").params;
  assert.equal(s.setup_intent_data.metadata.autopay, "0");
  const session = Object.values(w.stripe.objects)[0];
  w.stripe.objects.seti_1 = { id: "seti_1", status: "succeeded", mandate: "mandate_1", metadata: { unit_id: "u3", autopay: "0" },
    payment_method: { id: "pm_new", us_bank_account: { bank_name: "CHASE", last4: "4242" } } };
  session.setup_intent = "seti_1";
  assert.deepEqual(await w.b.confirm(ali, { session: session.id }), { linked: true, autopay: false });
  const u = w.tables.billing_units[2];
  assert.deepEqual([u.pm_id, u.autopay], ["pm_new", false]);
  assert.deepEqual(await w.b.setAutopay(ali, true), { autopay: true });
});

test("a dispute reopens the invoice and tells the banking holder", async () => {
  const w = world(ny("2027-01-05", 10));
  addInvoice(w, "i1", "u3", 49195, { status: "paid", paid_on: "2027-01-03" });
  w.tables.billing_payments.push({ id: "pay1", invoice_id: "i1", unit_id: "u3", amount_cents: 49195, fee_cents: 0, method: "bank", status: "succeeded", stripe_pi: "pi_d" });
  await w.b.handleEvent({ id: "e1", type: "charge.dispute.created", data: { object: { payment_intent: "pi_d", reason: "debit_not_authorized" } } });
  assert.equal(w.tables.billing_invoices[0].status, "open");
  assert.equal(w.tables.billing_invoices[0].paid_on, null);
  assert.equal(w.tables.billing_payments[0].status, "disputed");
  assert.deepEqual(w.mail.sent.map((m) => m.to), ["evan@example.com"]);
});

test("a new banking holder is announced to the whole board, once", async () => {
  const w = world(ny("2027-01-05", 3));
  w.tables.billing_settings[0].enabled = false;
  assert.equal((await w.b.run()).manager_emails, 0);
  w.state.managerNow = "m2";
  const out = await w.b.run({ only: "manager" });
  assert.equal(out.manager_emails, 3);
  assert.deepEqual(w.mail.sent.map((m) => m.to).sort(), ["amanda@example.com", "evan@example.com", "mitch@example.com"]);
  assert.equal(w.mail.sent[0].subject, "Billing is now managed by Mitch Herrera");
  assert.match(w.mail.sent[0].html, /Before: Evan Appleby\./);
  assert.equal((await w.b.run({ only: "manager" })).manager_emails, 0);
  w.state.managerNow = null;
  await w.b.run();
  assert.equal(w.mail.sent.at(-1).subject, "Nobody is managing billing");
  const before = w.mail.sent.length;
  w.state.managerNow = "m1";
  assert.equal((await w.b.run({ only: "manager" })).manager_emails, 0, "choosing someone where nobody was sends nothing");
  assert.equal(w.mail.sent.length, before);
  assert.equal(w.tables.billing_settings[0].manager_member_id, "m1", "but it is recorded");
  w.state.managerNow = "m2";
  assert.equal((await w.b.run({ only: "manager" })).manager_emails, 3, "a change after that is announced");
});

test("the handler checks who is asking", async () => {
  const w = world(ny("2027-01-05", 10));
  addInvoice(w, "i1", "u3", 49195);
  const handle = B.createHandler(w.deps, { webhookSecret: "whsec_t", isService: async (req) => req.headers.get("authorization") === "Bearer service" });
  const call = async (route, { method = "POST", email, auth = "Bearer service", body, headers = {} } = {}) => {
    const h = { ...headers }; if (auth) h.authorization = auth; if (email) { h["x-smb-email"] = email; h["x-smb-building"] = "00000000-0000-4000-8000-0000000000b1"; }
    const r = await handle(new Request("https://x.supabase.co/functions/v1/billing/" + route, { method, headers: h, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }));
    return [r.status, await r.json()];
  };
  assert.equal((await call("me", { method: "GET", email: "ali@example.com", auth: "Bearer anon" }))[0], 401);
  assert.equal((await call("me", { method: "GET" }))[0], 401);
  assert.equal((await call("me", { method: "GET", email: "stranger@example.com" }))[0], 403);
  const [st, me] = await call("me", { method: "GET", email: "ali@example.com" });
  assert.equal(st, 200);
  assert.deepEqual([me.role, me.manager, me.invoices.length, me.card.percent], ["owner", false, 1, 2.9]);
  assert.deepEqual([me.name, me.email], ["Ali Bahrampour", "ali@example.com"]);
  assert.deepEqual(me.unit.owners, [{ id: "m4", name: "Ali Bahrampour", email: "ali@example.com", phone: null }]);
  assert.deepEqual(me.contact, { name: "Evan Appleby", email: "evan@example.com", phone: null });
  assert.equal(me.phone, null);
  assert.deepEqual(me.upcoming.map((u) => u.due_date), ["2027-01-10", "2027-02-10", "2027-03-10"]);
  assert.equal((await call("send", { email: "ali@example.com", body: { invoice: "i1" } }))[0], 403);
  assert.equal((await call("charge", { email: "mitch@example.com", body: { invoice: "i1" } }))[0], 403);
  assert.equal((await call("preview", { method: "GET", email: "ali@example.com" }))[0], 403);
  const [ps, pv] = await call("preview", { method: "GET", email: "mitch@example.com" });
  assert.equal(ps, 200); assert.match(pv.html, /Roof assessment/); assert.equal(pv.to, "ali@example.com");
  const [ss, sent] = await call("send", { email: "evan@example.com", body: { invoice: "i1" } });
  assert.deepEqual([ss, sent.sent, sent.to], [200, 1, ["ali@example.com"]]);
  assert.equal((await call("pay", { email: "ali@example.com", body: { invoices: ["i1"], method: "card" } }))[0], 200);
  assert.equal((await call("nothing", { email: "ali@example.com", body: {} }))[0], 404);

  // The webhook needs Stripe's signature and nothing else.
  const body = JSON.stringify({ id: "evt_w", type: "customer.created", data: { object: {} } });
  const t = Math.floor(w.clock.at.getTime() / 1000);
  assert.equal((await call("webhook", { auth: null, body, headers: { "stripe-signature": await sign(body, "whsec_wrong", t) } }))[0], 400);
  assert.deepEqual(await call("webhook", { auth: null, body, headers: { "stripe-signature": await sign(body, "whsec_t", t) } }), [200, { ignored: "customer.created" }]);
  // The hourly run is open, like send-reminders, and safe to repeat.
  assert.equal((await call("run", { auth: null }))[0], 200);
});

test("an owner changes their own name and phone, never their email or anyone else's", async () => {
  const w = world(ny("2027-01-05", 10));
  const handle = B.createHandler(w.deps, { webhookSecret: "whsec_t", isService: async () => true });
  const call = async (route, email, body) => {
    const r = await handle(new Request("https://x.supabase.co/functions/v1/billing/" + route, { method: body ? "POST" : "GET",
      headers: { authorization: "Bearer service", "x-smb-email": email, "x-smb-building": "00000000-0000-4000-8000-0000000000b1" }, body: body && JSON.stringify(body) }));
    return [r.status, await r.json()];
  };
  const [st, r] = await call("profile", "ali@example.com", { name: "  Ali   B. Bahrampour ", phone: " 718 555 0101 ", email: "new@example.com", id: "m1" });
  assert.equal(st, 200);
  assert.deepEqual(r, { name: "Ali B. Bahrampour", phone: "718 555 0101" });
  const ali = w.tables.board_members.find((m) => m.id === "m4");
  assert.deepEqual([ali.name, ali.phone, ali.email], ["Ali B. Bahrampour", "718 555 0101", "ali@example.com"]);
  assert.equal(w.tables.board_members.find((m) => m.id === "m1").name, "Evan Appleby");
  assert.equal((await call("me", "ali@example.com"))[1].phone, "718 555 0101");
  assert.deepEqual(await call("profile", "ali@example.com", { name: " ", phone: "" }), [400, { error: "Enter your name." }]);
  assert.equal((await call("profile", "ali@example.com", { name: "Ali", phone: "1".repeat(41) }))[0], 400);
  await call("profile", "ali@example.com", { name: "Ali", phone: "" });
  assert.equal(ali.phone, null);
});

test("email text has no dashes and escapes names", () => {
  const unit = { id: "u", name: "<b>O'Neil</b>", apartment: null, autopay: false, pm_id: null, pm_label: null };
  const inv = { id: "i", number: 1001, description: "Common charges, January 2027", amount_cents: 41570, due_date: "2027-01-10" };
  const m = B.invoiceEmail(inv, unit, { name: "Sam <x>", email: "s@example.com" }, "https://site.test");
  assert.ok(!m.html.includes("<b>O'Neil"));
  assert.match(m.html, /Hi Sam,/);
  const plain = B.toPlain(m.html);
  assert.match(plain, /Pay now: https:\/\/site\.test\/mine/);
  // What the board is sent opens the board's view.
  const alert = B.managerEmail({ name: "Sam", email: "s@example.com" }, "A", "B", "https://site.test");
  assert.match(B.toPlain(alert.html), /Open billing: https:\/\/site\.test\/billing/);
  assert.ok(!alert.html.includes("/mine"));
  for (const text of [plain, m.subject]) assert.ok(!/[\u2013\u2014]| - /.test(text), text);
});

test("no call sends payment_method_types, which Stripe's current API refuses", async () => {
  const w = world(ny("2027-01-05", 10));
  addInvoice(w, "i1", "u3", 49195);
  addInvoice(w, "i2", "u3", 1000);
  const ali = await WHO(w, "ali@example.com");
  await w.b.setup(ali);
  await w.b.pay(ali, { invoices: ["i1"], method: "card" });
  await w.b.pay(ali, { invoices: ["i1"], method: "bank" });
  Object.assign(w.tables.billing_units[2], { pm_id: "pm_ali", stripe_customer_id: "cus_a" });
  await w.b.pay(ali, { invoices: ["i2"], method: "bank" });
  const posts = w.stripe.calls.filter((c) => c.method === "POST" && /checkout\/sessions|payment_intents|setup_intents/.test(c.path));
  assert.equal(posts.length, 4);
  for (const c of posts) {
    assert.equal(c.params.payment_method_types, undefined, c.path);
    assert.ok(Array.isArray(c.params.allowed_payment_method_types), c.path);
  }
});

// ---------- more than one building ----------
const B2 = { id: "00000000-0000-4000-8000-0000000000b2", name: "Second House", billing: true, paused: false, created_at: "2026-06-01",
  stripe_account: "acct_b2", stripe_connected: true, stripe_name: "Second House HOA" };
function secondBuilding(w) {
  w.tables.buildings.push({ ...B2 });
  w.tables.billing_settings.push({ id: 2, building_id: B2.id, enabled: true, cards_enabled: true, card_percent: "2.900", card_fixed_cents: 30,
    manager_person_id: null, manager_member_id: null });
  w.tables.billing_units.push({ id: "x1", building_id: B2.id, name: "Pat Doe", apartment: "1", position: 0,
    stripe_customer_id: null, autopay: false, pm_id: null, pm_label: null, pm_mandate: null });
  w.tables.board_members.push({ id: "x9", building_id: B2.id, name: "Pat Doe", email: "pat@example.com", on_board: true, billing_unit_id: "x1" });
  w.tables.billing_invoices.push({ id: "ix", building_id: B2.id, number: 5001, unit_id: "x1", plan_id: null, period: null,
    description: "Second House dues", amount_cents: 10000, issued_on: "2027-01-01", due_date: "2027-01-10", status: "open",
    paid_on: null, emailed_at: null, autopay_tried_on: null, reminded_on: null });
  return B.createBilling(w.deps, B2);
}

test("one building's billing never reads or changes another's", async () => {
  const w = world(ny("2027-01-05", 10));
  const b2 = secondBuilding(w);
  addInvoice(w, "i1", "u3", 49195);

  // The first building's run emails its own invoice and leaves the other alone.
  await w.b.run();
  assert.ok(w.mail.sent.length > 0);
  assert.ok(w.mail.sent.every((m) => m.fromName === "372 12th" && !/Second House/.test(m.html)));
  assert.equal(w.tables.billing_invoices.find((i) => i.id === "ix").emailed_at, null);
  assert.ok(w.tables.billing_invoices.filter((i) => i.id !== "ix").every((i) => (i.building_id ?? BUILDING.id) === BUILDING.id));

  // The second building's run sees only its own.
  w.mail.sent.length = 0;
  await b2.run();
  assert.deepEqual(w.mail.sent.map((m) => [m.to, m.fromName]), [["pat@example.com", "Second House"]]);
  assert.match(w.mail.sent[0].html, /Second House/);
  assert.doesNotMatch(w.mail.sent[0].html, /372 12th/);

  // A person is who they are in one building only.
  const pat = await b2.whoFor("pat@example.com", false);
  assert.deepEqual([pat.board, pat.unitId], [true, "x1"]);
  const patInFirst = await w.b.whoFor("pat@example.com", false);
  assert.deepEqual([patInFirst.board, patInFirst.unitId], [false, null]);
  const ali = await w.b.whoFor("ali@example.com", false);
  const aliSees = (await w.b.me(ali)).invoices.map((i) => i.id);
  assert.ok(aliSees.includes("i1") && !aliSees.includes("ix"));
  assert.deepEqual((await b2.me(pat)).invoices.map((i) => i.id), ["ix"]);

  // Naming another building's invoice or apartment finds nothing.
  await assert.rejects(w.b.sendInvoice(await w.b.whoFor("evan@example.com", false), { invoice: "ix" }), /No such invoice/);
  await assert.rejects(w.b.pay(ali, { invoices: ["ix"], method: "card" }));
  // An apartment tied across buildings is not this building's apartment.
  w.tables.board_members.push({ id: "m7", name: "Mallory", email: "mal@example.com", on_board: false, billing_unit_id: "x1" });
  assert.deepEqual((await b2.me(pat)).unit.owners.map((o) => o.id), ["x9"]);
});

test("the handler works for the building the proxy names, and the hourly run for each", async () => {
  const w = world(ny("2027-01-05", 10));
  secondBuilding(w);
  w.tables.buildings.push({ id: "00000000-0000-4000-8000-0000000000b3", name: "No Billing House", billing: false, paused: false, created_at: "2026-07-01" });
  const handle = B.createHandler(w.deps, { webhookSecret: "whsec_t", isService: async () => true });
  const call = async (route, email, building, method = "GET") => {
    const headers = { authorization: "Bearer service", "x-smb-email": email };
    if (building) headers["x-smb-building"] = building;
    const r = await handle(new Request("https://x.supabase.co/functions/v1/billing/" + route, { method, headers }));
    return [r.status, await r.json()];
  };
  assert.equal((await call("me", "pat@example.com", null))[0], 400);
  assert.equal((await call("me", "pat@example.com", "not-a-building"))[0], 400);
  assert.equal((await call("me", "pat@example.com", "00000000-0000-4000-8000-0000000000b9"))[0], 400);
  assert.deepEqual(await call("me", "pat@example.com", "00000000-0000-4000-8000-0000000000b3"),
    [403, { error: "Billing is not switched on for No Billing House." }]);
  assert.equal((await call("me", "pat@example.com", BUILDING.id))[0], 403, "not in the first building");
  const [st, me] = await call("me", "pat@example.com", B2.id);
  assert.deepEqual([st, me.invoices.map((i) => i.id)], [200, ["ix"]]);

  const [rs, run] = await call("run", "", null, "POST");
  assert.equal(rs, 200);
  assert.deepEqual(run.buildings.map((b) => b.building), ["372 12th", "Second House"]);
  // A paused building is skipped.
  w.tables.buildings[1].paused = true;
  assert.deepEqual((await call("run", "", null, "POST"))[1].buildings.map((b) => b.building), ["372 12th"]);
});

// ---------- Stripe Connect ----------

function connectWorld(at = ny("2027-01-05", 10)) {
  const w = world(at);
  const bld = { ...BUILDING };
  const b = B.createBilling(w.deps, bld);
  return { ...w, bld, b, row: () => w.tables.buildings[0] };
}
async function started(w, b, email = "evan@example.com") {
  const who = await b.whoFor(email, false);
  const { url } = await b.connectStart(who);
  return { who, url: new URL(url), state: new URL(url).searchParams.get("state") };
}

test("connecting Stripe: only the banking holder, and the code only with its own state", async () => {
  const w = connectWorld();
  const { who, url, state } = await started(w, w.b);
  assert.equal(url.origin + url.pathname, "https://connect.stripe.com/oauth/authorize");
  const q = url.searchParams;
  assert.deepEqual([q.get("client_id"), q.get("scope"), q.get("response_type"), q.get("redirect_uri")],
    ["ca_test", "read_write", "code", "https://site.test/billing"]);
  assert.deepEqual([q.get("stripe_user[email]"), q.get("stripe_user[business_name]")], ["evan@example.com", "372 12th"]);
  await assert.rejects(w.b.connectStart(await w.b.whoFor("mitch@example.com", false)), /Only the person responsible/);
  // The platform admin looking in, on no People tab, does not choose where the money goes.
  w.state.managerNow = null;
  await assert.rejects(w.b.connectStart(await w.b.whoFor("boss@example.com", true)), /Only the person responsible/);
  w.state.managerNow = "m1";

  await assert.rejects(w.b.connectFinish(who, { code: "ac_123456", state: "1.abc" }), /started elsewhere/);
  await assert.rejects(w.b.connectFinish(await w.b.whoFor("mitch@example.com", false), { code: "ac_123456", state }), /Only the person/);
  w.clock.at = new Date(w.clock.at.getTime() + 2 * 3600e3);
  await assert.rejects(w.b.connectFinish(who, { code: "ac_123456", state }), /more than an hour/);
  assert.equal(w.connect.oauthCalls.length, 0, "no code is spent on a bad state");
});

test("372 connects its own account and keeps its saved banks, and a different account is refused", async () => {
  const w = connectWorld();
  w.tables.billing_units[0].stripe_customer_id = "cus_saved";
  // The wrong account: the owners' banks are not there, so it is undone.
  w.connect.nextAccount = "acct_other";
  let s = await started(w, w.b);
  await assert.rejects(w.b.connectFinish(s.who, { code: "ac_123456", state: s.state }), /already uses \(acct_372\)/);
  assert.deepEqual(w.connect.oauthCalls.map((c) => c.path), ["token", "deauthorize"]);
  assert.equal(w.row().stripe_connected, undefined);

  w.connect.nextAccount = "acct_372";
  s = await started(w, w.b);
  const r = await w.b.connectFinish(s.who, { code: "ac_654321", state: s.state });
  assert.deepEqual(r, { connected: true, name: "Acct 372" });
  assert.deepEqual([w.row().stripe_account, w.row().stripe_connected, w.row().stripe_legacy, w.row().stripe_name],
    ["acct_372", true, false, "Acct 372"]);
  // Every board member hears where the money goes now.
  assert.deepEqual(w.mail.sent.map((m) => m.to).sort(), ["amanda@example.com", "evan@example.com", "mitch@example.com"]);
  assert.match(w.mail.sent[0].html, /Acct 372/);

  // From the next request on, its calls are made on its account, with the platform's key.
  const b = B.createBilling(w.deps, { ...w.row() });
  const ali = await b.whoFor("ali@example.com", false);
  addInvoice(w, "i1", "u3", 49195);
  await b.pay(ali, { invoices: ["i1"], method: "card" });
  assert.equal(w.stripe.calls.at(-1).account, "acct_372");
  const me = await b.me(await b.whoFor("evan@example.com", false));
  assert.deepEqual(me.stripe, { connected: true, legacy: false, name: "Acct 372", account: "acct_372", available: true });
  assert.equal((await b.me(ali)).stripe.account, null);
});

test("an account already connected to another building is refused", async () => {
  const w = connectWorld();
  w.tables.buildings.push({ id: "00000000-0000-4000-8000-0000000000b2", name: "Second House", stripe_account: "acct_b2", stripe_connected: true });
  w.connect.nextAccount = "acct_b2";
  const s = await started(w, w.b);
  await assert.rejects(w.b.connectFinish(s.who, { code: "ac_123456", state: s.state }), /already connected to Second House/);
});

test("a building that has not connected takes no payment and is left out of the run", async () => {
  const w = world(ny("2027-01-05", 10));
  const b2 = { ...B2, stripe_account: null, stripe_connected: false };
  secondBuilding(w);
  Object.assign(w.tables.buildings[1], b2);
  const bill = B.createBilling(w.deps, b2);
  const pat = await bill.whoFor("pat@example.com", false);
  await assert.rejects(bill.pay(pat, { invoices: ["ix"], method: "card" }), /Connect the building's Stripe account/);
  const me = await bill.me(pat);
  assert.deepEqual(me.stripe, { connected: false, legacy: false, name: null, account: null, available: true });
  const handle = B.createHandler(w.deps, { webhookSecret: "whsec_t", isService: async () => true });
  const r = await handle(new Request("https://x.supabase.co/functions/v1/billing/run", { method: "POST" }));
  assert.deepEqual((await r.json()).buildings.map((b) => b.building), ["372 12th"]);
});

test("the platform's fee is taken only on a connected account, and only when set", async () => {
  const w = world(ny("2027-01-05", 10));
  assert.equal(B.platformFee({ ...BUILDING, fee_percent: 1 }, 10000), 0, "372 on its own key");
  const on = { ...B2, fee_percent: "1.5", fee_fixed_cents: 25 };
  assert.equal(B.platformFee(on, 10000), 175);
  assert.equal(B.platformFee({ ...B2 }, 10000), 0);
  assert.equal(B.platformFee({ ...B2, fee_fixed_cents: 500 }, 300), 299, "never the whole payment");
  secondBuilding(w);
  w.tables.billing_units.find((u) => u.id === "x1").pm_id = "pm_1";
  w.tables.billing_units.find((u) => u.id === "x1").stripe_customer_id = "cus_1";
  const bill = B.createBilling(w.deps, on);
  await bill.pay(await bill.whoFor("pat@example.com", false), { invoices: ["ix"], method: "bank" });
  const pi = w.stripe.calls.find((c) => c.path === "payment_intents");
  assert.deepEqual([pi.account, pi.params.application_fee_amount, pi.params.amount], ["acct_b2", 175, 10000]);
  // 372 on its own key sends no fee.
  addInvoice(w, "i1", "u3", 49195);
  await w.b.pay(await w.b.whoFor("ali@example.com", false), { invoices: ["i1"], method: "card" });
  const cs = w.stripe.calls.at(-1);
  assert.deepEqual([cs.account, cs.params.payment_intent_data.application_fee_amount], [undefined, undefined]);
});

test("Connect's webhook finds the building by its account, and a disconnect is reported to the board", async () => {
  const w = world(ny("2027-01-05", 10));
  secondBuilding(w);
  const handle = B.createHandler(w.deps, { webhookSecret: "whsec_own", connectWebhookSecret: "whsec_connect", isService: async () => true });
  const t = Math.floor(w.clock.at.getTime() / 1000);
  const post = async (event, secret) => {
    const body = JSON.stringify(event);
    const r = await handle(new Request("https://x.supabase.co/functions/v1/billing/webhook", {
      method: "POST", body, headers: { "stripe-signature": await sign(body, secret, t) } }));
    return [r.status, await r.json()];
  };
  w.tables.billing_payments.push({ id: "pay1", building_id: B2.id, unit_id: "x1", invoice_id: "ix", stripe_pi: "pi_b2", amount_cents: 10000, status: "processing", method: "bank" });
  w.stripe.objects.pi_b2 = { id: "pi_b2", status: "succeeded", amount: 10000, metadata: { invoices: "ix", unit_id: "x1", method: "bank", fee_cents: "0" } };
  assert.equal((await post({ id: "evt_1", type: "payment_intent.succeeded", account: "acct_b2", data: { object: { id: "pi_b2" } } }, "whsec_wrong"))[0], 400);
  const [st, out] = await post({ id: "evt_1", type: "payment_intent.succeeded", account: "acct_b2", data: { object: { id: "pi_b2" } } }, "whsec_connect");
  assert.deepEqual([st, out], [200, { handled: "payment_intent.succeeded" }]);
  assert.equal(w.stripe.calls.at(-1).account, "acct_b2", "the payment is read from the building's account");
  assert.deepEqual(await post({ id: "evt_2", type: "payment_intent.succeeded", account: "acct_nobody", data: { object: { id: "pi_x" } } }, "whsec_connect"),
    [200, { ignored: "No building has that Stripe account." }]);
  // The old webhook never acts for a connected building.
  assert.deepEqual(await post({ id: "evt_3", type: "payment_intent.succeeded", data: { object: { id: "pi_b2", metadata: { unit_id: "x1" } } } }, "whsec_own"),
    [200, { ignored: "No building with billing matches this event." }]);

  const [ds, dout] = await post({ id: "evt_4", type: "account.application.deauthorized", account: "acct_b2", data: { object: { id: "ca_test" } } }, "whsec_connect");
  assert.deepEqual([ds, dout], [200, { disconnected: true }]);
  assert.equal(w.tables.buildings[1].stripe_connected, false);
  assert.equal(w.tables.buildings[1].stripe_account, "acct_b2", "kept, so its saved banks can be found again");
  const told = () => w.mail.sent.filter((m) => /disconnected/.test(m.subject));
  assert.deepEqual(told().map((m) => m.to), ["pat@example.com"]);
  // Told once.
  await post({ id: "evt_5", type: "account.application.deauthorized", account: "acct_b2", data: { object: {} } }, "whsec_connect");
  assert.equal(told().length, 1);
});

test("the banking holder disconnects through Stripe, and the routes go through the handler", async () => {
  const w = world(ny("2027-01-05", 10));
  secondBuilding(w);
  w.state.managerNow = null;
  const handle = B.createHandler(w.deps, { webhookSecret: "whsec_t", isService: async () => true });
  const call = async (route, email, body) => {
    const r = await handle(new Request("https://x.supabase.co/functions/v1/billing/" + route, { method: "POST",
      headers: { authorization: "Bearer service", "x-smb-email": email, "x-smb-building": B2.id }, body: JSON.stringify(body || {}) }));
    return [r.status, await r.json()];
  };
  const realWhoami = w.rpcs.smb_whoami;
  // Someone else holds banking at Second House, so Pat, on its board, may not.
  w.rpcs.smb_whoami = (a, db) => a.p_building === B2.id ? { member_id: "x9", name: "Pat Doe", on_board: true, unit_id: "x1", manager_id: "x8", is_manager: false } : realWhoami(a, db);
  assert.equal((await call("connect", "pat@example.com"))[0], 403);
  // While nobody holds it, every board member may set billing up.
  w.rpcs.smb_whoami = (a, db) => a.p_building === B2.id ? { member_id: "x9", name: "Pat Doe", on_board: true, unit_id: "x1", manager_id: null, is_manager: false } : realWhoami(a, db);
  assert.equal((await call("connect", "pat@example.com"))[0], 200);
  w.rpcs.smb_whoami = (a, db) => a.p_building === B2.id ? { member_id: "x9", name: "Pat Doe", on_board: true, unit_id: "x1", manager_id: "x9", is_manager: true } : realWhoami(a, db);
  const [cs, c] = await call("connect", "pat@example.com");
  assert.equal(cs, 200);
  assert.match(c.url, /^https:\/\/connect\.stripe\.com\/oauth\/authorize\?/);
  const [ds, d] = await call("disconnect", "pat@example.com");
  assert.deepEqual([ds, d], [200, { disconnected: true }]);
  assert.deepEqual(w.connect.oauthCalls.at(-1), { path: "deauthorize", params: { client_id: "ca_test", stripe_user_id: "acct_b2" } });
  assert.equal(w.tables.buildings[1].stripe_connected, false);
  assert.equal((await call("disconnect", "pat@example.com"))[0], 400, "nothing left to disconnect");
});
