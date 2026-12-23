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
    body: JSON.stringify({ id: accounts[0].id, accountId: accounts[0].accountId, revision: config.revision }), signal: controller.signal,
  }).catch(() => 'aborted');
  await new Promise(r => setTimeout(r, 40));
  controller.abort();
  await request;
  await f.online();
  assert.equal((await f.configFile()).accountId, '100001');
});

test('另一页刷新账号列表换了账号后，旧选择被拒绝而不是连成新账号', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t, {
    config: { connectionMode: 'attach', accountId: '', allowedUsers: ['200002'] },
    preparePlugin: async (root) => {
      await desktopConnection(root);
      const file = join(root, 'main.js');
      const source = await readFile(file, 'utf8');
      const marker = 'const attach = new DesktopAttach();';
      assert.ok(source.includes(marker));
      const who = join(root, 'data', 'sim-account.txt');
      await writeFile(file, source.replace(marker,
        "const simFs = await import('node:fs');\n" +
        "const simWho = " + JSON.stringify(who) + ";\n" +
        "const attach = new DesktopAttach(undefined, async () => [" + JSON.stringify(procedure) + "], async () => {\n" +
        "  const accountId = simFs.existsSync(simWho) ? simFs.readFileSync(simWho, 'utf8').trim() : '100001';\n" +
        "  return { ..." + JSON.stringify(identity) + ", accountId, uid: 'u_' + accountId };\n" +
        "});\n"));
    },
  });
  const config = await (await f.request('/plugins/qq/config')).json();
  const scan = async () => (await (await f.request('/plugins/qq/desktop/accounts', {})).json()).accounts;
  const first = await scan();
  assert.equal(first.length, 1); assert.equal(first[0].accountId, '100001');
  await writeFile(join(f.root, 'plugins/qq/data/sim-account.txt'), '100002');
  const second = await scan();
  assert.equal(second[0].id, first[0].id); assert.equal(second[0].accountId, '100002');
  const stale = await f.request('/plugins/qq/desktop/connect', { id: first[0].id, accountId: first[0].accountId, revision: config.revision });
  assert.equal(stale.status, 400);
  const staleBody = await stale.json();
  assert.match(staleBody.error, /所选账号已变化/); assert.equal(staleBody.code, 'attach_changed');
  assert.equal((await f.configFile()).accountId, '');
  const ok = await f.request('/plugins/qq/desktop/connect', { id: second[0].id, accountId: second[0].accountId, revision: config.revision });
  assert.equal(ok.status, 200); assert.equal((await ok.json()).accountId, '100002');
  assert.equal((await f.configFile()).accountId, '100002');
});
