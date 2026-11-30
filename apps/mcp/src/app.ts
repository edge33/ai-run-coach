import { randomUUID } from 'node:crypto';
import { type Config, isAllowedRequest, logger, watchHttpResponse } from '@hub/core';
import type { Store } from '@hub/db';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import Fastify, { type FastifyBaseLogger, LogController } from 'fastify';
import { createMcpServer } from './tools.ts';

export function buildMcpApp(
  store: Store,
  config: Config,
  log: FastifyBaseLogger = logger.child({ service: 'mcp', transport: 'http' }),
) {
  const app = Fastify({
    loggerInstance: log,
    genReqId: () => randomUUID(),
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 65536,
  });
  app.addHook('onRequest', watchHttpResponse);
  app.addHook('onRequest', async (request, reply) => {
    if (request.url === '/healthz') return;
    if (!isAllowedRequest(config, request.headers.host, request.headers.origin))
      return reply.code(403).send({ error: 'ORIGIN_NOT_ALLOWED' });
  });
  app.get('/healthz', async () => {
    await store.assertReady();
    return { status: 'ok' };
  });
  app.post('/mcp', async (request, reply) => {
    const server = createMcpServer(store, config, request.log);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    reply.raw.once('close', () => {
      void server
        .close()
        .catch(() => request.log.warn({ code: 'MCP_CLOSE_FAILED' }, 'MCP close failed'));
    });
    try {
      await server.connect(transport);
      reply.hijack();
      await transport.handleRequest(request.raw, reply.raw, request.body);
    } catch {
      request.log.error({ code: 'MCP_REQUEST_FAILED' }, 'MCP request failed');
      if (!reply.raw.headersSent)
        reply.raw.writeHead(500, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32603, message: 'Internal error' },
          }),
        );
      else reply.raw.end();
      await server.close();
    }
  });
  app.route({
    method: ['GET', 'DELETE'],
    url: '/mcp',
    handler: async (_request, reply) =>
      reply.header('Allow', 'POST').code(405).send({ error: 'Stateless MCP uses POST' }),
  });
  return app;
}
