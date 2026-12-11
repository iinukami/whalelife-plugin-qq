import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { ChannelAdapter, Context, OutgoingMessage } from 'whalelife';
import { QQError, defaults, segmentationDefaults } from '../src/config.ts';
import { QQRuntime } from '../src/runtime.ts';

type DisplayMessage = OutgoingMessage & { reasoning?: string };
const reply: DisplayMessage = {
  channel: 'qq', account: '100001', peer: 'direct:200002', sessionId: 'test', replyTo: '123',
  deliveryId: 'display-test', text: '甲。乙。',
};
const note = '合成展示样例 A。\n合成展示样例 B。';
const bodies = ['甲。', '乙。'];

function transport(t: TestContext, stored = new Map<string, any>()) {
  const attempts: string[] = [], experiences: unknown[] = [];
  const controller = new AbortController();
  let adapter!: ChannelAdapter & { receiveReplyReasoning?: boolean };
  let beforeReceipt: (text: string) => void | Promise<void> = () => {};
  const ctx = {
    signal: controller.signal,
    channels: { register(value: typeof adapter) { adapter = value; return { dispose() {} }; } },
    config: {
      read: async (file: string) => structuredClone(stored.get(file) ?? {}),
      save: async (file: string, data: unknown) => { stored.set(file, structuredClone(data)); },
    },
    memory: { recordExperience: async (_id: string, value: unknown) => { experiences.push(value); } },
  } as unknown as Context;
  const config = { ...defaults, accountId: reply.account, allowedUsers: ['200002'], minReplyIntervalMs: 0,
    segmentedReply: { ...segmentationDefaults, enabled: true, interval: '0,0' } };
  const runtime = new QQRuntime(ctx, config);
  t.after(() => runtime.stop());
  (runtime as any).bot.request = async (action: string, params: any) => {
    assert.equal(action, 'send_private_msg');
    assert.equal(String(params.user_id), '200002');
    assert.deepEqual(params.message.map((part: any) => part.type), ['text']);
    const text: string = params.message[0].data.text;
    attempts.push(text);
    await beforeReceipt(text);
    return { message_id: 8000 + attempts.length };
  };
  return {
    adapter, attempts, experiences, runtime, stored,
    onAttempt(fn: typeof beforeReceipt) { beforeReceipt = fn; },
    send(patch: Partial<DisplayMessage> = {}) {
      const message: DisplayMessage = { ...reply, ...patch };
      return adapter.send(message, { signal: controller.signal });
    },
    drain: async () => { await (runtime as any).sending; },
    ledger: () => [...stored].find(([key]) => key.startsWith('delivery-'))?.[1],
  };
}

test('private reply opts in and delivers one labeled display bubble after the confirmed answer', async t => {
  const f = transport(t);
  assert.equal(f.adapter.receiveReplyReasoning, true);
  await f.send({ reasoning: note });
  await f.drain();
  assert.deepEqual(f.attempts.slice(0, 2), bodies);
  assert.equal(f.attempts.length, 3);
  assert.match(f.attempts[2], /思考过程/);
  assert.ok(f.attempts[2].includes(note));
  assert.deepEqual(f.ledger().texts, bodies);
  assert.deepEqual(f.ledger().parts.map((part: any) => part.state), ['sent', 'sent']);
  assert.equal(f.ledger().partCount, 2);
  assert.ok(!JSON.stringify([...f.stored.values(), ...f.experiences, ...f.runtime.recent]).includes('合成展示样例'));

  await f.send({ reasoning: note });
  await f.drain();
  assert.equal(f.attempts.length, 3);
  const reloaded = transport(t, f.stored);
  await reloaded.send({ reasoning: note });
  await reloaded.drain();
  assert.deepEqual(reloaded.attempts, []);
});

test('old host, blank display, disabled preference, and non-final sends keep their original text', async t => {
  const f = transport(t);
  const send = async (deliveryId: string, patch: Partial<DisplayMessage>) => {
    await f.send({ deliveryId, text: '正文。', ...patch });
    await f.drain();
  };
  await send('old-host', {});
  await send('blank', { reasoning: ' \n\t' });
  await send('tool', { replyTo: undefined, reasoning: note });
  await send('temporary', { transient: true, reasoning: note });
  f.runtime.config.showReplyReasoning = false;
  await send('disabled', { reasoning: note });
  assert.deepEqual(f.attempts, Array(5).fill('正文。'));
  f.runtime.config.showReplyReasoning = true;
  await send('reenabled', { reasoning: note });
  assert.equal(f.attempts.length, 7);
  assert.ok(f.attempts[6].includes(note));
});

test('a failed final answer can resume confirmed-unsent text without replaying the display', async t => {
  const f = transport(t);
  f.onAttempt(text => { if (text === bodies[1]) throw new QQError('offline', '模拟离线', true); });
  await assert.rejects(f.send({ reasoning: note }));
  await f.drain();
  assert.deepEqual(f.attempts, bodies);
  assert.deepEqual(f.ledger().parts.map((part: any) => part.state), ['sent', 'failed']);
  f.onAttempt(() => {});
  await f.send({ reasoning: note });
  await f.drain();
  assert.deepEqual(f.attempts, [...bodies, bodies[1]]);
  assert.deepEqual(f.ledger().parts.map((part: any) => part.state), ['sent', 'sent']);
  assert.ok(!JSON.stringify([...f.stored.values(), ...f.experiences]).includes('合成展示样例'));
});

test('a stalled then failed display never delays or fails the body receipt and is never replayed', async t => {
  const f = transport(t);
  let markEntered!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { markEntered = resolve; });
  const pendingReceipt = new Promise<void>(resolve => { release = resolve; });
  f.onAttempt(async text => {
    if (!text.includes(note)) return;
    markEntered();
    await pendingReceipt;
    throw new QQError('platform_failed', '模拟附属消息回执失败');
  });
  const body = f.send({ reasoning: note });
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([Promise.all([entered, body]), new Promise<never>((_resolve, reject) => {
      deadline = setTimeout(() => reject(Error('正文回执未独立完成，或附属气泡未提交')), 2000);
    })]);
    assert.deepEqual(f.ledger().parts.map((part: any) => part.state), ['sent', 'sent']);
  } finally {
    clearTimeout(deadline);
    release();
  }
  await f.drain();
  await f.send({ reasoning: note });
  await f.drain();
  assert.equal(f.attempts.length, 3);
  assert.deepEqual(f.experiences, []);
  assert.ok(!JSON.stringify([...f.stored.values(), ...f.runtime.recent]).includes('合成展示样例'));
  const reloaded = transport(t, f.stored);
  await reloaded.send({ reasoning: note });
  await reloaded.drain();
  assert.deepEqual(reloaded.attempts, []);
});

test('long displays respect the QQ limit and stop before the next part when switched off', async t => {
  const f = transport(t);
  const long = '🟦'.repeat(2000);
  await f.send({ reasoning: long });
  await f.drain();
  const display = f.attempts.slice(bodies.length);
  assert.ok(display.length >= 2);
  assert.equal(display.join('').match(/🟦/gu)?.length, 2000);
  assert.ok(display.every(text => Array.from(text).length <= 1500));
  f.onAttempt(text => { if (text.includes('🟦')) f.runtime.config.showReplyReasoning = false; });
  const start = f.attempts.length;
  await f.send({ deliveryId: 'switch-during-display', reasoning: long });
  await f.drain();
  assert.deepEqual(f.attempts.slice(start, start + 2), bodies);
  assert.equal(f.attempts.length - start, 3);
});
