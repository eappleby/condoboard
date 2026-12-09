-- Invitations. A building's board, or the superadmin looking in, adds a
-- person and emails them at once, from the Invite button on the People
-- page.
--
-- 1. board_members.invited_at is when the last invitation went out, and
--    signed_in_at is the first time the person opened the building.
-- 2. smb_invite() adds the person, or finds the one being invited again.
--    The Pages Function sends the email and then stamps invited_at, so a
--    failed email leaves no date.
-- 3. smb_whoami() also says whether the person has signed in before, and
--    smb_mark_signed_in() records the first time.
--
-- Safe to run more than once.

alter table board_members add column if not exists invited_at timestamptz;
alter table board_members add column if not exists signed_in_at timestamptz;

-- p_member names an existing person to invite again, and the rest is then
-- ignored. Otherwise p_kind is board, owner or resident. An owner is tied
-- to p_unit, which is what lets them sign in.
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

  -- The emails leave from one shared address, so a building gets fifty
  -- invitations a day.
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
    if k = 'owner' then
      select * into u from billing_units where id = p_unit and building_id = p_building;
      if not found then return jsonb_build_object('ok', false, 'reason', 'unit'); end if;
    end if;
    insert into board_members (building_id, name, email, apartment, on_board, lives_here, billing_unit_id)
    values (p_building, n, e,
            nullif(btrim(regexp_replace(coalesce(case when k = 'owner' then u.apartment else p_apartment end, ''), '^\s*apt\.?\s*', '', 'i')), ''),
            k = 'board',
            k <> 'owner' or coalesce(p_lives_here, false),
            case when k = 'owner' then u.id end)
    returning * into m;
    fresh := true;
  end if;

  if m.billing_unit_id is not null then
    select * into u from billing_units where id = m.billing_unit_id and building_id = p_building;
  end if;
  return jsonb_build_object('ok', true, 'new', fresh, 'member', to_jsonb(m),
    'kind', case when m.on_board then 'board' when m.billing_unit_id is not null then 'owner' else 'resident' end,
    'building', b.name,
    'apartment', nullif(btrim(coalesce(u.apartment, m.apartment, '')), ''));
end $$;

-- What a signed in email may do in one building. As before, with whether
-- the person has opened the building before.
create or replace function smb_whoami(p_email text, p_building uuid) returns jsonb
language sql stable as $$
  with me as (
    select m.id, m.name, m.on_board, m.signed_in_at,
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
    'signed_in', coalesce((select signed_in_at is not null from me), false),
    'manager_id', billing_manager_id(p_building),
    'is_manager', coalesce((select id from me) = billing_manager_id(p_building), false),
    'notified_manager_id', (select manager_member_id from billing_settings where building_id = p_building)
  )
$$;

create or replace function smb_mark_signed_in(p_email text, p_building uuid) returns void
language sql as $$
  update board_members set signed_in_at = now()
   where building_id = p_building and signed_in_at is null
     and btrim(coalesce(p_email, '')) <> ''
     and lower(btrim(email)) = lower(btrim(p_email))
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'smb_invite(uuid, uuid, text, text, text, uuid, boolean, text)',
    'smb_whoami(text, uuid)', 'smb_mark_signed_in(text, uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', f);
    end if;
  end loop;
end $$;
