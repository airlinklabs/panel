-- Dashboard, templates and console helpers
create table server_folders (id uuid primary key, user_id uuid not null references users on delete cascade, name text not null, color text not null default '', position int not null default 0);
create index on server_folders (user_id);
create table server_prefs (
  user_id uuid not null references users on delete cascade, server_id uuid not null references servers on delete cascade, favorite boolean not null default false, folder_id uuid references server_folders on delete set null,
  tags text[] not null default '{}', icon text not null default '', background text not null default '', position int not null default 0, primary key (user_id, server_id)
);
create table saved_commands (id uuid primary key, server_id uuid not null references servers on delete cascade, name text not null, command text not null, position int not null default 0, created_at timestamptz not null default now());
create index on saved_commands (server_id);
create table server_templates (id uuid primary key, name citext not null unique, description text not null default '', spec jsonb not null, self_service boolean not null default false, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table console_shares (id uuid primary key, token_hash bytea not null unique, server_id uuid not null references servers on delete cascade, creator_id uuid references users on delete set null, content text not null, expires_at timestamptz not null, created_at timestamptz not null default now());

-- Notifications, alerts and webhooks
create table notifications (id uuid primary key, user_id uuid not null references users on delete cascade, kind text not null, severity text not null default 'info', params jsonb not null default '{}', link text, read_at timestamptz, created_at timestamptz not null default now());
create index on notifications (user_id, id desc);
create table notification_channels (
  id uuid primary key, user_id uuid references users on delete cascade, kind text not null check (kind in ('email','discord','webhook','push')), name text not null, config_enc text, kinds text[] not null default '{}',
  enabled boolean not null default true, last_error text, created_at timestamptz not null default now()
);
create index on notification_channels (user_id);
create table alert_rules (
  id uuid primary key, name text not null, metric text not null, op text not null default '>' check (op in ('>','<')), value double precision not null default 0, for_minutes int not null default 5, severity text not null check (severity in ('info','warning','critical')),
  scope_type text not null default 'all' check (scope_type in ('all','node','location','server')), scope_id uuid, enabled boolean not null default true, builtin text unique, created_at timestamptz not null default now()
);
create table alerts (
  id uuid primary key, rule_id uuid not null references alert_rules on delete cascade, subject_type text not null, subject_id uuid not null, subject_name text not null, severity text not null, value double precision, detail text not null default '',
  acknowledged_by uuid references users on delete set null, acknowledged_at timestamptz, snoozed_until timestamptz, pinned boolean not null default false, opened_at timestamptz not null default now(), resolved_at timestamptz
);
create unique index one_open_alert on alerts (rule_id, subject_id) where resolved_at is null;
create index on alerts (opened_at desc);
create table node_events (node_id uuid not null references nodes on delete cascade, status text not null, at timestamptz not null default now(), primary key (node_id, at));
create table webhooks (
  id uuid primary key, user_id uuid references users on delete cascade, server_id uuid references servers on delete cascade, name text not null, url text not null, secret_enc text not null, events text[] not null, enabled boolean not null default true,
  failures int not null default 0, disabled_reason text, created_at timestamptz not null default now()
);
create table webhook_deliveries (
  id uuid primary key, webhook_id uuid not null references webhooks on delete cascade, event text not null, payload jsonb not null, status text not null default 'pending' check (status in ('pending','succeeded','failed')), attempts int not null default 0,
  response_status int, response_body text, error text, created_at timestamptz not null default now(), finished_at timestamptz
);
create index on webhook_deliveries (webhook_id, id desc);

-- Announcements and tickets
create table announcements (
  id uuid primary key, title text not null, body text not null, severity text not null default 'info' check (severity in ('info','warning','critical','success')), audience jsonb not null default '{"type":"all"}', public boolean not null default false, dismissible boolean not null default true,
  starts_at timestamptz not null default now(), ends_at timestamptz, author_id uuid references users on delete set null, created_at timestamptz not null default now()
);
create table announcement_dismissals (announcement_id uuid not null references announcements on delete cascade, user_id uuid not null references users on delete cascade, primary key (announcement_id, user_id));
create table ticket_categories (id uuid primary key, name citext not null unique, description text not null default '', position int not null default 0);
create table tickets (
  id uuid primary key, number bigint generated always as identity unique, user_id uuid not null references users on delete cascade, category_id uuid references ticket_categories on delete set null, server_id uuid references servers on delete set null, assignee_id uuid references users on delete set null,
  subject text not null, status text not null default 'open' check (status in ('open','answered','waiting','closed')), priority text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), closed_at timestamptz
);
create index on tickets (user_id); create index on tickets (status, updated_at desc);
create table ticket_messages (id uuid primary key, ticket_id uuid not null references tickets on delete cascade, author_id uuid references users on delete set null, body text not null, internal boolean not null default false, staff boolean not null default false, created_at timestamptz not null default now());
create index on ticket_messages (ticket_id, id);
create table ticket_attachments (id uuid primary key, message_id uuid not null references ticket_messages on delete cascade, name text not null, mime text not null, size int not null, data bytea not null);
create table canned_replies (id uuid primary key, name citext not null unique, body text not null);
create table support_grants (id uuid primary key, ticket_id uuid not null references tickets on delete cascade, server_id uuid not null references servers on delete cascade, permissions text[] not null, granted_by uuid not null references users on delete cascade, expires_at timestamptz not null, created_at timestamptz not null default now());
create index on support_grants (server_id);

-- Scanner
create table scan_findings (
  id uuid primary key, server_id uuid not null references servers on delete cascade, job_id uuid references jobs on delete set null, path text not null, inner_path text not null default '', rule text not null, severity text not null, matched text not null default '', sha256 text not null, size bigint not null,
  status text not null default 'open' check (status in ('open','ignored','quarantined')), quarantine_id text, virustotal jsonb, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique (server_id, path, rule, sha256)
);
create table scan_ignores (sha256 text primary key, note text not null default '', created_by uuid references users on delete set null, created_at timestamptz not null default now());
create table hash_reports (sha256 text primary key, report jsonb not null, at timestamptz not null default now());

-- Names, Git and content
create table dns_domains (
  id uuid primary key, name citext not null unique, provider text not null, zone_id text not null, token_enc text not null, reserved text[] not null default '{}', per_server int not null default 1, enabled boolean not null default true, created_at timestamptz not null default now()
);
create table subdomains (
  id uuid primary key, server_id uuid not null references servers on delete cascade, domain_id uuid not null references dns_domains on delete cascade, name citext not null, kind text not null default 'game' check (kind in ('game','web')), allocation_id uuid references allocations on delete set null, web_port int,
  records jsonb not null default '[]', error text, created_at timestamptz not null default now(), unique (domain_id, name)
);
create index on subdomains (server_id);
create table git_links (
  server_id uuid primary key references servers on delete cascade, url text not null, branch text not null default 'main', subfolder text not null default '', target text not null default '', username text not null default '', secret_enc text, conflict text not null default 'keep' check (conflict in ('keep','overwrite')),
  ignore text[] not null default '{}', restart boolean not null default false, backup boolean not null default false, hook_token_enc text, updated_at timestamptz not null default now()
);
create table git_deploys (id uuid primary key, server_id uuid not null references servers on delete cascade, job_id uuid references jobs on delete set null, commit_id text, message text, author text, status text not null default 'pending', source text not null, result jsonb, created_at timestamptz not null default now());
create index on git_deploys (server_id, id desc);
create table server_content (
  id uuid primary key, server_id uuid not null references servers on delete cascade, kind text not null, path text not null, source text not null, project_id text not null, version_id text not null, name text not null, version text not null, icon_url text, sha512 text, pinned boolean not null default false, dependencies jsonb not null default '[]',
  installed_at timestamptz not null default now(), unique (server_id, path)
);
create table hosted_files (id uuid primary key, server_id uuid not null references servers on delete cascade, kind text not null, name text not null, sha1 text not null, size bigint not null, token text not null unique, data bytea not null, created_at timestamptz not null default now());

-- Extensions
create table registries (id uuid primary key, name citext not null unique, url text not null, public_key text, official boolean not null default false, enabled boolean not null default true, index_cache jsonb, fetched_at timestamptz, error text);
create table plugins (
  id text primary key, version text not null, manifest jsonb not null, enabled boolean not null default false, granted text[] not null default '{}', settings jsonb not null default '{}', secrets_enc text, source text not null default 'upload', checksum text not null, failures int not null default 0, disabled_reason text, migrated text[] not null default '{}',
  installed_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table themes (id text primary key, version text not null, manifest jsonb not null, source text not null default 'upload', checksum text not null, installed_at timestamptz not null default now());
create table plugin_kv (plugin_id text not null references plugins on delete cascade, key text not null, value jsonb not null, primary key (plugin_id, key));

create trigger touch before update on tickets for each row execute function touch_updated_at();
create trigger touch before update on server_templates for each row execute function touch_updated_at();
create trigger touch before update on scan_findings for each row execute function touch_updated_at();
