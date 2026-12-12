import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChannelAdapter, Context, ToolSession } from 'whalelife';
import { fixture, until } from './fixture.ts';
import { defaults, QQError, segmentationDefaults } from '../src/config.ts';
import { QQRuntime } from '../src/runtime.ts';
import { registerQQTools } from '../src/tools.ts';

type Fixture = Awaited<ReturnType<typeof fixture>>;
const secret = 'SYNTHETIC_PRIVATE_BROWSE_701';
const publicLine = 'SYNTHETIC_CHAT_701。';
const args = { userId: '200002', messageId: secret + '-action', text: publicLine + '第二句。' };
const sends = (f: Fixture) => f.calls.filter(c => c.action === 'send_private_msg');
const tool = (name: string, input: unknown) => ({ text: '', toolCalls: [{ id: name, name, arguments: JSON.stringify(input) }] });
const call = (f: Fixture, id: string, input = args, transientContext = true, signal?: AbortSignal) =>
  f.app.tools.call('qq_send_message', input, { id, permission: 'full', transientContext, signal });

test('only a model private send in a transient turn can supply confirmed text to a capable host', async t => {
  const session: ToolSession = { id: 'synthetic-session', permission: 'full', transientContext: true };
  const peer = 'direct:' + args.userId;
  type Options = { signal: AbortSignal; confirmedText?: string; sanitizedErrors?: true };
  const submitted: { message: { text: string }; options: Options }[] = [];
  const handle = {
    supportsConfirmedText: undefined as unknown,
    bind: async () => {}, context: async () => ({ id: session.id }), dispose() {},
    async send(message: { text: string }, options: Options) {
      submitted.push({ message, options });
      return { status: 'sent', text: message.text, sessionId: session.id };
    },
  };
  const tools = new Map<string, (args: unknown, session: ToolSession) => Promise<any>>();
  const ctx = { signal: new AbortController().signal, channels: { register: () => handle }, sessions: {},
    config: { read: async () => ({}), save: async () => {} },
    tools: { register(tool: { name: string; run: (args: unknown, session: ToolSession) => Promise<any> }) { tools.set(tool.name, tool.run); } },
  } as unknown as Context;
  const runtime = new QQRuntime(ctx, { ...defaults, accountId: '100001', allowedUsers: [args.userId], permission: 'full' });
  t.after(() => runtime.stop());
  registerQQTools(ctx, () => runtime);
  const send = tools.get('qq_send_message')!;
  for (const capability of [undefined, false, 'true', true]) {
    handle.supportsConfirmedText = capability;
    assert.equal((await send(args, session)).confirmed, true);
    const { message, options } = submitted.at(-1)!;
    assert.match(message.text, /^\[QQ 临时私聊；正文不留存；指纹 [0-9a-f]{64}\]$/u);
    assert.deepEqual(Object.keys(options).sort(), capability === true ? ['confirmedText', 'sanitizedErrors', 'signal'] : ['signal']);
    if (capability === true) {
      assert.equal(options.confirmedText, args.text);
      assert.equal(options.sanitizedErrors, true);
    }
  }
  const maxText = '🙂'.repeat(32000);
  assert.equal((await send({ ...args, text: maxText }, session)).confirmed, true);
  assert.equal(submitted.at(-1)!.options.confirmedText, maxText);
  const previousCount = submitted.length;
  assert.equal((await send({ ...args, text: maxText + '！' }, session)).status, 'blocked');
  assert.equal((await send({ ...args, confirmedText: 'injected' }, session)).status, 'blocked');
  assert.equal(submitted.length, previousCount);
  assert.equal((await send(args, { ...session, transientContext: false })).confirmed, true);
  await runtime.sendText(args);
  for (const { message, options } of submitted.slice(-2)) {
    assert.equal(message.text, args.text); assert.deepEqual(Object.keys(options), ['signal']);
  }
  (runtime as any).incomingBindings.set(peer, { peer, sessionId: session.id, messageId: 'current-inbound' });
  const ack = await tools.get('qq_acknowledge')!({ text: '稍等。' }, { ...session, channel: 'qq', account: '100001', sender: args.userId, peer });
  assert.equal(ack.confirmed, true);
  assert.ok(!submitted.at(-1)!.message.text.includes('稍等'));
  assert.deepEqual(Object.keys(submitted.at(-1)!.options), ['signal']);
});

test('a confirmed-text adapter failure exposes only the fixed receipt summary across the host boundary', async t => {
  const sessionId = 'synthetic-session', deliveryId = 'split-delivery';
  const marker = 'SYNTHETIC_RAW_PLATFORM_ERROR';
  let adapter!: ChannelAdapter, adapterError: string | undefined;
  const handle = {
    supportsConfirmedText: true, bind: async () => {}, dispose() {},
    async send(message: { text: string; peer: string }, options: { signal: AbortSignal }) {
      try {
        await adapter.send({ ...message, channel: 'qq', account: '100001', sessionId, deliveryId }, options);
      } catch (error) {
        adapterError = (error as Error).message;
      }
      return { status: adapterError ? 'delivery_failed' : 'sent', sessionId, deliveryId, error: adapterError };
    },
  };
  const store = new Map<string, unknown>();
  const ctx = { signal: new AbortController().signal, sessions: {}, channels: { register(value: ChannelAdapter) { adapter = value; return handle; } },
    config: { read: async (file: string) => structuredClone(store.get(file) ?? {}),
      save: async (file: string, data: unknown) => { store.set(file, structuredClone(data)); } },
  } as unknown as Context;
  const runtime = new QQRuntime(ctx, { ...defaults, accountId: '100001', allowedUsers: [args.userId], minReplyIntervalMs: 0,
    segmentedReply: { ...segmentationDefaults, enabled: true, interval: '0,0' } });
  t.after(() => runtime.stop());
  let attempts = 0;
  (runtime as any).bot.request = async () => {
    if (++attempts === 1) return { message_id: 801 };
    throw new QQError('platform_failed', marker + ' ' + args.text);
  };
  const result = await runtime.sendText(args, { sessionId, transient: true, modelGenerated: true });
  assert.equal(attempts, 2); assert.equal(result.status, 'delivery_failed');
  assert.equal(result.delivery.sentParts, 1); assert.equal(result.delivery.unknownParts, 1);
  assert.equal(adapterError, result.delivery.summary);
  assert.equal(result.error, result.delivery.summary);
  for (const value of [marker, publicLine]) assert.ok(!JSON.stringify([result, ...store.values()]).includes(value));
});
async function assertPrivateStorage(f: Fixture, hasConfirmedChat = false) {
  for (const dir of ['memory', 'logs', 'plugins/qq/data']) {
    for (const file of await readdir(join(f.root, dir), { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const contents = await readFile(join(file.parentPath, file.name), 'utf8');
      assert.ok(!contents.includes(secret), dir + '/' + file.name);
      if (dir !== 'memory' || !hasConfirmedChat) assert.ok(!contents.includes(publicLine), dir + '/' + file.name);
    }
  }
}

test('real transient browse -> model send preserves segmentation, receipts and privacy across reload', async t => {
  const f = await fixture(t, { config: { permission: 'full', segmentedReply: { ...segmentationDefaults, enabled: true, interval: '0,0' } },
    prepareHost: async root => {
      const path = join(root, 'config/config.json'), config = JSON.parse(await readFile(path, 'utf8'));
      config.log.level = 'debug'; await writeFile(path, JSON.stringify(config));
    } });
  await f.online(); const id = await f.app.sessions.current();
  const dir = join(f.root, 'plugins/transient-probe'); await mkdir(dir);
  await writeFile(join(dir, 'plugin.yaml'), 'id: transient-probe\nname: Probe\nversion: 1.0.0\ndescription: Test only\n');
  await writeFile(join(dir, 'index.ts'), `export function apply(ctx) {
    ctx.tools.registerTransient({ name: 'probe_browse', danger: 'safe', description: 'Test browse', schema: {},
      run: () => ({content: '${secret}', receipt: null}) });
    ctx.provide('transient-probe', {run: id => ctx.sessions.runTransient({sessionId:id, text:'synthetic wake', permission:'full'})});
  }`);
  await f.app.runtime.loadPath('transient-probe');
  let turn = 0;
  f.setGenerate(async input => {
    if (turn++ === 0) return tool('probe_browse', {});
    if (turn === 2) { assert.ok(JSON.stringify(input.messages).includes(secret)); return tool('qq_send_message', args); }
    const result = JSON.parse(input.messages.at(-1).content).result;
    assert.equal(result.confirmed, true); assert.equal(result.transient, true);
    assert.equal(result.delivery.sentParts, 2); assert.equal(result.text, undefined);
    assert.ok(!JSON.stringify(result).includes(publicLine));
    return { text: secret, toolCalls: [] };
  });
  await f.app.runtime.services.get('transient-probe')!.value.run(id);
  assert.deepEqual(sends(f).map(c => c.params.message[0].data.text), [publicLine, '第二句。']);
  const registration = [...(f.app.channels as any).registrations.values()].find((r: any) => r.adapter.id === 'qq');
  const hasConfirmedChat = registration.handle.supportsConfirmedText === true;
  const assistantSends = async () => (await f.app.memory.readSession(id)).filter((r: any) => r.role === 'assistant' && r.text === args.text);
  const rows = await f.app.memory.readSession(id);
  assert.ok(rows.some((r: any) => r.type === 'channel_receipt' && r.status === 'sent'));
  assert.equal((await assistantSends()).length, hasConfirmedChat ? 1 : 0);
  assert.ok(f.app.logger.lines.some((line: string) => line.includes('[临时参数不记录]')));
  await assertPrivateStorage(f, hasConfirmedChat);
  const results = await Promise.all([call(f, id), call(f, id)]);
  assert.ok(results.every(r => r.result.duplicate && r.result.confirmed));
  await f.app.runtime.action('qq', 'reload'); await f.online();
  assert.equal((await call(f, id)).result.duplicate, true);
  assert.equal((await assistantSends()).length, hasConfirmedChat ? 1 : 0);
  await assertPrivateStorage(f, hasConfirmedChat);
  // Crossing the privacy boundary with the same ID must never create a second action.
  assert.equal((await call(f, id, args, false)).result.confirmed, false);
  assert.equal((await call(f, id, { ...args, text: 'changed' })).result.confirmed, false);
  assert.equal(sends(f).length, 2);
  // That ordinary call above deliberately stores its args; clear no data and check
  // transient persistence before it, not by erasing the fixture's audit trail.
});

test('transient send retains whitelist/permission and normal-action dedup guards', async t => {
  const f = await fixture(t, { config: { permission: 'full' } }); await f.online(); const id = await f.app.sessions.current();
  assert.equal((await call(f, id, { ...args, userId: '999999' })).result.status, 'blocked');
  assert.equal((await f.app.tools.call('qq_send_message', args, { id, permission: 'off', transientContext: true })).ok, false);
  const ordinary = { ...args, messageId: 'ordinary', text: 'public text' };
  assert.equal((await call(f, id, ordinary, false)).result.confirmed, true);
  assert.equal((await call(f, id, ordinary)).result.confirmed, false);
  assert.equal(sends(f).length, 1);
  await assertPrivateStorage(f);
});

for (const stop of [false, true]) test(`transient ${stop ? 'stop between segments' : 'cancel pending submission'} never replays on reload or host retry`, async t => {
  const f = await fixture(t, { config: { permission: 'full', requestTimeoutMs: 10000,
    segmentedReply: { ...segmentationDefaults, enabled: true, interval: '0.5,0.5' } } });
  await f.online(); const id = await f.app.sessions.current(), controller = new AbortController();
  if (!stop) f.setAction(r => r.action === 'send_private_msg');
  const pending = call(f, id, args, true, controller.signal);
  await until(() => sends(f).length === 1);
  if (stop) await f.app.runtime.action('qq', 'stop'); else controller.abort();
  await pending;
  await f.app.runtime.action('qq', stop ? 'start' : 'reload'); await f.online();
  const repeated = (await call(f, id)).result;
  assert.equal(repeated.confirmed, false); assert.equal(repeated.duplicate, true);
  assert.equal(repeated.delivery.outcome, stop ? 'partial' : 'unknown');
  assert.equal(repeated.delivery.sentParts, stop ? 1 : 0);
  const row = (await f.app.memory.readSession(id)).find((r: any) => r.type === 'channel_receipt' && r.direction === 'out');
  // Test harness only: obtain the registered public handle to exercise host retry.
  const registration = [...(f.app.channels as any).registrations.values()].find((r: any) => r.adapter.id === 'qq');
  const retried = await registration.handle.retry('direct:200002', row.external_message_id, { direction: 'out' });
  assert.notEqual(retried.status, 'sent');
  assert.equal(sends(f).length, 1, 'saved descriptor is never sent to QQ and remaining text is never reconstructed');
  await assertPrivateStorage(f);
  assert.equal(await f.app.runtime.services.get('witness')!.value.ping(), 'alive');
});
