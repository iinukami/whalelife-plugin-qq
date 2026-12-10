import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Context } from 'whalelife';
import { defaults } from '../src/config.ts';
import { digest } from '../src/messages.ts';
import { OneBot } from '../src/onebot.ts';
import { QQRuntime } from '../src/runtime.ts';

const peer = 'direct:200002', sessionId = 'synthetic-session';
const ackId = 'ack:' + digest(['100001', peer, '123']);
const entry = (deliveryId: string, messageId = 'model:' + digest([sessionId, deliveryId])) =>
  ({ sessionId, peer, deliveryId, messageId });
const ledgerFile = (deliveryId: string) => `delivery-${digest(deliveryId)}.json`;
const sent = (messageId: string) => ({ state: 'sent', messageId });
const ledger = { version: 1, transient: true, partCount: 2, fingerprint: digest([peer, 'private fixture text']),
  parts: [sent('12345'), sent('-12346')] };
type Describe = (entries: ReturnType<typeof entry>[], options: { signal: AbortSignal }) =>
  Promise<{ deliveryId: string; action?: string; sentParts?: number }[]>;

function registered(t: TestContext, read: (file: string) => unknown) {
  const controller = new AbortController(), reads: string[] = [], effects: string[] = [];
  let describe!: Describe;
  const effect = (name: string) => () => { effects.push(name); throw Error('Unexpected side effect: ' + name); };
  t.mock.method(OneBot.prototype, 'request', effect('OneBot request'));
  const ctx = { signal: controller.signal, channels: { register(adapter: { describeDeliveries: Describe }) {
    describe = adapter.describeDeliveries; return { dispose() {}, send: effect('channel send') };
  } }, config: { async read(file: string) { reads.push(file); return read(file); }, save: effect('write ledger') },
    memory: { recordExperience: effect('write memory') }, emit: effect('emit') } as unknown as Context;
  const runtime = new QQRuntime(ctx, { ...defaults, accountId: '100001', allowedUsers: [] });
  t.after(() => runtime.stop());
  assert.equal(typeof describe, 'function');
  return { query: (entries: ReturnType<typeof entry>[], signal = controller.signal) => describe(entries, { signal }), reads, effects };
}

test('historical private delivery descriptions read only selected ledgers, including after the peer left the whitelist', async t => {
  const page = [entry('ordinary'), entry('acknowledgement', ackId), entry('custom', 'synthetic-action'),
    entry('near-match', ackId + '-extra'), entry('uppercase', 'ack:' + ackId.slice(4).toUpperCase()),
    entry('prefix', 'custom:' + ackId)];
  const allowed = page.map(row => ledgerFile(row.deliveryId));
  const f = registered(t, file => { assert.ok(allowed.includes(file)); return structuredClone(ledger); });
  const expected = page.map((row, i) => ({ deliveryId: row.deliveryId, ...(i === 1 ? { action: '接话' } : {}), sentParts: 2 }));
  for (let i = 0; i < 2; i++) assert.deepEqual(await f.query(page), expected);
  assert.deepEqual(new Set(f.reads), new Set(allowed));
  assert.deepEqual(f.effects, []);
});

test('missing or ambiguous records omit the count and preserve independently verified acknowledgement IDs', async t => {
  const cases: [string, unknown][] = [
    ['missing', {}], ['bad-version', { ...ledger, version: 2 }], ['non-transient', { ...ledger, transient: false }],
    ['partial', { ...ledger, parts: [sent('12345')] }], ['uncertain', { ...ledger, parts: [sent('12345'), { state: 'pending' }] }],
    ['failed', { ...ledger, parts: [sent('12345'), { state: 'failed' }] }],
    ['bad-id', { ...ledger, parts: [sent('12345'), sent('0')] }], ['duplicate-id', { ...ledger, parts: [sent('12345'), sent('12345')] }],
    ['broken-read', new Error('synthetic private file contents')], ['ack-missing', {}], ['later-good', ledger],
  ];
  const records = new Map(cases.map(([id, value]) => [ledgerFile(id), value]));
  const f = registered(t, file => { const value = records.get(file); if (value instanceof Error) throw value; return value; });
  const page = cases.map(([id]) => entry(id, id === 'ack-missing' ? ackId : 'synthetic-action-' + id));
  assert.deepEqual(await f.query(page), [{ deliveryId: 'ack-missing', action: '接话' }, { deliveryId: 'later-good', sentParts: 2 }]);
  assert.deepEqual(f.effects, []);
});

test('cancelling a timeline lookup prevents additional ledger reads and any side effects', async t => {
  const controller = new AbortController();
  const f = registered(t, () => { controller.abort(); return ledger; });
  const page = [entry('first'), entry('second')];
  await assert.rejects(f.query(page, controller.signal), { name: 'AbortError' });
  assert.deepEqual(f.reads, [ledgerFile('first')]);
  await assert.rejects(f.query(page, controller.signal), { name: 'AbortError' });
  assert.equal(f.reads.length, 1);
  assert.deepEqual(f.effects, []);
});
