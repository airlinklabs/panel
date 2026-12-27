import { createApp } from './app.tsx';
import { config } from './config.ts';

const app = createApp();
const server = Bun.serve({
  port: config.port,
  fetch: (request) => app.fetch(request),
});

console.log(`[frontend] Airlink UI v2 listening on ${server.url}`);
console.log(`[frontend] API origin: ${config.apiBaseUrl}`);

function shutdown() {
  server.stop();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
