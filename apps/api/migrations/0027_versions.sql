-- Versions: how the files and startup settings of a server were before the assistant changed them. The files are a snapshot next to the backups.
alter table backups add column version boolean not null default false;
create table server_versions (
  id uuid primary key, server_id uuid not null references servers on delete cascade, backup_id uuid not null unique references backups on delete cascade,
  user_id uuid references users on delete set null, chat_id uuid references ai_chats on delete set null, message_id uuid,
  kind text not null check (kind in ('assistant','undo','redo')), settings jsonb not null,
  -- What was done afterwards, without contents: [{tool, input}].
  steps jsonb not null default '[]', undone_by uuid references server_versions on delete set null, created_at timestamptz not null default now()
);
create index on server_versions (server_id, id);
create index on server_versions (chat_id);

-- A plan that the person approves, and the model and effort they chose.
alter table ai_chats drop constraint ai_chats_mode_check, add constraint ai_chats_mode_check check (mode in ('auto','ask','plan')),
  add column model_id uuid references ai_models on delete set null, add column effort text check (effort in ('low','medium','high'));
-- With a plan: the person also accepted the EULA of Minecraft.
alter table ai_actions add column accepted boolean not null default false;
alter table ai_models add column choice boolean not null default false, add column effort boolean not null default false;
