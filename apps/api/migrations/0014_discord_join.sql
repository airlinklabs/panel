-- Someone who signs in with Discord can be added to one Discord server. The bot of the same application does it.
alter table identity_providers add column join_guild boolean not null default false;
alter table identity_providers add column guild_id text not null default '';
alter table identity_providers add column bot_token_enc text;
