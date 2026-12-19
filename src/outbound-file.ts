/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { createHash } from 'node:crypto';
import { account, QQError, safeError } from './config.ts';
import type { QQRuntime } from './runtime.ts';

type FileInput = { name: string; base64: string; actionId: string };
type PrivateFile = FileInput & { userId: string; sessionId: string };
type GroupFile = FileInput & { groupId: string };
type Options = { signal?: AbortSignal };

// Only this service constructs the internal part. Raw sendMedia callers cannot supply
// a path or URL, override the OneBot payload, or skip the file-specific checks.
export class FileAttachment {
  readonly type = 'file';
  readonly id: string;
  readonly name: string;
  readonly base64: string;
  constructor(input: FileInput, maxBytes: number) {
    const { name, base64, actionId } = input;
    if (typeof actionId !== 'string' || !actionId.trim() || actionId.length > 128 || /[\u0000-\u001f\u007f]/.test(actionId))
      throw new QQError('input', '发送文件需要稳定的动作 ID。');
    if (typeof name !== 'string' || !name || name !== name.trim() || name.endsWith('.') || Buffer.byteLength(name) > 255 ||
        /[<>:"/\\|?*\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(name) ||
        /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(name))
      throw new QQError('file_name', '请提供有效文件名，不能含路径、保留名称或控制字符，最长 255 个 UTF-8 字节。');
    if (typeof base64 !== 'string' || !base64 || base64.length > 4 * Math.ceil(maxBytes / 3))
      throw new QQError('file_size', '文件为空或超过 QQ 媒体大小限制。');
    const bytes = Buffer.from(base64, 'base64');
    if (!bytes.length || bytes.length > maxBytes || bytes.toString('base64') !== base64)
      throw new QQError('file_data', '文件超过大小限制或不是完整的标准 Base64。');
    this.id = createHash('sha256').update(bytes).digest('hex');
    this.name = name;
    this.base64 = base64;
  }
  segment() { return { type: 'file', data: { file: 'base64://' + this.base64, name: this.name } }; }
}

const rejected = (error: unknown) => ({
  status: 'not_submitted' as const, confirmed: false, retryAutomatically: false, error: safeError(error),
});

export function fileService(current: () => QQRuntime | undefined) {
  function prepare(input: PrivateFile | GroupFile, group: boolean, options?: Options) {
    const runtime = current();
    if (!runtime) throw new QQError('offline', 'QQ 连接尚未开启。');
    options?.signal?.throwIfAborted();
    const keys = group ? ['groupId'] : ['sessionId', 'userId'];
    if (!input || typeof input !== 'object' || Object.keys(input).some(k => !['name', 'base64', 'actionId', ...keys].includes(k)))
      throw new QQError('input', '文件参数无效，请只传目标、动作 ID、文件名及 Base64 内容。');
    const file = new FileAttachment(input, runtime.config.maxMediaBytes);
    return { runtime, file };
  }
  return {
    outboundFileApiVersion: '1.0.0',
    async sendFile(input: PrivateFile, options?: Options) {
      try {
        const { runtime, file } = prepare(input, false, options);
        const result = await runtime.sendMedia({
          userId: account(input.userId), sessionId: input.sessionId, actionId: input.actionId, parts: [file],
        }, { signal: options?.signal });
        const messageId = result.parts[0]?.messageId;
        if (result.confirmed && messageId)
          return { status: 'sent', confirmed: true, messageId, duplicate: result.duplicate, retryAutomatically: false };
        return { status: result.status === 'uncertain' ? 'uncertain' : 'not_submitted', confirmed: false,
          retryAutomatically: false, duplicate: result.duplicate, error: result.error ?? '文件未获确认，请核对原发送记录。' };
      } catch (error) { return rejected(error); }
    },
    async sendGroupFile(input: GroupFile, options?: Options) {
      try {
        const { runtime, file } = prepare(input, true, options);
        return await runtime.groups.sendMedia({
          groupId: account(input.groupId), actionId: input.actionId, parts: [file],
        }, { signal: options?.signal });
      } catch (error) { return rejected(error); }
    },
  };
}
