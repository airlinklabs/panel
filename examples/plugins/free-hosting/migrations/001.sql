create table servers (
  server_id uuid primary key,
  user_id uuid not null,
  username text not null,
  name text not null,
  image_id uuid not null,
  trashed boolean not null default false,
  -- off: may not run, waiting: in the queue, on: holds one of the places
  place text not null default 'off' check (place in ('off', 'waiting', 'on')),
  waiting_since timestamptz,
  on_since timestamptz,
  off_since timestamptz,
  empty_since timestamptz,
  -- Why it was stopped last: empty, time or start
  stopped text,
  scanned_at timestamptz,
  blocked boolean not null default false,
  created_at timestamptz not null default now()
);
create index on servers (user_id);
create index queue on servers (waiting_since) where place = 'waiting';
create table events (
  id bigint generated always as identity primary key,
  server_id uuid not null,
  server_name text not null,
  user_id uuid not null,
  username text not null,
  kind text not null,
  key text not null,
  detail text not null default '',
  blocked boolean not null,
  -- open: nobody looked at it, done: closed, allowed: closed and never reported again for this server
  state text not null default 'open' check (state in ('open', 'done', 'allowed')),
  created_at timestamptz not null default now()
);
create unique index known on events (server_id, key) where state <> 'done';
-- Remembers how often someone created a server, also after it is gone.
create table created (user_id uuid not null, at timestamptz not null default now());
create index on created (user_id, at);
