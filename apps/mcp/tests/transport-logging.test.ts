import assert from 'node:assert/strict';
import test from 'node:test';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { captureLogs } from '../../../packages/core/tests/logging-fixture.ts';
import { logMcpTransport } from '../src/transport-logging.ts';

test('MCP logs a single terminal outcome for cancellation and failed sends', async () => {
  const { logger, entries } = captureLogs();
  let rejectSend: (error: Error) => void = () => {};
  const underlying: Transport = {
    async start() {},
    async close() {
      underlying.onclose?.();
    },
    send: () =>
      new Promise<void>((_resolve, reject) => {
        rejectSend = reject;
      }),
  };
  const transport = logMcpTransport(underlying, logger, new Set(['get_run']));
  await transport.start();
  for (const id of [1, 2]) {
    underlying.onmessage?.({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: 'get_run', arguments: { id: 'private-record' } },
    });
  }
  underlying.onmessage?.({
    jsonrpc: '2.0',
    method: 'notifications/cancelled',
    params: { requestId: 1, reason: 'private-reason' },
  });
  underlying.onmessage?.({
    jsonrpc: '2.0',
    method: 'notifications/cancelled',
    params: { requestId: 2, reason: 123 },
  });
  const response = transport.send({
    jsonrpc: '2.0',
    id: 2,
    result: { content: [{ type: 'text', text: 'private-response' }] },
  });
  assert.deepEqual(
    entries.map((entry) => entry.outcome),
    ['cancelled'],
  );
  const error = new Error('private-transport-error');
  rejectSend(error);
  await assert.rejects(response, error);
  await transport.close();

  assert.deepEqual(
    entries.map(({ method, tool, outcome, level }) => ({ method, tool, outcome, level })),
    [
      { method: 'tools/call', tool: 'get_run', outcome: 'cancelled', level: 40 },
      { method: 'tools/call', tool: 'get_run', outcome: 'send_error', level: 40 },
    ],
  );
  assert.doesNotMatch(JSON.stringify(entries), /private-/);
});
