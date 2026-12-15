# CLAUDE.md, working notes for this repo

## What this is

Self-Managed Building: a site for condo and co-op boards that manage their
own building, which also bills owners their common charges. It holds many
buildings, kept apart by the database. 372 12th, Evan's building, is the
first, and the site grew out of its tracker. Static site with no build step
and no framework, a few Cloudflare Pages Functions, Supabase for the
database, the login (Supabase Auth) and two Edge Functions (the emails and
billing), CloudMailin to deliver mail, and Stripe to collect payments.
Hosted on Cloudflare Pages. Everything sits on free tiers except Stripe's
fee on each payment. The full setup guide is in README.md.

## House style, set by Evan

These are not suggestions. Apply them to UI copy, seeded data, docs, emails,
and replies in chat:

* **No emojis anywhere.** Not in the interface, not in data, not in the
  favicon. Use words or plain SVG instead.
* **No dashes inside sentences.** Em dashes and en dashes are out, and so is
  a hyphen used as punctuation. Hyphenated words such as "five-year",
  "bed-bug" and "self hosted where hyphenated" are fine. Rewrite into two
  sentences or use a comma instead.
* **Do not be wordy.** This is a standing rule for the interface. Include a
  sentence only when the information is not obvious from the screen and not
  readily attainable. No section descriptions restating the tab name, no
  hints explaining a visible control, no notes justifying a design choice.
  Evan removed a batch of these on 2026-08-31. Do not reintroduce them, and
  do not add new ones when building a feature. Nor reassurance that only
  informs, such as "Stored passwords stay hidden." in the admin banner,
  which he removed on 2026-12-15.
* **Nothing that reads as written by AI.** Evan asked for this on
  2026-12-08. No descriptions that are not needed, no feature blurbs, no
  slogans, no dashes. The homepage is one line, one button and a picture of
  the product. When in doubt, leave the words out.
* **Plain, like Stripe's dashboard.** Also 2026-12-08. White pages, a light
  menu down the left, one search box, quiet tables, and colour only where
  it means something. See The frame and Colour.
* **Accessibility is a requirement, not a polish pass.** Large touch targets,
  strong contrast, one consistent palette. See the Accessibility section of
  README.md for the specific commitments the CSS makes, and keep them true.

## Architecture

* `index.html`, `style.css`, `app.js` are the entire frontend. Vanilla JS.
  Supabase JS v2 arrives from jsDelivr as a UMD global.
* `config.js` holds deploy time config in `window.CONDOBOARD_CONFIG`. When
  the URL or key is empty the app runs in demo mode with clearly fake sample
  data. Keep demo mode working, since it is how the app is previewed and
  tested without a database. **Never overwrite Evan's `config.js` from the
  container**, because it holds the real Supabase key. Patch it in place on
  the device instead. `BUILDING_NAME` only names the demo building now, and
  `USE_PROXY` is ignored.
* Outside demo mode every Supabase request goes through
  `functions/api/sb/[[path]].js`, at `apiBase()`. Nothing goes to
  supabase.co from the browser. `upload()` rewrites the returned picture
  address back to the real Supabase address, so saved addresses do not
  depend on the proxy.
* `app.js` uses a `store` abstraction with two implementations,
  `makeDemoStore` and `makeSupabaseStore`, sharing
  `load / insert / update / upsert / remove(kind, ...)` and
  `upload(bucket, file)` where kind is a key of `TABLE`, such as members,
  roles, vendors, tasks, links, accounts, secrets. The UI holds all state in
  `S` and patches it after each successful store call. **Stores must not
  mutate `S`.** A demo store that also pushed rows caused double inserts
  once. **No query in the store filters by building.** Row level security
  does that, and `building_id` fills itself in on insert.
* `store` is created lazily through `getStore()` on first use.
* The body starts with `is-loading`, which hides the menu, the account menu,
  every view and the signed out pages behind a Loading line.
  `doneLoading()` removes it once `start()` has drawn the right page, so an
  owner never sees the board's menu, which Evan asked for, and nobody
  signed out sees the app. Never render a role's pages before the role is
  known.
* `SESSION` is who is signed in, from `GET /auth/me`, fetched first in
  `start()`: the email, `superadmin`, the person's `buildings`, the open
  `building` (with `billing` and `paused`) and their `role` in it. A 401
  shows the signed out pages through `showPublic()`. No building and no
  role shows `#view-none` with the reason and Sign out, through
  `showNone()`. A superadmin with no building open gets `admin-only`: the
  Admin page alone. `buildingName()` is the name to show, and replaced
  every hard coded "372 12th".
* `ME` is the same person as the billing function sees them, from its
  `/me`, fetched only when the building has billing. See Billing and "What
  a resident or an owner sees".
  `billingAvailable` is set in `start()` from the building, and nothing
  calls the billing function or reads a billing table when it is false.

## Logins, buildings and the proxy

Evan asked on 2026-12-08 for the site to hold other buildings, for its own
login in place of Cloudflare Access, and for an open source or free login
that is secure. Supabase Auth is the login. The rest is this:

* **Supabase Auth proves the email.** `functions/auth/[[route]].js` calls
  its REST API from the server: `/auth/start` sends one email with a link
  and a code, `/auth/verify` checks a typed code or the link's
  `token_hash`, `/auth/logout` ends the session. The two tokens it returns live in HttpOnly cookies,
  `smb_at` and `smb_rt`, set by `functions/_auth.js`, so page scripts never
  hold them. `identify()` asks Supabase Auth whether the access token is
  good, keeps the answer a minute, and swaps the refresh token for a new
  pair when the access token has run out, once per token however many
  requests arrive together.
* **Only known emails get a sign-in email.** `/auth/start` asks `smb_may_sign_in()`,
  which is true for any email on a building's People, or the email is a
  superadmin. Then it adds the user to Supabase Auth with the
  admin API and asks for the email with `create_user: false`. Public sign
  ups are off in Supabase. The answer is the same for every email. The
  email, the Sign in page and Your account all say the link and the code
  both work, which Evan asked for on 2026-12-09 after trying the link
  alone. Signed out, `/login?token_hash=` shows a Finish signing in
  button, because mail scanners open links and are never signed in.
  `takeLinkToken()` takes the token out of the address at once. Signed in,
  `start()` posts the token without a button, since that is someone
  finishing an email change. `/auth/verify` also refuses, and signs back
  out, a login for an address on no building.
* **A Supabase login alone opens nothing.** `context()` in
  `functions/_role.js` works out the building: the `smb_building` cookie
  when it names one of the person's buildings from `smb_buildings_of()`,
  else their first. A superadmin's cookie may name any building. Then
  `whoami()` asks `smb_whoami(email, building)` what they are there, kept
  for 30 seconds: board, manager (the banking holder), reader (on People
  but not on the board), owner (a reader tied to an apartment), or nothing.
* **The database enforces the building.** For `/rest/v1/` the proxy signs
  its own two minute token with `mintToken()`: role `authenticated`, claim
  `smb_building`, signed with `SUPABASE_JWT_SECRET`. Every table has
  `building_id`, defaulting to `current_building()`, and one policy, "own
  building", comparing it with that claim. So no query in the site can
  reach another building, and a row cannot be moved to one. Never forward
  the service key to `/rest/v1/` for a person's request, and never add a
  policy for anon. `buildings`, `signup_requests`, `notifications_sent` and
  `billing_events` have no policy at all.
* **Residents and owners read.** Evan set this on 2026-12-08: a resident
  views responsibilities, vendors, fixtures, schedules and the directory,
  read only, an owner the same plus billing, and the board edits. He then
  added that either may mark a responsibility done, may be given one, sees
  notifications when they have a responsibility or are on a schedule, and
  changes their own name and email. So for a reader the proxy passes only
  a GET of a table in `READER_TABLES` and a PATCH of `responsibilities`,
  and only an owner reaches the billing function. Its token carries
  `smb_ro` and `smb_member`. Restrictive policies from the readers
  migration then refuse every insert, update and delete with `smb_ro`,
  hide `accounts`, `account_secrets` and the billing tables from it, hide
  a document on an account, and let an update of `responsibilities`
  through only for the holder of its role. The trigger
  `responsibilities_reader_update()` keeps that update to `status`,
  `completed_at`, `last_completed_on` and `due_date`, on an active item,
  ending `open` or `done`. The page still works out the next date, in
  `rollForward()`. The proxy strips `mute_token` from what a reader gets
  and refuses a query that names it, since that secret mutes someone's
  reminders. A new table is hidden from readers until it is added to
  `READER_TABLES`, and needs its own "read only" policies like the rest.
  Costs and documents show to readers, which Evan was asked about and did
  not change.
* **A person's own details.** `/auth/profile` saves the name and phone
  through `smb_update_self()`, by the login's email in the open building.
  `/auth/email` sends the sign-in email to a new address that
  `smb_email_taken()` says is free, and sets the HttpOnly `smb_new_email`
  cookie for an hour. The code typed in Your account goes to
  `/auth/email/verify`. The link, when it comes back to `/auth/verify` in
  the same browser as that cookie, with the old session still there, does
  the same. Both call `finishEmailChange()`, which calls
  `smb_change_email()`, which moves every People row with the old address,
  in every building. A link opened anywhere else is refused and the
  pending change dropped. The session
  becomes the new address's, the old one is signed out and emailed. Evan
  asked for "update password" too: there are none, and he has been told.
  A superadmin's address is `SUPERADMIN_EMAILS`, so it is refused here, as
  is an Access login.
* **What a role may reach is still the proxy's job.** A board member reaches
  everything in the building, but a write to a `/rest/v1/billing_` table
  needs the manager. Billing
  paths are refused for a building without `billing`. Every
  `/rest/v1/rpc/` call is refused. Only `/rest/v1/`, `/storage/v1/`,
  `/functions/v1/send-reminders` and the billing function's routes pass,
  and any `..` or percent encoding in the path is refused. A change must
  carry the site's own `Origin`. It refuses everything when its environment
  variables are missing. Never let it fall open.
* **The functions get the service key** with `x-smb-building`, `x-smb-email`
  and `x-smb-admin`, which they trust only with that key. The service key
  sees every building, so both functions name the building in every query.
  See Billing and The emails.
* **Superadmins** are the emails in `SUPERADMIN_EMAILS` on the Pages
  project (`ADMIN_EMAILS` is read when it is unset). It is a setting and not
  a table so no building's board can add to it. A superadmin counts as on
  the board of whatever building they open, and like any board member
  manages its billing only while nobody is chosen to. `functions/api/admin/[[route]].js` is theirs
  alone: `overview`, add a building, change one (name, address, billing,
  paused), and decide a waitlist request. Nothing deletes a building.
* **The waitlist.** `/auth/request` saves a row through
  `smb_request_access()`, which allows one pending request per email and
  thirty a day, and emails the superadmins. A hidden field catches scripts.
  Evan asked for sign up by waitlist with approval. Approving calls
  `smb_admin_decide_request()`, which makes the building and its first
  board member, and the person is emailed.
* **Invitations.** Evan asked on 2026-12-08 for the platform admin and a
  building's admin to invite admins, owners and residents. A building's
  admin is its board. `functions/api/invite.js` takes `POST /api/invite`
  from anyone with `who.board`, which a superadmin looking in has, and
  takes the building from the login, never from the request.
  `smb_invite()` adds the person as `board`, `owner` (tied to `p_unit`,
  which must be in the building and is what lets them sign in) or
  `resident`, or finds the one named by `member_id` to email again. Where
  the building does not bill, an owner has no apartment to be tied to and
  is saved as an owner by `lives_here` alone. It
  refuses an email already on that building's People, and more than
  fifty invitations a day from one building, since every building's mail
  leaves from one address. `letter()` writes the email, with a link to `/login` for
  everyone. `invited_at` is stamped only after the email has left, by a PATCH
  with the service key, so a failed email shows as not invited.
  `signed_in_at` is the first time the person opened the building:
  `smb_whoami()` answers `signed_in`, and `/auth/me` calls
  `smb_mark_signed_in()` when it is false. A database from before the
  migration says nothing, which counts as signed in, so nothing is
  written. Any board member may invite an owner to an apartment, though
  only the banking holder ties people on the Billing tab.
* **The platform admin** is `evan@selfmanagedbuilding.com`, set as
  `SUPERADMIN_EMAILS`. Evan asked on 2026-12-08 for that admin to see
  everyone who asked to join, the money that has gone through the site
  broken down by building, by user and by payment, and any building "as
  its admin", but never its passwords. So a superadmin who is not on a
  building's own board is a `guest` there: `whoami()` says so, the building
  token carries `smb_guest`, `/auth/me` answers `secrets: false`, the proxy
  refuses `/rest/v1/account_secrets`, and that table's policy refuses a
  guest's token, which also covers a query that embeds it. Everything else
  in the building is open to them, to read and to change.
* **Coming from Cloudflare Access.** While `ACCESS_AUD` and
  `ACCESS_TEAM_DOMAIN` are set, `identify()` also accepts an Access login
  through `functions/_access.js`, and Sign out then goes on to
  `/cdn-cgi/access/logout`. Once Evan has deleted the Access applications,
  remove `_access.js`, that branch, and this paragraph.
* There is no site password. Evan removed the client side gate on
  2026-11-17. Do not bring it back.
* Sign out is a `[data-signout]` button in the account menu and at the
  bottom of the slide out menu. `signOut()` posts to `/auth/logout`.
* `SUPABASE_JWT_SECRET` is the project's legacy JWT secret. Supabase plans
  to retire the legacy anon and service_role keys, and says the secret
  itself need not change. If the project moves to signing keys, the secret
  must stay as a key Supabase still verifies, or the building token stops
  working. Nothing here was tried against the live project from the
  container, which cannot reach it.

## The address

The site's address is `https://www.selfmanagedbuilding.com`, since Evan
asked on 2026-12-09 to move everything there from `37212th.pages.dev`. The
domain was bought in Evan's other Cloudflare account, so `www` is a Pages
custom domain reached by a DNS only CNAME from that account, and the bare
domain forwards to `www` through a Redirect Rule there. Moving the domain
into the Pages account later changes none of the code.

Four settings carry the address: `CANONICAL_URL` on the Pages project,
which `functions/_middleware.js` uses to send page loads on the project's
own `pages.dev` address to the site; `APP_URL` in the Edge Functions'
secrets, for every link in an email and Stripe's return addresses; the
Site URL in Supabase Auth, for the sign-in email's link; and
`DEFAULT_APP_URL` in both functions, used only when `APP_URL` is unset.
The middleware moves only GET and HEAD on a three label `.pages.dev` host,
so a preview deployment, the one click mute POST in older emails and
local testing stay put. Nothing else in the code names the address: the
Pages Functions take it from the request.

## Data model

Tables: `board_members`, `board_roles`, `vendors`, `vendor_contacts`,
`responsibilities`, `links`, `accounts`, `account_secrets`,
`reminder_settings`, `notifications_sent`, `schedules`, `schedule_slots`,
`schedule_slot_ranges`, `schedule_slot_people`, `fixtures`, `apartments`, the seven
`billing_` tables described under Billing, and `buildings` and
`signup_requests`. Every table but the last two, `notifications_sent` and
`billing_events` has `building_id`, not null, defaulting to
`current_building()`: the token's building, or the only building for the
service key and plain SQL while there is exactly one, else null so a
forgotten building fails and never lands in the wrong one. A new table
needs `building_id`, the "own building" policy and a grant to
`authenticated`, as in `20261208120000_buildings.sql`. `reminder_settings`
and `billing_settings` hold one row per building. They were single rows
with id 1, which the first building keeps. Read them without an id and
update them by the id they came with. A link belongs
to exactly one of a responsibility, a vendor, an account, or a fixture, and
carries a `sort_order` so the board can arrange documents by hand. Adding a
new owner type means a column on `links`, a branch in `linksFor()`, and the
new key in the row built by `saveLinks()`.

`board_members` holds everyone. `on_board` false makes a person a resident:
shown in the Residents group on the People tab and offered on schedule rows.
`boardMembers()` and `onBoard()` are the filters. A role can be held by
anyone on People, since Evan asked on 2026-12-08 for residents and owners
to have responsibilities, so the role dialog lists everyone, the
Responsibilities person filter lists the board and whoever holds a role,
and leaving the board no longer vacates a person's roles. The banking
holder must still be on the board, through `billing_manager_id()`. `lives_here` false, for someone off the
board, makes them a non-resident owner: the Non-resident owners group on
the People tab, never offered on a schedule row, and the person dialog's
title says so. `livesHere()` is the filter, and a board member always
counts as living here. Evan asked for this on 2026-12-02 for Nancy Capozza,
who owns an apartment but does not live in the building.

A responsibility points at a role through `role_id`, and a role points at
whoever holds it through `board_roles.member_id`. Nothing assigns a
responsibility to a person directly, which is the point: when the board
changes, only the role holder is edited. `responsibilities.assignee_id` and
`board_members.position` are dead columns kept for compatibility. Do not
read or write them. `rolesOf()`, `tasksOfMember()` and `memberOfTask()`
resolve a person to their responsibilities, and the email function joins
`role:board_roles(name,member:board_members(id,name,email))`.

`responsibilities.send_reminders` turns due notices on for one item, and is
off by default because many items need nothing done. It is disabled in the
dialog for ongoing items. `mute_token` is the secret in the notice's mute
link.

A vendor's people live in `vendor_contacts`: name, an optional label such
as Billing, email, optional phone, `is_primary` and `position`.
`vendors.contact_name`, `vendors.email` and `vendors.phone` are dead columns
kept for compatibility. `contactEditor` in the vendor modal keeps exactly
one primary while any contact exists, drops rows with no name, and
`saveContacts()` writes them. Only the name is enforced. `contactsFor()`
lists the primary first. The email shows a vendor's primary contact through
`primaryContact()`, falling back to the old columns.

A responsibility can also point at the account or city portal it is done
through, with `responsibilities.account_id`, chosen in its dialog next to
Status. On the Responsibilities table, `refLinks()` names the vendor and
account under the title as `/vendor/<id>` and `/account/<id>` links, which
`route()` turns into that record's dialog. Deleting an account clears it.

**Passwords live in `account_secrets`, never in `accounts`, and encrypted.**
Evan asked for that on 2026-12-08. `functions/_secrets.js` seals each one
with AES-256-GCM as `enc:v1:<iv>:<data>`, under a key derived for the
building from `SECRETS_KEY` by HKDF. The proxy seals the `password` of any
write to `/rest/v1/account_secrets` and unseals what comes back, so the
site and the store know nothing of it. A value the building's key cannot
open comes back null, never as stored. A value without the prefix is from
before and still reads, and `sealAll()` encrypts those whenever a
superadmin opens Admin, without returning anything. A query that filters
on `password` is refused. Without `SECRETS_KEY` the table is refused, and
`secretsAvailable`, from `SESSION.secrets`, hides the field and skips the
read. The operator, who holds the key and the database, could still
decrypt. Only a passphrase kept by each building would close that, and
Evan has not asked for it. Never add a policy for anon there. Passwords
are left out of search. The field is
`type=password` until the eye button is pressed, and resets to hidden each
time the dialog opens. `saveSecret()` upserts only when the value changed.
The camera stream host, port and credentials are still kept out of seeded
data.

`notifications_sent` is read and written only by the email function, so it
also has no policy.

## Billing

Set by Evan on 2026-12-01, to replace Bill.com: fully automated, cheaper
than Bill.com, Stripe for the money. His rules, which are not up for
reinterpretation:

* Every board member can see the building's billing. Only the person
  responsible for banking can change it.
* When that person changes, every board member gets an email.
* A card payer pays the card fee, grossed up so the building receives the
  whole invoice amount. Bank payments carry no fee to the owner.
* The common charges go up 2.2% on February 1 each year.
* No recording or matching payments by hand as the normal path. He turned
  down Zelle for that reason. Record payment exists for the odd check.

**Stripe Connect.** Asked for by Evan on 2026-12-09 and started on
2026-12-11: each building's money goes to its own Stripe account, and the
platform, On The Vine Media, LLC's account, only connects them. Charges are
direct charges on the building's account, made with `STRIPE_PLATFORM_KEY`
and the `Stripe-Account` header, so customers, banks, mandates and payouts
live in the building's account. `stripeFor()` picks the calls for a
building: its connected account when `stripe_connected`, else
`STRIPE_SECRET_KEY` when `stripe_legacy`, which the migration set for 372
12th only, else none, and every Stripe call then fails with "Connect the
building's Stripe account on Billing, Settings first." `canCharge()` keeps
the hourly run to buildings that can take payments.
Connecting is Stripe's OAuth, which Stripe no longer recommends for new
platforms but which is the only way to connect an account that already
exists, as 372's does, and it lets someone open a new account in the same
flow. `/connect` returns the authorize address, with a `state` that is a
time and an HMAC over the time, building and email, keyed by the platform
key, so a code only finishes a connection started by the same banking
holder in the same building within the hour. Stripe sends the board back to
`/billing?code=…&state=…`, `stripeReturn()` takes them out of the address,
and `finishReturn()` posts them to `/connected`. That takes a few seconds,
since it emails each board member, so `stripeBusy` makes the Stripe block
say "Connecting the Stripe account." meanwhile instead of showing Connect,
which Evan took for a page that had not updated. Whatever the answer, it
then reloads billing and only then shows the toast; Disconnect does the
same. `/connected` refuses an account
already on another building, and, while any apartment has a saved Stripe
customer, an account other than the one the customers are in: the
building's earlier `stripe_account`, or for 372 the account
`STRIPE_SECRET_KEY` belongs to. A refused account is deauthorized again.
Only the banking holder on the building's own People tab may connect or
disconnect, never the platform admin looking in. Every board member is
emailed when an account is connected or disconnected, since it decides
where the money goes. A disconnect, from Billing, Settings or from Stripe's
side through `account.application.deauthorized`, keeps `stripe_account` so
the same account can be connected again.
The webhook checks the signature against `STRIPE_CONNECT_WEBHOOK_SECRET`
first, and finds the building by the event's `account`. Failing that it
checks `STRIPE_WEBHOOK_SECRET`, 372's own endpoint, and finds the building
among `stripe_legacy` buildings only. Both carry the same event ids, and
`billing_events` drops a repeat.
`buildings.fee_percent` and `fee_fixed_cents` are the platform's fee,
set by the superadmin with Fee on the Admin page and sent as
`application_fee_amount` by `platformFee()`, only on a connected account
and never the whole payment. It comes out of what the building receives.
The card gross up does not include it. Both are zero until Evan decides.

**Tables.** `billing_units` is one row per apartment, with Stripe's
customer id and the linked bank as `pm_id`, `pm_label` and `pm_mandate`.
`bankLabel()` in the billing function writes `pm_label` as the bank's name
in title case, the kind of account and the last four, such as "Citibank
checking x7890". The apartment's Bank account tab shows it, as Evan asked.
The board's Apartments table says only whether a bank is linked and
whether autopay is on, never which bank, through `bankLinked()` and
`autopayLabel()`, as green Yes or On and grey No or Off pills from
`yesPill()`. Autopay was asked for on 2026-12-02 and the Bank account
column on 2026-12-03, both by Evan.
People are tied to an apartment by `board_members.billing_unit_id`, set on
the Members tab of the apartment's page. An apartment's owners are its people,
by Evan's rule that billing follows what is editable on the site:
`billing_units.name` is their names sorted and joined with " / ". Its
`apartment` is the name of its row in `apartments`, through `apartment_id`
(see Apartments below). Only a record from before that list, with no
`apartment_id`, still takes the lowest of its people's apartments. The trigger
`board_members_sync_units` keeps the database copy in step through
`billing_sync_unit()`, a security definer function, so an edit by any board
member updates it, and the emails and Stripe read it. `syncUnit()` in
`app.js` applies the same rule to the page's copy after a person is saved
or removed. Keep the two alike. With nobody tied, an apartment keeps what
it had. `sortedUnits()` lists apartments by number everywhere, with any lacking
one last. The apartment's page therefore has no name or number to edit,
only tick boxes for its people. The migration of
2026-12-02 made a person of everyone named in an apartment: Ali by his
existing record, Oscar Bastidas as a resident of 5, and Nancy as a
non-resident owner with no apartment number yet. `billing_plans` is a repeating charge and
`billing_plan_amounts` its amount per apartment. `billing_invoices`,
`billing_payments`, `billing_events` (Stripe events already handled) and
`billing_settings` (one row) are the rest. Money is whole cents everywhere.
All seven have row level security on, no policy and no grants for anon or
authenticated, so they only work through the proxy, like passwords:
`billingAvailable` is demo mode or the open building's `billing`. Never add a policy for anon.

**The banking holder.** `billing_settings.manager_person_id` is the board
member chosen as "Managed by" on Billing, Settings, a list of the board.
Nobody is offered only while nobody is chosen, by Evan's choice. Evan replaced the old pointer at a responsibility on 2026-12-14, so
banking no longer follows a role: when the board changes, someone updates
it by hand. `billing_manager_id()` counts the person only while they are on
that building's board. While nobody is chosen, or the chosen person has left
the board, every board member counts as the manager, in `_role.js` and in
the billing function's `whoFor()` alike, so a new building's board can
choose its holder and connect its Stripe account without the platform
admin. Evan set this rule on 2026-12-14. Once a holder exists only they
manage billing, with one exception from 2026-12-15: any board member, not
a resident or owner and not the platform admin, may change who the holder
is, so the building is not stuck when the holder is away. The proxy's
`handsOn()` lets a non-manager through to `billing_settings` only for a
PATCH whose body is exactly `{manager_person_id: "<id>"}`, never null. On
Billing, Settings, `handsOnBilling()` leaves Managed by and Save open for
them while the rest stays locked, and the save sends that one field. The
board is emailed as for any change. Under the list, Evan's line reads
"Every board member is emailed when the billing lead is changed." while
someone is chosen. `manager_task_id` is a dead column: the migration copied
each building's holder into `manager_person_id` and then cleared it.
`manager_member_id` is the holder the board was last told about.
`billing_claim_manager(building)` updates it and answers `changed` to exactly one
caller, who sends the email. The hourly run checks, and the proxy also
pokes `/run?only=manager` as soon as it sees a difference, so the email
does not wait for the hour. The site's `managerMember()` and the
`manager-only` class only decide what to show. The proxy is what enforces
it.

**The function.** `supabase/functions/billing/index.ts` has no imports.
`createBilling(deps, building)` holds all the logic for one building
behind three small interfaces, so `tests/` runs it under Node with stand
ins. Its database is `scopedDb(deps.db, building.id)`, which adds the
building to every read, change and database function call, so no query in
the billing code can forget it. Use `db`, never `deps.db`, inside it. The
handler makes one for the building the proxy names in `x-smb-building`,
`/run` loops over the buildings with `billing` on that are not paused, and
the webhook finds the building from the apartment, payment or mandate the
event names, through `buildingOfEvent()`. Each email carries the
building's name in its header and as the sender, through the `Site` the
builders are given. `restDb()` talks to PostgREST and `makeStripe()` to Stripe's REST API
with form fields. It is deployed with `--no-verify-jwt` because Stripe
cannot send a JWT, so it checks things itself: the webhook by Stripe's
signature, `/run` not at all since every step is safe to repeat, and
everything else by the service key through `isService()`. Do not use
`jwtRole()` there as `send-reminders` does. With the gateway check off, a
forged token would pass it.

**The hourly run**, `/run`, on the New York calendar. At any hour:
announce a new banking holder (but not one chosen where nobody was, by
Evan's choice; `billing_claim_manager` still records them), then, only when `enabled`, apply yearly
increases through `billing_apply_increases()` and make invoices. From
`SEND_HOUR` (9): email invoices with no `emailed_at`, debit autopay, remind
the owners about past due invoices, and tell the banking holder.
Reminders go 1, 3 and 7 days after the due date, Evan's schedule of
2026-12-02, as `REMIND_AFTER`. `reminderStep()` sends each step once, and a
run that missed some sends only the latest due, so switching billing on
late does not send three at once. At `ALERT_AFTER` (7) days the banking
holder gets one email listing every invoice still open, and `alerted_on`
stops a second. An invoice that is processing is not late. `dueDates()` only returns cycles between the lead time and
the due date, so a cycle whose due date has passed is never made. That is
deliberate: switching billing on late must not charge for a month already
collected elsewhere. The unique key on plan, apartment and period stops a
second invoice, and keeps a voided cycle voided.

**The yearly increase.** `amountDue()` gives an invoice due on or after
`next_increase_on` the increased amount even when it is made before that
date. On the date, the database raises the stored amounts and moves the
date on a year. `increased()` in the function and `round()` in the SQL must
agree to the cent, which is why the function works in whole numbers.

**Payment terms.** `billing_plans.issue_days_before` is the plan's payment
terms, chosen in its dialog as On the due date or Net 5, 10, 15 or 30, by
Evan's request. The plan stores the due date and the invoice goes out that
many days before it. A value outside those choices from before still shows
as its own option. A new plan and a new one time invoice default to the
1st of next month, through `firstOfNextMonth()`.

**Paying.** Stripe Checkout collects every bank and card detail, so none
reaches the site. `/setup` is Checkout in setup mode. Its body says
whether autopay was asked for, carried as `autopay` "1" or "0" in the
setup intent's metadata, and `syncSetupIntent()` turns autopay on only for
"1", or for a session from before the split with no value. Add bank
account sends "0" and Set up autopay sends "1", by Evan's choice on
2026-12-03. `makeStripe()` refuses a `pk_` key with a message naming
`STRIPE_SECRET_KEY`, since Stripe's own reply does not say which setting is
wrong.
`/pay` by card is Checkout with a second line, Card fee. `/pay` by bank is
Checkout when no bank is linked, and a direct PaymentIntent when one is.
`cardTotal()` is the gross up: amount plus the fixed fee, divided by one
minus the percent, rounded up. It exists in both `app.js` and the function,
and the function's is the one that counts. Rounding up can leave the
building one cent over, never under.

**Recording what Stripe says.** `syncPaymentIntent()` is the only place a
Stripe payment becomes rows, and it is safe to repeat. It reads the
invoice ids from the PaymentIntent's metadata. A payment row only moves
forward (`FROM`), and the caller whose update changes the row is the one
that sends the receipt or failure email, so the webhook and `/confirm`
racing each other send one. A failure is never inserted, only applied to a
payment that was under way, so a card declined on Stripe's page sends
nothing. `recompute()` sets the invoice from its payments: paid, else
processing, else open. `claim()` takes an invoice from open to processing
in one conditional update before any debit, which is what stops a double
charge. `/confirm` runs when the person lands back on the site with
`?paid=` or `?linked=`, so the page is right without the webhook, but the
webhook is what settles a bank payment days later.

**Autopay tries once.** `autopay_tried_on` is set when the invoice is
claimed. After a failure the owner pays by hand or the holder uses Debit
the bank now. A failed bank payment costs the building $4, so do not add
retries without asking. One debit covers everything an apartment has due,
since Stripe's bank fee is capped per payment.

**The site.** `renderBilling()` draws one of two views, never both. The
board's view is the counters and, under them, five tabs: Apartments,
Invoices, Payments, Recurring charges and Settings. Evan asked for the tabs
on 2026-12-01, because one long page was hard to manage. Invoices filters
by status, apartment and year due, and searches the description, number,
apartment and owners, all at once, in `renderInvoices()`. Payments, from
`renderBoardPayments()`, is every payment, filtered by apartment and year,
with Download CSV, and a payment opens its invoice. Evan removed its table
of totals: each apartment's totals are on its own page. `fillBillFilters()`
rebuilds the apartment and year selects from the data, keeping what was
chosen. They name apartments by number only, never by owner, so the list
holds when owners change. Recurring charges, which Evan renamed from
Repeating charges, is a sortable table, `renderPlans()`: Charge, Repeats,
Terms, Next due, Total and Status. The invoice list follows Bill.com's, by
Evan's choice: Invoice, Apartment, Customer, Type (One time or Recurring
only), Invoice date, Due date, Status, Total and Amount due. `payStatus()` gives Unpaid, Past due, Partly paid,
Processing, Paid or Void, and `paidOf()` and `dueOf()` work out what has
reached the building and what is left from the payments. The invoice
dialog is only the form, for a new invoice or Edit, with no Cancel button
since Close is there. An owner's invoice dialog shows each payment as one
line from `paymentLine()`, such as "Paid 12/02/2026 (Fee: $0.34)".

**An invoice's page.** Opening an invoice on the board's side shows its
page from `renderInvoicePage()`, at `/invoice/<id>`, modelled on Bill.com's
invoice page: the invoice number and type, apartment, customer and amount
due on top, with Edit, Email invoice or Send reminder, Debit the bank now,
Void and Record payment for the banking holder while it is open. Then the
invoice laid out like a printed one, the apartment's account balance, the
payments as a table with a View in Stripe link for each Stripe payment,
and a history built from the invoice's dates and its payments, failures
included. `stripeLink()` uses the test dashboard unless `/me` says
`stripe_test` is false, which the billing function sets from the key.
Send reminder, offered once the due date has passed, makes `/send` send
the past due email instead of the invoice and record `reminded_on`. Back
returns to the list, the apartment or the charge it was opened from.

**A recurring charge's pages.** Opening a charge shows a read only page,
`renderChargePage()`, at `/charge/<id>`, like Bill.com's recurring
invoice: the charge, status, next due with the day its invoice goes out,
and total, with Edit recurring, Pause or Resume, and Delete for the
banking holder. Then the schedule, the amounts by apartment with a total,
the next three cycles from `planCycles()`, and the invoices made from it.
Edit recurring and Add recurring charge open the form as a page,
`#billing-charge-edit`, at `/charge/<id>/edit` and `/charge/new`, in
sections Charge, Schedule and Amounts. The increase sits behind an
Automatically increase box, as Evan asked on 2026-12-02: every so many
months (`increase_months`), by a percent (`increase_percent`) or a dollar
amount added to each apartment (`increase_kind` "amount" with
`increase_cents`), from the first increase date. The form's fields are
Every, in months, Increase by (the number), Unit (Percent or Dollars) and
First increase on. The first date is kept as entered in
`increase_starts_on`, so the form never changes on its own, as Evan asked.
`next_increase_on` is the next increase to apply, which the billing run
moves on after each one and the charge's page shows. Saving keeps it
unless the start or the months changed, when it becomes the first date on
the new schedule from today, so a past increase is not applied again.
`amountDue()` in the function, `billing_apply_increases()` in the
database and `planAmountOn()` on the site apply the same rule, so keep
them alike. Before migration 20261203120000 every increase was a yearly
percent, which is what the new columns default to. In the form the amounts are a table of apartment,
customer and amount whose total follows the typing. A new charge picks
Active or Paused in its Status select. There is no Active box and no
dialog any more. `chargePage` and `chargeEdit` hold the place. In
`renderBilling()` an invoice's page wins, then a charge's, then an
apartment's, then the list.

**An apartment's page.** Clicking an apartment opens its page in place of
the list, from `renderUnitPage()`, at `/apartment/<id>` or
`/apartment/<id>/<tab>`: All apartments to go back, a summary of owners,
apartment, balance due and paid this year, then Members, Bank account,
Invoices and Totals. Evan asked for it on 2026-12-02 in place of the
apartment dialog. Members lists only the people tied to the apartment, as
Evan asked. The banking holder has Remove on each and an Add a member
select of everyone else, naming where a person is tied now as
"(now Apt 1)", and each change saves at once. The select lists the people
whose People apartment is this one, then people with no apartment, then
everyone else by apartment number and name, with an `<hr>` between groups,
as Evan asked. Firefox draws no line there, which is harmless through `tieMember()`. People are added and edited on the People tab: Evan
removed Add a person and Edit from the apartment, so do not bring them
back. Bank account says whether autopay is on and whether a bank is
linked, never which. Totals is invoiced and paid by year. `unitPage` and
`unitTab` hold the place, the Billing tab or any billing sub tab goes
back to the list, and closing an invoice opened from the page stays on
it.
`downloadCsv()` builds both the board's and an owner's file. `setBillTab()` shows
one panel, `BILL_TABS` names them, and the address carries the tab as
`/billing/invoices`, with plain `/billing` for Apartments. They are a
`tablist`: the arrow keys, Home and End move between them, and only the
tab in use is a Tab stop. They use `.subtab`, not `.tab`, which
`showView()` owns. Put a new billing section on a tab of its own, not under
another one. The owner's view is
`renderMine()`, the signed in person's own apartment from `ME`: a summary
from `mineSummary()`, then four tabs, Invoices, Payments, Totals and
Account.
Evan asked for the tabs on 2026-12-02 and then dropped the Upcoming tab
for the summary. The summary is a `dl` of four facts: the owners, one to
a line so no name breaks in the middle, the apartment, the balance due,
red with Past due when anything is late, and the next payment with its
due date. It is a row of four on a wide screen, two by two below 900px,
and label and value rows below 560px. Under it, while anything is open,
"Pay $X by bank" and "Pay $Y by card", worded alike as Evan asked on
2026-12-11, with the card total including its fee, pay every open invoice at once, oldest first
and at most ten, through `payableInvoices()` and `data-invs`. The next
payment, from `nextPayment()`, is the soonest open invoice not yet past
due, or else the first of `ME.upcoming`, from `upcomingCharges()` in the
billing function: the next three cycles of the active repeating charges
with an amount for the apartment, skipping any period already invoiced,
voided included, with the yearly increase applied by `amountDue()`. Demo
mode gets a rough copy from `demoUpcoming()`. The tabs work like the
board's: `MINE_TABS`, `setMineTab()`, a `tablist` with arrow keys, and the
address `/mine/<tab>`, with plain `/mine` for Invoices, since the emails
link there. `renderMine()` rebuilds them all on each render and `mineTab`
survives it. Invoices and Payments are sortable tables. An invoice opens `openMineInvoice()`, a read only dialog
with its payments, the pay buttons while it is open, and Print.
`printDialog()` marks the dialog `print-target` and the body
`print-dialog`, and the print stylesheet hides everything else until
`afterprint`. Payments has Download CSV, built in the browser by
`downloadPaymentsCsv()`. Totals, from `mineTotals()`, is what
reached the building each year and the card fees, of succeeded payments
only, on its own tab by Evan's choice. Account is Bank account, the bank's
name with Remove bank or an Add bank account button, then Autopay, the
switch or a Set up autopay button when no bank is linked, then the owners from `ME.unit.owners` and the billing contact from
`ME.contact`, the banking holder, which `/me` sends because an owner
cannot read the People tab, each with email and phone. Your details
changes the signed in person's own name and phone through `/profile`,
`saveProfile()` in the function, which writes only their own
`board_members` row, found from the signed in email. The email is shown but
not editable, by Evan's choice on 2026-12-02: it is the sign in, so the
board changes it on the People tab. Your details is the email first, with an info button whose
tooltip names the billing contact to ask, then Name, then Phone, each on
its own line. The tooltip shows on hover and on focus, so a tap or the
keyboard reaches it too. Other owners leaves out the signed in person, and
Billing contact is left out when it is them, both by Evan's choice. A new name reaches the apartment through the
`board_members_sync_units` trigger, and a board member's copy of the
People tab is patched at once. The autopay switch is disabled while its
change saves, with Saving in the toast, since a second click used to race
the first. The page shows the new state as soon as the function answers
and reloads in the background. `renderMine()` puts focus back on the
control that had it, by id, after any rebuild. Pay by bank, Pay by card
Add bank account and Set up autopay show Processing... in the toast at once, as Evan asked,
since the function and Stripe can take a few seconds. `toast()` takes a
third argument that keeps such a message up until the next toast. `billAction()` handles every button on the
page and in the invoice dialog. Coming back from Stripe, `finishReturn()` opens Account
after a bank was linked, so autopay shows, and Invoices after a payment. An owner
who is not on the board only ever gets the second. A board member tied to
an apartment has Billing as a group in the menu, All apartments
(`data-tab="billing"`) and Your apartment (`data-tab="mine"`), since Evan
asked on 2026-12-09 to stop switching between Board member and Apartment
owner in the account menu. Everyone else has the single `.tab-billing-one`
entry, and `renderBilling()` hides whichever does not apply. Pressing
Your apartment calls `setOwnerView(true)`, which sets `viewAs` and shows
the Billing view, where `ownerView()` makes the page their apartment.
Pressing All apartments, or any address but `/mine`, sets it back.
`showView()` marks `mine` as the open page while the Billing view shows
their apartment. The address reads `/mine`
there. `route()` opens it, and leaves
it for any other address. Stripe sends people back to `/mine`, and the
emails to owners link to it, while the emails to the board link to
`/billing`, through `to` in `noteHtml()`. Forms are locked with `lockForm()` for anyone but the
holder. `invoiceState()` works out past due from the due date. It is never
stored. After anything that changes at Stripe, `refreshBilling()` reloads
the billing tables and `ME`. In demo mode `demoBilling()` stands in for the
function, and `?as=owner` or `?as=board` previews the other two roles.
Tying a person with an email to an apartment is all it takes for them to
sign in.

**Emails.** The billing function builds its own through `noteHtml()`,
which copies the look of `send-reminders`. Keep the two in step. They
carry no mute link.

**Going live** means clearing the test customers and bank ids first, since
they do not exist in live mode. README.md, "Billing", has the SQL.

**Stripe's API version.** The account is on `2026-11-18.endive`. Since
`2026-09-30.endive`, Stripe refuses `payment_method_types` on Checkout
Sessions, PaymentIntents and SetupIntents. Every call here sends
`allowed_payment_method_types` instead, which only narrows what is switched
on under Payment methods in the Dashboard. Never bring the old parameter
back, and check Stripe's changelog before adding a new call. The tests
fail if any call sends it.

Fees, checked 2026-12-01: bank 0.8% capped at $5, instant bank link $1.50,
failed bank payment $4, dispute $15, card 2.9% plus 30 cents. Stripe
Invoicing and Stripe Billing would add 0.4% and 0.7%, which is why invoices
and schedules live here and Stripe only moves the money. Do not switch to
either without flagging the cost.

## Migrations

Schema lives in `supabase/migrations/`, applied with `supabase db push --remote` (the CLI
now targets the local stack without `--remote`) or by
the dashboard GitHub integration with "Deploy to production" enabled.

* **Never edit an applied migration.** Add a new timestamped one. The project
  is linked and pushed, so assume everything already ran.
* Data migrations must be re-runnable. The existing ones use anti joins on a
  natural key, or only touch rows that have nothing yet, so replays never
  duplicate rows and never resurrect rows deleted in the app.
* `supabase/reminders-cron.sql` is intentionally not a migration, because
  it embeds the project ref and anon key. It schedules two hourly jobs, the
  emails and the billing run. `lockdown.sql` is gone: the buildings
  migration drops every "open access" policy itself.
* The first two migrations still contain em dashes in comments and in starter
  rows that a later migration deletes. They are applied, so they are left
  alone rather than edited.

Pricing, checked 2026-08-31: deploying from GitHub to production is free on
any plan. Preview branches are Pro only at $0.01344 per branch per hour. Do
not enable branching without flagging the cost.

## The emails

One Edge Function, `supabase/functions/send-reminders/index.ts`, sends all
of them through CloudMailin's API,
`https://api.cloudmailin.com/api/v0.1/<username>/messages` with the API key
as a Bearer token. Each email is sent as its building's name at the
`FROM_EMAIL` address, through `senderFor()`, and the header shows the
building's name beside the product's mark, through `setBuilding()`. The
hourly run goes through the buildings that are not paused, one at a time
in `forBuilding()`, and names the building in every query. A preview or
Send now is for the building in `x-smb-building`. `?mail=1` sends one of
the site's own emails, the waitlist notice or the welcome to a new
building, or an invitation, for the Pages Functions, which have no mail keys. It needs the
service key. Secrets: `CLOUDMAILIN_USERNAME`,
`CLOUDMAILIN_API_KEY`, `FROM_EMAIL`, `APP_URL`. Resend is gone. Since
2026-12-09 the live project sends from `evan@selfmanagedbuilding.com`,
through a CloudMailin account for selfmanagedbuilding.com, by Evan's
choice, so replies to any building's email reach him. Its SMTP username
and password are the API's username and key, and Supabase Auth sends the
sign-in emails through the same account over SMTP. `DEFAULT_FROM` in both
functions is still the old 372 address and only applies when
`FROM_EMAIL` is unset.

The cron in `reminders-cron.sql` runs hourly. `localParts()` turns the
moment into the New York date, hour and weekday, and the builders receive
that date at midnight UTC, so their UTC getters read the New York date.
That is what keeps 7AM at 7AM through daylight saving time. Do not go back
to a daily cron at a fixed UTC hour.

* **Monthly summary.** At `SUMMARY_HOUR` (9) on `send_day_of_month` when
  `reminders_enabled`. `last_sent_at`, compared on the New York date, stops
  a second send.
* **Due notices.** At `NOTICE_HOUR` (9) when `due_notices_enabled`.
  `noticeKind()` gives 7 days before, the due date, and every 7 days after.
  `buildDueNotices()` groups by the holder's email, so one email can list
  several items, each with its own mute link.
* **Schedule reminders.** When `schedule_reminders_enabled`, for every
  schedule whose `remind_days` include today's weekday and whose
  `remind_hour` is this hour. `scheduleItems()` finds the people on rows
  covering today, leaving out muted people and people with no email.
  `buildScheduleReminder()` sends one email per person.

Notices and schedule reminders are recorded in `notifications_sent` keyed by
kind, row id, recipient and date, and checked before sending, so a retried
or repeated hour never sends twice.

Mute links go to `APP_URL/mute?t=<token>`. `functions/mute.js` looks the
token up in `responsibilities.mute_token` and then
`schedule_slot_people.mute_token`, shows the current state and one button,
and flips `send_reminders` or `muted`. A GET never changes anything, because
mail scanners open links. A POST with `List-Unsubscribe=One-Click` mutes
directly, and single item emails carry `List-Unsubscribe` headers for it.
`/mute` needs no login, since residents have none. The email logo is
`/mute/logo.png`, a copy of `apple-touch-icon.png`.

`?dry=1&kind=summary|due|schedule` returns the built email, HTML included,
and never sends or records. When nothing of that kind goes out today it
builds the next one, through `nextNoticeDate()` or `nextScheduleDay()`, and
says so in `note`. When none is coming, it builds a sample from real rows
through `sampleDueNotice()` and `sampleScheduleReminder()`, and `note` says
it is a sample and whether that kind is switched off. A preview must always
show an email: Evan found blank previews while the switches were off. `?force=1` sends the summary now. Both need the service
key, checked by `isService()`, which the proxy supplies. **A
preview must never be gated by the send checks.** The switches, the hour and
the already sent guards decide whether to SEND, and `dry` skips them all.

The summary's structure: a header with the logo, the name and three
counters, then a Schedules table naming the rows that touch the month ahead
and the month after, through `slotsInMonth()`, as apartment and people with
the period under it, then one table listing everything overdue, due in the
month ahead and due in the month after, then "Coming up later", the
`LATER_MONTHS` (six) months after that. There are no detail cards, Evan
found them a repeat of the table. Empty sections are left out, and there is
no footer, by Evan's choice. On or before the 20th the detailed month is the
current one, from the 21st it rolls to the next, through `coveredMonths()`.
If that rule changes, change README.md too.

Everything in an email that names something on the site links to it,
through `a(path, inner)` and `href(path)`, which build `APP_URL/path`:
the logo to the home page, counters to `/dashboard` or `/tasks`, each
responsibility to `/task/<id>`, each person to `/member/<id>`, each schedule
to `/schedule/<id>`. `setSite()` sets the address at the top of each
builder.

The look copies the site: the same red, amber, blue and green, pills, cards
with a coloured left edge. `TONE` holds the colours. Layout is tables with
inline styles because mail clients ignore stylesheets. `toPlain()` builds the
plain text part, keeping only mute link addresses.

`days_ahead`, `cooldown_days` and the per person `delivery_mode` of the
summary are leftovers. The summary goes to `digest_email`, set by migration.
Due notices are the per person email now.

The Notifications tab has one block per kind: the summary's Monthly or Never
radio, day and recipient line with Preview and Send it now, then On or Off
with a Preview for due notices and for schedule reminders, and one Save.
Evan asked for the recipient control to come back later.

The builders are pure on purpose. There is no Deno in the container. To
test, copy `index.ts` without the `npm:` import line and import it from a
script run with `node --experimental-strip-types`.

## Home

**Getting started** sits above everything on Home, asked for by Evan on
2026-12-11 for all four kinds of person. It is a checklist, his choice over
a guided tour, and `guideSteps()` builds it by role, each step ticked off
from the data rather than by the person:

* Anyone on People: a phone number on their own row.
* The board, in this order: an apartment on the Apartments page, a role
  with a holder, someone else on People invited or signed in, a
  responsibility, a vendor, any kind of email switched on, and with billing
  on, a banking holder, a connected Stripe account (or 372's own key) and
  an apartment with an owner tied to it. Apartments come first because a
  person's apartment is chosen from that list, as Evan asked on 2026-12-15.
* A resident or an owner: the Responsibilities page when they hold one,
  Schedules when they are on one, and People, each done once opened.
  `showView()` records the pages opened through `guideSeen()`.
* Anyone tied to an apartment while billing is on: a linked bank and
  autopay, from `ME.unit`.

Evan's layout, 2026-12-15: a line with "Getting started 8 of 12" on the
left and "Next step:" with the first step left on the right, then a full
width green bar. The title is `#guide-toggle`, a button in the heading
with `aria-expanded`. The bar is a button too, out of the tab order and
hidden from screen readers, so a mouse can press it. Either one opens or
folds the steps, kept as `st.open`, folded by default. The list's top
border is the full width line under the bar. Each step left is a whole
row button (`.guide-row`) to the page where it is done, or Your account,
and done steps are plain rows. No arrows and no Hide, by his choice. It
disappears once every step is done. The foot of the menu,
`[data-nav-guide]` in both the side menu and the phone menu, only has Take
the tour. `renderGuide()` draws it all, and `showView()` calls it on every
page. The state lives in localStorage under the building and the person,
so it is per browser, which is enough for a list that ticks itself off
anyway.

**The tour.** Evan found the list was not a tutorial and chose a guided
tour. `tourSteps()` builds it by role: a welcome, Home, the menu,
Responsibilities, Schedules, Apartments (the board only), People, Vendors,
the Building group, Billing
(the board's, or an owner's own apartment), Notifications when they see
it, search, the account button, then Getting started and Take the tour at the foot of the
menu. Each step has a path, which `tourGo()` opens (null stays put, "" is
Home), a list of selectors whose first visible match is ringed, falling
back to the phone's menu button, and a sentence or two. `placeTour()` puts
the card below, above, right or left of the ring where it covers nothing,
else in the corner, and in the middle over a dimmed page when nothing is
ringed. On a phone the stylesheet docks it at the bottom. While it runs
`#tour-mask` takes every click and `tourKey()` keeps Tab in the card and
stops every key reaching the page. Escape or Skip tour ends it the way
Finish does: on Home with Getting started up, even when done, and the
focus on its heading. It starts by itself when `/auth/me` says
`role.first`, the first time this person opens this building, unless this
browser has toured already. Starting it resets the pages to look at, which
the tour then opens. A change to a page's layout may need its step's
selectors changed.
A new kind of setup worth guiding goes in `guideSteps()` with a test of the
data that says it is done.

Home is figures and tables, since Evan found the cards hard to follow on
2026-12-09. `#stats` is one strip of five figures, label over number,
divided by hairlines: the `.stats` rules at the end of `style.css` draw it
with a 1px gap over the border colour, and Billing's and Admin's figures
use the same strip. Under it `dashTable()` draws each table:
Needs attention (overdue then due in 30 days, with Due, Status in words
from `dueWords()` and the Done button from `doneButton()`), then a grid of
Coming up (the next eight), Recently completed (six), Ongoing and No date
set. Each row's title is a `.row-open` button and the row has
`data-task`, so the delegated click opens the responsibility. An empty
table is a line saying so. On a phone the Due date and Done columns go,
since the status words say when and the dialog has Done.

## The frame

A fixed menu down the left, `#sidenav`, with the page beside it in
`#shell`. The menu's top shows the building's name over the product's. Its
pages are Home, Billing (a group of All apartments and Your apartment for
a board member who owns), then the Tasks group (Responsibilities,
Schedules), the Directory group (People, Apartments, Vendors), the Building group (Fixtures,
Accounts) and the Settings group (Notifications, and Admin for a
superadmin). Evan asked on 2026-12-09 for headings and pages to be told
apart and for the groups to stay closed until opened. A group is a
`.nav-group` with a `.nav-toggle` heading, which has a chevron and
`aria-expanded`, over its `.nav-items`. Only the open page's group starts
open: `showView()` opens it through `setNavGroup()`, which also keeps the
left menu and the phone's in step, and otherwise a group stays as it was
left. `syncNavGroups()` hides a group with none of its pages left for this
person and marks a closed group holding the open page with `has-active`.
Call it after hiding or showing any `.tab`. The pages at the top level
are as dark as the headings, and the pages inside a group are quieter. The top bar holds the search box and
the account menu. The page's name is an `h1` over its content, set by
`setPageTitle()`. Below 1024px the menu is hidden and a hamburger opens the
slide out copy, `#sidebar`. Add responsibility lives on the
Responsibilities toolbar, by Evan's choice. The `data-tab` keys and the
addresses did not change when the pages were regrouped: Home is still
`dashboard` and People is still `board`.

Search is `#global-search`, a combobox with its results in a listbox under
it. `searchItems()` lists every record in `S` with the address that opens
it, and `searchFor()` keeps those containing every word typed, names that
start with the words first. Arrow keys move, Enter or a press opens through
`route()`, Escape closes, and `/` jumps to the box from anywhere that is
not a field. A new kind of record needs a line in `searchItems()`.
Passwords are never in it. `searchPages()` adds the pages, read from the
menu so only pages this person can open are offered, with `PAGE_WORDS`
for other words that find them, then Billing's and Admin's sub-pages and
Your account, which opens its dialog. A page comes before a record that
matches as well. A superadmin with no building has no search box.

Sign in and Request access carry Cloudflare Turnstile, which Evan asked
for on 2026-12-09. `functions/_turnstile.js` is off until both
`TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are set, and then
`/auth/start` and `/auth/request` refuse an answer that Cloudflare does not
pass, one made for the other form (`action` is `login` or `request`), or
any answer when Cloudflare cannot be reached. `/auth/me` hands a signed out
page the site key, and `showTurnstile()` loads Cloudflare's script only
then and draws the check in `#login-ts` and `#rq-ts`, in `interaction-only`
mode so it takes no room unless Cloudflare asks the person something.
`turnstileAnswer()` waits up to ten seconds for an answer, and
`resetTurnstile()` asks for a fresh one after each send, since each is
good once. The code step and the emailed link need no check.

Signed out, the site is three pages drawn by `showPublic()`: the homepage
at `/`, then `/login` and `/request`. The homepage is one line, a Request
access button and `home-dashboard.png`, then four `.pub-feature` sections,
each a heading, one sentence and a picture from `pictures/`, the picture
side alternating and stacking under the text on a phone, then Request
access again. Evan asked for the sections on 2026-12-11. The sentences
describe only what the site does today. Any other address is a link into
the site, so it shows the login and keeps its place for afterwards.
`tests/home-pictures.mjs` makes all five pictures from demo mode, swapping
the sample names in `app.js` for ordinary ones before the page runs so
names, first names and initials agree, and hiding Getting started. Run it
again when the look of Home, Responsibilities, Billing, Schedules or People
changes, and add a name to its list when the demo data gains one. In demo mode `/home`, `/login` and `/request`
show these pages, and `/admin` shows the Admin page with sample buildings.
`terms.html` and `privacy.html` are plain pages at `/terms` and `/privacy`,
linked from the signed out pages' footer and under the Request access
button. They describe what the site really does, so change them when that
changes: a new company that handles data, a new kind of record, a fee.
The operator they name is On The Vine Media, LLC, Evan's company, under
New York law, and the contact is `legal@selfmanagedbuilding.com`, all
confirmed by Evan on 2026-12-08. No lawyer has read them yet.
Their prose is one paragraph to a line, by Evan's rule for HTML.

The Admin page has three tabs, `/admin`, `/admin/waitlist` and
`/admin/payments`, through `setAdminTab()`. Buildings has View as admin,
which is `openBuilding()`, and Fee. Billing and Status are switches drawn by `switchBtn()`, as Evan asked on 2026-12-14: `role="switch"` with `aria-checked`, named for the building, On or Active with a check mark on its right in a green outline when on, Off or Paused plainly when off. Pressing Status pauses after a confirm, or resumes. Use `switchBtn()` for any other on or off setting there. Turning billing on asks nothing, since a building takes no payment until it connects its own Stripe account. The Stripe column names the connected account, or says Own key for 372 12th before it connects. Waitlist lists
every request, the waiting ones first. Payments comes from
`smb_admin_payments()`, fetched when its tab first opens, and
`renderAdminPayments()` totals what was paid and shows it by building, by
apartment or payment by payment, from `adminPay`. Processed counts bank
and card payments that succeeded. Payments a board recorded itself are
shown apart, since they did not go through the site. A payment belongs to
an apartment, not to a person, so "by user" is by apartment with its
owners' names.

`MENU_BELOW` in `app.js` matches the breakpoint in `style.css`. The
tabs exist twice in the markup, once in the left menu and once in the slide out copy,
and `showView()` keeps both copies in sync by `data-tab`. `showView()` also
writes the tab to the address as a path, `/name`, with plain `/` for the
dashboard, through `setAddress()`, and `route()` reads it on load and on
`popstate`: `/tasks` opens a tab, and `/task/<id>` (also vendor, account,
member, role, fixture, schedule) opens the tab with that record's dialog on
top, including `/invoice/<id>`. `ROUTES` maps each kind. `/billing/<tab>`
opens a tab inside Billing and `/mine/<tab>` one of the owner's. The
emails' links depend on this, so keep the names stable. Evan asked on
2026-12-02 for paths instead of `#`, so a reload stays put. Cloudflare
Pages serves `index.html` for any path that is not a file because the site
has no `404.html`: never add one. Every file the page loads is on an
absolute address, such as `/style.css`, or it would break under
`/billing/invoices`. A route name must not be a file, a folder, `api`,
`mute` or `cdn-cgi`. Links inside the site carry `data-route` and change
the address with `pushState` instead of reloading. Emails sent before the
change link to `#tasks` and the like: `adoptOldHash()` turns a `#` that
names a route into the path, on load, on `popstate` (which a new `#` fires
before `hashchange`) and on `hashchange`, and leaves any other `#`, such
as the skip link's, alone. The logo and name in both places are a `.brand-home`
link back to the dashboard. Escape closes a dialog first and only falls
through to the sidebar when no dialog is open. The sidebar is unhidden
before the `open` class is added on the next frame, otherwise the slide in
animation does not run.

## The building's name

The board renames its own building on Settings, General (`#view-general`,
`/general`, hidden from readers). It posts to `functions/api/building.js`,
`POST /api/building {name}`, which allows the building's board and the
platform admin looking in, collapses spaces, saves only `buildings.name`
with the service key and clears the role cache. The page then updates
`SESSION.building`, the session's building list and every
`[data-building-name]` through `applySession()`. Evan asked on
2026-12-15. The address and the rest of a building stay on Admin.

## Apartments

Asked for by Evan on 2026-12-15, so a building with apartments like 1R or
30-B is set up before its people. `apartments` holds one row per
apartment: `name` as typed with "Apt" in front dropped by the trigger
`apartments_tidy`, unique in a building ignoring case. It is open to the
board like any table and read only for residents and owners, who do not
load it. The page is `#view-apartments`, `/apartments`, in the Directory
group, hidden from readers by `applyRole()` and `route()`. It is a table of
each apartment and the people in it (by People apartment or tied as an
owner, `peopleOfApartment()`), sorted by `compareVals()`, which compares
numbers inside names, so 2 comes before 10 and 1R after 1.

Add apartment opens `#apartment-modal`, which takes several names
separated by commas and refuses one already on the list. Opening a row
edits its name, and Remove shows only when `apartmentRemovable()`: nobody
in it and no invoices. The database refuses the same in
`apartments_before_delete`.

`apartments_after()`, a security definer trigger, does the rest so any
board member can add one without being the banking holder. A new apartment
ties the `billing_units` row with the same name and no `apartment_id`, or
makes one with an empty `name`. A rename carries the new name to that
row, to `board_members.apartment` and to `schedule_slots.responsible`,
matched ignoring case and "Apt". Deleting one cascades to its billing
row. `applyApartment()` in `app.js` does the same to the page's copy, so
demo mode behaves alike. Keep the two in step.

`board_members.apartment` and `schedule_slots.responsible` stay text, so
everything that shows "Apt 5" is unchanged. The person dialog, the invite
dialog and each schedule row choose from `apartmentOptions()`, a select
of the list that also keeps a saved value that is not on it. The person
dialog says so and links to Apartments when the list is empty. The
migration made an apartment of every apartment already on People, on
schedule rows and in billing, for each building.

## Responsibilities toolbar and People tab

The toolbar row is search, the Filter button, then Add responsibility pushed
to the right. The three filter selects sit in `#filter-panel`, hidden until
Filter is pressed. Hiding the panel does not clear the filters, so the
button reads "Filter (2)" while any are set.

Statuses are Active, Complete and Canceled. They are stored as `open`,
`done` and `canceled`, with the old words kept in the database so a site or
function from before the change still reads them correctly. Use
`isActive()` and `STATUS_LABEL`, and never show the stored word. There is no
in progress status and no overdue status. Overdue is only ever the red due
date. A repeating item is always active, since completing it rolls it
forward, though it can be canceled.

The status filter defaults to Active, so the table opens on active items
only, and only another choice counts toward "Filter (2)". The status badge
shows only under All statuses. In the Active view the last column holds just
the done button under a visually hidden heading, and in the Complete and
Canceled views that column is hidden through `data-view` on the table. The
dashboard, the role and member counts and the emails all count active items
only.

The table is kept sparse on purpose. Columns are responsibility, assigned
to, due, last done, cost and status. There is no category column, though
the category filter remains. Assigned to is the holder's first name only,
with no role, surname or picture. Dates go through `shortDate()`: the day in
the current year, otherwise just the year. An overdue date is red and bold,
with a visually hidden "Overdue" in front and the full wording in `title`.
The done button sits under the status badge, a green outlined check with
the word Done and the accessible name "Mark done". Evan asked for a check
mark there. It is an inline SVG, in keeping with the no emoji rule. Evan
also asked for it to be small, so at 30px tall it is the one control below
the 44px target. Do not grow it back.

Headings sort every table: Responsibilities, Billing's Apartments and
Invoices, and each schedule. A heading is a `th[data-sort]` holding a
button. `sortRows(rows, sort, values)` sorts by the state's key and
direction, `markSort()` sets `aria-sort` on the headings, which drives the
arrow, and `onSortClick()` binds the headings by delegation and puts focus
back on a heading when the render rebuilt its table. `compareVals()` puts
empty values last either way and reads numbers inside strings as numbers,
so Apt 2 comes before Apt 10. Rows arrive in the table's usual order and
the sort is stable, so ties keep it. The states are `taskSort`, `unitSort`,
`invoiceSort` and one per schedule from `scheduleSort(id)`. With no key a
table keeps its usual order: for tasks, open items by due date, then done
ones; for a schedule, the order set by dragging, since a heading only
changes the view. A yearly schedule period sorts by where it falls this
year. In a number column the arrow sits left of the label so the label
lines up with the figures.

Cards are kept short, by Evan's choice, with the rest in the dialog a card
opens. A vendor card is company, service, website and the primary contact's
email. An account card is name, category and website, never the password. A
fixture card is the swatch, name, brand and number. Do not add lines back.
Since document chips are no longer on cards, each saved row in the document
editor has an Open link.

The People tab, renamed from Board by Evan on 2026-12-02 because it holds
residents and owners as well, has a Roles grid, a Board members grid and,
when there are any, Residents and Non-resident owners grids. Inside it is
still `board`: `data-tab`, `#view-board`, `renderMembers()`. Its address is
`/people`, and `route()` still takes `/board` for older links. Add resident or
owner and Add board member open the same dialog with the "On the board" box
unticked or ticked. The title follows the boxes: board member, resident, or non-resident owner when "Lives in the building" is unticked. Invite,
the toolbar's primary button, opens `#invite-modal`: name, email, Invite
as, then an apartment select and "Lives in the building" for an owner, or
a free apartment field otherwise, which an owner also gets where the
building has no apartments to choose. `inviteCall()` posts
to `/api/invite` and the page pushes the returned row into `S.members`,
so the page never inserts an invited person itself. `demoInvite()` acts it
out in demo mode. A tile shows an Invited badge while `invitePending()`:
invited and not yet signed in. The person dialog's
`#mf-invite-row` sends the invitation again until `signed_in_at` is set,
and asks for a changed email to be saved first. A role
card is the role and its holder, and opens the role modal. A person tile is
the picture, name, apartment, email and phone, with no role and no count.
It is a `div`, not a button, because the email and phone are links: the
name is a button whose hit area is stretched over the whole tile and opens
the person, and the links sit above it. The Responsibilities person filter
goes by member through `memberOfTask()`, not by role, and Unassigned covers
vacant roles too.

## Colour

Evan asked on 2026-12-08 for fewer colours and less styling. Colour now
only says something: red is overdue, amber is due soon, green is done or
on, and blue is the one thing to press or the page that is open. The block
headed "the plain look" at the end of `style.css` does this by overriding
what came before: the tone classes (`tone-amber`, `tone-blue` and so on)
are still in the markup and in `ACCOUNT_TONE` and `FIXTURE_TONE` but set
nothing, section headings are small grey capitals, cards have one thin border and no coloured edge, tables
have white headings, and nothing has a shadow but the menus that float.
Do not add tints, coloured edges or shadows back. Sortable headings and
search results use `--hover` or `--primary-soft` when hovered. Anything new
must meet AA.

## People's pictures

`avatar(m)` draws a person's Gravatar over the first letter of their first
name. The hash is a SHA-256 of the trimmed, lowercased email, worked out by
`hashEmails()` before the first render and after a person is saved, since
hashing is async and rendering is not. The request uses `d=404`, and a
capture phase `error` listener removes the image and remembers the hash in
`noGravatar`, so the letter shows and the request is not repeated. This
sends a hash of each person's email to gravatar.com. A vacant role shows
the first letter of the role, and an unassigned item shows NA.

## What a resident or an owner sees

`reader()` is true for a login that is on People but not on the board,
from `SESSION.role`. `myId()` is their People row. `applyRole()`, run from
`renderAll()`, puts `read-only` on the body and hides the Accounts tab,
and the Notifications tab and its Settings label unless `seesNotices()`:
the board, or a reader who holds an active responsibility or is on a
schedule row. `renderBilling()` hides Billing from a reader who is not an
owner. The store's `load()` skips the accounts, the passwords and the
billing tables for a reader, which the proxy would refuse.

The `read-only` class hides the add buttons, the schedule cards' Edit and
the invitation row. A record's dialog still opens: `openModal()` calls
`lockModal()` for the ids in `RECORD_MODALS`, which disables every field,
hides every button in the body, drops "Edit" from the title and puts focus
on Close. The Done button shows only on rows where `memberOfTask(t)` is
`myId()`. `route()` sends a reader's billing addresses to `/mine` when
they own and to Home when they do not, and `/accounts` to Home.

An owner used to get the apartment page alone, with the menu hidden by
`owner-mode`. Now they get the frame, and Billing in it is their
apartment: `ownerMode()` still means "billing shows my apartment".
`owner-mode` is left only for `showNone()`, the page that says a login
opens nothing.

For a reader the Notifications page is `#my-notices`, from
`renderMyNotices()`, in place of the board's form: the address the emails
go to, a Due notices table of the responsibilities they hold and a
Schedule reminders table of the rows they are on. Emails reads On only
when the building's switch and the item's own are both on.

Your account, `#me-modal`, opens from the account menu for anyone with a
People row: name and phone through `/auth/profile`, and Change email,
which asks for the new address, then for the code, or for the link to be
opened in the same browser. The page then opens as the new address. A superadmin has no Change email.

Demo mode shows both with `?as=owner` and `?as=resident`. The sample owner
is the President, so some rows have Done, and the sample resident is on
the trash schedule, so both see Notifications.

## Account menu

`#user-btn` at the right of the top bar is the signed in person: their
Gravatar over two initials, or a plain figure when the billing function
could not say who they are. `renderUserMenu()` builds it and the menu from
`whoAmI()`, which reads `ME` and falls back to the member row and then to
`SESSION`.
The menu holds the name, without the email,
which everyone knows, then the two views as `menuitemradio` when
`canSwitch()`, then the person's buildings as `menuitemradio` when there
is more than one, which `openBuilding()` opens by posting to
`/auth/building` and reloading, then Your account for anyone with a People
row, then Admin for a superadmin, then a rule and Sign out outside demo
mode. Sign out
has no check column, so it lines up with the name, as Evan asked. With neither it is hidden, which is demo mode as an owner. Arrow
keys move through it, Escape closes it and returns focus, and Tab or a
click elsewhere closes it. It must not close on `focusout`: Safari does not
focus a clicked button, so the menu would close before the click landed.
The choice in use carries a check mark, not colour alone.

## Logo

`logo.svg` is the product's mark, a white building on a blue square, and
`favicon.svg` is the same drawing. `favicon.png` and `apple-touch-icon.png`
are renders of it, made with `rsvg-convert`, so regenerate them if the SVG
changes. `mute/logo.png` is a copy of `apple-touch-icon.png` for the
emails, so copy it again when that changes. The monster face from 372
12th's balcony is gone, since the site is no longer one building's. A
building has no logo of its own, only its name.

## Fixtures

The building's specification: paint colours, fittings, hardware, appliances.
Cards are grouped by category, and `color_hex` draws a swatch when present.

A fixture can carry one picture, shown on its card. It is either uploaded or
linked, and both end up as an address in `fixtures.image_url`. An upload is
shrunk in the browser to 1200px by `shrinkImage()` and put in the public
Storage bucket `fixture-images` through `store.upload()`, which the demo
store answers with a page only blob address. The bucket is public, images
only, 5 MB a file. Only the proxy can add to it, with the service key, for
a board member. Replacing or removing a picture leaves the old file in the
bucket. Nothing deletes it, which is fine at this size.

Paint swatches were read from Benjamin Moore's own colour pages, from the
`meta-bmc_color_hex` value, not guessed. Where the page did not confirm the
colour, PM-2 in this case, the swatch is left empty on purpose. A wrong
swatch is worse than none, so do not fill one in by eye. Benjamin Moore has
renamed 2063-10 from "Old Navy" to "Winding Waterway"; the number is what
identifies the paint.

## Documents and schedules

`makeLinkEditor()` builds the document rows used by the responsibility,
vendor and account modals. Rows are edited in place, reordered by dragging
the handle or with the up and down buttons, and saved by index into
`sort_order`. The buttons are not decoration: dragging is unusable with a
keyboard or a screen reader, so both paths must keep working. There is no
document type dropdown any more, and new rows are saved with kind
`document`. Rows with an empty address are dropped on save.

A schedule row is an apartment, an optional description, one or more date
ranges in `schedule_slot_ranges`, a "Repeats every year" box
(`repeats_yearly`), and the people on it in `schedule_slot_people`, each
with an Emails box that is the inverse of `muted`. The schedule itself has
`remind_days`, weekdays 0 for Sunday to 6, and `remind_hour`, New York
time, edited as day chips and a Time select in its dialog. The trash
started at Tuesday and Friday, 7AM.

On the Schedules tab each schedule's table marks the row covering today
with a Now badge. Evan removed the "Right now" line above the table on
2026-12-09, so do not bring it back.

`slotEditor` keeps the rows as drafts with their ranges and people and the
ids removed from each, and the schedule form saves slots, then ranges, then
people. Rows reorder by dragging only, with no up and down buttons, and are
removed with the x on the right, by Evan's choice. Events are delegated on
`#cf-slots`, and focus is put back after each re-render. Saving is refused
when a range has only one date, or when a range that does not repeat ends
before it starts. A yearly range may end before it starts, which means it
wraps past December.

`rangeCovers()`, `rangeLabel()` and `isCurrentSlot()` in `app.js` match
`rangeCovers()`, `rangeLabel()` and `coveringRange()` in the email function.
Keep them in step. A yearly range ignores the year, wraps when the end is
before the start, covers every day when it spans a year, and covers
February 29 when it ends on the 28th. Labels name whole months
("November", "January/February") and otherwise days ("March 3 to 20"), with
the year only when the row does not repeat. The label is also saved to
`schedule_slots.label`. The migration turned the old month pairs into 2024
ranges, a leap year, and put each board member on the row for their
apartment. `month_start` and `month_end` are dead columns now.

The apartment is stored as a bare number, since "Apt" is implied, and
`apartment()` strips the prefix from any older value. The emails write
"Apt 5" through `aptLabel()`.

## Conventions and gotchas

* Recurrence roll forward is client side and in place. Completing a
  repeating task, by the Mark done button or through the modal, never leaves
  it done and never inserts a row. `rollForward()` keeps it active,
  records today in `last_completed_on`, and moves `due_date` with
  `nextDue()`, which steps from the old due date past any missed cycles, or
  from today when there was no date. Both paths call `rollForward()`.
* The dashboard's Expected annual cost counter annualizes repeating items
  (cost times 12 over the cycle in months) and adds one time items that are
  overdue or due within a year. Ongoing items and undated one time items
  are left out, since nothing says how often they cost.
* The dashboard's Recently completed list also shows open repeating items
  by `last_completed_on`.
* Recurrence values are none, ongoing, monthly, quarterly, semiannual,
  annual, biennial, three_year, four_year, five_year. Ongoing is not a
  cycle: `isOngoing()` items have no due date, show "Ongoing" in the Due
  column, have no done button and no reminders, get their own dashboard
  section, and end only by being set to Complete or Canceled.
  `isRecurring()` is false for them. Adding a value means updating the
  check constraint, `RECUR_LABEL`, `RECUR_MONTHS`, and the select in
  `index.html`.
* The tab that edits `reminder_settings` is labeled Notifications, with
  `data-tab="notifications"` and `/notifications`. Its functions keep the
  old Settings names, such as `renderSettings()`.
* Every email preview goes through `showPreviewEmail()`, which swaps in a
  new copy of `#sf-preview-frame` each time. Chrome showed a second email in
  the same sandboxed frame for a moment and then drew it blank, which Evan
  hit on 2026-12-02. Never set `srcdoc` on the existing frame.
* `[hidden] { display: none !important }` in style.css is what makes hiding
  work, since several classes set `display: flex`. Do not remove it.
* Fieldsets default to `min-width: min-content`, which pushed the schedule
  rows off screen on phones. `.links-fieldset` sets `min-width: 0`.
* All user text passes through `esc()` before reaching innerHTML, and all
  outbound URLs pass through `safeUrl()`.
* Dates are `YYYY-MM-DD` strings compared lexically, built in local time by
  `ymd()`. Do not use `toISOString()` for a date, since it is UTC and rolls
  to tomorrow in the evening in New York. Done items show their
  completion date and never overdue styling.
* Items with no due date are a real and expected state, since several seeded
  rows are waiting on Evan to confirm a date. They get their own dashboard
  bucket, separate from ongoing items.
* `.table-wrap` is `position: relative` so the visually hidden words inside
  table cells stay inside it. Without that they widened the page on a phone
  once a table scrolled sideways.
* A mistake in a billing form is thrown with `invalid()` and shown as it is.
  `fail()` is for things going wrong, and prefixes its message.

## Testing

`tests/middleware.test.mjs` covers the redirect to the site's address.
README.md, "Testing on your own computer", runs the real thing locally:
`supabase start`, `supabase functions serve` and `wrangler pages dev` on
port 8788, with `.dev.vars` and `supabase/functions/.env` made from the
local stack's keys, both ignored by git. `supabase/config.toml` holds the
local login settings for that: Site URL `http://localhost:8788`, an 8
digit code and link that last ten minutes, sign ups off, and the Magic Link
template from `supabase/templates/sign-in-email.html`. A push to main
skips the `[auth]` section on the live project, and nothing runs `supabase
config push`, so these never reach it. Do not add a `[remotes]` block
without asking. A local test exercises the legacy key setup the live
project has. A new hosted Supabase project would not: new projects have no
`anon` or `service_role` key, which `mintToken()` and the service key
calls assume. Evan asked on 2026-12-09 to test without changing the live
site.

Serve locally with `python3 tests/serve.py 8000`, which answers any path
that is not a file with `index.html` as Pages does, and drive demo mode
with Playwright. `python3 -m http.server` breaks on any address but `/`. In demo mode a reload
resets the data, so move between tabs by clicking them.

`node --experimental-strip-types --test tests/*.test.mjs` runs the tests
that live in the repo, with no dependencies. `tests/billing.test.mjs`
drives the billing function through `tests/fakes.mjs`, an in memory
database, Stripe and mailer seeded with the six apartments: the run at each
hour, autopay once, the webhook, failures, the increase around February 1,
the card fee, roles, the handler's checks, and two buildings side by side:
one's run, people and invoices never touching the other's.
`tests/proxy.test.mjs` stands in for Supabase Auth and the database
functions and checks the proxy, `/auth` and `/api/admin`: the building
token and its signature, what each role reaches, a cookie naming someone
else's building, superadmins, a paused building, the session refresh, the
Access login during the change, who is sent a sign-in email, a login
refused for an address on no building, the email change by code or by the
link in the browser that asked, the waitlist and its
hidden field, stored passwords: sealed on the way in, readable by the
building's board, refused to a superadmin looking in, shut without the key,
invitations: who may send one, the three kinds, the escaped email, no
date when the email fails, and the first sign in being recorded, and
readers: the tables a resident or an owner may read, the one write, the
token's marks, the mute secret, a person's own details and the email
change. Run them after any change to a function or `_role.js`, and
add a case for any new rule about money or about who sees what.

None of that touches Stripe. The Stripe calls themselves have only been
checked against Stripe's documentation, so after changing one, run the
steps under README.md, "Billing", in Stripe's test mode.

Worth repeating after changes: add, edit and delete for every
record type including roles, residents and apartments (several at once,
a repeat refused, a rename reaching people, schedules and billing, Remove
only when empty), Invite as each of its kinds
and Send again from the person's dialog, the site as `?as=owner` and
`?as=resident` including a locked dialog, Done on an own row and Your
account, Mark done on a recurring item
(row count unchanged, still active, and the next date is right), each status
filter view including which of the badge and done button show, reassigning
a role and checking the member's list follows, moving a member to resident
vacating their roles, the reminder box on a responsibility, the password
field and its eye button, links add and remove, the Filter button and its
filters, sorting by each heading in both directions on every table, Escape closing a
dialog, the search box for each kind of record, the menu at 1025px and at
1024px, the signed out pages, the Admin page, the Notifications tab, the
Billing tab as the banking holder, as
`?as=board` and as `?as=owner` (its four tabs by mouse, keyboard and
address, add, edit, void and record a payment on an
invoice, a repeating charge and its amounts, who can sign in for an
apartment and adding a person there, the settings confirmations, the
account menu by mouse and by keyboard, the Billing group's two entries,
`/mine`, pay by bank and by card, autopay on and off, the owner's
four tabs by mouse, keyboard and address, the invoice dialog, sorting,
the CSV download, owners and billing contact), document
reorder and rename round trips,
schedule editing including ranges, people, the Emails box, the day chips,
the validation messages, drag reorder and the x, and the mobile viewport.

The container blocks jsDelivr, so `window.supabase` is undefined here. To
test proxy mode, install `@supabase/supabase-js@2` with npm, serve its
`dist/umd/supabase.js` for the jsDelivr URL with `page.route`, stub
`config.js` with an address and key, and stub `**/auth/**`,
`**/api/sb/**`, `**/api/admin/**` and `**/api/invite`. Every request should go to those,
none to supabase.co. The first request is `/auth/me`: answer 401 for the
signed out pages, a session with no building for `#view-none`, a
superadmin with no building for the Admin page alone, or a building
without billing to check that nothing of billing is asked for. With
billing, the second is `/functions/v1/billing/me`. Answer it with role `owner` to check that
nothing under `/rest/` is asked for, and with a `url` from `setup` or `pay`
that leads back to `/?linked=cs_x#mine` to check the return from Stripe:
`confirm` is called and the session id leaves the address.

The Pages Functions run under Node 22 with a `package.json` of
`{"type":"module"}` next to a copy and a stubbed global `fetch`, which is
how `tests/proxy.test.mjs` runs them.

Playwright note: `.info-card` matches cards in hidden views too, so scope
selectors to the visible section, for example `#view-accounts .info-card`.
Clicking a card's centre can land on a link chip, which opens the link
instead of the modal, so click the heading.

Migrations can be verified without Docker. Run `initdb` on a scratch cluster,
`create role anon; create role authenticated; create role service_role;`,
then psql the migration files in order and re-run them to confirm they are
idempotent. Give `service_role` `bypassrls`, as Supabase does. Then add a
second building with `smb_admin_add_building()` and, as `authenticated`
with `request.jwt.claims` set to a `smb_building`, check that only that
building's rows show, that a row cannot be put in or moved to another
building, that no claim shows nothing, and that anon is refused. With
`smb_ro` and a `smb_member` in the claims, check that the accounts, the
passwords and the billing tables show nothing, that an insert is refused
and an update or delete touches no row, and that the one update allowed,
on a responsibility whose role that member holds, cannot change a title,
a role or a finished item. Last verified this way on Postgres 16 on
2026-12-09, along with the `smb_` functions, the waitlist, and that no
"open access" policy is left.

## Keep documentation current

After code changes, update README.md and this file, and prune notes that no
longer apply.
