# 372 12th

A free, self hosted tracker for the 372 12th board. It shows what is
upcoming, what is overdue, who is responsible, what things cost, who the
building's vendors are, and where the city portals and account details live.
Recurring duties roll forward to their next occurrence when you mark them
done. Emails go out for the monthly summary, for responsibilities coming due,
and for whoever is on a schedule such as the trash.

It also bills the owners. Common charges and other invoices are made on a
schedule, emailed, and paid by bank or card through Stripe, with autopay.
Each owner signs in and sees only their own apartment.

Everything but Stripe's per payment fee runs on free tiers:

* **Cloudflare Pages** hosts the site. It is static HTML, CSS and JavaScript
  with no build step, plus two small Pages Functions.
* **Cloudflare Access** puts a real login in front of the site.
* **Supabase** provides the Postgres database, plus the Edge Function and
  cron schedule behind the emails.
* **CloudMailin** delivers the emails, from `372 Board <372board@forourschool.org>`.
* **Stripe** collects the owners' payments. It has no monthly fee. See
  Costs and limits for what each payment costs.

## What is in this repo

| File | Purpose |
| --- | --- |
| `index.html`, `style.css`, `app.js` | The whole web app. No build step. |
| `config.js` | Supabase address and key, building name, proxy switch. |
| `logo.svg`, `favicon.svg`, `favicon.png`, `apple-touch-icon.png` | The logo and its browser tab versions. |
| `functions/api/sb/[[path]].js` | Pages Function. The site's way into Supabase once logins are on. It checks the Access login and adds the service key. |
| `functions/mute.js` | Pages Function. The "stop these reminders" page that every notice links to. |
| `mute/logo.png` | Copy of `apple-touch-icon.png` under the public `/mute` path, used as the logo in emails. |
| `functions/_access.js` | Checks the Cloudflare Access login for the proxy. |
| `functions/_role.js` | Works out whether a signed in person is on the board, holds banking, or is an owner. |
| `supabase/config.toml` | Supabase CLI project config. |
| `supabase/migrations/*.sql` | Schema and data, applied with `supabase db push`. |
| `supabase/functions/send-reminders/index.ts` | Edge Function that sends the board's emails. |
| `supabase/functions/billing/index.ts` | Edge Function behind billing: invoices, Stripe, autopay and the billing emails. |
| `supabase/reminders-cron.sql` | One time script that schedules the hourly email run and the hourly billing run. Not a migration, because it contains the project ref and key. |
| `tests/*.test.mjs` | Tests for the billing function and the proxy. Run with `node --experimental-strip-types --test tests/*.test.mjs`. |
| `supabase/lockdown.sql` | One time script that closes the database to the anon key once logins are on. Not a migration, so a push cannot run it early. |

Until `config.js` is filled in the app runs in demo mode with obviously fake
sample data and nothing is saved.

## What it does

* **Dashboard.** Overdue, due in the next 30 days, coming up later,
  recently completed, and anything with no date set. Five counters
  across the top, including the expected annual cost: each repeating item
  counted as often as it comes round in a year, plus one time items that are
  overdue or due within the year.
* **Responsibilities.** A searchable list, with status, category and person
  filters behind the Filter button, sortable by any column heading. Each item
  carries a category, priority, due date, the date it was last done, an
  estimated cost, a board role, an optional vendor, an optional account or
  city portal, a repeat interval, attached links, and whether it sends
  reminder emails.
* **Statuses.** Active, Complete or Canceled. The list shows active items
  until the filter says otherwise, and overdue is shown by a red due date.
* **Ongoing duties.** Choose Ongoing under Repeats for work with no due
  date, such as cleaning. It stays active and has its own dashboard section.
* **Recurring duties.** Mark a repeating item done and it stays active. Today
  is recorded as the last time it was done and the due date moves to the
  next cycle. Intervals run from monthly through every five years.
* **Vendors.** A list of contacts with one marked primary, contract cost
  and period, notes, and attached documents. Split into vendors under
  contract and vendors that are only recommended so far.
* **Accounts.** Utility accounts and city portals with account numbers,
  usernames, passwords and links. A password stays hidden until the eye
  button next to it is pressed. Passwords only appear once logins are on
  (see Logins), because until then the database is open to anyone with the
  site address.
* **Billing.** What every apartment owes, with four counters on top and
  the rest on its own tabs: Apartments, Invoices, Payments, Recurring
  charges and Settings. Apartments list by number, and each opens its own
  page with its members, bank account, invoices and totals. Invoices
  filter by status, apartment and year, with a search, and each opens its
  own page, with the invoice laid out in full, the account
  balance, its payments with a link to each in Stripe, its history, and
  Edit, Email invoice or Send reminder, Debit the bank now, Record payment
  and Void. Payments lists every payment, filtered by apartment and year
  and downloadable as a CSV file. Each recurring charge opens a read only
  page with its schedule, amounts, next cycles and invoices, and Edit
  recurring opens its form as a page. Every table on
  the site sorts by clicking a column heading. Recurring charges, such as the
  monthly common charges, become invoices on their own. Each has an amount
  per apartment, a next due date, payment terms (on the due date, or Net
  5, 10, 15 or 30, which is how many days ahead the invoice goes out) and
  an optional automatic increase. One time invoices are added by hand. New
  due dates start on the 1st of next month. An apartment's owners and
  number are the people tied to it on the People tab, so editing someone
  there updates billing and its emails. Any board member can see all of it. Only the person
  who holds the banking responsibility can change it. See Billing below.
* **An owner's page.** A summary on top: the owners, the apartment, the
  balance due, and the next payment with its due date, with Pay by bank
  and Pay by card for everything open. Then four tabs. Until the site
  knows who has signed in it shows only Loading, so nobody sees tabs that
  are not theirs. Invoices lists every invoice, and each opens with its
  dates and payments and a Print button for the owner's records. Payments
  lists every payment and downloads as a CSV file. Totals shows
  what reached the building and the card fees for each year. Account adds or removes a
  bank, turns autopay on or off, changes the owner's own name and phone, and lists
  any other owners and the billing contact, who is the banking holder. The
  email is the sign in, so the billing contact changes it on the People
  tab. The board's Apartments table shows whether each
  apartment has a bank linked and whether autopay is on, never which bank.
* **Addresses.** Every tab and record has its own address, such as
  `/tasks`, `/billing/invoices` or `/task/<id>`, so a reload stays put
  and a link opens the right place. Links in older emails that use `#`
  still work.
* **Account menu.** The picture at the right of the top bar, from Gravatar
  or else the person's initials. A board member who owns an apartment
  switches there between Board member and Apartment owner, and the second
  is exactly what an owner who is not on the board sees. Sign out is under
  it.
* **People.** Roles, board members, residents and non-resident owners. A responsibility is assigned to a
  role such as Treasurer, and a role is held by a member, so a change of
  board only means changing who holds each role. Residents are people in the
  building who are not on the board. They cannot hold roles but can be put
  on schedules, so they get those reminders. A person's picture comes from
  Gravatar when their email has one, and is otherwise the first letter of
  their name.
* **Fixtures.** What the building uses and what to buy when something is
  replaced: paint colours with swatches, light fittings, hardware, the
  intercom, appliances. Each one can carry a picture, uploaded or linked,
  and documents.
* **Schedules.** Rotating duties such as the trash and recycling roster.
  Each row is an apartment, an optional description, the people on it, and
  one or more date ranges, such as November 1 to 30 and March 1 to 31. A row
  can repeat every year, in which case the year is ignored. Rows are dragged
  into order, and the site marks whose turn it is right now. Each schedule
  sets the weekdays and hour its reminder emails go out.
* **Notifications.** A switch and a preview for each kind of email.
* **Documents.** Every responsibility, vendor, account and fixture can hold a
  list of documents. Edit a label or address in place, drag rows to reorder
  them, or use the up and down buttons.

## The emails

A cron job calls the `send-reminders` function every hour. The function
works out the hour in New York and sends whatever is due then. Running hourly
is what keeps 7AM at 7AM through daylight saving time. Each kind has its own
switch on the Notifications tab, and all three start off.

* **Monthly summary.** 9AM on the chosen day, to 37212th@gmail.com, which
  forwards to the board. It opens with the logo and three counters, then who
  is on each schedule in the month ahead and the month after, then a table
  of everything overdue, due in the month ahead and due in the month after,
  then what is coming up in the six months after that. Sent on or before the
  20th, the detailed month is the current one. From the 21st it rolls to the
  next month. Every item links to its page on the site.
* **Due notices.** 9AM, to whoever holds the role a responsibility is
  assigned to: 7 days before the due date, on the due date, and every 7 days
  while it is overdue. Only responsibilities with **Send reminder emails**
  ticked get them, and that box starts unticked, since many items need
  nothing done. Someone with several items that day gets one email listing
  them all.
* **Schedule reminders.** On each schedule's chosen weekdays and hour, to
  everyone on the row that covers that day. The trash starts at Tuesday and
  Friday, 7AM.

Every notice and schedule reminder has a link to `/mute` on the site. For a
due notice it turns that responsibility's reminders off. For a schedule
reminder it stops that one person's reminders on that row. Either can be
turned back on from the same page, or on the site: the checkbox in the
responsibility, or the Emails box next to the person on the schedule row.
Mail apps that offer a one click unsubscribe use the same page.

**Preview** never sends, and works whatever the switches say. When nothing
of that kind goes out today, it shows the next one and says when. When none
is coming at all, because nothing is set to send reminders or no one is on a
schedule row, it shows a sample made from a real responsibility or schedule
row and says so. **Send it
now** sends the monthly summary immediately.

The summary's recipient is set by migration rather than on the site. To
change it, run `update reminder_settings set digest_email = '...' where id = 1;`.

The `billing` function sends its own emails, in the same look, once Billing
is set to On. They have no mute link, since they are bills:

* **Invoice.** From 9AM on the day an invoice is made, to everyone tied to
  the apartment. It says whether autopay will take it and from which bank,
  or links to the site to pay. Links in an owner's emails open their own
  apartment, at `/mine`.
* **Receipt** and **Payment failed.** When Stripe reports the result. A
  failure also goes to the banking holder.
* **Past due.** 1, 3 and 7 days after the due date.
* **Payment not received.** To the banking holder, once, for anything still
  unpaid 7 days after the due date.
* **Autopay is off.** When the bank ends the authorization.
* **New banking holder.** To every board member, whether Billing is on or
  off, whenever the person who can change billing changes.

## Accessibility

The interface is built to be easy to read and easy to hit:

* Base text is 16px and no interface text falls below 14px.
* Every text and background pairing meets WCAG AA contrast, including the
  colored status labels.
* Hovering a tab or a sortable heading turns it a clear blue with dark
  blue text, so the pointer's target is obvious.
* Buttons, inputs and links are at least 44px tall, apart from the small
  Done button in the responsibilities table.
* Status is always written in words, never signalled by color alone. The
  section colors on each tab are decoration on top of labels that already
  say the same thing.
* There is a skip link, visible focus rings, labels on every field, and
  Escape closes any dialog. The password eye button says whether the
  password is shown.
* The layout honors the operating system settings for increased contrast
  and reduced motion.

## Setup

### 1. Supabase project and migrations

1. Create a project at [supabase.com](https://supabase.com). The free plan is
   fine.
2. Apply the schema from your machine:

   ```sh
   supabase login
   supabase link --project-ref YOUR_PROJECT_REF
   supabase db push
   ```

3. Open Project Settings, then API Keys, and copy the Project URL and the
   anon public key. Under Legacy API keys, note where the service_role key
   is. It is needed for the Pages Functions in step 4 and must never go in
   `config.js`.

### 1b. Optional: let Supabase apply migrations on push

Under Project Settings, then Integrations, then GitHub, connect this repo and
enable "Deploy to production". Migrations merged to `main` are then applied
automatically, and the `send-reminders` function declared in
`supabase/config.toml` deploys along with them.

This works on the free plan. What is not free is preview branches, a
throwaway database per pull request, billed at $0.01344 per branch per hour.
Leave preview branches off and the integration costs nothing.

### 2. Configure the app

Edit `config.js`:

```js
window.CONDOBOARD_CONFIG = {
  SUPABASE_URL: "https://YOUR_PROJECT_REF.supabase.co",
  SUPABASE_ANON_KEY: "the long anon public key",
  BUILDING_NAME: "372 12th",
  USE_PROXY: false,
};
```

Open `index.html` locally. The demo banner should be gone and the building's
real records should appear.

### 3. Deploy to Cloudflare Pages

1. Push this repo to GitHub.
2. At [dash.cloudflare.com](https://dash.cloudflare.com) go to Workers and
   Pages, then Create, then Pages, then Connect to Git, and pick this repo.
3. Build settings: framework preset None, build command empty, output
   directory `/`. The `functions` folder is picked up on its own.
4. The site goes live at `https://<project>.pages.dev` and every push
   redeploys it.

### 4. Logins

Cloudflare Access puts a login in front of the site. Each person signs in
with a one time code sent to their email. On its own that is not enough,
because the Supabase address and anon key would still open the database from
anywhere. So the site talks to Supabase through `/api/sb`, a Pages Function
that checks the Access login and then uses the service key, and
`lockdown.sql` closes the database to the anon key. Do these in order, since
running the lockdown first would break the live site.

A `pages.dev` address is not a domain in the account, so the Access
application form cannot pick it. The applications are made from the Pages
project instead, which is Cloudflare's documented route.

1. In Workers and Pages, open the project, then Settings, and enable the
   access policy. Choose Manage, open the new application, and choose
   Configure. Under Public hostname, delete the `*` in Subdomain, name it
   `372 12th`, and save. Replace its policy with an Allow policy that
   includes the board's email addresses. Copy its Application Audience
   (AUD) tag.
2. Enable the access policy again. Configure the new application the same
   way, but set Path to `mute`, name it `372 12th public`, and give it a
   Bypass policy that includes Everyone. Residents have no login, so the
   mute page must stay open, and mail clients load the logo in every email
   from `/mute/logo.png` under the same path.
3. Enable the access policy a third time and leave that application as it
   is. It covers preview deployments. Note the team domain under Zero Trust,
   Settings, such as `yourteam.cloudflareaccess.com`.
4. In the Pages project, under Settings, then Variables and Secrets, add
   these for Production, as secrets:

   | Name | Value |
   | --- | --- |
   | `SUPABASE_URL` | `https://YOUR_PROJECT_REF.supabase.co` |
   | `SUPABASE_SERVICE_ROLE_KEY` | the legacy service_role key |
   | `ACCESS_TEAM_DOMAIN` | the team domain from step 3, or just the team name |
   | `ACCESS_AUD` | the AUD tag from step 1 |
   | `ADMIN_EMAILS` | optional. Your own email, so a mismatch described below cannot lock you out |

5. Set `USE_PROXY: true` in `config.js` and push. Sign in, check that
   everything loads, and open an account. The password field should be
   there.
6. Run `supabase/lockdown.sql` in the Supabase SQL Editor. The anon key now
   opens nothing. The end of that file shows how to undo it.

**Sign out**, in the account menu at the right of the top bar or at the
bottom of the slide out menu, ends the Access session.

Access says who someone is. What they may do comes from their email on the
People tab:

| Who | How the site knows | What they reach |
| --- | --- | --- |
| Board member | on the People tab with On the board ticked | everything, but billing is read only |
| Banking holder | the board member who holds the role of the responsibility chosen on the Billing tab | the same, and may change billing |
| Owner | not on the board, and ticked on an apartment on the Billing tab | that apartment's billing and nothing else |
| Anyone else | | nothing, even with an Access login |

The email someone signs in with must match their email on the People tab.
`ADMIN_EMAILS` always count as on the board, so you can fix a mismatch from
inside the site. They can change billing only while nobody holds the
banking responsibility.

If the site cannot load and the error starts "Sign in through Cloudflare
Access", the rest of the message names the check that failed. A wrong
audience means `ACCESS_AUD` is not the tag of the `372 12th` application. A
wrong issuer means `ACCESS_TEAM_DOMAIN` is not the team domain of the
account that hosts the site. Fix the value with `wrangler pages secret put`
and redeploy.

The proxy refuses any request without a valid Access login, including
requests to preview deployments, so a preview address shows no data.

### 5. Emails

1. In CloudMailin, add `forourschool.org` as an outbound sending domain and
   add the DNS records it lists wherever that domain's DNS is managed.
2. From the CloudMailin outbound account, copy the username and API key.
3. Set the function's secrets and deploy it. Skip the deploy line if the
   GitHub integration from step 1b deploys it.

   ```sh
   supabase secrets set \
     CLOUDMAILIN_USERNAME=xxx \
     CLOUDMAILIN_API_KEY=xxx \
     FROM_EMAIL="372 Board <372board@forourschool.org>" \
     APP_URL=https://37212th.pages.dev
   supabase secrets unset RESEND_API_KEY
   supabase functions deploy send-reminders
   ```

4. Run `supabase/reminders-cron.sql` in the SQL Editor. It replaces the old
   daily job with the hourly one. Running it again is harmless.
5. On the Notifications tab, press each **Preview**. When they look right,
   turn on the kinds you want and save. Then tick **Send reminder emails**
   on the responsibilities that should send them, and check the people on
   each schedule row.

Previews and **Send it now** need the service key once `lockdown.sql` has
run, so they work through the proxy and not from a copy of the site opened
locally.

Changing the function means redeploying it. Before the proxy is on, the site
calls the function directly from the browser, so a build without the CORS
headers fails with "Failed to fetch" even though the function is live.

### 6. Billing

Do this in Stripe's test mode first, then go live.

1. Before pushing the code, do two things, because the new proxy refuses
   anyone whose sign in email is not on the People tab. Add your own email
   as `ADMIN_EMAILS` on the Pages project, and check that each board
   member's email on the People tab is the one they sign in with.
2. Apply the migration with `supabase db push`, then push the code. The
   migration adds the six apartments and the monthly common charges, first
   due January 10, 2027, with a 2.2% increase on February 1 each year. If
   the GitHub integration from step 1b applies migrations, the site refuses
   everyone but `ADMIN_EMAILS` for the minute between the two.
3. On the Billing tab, under Settings, choose the responsibility whose
   holder manages billing, and save.
4. Add any owner who is not there yet on the People tab, with Add
   resident or owner. Untick Lives in the building for an owner who lives
   elsewhere. Then, on the Billing tab under Apartments, open each
   apartment and add its owners on its Members tab. Only owners with an
   email can sign in.
5. In Cloudflare Access, add those owners' emails to the `372 12th`
   application's policy.
6. In Stripe, switch to test mode. Under Settings, Payments, Payment
   methods, turn on ACH Direct Debit. Cards are already on. Each payment
   only narrows that list, so a method switched off there is not offered.
7. Under Developers, API keys, copy the secret key. Set it and deploy the
   function:

   The secret key starts with `sk_`. The publishable key, `pk_`, does not
   work here.

   ```sh
   supabase secrets set STRIPE_SECRET_KEY=sk_test_xxx
   supabase functions deploy billing --no-verify-jwt
   ```

8. Under Developers, Webhooks, add an endpoint at
   `https://YOUR_PROJECT_REF.supabase.co/functions/v1/billing/webhook` for
   these events, then copy its signing secret and set it:

   ```
   checkout.session.completed
   checkout.session.async_payment_succeeded
   checkout.session.async_payment_failed
   payment_intent.processing
   payment_intent.succeeded
   payment_intent.payment_failed
   payment_intent.canceled
   setup_intent.succeeded
   charge.dispute.created
   charge.refunded
   mandate.updated
   ```

   ```sh
   supabase secrets set STRIPE_WEBHOOK_SECRET=whsec_xxx
   ```

9. Run `supabase/reminders-cron.sql` in the SQL Editor again. It now
   schedules the hourly billing run as well.
10. Try it. Add a one time invoice for your own apartment, press Set up
    autopay and pick Stripe's test bank, then pay another invoice with the
    test card 4242 4242 4242 4242. Press Preview under Settings to see the
    invoice email. To run the hourly job by hand:

    ```sh
    curl -X POST https://YOUR_PROJECT_REF.supabase.co/functions/v1/billing/run
    ```

To go live:

1. Make sure the latest code is pushed and both functions are deployed:
   `supabase functions deploy billing --no-verify-jwt` and
   `supabase functions deploy send-reminders`.
2. In Stripe, finish activating the account: the business details, the
   building's bank account for payouts, and the statement descriptor owners
   will see on their bank statements, such as `372 12TH CONDO`.
3. Clear what the test left behind, in the SQL Editor. Test customers and
   banks do not exist in live mode.

   ```sql
   delete from billing_payments;
   delete from billing_invoices;
   delete from billing_events;
   update billing_units set stripe_customer_id = null, pm_id = null,
     pm_label = null, pm_mandate = null, autopay = false;
   ```

4. In Stripe, leave test mode. Turn on ACH Direct Debit there too, add the
   same webhook endpoint with the same events and API version, and set the
   live secret key and the live signing secret with the two
   `supabase secrets set` commands above.
5. Check every apartment: its owners listed on its Members tab, each
   with an email on the People tab, and each email on the Cloudflare Access
   policy.
6. Under Recurring charges, open Common charges, check the amounts and the
   next due date, and press Resume.
7. Under Settings, set Billing to On, before the first invoice is due to go
   out. With Net 10 and a due date of January 10, that is December 31.
8. Ask each owner to sign in and press Set up autopay on the Account tab.
9. Stop the recurring payments in Bill.com before the first due date here.

How billing behaves:

* **Invoices.** A repeating charge makes each invoice as many days before
  its due date as its payment terms say, and emails it from 9AM Eastern. A cycle whose
  due date has already passed is never made, so switching billing on late
  cannot charge for a month collected elsewhere. Bill that one by hand.
* **Autopay.** On the due date, from 9AM, each apartment on autopay is
  debited once for everything due. A bank payment shows as processing for
  about four business days. If it fails the invoice is open again, the
  owners and the banking holder are emailed, and autopay does not try it
  again. The owner pays it by hand, or the banking holder presses Debit the
  bank now.
* **Cards.** The card fee is added so the building receives the invoice
  amount: the total is the amount plus 30 cents, divided by 0.971. The
  owner sees both figures before paying. Card networks do not allow a fee
  on debit cards, and Stripe charges more for international cards.
* **Automatic increase.** Turned on with Automatically increase on the
  charge. On its date every amount on the charge goes up by the percent,
  rounded to the cent, or by the dollar amount, and the date moves on by
  the number of months set, such as 12 for once a year. An invoice made
  before the date but due on or after it already carries the increase.
* **Past due.** An unpaid invoice is past due the day after its due date.
  The owners are reminded 1, 3 and 7 days after the due date, then no
  more. At 7 days the banking holder gets one email listing every invoice
  still unpaid.
* **Paid another way.** Open the invoice, say how it was paid and press
  Record payment.
* **Who manages it.** Whenever the banking responsibility has a new
  holder, every board member is emailed.
* **Refunds and disputes.** Refund in Stripe. The invoice opens again here.
  A bank dispute does the same and cannot be contested.

## Changing the schema later

Never edit a migration that has already been applied. Add a new one:

```sh
supabase migration new add_meeting_notes
supabase db push
```

`supabase migration list` shows what the remote has applied. If you change a
table the app reads, update the matching field names in `app.js`.

## Security

With Access, the proxy and the lockdown in place, only people on the Access
list who are also on the People tab or tied to an apartment can reach
anything, and only the Pages Functions and the two Edge Functions hold the
service key. The mute page is the one public page, and it can only switch
off the one reminder its link names. The billing function's webhook is open
to the internet because Stripe calls it, and acts only on requests signed
with the webhook secret.

Before that is done, the database is open to anyone who has the site
address, because the anon key is in `config.js`. That is why passwords live
in `account_secrets`, a table the anon key has never been able to read, and
why the password field only appears with the proxy on.

Bank and card numbers never reach the tracker. Owners enter them on
Stripe's own pages, and the site keeps only Stripe's ids and a label such
as "Chase ending 6789". The billing tables have never been readable with the
anon key.

Keep anything else genuinely sensitive, such as personnel matters or legal
strategy, out of the tracker either way.

## Costs and limits

Cloudflare Pages allows 500 builds a month with unlimited static requests,
and 100,000 Function requests a day. Cloudflare Access is free for up to 50
users. Supabase gives 500 MB of database, 1 GB of file storage for fixture
pictures, and 500,000 Edge Function calls a month, of which the hourly run
uses about 720. CloudMailin's free plan covers 10,000 emails a month. All
are far beyond what this building needs. Supabase pauses free projects after
about a week with no activity, and the hourly cron keeps it awake.

Stripe has no monthly fee. As checked on 2026-12-01, a bank payment costs
0.8% up to a $5.00 cap, which the building pays. That is about $21 a month
for the six apartments at the December 2026 common charges. Linking a bank
instantly costs $1.50 once, a failed bank payment $4.00 and a dispute
$15.00. A card payment costs 2.9% plus 30 cents, which the payer covers.
