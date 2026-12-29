-- The picture behind a server card: one for each egg, and one for a single server that wins over it.
-- server_prefs.background is no longer used. It stays, so an older version still starts after going back.
alter table images add column background text not null default '';
alter table servers add column background text not null default '';
