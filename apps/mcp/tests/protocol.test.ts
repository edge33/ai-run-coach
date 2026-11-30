import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { runSampleSchema } from '@hub/contracts';
import { CoachingWiki, loadConfig } from '@hub/core';
import { Store } from '@hub/db';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { syntheticRun, syntheticWellness } from '../../../packages/core/tests/fixtures.ts';
import { captureLogs } from '../../../packages/core/tests/logging-fixture.ts';
import { buildMcpApp } from '../src/app.ts';
import { createMcpServer } from '../src/tools.ts';

test('MCP client discovers bounded semantic tools, validates inputs, and never imports on read', async () => {
  const store = new Store(':memory:');
  await store.initialize();
  await store.saveRun(
    syntheticRun({ id: 'i123' }),
    [],
    [],
    [0, 5].map((elapsed, index) =>
      runSampleSchema.parse({
        run_id: 'i123',
        sample_index: index,
        elapsed_s: elapsed,
        hr_bpm: index === 0 ? 100 : null,
      }),
    ),
  );
  await store.saveWellness(syntheticWellness({ resting_hr_bpm: 50 }));
  const dir = await mkdtemp(join(tmpdir(), 'hub-mcp-'));
  const config = loadConfig({ WIKI_PATH: join(dir, 'wiki') });
  const server = createMcpServer(store, config);
  const client = new Client({ name: 'test', version: '1' });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await server.connect(left);
  await client.connect(right);
  try {
    const listed = await client.listTools();
    assert.equal(listed.tools.length, 18);
    assert.ok(listed.tools.every((tool) => !['sql', 'fetch', 'sync'].includes(tool.name)));
    const result = await client.callTool({ name: 'get_data_status', arguments: {} });
    const content = result.content as { type: string; text: string }[];
    assert.equal(JSON.parse(content[0].text).run_count, 1);
    const run = await client.callTool({ name: 'get_run', arguments: { id: 'i123' } });
    assert.equal(JSON.parse((run.content as { text: string }[])[0].text).run.id, 'i123');
    const samples = await client.callTool({
      name: 'get_run_samples',
      arguments: { id: 'i123', limit: 1, offset: 1 },
    });
    const samplePage = JSON.parse((samples.content as { text: string }[])[0].text);
    assert.equal(samplePage.total, 2);
    assert.equal(samplePage.items[0].elapsed_s, 5);
    assert.equal(samplePage.items[0].hr_bpm, null);
    const invalidSamples = await client.callTool({
      name: 'get_run_samples',
      arguments: { id: 'i123', limit: 101 },
    });
    assert.equal(invalidSamples.isError, true);
    const health = await client.callTool({
      name: 'get_health_data',
      arguments: { start: '2026-09-20', end: '2026-09-20' },
    });
    assert.equal(
      JSON.parse((health.content as { text: string }[])[0].text).items[0].resting_hr_bpm,
      50,
    );
    assert.equal((await store.syncHistory()).length, 0);
    const invalid = await client.callTool({
      name: 'list_runs',
      arguments: { start: '2026-09-20', end: '2026-09-21', limit: 1000 },
    });
    assert.equal(invalid.isError, true);
    const fact = await client.callTool({
      name: 'record_athlete_fact',
      arguments: {
        page: 'goals',
        key: 'distance',
        value: '10 km',
        source: 'User explicitly requested a 10 km goal',
        expected_revision: null,
      },
    });
    assert.equal(fact.isError, undefined);
    const page = await client.callTool({ name: 'read_wiki_page', arguments: { page: 'goals' } });
    assert.match(JSON.stringify(page), /10 km/);
  } finally {
    await client.close();
    await server.close();
    await store.close();
    await rm(dir, { recursive: true });
  }
});

test('Streamable HTTP initializes, lists and calls tools; validates Origin and method', async () => {
  const store = new Store(':memory:');
  await store.initialize();
  const config = loadConfig({ APP_ORIGINS: 'http://localhost' });
  const { logger, entries } = captureLogs();
  const app = buildMcpApp(store, config, logger);
  const headers = {
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
  };
  try {
    const init = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers,
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'test', version: '1' },
        },
      },
    });
    assert.equal(init.statusCode, 200);
    assert.equal(init.json().result.serverInfo.name, 'running-data-hub');
    const tools = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers,
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    });
    assert.equal(tools.statusCode, 200);
    assert.equal(tools.json().result.tools.length, 18);
    const call = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers,
      payload: {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'get_data_status', arguments: {} },
      },
    });
    assert.equal(JSON.parse(call.json().result.content[0].text).run_count, 0);
    const invalid = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers,
      payload: {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'get_run_samples', arguments: { id: 'private-record', limit: 101 } },
      },
    });
    assert.equal(invalid.statusCode, 200);
    assert.equal(invalid.json().result.isError, true);
    const unknownMethod = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers,
      payload: { jsonrpc: '2.0', id: 5, method: 'private-method' },
    });
    assert.equal(unknownMethod.json().error.code, -32601);

    for (const rpc of [
      { tool: 'get_data_status', method: 'tools/call', outcome: 'success', status: 200 },
      { tool: 'get_run_samples', method: 'tools/call', outcome: 'tool_error', status: 200 },
      { tool: undefined, method: 'unknown', outcome: 'rpc_error', status: 200 },
    ]) {
      const callLog = entries.find(
        (entry) =>
          entry.event === 'mcp_call' && entry.method === rpc.method && entry.tool === rpc.tool,
      );
      assert.equal(callLog?.outcome, rpc.outcome);
      assert.equal(typeof callLog?.reqId, 'string');
      const responseLog = entries.find(
        (entry) => entry.event === 'http_request' && entry.reqId === callLog?.reqId,
      );
      assert.equal(responseLog?.route, '/mcp');
      assert.equal(responseLog?.status, rpc.status);
    }
    assert.doesNotMatch(JSON.stringify(entries), /private-/);

    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/mcp',
          headers: { ...headers, origin: 'http://evil.example' },
          payload: {},
        })
      ).statusCode,
      403,
    );
    assert.equal((await app.inject({ url: '/mcp' })).statusCode, 405);
  } finally {
    await app.close();
    await store.close();
  }
});

test('disconnecting during an MCP tool call logs both aborted entries', {
  timeout: 5000,
}, async (t) => {
  const store = new Store(':memory:');
  await store.initialize();
  let toolStarted = () => {};
  const started = new Promise<void>((resolve) => {
    toolStarted = resolve;
  });
  let releaseTool = () => {};
  const release = new Promise<void>((resolve) => {
    releaseTool = resolve;
  });
  let socketClosed = () => {};
  const closed = new Promise<void>((resolve) => {
    socketClosed = resolve;
  });
  const { logger, entries } = captureLogs();
  const app = buildMcpApp(store, loadConfig({ APP_ORIGINS: 'http://localhost' }), logger);
  t.mock.method(store, 'getRun', async () => {
    toolStarted();
    await release;
    return null;
  });
  app.addHook('onRequest', async (_request, reply) => {
    reply.raw.once('close', socketClosed);
  });
  try {
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const request = httpRequest(`${address}/mcp`, {
      method: 'POST',
      signal: t.signal,
      headers: {
        Host: 'localhost',
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
      },
    });
    request.on('error', () => {});
    request.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_run', arguments: { id: 'private-record' } },
      }),
    );
    await Promise.race([
      started,
      once(request, 'close').then(() => {
        throw new Error('MCP socket closed before the tool started');
      }),
    ]);
    request.destroy();
    await closed;
    releaseTool();
    await app.close();

    const aborted = entries.find((entry) => entry.event === 'http_request_aborted');
    assert.equal(aborted?.route, '/mcp');
    assert.equal(typeof aborted.reqId, 'string');
    const calls = entries.filter((entry) => entry.event === 'mcp_call');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].reqId, aborted.reqId);
    assert.equal(calls[0].tool, 'get_run');
    assert.equal(calls[0].outcome, 'aborted');
    assert.doesNotMatch(JSON.stringify(entries), /private-record/);
  } finally {
    releaseTool();
    await app.close();
    await store.close();
  }
});

test('native TypeScript stdio process emits only MCP protocol and returns the same records', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hub-stdio-'));
  const path = join(dir, 'db.sqlite');
  const store = new Store(path);
  await store.initialize();
  await store.close();
  const client = new Client({ name: 'stdio-test', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve('src/stdio.ts')],
    env: {
      ...process.env,
      LOG_LEVEL: 'info',
      SQLITE_PATH: path,
      WIKI_PATH: join(dir, 'wiki'),
    } as Record<string, string>,
    stderr: 'pipe',
  });
  try {
    let stderr = '';
    transport.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    await client.connect(transport).catch((error) => {
      throw new Error(`${error.message}: ${stderr}`);
    });
    const result = await client.callTool({ name: 'get_data_status', arguments: {} });
    assert.equal(JSON.parse((result.content as { text: string }[])[0].text).run_count, 0);
    const invalid = await client.callTool({
      name: 'get_run_samples',
      arguments: { id: 'private-record', limit: 101 },
    });
    assert.equal(invalid.isError, true);
    const unknown = await client.callTool({ name: 'private-tool-name', arguments: {} });
    assert.equal(unknown.isError, true);

    await client.close();
    const calls = stderr
      .trim()
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line))
      .filter((entry) => entry.event === 'mcp_call');
    assert.deepEqual(
      calls.map(({ method, tool, outcome, level, transport }) => ({
        method,
        tool,
        outcome,
        level,
        transport,
      })),
      [
        {
          method: 'initialize',
          tool: undefined,
          outcome: 'success',
          level: 30,
          transport: 'stdio',
        },
        {
          method: 'tools/call',
          tool: 'get_data_status',
          outcome: 'success',
          level: 30,
          transport: 'stdio',
        },
        {
          method: 'tools/call',
          tool: 'get_run_samples',
          outcome: 'tool_error',
          level: 40,
          transport: 'stdio',
        },
        {
          method: 'tools/call',
          tool: undefined,
          outcome: 'tool_error',
          level: 40,
          transport: 'stdio',
        },
      ],
    );
    assert.ok(calls[1].bytes > 0);
    assert.doesNotMatch(stderr, /private-|run_count/);
  } finally {
    await client.close();
    await rm(dir, { recursive: true });
  }
});

test('MCP persists draft plans, explicit acceptance and attributed journal entries without syncing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hub-coaching-mcp-'));
  const store = new Store(':memory:');
  await store.initialize();
  const server = createMcpServer(store, loadConfig({ WIKI_PATH: join(dir, 'wiki') }));
  const client = new Client({ name: 'coach-test', version: '1' });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await server.connect(left);
  await client.connect(right);
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args });
  const decode = (result: Awaited<ReturnType<typeof call>>) =>
    JSON.parse((result.content as { text: string }[])[0].text);
  try {
    const operationId = randomUUID();
    const draft = {
      plan_id: 'consistency',
      operation_id: operationId,
      expected_version: 0,
      plan: {
        start: '2026-11-16',
        end: '2026-11-22',
        timezone: 'Europe/Rome',
        objective: 'Consistent running',
        context: 'User has three available days',
        evidence: 'User report on 2026-11-15; no measured history',
        change_reason: 'Initial plan',
        sessions: [
          {
            id: randomUUID(),
            date: '2026-11-16',
            purpose: 'Easy run',
            duration_s: 1200,
            distance_m: null,
            intensity: 'Easy',
            instructions: 'Run comfortably',
            alternative: null,
          },
        ],
      },
    };
    const saved = await call('save_training_plan', draft);
    assert.equal(saved.isError, undefined);
    assert.equal(decode(saved).version, 1);
    assert.deepEqual(decode(await call('save_training_plan', draft)), decode(saved));
    let listed = decode(await call('list_training_plans', {}));
    assert.equal(listed.active, null);
    const accepted = await call('decide_training_plan', {
      operation_id: randomUUID(),
      expected_revision: listed.revision,
      action: 'accept',
      target: { plan_id: 'consistency', version: 1 },
      confirmation: 'User: Yes, follow version 1',
    });
    assert.equal(accepted.isError, undefined);
    listed = decode(await call('list_training_plans', {}));
    assert.equal(listed.active.version, 1);
    assert.equal(
      decode(await call('read_training_plan', { plan_id: 'consistency', version: 1 })).status,
      'accepted',
    );
    const stale = await call('save_training_plan', { ...draft, operation_id: randomUUID() });
    assert.equal(stale.isError, true);
    assert.match(JSON.stringify(stale.content), /Plan changed/);
    const invalid = await call('save_training_plan', {
      ...draft,
      operation_id: randomUUID(),
      expected_version: 1,
      plan: { ...draft.plan, sessions: [{ ...draft.plan.sessions[0], date: '2026-12-01' }] },
    });
    assert.equal(invalid.isError, true);
    const report = {
      id: randomUUID(),
      date: '2026-11-15',
      kind: 'check_in',
      author: 'athlete',
      content: 'Slept poorly last night',
      source: 'User: Slept poorly last night',
      applies_until: null,
      session: { plan_id: 'consistency', session_id: draft.plan.sessions[0].id },
      activity_id: null,
      replaces: null,
    };
    assert.equal((await call('append_coaching_journal', report)).isError, undefined);
    const journal = decode(
      await call('read_coaching_journal', { start: '2026-11-15', end: '2026-11-15' }),
    );
    assert.equal(journal.total, 1);
    assert.equal(journal.items[0].author, 'athlete');
    assert.equal(
      (await call('read_coaching_journal', { start: '2026-11-16', end: '2026-11-15' })).isError,
      true,
    );
    assert.equal((await store.syncHistory()).length, 0);
    const tools = (await client.listTools()).tools;
    assert.equal(
      tools.find((tool) => tool.name === 'save_training_plan')?.annotations?.readOnlyHint,
      false,
    );
    assert.equal(
      tools.find((tool) => tool.name === 'read_coaching_journal')?.annotations?.readOnlyHint,
      true,
    );
  } finally {
    await client.close();
    await server.close();
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('HTTP plan revision conflicts explain recovery and log only the error code', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hub-coaching-conflict-'));
  const wiki = new CoachingWiki(dir);
  const store = new Store(':memory:');
  await store.initialize();
  const { logger, entries } = captureLogs();
  const app = buildMcpApp(
    store,
    loadConfig({ WIKI_PATH: dir, APP_ORIGINS: 'http://localhost' }),
    logger,
  );
  t.after(async () => {
    await app.close();
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });

  const target = { plan_id: 'private-plan', version: 1 };
  const draft = {
    plan_id: target.plan_id,
    operation_id: randomUUID(),
    expected_version: 0,
    plan: {
      start: '2026-11-16',
      end: '2026-11-22',
      timezone: 'Europe/Rome',
      objective: 'Consistent running',
      context: 'User has three available days',
      evidence: 'User report on 2026-11-15',
      change_reason: 'Initial plan',
      sessions: [],
    },
  };
  await wiki.savePlan(draft);
  const decision = {
    operation_id: randomUUID(),
    expected_revision: null,
    action: 'accept' as const,
    target,
    confirmation: 'private-confirmation',
  };
  const accepted = await wiki.decidePlan(decision);
  assert.ok(accepted.revision);
  await wiki.savePlan({
    ...draft,
    operation_id: randomUUID(),
    expected_version: 1,
    plan: { ...draft.plan, change_reason: 'Updated draft' },
  });
  const expectedRevision = randomUUID();
  const operationId = randomUUID();
  const response = await app.inject({
    method: 'POST',
    url: '/mcp',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
    },
    payload: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'decide_training_plan',
        arguments: { ...decision, expected_revision: expectedRevision, operation_id: operationId },
      },
    },
  });
  assert.equal(response.statusCode, 200);
  const { result } = response.json();
  assert.equal(result.isError, true);
  assert.match(
    result.content[0].text,
    /expected_revision.*list_training_plans.*active is non-null.*read_training_plan/,
  );
  assert.match(
    result.content[0].text,
    /If the revisions differ, start again with list_training_plans/,
  );
  assert.match(
    result.content[0].text,
    /revision from the same list_training_plans response.*expected_revision.*fresh operation_id/,
  );
  assert.deepEqual(result.structuredContent.error, {
    code: 'PLAN_REVISION_CONFLICT',
    expected_revision: expectedRevision,
    current_revision: accepted.revision,
    active: target,
  });
  const listed = await wiki.listPlans({});
  assert.equal(listed.revision, accepted.revision);
  assert.deepEqual(listed.active, target);
  assert.equal(listed.items[0].latest_version, 2);

  const callLog = entries.find((entry) => entry.event === 'mcp_call');
  const requestLog = entries.find((entry) => entry.event === 'http_request');
  assert.equal(callLog?.level, 40);
  assert.equal(callLog?.tool, 'decide_training_plan');
  assert.equal(callLog?.outcome, 'tool_error');
  assert.equal(callLog?.error_code, 'PLAN_REVISION_CONFLICT');
  assert.equal(typeof callLog?.reqId, 'string');
  assert.equal(requestLog?.reqId, callLog.reqId);
  assert.equal(requestLog?.status, 200);

  const logs = JSON.stringify(entries);
  for (const value of [
    target.plan_id,
    decision.confirmation,
    accepted.revision,
    expectedRevision,
    operationId,
  ]) {
    assert.ok(!logs.includes(value));
  }
});
