/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { Context } from 'whalelife';
import { parseConfig } from '../src/config.ts';
import { QQRuntime } from '../src/runtime.ts';
import { fixture, until } from './fixture.ts';
import { temporaryDirectory } from './temporary-directory.ts';

// One second of mono 16-bit PCM at 16 kHz.
function wavFile() {
  const samples = 16000;
  const out = Buffer.alloc(44 + samples * 2);
  out.write('RIFF'); out.writeUInt32LE(out.length - 8, 4); out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(samples, 24); out.writeUInt32LE(samples * 2, 28);
  out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34);
  out.write('data', 36); out.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) out.writeInt16LE(i % 80 < 40 ? 120 : -120, 44 + 2 * i);
  return out;
}

test('a confirmation RPC error cannot invalidate or replay a successful voice delivery', async t => {
  const userId = '200002', peer = 'direct:' + userId, sessionId = 'room';
  const data = new Map<string, unknown>(), confirmations: unknown[] = [];
  const channel = {
    dispose() {}, currentPersona: () => 'a',
    async confirmToolReply(value: unknown) {
      confirmations.push(value);
      throw Error('host confirmation unavailable');
    },
  };
  const ctx = {
    signal: new AbortController().signal, channels: { register: () => channel },
    config: { read: async (name: string) => structuredClone(data.get(name) ?? {}),
      save: async (name: string, value: unknown) => { data.set(name, structuredClone(value)); } },
    sessions: { context: async () => ({}) }, memory: { recordExperience: async () => {} },
  } as unknown as Context;
  const config = parseConfig({ accountId: '100001', allowedUsers: [userId], permission: 'full', minReplyIntervalMs: 0 });
  assert.equal(config.voiceOnlyReply, false);
  assert.throws(() => parseConfig({ voiceOnlyReply: 'true' }), /纯语音/);
  const runtime = new QQRuntime(ctx, config);
  t.after(() => runtime.stop());
  const transport = runtime as any;
  transport.state = { state: 'online' };
  transport.incomingBindings.set(peer, { peer, sessionId, messageId: 'turn-1' });
  let submitted = 0;
  transport.bot.request = async () => ({ message_id: ++submitted });
  const bytes = wavFile();
  const input = { userId, sessionId, actionId: 'confirmed-once', parts: [{ type: 'voice' as const,
    id: createHash('sha256').update(bytes).digest('hex'), mime: 'audio/wav' as const, base64: bytes.toString('base64') }] };
  const sent = await runtime.sendMedia(input, {}, true);
  assert.equal(sent.confirmed, true);
  assert.equal((await runtime.sendMedia(input, {}, true)).duplicate, true);
  assert.equal(submitted, 1);
  assert.deepEqual(confirmations, [{ sessionId, peer, toolName: 'qq_say', deliveryId: sent.deliveryId,
    status: 'sent', confirmed: true, duplicate: false, historyText: '[已发送语音]' }]);
  await runtime.sendMedia({ ...input, sessionId: 'other' }, {}, true);
  await runtime.sendMedia({ ...input, actionId: 'retry' }, { retry: true }, true);
  assert.equal(confirmations.length, 1);
});

test('private voice service preserves one record and blocks uncertain replays and unauthorized recipients', async t => {
  const f = await fixture(t, { temporaryDirectory, includeQzone: false, config: { permission: 'full' } });
  await f.online();
  const sessionId = await f.app.sessions.create('synthetic private voice');
  const audio = wavFile(), base64 = audio.toString('base64');
  const key = { userId: '200002', sessionId, actionId: 'synthetic-voice' };
  const payload = { ...key, parts: [{ type: 'voice', id: createHash('sha256').update(audio).digest('hex'), mime: 'audio/wav', base64 }] };
  const qq = () => f.app.runtime.services.get('qq')!.value;
  const sends = () => f.calls.filter(c => c.action === 'send_private_msg');
  const sent = await qq().sendMedia(payload);
  assert.equal(sent.status, 'sent'); assert.equal(sent.confirmed, true);
  assert.equal(sent.parts[0].type, 'voice'); assert.equal(sent.parts[0].messageId, '9000');
  assert.equal(sends().length, 1);
  assert.equal(sends()[0].params.message.length, 1);
  assert.equal(sends()[0].params.message[0].type, 'record');
  assert.ok(sends()[0].params.message[0].data.file === 'base64://' + base64);
  assert.equal((await qq().sendMedia(payload)).duplicate, true);
  assert.equal((await qq().mediaDelivery(key)).status, 'sent');
  const data = join(f.root, 'plugins/qq/data');
  const ledgers = (await readdir(data)).filter(name => name.startsWith('media-delivery-'));
  assert.equal(ledgers.length, 1);
  assert.ok(!(await readFile(join(data, ledgers[0]), 'utf8')).includes(base64));
  await assert.rejects(qq().sendMedia({ ...payload, userId: '200003' }));
  assert.equal(sends().length, 1);

  const uncertain = { ...payload, actionId: 'synthetic-no-receipt' };
  f.setAction(req => req.action === 'send_private_msg'); // Accept submission but suppress the platform ACK.
  assert.equal((await qq().sendMedia(uncertain)).status, 'uncertain');
  await f.app.runtime.action('qq', 'reload'); await f.online();
  assert.equal((await qq().sendMedia(uncertain, { retry: true })).status, 'uncertain');
  assert.equal(sends().length, 2);
});

// Opt in with a local copy of the community package. Only executable source and manifests
// are copied; its model files, settings, generated audio and real accounts stay outside the fixture.
const voicePackage = process.env.WHALELIFE_TEST_VOICE_PACKAGE;
const voiceOptions = { skip: !voicePackage && 'set WHALELIFE_TEST_VOICE_PACKAGE to the community voice plugin directory' };
async function installVoice(root: string) {
  const dir = join(root, 'plugins/voice');
  const files = ['plugin.yaml', 'index.ts', 'shared.ts', 'sub/speak/plugin.yaml', 'sub/speak/index.ts',
    'sub/sing/plugin.yaml', 'sub/sing/index.ts'];
  if ((await readdir(join(voicePackage!, 'sub/sing'))).includes('shared.ts')) files.push('sub/sing/shared.ts');
  for (const name of files) {
    const dest = join(dir, name);
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(join(voicePackage!, name), dest);
  }
  // Use the fixture's own loopback model provider. The cloud backend never boots a local TTS process.
  await mkdir(join(dir, 'data'));
  await writeFile(join(dir, 'data/config.json'), JSON.stringify({ engine: 'cloud', modelId: 'synthetic-tts', cloudVoice: 'fixture', play: false }));
  const config = join(root, 'config/config.json');
  const main = JSON.parse(await readFile(config, 'utf8'));
  main.models.push({ id: 'synthetic-tts', name: 'Fixture TTS', provider: 'test', model: 'synthetic-tts', type: 'tts', enabled: true });
  await writeFile(config, JSON.stringify(main));
}

test('unmodified community qq_say synthesizes and delivers through the public QQ service', voiceOptions, async t => {
  const f = await fixture(t, { temporaryDirectory, includeQzone: false, config: { permission: 'full' }, prepareHost: installVoice });
  await f.online();
  const wav = wavFile(), requests: unknown[] = [];
  f.setModelHandler(async (req, res) => {
    if (req.url !== '/v1/audio/speech' || req.method !== 'POST') { res.writeHead(404).end(); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.writeHead(200, { 'content-type': 'audio/wav' }).end(wav);
  });
  const id = await f.app.sessions.create('synthetic conversation for qq_say');
  const input = { userId: '200002', actionId: 'fixture-qq-say', text: 'Synthetic voice sample.' };
  const call = await f.app.tools.call('qq_say', input, { id, personaId: 'a', permission: 'full' });
  assert.equal(call.ok, true, String(call.error));
  assert.equal(call.result.status, 'sent', call.result.error);
  assert.equal(call.result.confirmed, true); assert.equal(call.result.parts[0].messageId, '9000');
  assert.deepEqual(requests, [{ input: input.text, model: 'synthetic-tts', voice: 'fixture', response_format: 'wav' }]);
  const sends = f.calls.filter(c => c.action === 'send_private_msg');
  assert.equal(sends.length, 1); assert.equal(String(sends[0].params.user_id), input.userId);
  assert.equal(sends[0].params.message.length, 1); assert.equal(sends[0].params.message[0].type, 'record');
  assert.ok(sends[0].params.message[0].data.file === 'base64://' + wav.toString('base64'));
  const dir = join(f.root, 'plugins/voice/sub/speak/data/wav');
  const names = await readdir(dir);
  assert.equal(names.length, 1);
  assert.deepEqual(await readFile(join(dir, names[0])), wav);
});

test('qq_say only completes its own private turn after a fresh voice acknowledgement', {
  ...voiceOptions, timeout: 90000,
}, async t => {
  const f = await fixture(t, { temporaryDirectory, includeQzone: false, prepareHost: installVoice,
    config: { permission: 'full', allowedUsers: ['200002', '200003'], minReplyIntervalMs: 0 } });
  await f.online();
  const probe = f.app.channels.register({ id: 'voice-probe', account: 'test', persona: 'a', send: async () => {} });
  const supports = 'confirmToolReply' in probe && typeof probe.confirmToolReply === 'function';
  probe.dispose();
  t.diagnostic('Host tool reply confirmation: ' + supports);
  const wav = wavFile();
  let beforeSpeech = async () => {};
  f.setModelHandler(async (req, res) => {
    if (req.url !== '/v1/audio/speech') { res.writeHead(404).end(); return; }
    req.resume();
    await beforeSpeech();
    res.writeHead(200, { 'content-type': 'audio/wav' }).end(wav);
  });
  const incoming = (id: number, text: string) =>
    f.send({ message_id: id, message: [{ type: 'text', data: { text } }] });
  const sent = () => f.calls.filter(c => c.action === 'send_private_msg');
  const noticed = (id: number, status: string) => until(async () =>
    (await f.status()).recent.some((r: any) => r.messageId === String(id) && r.status === status), 12000);
  async function run(id: number, expected: string[], opts: {
    recipient?: string; actionId?: string; text?: string; plain?: boolean;
  } = {}) {
    let rounds = 0;
    const start = sent().length;
    const actionId = opts.actionId ?? 'utterance-' + id;
    f.setGenerate(async () => {
      if (++rounds === 1 && !opts.plain) return { text: '', toolCalls: [{
        id: 'say-' + id, name: 'qq_say', arguments: JSON.stringify({
          userId: opts.recipient ?? '200002', text: '合成样本', actionId,
        }),
      }] };
      return { text: '正常文字回复', toolCalls: [] };
    });
    incoming(id, opts.text ?? '合成测试');
    await noticed(id, 'sent');
    await until(async () => (await f.status()).queued === 0);
    const messages = sent().slice(start).map(c => c.params.message[0]);
    assert.deepEqual(messages.map(m => m.type), expected, 'message ' + id);
    const voiceOnly = !expected.includes('text');
    assert.equal(rounds, voiceOnly || opts.plain ? 1 : 2);
    const sessionId = await f.app.sessions.current();
    const rows = await f.app.memory.readSession(sessionId);
    const assistant = rows.filter((r: any) => r.type === 'message' && r.role === 'assistant').at(-1);
    assert.equal(assistant?.text, voiceOnly ? '[已发送语音]' : '正常文字回复');
    const receipt = rows.findLast((r: any) => r.type === 'channel_receipt' && r.external_message_id === String(id));
    assert.equal(receipt?.status, 'sent');
    if (voiceOnly) {
      const media = await f.app.runtime.services.get('qq')!.value.mediaDelivery({ sessionId, userId: '200002', actionId });
      assert.ok(media.deliveryId.startsWith('qq-media:'));
      assert.equal(receipt.tool_delivery_id, media.deliveryId);
    } else assert.equal(receipt.tool_delivery_id, undefined);
  }
  const normal = ['record', 'text'];
  const confirmed = supports ? ['record'] : normal;
  const original = await (await f.request('/plugins/qq/config')).json();
  assert.equal(original.config.voiceOnlyReply, false);
  await run(1, normal);
  const connections = f.connects();
  assert.equal((await f.save({ voiceOnlyReply: true })).status, 200);
  assert.equal(f.connects(), connections, 'toggling the preference must not restart QQ');
  await run(2, confirmed);
  await run(3, ['text'], { actionId: 'utterance-2' });
  await run(4, normal, { recipient: '200003' });
  await run(5, normal, { text: '请用语音回复 +文字' });
  await run(6, ['text'], { plain: true });
  await run(7, ['text'], { recipient: '999999' });
  f.setAction((c, socket) => {
    if (c.action !== 'send_private_msg' || c.params.message[0].type !== 'record') return false;
    socket.send(JSON.stringify({ status: 'ok', retcode: 0, data: {}, echo: c.echo }));
    return true;
  });
  await run(8, normal);
  f.setAction(() => false);
  beforeSpeech = async () => {
    incoming(10, '还要补充一个问题');
    await noticed(10, 'merged');
  };
  await run(9, normal);
  beforeSpeech = async () => {};
  await f.app.runtime.action('qq', 'reload'); await f.online();
  assert.equal((await f.configFile()).voiceOnlyReply, true);
  const before = sent().length;
  incoming(2, '合成测试');
  await noticed(2, 'sent');
  assert.equal(sent().length, before);
  await run(11, confirmed);
  assert.equal((await f.save({ mergeIncoming: false })).status, 200);
  await f.online();
  await run(12, confirmed);
  assert.equal((await f.save({ voiceOnlyReply: false })).status, 200);
  await run(13, normal);
});
