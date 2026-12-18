/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { fixture, until, userImageCount, userText } from './fixture.ts';
import { temporaryDirectory } from './temporary-directory.ts';

const supplied = process.env.WHALELIFE_TEST_VISION_PACKAGE;
const built = resolve(supplied || fileURLToPath(new URL('../../whalelife-plugin-vision/dist/vision', import.meta.url)));
const skip = process.platform !== 'win32' || process.arch !== 'x64' ? 'Vision decoder requires Windows x64'
  : !supplied && !existsSync(join(built, 'BUILD.json')) ? 'Build vision or set WHALELIFE_TEST_VISION_PACKAGE' : false;

test('real vision decodes a silent MP4 without gallery and can stop and rebind without reconnecting QQ',
  { skip, timeout: 120000 }, async t => {
    const f = await fixture(t, { temporaryDirectory, includeQzone: false,
      config: { galleryEnabled: false, visionModelId: '', requestTimeoutMs: 30000 },
      prepareHost: root => cp(built, join(root, 'plugins/vision'), {
        recursive: true, filter: path => path !== join(built, 'data'),
      }),
    });
    await f.online();
    await until(async () => (await f.status()).videoAvailable);
    const socket = f.socket();
    assert.equal(f.app.runtime.records.has('gallery'), false);
    const state = async () => (await (await f.request('/plugins/vision/state')).json()).status;
    assert.equal((await state()).videoDecoder, 'bundled');

    // Test input only. The decoder has already verified its bundled binaries in the isolated copy.
    const file = join(f.root, 'synthetic.mp4');
    await promisify(execFile)(join(f.root, 'plugins/vision/runtime/ffmpeg/win32-x64/ffmpeg.exe'), [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:s=160x90:r=10:d=2',
      '-f', 'lavfi', '-i', 'color=blue:s=160x90:r=10:d=2', '-filter_complex_threads', '1',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-an', '-c:v', 'libx264',
      '-threads', '1', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file,
    ], { windowsHide: true, timeout: 15000 });
    const bytes = await readFile(file);
    const sent = (id: number) => until(async () => (await f.status()).recent.some(
      (item: any) => item.messageId === String(id) && item.status === 'sent'), 30000);
    const video = async (id: number) => {
      f.send({ message_id: id, message: [{ type: 'video', data: { file: 'base64://' + bytes.toString('base64') } }] });
      await sent(id);
      const turn = f.generations.at(-1);
      const refs = [...new Set(userText(turn).match(/vis_[0-9a-f]{48}/g))];
      assert.equal(refs.length, 1);
      const info = await state();
      assert.equal(info.items, 1);
      assert.equal(info.bytes, bytes.length);
      const parts = turn.messages.filter((m: any) => m.role === 'user').at(-1).content;
      const frames = parts.filter((p: any) => p.type === 'image_url');
      assert.ok(frames.length >= 2);
      const color = async (uri: string) => sharp(Buffer.from(uri.split(',')[1], 'base64'))
        .resize(1, 1).removeAlpha().raw().toBuffer();
      const first = await color(frames[0].image_url.url);
      const last = await color(frames.at(-1).image_url.url);
      assert.ok(first[0] > 200 && first[2] < 50 && last[0] < 50 && last[2] > 200, 'red precedes blue');
      return refs[0];
    };

    const initial = await video(101);
    await f.app.runtime.action('vision', 'stop');
    assert.equal(f.app.runtime.records.get('qq')?.status, 'active');
    assert.equal(f.socket(), socket);
    f.send({ message_id: 102, message: [{ type: 'text', data: { text: 'TEXT_WHILE_VISION_STOPPED' } }] });
    await sent(102);
    assert.match(userText(f.generations.at(-1)), /TEXT_WHILE_VISION_STOPPED/);
    await f.app.runtime.action('vision', 'start');
    await until(async () => (await f.status()).videoAvailable);
    assert.equal((await state()).items, 0);
    assert.notEqual(await video(103), initial);
    assert.equal(f.connects(), 1);
    assert.equal(f.socket(), socket);
    assert.equal(f.calls.filter(c => c.action === 'send_private_msg').length, 3);
    assert.equal(f.generations.length, 3);
    assert.equal(f.modelCalls.length, 0);
  });

test('live vision sampling changes reach one QQ turn, even when all 30 frames share one image slot',
  { skip, timeout: 180000 }, async t => {
    const f = await fixture(t, { temporaryDirectory, includeQzone: false,
      config: { galleryEnabled: false, maxMediaItems: 16, visionModelId: '', requestTimeoutMs: 30000 },
      prepareHost: root => cp(built, join(root, 'plugins/vision'), {
        recursive: true, filter: path => path !== join(built, 'data'),
      }),
    });
    await f.online();
    await until(async () => (await f.status()).videoAvailable);
    const state = async () => (await f.request('/plugins/vision/state')).json();
    const initial = await state();
    if (!initial.videoSamplingDefaults) return t.skip('Installed vision predates video sampling settings');
    assert.equal(initial.status.videoDecoder, 'bundled');
    const file = join(f.root, 'minute.mp4');
    await promisify(execFile)(join(f.root, 'plugins/vision/runtime/ffmpeg/win32-x64/ffmpeg.exe'), [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:s=160x90:r=2:d=30',
      '-f', 'lavfi', '-i', 'color=blue:s=160x90:r=2:d=30', '-filter_complex_threads', '1',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-an', '-c:v', 'libx264',
      '-threads', '1', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file,
    ], { windowsHide: true, timeout: 15000 });
    const bytes = await readFile(file);
    const png = await sharp({create:{width:10,height:10,channels:3,background:'white'}}).png().toBuffer();
    const sample = async (id: number, seconds: number, photos: number) => {
      const {revision, config} = await state();
      const videoSampling = {mode:'uniform', maxFrames:30, intervalSeconds:2, segmentSeconds:seconds};
      const saved = await f.request('/plugins/vision/config', {revision, config:{...config,videoSampling}, apply:true});
      assert.equal(saved.status, 200);
      const applied = await state();
      assert.equal(applied.pendingReload, false);
      f.send({message_id:id, message:[
        {type:'video',data:{file:'base64://' + bytes.toString('base64')}},
        ...Array(photos).fill({type:'image',data:{file:'base64://' + png.toString('base64')}}),
      ]});
      await until(async () => (await f.status()).recent.some(
        (row: any) => row.messageId === String(id) && row.status === 'sent'), 45000);
      const turn = f.generations.at(-1), text = userText(turn);
      const groups = text.match(/画面采样时间（秒）([0-9.、/]+)/)?.[1].split('、') ?? [];
      assert.deepEqual(groups.flatMap(g => g.split('/').map(Number)), Array.from({length:seconds/2}, (_,i) => 2*i+1));
      assert.equal(text.includes('后续未查看'), seconds < 60);
      assert.doesNotMatch(text, /部分画面未附上/);
      assert.equal(userImageCount(turn), groups.length + photos);
      assert.ok(userImageCount(turn) <= 16);
      assert.equal((await state()).status.items, applied.status.items + 1);
      // The actual pixels in each image must match its timestamps, including the last half of a sheet.
      const content = turn.messages.filter((m:any)=>m.role==='user').at(-1).content;
      const frames = content.filter((p:any)=>p.type==='image_url');
      for (const [index, group] of groups.entries()) {
        const jpeg = Buffer.from(frames[index].image_url.url.split(',')[1], 'base64');
        const rgb = await sharp(jpeg).resize(96,96,{fit:'fill'}).removeAlpha().raw().toBuffer();
        let red = false, blue = false;
        for (let k = 0; k < rgb.length; k += 3) {
          red ||= rgb[k] - rgb[k+2] > 100;
          blue ||= rgb[k+2] - rgb[k] > 100;
        }
        const at = group.split('/').map(Number);
        assert.equal(red, at.some(t => t < 30));
        assert.equal(blue, at.some(t => t >= 30));
      }
      t.diagnostic(seconds + ' s, ' + groups.length + ' video images plus ' + photos + ' photos');
      return groups.length;
    };
    assert.equal(await sample(501, 30, 0), 15);
    await sample(502, 60, 0);
    assert.equal(await sample(503, 60, 15), 1);
    assert.equal(f.connects(), 1);
    assert.equal(f.generations.length, 3);
    assert.equal(f.calls.filter(c => c.action === 'send_private_msg').length, 3);
  });

test('video audio reaches selected STT as WAV, and stopping vision mid-transcription keeps QQ available',
  { skip, timeout: 120000 }, async t => {
    const f = await fixture(t, { temporaryDirectory, includeQzone: false, config: { galleryEnabled: false },
      prepareHost: async root => {
        const dir = join(root, 'plugins/vision');
        await cp(built, dir, { recursive: true, filter: path => path !== join(built, 'data') });
        await mkdir(join(dir, 'data'));
        await writeFile(join(dir, 'data/config.json'), JSON.stringify({
          audio: { speechBackend: 'cloud', speechModelId: 'stt' },
        }));
      },
    });
    await f.online();
    await until(async () => (await f.status()).videoAvailable);
    const socket = f.socket(), file = join(f.root, 'audio.mp4');
    // Synthetic silence and a color field, with a loopback STT stub. Never invoke a real model.
    await promisify(execFile)(join(f.root, 'plugins/vision/runtime/ffmpeg/win32-x64/ffmpeg.exe'), [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=green:s=160x90:r=10:d=2',
      '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '2', '-c:a', 'aac', '-c:v', 'libx264',
      '-threads', '1', '-pix_fmt', 'yuv420p', file,
    ], { windowsHide: true, timeout: 15000 });
    const bytes = await readFile(file);
    let calls = 0, wav = false, closed = false;
    f.setModelHandler(async (req, res) => {
      if (req.method === 'GET' && req.url?.startsWith('/private-test.mp4?')) {
        res.writeHead(200, { 'Content-Type': 'video/mp4' }).end(bytes);
        return;
      }
      if (req.url !== '/v1/audio/transcriptions') { res.writeHead(400).end(); return; }
      const chunks = [];
      for await (const part of req) chunks.push(part);
      const body = Buffer.concat(chunks);
      wav = body.includes('RIFF') && body.includes('WAVE');
      if (++calls === 1) res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ text: 'SYNTHETIC_TRANSCRIPT' }));
      else res.once('close', () => { closed = true; });
    });
    const sent = (id: number) => until(async () => (await f.status()).recent.some(
      (item: any) => item.messageId === String(id) && item.status === 'sent'), 20000);
    const send = (id: number) => f.send({ message_id: id, message: [
      { type: 'text', data: { text: 'video-caption-' + id } },
      { type: 'video', data: { url: f.modelUrl + '/private-test.mp4?test=PRIVATE_URL' } },
    ] });
    send(401); await sent(401);
    assert.equal(wav, true);
    assert.equal(calls, 1);
    assert.match(userText(f.generations[0]), /视频语音转写：SYNTHETIC_TRANSCRIPT/);
    assert.ok(userImageCount(f.generations[0]) > 0);
    assert.doesNotMatch(userText(f.generations[0]), /PRIVATE_URL|base64:\/\//);
    send(402);
    await until(() => calls === 2, 20000);
    await f.app.runtime.action('vision', 'stop');
    await until(() => closed);
    await sent(402);
    assert.match(userText(f.generations[1]), /video-caption-402.*视频.*(取消|不可用|失败)/s);
    assert.doesNotMatch(userText(f.generations[1]), /vis_|PRIVATE_URL|SYNTHETIC_TRANSCRIPT/);
    const png = await sharp({create:{width:12,height:8,channels:3,background:'white'}}).png().toBuffer();
    f.send({ message_id: 403, message: [
      { type: 'text', data: { text: 'normal-text' } }, { type: 'face', data: { id: 14 } },
      { type: 'image', data: { file: 'base64://' + png.toString('base64') } },
      { type: 'record', data: { file: 'voice-id' } }, { type: 'video', data: { file: 'do-not-request' } },
    ] });
    await sent(403);
    const mixed = f.generations.at(-1);
    assert.match(userText(mixed), /normal-text.*QQ表情.*明天下午三点见.*视听理解暂不可用/s);
    assert.equal(userImageCount(mixed), 1);
    assert.equal(f.calls.some(c => c.action === 'get_file'), false);
    assert.equal(f.calls.filter(c => c.action === 'send_private_msg').length, 3);
    assert.equal(f.app.runtime.records.get('qq')?.status, 'active');
    assert.equal(f.socket(), socket); assert.equal(f.connects(), 1);
  });
