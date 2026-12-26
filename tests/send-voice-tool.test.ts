/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fixture } from './fixture.ts';
import { temporaryDirectory } from './temporary-directory.ts';

// One second of mono 16-bit PCM at 16 kHz, same shape as voice-send.test.ts.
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

async function setup(t: TestContext) {
  const dir = await temporaryDirectory('whale-qq-voice-tool-');
  const f = await fixture(t, { temporaryDirectory, includeQzone: false, config: { permission: 'full', voiceSendDirs: [dir] } });
  await f.online();
  const sessionId = await f.app.sessions.create('synthetic voice tool');
  const file = join(dir, 'voice.wav');
  await writeFile(file, wavFile());
  const call = (args: unknown, permission = 'full') => f.app.tools.call('qq_send_voice', args, { id: sessionId, permission });
  return { f, sessionId, dir, file, call };
}

test('qq_send_voice sends a local WAV to a private friend once per action id', { timeout: 30000 }, async t => {
  const { f, file, call } = await setup(t);
  const args = { userId: '200002', path: file, messageId: 'voice-1' };
  const sent = await call(args);
  assert.equal(sent.ok, true, String(sent.error));
  assert.equal(sent.result.status, 'sent'); assert.equal(sent.result.confirmed, true);
  assert.equal(sent.result.parts[0].type, 'voice'); assert.equal(sent.result.parts[0].messageId, '9000');
  const sends = () => f.calls.filter(c => c.action === 'send_private_msg');
  assert.equal(sends().length, 1);
  assert.equal(sends()[0].params.message[0].type, 'record');
  assert.equal(sends()[0].params.message[0].data.file, 'base64://' + wavFile().toString('base64'));
  const duplicate = await call(args);
  assert.equal(duplicate.ok, true, String(duplicate.error));
  assert.equal(duplicate.result.duplicate, true); assert.equal(duplicate.result.confirmed, true);
  assert.equal(sends().length, 1);
});

test('qq_send_voice accepts a WAV whose file name starts with two dots inside voiceSendDirs', { timeout: 30000 }, async t => {
  const { f, dir, call } = await setup(t);
  const dotted = join(dir, '..dot.wav'); await writeFile(dotted, wavFile());
  const sent = await call({ userId: '200002', path: dotted, messageId: 'dot-1' });
  assert.equal(sent.ok, true, String(sent.error));
  assert.equal(sent.result.status, 'sent'); assert.equal(sent.result.confirmed, true);
  assert.equal(f.calls.filter(c => c.action === 'send_private_msg').length, 1);
});

test('qq_send_voice rejects bad targets, missing or invalid WAV files and denied permission without sending', { timeout: 30000 }, async t => {
  const { f, dir, file, call } = await setup(t);
  const notWav = join(dir, 'voice.txt'); await writeFile(notWav, 'not audio');
  const broken = join(dir, 'broken.wav'); await writeFile(broken, Buffer.from('RIFF0000WAVE'));
  const before = f.calls.filter(c => c.action === 'send_private_msg').length;
  for (const bad of [
    { path: file, messageId: 'x' },
    { userId: '200002', groupId: '200002', path: file, messageId: 'x' },
    { userId: '200002', path: file },
    { userId: '200002', path: notWav, messageId: 'x' },
    { userId: '200002', path: broken, messageId: 'x' },
    { userId: '200002', path: join(dir, 'missing.wav'), messageId: 'x' },
    { userId: '200002', path: file, messageId: 'x', text: 'caption' },
  ]) {
    const r = await call(bad);
    assert.equal(r.ok, true, String(r.error));
    assert.notEqual(r.result.status, 'sent');
    assert.equal(r.result.confirmed, false);
  }
  assert.equal(f.calls.filter(c => c.action === 'send_private_msg').length, before);
});

test('qq_send_voice sends a group voice message only to an authorized group', { timeout: 30000 }, async t => {
  const { f, file, call } = await setup(t);
  const before = f.calls.filter(c => c.action === 'send_group_msg').length;
  const blocked = await call({ groupId: '200002', path: file, messageId: 'group-1' });
  assert.equal(blocked.ok, true, String(blocked.error));
  assert.notEqual(blocked.result.status, 'sent');
  assert.equal(f.calls.filter(c => c.action === 'send_group_msg').length, before);
  const qq = f.app.runtime.services.get('qq')!.value;
  const life = new AbortController(); t.after(() => life.abort());
  qq.registerGroupReceiver(() => {}, { signal: life.signal, allowsGroup: (id: string) => id === '200002' });
  let groupSendId = 55001;
  f.setAction((request: any, socket: any) => {
    if (request.action !== 'send_group_msg') return false;
    socket.send(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: groupSendId++ }, echo: request.echo }));
    return true;
  });
  const sent = await call({ groupId: '200002', path: file, messageId: 'group-1' });
  assert.equal(sent.ok, true, String(sent.error));
  assert.equal(sent.result.status, 'sent'); assert.equal(sent.result.confirmed, true);
  assert.equal(sent.result.groupId, '200002');
  const groupSends = f.calls.filter(c => c.action === 'send_group_msg');
  assert.equal(groupSends.length, before + 1);
  const message = groupSends.at(-1).params.message;
  assert.equal(message[0].type, 'record');
  assert.equal(message[0].data.file, 'base64://' + wavFile().toString('base64'));
  const duplicate = await call({ groupId: '200002', path: file, messageId: 'group-1' });
  assert.equal(duplicate.result.duplicate, true);
  assert.equal(f.calls.filter(c => c.action === 'send_group_msg').length, before + 1);
});

test('qq_send_voice does not send while the plugin permission is not full', { timeout: 30000 }, async t => {
  const dir = await temporaryDirectory('whale-qq-voice-tool-');
  const f = await fixture(t, { temporaryDirectory, includeQzone: false, config: { permission: 'ask', voiceSendDirs: [dir] } });
  await f.online();
  const sessionId = await f.app.sessions.create('synthetic voice tool permission');
  const file = join(dir, 'voice.wav'); await writeFile(file, wavFile());
  const r = await f.app.tools.call('qq_send_voice', { userId: '200002', path: file, messageId: 'perm-1' }, { id: sessionId, permission: 'full' });
  assert.equal(r.ok, true, String(r.error));
  assert.equal(r.result.status, 'blocked');
  assert.equal(r.result.confirmed, false);
  assert.equal(f.calls.filter(c => c.action === 'send_private_msg').length, 0);
});

test('qq_send_voice takes exactly one target key and only reads WAV files inside voiceSendDirs', { timeout: 30000 }, async t => {
  const { f, dir, file, call } = await setup(t);
  const outsideDir = await temporaryDirectory('whale-qq-voice-outside-');
  const outside = join(outsideDir, 'outside.wav'); await writeFile(outside, wavFile());
  const nestedDir = join(dir, 'nested'); await mkdir(nestedDir, { recursive: true });
  const nested = join(nestedDir, 'nested.wav'); await writeFile(nested, wavFile());
  const before = f.calls.filter(c => c.action === 'send_private_msg').length;
  for (const bad of [
    { userId: 200002, path: file, messageId: 'mix-1' },
    { groupId: 200002, path: file, messageId: 'mix-1b' },
    { userId: '200002', groupId: 200002, path: file, messageId: 'mix-2' },
    { userId: '200002', groupId: null, path: file, messageId: 'mix-3' },
    { userId: '200002', groupId: '', path: file, messageId: 'mix-4' },
    { userId: '200002', groupId: '   ', path: file, messageId: 'mix-4b' },
    { userId: '', path: file, messageId: 'mix-5' },
    { userId: null, path: file, messageId: 'mix-6' },
    { userId: '200002', path: outside, messageId: 'out-1' },
    { userId: '200002', path: 'voice.wav', messageId: 'rel-1' },
  ]) {
    const r = await call(bad);
    assert.equal(r.ok, true, String(r.error));
    assert.notEqual(r.result.status, 'sent');
    assert.equal(r.result.confirmed, false);
  }
  assert.equal(f.calls.filter(c => c.action === 'send_private_msg').length, before);
  const ok = await call({ userId: '200002', path: nested, messageId: 'good-1' });
  assert.equal(ok.ok, true, String(ok.error));
  assert.equal(ok.result.status, 'sent');
  assert.equal(f.calls.filter(c => c.action === 'send_private_msg').length, before + 1);
});

test('qq_send_voice sends nothing when voiceSendDirs is not configured', { timeout: 30000 }, async t => {
  const dir = await temporaryDirectory('whale-qq-voice-tool-');
  const file = join(dir, 'voice.wav'); await writeFile(file, wavFile());
  const f = await fixture(t, { temporaryDirectory, includeQzone: false, config: { permission: 'full' } });
  await f.online();
  const sessionId = await f.app.sessions.create('synthetic voice tool no dirs');
  const r = await f.app.tools.call('qq_send_voice', { userId: '200002', path: file, messageId: 'nodir-1' }, { id: sessionId, permission: 'full' });
  assert.equal(r.ok, true, String(r.error));
  assert.notEqual(r.result.status, 'sent');
  assert.equal(f.calls.filter(c => c.action === 'send_private_msg').length, 0);
});
