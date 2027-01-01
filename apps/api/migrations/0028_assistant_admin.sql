-- The person needs their administrator role for this action. Their own rights on the place are not enough.
alter table ai_actions add column admin boolean not null default false;
