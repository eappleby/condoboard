-- 372 12th board tracker. Keeps the date of a charge's first automatic
-- increase as it was entered, so the form never changes on its own.
-- next_increase_on stays the date of the next increase to apply, which the
-- billing run moves on after each one. Re-runnable.

alter table billing_plans add column if not exists increase_starts_on date;

update billing_plans
   set increase_starts_on = next_increase_on
 where increase_starts_on is null and next_increase_on is not null;
