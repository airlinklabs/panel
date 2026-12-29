-- What servers and virtual machines send and receive in a month, and the limit for it. The limit of a server is in servers.limits.
alter table vms add column traffic jsonb not null default '{}';
create table traffic (
  subject_id uuid primary key, kind text not null check (kind in ('server','vm')),
  -- First day of the month in UTC that rx and tx belong to.
  period date not null, rx bigint not null default 0, tx bigint not null default 0,
  -- The last sums of the node. The difference to the next report is new traffic.
  seen_rx bigint not null, seen_tx bigint not null,
  -- Whether the node was told that the limit is reached.
  over boolean not null default false
);
create index on traffic (kind) where over;
