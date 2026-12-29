create extension if not exists citext;
create function touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

create table settings (
  key text primary key, value jsonb, secret_enc text,
  updated_at timestamptz not null default now()
);

create table users (
  id uuid primary key, email citext not null unique, username citext not null unique,
  password_hash text, locale text not null default 'en', timezone text not null default 'UTC',
  preferences jsonb not null default '{}', quota jsonb not null default '{}',
  email_verified_at timestamptz, suspended_at timestamptz, suspend_reason text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table sessions (
  id uuid primary key, user_id uuid not null references users on delete cascade, token_hash bytea not null unique,
  ip inet, user_agent text, location text, device_hash bytea, impersonator_id uuid references users on delete cascade,
  elevated_until timestamptz, last_used_at timestamptz not null default now(),
  expires_at timestamptz not null, created_at timestamptz not null default now()
);
create index on sessions (user_id);
create table one_time_tokens (
  id uuid primary key, purpose text not null, subject_id uuid, token_hash bytea not null unique,
  payload jsonb not null default '{}', expires_at timestamptz not null, used_at timestamptz,
  created_at timestamptz not null default now()
);
create index on one_time_tokens (purpose, subject_id);
create table login_attempts (key text primary key, failures int not null, blocked_until timestamptz, updated_at timestamptz not null default now());

create table roles (
  id uuid primary key, name citext not null unique, description text not null default '', is_system boolean not null default false,
  permissions text[] not null default '{}', created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table user_roles (
  id uuid primary key, user_id uuid not null references users on delete cascade, role_id uuid not null references roles on delete cascade,
  scope_type text not null default 'all' check (scope_type in ('all','node','location','server')), scope_id uuid,
  unique nulls not distinct (user_id, role_id, scope_type, scope_id), check ((scope_type = 'all') = (scope_id is null))
);
create index on user_roles (user_id);

create table locations (id uuid primary key, name citext not null unique, description text not null default '', created_at timestamptz not null default now());
create table nodes (
  id uuid primary key, name citext not null unique, location_id uuid references locations on delete set null,
  public_key text, address text, direct_url text, limits jsonb not null default '{}', overallocate jsonb not null default '{}',
  tags text[] not null default '{}', status text not null default 'pending', maintenance boolean not null default false, draining boolean not null default false,
  protocol text, version text, info jsonb not null default '{}', latency_ms int, last_seen_at timestamptz, enroll_log jsonb not null default '[]',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table node_connections (node_id uuid primary key references nodes on delete cascade, instance_id text not null, connected_at timestamptz not null default now());

create table images (
  id uuid primary key, name text not null, author text not null default '', description text not null default '',
  update_url text, current_version_id uuid, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table image_versions (
  id uuid primary key, image_id uuid not null references images on delete cascade, version int not null, source_format text not null,
  source_doc text not null, normalized jsonb not null, checksum text not null, created_at timestamptz not null default now(),
  unique (image_id, version)
);
alter table images add foreign key (current_version_id) references image_versions;

create table servers (
  id uuid primary key, short_id text not null unique, external_id text unique, owner_id uuid not null references users, node_id uuid not null references nodes,
  image_version_id uuid not null references image_versions, name text not null, description text not null default '',
  state text not null default 'offline', install_state text not null default 'pending' check (install_state in ('pending','installing','ready','failed')),
  generation bigint not null default 1, limits jsonb not null, feature_limits jsonb not null default '{}', startup text not null, docker_image text not null,
  crash_policy jsonb not null default '{}', features jsonb not null default '{}',
  suspended_at timestamptz, suspend_reason text, suspend_until timestamptz, transferring_to uuid references nodes,
  deleted_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index on servers (owner_id) where deleted_at is null;
create index on servers (node_id) where deleted_at is null;
create table server_variables (server_id uuid not null references servers on delete cascade, key text not null, value text not null, primary key (server_id, key));

create table allocations (
  id uuid primary key, node_id uuid not null references nodes on delete cascade, ip inet not null, port int not null check (port between 1 and 65535),
  alias text, notes text not null default '', server_id uuid references servers on delete set null, is_primary boolean not null default false,
  created_at timestamptz not null default now(), unique (node_id, ip, port)
);
create index on allocations (server_id);
create unique index one_primary on allocations (server_id) where is_primary;

create table jobs (
  id uuid primary key, type text not null, status text not null default 'queued' check (status in ('queued','waiting','running','cancelling','succeeded','failed','cancelled')),
  actor_id uuid references users on delete set null, server_id uuid references servers on delete cascade, node_id uuid references nodes on delete cascade, parent_id uuid references jobs on delete cascade,
  input jsonb not null default '{}', result jsonb, phase text not null default '', done bigint not null default 0, total bigint not null default 0, unit text not null default '',
  attempt int not null default 1, max_attempts int not null default 1, concurrency_key text, error_code text, error_message text,
  started_at timestamptz, finished_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index on jobs (server_id, created_at desc);
create index on jobs (actor_id, created_at desc);
create index on jobs (node_id) where status in ('queued','waiting','running','cancelling');
create table job_logs (id bigint generated always as identity primary key, job_id uuid not null references jobs on delete cascade, line text not null, at timestamptz not null default now());
create index on job_logs (job_id, id);

create table audit_log (
  id uuid not null, at timestamptz not null default now(), actor_type text not null, actor_id uuid, actor_name text, impersonator_id uuid,
  action text not null, target_type text, target_id text, server_id uuid, ip inet, changes jsonb not null default '{}', primary key (id, at)
) partition by range (at);
create table audit_log_default partition of audit_log default;
create index on audit_log (at desc);
create index on audit_log (server_id, at desc);
create index on audit_log (actor_id, at desc);

create table metrics_raw (
  subject_id uuid not null, kind text not null, at timestamptz not null, cpu real not null, mem bigint not null, disk bigint not null,
  net_rx bigint not null, net_tx bigint not null, players int, primary key (subject_id, at)
);
create index on metrics_raw using brin (at);
create table metrics_5m (like metrics_raw including all);
create table metrics_1h (like metrics_raw including all);
create table idempotency_keys (actor text not null, key text not null, request_hash text not null, status int, body jsonb, created_at timestamptz not null default now(), primary key (actor, key));

do $$ declare t text; begin
  foreach t in array array['settings','users','roles','nodes','images','servers','jobs'] loop
    execute format('create trigger touch before update on %I for each row execute function touch_updated_at()', t);
  end loop;
end $$;
