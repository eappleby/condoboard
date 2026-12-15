-- Billing is managed by a person chosen on Billing, Settings, instead of
-- whoever holds a chosen responsibility. Evan asked on 2026-12-14.
-- manager_task_id becomes a dead column.

alter table billing_settings
  add column if not exists manager_person_id uuid references board_members(id) on delete set null;

-- Copy today's holder, worked out the old way, then clear the old setting
-- so a replay finds nothing to copy and never undoes a later choice.
update billing_settings s
   set manager_person_id = m.id
  from responsibilities t
  join board_roles r on r.id = t.role_id
  join board_members m on m.id = r.member_id and m.on_board
 where t.id = s.manager_task_id
   and t.building_id = s.building_id
   and m.building_id = s.building_id
   and s.manager_person_id is null;

update billing_settings set manager_task_id = null where manager_task_id is not null;

-- The chosen person, while they are on this building's board. Otherwise
-- nobody, and then every board member manages billing.
create or replace function billing_manager_id(p_building uuid) returns uuid
language sql stable as $$
  select m.id
    from billing_settings s
    join board_members m on m.id = s.manager_person_id and m.on_board and m.building_id = s.building_id
   where s.building_id = p_building
$$;
