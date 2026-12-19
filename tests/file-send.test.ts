/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, until } from './fixture.ts';
import { temporaryDirectory } from './temporary-directory.ts';

const userId = '200002', groupId = '333333';
// Opaque bytes only. These tests never generate, decode or play music.
const bytes = Buffer.from([0x49,0x44,0x33,0,0xff,0,1,2,3,4,5,6,7,8]);
const file = {name:'合成样本 01.mp3', base64:bytes.toString('base64'), actionId:'files-1'};
const outgoing = (c:any) => c.action === 'send_private_msg' || c.action === 'send_group_msg';

async function setup(t: TestContext, full = true, maxMediaBytes = 1024) {
  const f = await fixture(t, {temporaryDirectory, includeQzone:false,
    config:{permission:full ? 'full' : 'off', maxMediaBytes, requestTimeoutMs:3000}});
  await f.online();
  const sessionId = await f.app.sessions.create('file fixture');
  const qq = () => f.app.runtime.services.get('qq')!.value;
  const register = async (allowsGroup?: (id:string) => boolean) => {
    const c = new AbortController();
    t.after(()=>c.abort());
    await qq().registerGroupReceiver(()=>{}, {signal:c.signal, allowsGroup});
    return c;
  };
  const friend = {userId, sessionId, ...file}, group = {groupId,...file};
  const calls = () => f.calls.filter(outgoing);
  let seq = 100;
  f.setAction((c, socket)=>{
    if (!outgoing(c)) return false;
    socket.send(JSON.stringify({status:'ok',retcode:0,data:{message_id:seq++},echo:c.echo}));
    return true;
  });
  return {f,qq,register,friend,group,calls};
}

test('files preserve bytes and name, route separately, and deduplicate across concurrency and reload',async t=>{
  const {f,qq,register,friend,group,calls}=await setup(t);
  assert.equal(qq().outboundFileApiVersion,'1.0.0');
  await register(id=>id===groupId);
  for(const [method,input] of [['sendFile',friend],['sendGroupFile',group]] as const){
    const [a,b]=await Promise.all([qq()[method](input),qq()[method](input)]);
    assert.equal(a.status,'sent'); assert.equal(a.confirmed,true); assert.equal(a.retryAutomatically,false);
    assert.equal(b.messageId,a.messageId); assert.ok(a.duplicate||b.duplicate);
    for(const patch of [{name:'renamed.mp3'},{base64:'YQ=='}]){
      const conflict=await qq()[method]({...input,...patch});
      assert.equal(conflict.status,'not_submitted'); assert.equal(conflict.confirmed,false);
    }
  }
  const expected = [{type:'file',data:{file:'base64://'+file.base64,name:file.name}}];
  assert.deepEqual(calls().map(c=>[c.action,c.params]),[
    ['send_private_msg',{user_id:Number(userId),message:expected,auto_escape:true}],
    ['send_group_msg',{group_id:Number(groupId),message:expected,auto_escape:true}],
  ]);
  const ledger = await qq().mediaDelivery({sessionId:friend.sessionId,userId,actionId:file.actionId});
  assert.equal(ledger.parts[0].type,'file'); assert.equal(ledger.parts[0].messageId,'100');
  const data=join(f.root,'plugins/qq/data');
  const entries=(await readdir(data)).filter(n=>/^(media|group)-delivery-/.test(n));
  assert.equal(entries.length,2);
  for(const name of entries){
    const value=await readFile(join(data,name),'utf8');
    assert.ok(!value.includes(file.name)&&!value.includes(file.base64)&&!value.includes(file.actionId));
  }
  await f.app.runtime.action('qq','reload'); await f.online();
  await register(id=>id===groupId);
  assert.equal((await qq().sendFile(friend)).messageId,'100');
  assert.equal((await qq().sendGroupFile(group)).messageId,'101');
  assert.equal(calls().length,2);
});

test('files reject missing authority, raw paths and URLs, invalid input, and media-limit overflow',async t=>{
  const {qq,register,friend,group,calls}=await setup(t);
  assert.equal((await qq().sendGroupFile(group)).status,'not_submitted');
  await register(id=>id===groupId);
  for(const patch of [{userId:'999999'},{userId:'100001'},{sessionId:''},{sessionId:'no-such-session'}, {groupId}]){
    assert.equal((await qq().sendFile({...friend,...patch})).confirmed,false,JSON.stringify(patch));
  }
  assert.equal((await qq().sendGroupFile({...group,groupId:'444444'})).confirmed,false);
  for(const [method,input] of [['sendFile',friend],['sendGroupFile',group]] as const) {
    for(const name of ['', 'a\u0000b', 'a\nb','../a.mp3','C:\\tmp\\song.mp3','a/b','CON.txt','file.','a\u202eb','长'.repeat(86)]){
      assert.equal((await qq()[method]({...input,name})).status,'not_submitted');
    }
    for(const patch of [{base64:''},{base64:'https://invalid.invalid/test'},{base64:'base64://YQ=='},{base64:'YQ'},
      {base64:Buffer.alloc(1025).toString('base64')},{path:'secret.txt'},{url:'https://invalid.invalid/'},
      {actionId:undefined},{actionId:' '},{actionId:'id\n2'}]){
      assert.equal((await qq()[method]({...input,...patch})).confirmed,false);
    }
  }
  assert.equal(calls().length,0);
  assert.equal((await qq().sendFile({...friend,name:'demo.zip',base64:Buffer.alloc(1024).toString('base64')})).confirmed,true);
  assert.equal(calls().length,1);
});

test('QQ permission and live group scope are enforced again at the head of the queue',async t=>{
  const {f,qq,friend,group,register,calls}=await setup(t,false);
  assert.equal((await qq().sendFile(friend)).status,'not_submitted');
  let allowed=true, checks=0;
  const registration=await register(id=>{checks++;return allowed&&id===groupId;});
  let release!:()=>void;
  f.setAction((c,socket)=>{
    if(!outgoing(c))return false;
    release=()=>socket.send(JSON.stringify({status:'ok',retcode:0,data:{message_id:903},echo:c.echo}));
    return true;
  });
  const first=qq().sendGroupFile(group);
  await until(()=>calls().length===1);
  const prior=checks;
  const waiting=qq().sendGroupFile({...group,actionId:'second'});
  await until(()=>checks>prior);
  allowed=false;release();
  assert.equal((await first).confirmed,true);
  assert.equal((await waiting).status,'not_submitted');
  registration.abort();
  await until(async()=>(await qq().groupStatus()).scope==='inactive');
  await register();
  assert.equal((await qq().sendGroupFile({...group,actionId:'third'})).status,'not_submitted');
  assert.equal(calls().length,1);
});

test('ambiguous file submissions never fall back, expose upstream errors or replay',async t=>{
  const {f,qq,friend,group,register,calls}=await setup(t);
  await register(id=>id===groupId);
  let response:any;
  f.setAction((c,socket)=>{
    if(!outgoing(c))return false;
    socket.send(JSON.stringify({...response,echo:c.echo}));
    return true;
  });
  let n=0;
  for(const envelope of [{status:'ok',retcode:0,data:{file_id:'not-a-message'}},
    {status:'ok',retcode:0,data:{message_id:0}}, {status:'failed',retcode:1200,message:'PRIVATE_CONTENT'}, {status:'async',retcode:1}]){
    response=envelope;
    for (const [method,input] of [['sendFile',friend],['sendGroupFile',group]] as const) {
      const request={...input,actionId:'opaque-'+(++n)};
      for(let i=0;i<2;i++){
        const receipt=await qq()[method](request,{retry:true});
        assert.equal(receipt.status,'uncertain'); assert.equal(receipt.confirmed,false);
        assert.equal(receipt.retryAutomatically,false); assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE_CONTENT/);
      }
      assert.equal(calls().length,n);
    }
  }
  await f.app.runtime.action('qq','reload');await f.online();
  await register(id=>id===groupId);
  assert.equal((await qq().sendFile({...friend,actionId:'opaque-1'})).status,'uncertain');
  assert.equal((await qq().sendGroupFile({...group,actionId:'opaque-2'})).status,'uncertain');
  assert.equal(calls().length,n);
  assert.ok(!f.calls.some(c=>c.action.startsWith('upload_')));
});

test('cancelling an in-flight file leaves an uncertain receipt and blocks another submission', async t=>{
  const {f,qq,friend,group,register,calls}=await setup(t);
  await register(id=>id===groupId);
  f.setAction(c=>outgoing(c));
  for(const [method,input] of [['sendFile',friend],['sendGroupFile',group]] as const){
    const n=calls().length, stop=new AbortController();
    const first=qq()[method](input,{signal:stop.signal}).catch(()=>undefined);
    await until(()=>calls().length>n);
    stop.abort();
    const result=await first;
    if (result) assert.equal(result.status,'uncertain');
    const again=await qq()[method](input);
    assert.equal(again.status,'uncertain');
    assert.equal(calls().length,n+1);
  }
});

test('the published guide works as an optional plugin through QQ stop and restart', {timeout:60000}, async t=>{
  const guide=await readFile(new URL('../dist/qq/FILE-SENDING.md',import.meta.url),'utf8');
  const code=guide.split('```ts')[1].split('```')[0];
  const f=await fixture(t,{temporaryDirectory,includeQzone:false,config:{permission:'full', requestTimeoutMs:10000},
    prepareHost:async root=>{
      const dir=join(root,'plugins/file-demo');
      await mkdir(dir,{recursive:true});
      await writeFile(join(dir,'plugin.yaml'),'id: file-demo\nname: file-demo\nversion: 1.0.0\ndescription: Test file delivery\napiVersion: "1.0.0"\noptionalDepends: [qq]\n');
      await writeFile(join(dir,'index.ts'),code+`
        export function apply(ctx) {
          const send=connectQQ(ctx);
          ctx.provide('file-demo',{ deliver: (target,name,size,job) =>
            send(target, name, Buffer.alloc(size, 21), job, ctx.signal) });
        }`);
    },
  });
  await f.online();
  const sessionId=await f.app.sessions.create('isolated author example');
  const receiver=new AbortController();
  t.after(()=>receiver.abort());
  await f.app.runtime.services.get('qq')!.value.registerGroupReceiver(()=>{},{
    signal:receiver.signal,allowsGroup:(id:string)=>id===groupId,
  });
  f.setAction((c,socket)=>{
    if(c.action!=='send_group_msg')return false;
    socket.send(JSON.stringify({status:'ok',retcode:0,data:{message_id:-904},echo:c.echo}));
    return true;
  });
  const demo=f.app.runtime.services.get('file-demo')!.value;
  const mixed=await demo.deliver({userId,sessionId,groupId},'wrong.bin',10,'mixed');
  assert.equal(mixed.status,'not_submitted');
  assert.equal(f.calls.filter(outgoing).length,0);
  const size=2*1024*1024+7;
  const direct=await demo.deliver({userId,sessionId},'示例.mp3',size,'track-1');
  assert.equal(direct.confirmed,true);
  const sent=await demo.deliver({groupId},'report.pdf',101,'report-1');
  assert.equal(sent.messageId,'-904');
  const actions=f.calls.filter(outgoing);
  assert.deepEqual(actions.map(c=>c.action),['send_private_msg','send_group_msg']);
  assert.ok(actions[0].params.message[0].data.file==='base64://'+Buffer.alloc(size,21).toString('base64'));
  await f.app.runtime.action('qq','stop');
  assert.equal(f.app.runtime.records.get('file-demo')!.status,'active');
  assert.equal((await demo.deliver({userId,sessionId},'off.zip',1,'off')).confirmed,false);
  await f.app.runtime.action('qq','start');await f.online();
  assert.equal(f.calls.filter(outgoing).length,2);
  assert.equal((await demo.deliver({userId,sessionId},'fresh.bin',17,'fresh')).confirmed,true);
  assert.equal(f.calls.filter(outgoing).length,3);
});
