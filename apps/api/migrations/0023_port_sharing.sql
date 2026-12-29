-- Ports at a shared public address stay unique, also for the panel machine and the panel tunnel.
create or replace function shared_port_taken(node uuid, wanted int) returns boolean language sql stable as $$
  with shared as (select node_id as id from node_tunnels where via_panel or gateway_node_id is not null),
  me as (
    select lower(coalesce(node_public_address(node), '')) as address,
      exists (select 1 from shared where id = node) as tunneled,
      exists (
        select 1 from panel_gateway p, node_tunnels t
        where t.via_panel and lower(p.address) = lower(coalesce(node_public_address(node), ''))
      ) as panel,
      exists (select 1 from node_gateways k, node_tunnels t where k.node_id = node and t.gateway_node_id = node) as gateway
  ),
  others as (
    select n.id from nodes n, me
    where n.id <> node
      and (me.tunneled or n.id in (select id from shared))
      and lower(coalesce(node_public_address(n.id), '-')) = me.address
  )
  select exists (select 1 from allocations a, others o where a.node_id = o.id and a.port = wanted and a.server_id is not null)
    or exists (select 1 from vm_forwards f, others o where f.node_id = o.id and f.port = wanted)
    or exists (select 1 from node_tunnels t, me where t.sftp_port = wanted and lower(coalesce(node_public_address(t.node_id), '-')) = me.address)
    or (exists (select 1 from me where tunneled or panel) and wanted in (22, 80, 443, 2022, 8443, 8444, 51818, 51819))
    or exists (select 1 from panel_gateway p, node_tunnels t, me where t.via_panel and p.port = wanted and me.panel)
    or exists (select 1 from node_gateways k, me where k.node_id = node and k.port = wanted and me.gateway)
$$;
