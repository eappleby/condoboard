-- 372 12th board tracker. Apartments follow the people on the Board tab,
-- owners who live elsewhere, and the late payment schedule.
--
-- 1. lives_here. A person who is not on the board and does not live in the
--    building, such as an owner who rents out the apartment, is a
--    non-resident owner: their own group on the Board tab, not a resident,
--    and never offered on a schedule row such as the trash. They can still
--    sign in and pay for the apartment they are tied to.
-- 2. An apartment's owners and number now come from the people tied to it.
--    billing_sync_unit() sets billing_units.name to their names and
--    billing_units.apartment to their apartment, and a trigger runs it
--    whenever a person is added, removed, renamed, moved or tied, so editing
--    someone on the Board tab updates billing and its emails. With nobody
--    tied, an apartment keeps what it had.
-- 3. Everyone named in an apartment's owners is a person tied to it. A
--    person whose name matches is tied, and anyone not on the Board tab yet
--    is added: Nancy Capozza as a non-resident owner, the rest as residents
--    of that apartment.
-- 4. billing_invoices.alerted_on. The banking holder is told once when an
--    invoice is still unpaid 7 days after it was due.
--
-- Safe to replay. Step 3 only touches people with no apartment yet and adds
-- nobody whose name is already on the Board tab.

alter table board_members add column if not exists lives_here boolean not null default true;
alter table billing_invoices add column if not exists alerted_on date;

-- ---------- 2. apartments follow their people ----------
create or replace function billing_sync_unit(p_unit uuid) returns void
language sql security definer set search_path = public as $$
  update billing_units u set
    name = coalesce((
      select string_agg(btrim(m.name), ' / ' order by lower(btrim(m.name)))
        from board_members m
       where m.billing_unit_id = p_unit and btrim(coalesce(m.name, '')) <> ''), u.name),
    apartment = coalesce((
      select min(btrim(regexp_replace(m.apartment, '^\s*apt\.?\s*', '', 'i')))
        from board_members m
       where m.billing_unit_id = p_unit and btrim(coalesce(m.apartment, '')) <> ''), u.apartment)
   where u.id = p_unit
$$;

create or replace function billing_sync_units_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op <> 'DELETE' and new.billing_unit_id is not null then
    perform billing_sync_unit(new.billing_unit_id);
  end if;
  if tg_op <> 'INSERT' and old.billing_unit_id is not null
     and (tg_op = 'DELETE' or old.billing_unit_id is distinct from new.billing_unit_id) then
    perform billing_sync_unit(old.billing_unit_id);
  end if;
  return null;
end $$;

drop trigger if exists board_members_sync_units on board_members;
create trigger board_members_sync_units
  after insert or delete or update of name, apartment, billing_unit_id on board_members
  for each row execute function billing_sync_units_trigger();

revoke all on function billing_sync_unit(uuid) from public, anon, authenticated;
revoke all on function billing_sync_units_trigger() from public, anon, authenticated;

-- ---------- 3. everyone named is a person ----------
-- Who is named in which apartment. A name in two apartments is left out,
-- for the board to sort out.
drop table if exists named_owners;
create temporary table named_owners as
select u.id as unit_id, btrim(part) as name, u.apartment
  from billing_units u, regexp_split_to_table(u.name, '/') as part
 where btrim(part) <> '';
delete from named_owners n
 where (select count(*) from named_owners x where lower(x.name) = lower(n.name)) > 1;

update board_members m set billing_unit_id = n.unit_id
  from named_owners n
 where m.billing_unit_id is null and lower(btrim(m.name)) = lower(n.name);

insert into board_members (name, apartment, on_board, lives_here, billing_unit_id)
select n.name, n.apartment, false, lower(n.name) <> 'nancy capozza', n.unit_id
  from named_owners n
 where not exists (select 1 from board_members m where lower(btrim(m.name)) = lower(n.name));

-- Now that everyone is tied, bring each apartment in line with its people.
do $$ begin perform billing_sync_unit(id) from billing_units; end $$;
drop table named_owners;
