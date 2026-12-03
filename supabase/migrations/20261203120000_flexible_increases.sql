-- 372 12th board tracker. A recurring charge's automatic increase can now
-- repeat every so many months, not only every year, and can add a dollar
-- amount to each apartment instead of a percent. Re-runnable: columns are
-- added only when missing and the function is replaced in place.

alter table billing_plans add column if not exists increase_months int not null default 12;
alter table billing_plans add column if not exists increase_kind text not null default 'percent';
alter table billing_plans add column if not exists increase_cents int;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'billing_plans_increase_months_check') then
    alter table billing_plans add constraint billing_plans_increase_months_check check (increase_months between 1 and 120);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'billing_plans_increase_kind_check') then
    alter table billing_plans add constraint billing_plans_increase_kind_check check (increase_kind in ('percent', 'amount'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'billing_plans_increase_cents_check') then
    alter table billing_plans add constraint billing_plans_increase_cents_check check (increase_cents is null or increase_cents >= 0);
  end if;
end $$;

-- Applies every increase that has come due by p_today, as many steps as
-- were missed, then moves the date on by the charge's own number of months.
-- A percent rounds to the cent the way the billing function's increased()
-- does. A dollar amount is added to each apartment's amount.
create or replace function billing_apply_increases(p_today date) returns int
language plpgsql as $$
declare
  p record;
  n int := 0;
begin
  for p in select id from billing_plans
            where active and next_increase_on is not null and next_increase_on <= p_today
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

revoke all on function billing_apply_increases(date) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function billing_apply_increases(date) to service_role;
  end if;
end $$;
