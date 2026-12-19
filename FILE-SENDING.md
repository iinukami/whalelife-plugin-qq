# WhaleLife QQ 文件发送接入指南

适用于官方 QQ 插件 **0.32.0 起**，服务名 `qq`，能力标记 `outboundFileApiVersion === '1.0.0'`。接入前请检查运行中的服务是否有此标记。

已经有 MP3、PDF 或 ZIP 的字节时，直接发送一个文件附件。QQ 保留文件名，不转码，也不会把 MP3 变成语音条。若需要气泡式语音播放，请继续用原有的 WAV 语音接口。

## 1. 声明可选依赖

把 `qq` 加入调用方 `plugin.yaml` 的 `optionalDepends`，保留原来的其他依赖。这样 QQ 停用时，调用方仍可继续生成文件或本地试听。

```yaml
optionalDepends: [qq]
```

## 2. 在调用方接入

在插件的 `apply(ctx)` 中调用一次 `const send = connectQQ(ctx)`。把下面的辅助函数放进插件源码。它在 QQ 重载后使用新连接，并把当前任务的取消信号传给 QQ。

```ts
import type { Context } from 'whalelife';

type Receipt = {
  status: 'sent' | 'not_submitted' | 'uncertain';
  confirmed: boolean;
  retryAutomatically: false;
  duplicate?: boolean;
  messageId?: string;
  error?: string;
};
type FileData = { name: string; base64: string; actionId: string };
type Friend = { userId: string; sessionId: string };
type Group = { groupId: string };
type QQ = {
  outboundFileApiVersion?: string;
  sendFile(input: Friend & FileData, options?: { signal?: AbortSignal }): Promise<Receipt>;
  sendGroupFile(input: Group & FileData, options?: { signal?: AbortSignal }): Promise<Receipt>;
};

export function connectQQ(ctx: Context) {
  let link: { service: QQ; signal: AbortSignal } | undefined;
  if (typeof ctx.optional === 'function') {
    const unsubscribe = ctx.optional<QQ>('qq', current => { link = current; });
    ctx.effect(() => unsubscribe);
  }

  return async function send(
    target: Friend | Group, name: string, bytes: Uint8Array,
    actionId: string, taskSignal?: AbortSignal,
  ): Promise<Receipt> {
    const active = link;
    if (!active || active.signal.aborted || taskSignal?.aborted ||
        active.service.outboundFileApiVersion !== '1.0.0') {
      return { status: 'not_submitted', confirmed: false, retryAutomatically: false,
        error: '任务已取消，或 QQ 文件服务不可用' };
    }
    if ('groupId' in target && ('userId' in target || 'sessionId' in target)) {
      return { status: 'not_submitted', confirmed: false, retryAutomatically: false,
        error: '请只指定一个目标，不能同时提供群号和私聊信息' };
    }
    const signal = taskSignal ? AbortSignal.any([active.signal, taskSignal]) : active.signal;
    const file = { name, actionId, base64: Buffer.from(bytes).toString('base64') };
    try {
      if ('groupId' in target) {
        return await active.service.sendGroupFile({ groupId: target.groupId, ...file }, { signal });
      }
      return await active.service.sendFile({
        userId: target.userId, sessionId: target.sessionId, ...file,
      }, { signal });
    } catch {
      return { status: 'uncertain', confirmed: false, retryAutomatically: false,
        error: '调用中断，请先核对 QQ 聊天记录' };
    }
  };
}
```

## 3. 选择一个目标发送

下例中的 `bytes` 为已经取得的文件字节，`jobId` 是调用方持久化的任务编号，`signal` 是任务取消信号。每次只执行用户选择的分支，目标取自可信的聊天上下文或已确认的配置。

**发给好友**

```ts
const receipt = await send({ userId, sessionId }, '作品.mp3', bytes, 'song:' + jobId, signal);
```

**发到群里**

```ts
const receipt = await send({ groupId }, '作品.mp3', bytes, 'song:' + jobId, signal);
```

| 直接调用的服务方法 | 目标参数 | 发送条件 |
| --- | --- | --- |
| `qq.sendFile(input, { signal })` | `userId` 为好友 QQ 号字符串，`sessionId` 为当前任务所属的 WhaleLife 会话 ID | QQ 插件已开启完全执行权限，好友在白名单中，不能发给自己。会话必须存在，勿用 QQ 号代替会话 ID |
| `qq.sendGroupFile(input, { signal })` | `groupId` 为群号字符串 | 群聊插件已为当前账号注册接收器，并通过 `allowsGroup` 授权此群。调用方无需注册或接管群接收器 |

两种方法均要求 QQ 在线。群文件不写入私聊记忆。调用方仍需按自身权限获得用户的发送授权。任务来自模型时，避免让模型直接指定任意本机文件或未经确认的收件人。

| 共同参数 | 约定 |
| --- | --- |
| `name` | 文件名，建议带扩展名，最长 255 个 UTF-8 字节。不含目录、控制字符、Windows 保留名或非法字符。不要有首尾空白或末尾句点 |
| `base64` | 文件字节的标准 Base64，保留填充。不带换行、`base64://` 或 `data:` 前缀。不可传路径或网址。文件不能为空 |
| `actionId` | 每个发送动作一个稳定的非空字符串，最长 128 个 UTF-16 单元，不能含控制字符。建议带插件前缀。同一动作不要换 ID、改文件名或改内容 |

一次调用只发一个文件。字节上限取 QQ 设置的单项媒体大小，默认 **20 MiB**，最高 **25 MiB**，按编码前的大小计算。外部 OneBot 还需支持私聊和群聊的 `file` 消息段、`base64://` 数据、`name` 文件名及消息 ID 回执，协议端与 QQ 平台可能另有限制。

## 4. 判断结果和防止重复发送

| 回执 | 调用方应如何处理 |
| --- | --- |
| `sent` 且 `confirmed === true` | 已获非零 `messageId`，可记录发送成功。这只代表协议端确认提交，不能证明对方已下载或阅读 |
| `not_submitted` | 本次没有新提交。检查 `error` 中的权限、目标、参数或动作冲突提示，不要自动换 ID 重发 |
| `uncertain` | 可能已经发出。遇到超时、断线、无有效消息 ID 等情况，先人工核对，禁止自动补发或改发其他形式 |

同一机器人账号和目标下，私聊还按会话区分动作。已确认或结果不明的同一动作再次调用时返回已有记录，`duplicate: true` 表示命中防重。相同动作 ID 配不同文件名或字节会被拒绝。切换目标、账号或私聊会话会改变防重范围。

`retryAutomatically` 固定为 `false`。直接调用服务时若进程中断或 Promise 抛错，也应先按结果不明处理。调用方应保存任务编号与回执，不要在插件重载时自动重放。QQ 的投递记录不保存文件正文、原始文件名或 Base64。
