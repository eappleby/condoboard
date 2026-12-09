-- Self-Managed Building. More than one building, and the site's own login.
--
-- 1. A buildings table. Everything that existed before this belongs to the
--    first building, 372 12th.
-- 2. Every table gets building_id. Row level security then lets a request
--    see and change only the rows of the building named in its token, the
--    smb_building claim. Only the site's proxy can sign that token, so the
--    database enforces the separation, not the site.
-- 3. The "open access" policies are dropped everywhere, which is what
--    supabase/lockdown.sql used to do by hand. The anon key opens nothing.
-- 4. Who is signed in is answered per building, by smb_whoami(). Supabase
--    Auth proves the email, and these functions say what it may open.
-- 5. signup_requests, the waitlist a superadmin approves from.
--
-- Safe to run more than once.

-- ---------- buildings ----------
create table if not exists buildings (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  address     text,
  -- Billing runs through one Stripe account for now, so it is switched on
  -- per building by a superadmin.
  billing     boolean not null default false,
  paused      boolean not null default false,
  created_at  timestamptz not null default now()
);
alter table buildings enable row level security;
revoke all on buildings from anon, authenticated;
comment on table buildings is
  'One row per building. No policy, so only the service key reads it. The proxy and the functions answer for it.';

insert into buildings (name, billing)
select '372 12th', true where not exists (select 1 from buildings);

-- The building a request is for. A token signed by the proxy names it. The
-- service key and plain SQL name none, and get the only building while
-- there is exactly one, which keeps code from before this migration
-- working. With two or more they get null, so a forgotten building fails
-- on the not null column and never lands in the wrong one.
create or replace function current_building() returns uuid
language plpgsql stable as $$
declare
  c json;
  b text;
begin
  begin
    c := nullif(current_setting('request.jwt.claims', true), '')::json;
  exception when others then
    c := null;
  end;
  b := c->>'smb_building';
  if b is not null then return b::uuid; end if;
  if coalesce(c->>'role', '') in ('', 'service_role') then
    if (select count(*) from buildings) = 1 then
      return (select id from buildings);
    end if;
  end if;
  return null;
end $$;

-- ---------- building_id everywhere ----------
do $$
declare
  t text;
  first uuid := (select id from buildings order by created_at, id limit 1);
begin
  foreach t in array array[
    'board_members', 'board_roles', 'vendors', 'vendor_contacts', 'responsibilities', 'links',
    'accounts', 'account_secrets', 'reminder_settings', 'schedules', 'schedule_slots',
    'schedule_slot_ranges', 'schedule_slot_people', 'fixtures',
    'billing_units', 'billing_plans', 'billing_plan_amounts', 'billing_invoices',
    'billing_payments', 'billing_settings'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('alter table %I add column if not exists building_id uuid references buildings(id) on delete cascade', t);
    execute format('update %I set building_id = %L where building_id is null', t, first);
    execute format('alter table %I alter column building_id set default current_building()', t);
    execute format('alter table %I alter column building_id set not null', t);
    execute format('create index if not exists %I on %I (building_id)', 'idx_' || t || '_building', t);
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists "open access" on %I', t);
    execute format('drop policy if exists "own building" on %I', t);
    execute format('create policy "own building" on %I for all to authenticated '
      || 'using (building_id = (select current_building())) '
      || 'with check (building_id = (select current_building()))', t);
    execute format('revoke all on %I from anon', t);
    execute format('grant select, insert, update, delete on %I to authenticated', t);
  end loop;

  -- Written only by the functions, with the service key.
  foreach t in array array['notifications_sent', 'billing_events'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists "open access" on %I', t);
    execute format('revoke all on %I from anon, authenticated', t);
  end loop;

  -- Uploads go through the proxy. The bucket stays public, so picture
  -- addresses keep working.
  if to_regclass('storage.objects') is not null then
    drop policy if exists "fixture images add" on storage.objects;
    drop policy if exists "fixture images read" on storage.objects;
  end if;
end $$;

-- Invoice numbers come from a sequence.
grant usage, select on all sequences in schema public to authenticated;

-- A role name is unique within a building, not across them.
drop index if exists idx_board_roles_name;
create unique index if not exists idx_board_roles_building_name on board_roles (building_id, lower(name));

-- ---------- one settings row per building ----------
-- These were single rows with id 1. The first building keeps id 1 and each
-- new building gets the next number, so the id still names one row.
alter table reminder_settings drop constraint if exists reminder_settings_id_check;
alter table billing_settings  drop constraint if exists billing_settings_id_check;
create sequence if not exists reminder_settings_id_seq start 2;
create sequence if not exists billing_settings_id_seq start 2;
alter table reminder_settings alter column id set default nextval('reminder_settings_id_seq');
alter table billing_settings  alter column id set default nextval('billing_settings_id_seq');
create unique index if not exists idx_reminder_settings_one on reminder_settings (building_id);
create unique index if not exists idx_billing_settings_one on billing_settings (building_id);

create or replace function buildings_defaults() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into reminder_settings (building_id) values (new.id) on conflict (building_id) do nothing;
  insert into billing_settings (building_id) values (new.id) on conflict (building_id) do nothing;
  return null;
end $$;
drop trigger if exists buildings_defaults on buildings;
create trigger buildings_defaults after insert on buildings
  for each row execute function buildings_defaults();

insert into reminder_settings (building_id)
select b.id from buildings b where not exists (select 1 from reminder_settings s where s.building_id = b.id);
insert into billing_settings (building_id)
select b.id from buildings b where not exists (select 1 from billing_settings s where s.building_id = b.id);

-- A person can only be tied to an apartment of their own building, since
-- that tie is what lets an owner see and pay its invoices.
create or replace function board_members_same_building() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.billing_unit_id is not null and not exists (
       select 1 from billing_units u where u.id = new.billing_unit_id and u.building_id = new.building_id) then
    raise exception 'That apartment belongs to another building.';
  end if;
  return new;
end $$;
drop trigger if exists board_members_same_building on board_members;
create trigger board_members_same_building
  before insert or update of billing_unit_id, building_id on board_members
  for each row execute function board_members_same_building();

create or replace function billing_sync_unit(p_unit uuid) returns void
language sql security definer set search_path = public as $$
  update billing_units u set
    name = coalesce((
      select string_agg(btrim(m.name), ' / ' order by lower(btrim(m.name)))
        from board_members m
       where m.billing_unit_id = p_unit and m.building_id = u.building_id
         and btrim(coalesce(m.name, '')) <> ''), u.name),
    apartment = coalesce((
      select min(btrim(regexp_replace(m.apartment, '^\s*apt\.?\s*', '', 'i')))
        from board_members m
       where m.billing_unit_id = p_unit and m.building_id = u.building_id
         and btrim(coalesce(m.apartment, '')) <> ''), u.apartment)
   where u.id = p_unit
$$;

-- ---------- the login ----------
-- Supabase Auth sends the code and keeps the session. This only says
-- whether an email may be sent one: on a board, or tied to an apartment.
create or replace function smb_may_sign_in(p_email text) returns boolean
language sql stable as $$
  select btrim(coalesce(p_email, '')) <> '' and exists (
    select 1 from board_members m
     where lower(btrim(m.email)) = lower(btrim(p_email))
       and (m.on_board or m.billing_unit_id is not null))
$$;

-- ---------- who is signed in, per building ----------
-- The buildings an email can open: on the board there, or tied to an
-- apartment there.
create or replace function smb_buildings_of(p_email text) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'paused', b.paused)
                            order by lower(b.name), b.id), '[]'::jsonb)
    from buildings b
   where btrim(coalesce(p_email, '')) <> ''
     and exists (select 1 from board_members m
                  where m.building_id = b.id and lower(btrim(m.email)) = lower(btrim(p_email))
                    and (m.on_board or m.billing_unit_id is not null))
$$;

create or replace function billing_manager_id(p_building uuid) returns uuid
language sql stable as $$
  select m.id
    from billing_settings s
    join responsibilities t on t.id = s.manager_task_id and t.building_id = s.building_id
    join board_roles r on r.id = t.role_id
    join board_members m on m.id = r.member_id and m.on_board and m.building_id = s.building_id
   where s.building_id = p_building
$$;

-- What a signed in email may do in one building.
create or replace function smb_whoami(p_email text, p_building uuid) returns jsonb
language sql stable as $$
  with me as (
    select m.id, m.name, m.on_board,
           (select u.id from billing_units u
             where u.id = m.billing_unit_id and u.building_id = m.building_id) as unit_id
      from board_members m
     where btrim(coalesce(p_email, '')) <> ''
       and m.building_id = p_building
       and lower(btrim(m.email)) = lower(btrim(p_email))
     order by m.on_board desc, m.created_at
     limit 1
  )
  select jsonb_build_object(
    'building', (select jsonb_build_object('id', b.id, 'name', b.name, 'billing', b.billing, 'paused', b.paused)
                   from buildings b where b.id = p_building),
    'member_id', (select id from me),
    'name', (select name from me),
    'on_board', coalesce((select on_board from me), false),
    'unit_id', (select unit_id from me),
    'manager_id', billing_manager_id(p_building),
    'is_manager', coalesce((select id from me) = billing_manager_id(p_building), false),
    'notified_manager_id', (select manager_member_id from billing_settings where building_id = p_building)
  )
$$;

create or replace function billing_claim_manager(p_building uuid) returns jsonb
language plpgsql as $$
declare
  cur uuid := billing_manager_id(p_building);
  old uuid;
begin
  select manager_member_id into old from billing_settings where building_id = p_building for update;
  if not found or cur is not distinct from old then
    return jsonb_build_object('changed', false);
  end if;
  update billing_settings set manager_member_id = cur, updated_at = now() where building_id = p_building;
  return jsonb_build_object('changed', true, 'old', old, 'new', cur);
end $$;

-- Applies the increases that have come due, for one building's charges.
-- The same rule as billing_apply_increases(date).
create or replace function billing_apply_increases(p_today date, p_building uuid) returns int
language plpgsql as $$
declare
  p record;
  n int := 0;
begin
  for p in select id from billing_plans
            where building_id = p_building
              and active and next_increase_on is not null and next_increase_on <= p_today
              and ((increase_kind = 'percent' and increase_percent is not null)
                or (increase_kind = 'amount' and increase_cents is not null))
            for update loop
    loop
      update billing_plan_amounts a
         set amount_cents = case when pl.increase_kind = 'amount' then a.amount_cents + pl.increase_cents
                                 else round(a.amount_cents * (1 + pl.increase_percent / 100.0))::int end
        from billing_plans pl
       where pl.id = p.id and a.plan_id = p.id;
      update billing_plans
         set next_increase_on = (next_increase_on + make_interval(months => increase_months))::date
       where id = p.id;
      n := n + 1;
      exit when (select next_increase_on from billing_plans where id = p.id) > p_today;
    end loop;
  end loop;
  return n;
end $$;

-- The versions from before buildings, kept for code that has not been
-- deployed yet. They answer for the only building.
create or replace function billing_manager_id() returns uuid
language sql stable as $$ select billing_manager_id(current_building()) $$;

create or replace function billing_whoami(p_email text) returns jsonb
language sql stable as $$ select smb_whoami(p_email, current_building()) - 'building' $$;

create or replace function billing_claim_manager() returns jsonb
language sql as $$ select billing_claim_manager(current_building()) $$;

-- The buildings for the superadmin page, with a few counts.
create or replace function smb_admin_buildings() returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id, 'name', b.name, 'address', b.address, 'billing', b.billing, 'paused', b.paused,
      'created_at', b.created_at,
      'people', (select count(*) from board_members m where m.building_id = b.id),
      'board', (select count(*) from board_members m where m.building_id = b.id and m.on_board),
      'responsibilities', (select count(*) from responsibilities t where t.building_id = b.id),
      'apartments', (select count(*) from billing_units u where u.building_id = b.id)
    ) order by b.created_at, b.id), '[]'::jsonb)
    from buildings b
$$;

-- A new building with its first board member, in one step.
create or replace function smb_admin_add_building(p_name text, p_address text, p_member_name text, p_member_email text)
returns jsonb language plpgsql as $$
declare
  b uuid;
  n text := btrim(coalesce(p_name, ''));
  e text := lower(btrim(coalesce(p_member_email, '')));
begin
  if n = '' then raise exception 'The building needs a name.'; end if;
  if e = '' or position('@' in e) = 0 then raise exception 'The first board member needs an email.'; end if;
  insert into buildings (name, address) values (n, nullif(btrim(coalesce(p_address, '')), '')) returning id into b;
  insert into board_members (building_id, name, email, on_board)
  values (b, coalesce(nullif(btrim(coalesce(p_member_name, '')), ''), e), e, true);
  return jsonb_build_object('id', b, 'name', n);
end $$;

-- ---------- the waitlist ----------
-- A building asks to join from the homepage. Nothing is created until a
-- superadmin approves it.
create table if not exists signup_requests (
  id             uuid primary key default gen_random_uuid(),
  building_name  text not null,
  address        text,
  units          int,
  contact_name   text not null,
  email          text not null,
  note           text,
  status         text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  building_id    uuid references buildings(id) on delete set null,
  created_at     timestamptz not null default now(),
  decided_at     timestamptz
);
alter table signup_requests enable row level security;
revoke all on signup_requests from anon, authenticated;
comment on table signup_requests is
  'The waitlist. No policy and no grants, so only the service key reads it.';

-- Called for anyone who fills in the form, so it limits itself: one
-- pending request per email, and thirty a day in all.
create or replace function smb_request_access(p_building text, p_address text, p_units int, p_name text, p_email text, p_note text)
returns jsonb language plpgsql as $$
declare
  e text := lower(btrim(coalesce(p_email, '')));
  b text := left(btrim(coalesce(p_building, '')), 200);
  n text := left(btrim(coalesce(p_name, '')), 200);
begin
  if b = '' or n = '' or e !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' or length(e) > 320 then
    return jsonb_build_object('ok', false, 'reason', 'missing');
  end if;
  if exists (select 1 from signup_requests where email = e and status = 'pending') then
    return jsonb_build_object('ok', true, 'new', false);
  end if;
  if (select count(*) from signup_requests where created_at > now() - interval '1 day') >= 30 then
    return jsonb_build_object('ok', false, 'reason', 'busy');
  end if;
  insert into signup_requests (building_name, address, units, contact_name, email, note)
  values (b, nullif(left(btrim(coalesce(p_address, '')), 300), ''),
          case when p_units between 1 and 10000 then p_units end, n, e,
          nullif(left(btrim(coalesce(p_note, '')), 2000), ''));
  return jsonb_build_object('ok', true, 'new', true);
end $$;

-- Approves or declines a pending request, once. Approving creates the
-- building and its first board member.
create or replace function smb_admin_decide_request(p_id uuid, p_approve boolean) returns jsonb
language plpgsql as $$
declare
  r signup_requests%rowtype;
  made jsonb;
begin
  select * into r from signup_requests where id = p_id and status = 'pending' for update;
  if not found then return jsonb_build_object('ok', false); end if;
  if not p_approve then
    update signup_requests set status = 'declined', decided_at = now() where id = p_id;
    return jsonb_build_object('ok', true, 'approved', false);
  end if;
  made := smb_admin_add_building(r.building_name, r.address, r.contact_name, r.email);
  update signup_requests set status = 'approved', decided_at = now(), building_id = (made->>'id')::uuid where id = p_id;
  return jsonb_build_object('ok', true, 'approved', true, 'building', made,
    'email', r.email, 'name', r.contact_name);
end $$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'smb_may_sign_in(text)', 'smb_request_access(text, text, int, text, text, text)',
    'smb_admin_decide_request(uuid, boolean)',
    'smb_buildings_of(text)', 'smb_whoami(text, uuid)', 'billing_manager_id(uuid)', 'billing_claim_manager(uuid)',
    'billing_manager_id()', 'billing_whoami(text)', 'billing_claim_manager()', 'billing_apply_increases(date, uuid)',
    'smb_admin_buildings()', 'smb_admin_add_building(text, text, text, text)',
    'buildings_defaults()', 'board_members_same_building()', 'billing_sync_unit(uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', f);
    end if;
  end loop;
end $$;
