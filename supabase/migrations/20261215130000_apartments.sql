-- The building's apartments, added by the board on the Apartments page.
-- Evan asked on 2026-12-15. A person's apartment and a schedule row's are
-- chosen from this list, and every apartment has its billing record.
--
-- 1. apartments: one row per apartment, named as typed ("5", "1R",
--    "30-B"), with "Apt" in front dropped. Unique in a building, ignoring
--    case.
-- 2. Adding one makes its billing_units row, or ties the one already there
--    with the same number. Renaming one renames it on that row, on the
--    people in it and on schedule rows. Removing one is refused while
--    anyone lives in it or owns it, or it has invoices.
-- 3. billing_units.apartment now comes from the list, not from its owners.
-- 4. Every apartment already entered on People, on schedule rows and in
--    billing becomes an apartment.
--
-- board_members.apartment and schedule_slots.responsible stay text, so
-- everything that shows "Apt 5" keeps working. Safe to replay.

create table if not exists apartments (
  id           uuid primary key default gen_random_uuid(),
  building_id  uuid not null default current_building() references buildings(id) on delete cascade,
  name         text not null,
  created_at   timestamptz not null default now()
);
create unique index if not exists idx_apartments_building_name on apartments (building_id, lower(name));

alter table billing_units
  add column if not exists apartment_id uuid references apartments(id) on delete cascade;
create unique index if not exists idx_billing_units_apartment on billing_units (apartment_id);

-- ---------- 1. the table, open to the board like the rest ----------
alter table apartments enable row level security;
drop policy if exists "own building" on apartments;
create policy "own building" on apartments for all to authenticated
  using (building_id = (select current_building()))
  with check (building_id = (select current_building()));
drop policy if exists "read only insert" on apartments;
drop policy if exists "read only update" on apartments;
drop policy if exists "read only delete" on apartments;
create policy "read only insert" on apartments as restrictive for insert to authenticated
  with check (not (select smb_read_only()));
create policy "read only update" on apartments as restrictive for update to authenticated
  using (not (select smb_read_only())) with check (not (select smb_read_only()));
create policy "read only delete" on apartments as restrictive for delete to authenticated
  using (not (select smb_read_only()));
revoke all on apartments from anon;
grant select, insert, update, delete on apartments to authenticated;

-- ---------- 2. keeping billing, people and schedules in step ----------
create or replace function apartment_name(p text) returns text
language sql immutable as $$ select btrim(regexp_replace(coalesce(p, ''), '^\s*apt\.?\s*', '', 'i')) $$;

create or replace function apartments_tidy() returns trigger
language plpgsql as $$
begin
  new.name := apartment_name(new.name);
  if new.name = '' then raise exception 'An apartment needs a name.'; end if;
  return new;
end $$;
drop trigger if exists apartments_tidy on apartments;
create trigger apartments_tidy before insert or update of name on apartments
  for each row execute function apartments_tidy();

create or replace function apartments_after() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    update billing_units u set apartment_id = new.id, apartment = new.name
     where u.id = (select x.id from billing_units x
                    where x.building_id = new.building_id and x.apartment_id is null
                      and lower(apartment_name(x.apartment)) = lower(new.name)
                    order by x.created_at, x.id limit 1);
    if not found then
      insert into billing_units (building_id, apartment_id, apartment, name)
      values (new.building_id, new.id, new.name, '');
    end if;
  elsif new.name is distinct from old.name then
    update billing_units set apartment = new.name where apartment_id = new.id;
    update board_members set apartment = new.name
     where building_id = new.building_id and lower(apartment_name(apartment)) = lower(old.name);
    update schedule_slots set responsible = new.name
     where building_id = new.building_id and lower(apartment_name(responsible)) = lower(old.name);
  end if;
  return null;
end $$;
drop trigger if exists apartments_after on apartments;
create trigger apartments_after after insert or update of name on apartments
  for each row execute function apartments_after();

create or replace function apartments_before_delete() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from board_members m
              where m.building_id = old.building_id
                and (lower(apartment_name(m.apartment)) = lower(old.name)
                  or m.billing_unit_id in (select id from billing_units where apartment_id = old.id))) then
    raise exception 'Someone lives in or owns this apartment.';
  end if;
  if exists (select 1 from billing_invoices i join billing_units u on u.id = i.unit_id
              where u.apartment_id = old.id) then
    raise exception 'This apartment has invoices.';
  end if;
  return old;
end $$;
drop trigger if exists apartments_before_delete on apartments;
create trigger apartments_before_delete before delete on apartments
  for each row execute function apartments_before_delete();

revoke all on function apartments_after() from public, anon, authenticated;
revoke all on function apartments_before_delete() from public, anon, authenticated;

-- ---------- 3. a billing apartment's number comes from the list ----------
create or replace function billing_sync_unit(p_unit uuid) returns void
language sql security definer set search_path = public as $$
  update billing_units u set
    name = coalesce((
      select string_agg(btrim(m.name), ' / ' order by lower(btrim(m.name)))
        from board_members m
       where m.billing_unit_id = p_unit and m.building_id = u.building_id
         and btrim(coalesce(m.name, '')) <> ''), u.name),
    apartment = coalesce((select a.name from apartments a where a.id = u.apartment_id), u.apartment)
   where u.id = p_unit
$$;

-- ---------- 4. what is already entered ----------
insert into apartments (building_id, name)
select distinct on (v.building_id, lower(v.name)) v.building_id, v.name
  from (
    select building_id, apartment_name(apartment) as name, 0 as src, created_at from billing_units
    union all
    select building_id, apartment_name(apartment), 1, created_at from board_members
    union all
    select building_id, apartment_name(responsible), 2, created_at from schedule_slots
  ) v
 where v.name <> ''
   and not exists (select 1 from apartments a where a.building_id = v.building_id and lower(a.name) = lower(v.name))
 order by v.building_id, lower(v.name), v.src, v.created_at;
