import { loadConfig } from './config.ts';
import { createRelayServer, getLanIps } from './app.ts';

const config = loadConfig();
const server = await createRelayServer(config);

server.httpServer.listen(config.port, '0.0.0.0', () => {
  console.log(`[cipherchat] relay listening on http://localhost:${config.port}`);
  for (const ip of getLanIps()) {
    console.log(`[cipherchat] LAN address:     http://${ip}:${config.port}`);
  }
  console.log(`[cipherchat] queue TTL ${config.queueTtlHours}h, sweep every ${config.sweepIntervalSeconds}s`);
});

async function shutdown() {
  console.log('[cipherchat] shutting down…');
  await server.stop().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
