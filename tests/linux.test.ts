/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, until } from './fixture.ts';
import { segmentationDefaults } from '../src/config.ts';

const linux = { skip: process.platform !== 'linux' };

test('Linux offers only external OneBot and makes no login attempt on first use', linux, async t => {
  const f = await fixture(t, { unconfigured: true, includeQzone: false });
  const { config } = await (await f.request('/plugins/qq/config')).json();
  assert.equal(config.enabled, false);
  assert.equal(config.connectionMode, 'external');
  const html = await (await f.request('/plugins/qq/settings')).text();
  assert.match(html, /OneBot v11/);
  assert.doesNotMatch(html, /桌面 QQ|扫码登录|id="qqPath"|value="(desktop|managed|attach)"/);
  for (const path of ['desktop/open', 'desktop/accounts', 'desktop/connect', 'refresh-qr'])
    assert.equal((await f.request('/plugins/qq/' + path, {})).status, 404);
  assert.equal(f.connects(), 0);
});

test('Linux keeps imported desktop configuration offline and unchanged until explicit setup', linux, async t => {
  const legacy = { schemaVersion: 2, enabled: true, accountId: '100001', allowedUsers: ['200002'],
    connectionMode: 'desktop', accessToken: 'synthetic-old', personaId: 'retired' };
  const f = await fixture(t, { rawConfig: legacy, includeQzone: false });
  const { config, status } = await (await f.request('/plugins/qq/config')).json();
  assert.match(status.error, /Windows.*OneBot/);
  assert.equal(config.enabled, false);
  assert.equal(config.connectionMode, 'external');
  assert.equal(config.hasAccessToken, false);
  assert.deepEqual(config.allowedUsers, legacy.allowedUsers);
  assert.deepEqual(await f.configFile(), legacy);
  assert.equal((await readdir(join(f.root, 'plugins/qq/data'))).some(n => /desktop|backup/.test(n)), false);
  assert.equal(f.connects(), 0);
  assert.equal((await f.save({ wsUrl: 'ws://localhost:3001/' })).status, 200);
  assert.equal((await f.configFile()).accessToken, '');
});

test('Linux rejects desktop saves without interrupting OneBot, segments once and recovers after a disconnect', linux, async t => {
  const f = await fixture(t, { includeQzone: false, config: {
    segmentedReply: { ...segmentationDefaults, enabled: true, interval: '0,0' },
  } });
  await f.online();
  const before = await f.configFile();
  const socket = f.socket();
  for (const connectionMode of ['desktop', 'managed', 'attach']) {
    const r = await f.save({ connectionMode });
    assert.equal(r.status, 400);
    assert.match(await r.text(), /Linux.*OneBot/);
  }
  assert.deepEqual(await f.configFile(), before);
  assert.equal(f.socket(), socket);
  assert.equal(f.calls[0].authorization, 'Bearer fake-onebot-secret');
  f.setGenerate(async () => ({ text: '第一句。第二句。', toolCalls: [] }));
  const sends = () => f.calls.filter(c => c.action === 'send_private_msg');
  f.send({ message_id: 10, user_id: 200003 });
  f.send({ message_id: 11 });
  await until(async () => (await f.status()).recent.some((r: any) => r.messageId === '11' && r.status === 'sent'));
  assert.deepEqual(sends().map(c => c.params.message[0].data.text), ['第一句。', '第二句。']);
  socket.terminate();
  await until(() => f.connects() === 2);
  await f.online();
  f.send({ message_id: 11 });
  f.send({ message_id: 12 });
  await until(() => sends().length === 4);
  assert.equal(f.generations.length, 2);
  assert.ok(sends().every(c => c.params.user_id === 200002));
  await f.app.runtime.action('qq', 'stop');
  await until(() => f.socket().readyState === 3);
  assert.equal(await f.app.runtime.services.get('witness')!.value.ping(), 'alive');
});
