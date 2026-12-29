-- A node can use the line and the address of another place: a node with a public address, or any WireGuard server.
create table node_tunnels (
  node_id uuid primary key references nodes on delete cascade, number int generated always as identity unique,
  gateway_node_id uuid references nodes on delete restrict, sftp_port int,
  private_key_enc text not null, public_key text not null, preshared_key_enc text,
  addresses text[] not null default '{}', mtu int not null default 1420, peer_public_key text not null default '', endpoint text not null default '', keepalive int not null default 25,
  created_at timestamptz not null default now(), check (gateway_node_id is distinct from node_id), check (gateway_node_id is null or sftp_port is not null)
);
create index on node_tunnels (gateway_node_id);
-- The end of these tunnels on a node that lends its line. One key and one port for all of them.
create table node_gateways (node_id uuid primary key references nodes on delete cascade, private_key_enc text not null, public_key text not null, port int not null default 51819 check (port between 1 and 65535));
alter table vm_hosts add column only_tunnel boolean not null default false;

-- Nodes behind the same gateway share one public address, so each port exists there only once.
create function shared_port_taken(node uuid, wanted int) returns boolean language sql stable as $$
  with gate as (select coalesce((select gateway_node_id from node_tunnels where node_id = node), node) as id),
  others as (select t.node_id as id from node_tunnels t, gate where t.gateway_node_id = gate.id and t.node_id <> node union select gate.id from gate where gate.id <> node)
  select exists (select 1 from allocations a, others o where a.node_id = o.id and a.port = wanted and a.server_id is not null)
    or exists (select 1 from vm_forwards f, others o where f.node_id = o.id and f.port = wanted)
    or exists (select 1 from node_tunnels t, gate where t.gateway_node_id = gate.id and t.sftp_port = wanted)
    or (exists (select 1 from node_tunnels where node_id = node and gateway_node_id is not null) and wanted in (22, 80, 443, 2022, 8443, 8444, 51819))
$$;
