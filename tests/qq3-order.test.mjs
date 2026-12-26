import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture } from './fixture.ts';
import { temporaryDirectory } from './temporary-directory.ts';

test('qq_send_voice checks recipients before accessing the synthetic WAV', { timeout: 60000 }, async t => {
  const dir = await temporaryDirectory('whale-qq-order-');
  const file = join(dir, 'audio.wav'), log = join(dir, 'steps.log');
  const b = Buffer.alloc(32044);
  b.write('RIFF'); b.writeUInt32LE(32036,4); b.write('WAVEfmt ',8); b.writeUInt32LE(16,16);
  b.writeUInt16LE(1,20); b.writeUInt16LE(1,22); b.writeUInt32LE(16000,24); b.writeUInt32LE(32000,28);
  b.writeUInt16LE(2,32); b.writeUInt16LE(16,34); b.write('data',36); b.writeUInt32LE(32000,40);
  for(let i=0;i<16000;i++) b.writeInt16LE(i%80<40?120:-120,44+2*i);
  await writeFile(file,b);
  const f = await fixture(t, {
    temporaryDirectory, includeQzone:false,
    config:{permission:'full',allowedUsers:['200002','100001'],voiceSendDirs:[dir]},
    prepareHost:async root => {
      const path = join(root,'config/config.json'), c=JSON.parse(await readFile(path));
      c.web={port:0,host:'127.0.0.1',open_browser_on_start:false};
      await writeFile(path,JSON.stringify(c));
    },
    preparePlugin:async root => {
      // The observer runs in the disposable plugin worker. Only count this test's WAV.
      const entry = join(root,'index.ts');
      const watch = [
        "import fs from 'node:fs/promises';",
        "import {appendFileSync} from 'node:fs';",
        "import {syncBuiltinESMExports} from 'node:module';",
        "import {resolve} from 'node:path';",
        'const file='+JSON.stringify(file)+',log='+JSON.stringify(log)+';',
        "for (const k of ['lstat','realpath','stat','readFile']) {",
        "  const fn=fs[k]; fs[k]=async function(...a){",
        "    const v=await fn.apply(this,a);",
        "    if(typeof a[0]==='string'&&resolve(a[0])===resolve(file))",
        "      appendFileSync(log,k+(k==='readFile'?'-'+v.length:'')+'\\n');",
        "    return v;",
        "  };",
        "}",
        "syncBuiltinESMExports();"
      ].join('\n');
      await writeFile(join(root,'qq3-order.mjs'),watch);
      await writeFile(entry, "import './qq3-order.mjs';\n"+await readFile(entry,'utf8'));
    }
  });
  await f.online();
  const session = {id:await f.app.sessions.create('order test'),permission:'full'};
  const faults=[];
  let n=80000, count=0;
  f.setAction((r,s)=>{
    if(r.action!=='send_group_msg')return false;
    s.send(JSON.stringify({status:'ok',retcode:0,data:{message_id:++n},echo:r.echo}));return true;
  });
  const invoke=async (messageId,target,send=false,inspect=false)=>{
    await writeFile(log,''); const before=f.calls.length;
    const r=await f.app.tools.call('qq_send_voice',{messageId,...target,path:file},session);
    const wire=f.calls.slice(before).filter(c=>['send_private_msg','send_group_msg'].includes(c.action))
      .map(c=>[c.action,c.params.user_id??c.params.group_id]);
    const steps=(await readFile(log,'utf8')).split('\n').filter(Boolean);
    console.log(JSON.stringify({messageId,steps,wire,status:r.result?.status,error:r.result?.error??r.error}));
    assert.equal(r.ok,true);
    assert.equal(r.result.confirmed,send);
    assert.deepEqual(wire,send?[[target.userId?'send_private_msg':'send_group_msg',Number(target.userId??target.groupId)]]:[]);
    if(send)assert.ok(steps.includes('readFile-32044'));
    if(!send&&!inspect&&steps.includes('readFile-32044')) faults.push(messageId);
  };
  await invoke('no-receiver',{groupId:'400004'});
  const life=new AbortController();t.after(()=>life.abort());
  await f.app.runtime.services.get('qq').value.registerGroupReceiver(()=>{}, {
    signal:life.signal, allowsGroup:async id=>{
      const allow=id==='400004'||(id==='600006'&&++count===1);
      await appendFile(log,'group-'+(allow?'allow':'deny')+'\n');return allow;
    }
  });
  await invoke('friend',{userId:'200002'},true);
  await invoke('group',{groupId:'400004'},true);
  await invoke('invalid',{userId:'abc'});
  await invoke('denied-friend',{userId:'500005'});
  await invoke('self-whitelisted',{userId:'100001'});
  await invoke('denied-group',{groupId:'500005'});
  await invoke('revoke-before-submit',{groupId:'600006'},false,true);
  assert.ok(count>=2);
  for(const dirs of [[],[dir]]) {
    const saved=await f.save({voiceSendDirs:dirs});
    assert.equal(saved.status,200);await f.online();
    assert.deepEqual((await f.configFile()).voiceSendDirs,dirs);
    await invoke(dirs.length?'regrant':'clear',{userId:'200002'},!!dirs.length);
  }
  assert.deepEqual(faults,[],'A recipient already denied must not cause a WAV content read');
});
