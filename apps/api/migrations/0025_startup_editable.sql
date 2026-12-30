-- The start command belongs to administrators, unless they leave it to the people of a server.
alter table servers add column startup_editable boolean not null default false;
