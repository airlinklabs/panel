import prisma from '../../db';
import { DaemonClient, daemonScheme } from '../../lib/daemon';
import { primaryPort } from '../servers/servers.daemon';

/** 48 hours of 5-minute samples, same limit as the legacy collector. */
export const MAX_PLAYER_POINTS = 288;

const CHECK_TIMEOUT_MS = 3_000;

/**
 * Asks every node daemon for its Minecraft player count and stores one
 * PlayerStats row. Offline daemons count as zero, so one bad node never
 * breaks the sample.
 */
export async function collectPlayerStats() {
  const servers = await prisma.server.findMany({
    select: {
      UUID: true,
      Ports: true,
      node: { select: { address: true, port: true, key: true } },
    },
  });
  const scheme = await daemonScheme();

  let totalPlayers = 0;
  let maxPlayers = 0;
  let onlineServers = 0;

  await Promise.all(
    servers.map(async (server) => {
      const port = primaryPort(server);
      if (!port) return;
      try {
        const daemon = new DaemonClient(server.node, scheme, CHECK_TIMEOUT_MS);
        const result = await daemon.players(server.UUID, server.node.address, port);
        if (!result.online) return;
        onlineServers += 1;
        totalPlayers += Math.max(0, Number(result.onlinePlayers) || 0);
        maxPlayers += Math.max(0, Number(result.maxPlayers) || 0);
      } catch {
        // The daemon is offline or the server is not a Minecraft server.
      }
    }),
  );

  const row = await prisma.playerStats.create({
    data: {
      totalPlayers,
      maxPlayers,
      onlineServers,
      totalServers: servers.length,
    },
  });

  // Keep only the newest MAX_PLAYER_POINTS rows.
  const stale = await prisma.playerStats.findMany({
    orderBy: { timestamp: 'desc' },
    skip: MAX_PLAYER_POINTS,
    select: { id: true },
  });
  if (stale.length > 0) {
    await prisma.playerStats.deleteMany({ where: { id: { in: stale.map((entry) => entry.id) } } });
  }

  return {
    timestamp: row.timestamp,
    totalPlayers: row.totalPlayers,
    maxPlayers: row.maxPlayers,
    onlineServers: row.onlineServers,
    totalServers: row.totalServers,
  };
}

/** Everything the /admin/analytics page needs, in one payload. */
export async function getAnalyticsSummary() {
  const [servers, users, nodeRows, images, loginCount, logins, history] = await Promise.all([
    prisma.server.findMany({
      select: {
        UUID: true,
        name: true,
        Memory: true,
        Cpu: true,
        Storage: true,
        Suspended: true,
        imageId: true,
        nodeId: true,
        ownerId: true,
        owner: { select: { username: true, email: true } },
        image: { select: { name: true } },
      },
    }),
    prisma.users.findMany({ select: { id: true, isAdmin: true } }),
    prisma.node.findMany({
      select: { id: true, name: true, address: true, port: true, ram: true, cpu: true, disk: true },
      orderBy: { id: 'asc' },
    }),
    prisma.images.findMany({ select: { id: true, name: true } }),
    prisma.loginHistory.count(),
    prisma.loginHistory.findMany({
      orderBy: { timestamp: 'desc' },
      take: 10,
      select: { timestamp: true, ipAddress: true, user: { select: { username: true } } },
    }),
    prisma.playerStats.findMany({
      orderBy: { timestamp: 'desc' },
      take: MAX_PLAYER_POINTS,
      select: { timestamp: true, totalPlayers: true, maxPlayers: true, onlineServers: true, totalServers: true },
    }),
  ]);

  const allocated = servers.reduce(
    (sum, server) => ({
      memory: sum.memory + (server.Memory || 0),
      cpu: sum.cpu + (server.Cpu || 0),
      storage: sum.storage + (server.Storage || 0),
    }),
    { memory: 0, cpu: 0, storage: 0 },
  );

  const imageCounts = new Map<number, number>();
  for (const server of servers) {
    imageCounts.set(server.imageId, (imageCounts.get(server.imageId) ?? 0) + 1);
  }
  const topImages = images
    .map((image) => ({ name: image.name || `Image ${image.id}`, count: imageCounts.get(image.id) ?? 0 }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  const topServers = [...servers]
    .sort((a, b) => b.Memory - a.Memory)
    .slice(0, 6)
    .map((server) => ({
      uuid: server.UUID,
      name: server.name,
      memory: server.Memory,
      cpu: server.Cpu,
      storage: server.Storage,
      owner: server.owner.username || server.owner.email,
      image: server.image?.name || '-',
      suspended: server.Suspended,
    }));

  const ascending = [...history].reverse();
  const latest = ascending.length > 0 ? ascending[ascending.length - 1] : null;

  return {
    totals: {
      servers: servers.length,
      suspended: servers.filter((server) => server.Suspended).length,
      users: users.length,
      admins: users.filter((user) => user.isAdmin).length,
      nodes: nodeRows.length,
      images: images.length,
    },
    allocated,
    topImages,
    topServers,
    nodes: nodeRows.map((node) => ({
      ...node,
      servers: servers.filter((server) => server.nodeId === node.id).length,
    })),
    players: { latest, history: ascending },
    logins: {
      total: loginCount,
      recent: logins.map((entry) => ({
        timestamp: entry.timestamp,
        ipAddress: entry.ipAddress,
        username: entry.user.username,
      })),
    },
  };
}
