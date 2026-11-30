import type { ServerResponse } from 'node:http';
import type { Logger } from 'pino';

interface HttpLogRequest {
  method: string;
  routeOptions: { url?: string };
  log: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>;
}

interface HttpLogReply {
  raw: ServerResponse;
  statusCode: number;
  elapsedTime: number;
}

export async function watchHttpResponse(request: HttpLogRequest, reply: HttpLogReply) {
  const logAbort = () => {
    if (!reply.raw.writableFinished) {
      request.log.warn(
        {
          event: 'http_request_aborted',
          method: request.method,
          route: request.routeOptions.url,
          duration_ms: Math.round(reply.elapsedTime),
        },
        'HTTP request aborted',
      );
    }
  };
  reply.raw.once('close', logAbort);
  // Fastify also runs onResponse when the raw response emits an error.
  reply.raw.once('finish', () => {
    reply.raw.off('close', logAbort);
    logHttpResponse(request, reply);
  });
}

function logHttpResponse(request: HttpLogRequest, reply: HttpLogReply) {
  const route = request.routeOptions.url;
  const status = reply.statusCode;
  const level =
    status >= 500 ? 'error' : status >= 400 ? 'warn' : route === '/healthz' ? 'debug' : 'info';
  request.log[level](
    {
      event: 'http_request',
      method: request.method,
      route,
      status,
      duration_ms: Math.round(reply.elapsedTime),
    },
    'HTTP request complete',
  );
}
