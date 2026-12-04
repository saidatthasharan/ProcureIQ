import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { createApiApp } from './src/server/app.ts';
import { PostgresPhaseF2RepositoryRegistry } from './src/server/repositories/postgresPhaseF2Repositories.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer(): Promise<void> {
  const { app, env, f2Repositories, close } = createApiApp();
  const isPostgresBound = f2Repositories instanceof PostgresPhaseF2RepositoryRegistry;

  if (env.nodeEnv !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const httpServer = app.listen(env.port, '0.0.0.0', () => {
    console.log(
      `[MyMark ProcureIQ] Unified server listening on http://0.0.0.0:${env.port} (env=${env.nodeEnv}, provider=${env.databaseProvider}, repositories=${
        isPostgresBound
          ? 'PostgresPhaseF2RepositoryRegistry'
          : 'InMemoryPhaseF2RepositoryRegistry'
      })`
    );
  });

  let shuttingDown = false;
  const handleGracefulShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[MyMark ProcureIQ] Received ${signal}. Closing HTTP server and database connections...`);
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
    await close();
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void handleGracefulShutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void handleGracefulShutdown('SIGTERM');
  });
}

startServer().catch((err) => {
  console.error('[MyMark ProcureIQ] Fatal server startup error:', err);
  process.exit(1);
});
