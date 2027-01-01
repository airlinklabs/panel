-- The assistant: models it can use, conversations and what it did in them.
create table ai_models (
  id uuid primary key, name citext not null unique, url text not null, model text not null, key_enc text, context int not null default 128000 check (context >= 8000),
  extra jsonb not null default '{}', enabled boolean not null default true, last_error text, created_at timestamptz not null default now()
);
create table ai_chats (
  id uuid primary key, user_id uuid not null references users on delete cascade, server_id uuid references servers on delete set null,
  kind text not null default 'chat' check (kind in ('chat','repair')), title text not null, mode text not null default 'auto' check (mode in ('auto','ask')),
  status text not null default 'idle' check (status in ('idle','running','waiting')), error text, error_params jsonb not null default '{}', job_id uuid,
  -- Kinds of changes that need no further question in this conversation.
  allowed text[] not null default '{}', created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index on ai_chats (user_id, updated_at desc);
create index on ai_chats (server_id);
create table ai_messages (
  id uuid primary key, chat_id uuid not null references ai_chats on delete cascade, role text not null check (role in ('user','assistant')), content text not null default '',
  -- People: the page that was open. Assistant: what some providers want to get back.
  meta jsonb not null default '{}', created_at timestamptz not null default now()
);
create index on ai_messages (chat_id, id);
create table ai_actions (
  id uuid primary key, chat_id uuid not null references ai_chats on delete cascade, message_id uuid not null references ai_messages on delete cascade, call_id text not null,
  tool text not null, input jsonb not null, extra jsonb, changes boolean not null, sensitive boolean not null default false, elevated boolean not null default false, kind text not null default '',
  status text not null check (status in ('queued','waiting','approved','running','done','failed','denied','skipped')),
  reason text, result text, created_at timestamptz not null default now(), finished_at timestamptz
);
create index on ai_actions (chat_id, id);
create table ai_usage (
  user_id uuid not null references users on delete cascade, day date not null, model text not null, messages int not null default 0, requests int not null default 0,
  input_tokens bigint not null default 0, output_tokens bigint not null default 0, primary key (user_id, day, model)
);
create index on ai_usage (day);
-- What happens after a crash. Null: what the administrator chose for everyone.
alter table servers add column crash_repair text check (crash_repair in ('off','suggest','fix'));
-- `assistant` when a person let it do something.
alter table audit_log add column via text;
