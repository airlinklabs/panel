-- Uploaded pictures for server cards and the look of the panel. Whoever knows the random id may see one.
create table pictures (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  data bytea not null,
  created_at timestamptz not null default now()
);
create index pictures_user on pictures (user_id);
