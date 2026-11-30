import { PlanRevisionConflictError } from '@hub/core';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  CancelledNotificationSchema,
  isJSONRPCErrorResponse,
  isJSONRPCNotification,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
  type RequestId,
} from '@modelcontextprotocol/sdk/types.js';
import type { FastifyBaseLogger } from 'fastify';

const methods = new Set(['initialize', 'ping', 'tools/list', 'tools/call']);

interface PendingCall {
  method: string;
  tool?: string;
  started: number;
}

type Outcome = 'success' | 'tool_error' | 'rpc_error' | 'cancelled' | 'aborted' | 'send_error';

export function logMcpTransport(
  transport: Transport,
  log: Pick<FastifyBaseLogger, 'info' | 'warn'>,
  toolNames: ReadonlySet<string>,
): Transport {
  const pending = new Map<RequestId, PendingCall>();

  function finishCall(
    id: RequestId,
    call: PendingCall,
    outcome: Outcome,
    details?: {
      rpc_code?: number;
      bytes?: number;
      error_code?: typeof PlanRevisionConflictError.code;
    },
  ) {
    // Close or cancellation can settle a call while its response is being sent.
    if (pending.get(id) !== call) return;
    pending.delete(id);
    log[outcome === 'success' ? 'info' : 'warn'](
      {
        event: 'mcp_call',
        method: call.method,
        tool: call.tool,
        outcome,
        duration_ms: Math.round(performance.now() - call.started),
        ...details,
      },
      'MCP call finished',
    );
  }

  const logged: Transport = {
    get sessionId() {
      return transport.sessionId;
    },
    setProtocolVersion: (version) => transport.setProtocolVersion?.(version),
    start() {
      transport.onmessage = (message, extra) => {
        if (isJSONRPCRequest(message)) {
          const name = message.params?.name;
          pending.set(message.id, {
            method: methods.has(message.method) ? message.method : 'unknown',
            tool:
              message.method === 'tools/call' && typeof name === 'string' && toolNames.has(name)
                ? name
                : undefined,
            started: performance.now(),
          });
        } else if (isJSONRPCNotification(message) && message.method === 'notifications/cancelled') {
          const cancellation = CancelledNotificationSchema.safeParse(message);
          const id = cancellation.data?.params.requestId;
          // The SDK ignores cancellation notifications with a missing or falsy request ID.
          if (id) {
            const call = pending.get(id);
            if (call) finishCall(id, call, 'cancelled');
          }
        }
        logged.onmessage?.(message, extra);
      };
      transport.onerror = (error) => logged.onerror?.(error);
      transport.onclose = () => {
        for (const [id, call] of pending) finishCall(id, call, 'aborted');
        logged.onclose?.();
      };
      return transport.start();
    },
    async send(message, options) {
      const rpcError = isJSONRPCErrorResponse(message);
      if (!(rpcError || isJSONRPCResultResponse(message)) || message.id == null) {
        return transport.send(message, options);
      }

      const id = message.id;
      const call = pending.get(id);
      if (!call) return transport.send(message, options);

      try {
        await transport.send(message, options);
      } catch (error) {
        finishCall(id, call, 'send_error');
        throw error;
      }

      const toolError = !rpcError && message.result.isError === true;
      const content = !rpcError && !toolError && call.tool ? message.result.content : undefined;
      const text = Array.isArray(content) ? content[0]?.text : undefined;
      const structured = toolError ? message.result.structuredContent : undefined;
      const error =
        structured && typeof structured === 'object' && 'error' in structured
          ? structured.error
          : undefined;
      const revisionConflict =
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === PlanRevisionConflictError.code;
      finishCall(id, call, rpcError ? 'rpc_error' : toolError ? 'tool_error' : 'success', {
        error_code: revisionConflict ? PlanRevisionConflictError.code : undefined,
        rpc_code: rpcError ? message.error.code : undefined,
        bytes: typeof text === 'string' ? Buffer.byteLength(text) : undefined,
      });
    },
    close: () => transport.close(),
  };
  return logged;
}
