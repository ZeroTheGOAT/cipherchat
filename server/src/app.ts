/**
 * Server assembly — separated from index.ts so tests can boot the full
 * stack (embedded Postgres + Express + Socket.IO) programmatically.
 */

import express, { type Express } from 'express';
import { createServer, type Server as HttpServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ServerConfig } from './config.ts';
import { startDatabase, type Database } from './db.ts';
import { requireAuth, sessionMiddleware } from './auth.ts';
import { securityHeaders } from './security.ts';
import { accountRoutes } from './routes-account.ts';
import { inviteRoutes } from './routes-invites.ts';
import { chatRoutes } from './routes-chats.ts';
import { messageRoutes } from './routes-messages.ts';
import { mediaRoutes } from './routes-media.ts';
import { groupRoutes } from './routes-groups.ts';
import { webauthnRoutes } from './routes-webauthn.ts';
import { timeLockRoutes, sweepExpiredTimeLocks } from './routes-timelock.ts';
import { callRoutes } from './routes-calls.ts';
import { setupRealtime, emitToUser, type Io } from './realtime.ts';
import { sweepExpired } from './queue.ts';

export function getLanIps(): string[] {
  const ifaces = os.networkInterfaces();
  const ips: string[] = [];
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  return ips;
}

const here = path.dirname(fileURLToPath(import.meta.url));

export interface RunningServer {
  app: Express;
  httpServer: HttpServer;
  io: Io;
  db: Database;
  config: ServerConfig;
  stop: () => Promise<void>;
}

export async function createRelayServer(config: ServerConfig): Promise<RunningServer> {
  const db = await startDatabase(config);

  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders(config.isProduction));
  app.use(express.json({ limit: '256kb' }));
  app.use(sessionMiddleware(db.pool));

  const httpServer = createServer(app);
  const { io, publishPresence } = setupRealtime(httpServer, db.pool, config);
  app.use(accountRoutes(db.pool, config, publishPresence));
  app.use(inviteRoutes(db.pool, config));
  app.use(chatRoutes(db.pool, config));
  app.use(messageRoutes(db.pool, config, io));
  app.use(mediaRoutes(db.pool, config, io));
  app.use(groupRoutes(db.pool, config, io));
  app.use(webauthnRoutes(db.pool, config));
  app.use(timeLockRoutes(db.pool, config, io));
  app.use(callRoutes(db.pool, config));

  app.get('/api/network-info', requireAuth, (_req, res) => {
    res.json({
      lanIps: getLanIps(),
      serverPort: config.port,
      isProduction: config.isProduction,
    });
  });

  // production: serve the client build (same origin, strict CSP applies)
  const clientDist = path.resolve(here, '../../client/dist');
  if (config.isProduction && existsSync(clientDist)) {
    app.use(express.static(clientDist, { index: false }));
    app.get(/^(?!\/api|\/socket\.io).*/, (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  // consistent error shape; never leak internals — registered last
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[error]', err.message);
    res.status(500).json({ error: 'internal_error' });
  });

  // expiry sweep: apply deadlines for idle queues and purge old status records
  const sweepTimer = setInterval(() => {
    sweepExpired(db.pool, config.statusTtlHours)
      .then(({ expired }) => {
        for (const s of expired) {
          emitToUser(io, s.senderId, 'message:status', {
            messageId: s.messageId,
            state: s.state,
            queueDeadline: null,
            clearedAt: s.clearedAt.toISOString(),
            recipientSavedAt: null,
            checkedAt: new Date().toISOString(),
          });
        }
      })
      .catch((err) => console.error('[sweep]', err.message));
    sweepExpiredTimeLocks(db.pool, io).catch((err) => console.error('[timelock-sweep]', err.message));
  }, config.sweepIntervalSeconds * 1000);
  sweepTimer.unref();

  return {
    app,
    httpServer,
    io,
    db,
    config,
    stop: async () => {
      clearInterval(sweepTimer);
      io.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await db.stop();
    },
  };
}
