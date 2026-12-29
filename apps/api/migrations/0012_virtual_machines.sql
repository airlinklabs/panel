-- Virtual machines (experimental)
create table vm_clusters (id uuid primary key, name citext not null unique, links jsonb not null default '[]', checked_at timestamptz, created_at timestamptz not null default now());
create table vm_hosts (
  node_id uuid primary key references nodes on delete cascade, enabled boolean not null default false, emulation boolean not null default false,
  report jsonb not null default '{}', problems text[] not null default '{}', roles text[] not null default '{compute,images,backups}',
  talk_ip inet, talk_port int not null default 8444 check (talk_port between 1 and 65535), cluster_id uuid references vm_clusters on delete set null,
  over jsonb not null default '{}', naming jsonb, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table vm_pools (
  id uuid primary key, node_id uuid not null references vm_hosts on delete cascade, name citext not null, mount text not null default '',
  kinds text[] not null default '{disks,images,backups}', total bigint not null default 0, used bigint not null default 0, error text, created_at timestamptz not null default now(),
  unique (node_id, name)
);
create table vm_tunnels (
  id uuid primary key, number int generated always as identity unique, node_id uuid not null references vm_hosts on delete cascade, name citext not null,
  private_key_enc text not null, public_key text not null, listen_port int not null default 0, addresses text[] not null default '{}', mtu int not null default 1420,
  peer_public_key text not null default '', preshared_key_enc text, endpoint text not null default '', allowed_ips text[] not null default '{0.0.0.0/0,::/0}', keepalive int not null default 25,
  gateway_node_id uuid references vm_hosts on delete restrict, gateway_key_enc text, gateway_port int, created_at timestamptz not null default now(), unique (node_id, name)
);
create table vm_networks (
  id uuid primary key, number int generated always as identity unique, node_id uuid not null references vm_hosts on delete cascade, name citext not null,
  nat boolean not null default false, cidr cidr not null, gateway inet, first inet, last inet, announce boolean not null default false,
  tunnel_id uuid references vm_tunnels on delete restrict, dns text[] not null default '{}', created_at timestamptz not null default now(), unique (node_id, name)
);
create table vm_images (
  id uuid primary key, name citext not null unique, kind text not null check (kind in ('cloud','iso')), url text not null, checksum text not null default '', os text not null default '',
  username text not null default '', size bigint not null default 0, min_disk bigint not null default 0, enabled boolean not null default true, created_at timestamptz not null default now()
);
create table vm_image_files (
  image_id uuid not null references vm_images on delete cascade, pool_id uuid not null references vm_pools on delete cascade, status text not null default 'loading' check (status in ('loading','ready','failed')),
  error text, updated_at timestamptz not null default now(), primary key (image_id, pool_id)
);
create table vms (
  id uuid primary key, number int generated always as identity unique, name text not null, node_id uuid not null references vm_hosts on delete restrict, owner_id uuid not null references users on delete restrict,
  status text not null default 'creating' check (status in ('creating','ready','failed','busy','deleting')), error text, state text not null default 'offline',
  vcpus int not null check (vcpus > 0), memory bigint not null check (memory > 0), cpu_percent int not null default 0, network_bps bigint not null default 0,
  mac text not null unique, uefi boolean not null default false, image_id uuid references vm_images on delete set null,
  iso_image_id uuid references vm_images on delete set null, iso_pool_id uuid references vm_pools on delete set null, boot_iso boolean not null default false,
  cloud_enc text, cloud_revision int not null default 1, firewall jsonb not null default '{}', limits jsonb not null default '{}', backup jsonb not null default '{}', stat jsonb not null default '{}',
  suspended_at timestamptz, suspend_reason text, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index on vms (node_id);
create index on vms (owner_id);
create table vm_disks (id uuid primary key, vm_id uuid not null references vms on delete cascade, pool_id uuid not null references vm_pools on delete restrict, position int not null, size bigint not null check (size > 0), unique (vm_id, position) deferrable);
create index on vm_disks (pool_id);
create table vm_addresses (id uuid primary key, network_id uuid not null references vm_networks on delete restrict, vm_id uuid not null references vms on delete cascade, ip inet not null, unique (network_id, ip));
create index on vm_addresses (vm_id);
create table vm_forwards (
  id uuid primary key, vm_id uuid not null references vms on delete cascade, node_id uuid not null references vm_hosts on delete cascade, protocol text not null check (protocol in ('tcp','udp')),
  port int not null check (port between 1 and 65535), target int not null check (target between 1 and 65535), unique (node_id, protocol, port)
);
create index on vm_forwards (vm_id);
create table vm_names (
  vm_id uuid primary key references vms on delete cascade, domain_id uuid not null references dns_domains on delete restrict, name citext not null, uses jsonb not null default '[]', locked boolean not null default false,
  records jsonb not null default '[]', error text, created_at timestamptz not null default now(), unique (domain_id, name)
);
create table vm_backups (
  id uuid primary key, vm_id uuid not null references vms on delete cascade, pool_id uuid not null references vm_pools on delete restrict, name text not null default '', status text not null default 'running' check (status in ('running','ready','failed')),
  automatic boolean not null default false, size bigint not null default 0, disks jsonb not null default '[]', error text, created_at timestamptz not null default now(), finished_at timestamptz
);
create index on vm_backups (vm_id, id desc);
create trigger touch before update on vm_hosts for each row execute function touch_updated_at();
