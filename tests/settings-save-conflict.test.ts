/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import { parse } from 'parse5';
import { parseConfig, publicConfig } from '../src/config.ts';
import { page, script } from '../src/page.ts';

type HtmlNode = { nodeName: string; value?: string; attrs?: { name: string; value: string }[]; childNodes?: HtmlNode[] };
const nodes = (node: HtmlNode): HtmlNode[] => [node, ...(node.childNodes ?? []).flatMap(nodes)];
const attr = (node: HtmlNode, name: string) => node.attrs?.find(a => a.name === name)?.value;
const html = nodes(parse(page) as unknown as HtmlNode);

test('保存遇到配置冲突时重新读取最新设置并说明当前状态，用户确认后再保存', async () => {
  type Control = { value: string; type: string; checked: boolean; onsubmit?: (event: { preventDefault(): void }) => Promise<void>; [key: string]: unknown };
  const control = (type = ''): Control => ({ value: '', type, checked: false, closest: () => ({ style: {} }),
    replaceChildren() {}, add() {}, removeAttribute() {} });
  const controls = new Map(html.filter(n => attr(n, 'id')).map(n => [attr(n, 'id')!, control(attr(n, 'type'))]));
  const byId = (id: string) => { const node = controls.get(id); assert.ok(node, id); return node; };
  let revision = 'rev-1';
  let config = publicConfig(parseConfig({ enabled: true, connectionMode: 'attach', accountId: '', allowedUsers: ['200002'] }));
  let gets = 0;
  const posted: Record<string, unknown>[] = [];
  let posts = 0;
  runInNewContext(script, {
    document: { getElementById: byId, createElement: () => control() },
    Option: function (text: string, value: string) { return { text, value }; },
    setInterval: () => 1, clearInterval() {}, window: { addEventListener() {} },
    fetch: async (url: string, init: { method: string; body?: string }) => {
      assert.equal(url, '/plugins/qq/config');
      if (init.method === 'GET') {
        gets++;
        return { ok: true, status: 200, json: async () => ({ config, revision, models: [], status: { state: config.enabled ? 'online' : 'disabled' } }) };
      }
      posts++;
      if (posts === 1) {
        // 另一页，或还在进行中的那笔连接，先保存了一次：版本号已经变了。
        revision = 'rev-2';
        config = publicConfig(parseConfig({ ...config, enabled: true, accountId: '100001' }));
        return { ok: false, status: 409, json: async () => ({ error: '配置已被其他页面更新，请刷新后重试。', code: 'conflict' }) };
      }
      const payload = JSON.parse(init.body!);
      assert.equal(payload.revision, 'rev-2');
      posted.push(payload);
      config = publicConfig(parseConfig(payload.config)); revision = 'rev-3';
      return { ok: true, status: 200, json: async () => ({ config, revision, models: [], status: { state: 'disabled' } }) };
    },
  });
  await setImmediate();
  assert.equal(byId('enabled').checked, true);
  assert.equal(byId('accountId').value, '');
  byId('enabled').checked = false;
  await byId('form').onsubmit!({ preventDefault() {} });
  assert.equal(gets, 2);
  assert.equal(posted.length, 0, '不会拿新版本号偷偷重发旧表单');
  assert.equal(byId('enabled').checked, true, '冲突后表单回到服务器上的真实设置');
  assert.equal(byId('accountId').value, '100001');
  assert.match(String(byId('notice').textContent), /配置已被其他页面更新/);
  assert.match(String(byId('notice').textContent), /已重新读取最新设置（已连接）/);
  assert.match(String(byId('notice').textContent), /刚才的修改没有保存/);
  byId('enabled').checked = false;
  await byId('form').onsubmit!({ preventDefault() {} });
  assert.equal(posted.length, 1);
  assert.equal((posted[0].config as { enabled?: boolean }).enabled, false);
  assert.equal(byId('notice').textContent, '设置已保存。');
});
