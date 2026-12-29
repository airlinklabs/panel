---

title: Networking
description: Ports, names, HTTPS, the firewall and IPv6.
---

## Ports

Each server has one main port. On its page **Network** people can add more, up to their limit. A port works with TCP and UDP. Changes apply after a restart.

## Names for players

Connect a domain at Cloudflare under **Administration → Nodes → Domains**. People can then choose names such as `survival.example.com` for their server. Airlink creates the DNS records, for Minecraft also the one that lets players leave out the port.

A domain at another provider works for [websites](/panel/websites/) with one wildcard record.

The API token needs only the permission _Zone, DNS, Edit_ for that domain.

## Websites of servers

If a plugin has a website, for example a map, give it a name of its own under **Network**. Airlink then serves it with HTTPS, and its port does not need to be open to the internet. Point the name to the panel. If you use [your own proxy](../install/#your-own-reverse-proxy), forward these names to the panel too.

## Firewall of a server

Rules say which addresses can reach a port, for example the port of a web console only from home. The first rule that fits decides. Changes are active at once.

## What servers can reach

Every server is in a network of its own. It can reach the internet, but not

- other servers, except through their public address and port, which is how a proxy reaches its servers,
- private addresses, for example your home network,
- services on the node, and the metadata service of cloud providers.

Exceptions belong into [`daemon.toml`](../configuration/#the-daemon) on the node:

```toml
[network]
allow_networks = ["192.168.1.0/24"]
allow_host_ports = [3306]
```

With Docker 28 or older, published ports of your own containers on the node, for example a database in Docker, also need an entry in `allow_host_ports`. Ports of servers never do.

The rules are in an nftables table called `airlink`. Airlink does not touch your own rules. If two daemons run on one machine, only the first manages the firewall, and the other shows a warning.

## IPv6

Servers get IPv6 if the node has it. Airlink uses addresses of its own for them and translates them, so your provider does not have to route a network to you.

## Protection against attacks

Airlink limits connections and the size of requests, but it cannot stop a flood that fills your line. Use a provider with DDoS protection, or a service such as TCPShield for Minecraft.
