-- Moving in from another panel
create table migrations (
  id uuid primary key, kind text not null check (kind in ('pterodactyl','pelican','airlink-v1')), name text not null, config_enc text not null,
  status text not null default 'ready' check (status in ('ready','running','succeeded','partial','failed')), job_id uuid references jobs on delete set null, report jsonb,
  created_by uuid references users on delete set null, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
-- What was already created, so a second run continues instead of creating everything twice.
create table migration_map (migration_id uuid not null references migrations on delete cascade, kind text not null, key text not null, id text not null, primary key (migration_id, kind, key));
create trigger touch before update on migrations for each row execute function touch_updated_at();

-- Copies of whole nodes
create table node_backups (
  id uuid primary key, node_id uuid references nodes on delete set null, node_name text not null, target_id uuid references backup_targets on delete set null, job_id uuid references jobs on delete set null,
  status text not null default 'running' check (status in ('running','succeeded','partial','failed')), daemon_config text not null default '', network jsonb not null default '[]',
  created_at timestamptz not null default now(), finished_at timestamptz
);
create table node_backup_items (
  node_backup_id uuid not null references node_backups on delete cascade, server_id uuid not null references servers on delete cascade, backup_id uuid references backups on delete set null, error text,
  primary key (node_backup_id, server_id)
);
