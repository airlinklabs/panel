-- Profile pictures: uploaded by the person, or taken from the account they sign in with.
create table avatars (
  user_id uuid primary key references users(id) on delete cascade,
  data bytea not null,
  sha1 text not null,
  own boolean not null default true,
  updated_at timestamptz not null default now()
);
