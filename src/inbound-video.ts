/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import type { Context } from 'whalelife';
import { imageFrames, inspectImage, maxFrameBytes, type QQChannelImage } from './channel-images.ts';
import { QQError } from './config.ts';

// Subset of vision's public service. Never hand a protocol URL, path or credentials to another plugin.
type Reference = { sessionId: string; mediaRef: string };
type Options = { signal: AbortSignal };
const maxJpegChars = 4 * Math.ceil(maxFrameBytes / 3);
type Visual = {
  images: { mime: string; base64: string; frames?: { atSeconds: number | null }[] }[];
  coverage?: { fromSeconds: number; toSeconds: number; nextFromSeconds?: number | null };
};
type Analysis = {
  mediaRef: string; visual?: Visual;
  audio?: { status: string; tasks: { task: string; status: string; evidence?: { text: string } }[] };
};
interface Vision {
  offerMedia(input: { sessionId: string; mime: string; base64: string }, options: Options): Promise<{ mediaRef: string }>;
  audiovisualApiVersion?: string;
  supportsMaxImages?: boolean;
  understand?(input: Reference & { maxImages?: number; visual: true; audio: ['speech'] }, options: Options): Promise<Analysis>;
  prepare?(input: Reference & { maxImages?: number }, options: Options): Promise<Visual>;
  release?(input: Reference, options: Options): Promise<unknown>;
}
type Binding = { service: Vision; signal: AbortSignal };
export type VideoResult = { text: string; images: QQChannelImage[]; mediaRef?: string; release?: () => void };
export type ReadVideo = (load: (signal: AbortSignal) => Promise<Buffer>, slots: number, budget: number,
  signal: AbortSignal) => Promise<VideoResult>;

function mimeOf(bytes: Buffer) {
  if (bytes.toString('latin1', 4, 8) === 'ftyp') return 'video/mp4';
  if (bytes.length >= 4 && bytes.readUInt32BE(0) === 0x1a45dfa3) return 'video/webm';
  throw new QQError('video_format', '仅支持 MP4 和 WebM 视频');
}

async function render(result: Analysis, slots: number, budget: number, signal: AbortSignal): Promise<VideoResult> {
  const images: QQChannelImage[] = [], notes: string[] = [], times: string[] = [];
  const visual = result.visual, range = visual?.coverage;
  if (range && Number.isFinite(range.fromSeconds) && Number.isFinite(range.toSeconds))
    notes.push('画面采样范围 ' + range.fromSeconds + '–' + range.toSeconds + ' 秒' + (range.nextFromSeconds != null ? '，后续未查看' : ''));
  const frames = visual?.images ?? [];
  // A returned image may be a whole contact sheet. Its samples share one channel slot.
  const count = Math.min(frames.length, slots);
  for (let i = 0; i < count; i++) {
    signal.throwIfAborted();
    // Preserve both ends of the clip when other attachments need part of the channel budget.
    const frame = frames[count === 1 ? 0 : Math.round(i * (frames.length - 1) / (count - 1))];
    if (frame?.mime !== 'image/jpeg' || typeof frame.base64 !== 'string' || frame.base64.length > maxJpegChars) continue;
    try {
      const bytes = Buffer.from(frame.base64, 'base64');
      if (bytes.length > maxFrameBytes) continue;
      const source = await inspectImage(bytes);
      if (source.mime !== 'image/jpeg') continue;
      images.push(...await imageFrames(source, 1, Math.floor(budget / count), signal, true));
      const at = frame.frames?.map(f => f.atSeconds).filter(Number.isFinite);
      if (at?.length) times.push(at.join('/'));
    } catch { signal.throwIfAborted(); }
  }
  if (!images.length) notes.push('未取得可用画面');
  else {
    if (images.length < frames.length) notes.push('部分画面未附上');
    if (times.length === images.length) {
      notes.push('画面采样时间（秒）' + times.join('、'));
      if (times.some(t => t.includes('/'))) notes.push('斜线分隔同一张拼图中的时间点');
    }
  }
  const audio = result.audio;
  const speech = audio?.tasks?.find(t => t.task === 'speech' && t.status === 'completed')?.evidence?.text;
  if (typeof speech === 'string' && speech.trim() && !/data:[^,\s]*;base64,|base64:\/\//i.test(speech))
    notes.push('视频语音转写：' + speech.trim().slice(0, 4000));
  else notes.push(audio?.status === 'no_audio' ? '无音轨' : '未取得语音转写');
  return { text: notes.join('；'), images };
}

export class InboundVideo {
  private current?: Binding;
  private pending = 0;
  constructor(ctx: Context) {
    if (typeof ctx.optional !== 'function') return;
    const unsubscribe = ctx.optional<Vision>('vision', binding => { this.current = binding; });
    ctx.effect(() => unsubscribe);
  }
  active() { return !!this.current && !this.current.signal.aborted; }

  forSession(sessionId: string, pin: () => void): ReadVideo | undefined {
    const binding = this.current;
    if (!binding || binding.signal.aborted) return;
    return async (load, slots, budget, parent) => {
      if (this.pending >= 2) return { text: '视听理解繁忙，本次未识别视频', images: [] };
      const signal = AbortSignal.any([parent, binding.signal, AbortSignal.timeout(240000)]);
      let release: (() => void) | undefined;
      // A stalled provider must not hold the private chat queue after cancellation.
      let cancel!: () => void;
      const cancelled = new Promise<never>((_, reject) => {
        cancel = () => reject(signal.reason);
        signal.addEventListener('abort', cancel, { once: true });
      });
      this.pending++;
      try {
        signal.throwIfAborted();
        const { service } = binding;
        const audiovisual = service.audiovisualApiVersion === '1.0.0' && typeof service.understand === 'function';
        if (typeof service.offerMedia !== 'function' || (!audiovisual && typeof service.prepare !== 'function'))
          return { text: '当前视听理解版本不支持视频', images: [] };
        const bytes = await Promise.race([load(signal), cancelled]);
        signal.throwIfAborted();
        const offer = service.offerMedia({ sessionId, mime: mimeOf(bytes), base64: bytes.toString('base64') }, { signal });
        const { mediaRef } = await Promise.race([offer, cancelled]);
        signal.throwIfAborted();
        if (typeof mediaRef !== 'string' || !/^vis_[a-zA-Z0-9_-]{1,120}$/.test(mediaRef)) throw Error('Invalid video reference');
        release = () => {
          if (binding.signal.aborted) return;
          try {
            const cleanup = AbortSignal.any([binding.signal, AbortSignal.timeout(2000)]);
            void service.release?.({ sessionId, mediaRef }, { signal: cleanup }).catch(() => {});
          } catch { /* Provider already stopped. Its own expiry still applies. */ }
        };
        // Leave time range and sampling policy to vision. Only negotiate the returned image count.
        const input = service.supportsMaxImages === true ? { sessionId, mediaRef, maxImages: slots } : { sessionId, mediaRef };
        const result: Analysis = audiovisual
          ? await Promise.race([service.understand!({ ...input, visual: true, audio: ['speech'] }, { signal }), cancelled])
          : { mediaRef, visual: await Promise.race([service.prepare!(input, { signal }), cancelled]) };
        signal.throwIfAborted();
        if (result.mediaRef !== mediaRef) throw Error('Wrong video reference');
        const rendered = await render(result, slots, budget, signal);
        signal.throwIfAborted();
        pin();
        return { ...rendered, mediaRef, release };
      } catch (error) {
        release?.();
        parent.throwIfAborted();
        const text = binding.signal.aborted ? '视听理解已停用，视频识别已取消'
          : signal.aborted ? '视频识别超时'
          : error instanceof QQError && error.code === 'video_format' ? error.message
          : error instanceof QQError && error.code === 'size' ? '视频超过媒体大小限制'
          : error instanceof QQError && error.code === 'media_host' ? '视频来源不在允许的媒体域名内'
          : '视频读取或视听理解失败，未取得视频内容';
        return { text, images: [] };
      } finally {
        signal.removeEventListener('abort', cancel);
        this.pending--;
      }
    };
  }
}
