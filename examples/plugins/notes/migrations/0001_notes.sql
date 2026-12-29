create table notes (
  id bigint generated always as identity primary key,
  server_id uuid not null,
  author text not null,
  text text not null check (length(text) between 1 and 5000),
  created_at timestamptz not null default now()
);
create index on notes (server_id, id desc);
