-- When a person last opened a server, for sorting the dashboard.
alter table server_prefs add column viewed_at timestamptz;
-- What the check for malware found in a file of a ticket. Null: not checked yet.
alter table ticket_attachments add column scan jsonb;
