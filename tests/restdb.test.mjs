import assert from "node:assert/strict";
import { test } from "node:test";
import * as B from "../supabase/functions/billing/index.ts";

test("the database calls are shaped the way PostgREST expects", async () => {
  const calls = [];
  const db = B.restDb("https://p.supabase.co/", "KEY", async (url, init) => {
    calls.push({ url, method: init.method, prefer: init.headers.Prefer, auth: init.headers.Authorization, apikey: init.headers.apikey, body: init.body });
    return new Response(JSON.stringify(init.method === "POST" && url.includes("/rpc/") ? { changed: false } : [{ id: 1 }]), { status: 200 });
  });
  await db.select("billing_invoices", { eq: { status: "open" }, lte: { due_date: "2027-01-10" }, isNull: ["autopay_tried_on"], order: "number.asc" });
  await db.insert("billing_invoices", [{ a: 1 }], { onConflict: "plan_id,unit_id,period" });
  await db.insert("billing_payments", { a: 1 });
  await db.update("billing_invoices", { status: "processing" }, { eq: { id: "x", status: "open" } });
  assert.deepEqual(await db.rpc("billing_claim_manager"), { changed: false });
  assert.deepEqual(await db.select("board_members", { in: { id: [] } }), []);
  assert.deepEqual(await db.update("billing_payments", { status: "x" }, { eq: { stripe_pi: "pi" }, in: { status: [] } }), []);
  assert.throws(() => db.update("billing_invoices", { status: "void" }, {}), /needs a filter/);
  assert.deepEqual(calls.map((c) => [c.method, c.url.replace("https://p.supabase.co/rest/v1/", ""), c.prefer]), [
    ["GET", "billing_invoices?status=eq.open&due_date=lte.2027-01-10&autopay_tried_on=is.null&order=number.asc", undefined],
    ["POST", "billing_invoices?on_conflict=plan_id%2Cunit_id%2Cperiod", "return=representation,resolution=ignore-duplicates"],
    ["POST", "billing_payments", "return=representation"],
    ["PATCH", "billing_invoices?id=eq.x&status=eq.open", "return=representation"],
    ["POST", "rpc/billing_claim_manager", undefined],
  ]);
  assert.ok(calls.every((c) => c.auth === "Bearer KEY" && c.apikey === "KEY"));
  assert.equal(calls[4].body, "{}");
});

test("a database error says which call failed", async () => {
  const db = B.restDb("https://p.supabase.co", "KEY", async () => new Response(JSON.stringify({ message: "relation does not exist" }), { status: 404 }));
  await assert.rejects(db.select("billing_units"), /Database GET billing_units: relation does not exist/);
});

test("Stripe calls carry the key, the form body and the idempotency key", async () => {
  const calls = [];
  const stripe = B.makeStripe("sk_test_x", async (url, init) => { calls.push({ url, ...init }); return new Response(JSON.stringify({ id: "pi_1" }), { status: 200 }); });
  await stripe("POST", "payment_intents", { amount: 41570, currency: "usd", payment_method_types: ["us_bank_account"], confirm: "true", metadata: { invoices: "a,b" } }, "autopay-1");
  await stripe("GET", "payment_intents/pi_1", { expand: ["latest_charge"] });
  assert.equal(calls[0].url, "https://api.stripe.com/v1/payment_intents");
  assert.equal(calls[0].headers.Authorization, "Bearer sk_test_x");
  assert.equal(calls[0].headers["Idempotency-Key"], "autopay-1");
  assert.equal(calls[0].body, "amount=41570&currency=usd&payment_method_types%5B0%5D=us_bank_account&confirm=true&metadata%5Binvoices%5D=a%2Cb");
  assert.equal(calls[1].url, "https://api.stripe.com/v1/payment_intents/pi_1?expand%5B0%5D=latest_charge");
  assert.equal(calls[1].body, undefined);
  const bad = B.makeStripe("sk", async () => new Response(JSON.stringify({ error: { message: "No such customer" } }), { status: 400 }));
  await assert.rejects(bad("POST", "customers", {}), /No such customer/);
  let fetched = false;
  const pk = B.makeStripe("pk_live_x", async () => { fetched = true; return new Response("{}"); });
  await assert.rejects(pk("POST", "customers", {}), /holds the publishable key/);
  assert.equal(fetched, false);
});
