create table subusers (
  id uuid primary key, server_id uuid not null references servers on delete cascade, user_id uuid not null references users on delete cascade,
  permissions text[] not null, expires_at timestamptz, created_at timestamptz not null default now(), unique (server_id, user_id)
);
create index on subusers (user_id);
create table invites (
  id uuid primary key, kind text not null, email citext not null, server_id uuid references servers on delete cascade, payload jsonb not null default '{}',
  token_hash bytea not null unique, invited_by uuid references users on delete set null, expires_at timestamptz not null, accepted_at timestamptz, created_at timestamptz not null default now()
);
create table api_keys (
  id uuid primary key, user_id uuid not null references users on delete cascade, name text not null, prefix text not null, key_hash bytea not null unique,
  scopes text[] not null, ip_allow text[] not null default '{}', mcp boolean not null default false, expires_at timestamptz, last_used_at timestamptz, last_used_ip inet, created_at timestamptz not null default now()
);
create table ssh_keys (
  id uuid primary key, user_id uuid not null references users on delete cascade, name text not null, public_key text not null, fingerprint text not null unique,
  last_used_at timestamptz, created_at timestamptz not null default now()
);
create table sftp_passwords (user_id uuid not null references users on delete cascade, server_id uuid not null references servers on delete cascade, password_hash text not null, created_at timestamptz not null default now(), primary key (user_id, server_id));
create table totp_secrets (user_id uuid primary key references users on delete cascade, secret_enc text not null, confirmed_at timestamptz, last_step bigint not null default 0);
create table recovery_codes (user_id uuid not null references users on delete cascade, code_hash bytea not null, used_at timestamptz, primary key (user_id, code_hash));
create table webauthn_credentials (
  id uuid primary key, user_id uuid not null references users on delete cascade, credential_id text not null unique, public_key bytea not null, sign_count bigint not null default 0,
  transports text[] not null default '{}', name text not null, last_used_at timestamptz, created_at timestamptz not null default now()
);
create table identity_providers (id uuid primary key, slug text not null unique, kind text not null, name text not null, issuer text, client_id text not null, client_secret_enc text not null, scopes text not null, enabled boolean not null default true, allow_signup boolean not null default false, created_at timestamptz not null default now());
create table identities (id uuid primary key, user_id uuid not null references users on delete cascade, provider_id uuid not null references identity_providers on delete cascade, subject text not null, label text not null default '', created_at timestamptz not null default now(), unique (provider_id, subject));

create table backup_targets (id uuid primary key, name citext not null unique, kind text not null check (kind in ('local','s3','sftp')), config_enc text, is_default boolean not null default false, created_at timestamptz not null default now());
create unique index one_default_target on backup_targets (is_default) where is_default;
create table backup_repositories (id uuid primary key, server_id uuid references servers on delete set null, target_id uuid not null references backup_targets, password_enc text not null, created_at timestamptz not null default now(), unique (server_id, target_id));
create table backups (
  id uuid primary key, server_id uuid not null references servers on delete cascade, repository_id uuid not null references backup_repositories, job_id uuid references jobs on delete set null,
  name text not null, note text not null default '', snapshot_id text, status text not null default 'pending', size bigint not null default 0, added_size bigint not null default 0, files bigint not null default 0,
  locked boolean not null default false, automatic boolean not null default false, ignore text[] not null default '{}', verified_at timestamptz, created_at timestamptz not null default now(), finished_at timestamptz
);
create index on backups (server_id, created_at desc);

create table database_hosts (
  id uuid primary key, name citext not null unique, engine text not null check (engine in ('mysql','postgres','redis')), host text not null, port int not null, public_host text, admin_user text not null, admin_password_enc text not null,
  max_databases int, node_id uuid references nodes on delete set null, created_at timestamptz not null default now()
);
create table databases (
  id uuid primary key, server_id uuid not null references servers on delete cascade, host_id uuid not null references database_hosts, name text not null, username text not null, password_enc text not null,
  allowed_hosts text not null default '%', size bigint not null default 0, created_at timestamptz not null default now(), unique (host_id, name)
);
create table mounts (id uuid primary key, name citext not null unique, description text not null default '', source text not null, target text not null, read_only boolean not null default true, user_mountable boolean not null default false, created_at timestamptz not null default now());
create table mount_targets (mount_id uuid not null references mounts on delete cascade, kind text not null check (kind in ('image','node')), target_id uuid not null, primary key (mount_id, kind, target_id));
create table server_mounts (server_id uuid not null references servers on delete cascade, mount_id uuid not null references mounts on delete cascade, primary key (server_id, mount_id));
create table firewall_rules (id uuid primary key, server_id uuid not null references servers on delete cascade, position int not null, action text not null check (action in ('allow','deny')), cidr cidr not null, port int, protocol text not null default 'any', note text not null default '');

create table automations (
  id uuid primary key, server_id uuid not null references servers on delete cascade, name text not null, enabled boolean not null default true, timezone text not null default 'UTC', graph jsonb not null, creator_id uuid references users on delete set null,
  hook_hash bytea unique, next_run_at timestamptz, last_run_at timestamptz, last_status text, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index on automations (next_run_at) where enabled;
create table automation_runs (id uuid primary key, automation_id uuid not null references automations on delete cascade, trigger jsonb not null, status text not null, steps jsonb not null default '[]', depth int not null default 0, started_at timestamptz not null default now(), finished_at timestamptz);
create index on automation_runs (automation_id, started_at desc);
create trigger touch before update on automations for each row execute function touch_updated_at();
