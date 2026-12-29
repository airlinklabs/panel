-- Machines only get ports that were added to their node. Those they already have are added here, so nothing changes for them.
insert into allocations (id, node_id, ip, port)
  select gen_random_uuid(), f.node_id, '0.0.0.0', f.port from (select distinct node_id, port from vm_forwards) f
  where not exists (select 1 from allocations a where a.node_id = f.node_id and a.port = f.port);

-- True when another node at the same public address has this port in its list, used or not.
create function shared_port_listed(node uuid, wanted int) returns boolean language sql stable as $$
  with shared as (select node_id as id from node_tunnels where via_panel or gateway_node_id is not null)
  select exists (
    select 1 from allocations a join nodes n on n.id = a.node_id
    where a.port = wanted and n.id <> node
      and (node in (select id from shared) or n.id in (select id from shared))
      and lower(coalesce(node_public_address(n.id), '-')) = lower(coalesce(node_public_address(node), ''))
  )
$$;
