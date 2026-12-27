import { daemonScheme, toWebSocketScheme } from '../lib/daemon';
import { SESSION_COOKIE } from '../middleware/session';
import { findServerDaemonContext } from '../modules/servers/servers.daemon';
import { sessionStore } from '../sessions/session-store';

/**
 * Authenticated browser → daemon WebSocket proxy.
 *
 * daemon-v2 does not accept auth headers on upgrades, so the API performs the
 * session/server ownership check here and sends the daemon key in the first
 * `auth` frame only. The key never reaches the browser.
 */
type SocketKind = 'console' | 'status' | 'events';

export type ProxyData = {
  kind: SocketKind;
  uuid: string;
  upstreamUrl: string;
  key: string;
  userId: number;
};

type UpstreamState = {
  socket: WebSocket;
  kind: SocketKind;
};

const upstreams = new WeakMap<object, UpstreamState>();

const UPSTREAM_PATH: Record<SocketKind, (uuid: string) => string> = {
  console: (uuid) => `/container/${encodeURIComponent(uuid)}`,
  status: (uuid) => `/containerstatus/${encodeURIComponent(uuid)}`,
  events: (uuid) => `/containerevents/${encodeURIComponent(uuid)}`,
};

function cookieValue(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [rawName, ...rest] = part.trim().split('=');
    if (rawName === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

export async function upgradeServerSocket(request: Request, server: {
  upgrade: (request: Request, options: { data: ProxyData }) => boolean | Promise<boolean>;
}): Promise<boolean> {
  const url = new URL(request.url);
  const match = url.pathname.match(/^\/api\/servers\/([^/]+)\/(console|status|events)$/);
  if (!match) return false;

  const kind = match[2] as SocketKind;
  const uuid = decodeURIComponent(match[1]);
  const sid = cookieValue(request.headers.get('cookie'), SESSION_COOKIE);
  if (!sid) return false;
  const session = await sessionStore.get(sid).catch(() => null);
  const user = session?.user;
  if (!user) return false;

  const context = await findServerDaemonContext(user, uuid);
  if (!context) return false;

  const scheme = toWebSocketScheme(await daemonScheme());
  const data: ProxyData = {
    kind,
    uuid: context.server.UUID,
    key: context.node.key,
    userId: user.id,
    upstreamUrl: `${scheme}://${context.node.address}:${context.node.port}${UPSTREAM_PATH[kind](context.server.UUID)}`,
  };
  return server.upgrade(request, { data });
}

function dataOf(ws: object): ProxyData | null {
  return (ws as { data?: ProxyData }).data ?? null;
}

async function sendToBrowser(ws: { send: (data: string | ArrayBuffer) => void }, value: unknown): Promise<void> {
  if (typeof value === 'string') {
    ws.send(value);
    return;
  }
  if (value instanceof ArrayBuffer) {
    ws.send(value);
    return;
  }
  if (ArrayBuffer.isView(value)) {
    ws.send(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer);
    return;
  }
  if (value instanceof Blob) {
    ws.send(await value.arrayBuffer());
  }
}

function browserFrameText(message: unknown): string {
  if (typeof message === 'string') return message;
  if (message instanceof ArrayBuffer) return Buffer.from(message).toString('utf8');
  if (ArrayBuffer.isView(message)) {
    return Buffer.from(message.buffer, message.byteOffset, message.byteLength).toString('utf8');
  }
  return '';
}

export const websocketHandlers = {
  open(ws: object) {
    const data = dataOf(ws);
    if (!data) return;
    const upstream = new WebSocket(data.upstreamUrl);
    upstreams.set(ws, { socket: upstream, kind: data.kind });
    upstream.onopen = () => {
      upstream.send(JSON.stringify({ event: 'auth', args: [data.key] }));
    };
    upstream.onmessage = (event) => {
      void sendToBrowser(ws as { send: (data: string | ArrayBuffer) => void }, event.data);
    };
    upstream.onerror = () => {
      (ws as { close: (code?: number, reason?: string) => void }).close(1011, 'Daemon socket error');
    };
    upstream.onclose = () => {
      (ws as { close: (code?: number, reason?: string) => void }).close(1000, 'Daemon socket closed');
    };
  },

  message(ws: object, message: unknown) {
    const state = upstreams.get(ws);
    if (!state || state.kind !== 'console') return;
    const text = browserFrameText(message);
    if (!text) return;
    let frame: unknown;
    try {
      frame = JSON.parse(text);
    } catch {
      return;
    }
    if (!frame || typeof frame !== 'object') return;
    const command = (frame as { event?: unknown; command?: unknown });
    if (command.event !== 'CMD' || typeof command.command !== 'string' || command.command.length > 1_000) return;
    state.socket.send(JSON.stringify({ event: 'CMD', command: command.command }));
  },

  close(ws: object) {
    const state = upstreams.get(ws);
    upstreams.delete(ws);
    if (state && state.socket.readyState <= WebSocket.OPEN) state.socket.close();
  },
};
