-- The storages of a node now also keep servers and their backups. The data folder of the daemon is one of them and always exists.
alter table servers add column pool_id uuid references vm_pools on delete restrict;
create index on servers (pool_id);
insert into vm_hosts (node_id) select id from nodes on conflict do nothing;
update vm_pools set kinds = '{servers,server_backups}' || kinds
  where id in (select distinct on (node_id) id from vm_pools where mount = '' order by node_id, created_at, id);
insert into vm_pools (id, node_id, name, kinds)
  select gen_random_uuid(), n.id, case when exists (select 1 from vm_pools p where p.node_id = n.id and p.name = 'local') then 'data folder' else 'local' end, '{servers,server_backups}'
  from nodes n where not exists (select 1 from vm_pools p where p.node_id = n.id and p.mount = '');
create function add_node_storage() returns trigger language plpgsql as $$ begin
  insert into vm_hosts (node_id) values (new.id) on conflict do nothing;
  insert into vm_pools (id, node_id, name, kinds) values (gen_random_uuid(), new.id, 'local', '{servers,server_backups}');
  return null;
end $$;
create trigger node_storage after insert on nodes for each row execute function add_node_storage();
