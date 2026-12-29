-- Where a server is and how much memory it may use. The queue counts with them.
alter table servers add column node_id uuid, add column memory bigint;
-- Other servers that wait until their node has room, if that is turned on.
create table others (
  server_id uuid primary key,
  node_id uuid not null,
  memory bigint not null,
  name text not null,
  user_id uuid,
  locale text not null default 'en',
  since timestamptz not null default now()
);
