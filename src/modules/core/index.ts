import { Router, Request, Response } from 'express';
import { Module } from '../../handlers/moduleInit';
import logger from '../../handlers/logger';
import os from 'os';
import net from 'net';
import dns from 'dns/promises';
import prisma from '../../db';
import { checkNodeStatus } from '../../handlers/utils/node/nodeStatus';
import { isAuthenticated } from '../../handlers/utils/auth/authUtil';

function isBlockedIPv4(octets: number[]): boolean {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (private)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (private)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (private)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function expandIPv6(rawIp: string): number[] | null {
  const ip = rawIp.split('%')[0].toLowerCase();
  const [head, tail] = ip.split('::');
  if (ip.split('::').length > 2) return null;

  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const octets = token.split('.').map(Number);
        if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
          return null;
        }
        groups.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        const val = parseInt(token, 16);
        if (Number.isNaN(val) || val < 0 || val > 0xffff) return null;
        groups.push(val);
      }
    }
    return groups;
  };

  const headGroups = parsePart(head);
  const tailGroups = tail !== undefined ? parsePart(tail) : [];
  if (!headGroups || !tailGroups) return null;

  if (tail === undefined) {
    return headGroups.length === 8 ? headGroups : null;
  }

  const missing = 8 - (headGroups.length + tailGroups.length);
  if (missing < 0) return null;
  return [...headGroups, ...new Array<number>(missing).fill(0), ...tailGroups];
}

function isBlockedIp(ip: string): boolean {
  const cleanIp = ip.split('%')[0];
  if (net.isIPv4(cleanIp)) {
    return isBlockedIPv4(cleanIp.split('.').map(Number));
  }
  if (!net.isIPv6(cleanIp)) {
    return true;
  }

  const groups = expandIPv6(cleanIp);
  if (!groups) return true;

  const isAllZeroPrefix = (count: number) => groups.slice(0, count).every((g) => g === 0);

  // ::/128 (unspecified) and ::1/128 (loopback)
  if (isAllZeroPrefix(7) && (groups[7] === 0 || groups[7] === 1)) return true;

  // ::ffff:0:0/96 (IPv4-mapped) and ::/96 (IPv4-compatible)
  if (isAllZeroPrefix(5) && (groups[5] === 0xffff || groups[5] === 0)) {
    const octets = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
    return isBlockedIPv4(octets);
  }

  // 64:ff9b::/96 (NAT64)
  if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) {
    const octets = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
    return isBlockedIPv4(octets);
  }

  if ((groups[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 (unique local)
  if ((groups[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 (link-local)
  if ((groups[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 (site-local)
  if ((groups[0] & 0xff00) === 0xff00) return true; // ff00::/8 (multicast)

  return false;
}

function normalizeHost(rawAddress: string): string | null {
  const trimmed = rawAddress.trim();
  if (!trimmed || trimmed.length > 253) return null;

  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1);
    return net.isIPv6(inner) ? inner : null;
  }

  if (/[\s/@?#\\[\]]/.test(trimmed)) return null;
  if (trimmed.includes(':') && !net.isIPv6(trimmed)) return null;

  return trimmed;
}

const coreModule: Module = {
  info: {
    name: 'Core Module',
    description: 'This file is for all core functionality.',
    version: '1.0.0',
    moduleVersion: '1.0.0',
    author: 'AirLinkLab',
    license: 'MIT',
  },

  router: () => {
    const router = Router();

    router.get('/api/system/status', isAuthenticated(true), async (_req: Request, res: Response) => {
      try {
        const systemInfo = {
          hostname: os.hostname(),
          platform: os.platform(),
          arch: os.arch(),
          cpus: os.cpus().length,
          memory: {
            total: Math.round(os.totalmem() / (1024 * 1024 * 1024) * 100) / 100,
            free: Math.round(os.freemem() / (1024 * 1024 * 1024) * 100) / 100,
          },
          uptime: Math.floor(os.uptime() / 60),
        };

        const nodes = await prisma.node.findMany();
        const nodeStatuses = await Promise.all(
          nodes.map(async (node) => {
            try {
              const nodeWithStatus = await checkNodeStatus(node);
              const { key: _key, ...safeNode } = nodeWithStatus;
              return safeNode;
            } catch (error) {
              logger.error(`Error checking node status for ${node.name}:`, error);
              const { key: _key, ...safeNode } = node;
              return { ...safeNode, status: 'Error', error: 'Failed to check status' };
            }
          })
        );

        const serverCount = await prisma.server.count();
        const userCount = await prisma.users.count();

        res.json({
          system: systemInfo,
          nodes: nodeStatuses,
          stats: {
            servers: serverCount,
            users: userCount,
            nodes: nodes.length,
          },
        });
      } catch (error) {
        logger.error('Error fetching system status:', error);
        res.status(500).json({ error: 'Failed to fetch system status' });
      }
    });

    router.get('/api/health', (_req: Request, res: Response) => {
      res.status(200).json({ status: 'ok' });
    });

    router.post('/api/system/test-node-connection', isAuthenticated(true), async (req: Request, res: Response) => {
      try {
        const { address, port, key } = req.body;

        if (typeof address !== 'string' || port === undefined || port === null || typeof key !== 'string' || !key) {
          res.status(400).json({ error: 'Missing required parameters' });
          return;
        }

        const host = normalizeHost(address);
        if (!host) {
          res.status(400).json({ error: 'Invalid host address' });
          return;
        }

        const portStr = typeof port === 'number' ? String(port) : typeof port === 'string' ? port.trim() : '';
        if (!/^\d+$/.test(portStr)) {
          res.status(400).json({ error: 'Invalid port: must be an integer between 1 and 65535' });
          return;
        }
        const parsedPort = Number(portStr);
        if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
          res.status(400).json({ error: 'Invalid port: must be an integer between 1 and 65535' });
          return;
        }

        if (net.isIP(host)) {
          if (isBlockedIp(host)) {
            res.status(400).json({ error: 'Disallowed IP address' });
            return;
          }
        } else {
          let resolved: { address: string; family: number }[];
          try {
            resolved = await dns.lookup(host, { all: true });
          } catch {
            res.status(400).json({ error: 'Could not resolve host address' });
            return;
          }
          if (!resolved.length || resolved.some((entry) => isBlockedIp(entry.address))) {
            res.status(400).json({ error: 'Host resolves to a disallowed IP address' });
            return;
          }
        }

        const testNode = { address: address.trim(), port: parsedPort, key };

        const nodeWithStatus = await checkNodeStatus(testNode);

        if (nodeWithStatus.status === 'Offline') {
          res.status(400).json({ 
            success: false, 
            message: 'Failed to connect to node', 
            error: nodeWithStatus.error 
          });
          return;
        }
        res.json({
          success: true,
          message: 'Successfully connected to node',
          version: nodeWithStatus.versionRelease,
          status: nodeWithStatus.status,
        });
      } catch (error) {
        logger.error('Error testing node connection:', error);
        res.status(500).json({ 
          success: false, 
          message: 'Error testing node connection', 
          error: error instanceof Error ? error.message : 'Unknown error' 
        });
        return;
      }
    });

    router.get('/api/search', async (req: Request, res: Response) => {
      const userId = req.session?.user?.id;
      if (!userId) return res.status(401).json({ results: [] });

      const q = String(req.query.q || '').trim().toLowerCase();
      if (!q || q.length < 1) return res.json({ results: [] });

      try {
        const user = await prisma.users.findUnique({ where: { id: userId } });
        if (!user) return res.status(401).json({ results: [] });

        const results: { type: string; label: string; sub: string; url: string }[] = [];

        const serverWhere = user.isAdmin
          ? { OR: [{ name: { contains: q } }, { UUID: { contains: q } }] }
          : { ownerId: userId, OR: [{ name: { contains: q } }, { UUID: { contains: q } }] };

        const servers = await prisma.server.findMany({
          where: serverWhere as any,
          select: { UUID: true, name: true, description: true },
          take: 8,
        });

        servers.forEach(s => {
          results.push({ type: 'server', label: s.name, sub: s.description || s.UUID, url: `/server/${s.UUID}` });
        });

        if (user.isAdmin) {
          const users = await prisma.users.findMany({
            where: { OR: [{ username: { contains: q } }, { email: { contains: q } }] },
            select: { id: true, username: true, email: true },
            take: 5,
          });
          users.forEach(u => {
            results.push({ type: 'user', label: u.username, sub: u.email, url: `/admin/users/view/${u.id}/` });
          });

          const nodes = await prisma.node.findMany({
            where: { OR: [{ name: { contains: q } }, { address: { contains: q } }] },
            select: { id: true, name: true, address: true },
            take: 4,
          });
          nodes.forEach(n => {
            results.push({ type: 'node', label: n.name, sub: n.address, url: `/admin/node/${n.id}/stats` });
          });
        }

        res.json({ results });
      } catch (err) {
        logger.error('Search error:', err);
        res.status(500).json({ results: [] });
      }
    });

    return router;
  },
};

export default coreModule;
