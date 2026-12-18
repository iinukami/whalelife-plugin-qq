/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import type { Context } from 'whalelife';
import { defaults } from '../src/config.ts';
import { InboundVideo } from '../src/inbound-video.ts';
import { MediaReader } from '../src/media.ts';
import { privateEvent, EVENT_LIMIT, type Segment } from '../src/messages.ts';
import type { OneBot } from '../src/onebot.ts';
import { fixture, until, userText } from './fixture.ts';

const config = { ...defaults, accountId: '100001', allowedUsers: ['200002'] };
const raw = (message: unknown) => ({ post_type:'message', message_type:'private', sub_type:'friend',
  self_id:100001, user_id:200002, message_id:42, message });
const event = (message: Segment[]) => privateEvent(raw(message), config)!;
const video = (data: Record<string, unknown>) => ({type:'video', data});
const inline = (bytes: Buffer) => 'base64://' + bytes.toString('base64');
const mp4 = Buffer.from('0000ftypSYNTHETIC');
const ref = 'vis_' + 'a'.repeat(48);

function bind(service: object, controller = new AbortController()) {
  const input = new InboundVideo({
    optional(name: string, fn: Function) {
      assert.equal(name, 'vision');
      fn({ service, signal: controller.signal });
      return () => controller.abort();
    },
    effect(fn: Function) { return fn(); },
  } as unknown as Context);
  const pins: number[] = [];
  return { read: input.forSession('bound-session', () => pins.push(1))!, pins };
}

test('large inline videos use the same per-item and mirrored CQ envelope checks as images', () => {
  const file = inline(Buffer.concat([mp4, Buffer.alloc(EVENT_LIMIT, 17)]));
  const request = { ...raw([video({file})]), raw_message: '[CQ:video,file=' + file + ']' };
  const size = Buffer.byteLength(JSON.stringify(request));
  assert.ok(privateEvent(request, config, size));
  assert.ok(privateEvent(raw(request.raw_message), config, file.length + 200));
  assert.throws(() => privateEvent(request, { ...config, maxMediaBytes: 2048 }, size), /大小限制/);
  assert.throws(() => privateEvent({ ...request, raw_message: request.raw_message.replace('video', 'image') }, config, size), /256 KiB/);
  assert.notEqual(event([video({file})]).fingerprint, event([video({file:inline(mp4)})]).fingerprint);
  assert.notEqual(event([video({file_id:'first'})]).fingerprint, event([video({file_id:'second'})]).fingerprint);
  assert.equal(privateEvent({ ...request, user_id: 900009 }, config, size), null);
  const mixed = raw([{ type:'image', data:{ file } }, video({file:inline(mp4)})]);
  assert.ok(privateEvent(mixed, { ...config, maxMediaItems: 1 }, Buffer.byteLength(JSON.stringify(mixed))));
});

test('one offer per video, same-peer quotes only, no frames offered to gallery, mixed images stay within budget', async t => {
  const jpeg = await sharp({ create: { width: 8, height: 4, channels: 3, background: 'green' } }).jpeg().toBuffer();
  const frame = { mime: 'image/jpeg', base64: jpeg.toString('base64') };
  const seen: string[] = [], gallery: number[] = [];
  const service = {
    audiovisualApiVersion: '1.0.0',
    offerMedia(input: any) {
      assert.equal(input.sessionId, 'bound-session');
      assert.deepEqual(Object.keys(input).sort(), ['base64','mime','sessionId']);
      seen.push(input.mime);
      return { mediaRef: ref };
    },
    understand(input: any) {
      assert.deepEqual(input, {sessionId:'bound-session', mediaRef:ref, visual:true, audio:['speech']});
      return { mediaRef: ref, visual: { coverage: {fromSeconds:0, toSeconds:30, nextFromSeconds:30},
        images:Array.from({length:8}, (_,atSeconds) => ({...frame, frames:[{atSeconds}]})) },
        audio: {status:'failed', tasks:[]} };
    },
  };
  const { read, pins } = bind(service);
  const bot = { request: async (action: string, params: any) => {
    if (action === 'get_file') {
      assert.equal(params.file_id, 'file-key');
      return {base64:mp4.toString('base64')};
    }
    assert.equal(action, 'get_msg');
    return {message_type:'private', sender:{ user_id:params.message_id==='1' ? 200002 : 200003 },
      message:[video({file_id:'file-key'})]};
  }};
  const reader = new MediaReader({} as Context, config, bot as unknown as OneBot, new AbortController().signal);
  t.after(() => reader.dispose());
  const mixed = event([video({url:inline(mp4)}), video({file:inline(Buffer.from('1a45dfa31234','hex'))}),
    {type:'reply',data:{id:'1'}}, {type:'reply',data:{id:'2'}}, {type:'image',data:{file:inline(jpeg)}}]);
  const result = await reader.normalizeNative(mixed, async (_, _mime, i) => { gallery.push(i); return ''; }, read);
  assert.deepEqual(seen, ['video/mp4','video/webm','video/mp4']);
  assert.equal(pins.length, 3);
  assert.deepEqual(gallery, [0]);
  assert.equal(result.images.length, 13); // Four samples per video plus the original picture.
  assert.match(result.text, /部分画面未附上.*画面采样时间（秒）0、2、5、7/);
  assert.ok(result.images.reduce((n, item) => n + item.data.byteLength, 0) <= 16 * 1024 * 1024);
  assert.match(result.text, /后续未查看.*未取得语音转写.*引用视频.*引用消息无法确认/s);
  assert.doesNotMatch(result.text, /base64|file-key/);
});

test('the visual service selects samples; native and auxiliary input preserve all 15 images in one request', async t => {
  const reader = new MediaReader({} as Context, config, {} as OneBot, new AbortController().signal);
  t.after(() => reader.dispose());
  const jpeg = await sharp({create:{width:16,height:10,channels:3,background:'red'}}).jpeg().toBuffer();
  const images = Array.from({length:15}, (_,i) => ({mime:'image/jpeg',base64:jpeg.toString('base64'),
    frames:[{atSeconds:4*i},{atSeconds:4*i+2}]}));
  const message = event([video({file:inline(mp4)})]);
  const offerMedia = () => ({mediaRef:ref});
  let calls = 0;
  const { read } = bind({offerMedia, supportsMaxImages:true, audiovisualApiVersion:'1.0.0', understand(input: any) {
    calls++;
    assert.deepEqual(input, {sessionId:'bound-session',mediaRef:ref,visual:true,audio:['speech'],maxImages:16});
    return {mediaRef:ref,visual:{images}};
  }});
  const result = await reader.normalizeNative(message, undefined, read);
  assert.equal(calls, 1);
  assert.equal(result.images.length, 15);
  assert.ok(result.text.includes(images.map(x => x.frames.map(f => f.atSeconds).join('/')).join('、')));
  assert.match(result.text, /拼图/);
  const legacy = bind({offerMedia, prepare: (input: any) => {
    assert.deepEqual(input, {sessionId:'bound-session',mediaRef:ref});
    return {images};
  }});
  let descriptions = 0;
  reader.describeImages = async frames => { descriptions++; assert.equal(frames.length, 15); return 'ALL_FRAMES'; };
  assert.match(await reader.normalize(message, undefined, legacy.read), /ALL_FRAMES/);
  assert.equal(descriptions, 1);
});

test('mixed attachments reserve slots, including a single remaining slot for a video sheet', async t => {
  const reader = new MediaReader({} as Context, {...config, maxMediaItems:16}, {} as OneBot, new AbortController().signal);
  t.after(() => reader.dispose());
  const jpeg = await sharp({create:{width:12,height:6,channels:3,background:'red'}}).jpeg().toBuffer();
  const photo = {type:'image',data:{file:inline(jpeg)}};
  const slots: number[] = [];
  const {read} = bind({offerMedia:()=>({mediaRef:ref}), supportsMaxImages:true, prepare: ({maxImages}: any) => {
    slots.push(maxImages);
    return {images:[{mime:'image/jpeg',base64:jpeg.toString('base64'),frames:[{atSeconds:0},{atSeconds:29}]}]};
  }});
  for (const count of [1,15]) {
    const result = await reader.normalizeNative(event([video({file:inline(mp4)}),...Array(count).fill(photo)]), undefined, read);
    assert.equal(result.images.length, count+1);
    assert.match(result.text, /0\/29/);
  }
  assert.deepEqual(slots,[8,1]);
});

test('a 2–4 MiB JPEG sheet is accepted, stripped and bounded; an oversized sheet cannot displace it', async t => {
  const reader = new MediaReader({} as Context, config, {} as OneBot, new AbortController().signal);
  t.after(() => reader.dispose());
  const jpeg = await sharp({create:{width:18,height:10,channels:3,background:'blue'}}).jpeg().toBuffer();
  const sheet = (size: number, atSeconds: number) => {
    const data = Buffer.alloc(size, 0x77);
    jpeg.copy(data);
    return {mime:'image/jpeg',base64:data.toString('base64'),frames:[{atSeconds}]};
  };
  const limit = 4*1024*1024;
  const {read} = bind({offerMedia:()=>({mediaRef:ref}),prepare:()=>({images:[sheet(limit+1, 1),sheet(limit, 12)]})});
  const result = await reader.normalizeNative(event([video({file:inline(mp4)})]), undefined, read);
  assert.equal(result.images.length, 1);
  assert.ok(result.images[0].data.byteLength < 4096);
  assert.match(result.text, /画面采样时间（秒）12/);
  assert.match(result.text, /部分画面/);
});

test('invalid media, disallowed hosts and missing services do not expose private sources or trigger local file reads', async t => {
  const reader = new MediaReader({} as Context, { ...config, maxMediaBytes: 1024 }, {} as OneBot, new AbortController().signal);
  t.after(() => reader.dispose());
  let offers = 0;
  const { read } = bind({ offerMedia() {offers++; throw Error('PRIVATE_ERROR');}, prepare() {} });
  for (const source of ['file:///PRIVATE','https://blocked.invalid/PRIVATE',inline(Buffer.alloc(2000)),inline(Buffer.from('not-video'))]) {
    const result = await reader.normalizeNative(event([video({url:source})]), undefined, read);
    assert.equal(result.images.length, 0);
    assert.doesNotMatch(result.text,/PRIVATE|blocked\.invalid|base64/);
  }
  assert.equal(offers, 0);
  assert.doesNotMatch(await reader.normalize(event([video({url:inline(mp4)})]), undefined, read), /PRIVATE_ERROR/);
  assert.equal(offers, 1);
  assert.equal(new InboundVideo({} as Context).active(), false);
});

test('partial speech survives failed picture extraction, and a legacy vision service uses a single auxiliary description', async t => {
  const reader = new MediaReader({} as Context, config, {} as OneBot, new AbortController().signal);
  t.after(() => reader.dispose());
  const message = event([video({file:inline(mp4)})]);
  const offerMedia = () => ({mediaRef:ref});
  const speech = bind({ offerMedia, audiovisualApiVersion:'1.0.0', understand: () => ({
    mediaRef:ref, audio:{status:'completed', tasks:[{task:'speech',status:'completed',evidence:{text:'SPEECH_ONLY'}}]},
  }) });
  const result = await reader.normalizeNative(message, undefined, speech.read);
  assert.equal(result.images.length, 0);
  assert.match(result.text, /未取得可用画面.*SPEECH_ONLY/);
  const jpeg = await sharp({create:{width:6,height:4,channels:3,background:'red'}}).jpeg().toBuffer();
  const legacy = bind({offerMedia, prepare: () => ({ images: Array(3).fill({mime:'image/jpeg',base64:jpeg.toString('base64')}) })});
  let calls = 0;
  reader.describeImages = async frames => { calls++; assert.equal(frames.length, 3); return 'SYNTHETIC_DESCRIPTION'; };
  assert.match(await reader.normalize(message, undefined, legacy.read), /SYNTHETIC_DESCRIPTION/);
  assert.equal(calls, 1);
});

test('video notes cannot displace the user text or leave partial references, failures discard unused offers', async t => {
  const reader = new MediaReader({} as Context, { ...config, maxMessageChars: 100 }, {} as OneBot, new AbortController().signal);
  t.after(() => reader.dispose());
  const source = video({file:inline(mp4)});
  let released = 0, failed = false;
  const {read} = bind({ offerMedia: () => ({mediaRef:ref}), audiovisualApiVersion:'1.0.0',
    understand: () => {
      if (failed) throw Error('PRIVATE_ERROR');
      return {mediaRef:ref, audio:{status:'completed',tasks:[{task:'speech',status:'completed',evidence:{text:'语音'.repeat(5000)}}]}};
    },
    async release(input: any) { assert.equal(input.mediaRef, ref); released++; },
  });
  const text = 'KEEP'.repeat(20);
  const result = await reader.normalizeNative(event([source, {type:'text',data:{text}}]), undefined, read);
  assert.ok(result.text.length <= 100 && result.text.endsWith(text));
  assert.doesNotMatch(result.text, /mediaRef|vis_/);
  assert.equal(released, 1);
  failed = true;
  assert.doesNotMatch(await reader.normalize(event([source]), undefined, read), /PRIVATE_ERROR|vis_/);
  assert.equal(released, 2);
});

test('without vision a video is not fetched and the accompanying message still receives a single reply', async t => {
  const f = await fixture(t, { includeQzone: false, config: { galleryEnabled: false, maxMediaItems: 1 } });
  await f.online();
  assert.equal((await f.status()).videoAvailable, false);
  const message = [video({file_id:'do-not-fetch'}), { type:'text',data:{text:'KEPT_TEXT'} }, {type:'record',data:{file:'voice'}}];
  f.send({message}); f.send({message});
  await until(async () => (await f.status()).recent.some((item:any) => item.status === 'sent'));
  assert.match(userText(f.generations[0]), /视听理解暂不可用.*KEPT_TEXT.*明天下午三点见/s);
  assert.equal(f.calls.some(c => c.action === 'get_file'), false);
  assert.equal(f.calls.filter(c => c.action === 'send_private_msg').length, 1);
  assert.equal(f.connects(), 1);
});
