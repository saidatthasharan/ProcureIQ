import type { Handler, HandlerEvent, HandlerContext } from '@netlify/functions';
import serverless from 'serverless-http';
import { createApiApp } from '../../src/server/app.ts';

let cachedHandler: ReturnType<typeof serverless> | undefined;

async function getHandler() {
  if (!cachedHandler) {
    const runtime = createApiApp();
    cachedHandler = serverless(runtime.app, { binary: ['application/octet-stream'] });
  }
  return cachedHandler;
}

export const handler: Handler = async (event: HandlerEvent, context: HandlerContext) => {
  try {
    const run = await getHandler();
    return await run(event as any, context as any);
  } catch (error) {
    console.error('[MySource API] Function invocation failed', error);
    return {
      statusCode: 503,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ error: 'SERVICE_UNAVAILABLE', message: 'The API runtime could not initialise. Check server environment configuration.' }),
    };
  }
};
