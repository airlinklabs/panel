-- The installer creates the first administrator with a password that was shown on a screen.
alter table users add column must_change_password boolean not null default false;
