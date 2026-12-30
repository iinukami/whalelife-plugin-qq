/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import WebSocket from 'ws';
import { randomUUID } from 'node:crypto';
import { object, account, QQError, type Config } from './config.ts';

import { EVENT_LIMIT, privateSender } from './messages.ts';

const ACTION_FRAME_LIMIT = 36 * 1024 * 1024;
// One 25 MiB image can appear twice as Base64 in message and raw_message.
const MAX_FRAME_BYTES = 2 * ACTION_FRAME_LIMIT;
type Inbound = { event: Record<string, unknown>; bytes: number };
type ExternalHealth = {
  ready: boolean; checking: boolean; revision: number; heartbeat?: boolean; failures: number;
  unsupported: boolean; renew: boolean; recheckIdentity: boolean; incoming: Inbound[];
};
function accountOnline(status: unknown): boolean | undefined {
  const { online, good } = object(status);
  if (online === false || good === false) return false;
  return online === true ? true : undefined;
}
type Pending = { resolve(value: unknown): void; reject(error: Error): void; dispose(): void; plainText: boolean; statusProbe: boolean };
const desktopUnavailable = '桌面 QQ 接入不可用（账号离线或身份校验未通过），正在等待同账号恢复并重新核验。';
const externalUnavailable = '外部协议端报告 QQ 离线，正在等待同账号重新登录。';
function platformError(value: Record<string, unknown>, mode: Config['connectionMode'], plainText: boolean) {
  const code = Number.isSafeInteger(value.retcode) ? `（错误码 ${value.retcode}）` : '';
  // Only our fixed diagnostic codes are reflected. Arbitrary protocol messages
  // can contain message text, URLs, credentials or native stack traces.
  const offline = [value.message, value.wording].includes('selected_account_offline');
  const detail = offline ? (mode === 'external' ? externalUnavailable : desktopUnavailable) : '协议端报告操作失败。';
  return new QQError(value.status === 'failed' ? 'platform_failed' : 'uncertain',
    value.status === 'failed' ? detail + code : '协议端未确认完成，结果不确定，请核对，勿重复发送。' + code,
    // In the bundled native plain-text path this exact guard throws before sendMsg.
    // Do not generalize to media, external protocols or arbitrary failed envelopes.
    mode === 'attach' && plainText && value.status === 'failed' && value.retcode === 1200 && offline);
}
export interface LinkState { state: 'disconnected' | 'connecting' | 'online' | 'stopped'; error?: string; }
export class OneBot {
  private socket?: WebSocket;
  private timer?: ReturnType<typeof setTimeout>;
  private ping?: ReturnType<typeof setInterval>;
  private pending = new Map<string, Pending>();
  private attempt = 0;
  private online = false;
  private stopped = false;
  // Keep an explicit offline observation across socket reconnects. Some
  // adapters return the cached user_id even while waiting for a new login.
  private externalOffline = false;
  private externalStatusSeen = false;
  private checkingDesktop = false;
  private signal: AbortSignal;
  private config: Config;
  private onEvent: (event: Record<string, unknown>, wireBytes: number) => void;
  private onState: (state: LinkState) => void;
  constructor(config: Config, signal: AbortSignal, onEvent: (event: Record<string, unknown>, wireBytes: number) => void, onState: (state: LinkState) => void) {
    this.config = config; this.signal = signal; this.onEvent = onEvent; this.onState = onState;
    signal.addEventListener('abort', this.stop, { once: true });
  }
  start() { if (this.signal.aborted) this.stop(); else this.connect(); }
  private connect() {
    if (this.stopped || this.signal.aborted) return;
    this.onState({ state: 'connecting' });
    const ws = new WebSocket(this.config.wsUrl, {
      headers: this.config.accessToken ? { Authorization: `Bearer ${this.config.accessToken}` } : {},
      handshakeTimeout: this.config.requestTimeoutMs, maxPayload: MAX_FRAME_BYTES,
      followRedirects: false, perMessageDeflate: false,
    });
    this.socket = ws;
    const external: ExternalHealth | undefined = this.config.connectionMode === 'external'
      ? { ready: false, checking: false, revision: 0, failures: 0, unsupported: false, renew: false, recheckIdentity: false, incoming: [] } : undefined;
    ws.on('error', () => { /* close drives bounded reconnect; never log URLs or tokens */ });
    ws.on('message', bytes => {
      if (this.socket !== ws || this.stopped) return;
      const message = bytes.toString();
      const wireBytes = Buffer.isBuffer(bytes) ? bytes.length : Buffer.byteLength(message);
      let value: Record<string, unknown>;
      try { value = object(JSON.parse(message)); } catch { return; }
      const heartbeat = wireBytes <= EVENT_LIMIT && value.post_type === 'meta_event' && value.meta_event_type === 'heartbeat';
      const incoming = value.post_type === 'message' ||
        (value.post_type === 'notice' && value.notice_type === 'notify' && value.sub_type === 'poke' && value.group_id);
      if (typeof value.echo === 'string' && this.pending.has(value.echo)) {
        const call = this.pending.get(value.echo)!;
        this.pending.delete(value.echo); call.dispose();
        if (wireBytes > ACTION_FRAME_LIMIT) call.reject(new QQError('size', '协议端回执超过大小限制。'));
        else if (value.status === 'ok' && value.retcode === 0) call.resolve(value.data);
        else if (call.statusProbe && value.status === 'failed' && value.retcode === 1404)
          call.reject(new QQError('unsupported_status', '外部协议端未实现账号状态查询。'));
        else {
          if (this.config.connectionMode === 'attach' && [value.message, value.wording].includes('selected_account_offline')) {
            this.online = false; this.onState({ state: 'disconnected', error: desktopUnavailable });
          } else if (external && [value.message, value.wording].includes('selected_account_offline')) {
            this.externalSignal(ws, external, false);
          }
          call.reject(platformError(value, this.config.connectionMode, call.plainText));
        }
      } else if (external && (heartbeat || incoming) && value.self_id != null && String(value.self_id) !== this.config.accountId) {
        try { account(value.self_id); } catch { return; }
        if (!external.recheckIdentity) {
          external.recheckIdentity = true; external.revision++;
          this.online = false;
          this.onState({ state: 'disconnected', error: '协议端报告其他账号，正在重新核验登录身份。' });
          if (external.ready) void this.checkExternal(ws, external);
        }
      } else if (external && heartbeat) {
        const online = accountOnline(value.status);
        if (online !== undefined) this.externalSignal(ws, external, online);
      } else if (incoming && (wireBytes <= EVENT_LIMIT || privateSender(value, this.config) !== null)) {
        if (this.online) this.dispatch(value, wireBytes);
        else if (external?.ready && this.externalOffline && !this.externalStatusSeen &&
          value.post_type === 'message' && (value.message_type === 'private' || value.message_type === 'group') &&
          String(value.self_id) === this.config.accountId && external.incoming.length < 16 &&
          external.incoming.reduce((size, item) => size + item.bytes, wireBytes) <= MAX_FRAME_BYTES) {
          // A legacy peer may resume delivering before its next heartbeat.
          // Hold this small batch only until the same login has been verified.
          if (!external.incoming.length) external.revision++;
          external.incoming.push({ event: value, bytes: wireBytes });
          void this.checkExternal(ws, external);
        }
      }
    });
    ws.once('open', () => { void this.authenticate(ws, external).catch(() => { if (this.socket === ws) ws.terminate(); }); });
    ws.once('close', () => {
      if (this.socket !== ws) return;
      this.online = false; this.socket = undefined;
      if (this.ping) clearInterval(this.ping);
      this.ping = undefined;
      this.rejectPending(new QQError('disconnected', '连接已断开；已提交操作的结果可能不确定。'));
      if (this.stopped || this.signal.aborted) return;
      this.onState({ state: 'disconnected', error: '协议端未连接，正在等待重连。' });
      const delay = Math.min(this.config.reconnectMaxMs, 1000 * 2 ** Math.min(this.attempt++, 7));
      this.timer = setTimeout(() => { this.timer = undefined; this.connect(); }, delay);
      this.timer.unref();
    });
  }
  private dispatch(event: Record<string, unknown>, bytes: number) {
    try { this.onEvent(event, bytes); } catch { /* callback boundary */ }
  }
  private async verifyAccount(ws: WebSocket) {
    const login = await this.request('get_login_info', {}, this.signal, true);
    if (this.socket !== ws || this.stopped) return false;
    if (account(login.user_id) !== this.config.accountId) {
      this.stop(); this.onState({ state: 'stopped', error: '登录账号与配置不符，已停止连接。' }); return false;
    }
    return true;
  }
  private async authenticate(ws: WebSocket, external?: ExternalHealth) {
    if (!await this.verifyAccount(ws)) return;
    if (external) {
      external.ready = true;
      await this.checkExternal(ws, external, true);
    } else {
      this.attempt = 0;
      if (this.config.connectionMode === 'attach') await this.checkDesktop(ws);
      else { this.online = true; this.onState({ state: 'online' }); }
    }
    if (this.socket !== ws || this.stopped || this.signal.aborted) return;
    let pong = true;
    ws.on('pong', () => { pong = true; });
    this.ping = setInterval(() => {
      if (!pong) { ws.terminate(); return; }
      pong = false; if (ws.readyState === WebSocket.OPEN) ws.ping();
      if (this.config.connectionMode === 'attach') void this.checkDesktop(ws);
      if (external) void this.checkExternal(ws, external);
    }, 15000);
    this.ping.unref();
  }
  private externalSignal(ws: WebSocket, health: ExternalHealth, online: boolean) {
    if (!online || this.online || health.heartbeat !== true) health.revision++;
    health.heartbeat = online;
    if (online) {
      if (!this.online && health.ready) void this.checkExternal(ws, health);
    } else {
      // The adapter can replace the QQ core while this WS still handles
      // requests. Renew its event subscription once the account returns.
      health.renew = true;
      health.incoming.length = 0;
      this.externalOffline = true;
      this.online = false;
      this.onState({ state: 'disconnected', error: externalUnavailable });
    }
  }
  private async checkExternal(ws: WebSocket, health: ExternalHealth, initial = false) {
    if (health.checking || this.socket !== ws || this.stopped) return;
    health.checking = true;
    const revision = health.revision;
    const current = () => this.socket === ws && !this.stopped && health.revision === revision;
    try {
      // get_status is optional on older peers. A silent optional action must
      // not occupy the entire polling interval or block the legacy handshake.
      let identityVerified = initial;
      if (health.recheckIdentity) {
        if (!await this.verifyAccount(ws) || !current()) return;
        health.recheckIdentity = false;
        identityVerified = true;
      }
      let status: boolean | undefined;
      const verifyingHeartbeat = !initial && !this.online && health.heartbeat === true;
      if (!verifyingHeartbeat && !health.unsupported) {
        try {
          status = accountOnline(await this.request('get_status', {}, this.signal, true, Math.min(5000, this.config.requestTimeoutMs)));
        } catch (error) {
          if (current() && error instanceof QQError && error.code === 'unsupported_status') {
            health.unsupported = true; this.externalStatusSeen = false;
          }
        }
      }
      if (!current()) return;
      if (status !== undefined) this.externalStatusSeen = true;
      if (status === false) {
        health.failures = 0;
        this.externalSignal(ws, health, false);
        return;
      }
      // A heartbeat can confirm availability on implementations without a
      // usable get_status. good:true alone cannot clear a known outage.
      const liveInput = health.incoming.length > 0 && !this.externalStatusSeen;
      const positive = status === true || health.heartbeat === true || liveInput;
      if (!identityVerified || this.externalOffline) {
        if (!await this.verifyAccount(ws) || !current()) return;
      }
      if (!positive && this.externalStatusSeen) {
        // A formerly responsive status API stopped answering. Reopen the WS
        // after two failed probes to renew the event subscription.
        this.online = false;
        this.onState({ state: 'disconnected', error: '无法核实外部 QQ 在线状态，正在重新检查。' });
        if (++health.failures >= 2) ws.terminate();
        return;
      }
      health.failures = 0;
      if (positive) {
        this.externalOffline = false;
        if (health.renew && !liveInput) { ws.terminate(); return; }
        health.renew = false;
      }
      if (!this.externalOffline) {
        health.heartbeat = undefined;
        this.attempt = 0;
        if (!this.online) { this.online = true; this.onState({ state: 'online' }); }
        for (const item of health.incoming.splice(0)) this.dispatch(item.event, item.bytes);
      } else this.onState({ state: 'disconnected', error: externalUnavailable });
    } catch (error) {
      // No valid identity response, even if the peer still answers WS pings.
      if (current() && !(error instanceof QQError && error.code === 'busy')) ws.terminate();
    } finally {
      health.checking = false;
      if (!current() && (health.recheckIdentity || (!this.online && (health.heartbeat === true || health.incoming.length > 0))) &&
        this.socket === ws && !this.stopped)
        void this.checkExternal(ws, health);
    }
  }
  private async checkDesktop(ws: WebSocket) {
    if (this.checkingDesktop || this.socket !== ws || this.stopped) return;
    this.checkingDesktop = true;
    try {
      // get_status/get_login_info use cached NapCat data. This read-only action
      // actually crosses our native session guard; never retry an external send.
      await this.request('get_friend_list', {}, this.signal, true);
      if (this.socket === ws && !this.stopped && !this.signal.aborted) {
        this.online = true; this.onState({ state: 'online' });
      }
    } catch (e) {
      if (this.socket === ws && !this.stopped && !this.signal.aborted) {
        this.online = false;
        this.onState({ state: 'disconnected', error: e instanceof QQError ? e.message : '桌面 QQ 接入核验未完成。' });
      }
    } finally { this.checkingDesktop = false; }
  }
  request(action: 'get_friend_list' | 'get_group_list' | 'get_group_member_list', params: Record<string, unknown>, signal: AbortSignal): Promise<unknown[]>;
  request(action: string, params: Record<string, unknown>, signal: AbortSignal, handshake?: boolean, timeoutMs?: number): Promise<Record<string, unknown>>;
  request(action: string, params: Record<string, unknown>, signal: AbortSignal, handshake = false, timeoutMs = this.config.requestTimeoutMs): Promise<Record<string, unknown> | unknown[]> {
    if (signal.aborted || this.signal.aborted) throw new QQError('cancelled', '操作在提交前已取消。', true);
    const ws = this.socket;
    if (this.stopped || !ws || ws.readyState !== WebSocket.OPEN || (!this.online && !handshake))
      return Promise.reject(new QQError('offline', 'QQ 协议端尚未连接。', true));
    if (this.pending.size >= 64) return Promise.reject(new QQError('busy', '请求过多，请稍后重试。', true));
    const echo = randomUUID();
    return new Promise((resolve, reject) => {
      const done = (error: Error) => {
        const call = this.pending.get(echo); if (!call) return;
        this.pending.delete(echo); call.dispose(); reject(error);
      };
      const abort = () => done(new QQError('cancelled', '操作已取消，已提交的外部动作需核对。'));
      const timer = setTimeout(() => done(new QQError('timeout', '协议端响应超时，结果可能不确定。')), timeoutMs);
      timer.unref();
      this.pending.set(echo, { statusProbe: action === 'get_status' && handshake, plainText: action === 'send_private_msg' && params.auto_escape === true && Array.isArray(params.message) &&
          params.message.length > 0 && params.message.every(p => object(p).type === 'text'),
        resolve: value => {
          if (action === 'get_group_list' || action === 'get_group_member_list') {
            if (Array.isArray(value)) resolve(value);
            else reject(new QQError('group_response', '群查询回执格式无效。'));
          } else resolve(action === 'get_friend_list' ? (Array.isArray(value) ? value : []) : object(value));
        },
        reject, dispose: () => { clearTimeout(timer); signal.removeEventListener('abort', abort); } });
      signal.addEventListener('abort', abort, { once: true });
      ws.send(JSON.stringify({ action, params, echo }), error => {
        if (error) done(new QQError('disconnected', '发送请求时连接中断，结果可能不确定。'));
      });
    });
  }
  private rejectPending(error: Error) {
    for (const call of this.pending.values()) { call.dispose(); call.reject(error); }
    this.pending.clear();
  }
  /** A send failed at the socket level: drop this socket so the close handler reconnects. */
  dropForReconnect() {
    if (this.stopped) return;
    this.online = false;
    const ws = this.socket;
    if (!ws) return;
    try { ws.terminate(); } catch { /* already closed */ }
  }
  stop = () => {
    if (this.stopped) return;
    this.stopped = true; this.online = false;
    this.signal.removeEventListener('abort', this.stop);
    if (this.timer) clearTimeout(this.timer);
    if (this.ping) clearInterval(this.ping);
    this.timer = undefined; this.ping = undefined;
    this.rejectPending(new QQError('cancelled', 'QQ 插件已停止。'));
    this.socket?.terminate(); this.socket = undefined;
    this.onState({ state: 'stopped' });
  };
}
