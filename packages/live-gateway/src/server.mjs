#!/usr/bin/env node
/**
 * Standalone Live Gateway HTTP + MCP Server Entrypoint (`packages/live-gateway/src/server.mjs`).
 *
 * Defaults to `127.0.0.1:18787` (designed to sit behind local Mac + US NPS tunnel).
 * Override via `GATEWAY_HOST`, `GATEWAY_PORT`, `GATEWAY_DB_PATH`.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createGatewayApp } from './app.mjs';

const __filename = fileURLToPath(import.meta.url);

export function startGatewayServer(options = {}) {
  const ctx = createGatewayApp(options);
  const { app, ledger, host, port, prewarmedSyncedCount } = ctx;

  return new Promise((resolve, reject) => {
    const server = serve(
      {
        fetch: app.fetch,
        hostname: host,
        port,
      },
      (info) => {
        const boundPort = info?.port ?? port;
        if (!options.silent) {
          console.log(
            `[alpha-live-gateway] Listening on http://${host}:${boundPort} (prewarmed=${prewarmedSyncedCount}, db=${ledger.dbPath})`,
          );
        }
        resolve({
          ...ctx,
          port: boundPort,
          baseUrl: `http://${host}:${boundPort}`,
          server,
          close: () =>
            new Promise((resClose) => {
              try {
                ctx.stopHotReload?.();
              } catch {
                // ignore
              }
              server.close(() => {
                try {
                  ledger.close();
                } catch {
                  // ignore
                }
                resClose();
              });
            }),
        });
      },
    );

    server.on('error', (err) => {
      try {
        ctx.stopHotReload?.();
        ledger.close();
      } catch {
        // ignore
      }
      reject(err);
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  startGatewayServer()
    .then((running) => {
      const shutdown = async (signal) => {
        console.log(`\n[alpha-live-gateway] Received ${signal}, shutting down cleanly...`);
        await running.close();
        process.exit(0);
      };
      process.on('SIGINT', () => shutdown('SIGINT'));
      process.on('SIGTERM', () => shutdown('SIGTERM'));
    })
    .catch((err) => {
      console.error(`[alpha-live-gateway] Fatal startup error: ${err.message}`);
      process.exit(1);
    });
}
