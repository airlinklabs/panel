-- Reports over months read one row per day instead of hundreds.
create table metrics_1d (like metrics_1h including all);
insert into metrics_1d (subject_id, kind, at, cpu, mem, disk, net_rx, net_tx, players)
  select subject_id, min(kind), to_timestamp(floor(extract(epoch from at) / 86400) * 86400), avg(cpu), avg(mem)::bigint, max(disk),
    avg(net_rx)::bigint, avg(net_tx)::bigint, max(players)
  from metrics_1h group by 1, 3;
-- Nodes are few among thousands of servers.
create index on metrics_raw (at) where kind = 'node';
create index on metrics_1h (at) where kind = 'node';
-- New rows become part of the time indexes at once instead of at the next vacuum.
alter index metrics_raw_at_idx set (autosummarize = on);
alter index metrics_5m_at_idx set (autosummarize = on);
alter index metrics_1h_at_idx set (autosummarize = on);
alter index metrics_1d_at_idx set (autosummarize = on);
