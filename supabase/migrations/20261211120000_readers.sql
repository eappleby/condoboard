-- Residents and owners sign in and read. Evan asked on 2026-12-08 for:
--
--   resident  Home, Responsibilities, Schedules, People, Vendors and
--             Fixtures, read only.
--   owner     the same, and their own apartment's billing.
--   board     all of it, and may change it.
--
-- and for a resident or owner to mark their own responsibility done, to
-- hold a responsibility at all, and to change their own name, phone and
-- email.
--
-- 1. Anyone on People with an email may sign in.
-- 2. The proxy marks a token it signs for someone off the board with
--    smb_ro, and names them in smb_member. Restrictive policies then
--    refuse every write with such a token, and hide the accounts, their
--    passwords and the billing tables from it entirely. The one write let
--    through is marking a responsibility done, for whoever holds its role.
-- 3. smb_update_self() and smb_change_email() are the person's own
--    details. The Pages Function proves the new address first.
-- 4. smb_invite() takes an owner with no apartment, for a building that
--    does not bill.
--
-- Safe to run more than once.

-- ---------- what the token says ----------
create or replace function smb_read_only() returns boolean
language sql stable as $$
  select coalesce((nullif(current_setting('request.jwt.claims', true), '')::json->>'smb_ro')::boolean, false)
$$;

create or replace function smb_member() returns uuid
language sql stable as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::json->>'smb_member', '')::uuid
$$;

-- ---------- read only ----------
do $$
declare
  t text;
  shut text[] := array['accounts', 'account_secrets', 'billing_units', 'billing_plans', 'billing_plan_amounts',
    'billing_invoices', 'billing_payments', 'billing_settings'];
begin
  foreach t in array array[
    'board_members', 'board_roles', 'vendors', 'vendor_contacts', 'responsibilities', 'links',
    'accounts', 'account_secrets', 'reminder_settings', 'schedules', 'schedule_slots',
    'schedule_slot_ranges', 'schedule_slot_people', 'fixtures',
    'billing_units', 'billing_plans', 'billing_plan_amounts', 'billing_invoices',
    'billing_payments', 'billing_settings'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('drop policy if exists "not read only" on %I', t);
    execute format('drop policy if exists "read only insert" on %I', t);
    execute format('drop policy if exists "read only update" on %I', t);
    execute format('drop policy if exists "read only delete" on %I', t);
    if t = any (shut) then
      execute format('create policy "not read only" on %I as restrictive for all to authenticated '
        || 'using (not (select smb_read_only())) with check (not (select smb_read_only()))', t);
      continue;
    end if;
    execute format('create policy "read only insert" on %I as restrictive for insert to authenticated '
      || 'with check (not (select smb_read_only()))', t);
    execute format('create policy "read only delete" on %I as restrictive for delete to authenticated '
      || 'using (not (select smb_read_only()))', t);
    if t = 'responsibilities' then
      -- Whoever holds the role may mark it done. The trigger below keeps
      -- that to the dates and the status.
      execute 'create policy "read only update" on responsibilities as restrictive for update to authenticated '
        || 'using (not (select smb_read_only()) or exists (select 1 from board_roles r '
        || '  where r.id = responsibilities.role_id and r.member_id = (select smb_member()))) '
        || 'with check (not (select smb_read_only()) or exists (select 1 from board_roles r '
        || '  where r.id = responsibilities.role_id and r.member_id = (select smb_member())))';
    else
      execute format('create policy "read only update" on %I as restrictive for update to authenticated '
        || 'using (not (select smb_read_only())) with check (not (select smb_read_only()))', t);
    end if;
  end loop;
end $$;

-- A document on an account stays with the board, like the account.
drop policy if exists "read only account documents" on links;
create policy "read only account documents" on links as restrictive for select to authenticated
  using (not (select smb_read_only()) or account_id is null);

create or replace function responsibilities_reader_update() returns trigger
language plpgsql as $$
declare
  keep text[] := array['status', 'completed_at', 'last_completed_on', 'due_date', 'updated_at'];
begin
  if not smb_read_only() then return new; end if;
  if (to_jsonb(new) - keep) is distinct from (to_jsonb(old) - keep) then
    raise exception 'Only the board can change a responsibility.';
  end if;
  if old.status not in ('open', 'in_progress') or new.status not in ('open', 'done') then
    raise exception 'Only an active responsibility can be marked done.';
  end if;
  return new;
end $$;
drop trigger if exists responsibilities_reader_update on responsibilities;
create trigger responsibilities_reader_update
  before update on responsibilities
  for each row execute function responsibilities_reader_update();

-- ---------- who may sign in ----------
-- Anyone on a building's People with an email.
create or replace function smb_may_sign_in(p_email text) returns boolean
language sql stable as $$
  select btrim(coalesce(p_email, '')) <> '' and exists (
    select 1 from board_members m
     where lower(btrim(m.email)) = lower(btrim(p_email)))
$$;

create or replace function smb_buildings_of(p_email text) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'paused', b.paused)
                            order by lower(b.name), b.id), '[]'::jsonb)
    from buildings b
   where btrim(coalesce(p_email, '')) <> ''
     and exists (select 1 from board_members m
                  where m.building_id = b.id and lower(btrim(m.email)) = lower(btrim(p_email)))
$$;

-- ---------- a person's own details ----------
create or replace function smb_update_self(p_email text, p_building uuid, p_name text, p_phone text)
returns jsonb language plpgsql as $$
declare
  n text := btrim(coalesce(p_name, ''));
  ph text := nullif(btrim(coalesce(p_phone, '')), '');
  m board_members;
begin
  if btrim(coalesce(p_email, '')) = '' then return jsonb_build_object('ok', false, 'reason', 'missing'); end if;
  if n = '' or length(n) > 200 then return jsonb_build_object('ok', false, 'reason', 'name'); end if;
  if length(coalesce(ph, '')) > 40 then return jsonb_build_object('ok', false, 'reason', 'phone'); end if;
  update board_members set name = n, phone = ph
   where building_id = p_building and lower(btrim(email)) = lower(btrim(p_email))
  returning * into m;
  if m.id is null then return jsonb_build_object('ok', false, 'reason', 'missing'); end if;
  return jsonb_build_object('ok', true, 'member', to_jsonb(m));
end $$;

-- Whether an address is already someone's, in any building. A person is
-- one email everywhere, so a new address must be free everywhere.
create or replace function smb_email_taken(p_email text) returns boolean
language sql stable as $$
  select exists (select 1 from board_members m where lower(btrim(m.email)) = lower(btrim(coalesce(p_email, ''))))
$$;

-- Moves a person to a new address in every building they are in. Called
-- only after the new address has been proved with a code.
create or replace function smb_change_email(p_old text, p_new text) returns jsonb
language plpgsql as $$
declare
  o text := lower(btrim(coalesce(p_old, '')));
  n text := lower(btrim(coalesce(p_new, '')));
  c int;
begin
  if o = '' or n = '' or o = n then return jsonb_build_object('ok', false, 'reason', 'email'); end if;
  if n !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' or length(n) > 320 then
    return jsonb_build_object('ok', false, 'reason', 'email');
  end if;
  if smb_email_taken(n) then return jsonb_build_object('ok', false, 'reason', 'taken'); end if;
  update board_members set email = n where lower(btrim(email)) = o;
  get diagnostics c = row_count;
  if c = 0 then return jsonb_build_object('ok', false, 'reason', 'missing'); end if;
  return jsonb_build_object('ok', true, 'rows', c);
end $$;

-- ---------- invitations ----------
-- As before, except that an owner needs no apartment where the building
-- has none to choose. The Pages Function still asks for one where the
-- building bills.
create or replace function smb_invite(p_building uuid, p_member uuid, p_name text, p_email text,
  p_kind text, p_unit uuid, p_lives_here boolean, p_apartment text)
returns jsonb language plpgsql as $$
declare
  b buildings;
  m board_members;
  u billing_units;
  n text := btrim(coalesce(p_name, ''));
  e text := lower(btrim(coalesce(p_email, '')));
  k text := lower(btrim(coalesce(p_kind, '')));
  fresh boolean := false;
begin
  select * into b from buildings where id = p_building;
  if not found then return jsonb_build_object('ok', false, 'reason', 'building'); end if;

  if (select count(*) from board_members
       where building_id = p_building and invited_at > now() - interval '1 day') >= 50 then
    return jsonb_build_object('ok', false, 'reason', 'busy');
  end if;

  if p_member is not null then
    select * into m from board_members where id = p_member and building_id = p_building;
    if not found then return jsonb_build_object('ok', false, 'reason', 'missing'); end if;
    if btrim(coalesce(m.email, '')) = '' then return jsonb_build_object('ok', false, 'reason', 'email'); end if;
  else
    if n = '' or length(n) > 200 then return jsonb_build_object('ok', false, 'reason', 'name'); end if;
    if e !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' or length(e) > 320 then
      return jsonb_build_object('ok', false, 'reason', 'email');
    end if;
    if k not in ('board', 'owner', 'resident') then return jsonb_build_object('ok', false, 'reason', 'kind'); end if;
    if exists (select 1 from board_members x where x.building_id = p_building and lower(btrim(x.email)) = e) then
      return jsonb_build_object('ok', false, 'reason', 'exists');
    end if;
    if k = 'owner' and p_unit is not null then
      select * into u from billing_units where id = p_unit and building_id = p_building;
      if not found then return jsonb_build_object('ok', false, 'reason', 'unit'); end if;
    end if;
    insert into board_members (building_id, name, email, apartment, on_board, lives_here, billing_unit_id)
    values (p_building, n, e,
            nullif(btrim(regexp_replace(coalesce(u.apartment, p_apartment, ''), '^\s*apt\.?\s*', '', 'i')), ''),
            k = 'board',
            k <> 'owner' or coalesce(p_lives_here, false),
            u.id)
    returning * into m;
    fresh := true;
  end if;

  if m.billing_unit_id is not null then
    select * into u from billing_units where id = m.billing_unit_id and building_id = p_building;
  end if;
  return jsonb_build_object('ok', true, 'new', fresh, 'member', to_jsonb(m),
    'kind', case when m.on_board then 'board'
                 when m.billing_unit_id is not null or not m.lives_here or k = 'owner' then 'owner'
                 else 'resident' end,
    'building', b.name,
    'apartment', nullif(btrim(coalesce(u.apartment, m.apartment, '')), ''));
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'smb_may_sign_in(text)', 'smb_buildings_of(text)', 'smb_update_self(text, uuid, text, text)',
    'smb_email_taken(text)', 'smb_change_email(text, text)',
    'smb_invite(uuid, uuid, text, text, text, uuid, boolean, text)',
    'responsibilities_reader_update()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', f);
    end if;
  end loop;
end $$;
