-- The server of the panel can lend its line as well, without a daemon. Its end belongs to the panel, not to a node.
alter table node_tunnels add column via_panel boolean not null default false,
  add check (not via_panel or (gateway_node_id is null and sftp_port is not null));
create table panel_gateway (
  id boolean primary key default true check (id), private_key_enc text not null, public_key text not null,
  address text not null, port int not null default 51818 check (port between 1 and 65535)
);

-- Where people reach a node: its gateway, the server of the panel, or itself.
create function node_public_address(node uuid) returns text language sql stable as $$
  select coalesce(
    (select g.address from node_tunnels t join nodes g on g.id = t.gateway_node_id where t.node_id = node),
    (select p.address from node_tunnels t, panel_gateway p where t.node_id = node and t.via_panel),
    (select address from nodes where id = node))
$$;
-- Nodes that share an address through a tunnel can use each port there only once.
create or replace function shared_port_taken(node uuid, wanted int) returns boolean language sql stable as $$
  with shared as (select node_id as id from node_tunnels where via_panel or gateway_node_id is not null),
  me as (select node_public_address(node) as address, exists (select 1 from shared where id = node) as tunneled),
  others as (select n.id from nodes n, me where n.id <> node and (me.tunneled or n.id in (select id from shared)) and node_public_address(n.id) = me.address)
  select exists (select 1 from allocations a, others o where a.node_id = o.id and a.port = wanted and a.server_id is not null)
    or exists (select 1 from vm_forwards f, others o where f.node_id = o.id and f.port = wanted)
    or exists (select 1 from node_tunnels t, me where t.sftp_port = wanted and node_public_address(t.node_id) = me.address)
    or (exists (select 1 from me where tunneled) and wanted in (22, 80, 443, 2022, 8443, 8444, 51818, 51819))
$$;
