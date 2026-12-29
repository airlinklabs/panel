-- 10 nodes, 1,000 servers with ports, users and shared access, and months of measurements and activity.
\set ON_ERROR_STOP on
set synchronous_commit = off;
create temp table img as select v.id from image_versions v join images i on i.id = v.image_id limit 1;
insert into users (id, email, username, email_verified_at)
  select gen_random_uuid(), 'load' || n || '@example.com', 'load' || n, now() from generate_series(1, 500) n;
insert into nodes (id, name, address, status, protocol, version, info, last_seen_at)
  select gen_random_uuid(), 'load-' || n, '192.0.2.' || n, 'offline', '1', '0.1.0',
    '{"os":"Debian 13","arch":"x86_64","cpuThreads":32,"memoryTotal":137438953472,"memoryUsed":68719476736,"diskTotal":2000000000000,"diskUsed":900000000000,"cpuPercent":40,"warnings":[]}', now()
  from generate_series(1, 10) n;
create temp table n as select id, row_number() over () - 1 as k from nodes where name like 'load-%';
create temp table u as select id, row_number() over () - 1 as k from users where username like 'load%';
create temp table s as select gen_random_uuid() as id, k from generate_series(0, 999) k;
insert into servers (id, short_id, owner_id, node_id, image_version_id, name, description, install_state, limits, feature_limits, startup, docker_image, crash_policy, created_at)
  select s.id, 'ld' || lpad(to_hex(s.k), 6, '0'), u.id, n.id, (select id from img),
    (array['Survival','Creative','Lobby','Skyblock','Events'])[1 + s.k % 5] || ' ' || s.k, 'Seeded', 'ready',
    '{"io":500,"cpu":200,"disk":10737418240,"pids":512,"swap":0,"cpuset":"","memory":4294967296,"network":0,"oomKill":true}',
    '{"backups":5,"databases":2,"subdomains":1,"allocations":3}', 'sh run.sh', 'alpine:3.21',
    '{"restart":true,"maxRestarts":3,"windowSeconds":600,"cleanExitIsCrash":false}', now() - s.k * interval '6 hours'
  from s join u on u.k = s.k % 500 join n on n.k = s.k % 10;
insert into allocations (id, node_id, ip, port, server_id, is_primary)
  select gen_random_uuid(), n.id, ('192.0.2.' || n.k + 1)::inet, 20000 + p, s.id, s.id is not null
  from n cross join generate_series(0, 299) p left join s on s.k = p * 10 + n.k and p < 100;
insert into subusers (id, server_id, user_id, permissions)
  select gen_random_uuid(), s.id, u.id, '{server.view,server.console.read}' from s cross join generate_series(1, 5) i join u on u.k = (s.k + i * 37) % 500;
-- The person who is measured can see all servers and also has 50 of their own.
update servers set owner_id = (select id from users where username = 'admin') where id in (select id from s where k < 50);
-- Measurements arrive in the order of time, so they are also stored that way.
create temp table x as select id, 'server' as kind, 1 as f from s union all select id, 'node', 20 from n;
insert into metrics_raw select x.id, x.kind, date_trunc('minute', now()) - m * interval '1 minute', 40 + m % 60, x.f * 2e9 + m, x.f * 5e9, m * 100, m * 90, m % 30
  from generate_series(1, 1440) m cross join x order by m desc;
insert into metrics_5m select x.id, x.kind, date_trunc('hour', now()) - m * interval '5 minutes', 40 + m % 60, x.f * 2e9 + m, x.f * 5e9, m * 100, m * 90, m % 30
  from generate_series(1, 2016) m cross join x order by m desc;
insert into metrics_1h select x.id, x.kind, date_trunc('hour', now()) - m * interval '1 hour', 40 + m % 60, x.f * 2e9 + m, x.f * 5e9, m * 100, m * 90, m % 30
  from generate_series(1, 2160) m cross join x order by m desc;
insert into metrics_1d select x.id, x.kind, date_trunc('day', now()) - m * interval '1 day', 40 + m % 60, x.f * 2e9 + m, x.f * 5e9, m * 100, m * 90, m % 30
  from generate_series(1, 364) m cross join x order by m desc;
insert into audit_log (id, at, actor_type, actor_id, actor_name, action, target_type, target_id, server_id, ip)
  select gen_random_uuid(), now() - m * interval '5 seconds', 'user', u.id, 'load' || u.k, 'server.power.start', 'server', s.id::text, s.id, '192.0.2.1'
  from generate_series(1, 300000) m join s on s.k = m % 1000 join u on u.k = m % 500;
insert into jobs (id, type, status, actor_id, server_id, created_at, started_at, finished_at)
  select gen_random_uuid(), 'server.power', 'succeeded', u.id, s.id, now() - m * interval '1 minute', now(), now()
  from generate_series(1, 50000) m join s on s.k = m % 1000 join u on u.k = m % 500;
insert into notifications (id, user_id, kind, params)
  select gen_random_uuid(), u.id, 'backup_failed', '{"server":"x"}' from u cross join generate_series(1, 40);
insert into tickets (id, user_id, server_id, subject, status) select gen_random_uuid(), u.id, s.id, 'Question ' || s.k, (array['open','closed'])[1 + s.k % 2] from s join u on u.k = s.k % 500;
vacuum analyze metrics_raw, metrics_5m, metrics_1h, metrics_1d, servers, allocations, users, audit_log, jobs, notifications, tickets, subusers;
