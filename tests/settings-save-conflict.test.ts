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
  let gets = 0, failRead = false;
  let poll!: () => Promise<void>;
  const posted: Record<string, unknown>[] = [];
  const refresh = () => (byId('refresh').onclick as () => Promise<void>)();
  const submit = () => byId('form').onsubmit!({ preventDefault() {} });
  let posts = 0;
  runInNewContext(script, {
    document: { getElementById: byId, createElement: () => control() },
    Option: function (text: string, value: string) { return { text, value }; },
    setInterval: (fn: typeof poll) => { poll = fn; return 1; }, clearInterval() {}, window: { addEventListener() {} },
    fetch: async (url: string, init: { method: string; body?: string }) => {
      if (url === '/plugins/qq/status') return { ok: true, json: async () => ({ state: 'online' }) };
      assert.equal(url, '/plugins/qq/config');
      if (init.method === 'GET') {
        gets++;
        if (failRead) throw Error('读取失败');
        return { ok: true, status: 200, json: async () => ({ config, revision, models: [], status: { state: config.enabled ? 'online' : 'disabled' } }) };
      }
      posts++;
      if (posts === 3) {
        revision = 'rev-4';
        return { ok: false, status: 409, json: async () => ({ error: '最新设置已变更', code: 'conflict' }) };
      }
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
  assert.equal(byId('voiceOnlyReply').checked, false);
  assert.equal(byId('enabled').checked, true);
  assert.equal(byId('accountId').value, '');
  byId('enabled').checked = false;
  await Promise.all([submit(), submit(), refresh()]);
  assert.equal(posts, 1);
  assert.equal(gets, 2);
  assert.equal(posted.length, 0, '不会拿新版本号偷偷重发旧表单');
  assert.equal(byId('enabled').checked, true, '冲突后表单回到服务器上的真实设置');
  assert.equal(byId('accountId').value, '100001');
  assert.match(String(byId('notice').textContent), /配置已被其他页面更新/);
  assert.match(String(byId('notice').textContent), /已重新读取最新设置（已连接）/);
  assert.match(String(byId('notice').textContent), /刚才的修改没有保存/);
  byId('enabled').checked = false;
  byId('voiceOnlyReply').checked = true;
  await byId('form').onsubmit!({ preventDefault() {} });
  assert.equal(posted.length, 1);
  assert.equal((posted[0].config as { voiceOnlyReply?: boolean }).voiceOnlyReply, true);
  assert.equal(byId('voiceOnlyReply').checked, true);
  assert.equal((posted[0].config as { enabled?: boolean }).enabled, false);
  assert.equal(byId('notice').textContent, '设置已保存。');
  byId('allowedUsers').value = '200003';
  byId('accessToken').value = 'test-only';
  byId('clearToken').checked = true;
  await refresh();
  assert.equal(gets, 3);
  assert.equal(byId('discard').hidden, false);
  assert.equal(byId('allowedUsers').value, '200003');
  await submit();
  assert.equal(gets, 4);
  assert.equal(posts, 3);
  assert.match(String(byId('notice').textContent), /连接已关闭.*修改未保存.*保留原表单/);
  assert.equal(byId('allowedUsers').value, '200003');
  assert.equal(byId('accessToken').value, 'test-only');
  await poll();
  assert.match(String(byId('notice').textContent), /已连接.*保留原表单/);
  failRead = true;
  await (byId('discard').onclick as () => Promise<void>)();
  assert.equal(gets, 5);
  assert.equal(byId('allowedUsers').value, '200003');
  assert.equal(byId('accessToken').value, 'test-only');
  assert.equal(byId('form').inert, false);
  failRead = false;
  await (byId('discard').onclick as () => Promise<void>)();
  assert.equal(gets, 6);
  assert.equal(byId('allowedUsers').value, '200002');
  assert.equal(byId('accessToken').value, '');
  assert.equal(byId('clearToken').checked, false);
  assert.equal(byId('discard').hidden, true);
});

test('保存成功但回执迟到：再读一次当前设置，显示实际生效的开关和名单', async () => {
  type Control = { value: string; type: string; checked: boolean; onsubmit?: (event: { preventDefault(): void }) => Promise<void>; [key: string]: unknown };
  const control = (type = ''): Control => ({ value: '', type, checked: false, closest: () => ({ style: {} }),
    replaceChildren() {}, add() {}, removeAttribute() {} });
  const controls = new Map(html.filter(n => attr(n, 'id')).map(n => [attr(n, 'id')!, control(attr(n, 'type'))]));
  const byId = (id: string) => { const node = controls.get(id); assert.ok(node, id); return node; };
  let revision = 'rev-1';
  let config = publicConfig(parseConfig({ enabled: true, connectionMode: 'attach', accountId: '100001', allowedUsers: ['200002', '200003'] }));
  let staleOnNextGet = false, failRead = false;
  let poll!: () => Promise<void>;
  let posts = 0;
  runInNewContext(script, {
    document: { getElementById: byId, createElement: () => control() },
    Option: function (text: string, value: string) { return { text, value }; },
    setInterval: (fn: typeof poll) => { poll = fn; return 1; },
    clearInterval() {},
    window: { addEventListener() {} },
    fetch: async (url: string, init: { method: string; body?: string }) => {
      if (url === '/plugins/qq/status') return { ok: true, json: async () => ({ state: 'online' }) };
      assert.equal(url, '/plugins/qq/config');
      if (init.method === 'GET') {
        if (failRead) throw Error('offline');
        if (staleOnNextGet) {
          // 另一窗口在 A 的保存之后又保存了一次：当前配置已经是启用 + 新名单。
          staleOnNextGet = false;
          revision = 'rev-3';
          config = publicConfig(parseConfig({ ...config, enabled: true, allowedUsers: ['200002', '200004'] }));
        }
        return { ok: true, status: 200, json: async () => ({ config, revision, models: [], status: { state: config.enabled ? 'online' : 'disabled' } }) };
      }
      posts++;
      const payload = JSON.parse(init.body!);
      // A 的保存写盘成功，回执是这份「关闭」的配置；随后其他窗口又改过。
      config = publicConfig(parseConfig(payload.config));
      revision = 'rev-2';
      if (posts === 2) assert.equal(payload.revision, 'rev-3');
      staleOnNextGet = posts !== 2;
      return { ok: true, status: 200, json: async () => ({ config, revision, models: [], status: { state: 'disabled' } }) };
    },
  });
  await setImmediate();
  byId('enabled').checked = false;
  await byId('form').onsubmit!({ preventDefault() {} });
  assert.equal(posts, 1);
  // 页面最后显示的是实际生效的最新配置，而不是这份迟到的回执。
  assert.equal(byId('enabled').checked, true);
  assert.equal(byId('allowedUsers').value, '200002\n200004');
  assert.match(String(byId('notice').textContent), /其他窗口又更新了设置/);
  assert.match(String(byId('notice').textContent), /已显示当前生效的配置/);
  assert.equal(byId('discard').hidden, true);
  byId('allowedUsers').value = '200002\n200005';
  await byId('form').onsubmit!({ preventDefault() {} });
  assert.equal(byId('allowedUsers').value, '200002\n200005');
  assert.equal(byId('status').textContent, '已连接', '同版本也要使用重新读取的连接状态');
  failRead = true;
  byId('enabled').checked = false;
  await byId('form').onsubmit!({ preventDefault() {} });
  assert.equal(byId('form').inert, false);
  assert.match(String(byId('notice').textContent), /已保存.*读取最新设置失败/);
  assert.match(String(byId('status').textContent), /待确认/);
  failRead = false;
  byId('accessToken').value = 'draft';
  await poll();
  assert.equal(byId('accessToken').value, 'draft');
  byId('accessToken').value = '';
  await poll();
  assert.equal(byId('enabled').checked, true);
  assert.equal(byId('allowedUsers').value, '200002\n200004');
  assert.equal(posts, 3, '轮询只核对，不重发保存');
});

test('慢网下自动确认一次只等一个读取，后一次轮询不会把上一笔的 200 判成过期', async () => {
  type Control = { value: string; type: string; checked: boolean; onsubmit?: (event: { preventDefault(): void }) => Promise<void>; [key: string]: unknown };
  const control = (type = ''): Control => ({ value: '', type, checked: false, closest: () => ({ style: {} }),
    replaceChildren() {}, add() {}, removeAttribute() {} });
  const controls = new Map(html.filter(n => attr(n, 'id')).map(n => [attr(n, 'id')!, control(attr(n, 'type'))]));
  const byId = (id: string) => { const node = controls.get(id); assert.ok(node, id); return node; };
  let revision = 'rev-1';
  let config = publicConfig(parseConfig({ enabled: true, connectionMode: 'attach', accountId: '100001', allowedUsers: ['200002'] }));
  let failRead = false, gets = 0, posts = 0;
  let gate: Promise<void> | null = null, release: (() => void) | null = null;
  let poll!: () => Promise<void>;
  runInNewContext(script, {
    document: { getElementById: byId, createElement: () => control() },
    Option: function (text: string, value: string) { return { text, value }; },
    setInterval: (fn: typeof poll) => { poll = fn; return 1; }, clearInterval() {}, window: { addEventListener() {} },
    fetch: async (url: string, init: { method: string; body?: string }) => {
      if (url === '/plugins/qq/status') return { ok: true, json: async () => ({ state: 'online' }) };
      assert.equal(url, '/plugins/qq/config');
      if (init.method === 'GET') {
        gets++;
        if (failRead) throw Error('offline');
        if (gate) { const waiting = gate; gate = null; await waiting; }
        return { ok: true, status: 200, json: async () => ({ config, revision, models: [], status: { state: config.enabled ? 'online' : 'disabled' } }) };
      }
      posts++;
      const payload = JSON.parse(init.body!);
      config = publicConfig(parseConfig(payload.config));
      revision = 'rev-2';
      return { ok: true, status: 200, json: async () => ({ config, revision, models: [], status: { state: config.enabled ? 'online' : 'disabled' } }) };
    },
  });
  await setImmediate();
  assert.equal(gets, 1, '首次读取');
  // 保存成功、紧跟的读取失败 -> 状态停在「待确认」，等着轮询自动确认。
  failRead = true;
  byId('enabled').checked = false;
  await byId('form').onsubmit!({ preventDefault() {} });
  assert.equal(posts, 1);
  assert.equal(gets, 2);
  assert.match(String(byId('status').textContent), /待确认/);
  failRead = false;
  // 慢网：这次读取比 5 秒一次的轮询更久（复现里约 5.6 秒）。
  gate = new Promise<void>(resolve => { release = resolve; });
  const first = poll();
  await setImmediate();
  assert.equal(gets, 3, '第一笔确认读取已发出');
  await poll();
  await poll();
  assert.equal(gets, 3, '上一笔还没回来，不再发新的读取');
  release!();
  await first;
  assert.equal(byId('notice').textContent, '设置已保存。');
  assert.equal(byId('status').textContent, '连接已关闭');
  assert.equal(byId('enabled').checked, false);
  // 确认落定后，轮询回到普通状态读取。
  const before = gets;
  await poll();
  assert.equal(gets, before, '确认已完成，之后轮询只读状态');
});
