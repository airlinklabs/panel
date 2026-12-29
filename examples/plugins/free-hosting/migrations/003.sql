-- Free websites. The panel keeps them like servers, so the id is the one of a server.
create table sites (
  server_id uuid primary key,
  user_id uuid not null,
  username text not null,
  name text not null,
  node_id uuid not null,
  memory bigint not null,
  trashed boolean not null default false,
  blocked boolean not null default false,
  scanned_at timestamptz,
  -- When the owner said last that it is still needed
  renewed_at timestamptz not null default now(),
  warned boolean not null default false,
  expired boolean not null default false,
  created_at timestamptz not null default now()
);
create index on sites (user_id);
-- Free virtual machines
create table vms (
  vm_id uuid primary key,
  user_id uuid not null,
  username text not null,
  name text not null,
  image_id uuid not null,
  node_id uuid not null,
  memory bigint not null,
  -- As for servers
  place text not null default 'off' check (place in ('off', 'waiting', 'on')),
  waiting_since timestamptz,
  on_since timestamptz,
  off_since timestamptz,
  -- Why it was stopped last: time, start or admin
  stopped text,
  renewed_at timestamptz not null default now(),
  warned boolean not null default false,
  expired boolean not null default false,
  created_at timestamptz not null default now()
);
create index on vms (user_id);
create index vm_queue on vms (waiting_since) where place = 'waiting';
alter table events add column type text not null default 'server' check (type in ('server', 'site', 'vm'));
alter table created add column type text not null default 'server';
