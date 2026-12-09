-- Self-Managed Building. The superadmin's view of payments, and keeping
-- stored passwords from a superadmin who opens a building.
--
-- 1. account_secrets is closed to a token marked smb_guest, which the proxy
--    sets for a superadmin who is not on the building's own board. The
--    proxy refuses them too, and encrypts every password before it is
--    stored, so this is the database's own check behind those.
-- 2. smb_admin_payments() lists every payment with its building, apartment
--    and invoice, for the Admin page's totals.
--
-- Safe to run more than once.

drop policy if exists "own building" on account_secrets;
create policy "own building" on account_secrets for all to authenticated
  using (building_id = (select current_building())
    and coalesce((nullif(current_setting('request.jwt.claims', true), '')::json->>'smb_guest')::boolean, false) = false)
  with check (building_id = (select current_building())
    and coalesce((nullif(current_setting('request.jwt.claims', true), '')::json->>'smb_guest')::boolean, false) = false);

comment on table account_secrets is
  'Account passwords, stored encrypted by the proxy. Readable only with a building token that is not a guest''s.';

create or replace function smb_admin_payments() returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb)
    from (
      select p.id, p.created_at, p.settled_at, p.amount_cents, p.fee_cents, p.method, p.status, p.stripe_pi,
             p.building_id, b.name as building, p.unit_id, u.apartment, u.name as owners,
             i.number as invoice_number, i.description
        from billing_payments p
        join buildings b on b.id = p.building_id
        left join billing_units u on u.id = p.unit_id
        left join billing_invoices i on i.id = p.invoice_id
       order by p.created_at desc
       limit 5000
    ) x
$$;

revoke all on function smb_admin_payments() from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function smb_admin_payments() to service_role;
  end if;
end $$;
