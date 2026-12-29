-- A website is a server behind the scenes: files, databases, backups, Git and access rights work the same.
alter table servers add column is_site boolean not null default false;
create index on servers (is_site) where deleted_at is null;
-- Eggs that the panel brings along and nobody chooses by hand.
alter table images add column builtin text unique;

create table sites (
  server_id uuid primary key references servers on delete cascade,
  type text not null default 'auto' check (type in ('auto','static','build','php','wordpress','node','python')),
  detected text, version text not null default '', root text not null default '', build_command text not null default '', start_command text not null default '',
  env_enc text, setup_enc text, applied text, redirect boolean not null default true, published_at timestamptz
);
create table site_domains (
  id uuid primary key, server_id uuid not null references servers on delete cascade, host citext not null, domain_id uuid references dns_domains on delete cascade,
  records jsonb not null default '[]', main boolean not null default false, token text not null, verified_at timestamptz, created_at timestamptz not null default now(),
  unique (server_id, host)
);
-- A name that is not proven yet blocks nobody else.
create unique index on site_domains (host) where verified_at is not null;
create index on site_domains (domain_id);
