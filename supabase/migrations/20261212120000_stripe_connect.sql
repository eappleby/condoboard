-- Self-Managed Building. Each building's own Stripe account, through
-- Stripe Connect.
--
-- A building's board connects its Stripe account on Billing, Settings, and
-- the billing function then charges on that account with the platform's
-- key. 372 12th, the one building with billing before this, keeps using its
-- own key, STRIPE_SECRET_KEY, until it connects: stripe_legacy says so.
--
-- Safe to run more than once.

alter table buildings add column if not exists stripe_account text;
alter table buildings add column if not exists stripe_connected boolean not null default false;
alter table buildings add column if not exists stripe_name text;
alter table buildings add column if not exists stripe_connected_at timestamptz;
alter table buildings add column if not exists stripe_legacy boolean not null default false;
alter table buildings add column if not exists fee_percent numeric(5, 3) not null default 0;
alter table buildings add column if not exists fee_fixed_cents integer not null default 0;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'buildings_fee_ok') then
    alter table buildings add constraint buildings_fee_ok
      check (fee_percent >= 0 and fee_percent <= 20 and fee_fixed_cents >= 0 and fee_fixed_cents <= 1000);
  end if;
end $$;

-- One building per Stripe account. A disconnected building keeps its
-- account, so its owners' saved banks can be found again if it reconnects.
create unique index if not exists buildings_stripe_account on buildings (stripe_account) where stripe_account is not null;

comment on column buildings.stripe_account is 'The building''s own Stripe account, acct_..., once connected. Kept after a disconnect.';
comment on column buildings.stripe_legacy is 'Uses STRIPE_SECRET_KEY, the building''s own account key, until it connects. Only 372 12th.';
comment on column buildings.fee_percent is 'The platform''s fee on each payment, as a percent, taken from what the building receives.';

-- 372 12th: the oldest building with billing, and only before any building
-- has connected or been marked, so a replay marks nothing new.
update buildings set stripe_legacy = true
 where id = (select id from buildings where billing order by created_at, id limit 1)
   and not exists (select 1 from buildings where stripe_legacy or stripe_account is not null);

create or replace function smb_admin_buildings() returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id, 'name', b.name, 'address', b.address, 'billing', b.billing, 'paused', b.paused,
      'created_at', b.created_at,
      'stripe_connected', b.stripe_connected, 'stripe_name', b.stripe_name, 'stripe_legacy', b.stripe_legacy,
      'fee_percent', b.fee_percent, 'fee_fixed_cents', b.fee_fixed_cents,
      'people', (select count(*) from board_members m where m.building_id = b.id),
      'board', (select count(*) from board_members m where m.building_id = b.id and m.on_board),
      'responsibilities', (select count(*) from responsibilities t where t.building_id = b.id),
      'apartments', (select count(*) from billing_units u where u.building_id = b.id)
    ) order by b.created_at, b.id), '[]'::jsonb)
    from buildings b
$$;

revoke all on function smb_admin_buildings() from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function smb_admin_buildings() to service_role;
  end if;
end $$;
