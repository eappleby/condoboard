# Self-Managed Building

A site for condo and co-op boards that manage their own building. It shows
what is upcoming, what is overdue, who is responsible, what things cost, who
the building's vendors are, and where the city portals and account details
live. Recurring duties roll forward to their next occurrence when you mark
them done. Emails go out for the monthly summary, for responsibilities
coming due, and for whoever is on a schedule such as the trash.

It holds more than one building. Each building's records are kept apart by
the database itself, people sign in with a link or code sent to their email, and a
superadmin approves new buildings from a waitlist. 372 12th is the first
building.

It also bills the owners. Common charges and other invoices are made on a
schedule, emailed, and paid by bank or card through Stripe, with autopay.
Each owner signs in and sees only their own apartment. Each building
connects its own Stripe account through Stripe Connect, and its payments
go there.

Everything but Stripe's per payment fee runs on free tiers:

* **Cloudflare Pages** hosts the site. It is static HTML, CSS and JavaScript
  with no build step, plus a few small Pages Functions.
* **Supabase** provides the Postgres database, the login (Supabase Auth),
  and the Edge Functions and cron schedule behind the emails and billing.
* **CloudMailin** delivers the emails. Each one shows its building's name
  as the sender.
* **Stripe** collects the owners' payments. It has no monthly fee. See
  Costs and limits for what each payment costs.

## What is in this repo

| File | Purpose |
| --- | --- |
| `index.html`, `style.css`, `app.js` | The whole web app. No build step. |
| `config.js` | Supabase address and key. Empty means demo mode. |
| `logo.svg`, `favicon.svg`, `favicon.png`, `apple-touch-icon.png` | The mark and its browser tab versions. |
| `home-dashboard.png`, `pictures/` | The pictures on the homepage. `tests/home-pictures.mjs` makes them. |
| `functions/api/sb/[[path]].js` | Pages Function. The site's only way into Supabase. It checks the login and signs a token naming one building. |
| `functions/auth/[[route]].js` | Pages Function. Signing in and out, who is signed in, and the waitlist form. |
| `functions/api/admin/[[route]].js` | Pages Function behind the Admin page, for superadmins only. |
| `functions/api/invite.js` | Pages Function behind the Invite button on People. Adds the person and emails them. |
| `functions/api/building.js` | Pages Function behind Settings, General. Saves the building's name for its board. |
| `functions/_auth.js` | Who is asking: the Supabase Auth session in HttpOnly cookies, and the building token. |
| `functions/_role.js` | What a signed in person is in a building: on the board, holding banking, or an owner. |
| `functions/_secrets.js` | Encrypts account passwords before they are stored, and decrypts them for the building's own board. |
| `functions/_access.js` | Accepts a Cloudflare Access login during the change to the site's own login. |
| `terms.html`, `privacy.html` | The Terms of Service and the Privacy Policy, at `/terms` and `/privacy`. |
| `functions/mute.js` | Pages Function. The "stop these reminders" page that every notice links to. |
| `functions/_turnstile.js` | Checks Cloudflare's bot check on Sign in and Request access. |
| `functions/_middleware.js` | Sends page loads on the Pages project's own address to the site's address. |
| `mute/logo.png` | Copy of `apple-touch-icon.png`, used as the logo in emails. |
| `supabase/config.toml` | Supabase CLI project config. |
| `supabase/migrations/*.sql` | Schema and data, applied with `supabase db push --remote`. |
| `supabase/templates/sign-in-email.html` | The sign-in email, pasted into Supabase by hand. |
| `supabase/functions/send-reminders/index.ts` | Edge Function that sends each building's emails, and the site's own few. |
| `supabase/functions/billing/index.ts` | Edge Function behind billing: invoices, Stripe, autopay and the billing emails. |
| `supabase/reminders-cron.sql` | One time script that schedules the hourly email run and the hourly billing run. Not a migration, because it contains the project ref and key. |
| `tests/*.test.mjs` | Tests for the billing function, the proxy, the login and the admin API. Run with `node --experimental-strip-types --test tests/*.test.mjs`. |

Until `config.js` is filled in the app runs in demo mode with obviously fake
sample data and nothing is saved.

## What it does

* **Search.** One box in the top bar finds anything in the building:
  responsibilities, vendors and their contacts, accounts, people, roles,
  fixtures, schedules, apartments, recurring charges and invoices, and the
  pages themselves, so "vendors" or "waitlist" goes there. Passwords are
  never searched. Press `/` to jump to it.
* **Menu.** Down the left: Home; Billing; Tasks, holding Responsibilities
  and Schedules; Directory, holding People and Vendors; Building,
  holding Fixtures and Accounts; and Settings, holding Notifications and
  Admin. A group opens when its heading is pressed, and the group of the
  page that is open starts open. A resident or an owner sees the same menu
  and search without Accounts, and Billing only with an apartment of their
  own. On a narrow screen it opens from the menu button.
* **Getting started.** A checklist on Home of what someone new has to
  do, for their role: the board's setup of the building, starting with its
  apartments, an owner's bank
  account and autopay, and the pages that are a resident's own. Each step
  ticks itself off once it is done. It shows as how many are done and the
  next step, over a full width progress bar. Pressing the title or the bar
  shows the steps, and each step left, or the next step, goes to where it
  is done. The foot of the menu has Take the tour.
* **The tour.** A guided walk through the site for the person's role, one
  part of a page at a time, with Back, Next and Skip. It starts the first
  time someone opens their building.
* **Home.** Five figures in one strip across the top, including the
  expected annual cost: each repeating item counted as often as it comes
  round in a year, plus one time items that are overdue or due within the
  year. Under them, tables: Needs attention (overdue and due in the next
  30 days, with Done), Coming up, Recently completed, Ongoing, and No date
  set.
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
  due dates start on the 1st of next month. Billing lists the building's
  apartments from the Apartments page. An apartment's owners are the people
  tied to it, so editing someone on the People tab updates billing and its
  emails. Any board member can see all of it. Only the person
  chosen as Managed by on Billing, Settings can change it, or, until
  someone is chosen, any board member, so the board can set billing up.
  Any board member can always change who that is. See Billing below.
* **An owner's page.** A summary on top: the owners, the apartment, the
  balance due, and the next payment with its due date, with "Pay $X by
  bank" and "Pay $Y by card" for everything open, the card total
  including its fee. Then four tabs. Until the site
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
  or else the person's initials. Someone in more than one building picks
  the building there, and Your account and Sign out are under it.
* **Billing for a board member who owns.** Billing in the menu opens into
  All apartments, the building's billing, and Your apartment, exactly what
  an owner who is not on the board sees.
* **People.** Roles, board members, residents and non-resident owners. A responsibility is assigned to a
  role such as Treasurer, and a role is held by a member, so a change of
  board only means changing who holds each role. Residents are people in the
  building who are not on the board. They cannot hold roles but can be put
  on schedules, so they get those reminders. A person's picture comes from
  Gravatar when their email has one, and is otherwise the first letter of
  their name. A person's apartment is chosen from the Apartments list.
* **Apartments.** The board's list of the building's apartments, named as
  the building names them, such as 5, 1R or 30-B, and listed in that order
  with the people in each. Add apartment takes several at once, separated
  by commas. Renaming one renames it for everyone in it, on schedule rows
  and in billing. One can be removed while nobody lives in or owns it and
  it has no invoices. Each apartment has its billing record from the
  moment it is added. Residents and owners do not see this page.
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
* **General.** Under Settings, for the board: the building's name, which
  shows in the menu, the page titles and every email the building sends.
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
  off, whenever the person who can change billing changes. Choosing someone
  where nobody was sends nothing.

## Accessibility

The interface is built to be easy to read and easy to hit:

* Base text is 16px and no interface text falls below 14px.
* Every text and background pairing meets WCAG AA contrast, including the
  colored status labels.
* Hovering a sortable heading turns it a clear blue with dark blue text,
  and the open page in the menu is marked by a bar as well as by color.
* Buttons, inputs and links are at least 44px tall, apart from the small
  Done button in the responsibilities table.
* Status is always written in words, never signalled by color alone.
  Color is used sparingly and only where it means something: red for
  overdue, amber for due soon, green for done or on.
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
   supabase db push --remote
   ```

   The CLI points at the local stack unless told otherwise, so every
   command here that changes the live project names it: `--remote` for
   the database, `--project-ref` for the Edge Functions.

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
};
```

With both filled in the site leaves demo mode. It never talks to Supabase
directly: every request goes through `/api/sb`, so the site only works where
the Pages Functions run, not from a copy opened locally. The key opens
nothing by itself. `BUILDING_NAME` and `USE_PROXY`, from before buildings,
are ignored.

### 3. Deploy to Cloudflare Pages

1. Push this repo to GitHub.
2. At [dash.cloudflare.com](https://dash.cloudflare.com) go to Workers and
   Pages, then Create, then Pages, then Connect to Git, and pick this repo.
3. Build settings: framework preset None, build command empty, output
   directory `/`. The `functions` folder is picked up on its own.
4. The site goes live at `https://<project>.pages.dev` and every push
   redeploys it.
5. The site's own address is `https://www.selfmanagedbuilding.com`. The
   domain sits in a different Cloudflare account from the Pages project,
   so:
   * In the Pages project, under Custom domains, add
     `www.selfmanagedbuilding.com`.
   * In the account that holds the domain, add a CNAME record `www`
     pointing at `<project>.pages.dev`, DNS only.
   * In that account, forward the bare domain: an `A` record for `@` to
     `192.0.2.1`, proxied, and a Redirect Rule from
     `selfmanagedbuilding.com` to `https://www.selfmanagedbuilding.com`
     that keeps the path and query, status 301.
   * In the Pages project, add the variable `CANONICAL_URL` set to
     `https://www.selfmanagedbuilding.com`. `functions/_middleware.js`
     then sends page loads on `<project>.pages.dev` there. A post, a
     preview deployment's address and local testing stay where they are.

### 4. Logins

People sign in with an email that holds a link and a code. Either works.
The link opens Sign in with a Finish signing in button, so a mail scanner
that opens it signs nobody in. Supabase Auth, the open source login that
comes with the Supabase project, makes the link and code, checks them and
keeps the session. The site's Pages Functions decide who may be sent one
and keep the session in HttpOnly cookies, which page scripts cannot read.

A Supabase login alone opens nothing. For each request the proxy works out
the person's building and signs a two minute token naming it. Row level
security in the database lets that token see and change only that
building's rows, so a mistake in the site's own queries cannot reach
another building. The anon key in `config.js` opens nothing at all.

1. In Supabase, under Project Settings, JWT Keys, copy the Legacy JWT
   Secret. In the Pages project, under Settings, Variables and Secrets, add
   these for Production, as secrets, then redeploy:

   | Name | Value |
   | --- | --- |
   | `SUPABASE_URL` | `https://YOUR_PROJECT_REF.supabase.co` |
   | `SUPABASE_SERVICE_ROLE_KEY` | the service_role key |
   | `SUPABASE_JWT_SECRET` | the JWT secret. It signs the building token |
   | `SUPERADMIN_EMAILS` | the platform admin's email, `evan@selfmanagedbuilding.com`. Comma separated for more than one |
   | `SECRETS_KEY` | the output of `openssl rand -base64 32`. It encrypts stored account passwords. Keep a copy somewhere safe, because losing it loses every stored password |
   | `TURNSTILE_SITE_KEY` | the site key of a Cloudflare Turnstile widget for `www.selfmanagedbuilding.com`, from Cloudflare's Turnstile page, Managed mode |
   | `TURNSTILE_SECRET_KEY` | that widget's secret key |

   The two Turnstile keys put Cloudflare's bot check on Sign in and Request
   access. Until both are set there is no check. With them, a form is
   refused when Cloudflare cannot be reached.

   The platform admin signs in like anyone else, with an email sent to that
   address, so the address has to receive mail first.

2. In Supabase, under Authentication:
   * **Sign In / Providers.** Turn off "Allow new users to sign up". The
     site adds a person to Supabase Auth itself the first time they ask for
     to sign in, and only when their email is on a building.
   * **Emails, SMTP Settings.** Turn on custom SMTP and enter the
     CloudMailin SMTP host (`smtp.cloudmta.net`), port 587, username and
     password, with the sender address the other emails use and the
     sender name Self-Managed Building. Without this, Supabase only emails the
     project's own team.
   * **Emails, Templates, Magic Link.** Set the subject to "Sign in to
     Self-Managed Building" and paste in
     `supabase/templates/sign-in-email.html`.
   * **URL Configuration.** Set the Site URL to the site's address.
   * **Sign In / Providers, Email.** Set the email OTP expiration to 600
     seconds and the email OTP length to 8.
3. Apply the migrations with `supabase db push --remote` and push the code.
4. Open the site, press Sign in, and enter your email.

Who may sign in, and what they reach, comes from the People tab of each
building:

| Who | How the site knows | What they reach |
| --- | --- | --- |
| Board member | on the building's People tab with On the board ticked | everything in that building, but billing is read only |
| Banking holder | the board member who holds the role of the responsibility chosen on the Billing tab | the same, and may change billing |
| Resident | on the People tab with an email, and not on the board | Home, Responsibilities, Schedules, People, Vendors and Fixtures, read only |
| Owner | the same, and tied to an apartment on the Billing tab | what a resident reads, and that apartment's billing, which they can pay |
| Superadmin | in `SUPERADMIN_EMAILS` | the Admin page and any building, as a board member |
| Anyone else | | nothing. No email is sent |

A resident or an owner never sees the Accounts page, its passwords, the
board's billing pages or another apartment's billing. They change three
things: their own name, phone and email under Your account, and the done
state of a responsibility they hold. A role can be held by anyone on
People, so a responsibility reaches a resident by giving them its role.
With a responsibility or a place on a schedule they also see
Notifications, which lists what they are emailed.

**Your account**, in the account menu, is where anyone changes their own
name, phone and email. There are no passwords. A link and code go to the
new email. Typing the code, or opening the link in the same browser, moves
the person to it in every building they are in. The old address is told.

**Inviting people.** Invite, on the People tab, takes a name, an email and
what the person is, adds them and emails them at once. A board member and
the platform admin viewing the building can both use it.

| Invite as | What it adds | What the email says |
| --- | --- | --- |
| Board member | a person with On the board ticked | to sign in, with a link |
| Owner | a person tied to the apartment chosen, where the building bills its owners, and otherwise a person marked as an owner | the same |
| Resident | a person who lives in the building | the same |

A person shows as Invited on People until the first time they sign in.
Their dialog has Send invitation, or Send again, until then. An email
already on the building's People tab is refused, and a building can send
fifty invitations a day. Add board member and Add resident or owner still
add a person without emailing them.

Someone in two buildings picks the building in the account menu. The Sign
in page gives the same answer for every email, so it never says which
emails exist.

**Coming from Cloudflare Access.** While `ACCESS_TEAM_DOMAIN` and
`ACCESS_AUD` are still set on the Pages project, an Access login counts
too, so nobody is locked out during the change. Once you have signed in
with a code, delete the Access applications for the site in Zero Trust,
remove those two variables, and redeploy.

### 4b. Buildings and the waitlist

The homepage has a Request access form. A request does nothing until a
superadmin decides it on the Admin page, `/admin`, which only emails in
`SUPERADMIN_EMAILS` can open:

* **Waitlist** lists everyone who has asked to join, those waiting first,
  with what was decided for the rest. **Approve** creates the building with
  the person who asked as its first board member, and emails them. They
  sign in and invite the rest of the board, the owners and the residents
  from the People tab.
* **Add building** does the same without a request.
* **View as admin** opens a building as its board sees it:
  responsibilities, accounts, notification settings, all of it, except
  stored account passwords, which stay hidden from the platform admin.
  Invite on its People tab works from there too, and the email is then
  signed by Self-Managed Building.
* **Payments** totals the money that has gone through the site and breaks
  it down by building, by apartment, and payment by payment, with filters
  for building, apartment and year. A building's row opens its apartments
  and an apartment's row its payments. Processed is what Stripe collected
  by bank or card. A payment a board recorded itself is counted apart.
* **Billing**, a switch that is green with a check mark when on, shows the building's board the Billing tab. It takes no
  payment until the board connects its own Stripe account there. The
  Stripe column says which account is connected, or Own key for 372 12th
  until it connects.
* **Fee** sets the platform's fee on each of a building's payments, as a
  percent plus a fixed amount, taken from what the building receives. It
  applies only on a connected account, and is none until set.
* **Status**, a switch showing Active or Paused, closes a building to its people and stops its emails when switched to Paused. Nothing
  is deleted.

### 5. Emails

1. In CloudMailin, add the sending domain, `selfmanagedbuilding.com`, and
   add the DNS records it lists wherever that domain's DNS is managed.
2. From the CloudMailin outbound account, copy the SMTP username and
   password. The API takes the same two, as its username and API key.
3. Set the function's secrets and deploy it. Skip the deploy line if the
   GitHub integration from step 1b deploys it.

   ```sh
   supabase secrets set \
     CLOUDMAILIN_USERNAME=xxx \
     CLOUDMAILIN_API_KEY=xxx \
     FROM_EMAIL=evan@selfmanagedbuilding.com \
     APP_URL=https://www.selfmanagedbuilding.com
   supabase secrets unset RESEND_API_KEY
   supabase functions deploy send-reminders --project-ref YOUR_PROJECT_REF
   ```

4. Run `supabase/reminders-cron.sql` in the SQL Editor. It replaces the old
   daily job with the hourly one. Running it again is harmless.
5. On the Notifications tab, press each **Preview**. When they look right,
   turn on the kinds you want and save. Then tick **Send reminder emails**
   on the responsibilities that should send them, and check the people on
   each schedule row.

Previews and **Send it now** need the service key, which only the proxy
has, and are for the building that is open.

Changing the function means redeploying it. Before the proxy is on, the site
calls the function directly from the browser, so a build without the CORS
headers fails with "Failed to fetch" even though the function is live.

### 6. Billing

This is how 372 12th was set up, on its own Stripe key. The database,
cron and webhook steps apply to every building. Section 6b connects each
building's own account.

Do this in Stripe's test mode first, then go live.

1. Before pushing the code, check that each board member's email on the
   People tab is the one they sign in with, because the proxy refuses
   anyone whose email is not there. A superadmin is never refused.
2. Apply the migration with `supabase db push --remote`, then push the code. The
   migration adds the six apartments and the monthly common charges, first
   due January 10, 2027, with a 2.2% increase on February 1 each year. If
   the GitHub integration from step 1b applies migrations, the site may
   refuse people for the minute between the two.
3. On the Billing tab, under Settings, choose the responsibility whose
   holder manages billing, and save.
4. Add any owner who is not there yet on the People tab, with Add
   resident or owner. Untick Lives in the building for an owner who lives
   elsewhere. Then, on the Billing tab under Apartments, open each
   apartment and add its owners on its Members tab. Only owners with an
   email can sign in.
5. Nothing more is needed for an owner to sign in. An email tied to an
   apartment can ask for a sign-in email.
6. In Stripe, switch to test mode. Under Settings, Payments, Payment
   methods, turn on ACH Direct Debit. Cards are already on. Each payment
   only narrows that list, so a method switched off there is not offered.
7. Under Developers, API keys, copy the secret key. Set it and deploy the
   function:

   The secret key starts with `sk_`. The publishable key, `pk_`, does not
   work here.

   ```sh
   supabase secrets set STRIPE_SECRET_KEY=sk_test_xxx
   supabase functions deploy billing --no-verify-jwt --project-ref YOUR_PROJECT_REF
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
   `supabase functions deploy billing --no-verify-jwt --project-ref YOUR_PROJECT_REF` and
   `supabase functions deploy send-reminders --project-ref YOUR_PROJECT_REF`.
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
   with an email on the People tab.
6. Under Recurring charges, open Common charges, check the amounts and the
   next due date, and press Resume.
7. Under Settings, set Billing to On, before the first invoice is due to go
   out. With Net 10 and a due date of January 10, that is December 31.
8. Ask each owner to sign in and press Set up autopay on the Account tab.
9. Stop the recurring payments in Bill.com before the first due date here.

### 6b. Stripe Connect

Each building's payments go to its own Stripe account. The site makes the
charges on that account, so its owners, their saved banks, its payments and
its payouts all live there. The platform's own Stripe account, On The Vine
Media, LLC's, only connects them. Do this in test mode first.

1. Open a Stripe account for the platform, separate from 372 12th's.
2. In it, open Settings, Connect and finish the platform profile. Choose
   the setup where Stripe charges each connected account its own
   processing fees, and buildings get the full Stripe Dashboard.
3. Under Settings, Connect, Onboarding options, OAuth, turn on OAuth, add
   `https://www.selfmanagedbuilding.com/billing` as a redirect URI, and
   copy the client id, which starts with `ca_`. Test mode and live mode
   have different client ids.
4. Under Developers, Webhooks, add an endpoint at
   `https://YOUR_PROJECT_REF.supabase.co/functions/v1/billing/webhook` that
   listens to events on connected accounts, for the events in step 8 of
   section 6 plus `account.application.deauthorized`. Copy its signing
   secret.
5. Set the three secrets, each typed in, and deploy the function:

   ```sh
   read -s "K?Platform secret key: " && supabase secrets set STRIPE_PLATFORM_KEY="$K" --project-ref YOUR_PROJECT_REF
   read "C?Connect client id: " && supabase secrets set STRIPE_CONNECT_CLIENT_ID="$C" --project-ref YOUR_PROJECT_REF
   read -s "W?Connect webhook secret: " && supabase secrets set STRIPE_CONNECT_WEBHOOK_SECRET="$W" --project-ref YOUR_PROJECT_REF
   supabase functions deploy billing --no-verify-jwt --project-ref YOUR_PROJECT_REF
   ```

6. Apply the migration with `supabase db push --remote` and push the code.

A new building then connects on its own: the superadmin presses Billing on,
the board chooses its banking holder on Billing, Settings, and the banking
holder presses Connect Stripe. Stripe asks them to sign in to the building's
account, or to open one, and sends them back connected. In that account,
under Settings, Payments, Payment methods, they turn on ACH Direct Debit.
Every board member is emailed when an account is connected or
disconnected.

For 372 12th, which used its own key before Connect: the banking holder
presses Connect Stripe and signs in to 372's existing Stripe account. The
owners' saved banks and autopay stay where they are, since they are in that
account. The site refuses a different account while owners have banks
saved. Once it is connected, delete the old webhook endpoint in 372's
account and remove its two secrets:

```sh
supabase secrets unset STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET --project-ref YOUR_PROJECT_REF
```

Disconnect, on Billing, Settings, stops a building's payments until an
account is connected again. Disconnecting from Stripe's side does the same.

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
* **Who manages it.** Billing, Settings, Managed by. Pick a board member.
  Once someone is chosen, Nobody is no longer offered. Any board member can
  choose someone else, so the building is never stuck when its manager is
  away, but that is all they can change there. If the manager leaves the
  board, every board member can change billing until someone is chosen.
  Every board member is emailed when the manager changes or is removed, but
  not when the first one is chosen.
* **Refunds and disputes.** Refund in Stripe. The invoice opens again here.
  A bank dispute does the same and cannot be contested.

## Testing on your own computer

The Supabase CLI runs the whole backend on your computer in Docker: the
database with every migration applied, the login, the two Edge Functions,
and an inbox that catches every email the login sends. `wrangler pages dev`
runs the site and its Pages Functions against it. Nothing here touches the
live project. You need Docker Desktop, the Supabase CLI and Node.

1. Start the backend. The first run downloads the images.

   ```sh
   cd ~/Projects/condoboard && supabase start
   ```

2. Write the site's local settings to `.dev.vars`, which git ignores. The
   key and secret are the local stack's own.

   ```sh
   eval "$(supabase status -o env)" && printf 'SUPABASE_URL=%s\nSUPABASE_SERVICE_ROLE_KEY=%s\nSUPABASE_JWT_SECRET=%s\nSUPERADMIN_EMAILS=evan@selfmanagedbuilding.com\nSECRETS_KEY=%s\n' "$API_URL" "$SERVICE_ROLE_KEY" "$JWT_SECRET" "$(openssl rand -base64 32)" > .dev.vars && grep -c '=.' .dev.vars
   ```

   The count should be 5. To try the bot check locally, add Cloudflare's
   test keys, which always pass: `TURNSTILE_SITE_KEY=1x00000000000000000000AA`
   and `TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA`.

3. Write the Edge Functions' settings to `supabase/functions/.env`, which
   git ignores too. Add CloudMailin's username and key to it to send
   invitations and reminders, and a Stripe test key (`sk_test_`) to try
   billing.

   ```sh
   printf 'APP_URL=http://localhost:8788\n' > supabase/functions/.env
   ```

4. In a second terminal, serve the Edge Functions:

   ```sh
   cd ~/Projects/condoboard && supabase functions serve --env-file supabase/functions/.env
   ```

5. In a third, serve the site:

   ```sh
   cd ~/Projects/condoboard && npx wrangler pages dev . --port 8788 --compatibility-date 2026-12-01
   ```

6. Open http://localhost:8788 and sign in. The email arrives in the local
   inbox at http://127.0.0.1:54324, whatever the address, so any email on
   a building's People works, and so does the one in `SUPERADMIN_EMAILS`.
   The database is at http://127.0.0.1:54323.

`supabase migration up` applies migrations added since the stack
started, and keeps the data. `supabase db reset` starts the database again
from the migrations. `supabase stop` stops it all and keeps the data. A picture uploaded to a fixture does
not show locally, because the page writes its address with the live
project's address from `config.js`.

## Changing the schema later

Never edit a migration that has already been applied. Add a new one:

```sh
supabase migration new add_meeting_notes
supabase db push --remote
```

`supabase migration list` shows what the remote has applied. If you change a
table the app reads, update the matching field names in `app.js`.

## Security

Only people whose email is on a building's People tab can sign in, and
only to that building. Those who are not on its board read and do not
write: the proxy refuses them everything but reads of the pages they see,
and the database refuses a write from their token on its own account. The separation
between buildings is enforced by row level security in the database, on a
token only the proxy can sign. The Pages Functions and the two Edge
Functions are the only holders of the service key and the JWT secret. The
login itself is Supabase Auth, with its tokens kept in HttpOnly cookies.

Three things are open to the internet. The mute page can only switch off
the one reminder its link names. The waitlist form saves a request and
nothing else, limits itself to thirty a day, and creates nothing until a
superadmin approves. The billing function's webhook acts only on requests
signed with Stripe's webhook secret.

Account passwords are encrypted before they are stored, with a key made
for each building from `SECRETS_KEY`, and decrypted only for that
building's own board. The platform admin is refused them when viewing a
building, by the proxy and again by the database. One limit is worth
knowing: whoever holds both `SECRETS_KEY` and the database could decrypt
them, and that is the platform's operator. Closing that would mean a
passphrase each building keeps for itself. Bank and card numbers never
reach the site. Owners enter them on Stripe's own pages, and the site keeps
only Stripe's ids and a label such as "Chase checking x6789".

Keep anything else genuinely sensitive, such as personnel matters or legal
strategy, out of the site either way.

## Costs and limits

Cloudflare Pages allows 500 builds a month with unlimited static requests,
and 100,000 Function requests a day. Supabase Auth is free for far more
people than this will see. Supabase gives 500 MB of database, 1 GB of file storage for fixture
pictures, and 500,000 Edge Function calls a month, of which the hourly run
uses about 720. CloudMailin's free plan covers 10,000 emails a month. All
are far beyond what a few buildings need. With custom SMTP, Supabase Auth
sends 30 sign-in emails an hour unless the limit is raised under
Authentication, Rate Limits. Supabase pauses free projects after
about a week with no activity, and the hourly cron keeps it awake.

Stripe has no monthly fee, and Connect adds none on the setup where Stripe
charges each building directly. As checked on 2026-12-01, a bank payment costs
0.8% up to a $5.00 cap, which the building pays. That is about $21 a month
for the six apartments at the December 2026 common charges. Linking a bank
instantly costs $1.50 once, a failed bank payment $4.00 and a dispute
$15.00. A card payment costs 2.9% plus 30 cents, which the payer covers.
