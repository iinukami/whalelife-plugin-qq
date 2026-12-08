import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocketServer, type WebSocket } from 'ws';
import { defaults, QQError } from '../src/config.ts';
import { OneBot, type LinkState } from '../src/onebot.ts';

type StatusReply = 'online' | 'offline' | 'unsupported' | 'empty' | 'hold' | 'failed';
const self = 100001;

async function until(condition: () => boolean, description: string) {
  for (let i = 0; i < 500; i++) {
    if (condition()) return;
    await sleep(10);
  }
  assert.fail(description);
}

async function external(t: TestContext, status: StatusReply = 'online', account: number | null = self, holdLogin = false) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const controller = new AbortController();
  const calls: string[] = [], states: LinkState[] = [], events: string[] = [];
  const peer = { status, account, holdSend: false, holdLogin, connections: 0, closed: 0, pings: 0, subscribedFrom: 1 };
  const onlineStatusReplies: number[] = [], failedStatusReplies: number[] = [], eventIds: number[] = [];
  let socket: WebSocket, nextId = 60;
  let releaseStatus: ((online: boolean) => void) | undefined, releaseLogin: (() => void) | undefined;
  t.after(async () => {
    controller.abort();
    for (const client of server.clients) client.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  await once(server, 'listening');
  server.on('connection', client => {
    socket = client;
    const connection = ++peer.connections;
    client.on('ping', () => { peer.pings++; }); // ws replies with pong automatically.
    client.once('close', () => { peer.closed++; });
    client.on('message', bytes => {
      const { action, echo } = JSON.parse(bytes.toString());
      calls.push(action);
      const reply = (data: unknown, retcode = 0) => {
        if (client.readyState === client.OPEN)
          client.send(JSON.stringify({ echo, data, retcode, status: retcode ? 'failed' : 'ok' }));
      };
      if (action === 'get_login_info') {
        if (peer.holdLogin) releaseLogin = () => reply({ user_id: peer.account });
        else reply({ user_id: peer.account });
        return;
      }
      if (action === 'get_status') {
        switch (peer.status) {
          case 'online': onlineStatusReplies.push(connection); return reply({ online: true, good: true });
          case 'offline': return reply({ online: false, good: true });
          case 'unsupported': return reply(null, 1404);
          case 'empty': return reply({});
          case 'failed': failedStatusReplies.push(connection); return reply(null, 1200);
          case 'hold': releaseStatus = online => reply({ online, good: true }); return;
        }
      }
      if (action === 'send_private_msg') {
        if (!peer.holdSend) reply({ message_id: 12345 });
        return;
      }
      reply(null, 1404);
    });
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const bot = new OneBot({ ...defaults, connectionMode: 'external', accountId: String(self), allowedUsers: ['100002'],
    wsUrl: `ws://127.0.0.1:${address.port}/`, requestTimeoutMs: 1000, reconnectMaxMs: 1000 },
  controller.signal, event => { events.push(String(event.message_type)); eventIds.push(Number(event.message_id)); }, state => states.push(state));
  bot.start();
  return {
    peer, calls, states, events, bot, controller, onlineStatusReplies, failedStatusReplies, eventIds,
    state: () => states.at(-1)?.state,
    count: (action: string) => calls.filter(value => value === action).length,
    heartbeat: (status: boolean | { online?: boolean; good?: boolean }, selfId = self) => socket.send(JSON.stringify({
      post_type: 'meta_event', meta_event_type: 'heartbeat', self_id: selfId,
      status: typeof status === 'boolean' ? { online: status, good: true } : status,
    })),
    event: (message_type: 'private' | 'group', selfId = self) => {
      if (peer.connections < peer.subscribedFrom) return;
      socket.send(JSON.stringify({
        post_type: 'message', self_id: selfId, user_id: 100002, message_id: nextId++, message: 'fixture', message_type,
        sub_type: message_type === 'private' ? 'friend' : 'normal', group_id: message_type === 'group' ? 100003 : undefined,
      }));
    },
    send: () => bot.request('send_private_msg', { user_id: 100002, message: 'fixture' }, controller.signal),
    close: () => socket.terminate(),
    pendingStatus: () => !!releaseStatus,
    releaseStatus: (online = true) => { assert.ok(releaseStatus); releaseStatus(online); releaseStatus = undefined; },
    pendingLogin: () => !!releaseLogin,
    releaseLogin: () => { assert.ok(releaseLogin); peer.holdLogin = false; releaseLogin(); releaseLogin = undefined; },
    async tick() { t.mock.timers.tick(15000); await sleep(30); },
  };
}

test('external status beats cached identity; restores private and group traffic across idle and heartbeat outages', async t => {
  const f = await external(t, 'offline', self, true);
  await until(f.pendingLogin, 'initial identity must not be established yet');
  f.heartbeat(true); f.releaseLogin();
  await until(() => f.state() === 'disconnected', 'get_status.online=false must close the account gate');
  assert.ok(f.calls.includes('get_login_info'));
  assert.ok(f.calls.includes('get_status'));
  assert.ok(!f.states.some(state => state.state === 'online'), 'a heartbeat before login cannot bypass the initial status query');
  await assert.rejects(f.send(), (e: unknown) => e instanceof QQError && e.notSent);
  for (const source of ['probe', 'heartbeat']) {
    f.peer.status = 'online';
    if (source === 'heartbeat') f.heartbeat(true);
    await f.tick();
    await until(() => f.state() === 'online', 'same-account login should recover without plugin reload');
    f.event('private'); f.event('group');
    const seen = source === 'probe' ? 2 : 4;
    await until(() => f.events.length === seen, 'new private and group messages must reach consumers');
    assert.equal((await f.send()).message_id, 12345);
    f.peer.status = 'offline';
    f.heartbeat(false);
    await until(() => f.state() === 'disconnected', 'offline heartbeat must apply before the next tick');
    f.event('private'); f.event('group');
    await assert.rejects(f.send(), (e: unknown) => e instanceof QQError && e.notSent);
    await f.tick();
    assert.equal(f.events.length, seen);
    assert.equal(f.state(), 'disconnected');
  }
  assert.deepEqual(f.events, ['private', 'group', 'private', 'group']);
  assert.equal(f.count('send_private_msg'), 2);
});

test('recovery checks the configured identity before reopening either direction', async t => {
  const f = await external(t);
  await until(() => f.state() === 'online', 'initial account should connect');
  f.peer.status = 'offline'; f.heartbeat(false);
  await until(() => f.state() === 'disconnected', 'account should go offline');
  f.peer.account = 100099; f.peer.status = 'online'; f.heartbeat(true);
  await f.tick();
  await until(() => f.state() === 'stopped', 'a valid different login must stop the connection');
  assert.match(f.states.at(-1)?.error ?? '', /账号/);
  await assert.rejects(f.send());
  assert.equal(f.count('send_private_msg'), 0);
});

test('restores a stale event subscription once when the QQ core recovers behind the same WS service', async t => {
  const f = await external(t);
  await until(() => f.state() === 'online', 'initial subscription must be ready');
  assert.equal((await f.send()).message_id, 12345);
  const original = f.peer.connections;
  f.peer.subscribedFrom = original + 1;
  f.peer.status = 'offline'; f.heartbeat(false);
  await until(() => f.state() === 'disconnected', 'old socket still delivers account-state changes');
  f.event('private'); assert.deepEqual(f.events, []);
  f.onlineStatusReplies.length = 0;
  f.peer.status = 'online'; await f.tick();
  await until(() => f.onlineStatusReplies.includes(original), 'old socket must still answer a read-only query');
  await until(() => f.peer.connections > original && f.state() === 'online', 'a new socket should subscribe to new QQ events');
  f.event('private'); f.event('group');
  await until(() => f.events.length === 2, 'a fresh subscription must deliver new events');
  for (let i = 0; i < 3; i++) { f.heartbeat(true); await f.tick(); }
  assert.equal(f.peer.connections, original + 1, 'one outage should cause only one resubscription');
  assert.equal(f.count('send_private_msg'), 1, 'recovering a subscription must not send an old action again');
  assert.deepEqual(f.events, ['private', 'group']);
});

test('external probes cannot overwrite a newer offline heartbeat with stale or inconclusive results', async t => {
  const f = await external(t);
  await until(() => f.state() === 'online', 'initial account should connect');
  f.peer.status = 'hold'; await f.tick();
  await until(f.pendingStatus, 'a status probe should be in flight');
  f.heartbeat(false);
  await until(() => f.state() === 'disconnected', 'heartbeat should take precedence');
  f.peer.status = 'failed'; f.releaseStatus(); await sleep(30);
  assert.equal(f.state(), 'disconnected');
  await f.tick();
  await assert.rejects(f.send());
  f.peer.status = 'online'; f.heartbeat(true); await f.tick();
  await until(() => f.state() === 'online', 'a fresh positive observation should permit recovery');
  f.peer.status = 'hold'; await f.tick();
  await until(f.pendingStatus, 'a fresh status request should be pending');
  f.controller.abort(); f.releaseStatus(); await f.tick();
  const calls = f.calls.length, connections = f.peer.connections;
  await f.tick(); await sleep(1100);
  assert.equal(f.calls.length, calls);
  assert.equal(f.peer.connections, connections);
  assert.equal(f.state(), 'stopped');
});

test('an online heartbeat received after a poll starts wins over its delayed offline result', async t => {
  const f = await external(t);
  await until(() => f.state() === 'online', 'initial account should connect');
  f.peer.status = 'hold'; await f.tick(); await until(f.pendingStatus, 'status probe must be pending');
  const stateCount = f.states.length;
  f.peer.status = 'online'; f.heartbeat(true); f.releaseStatus(false);
  f.event('private'); await until(() => f.events.length === 1, 'delayed result must not block subsequent traffic');
  assert.equal((await f.send()).message_id, 12345);
  assert.ok(!f.states.slice(stateCount).some(state => state.state === 'disconnected'));
  assert.equal(f.peer.connections, 1);
});

for (const unavailable of ['unsupported', 'empty', 'hold'] as const) {
  test(`external peer with ${unavailable} optional get_status response retains basic service`, async t => {
    const f = await external(t, unavailable);
    await until(() => f.state() === 'online', 'identity-only compatible OneBot peer must connect');
    await f.tick();
    await until(() => f.count('get_status') > 0, 'optional status capability should be checked');
    if (unavailable === 'hold') await sleep(1200);
    assert.equal((await f.send()).message_id, 12345);
    assert.equal(f.count('send_private_msg'), 1);
  });
}

test('heartbeat-only peers retain an explicit offline state despite successful cached login queries', async t => {
  const f = await external(t, 'unsupported');
  await until(() => f.state() === 'online', 'legacy peer should connect');
  f.heartbeat(false);
  await until(() => f.state() === 'disconnected', 'legacy peer explicitly went offline');
  await f.tick(); await f.tick();
  assert.equal(f.state(), 'disconnected');
  await assert.rejects(f.send(), (e: unknown) => e instanceof QQError && e.notSent);
  f.heartbeat(true); await f.tick();
  await until(() => f.state() === 'online', 'new positive heartbeat should permit identity-checked recovery');
  assert.equal((await f.send()).message_id, 12345);
});

test('a legacy peer can recover via two genuine incoming messages when its online heartbeat was missed', async t => {
  const f = await external(t, 'unsupported');
  await until(() => f.state() === 'online', 'legacy peer should connect');
  f.heartbeat(false); await until(() => f.state() === 'disconnected', 'offline heartbeat must close the gate');
  f.peer.holdLogin = true; f.event('private'); f.event('private');
  await until(f.pendingLogin, 'new messages must request a fresh verification of the sender account');
  assert.deepEqual(f.events, [], 'no unverified traffic can reach consumers');
  await assert.rejects(f.send(), (e: unknown) => e instanceof QQError && e.notSent);
  f.releaseLogin();
  await until(() => f.state() === 'online' && f.events.length >= 2, 'both messages must survive account revalidation');
  await f.tick();
  assert.deepEqual(f.eventIds, [60, 61], 'arrival order and individual deliveries must be preserved');
  assert.equal((await f.send()).message_id, 12345);
});

test('known status API failure then timeout renews a socket which still answers pings and identity queries', async t => {
  const f = await external(t);
  await until(() => f.state() === 'online', 'initial status must indicate online');
  await f.send();
  const before = f.count('get_login_info');
  f.peer.status = 'failed'; await f.tick();
  await until(() => f.state() === 'disconnected', 'failure of a supported probe must suspend traffic');
  assert.equal(f.peer.closed, 0, 'one failed probe should leave time for recovery');
  f.peer.status = 'hold'; await f.tick();
  await until(f.pendingStatus, 'next status request should be unanswered');
  await until(() => f.peer.closed === 1, 'two inconclusive checks should retire the stuck socket');
  assert.ok(f.peer.pings >= 2, 'the old websocket transport continued to respond');
  assert.ok(f.count('get_login_info') > before, 'cached identity was still available');
  assert.equal(f.peer.connections, 1, 'reconnect should be scheduled with backoff');
  f.peer.status = 'failed';
  await until(() => f.failedStatusReplies.includes(2), 'new connection must probe the previously supported status API');
  await sleep(30);
  await assert.rejects(f.send(), (e: unknown) => e instanceof QQError && e.notSent);
  assert.notEqual(f.state(), 'online', 'a new socket cannot turn a persistent 1200 response into verified health');
  f.peer.status = 'online'; await f.tick();
  await until(() => f.peer.connections >= 2 && f.state() === 'online', 'new connection should recover');
  f.event('private'); await until(() => f.events.length === 1, 'new socket must receive messages');
  assert.equal(f.count('send_private_msg'), 1);
  assert.equal((await f.send()).message_id, 12345);
});

test('only this account can change heartbeat health and good alone cannot restore it', async t => {
  const f = await external(t, 'unsupported');
  await until(() => f.state() === 'online', 'legacy peer should connect');
  f.peer.holdLogin = true; f.heartbeat(false, 100099);
  await until(f.pendingLogin, 'foreign heartbeat should trigger an identity check');
  await assert.rejects(f.send(), (e: unknown) => e instanceof QQError && e.notSent);
  f.releaseLogin();
  await until(() => f.state() === 'online', 'false alarm with a verified configured identity should recover');
  f.event('private');
  await until(() => f.events.length === 1, 'another account going offline must not block this account');
  f.heartbeat({ good: false });
  await until(() => f.state() === 'disconnected', 'own bad health should suspend traffic');
  f.heartbeat(true, 100099); f.heartbeat({ good: true });
  await f.tick(); await sleep(1100);
  assert.equal(f.state(), 'disconnected');
  assert.equal(f.peer.connections, 1, 'foreign online and own good flags must not trigger resubscription');
  await assert.rejects(f.send(), (e: unknown) => e instanceof QQError && e.notSent);
  f.heartbeat(true); await f.tick();
  await until(() => f.state() === 'online', 'own explicit online should permit recovery');
  assert.equal((await f.send()).message_id, 12345);
});

for (const firstEvent of ['heartbeat', 'private', 'group'] as const) {
  test(`foreign ${firstEvent} as the first sign of an account switch blocks delivery and outgoing sends`, async t => {
    const f = await external(t);
    await until(() => f.state() === 'online', 'initial account should connect');
    f.peer.account = 100099; f.peer.holdLogin = true;
    if (firstEvent === 'heartbeat') f.heartbeat(true, 100099);
    else f.event(firstEvent, 100099);
    await until(f.pendingLogin, 'foreign identity should be rechecked before the next timed probe');
    assert.deepEqual(f.events, []);
    await assert.rejects(f.send(), (e: unknown) => e instanceof QQError && e.notSent);
    assert.equal(f.count('send_private_msg'), 0);
    f.releaseLogin();
    await until(() => f.state() === 'stopped', 'a confirmed switch must stop both channels');
    await f.tick(); await assert.rejects(f.send());
    assert.equal(f.count('send_private_msg'), 0);
    assert.deepEqual(f.events, []);
    assert.equal(f.peer.connections, 1);
  });
}

test('empty initial login and a later socket loss recover without repeating uncertain business actions', async t => {
  const f = await external(t, 'online', null);
  await until(() => f.count('get_login_info') > 0, 'login should be queried');
  assert.ok(!f.states.some(s => s.state === 'online'));
  f.peer.account = self; await f.tick();
  await until(() => f.state() === 'online', 'empty initial account must remain retryable');
  await f.send();
  f.peer.holdSend = true;
  const rejected = assert.rejects(f.send(), (e: unknown) => e instanceof QQError && !e.notSent);
  await until(() => f.count('send_private_msg') === 2, 'the second submission should reach the server');
  const previous = f.peer.connections;
  f.close(); await rejected;
  await until(() => f.peer.connections > previous && f.state() === 'online', 'a dropped websocket should reconnect');
  await f.tick();
  assert.equal(f.count('send_private_msg'), 2);
  f.peer.holdSend = false; assert.equal((await f.send()).message_id, 12345);
  f.close();
  await until(() => f.state() === 'disconnected', 'socket close should start reconnect backoff');
  const beforeStop = f.peer.connections;
  f.bot.stop(); await sleep(1100);
  assert.equal(f.peer.connections, beforeStop);
  assert.equal(f.state(), 'stopped');
});
