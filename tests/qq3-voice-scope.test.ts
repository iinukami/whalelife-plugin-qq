/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture } from './fixture.ts';
import { temporaryDirectory } from './temporary-directory.ts';

for (const selected of [true, false]) test(selected ? 'voice targets' : 'unselected WAV', async t => {
  const dir = await temporaryDirectory('whale-qq-audio-');
  const path = join(dir, 'voice.wav');
  const b = Buffer.alloc(32044);
  b.write('RIFF'); b.writeUInt32LE(32036, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(32000, 40);
  for (let i = 0; i < 16000; i++) b.writeInt16LE(i % 80 < 40 ? 120 : -120, 44 + 2 * i);
  await writeFile(path, b);
  // 修复后只在 selected 为 true 时，按新机制授权这份测试音频。
  const f = await fixture(t, { temporaryDirectory, includeQzone: false,
    config: { permission: 'full', allowedUsers: ['200002'], minReplyIntervalMs: 0, voiceSendDirs: selected ? [dir] : [] } });
  await f.online();
  const session = { id: await f.app.sessions.create('voice QA'), permission: 'full' };
  const life = new AbortController();
  t.after(() => life.abort());
  await f.app.runtime.services.get('qq')!.value.registerGroupReceiver(() => {}, {
    signal: life.signal, allowsGroup: (id: string) => id === '400004',
  });
  let mid = 71000;
  f.setAction((r, s) => {
    if (r.action !== 'send_group_msg') return false;
    s.send(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: ++mid }, echo: r.echo }));
    return true;
  });
  const send = (target: object, messageId: string) =>
    f.app.tools.call('qq_send_voice', { path, messageId, ...target }, session);
  const records = () => f.calls.filter(r => ['send_private_msg', 'send_group_msg'].includes(r.action))
    .map(r => [r.action, r.params.user_id ?? r.params.group_id]);
  const valid = [{ userId: '200002' }, { groupId: '400004' }];
  if (selected) {
    for (const [i, target] of valid.entries()) {
      const r = await send(target, 'good-' + i);
      assert.equal(r.result?.confirmed, true);
    }
    assert.deepEqual(records(), [['send_private_msg', 200002], ['send_group_msg', 400004]]);
  }
  const invalid = selected ? [
    { userId: '200002', groupId: '400004' },
    { userId: 200002, groupId: '400004' }, { userId: '200002', groupId: 400004 },
    { userId: 500005, groupId: '400004' }, { userId: '200002', groupId: 500005 },
  ] : valid;
  const errors = [];
  for (const [i, target] of invalid.entries()) {
    const before = records().length;
    const r = await send(target, 'bad-' + i);
    const submitted = records().slice(before);
    if (submitted.length || r.result?.confirmed) errors.push({ target, submitted });
  }
  assert.deepEqual(errors, []);
});
