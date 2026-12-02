import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { createApiApp } from './src/server/app.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer(): Promise<void> {
  const { app, env } = createApiApp();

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

  app.listen(env.port, '0.0.0.0', () => {
    console.log(
      `[ProcureIQ] Unified server listening on http://0.0.0.0:${env.port} (env=${env.nodeEnv}, persistence=${env.supabase.configured ? 'configured' : 'not_configured'})`
    );
  });
}

startServer().catch((err) => {
  console.error('[ProcureIQ] Fatal server startup error:', err);
  process.exit(1);
});
