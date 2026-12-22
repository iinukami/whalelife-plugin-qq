/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture } from './fixture.ts';
import { desktopConnection } from './desktop-fixture.ts';

const procedure = { pid: 123, startedAt: '2026-11-01T00:00:00Z', path: 'C:\\QQ\\QQ.exe' };
const identity = { accountId: '100001', uid: 'u_test', nickname: 'Test', online: true, bridge: 'legacy' };

test('页面切换中断请求不会取消已开始的桌面 QQ 连接', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t, {
    config: { connectionMode: 'attach', accountId: '', allowedUsers: ['200002'] },
    preparePlugin: async (root) => {
      await desktopConnection(root);
      const file = join(root, 'main.js');
      const source = await readFile(file, 'utf8');
      const marker = 'const attach = new DesktopAttach();';
      assert.ok(source.includes(marker));
      await writeFile(file, source.replace(marker,
        `const attach = new DesktopAttach(undefined, async () => { await new Promise(r => setTimeout(r, 150)); return [${JSON.stringify(procedure)}]; }, async () => (${JSON.stringify(identity)}));`));
    },
  });
  const config = await (await f.request('/plugins/qq/config')).json();
  const accounts = (await (await f.request('/plugins/qq/desktop/accounts', {})).json()).accounts;
  assert.equal(accounts.length, 1);
  const login = await fetch(f.url + '/api/login', { method: 'POST', body: '{}' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const controller = new AbortController();
  const request = fetch(f.url + '/plugins/qq/desktop/connect', {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: accounts[0].id, revision: config.revision }), signal: controller.signal,
  }).catch(() => 'aborted');
  await new Promise(r => setTimeout(r, 40));
  controller.abort();
  await request;
  await f.online();
  assert.equal((await f.configFile()).accountId, '100001');
});
