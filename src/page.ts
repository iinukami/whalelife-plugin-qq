/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { externalOnly } from './config.ts';

export const page = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>QQ</title>
<style>:root{color-scheme:light dark;font:15px/1.65 system-ui,sans-serif}body{margin:0;padding:28px;background:#f4f7fb;color:#17314a}main{max-width:880px;margin:auto}h1{font-size:26px;margin:0}header p{color:#526c80;margin-top:6px}.card{background:white;border:1px solid #dce5ed;border-radius:14px;padding:22px;margin:20px 0}.grid{display:grid;grid-template-columns:1fr 1fr;gap:18px;align-items:start}label{display:grid;gap:6px}input,select,textarea,button{font:inherit;padding:9px 12px;border:1px solid #c5d4df;border-radius:7px;box-sizing:border-box;width:100%;background:white;color:#17314a}textarea{min-height:90px}small{color:#526c80}.wide{grid-column:1/-1}.check{display:flex;align-items:center;gap:9px}.check input{width:auto}button{cursor:pointer;width:auto;background:#176d88;color:white;border:0}button:disabled{opacity:.5}.actions{display:flex;flex-wrap:wrap;gap:12px;align-items:center}.secondary{background:#e8eff5;color:#17314a}#notice{white-space:pre-wrap}#status{font-weight:600}#recent{padding:0;list-style:none;font-size:13px}#recent li{padding:9px 0;border-bottom:1px solid #edf1f5}details summary{cursor:pointer}code{font-size:13px} @media(max-width:600px){body{padding:14px}.grid{grid-template-columns:1fr}}@media(prefers-color-scheme:dark){body{background:#101923;color:#deebf6}.card{background:#172532;border-color:#304555}input,select,textarea{background:#101e2a;color:#deebf6;border-color:#415869}small,header p{color:#9fb5c7}.secondary{background:#304555;color:#deebf6}}</style></head><body><main>
<style>[hidden]{display:none!important}</style><header><h1>QQ</h1><p>QQ 私聊使用主干「使用配置」当前选中的人格。切换人格后，下一轮私聊沿用原会话。首次配置完成后再开启连接。</p></header>
<section class="card"><div id="status" role="status">正在读取状态…</div><small>只接收白名单好友私聊。${externalOnly ? 'Linux 需要已登录的 OneBot v11 服务，可运行在本机或其他设备上。</small>' : `桌面模式与 QQ 窗口共用登录，关闭插件后桌面 QQ 仍可正常使用。</small><div id="attachPanel" hidden><p>读取当前已登录的桌面 QQ，选择账号后连接。首次读取可能需要几十秒。</p><button class="secondary" id="scanDesktop" type="button">刷新账号列表</button><label>当前在线的 QQ<select id="desktopAccounts"><option value="">请先刷新账号列表</option></select></label><button id="connectDesktop" type="button">连接所选 QQ</button><p id="attachNotice" role="status"></p></div><div id="desktopPanel" hidden><p>首次接入：正常退出桌面 QQ，再点下方按钮重新打开；在 QQ 窗口选择机器人账号登录。之后插件连接同一个 QQ，无需另扫一份二维码。</p><button class="secondary" id="openDesktop" type="button">打开桌面 QQ</button><p id="desktopNotice" role="status"></p></div><div id="loginPanel" hidden><h2>独立后台 QQ 扫码登录</h2><p id="loginHint" role="status"></p><img id="loginQR" width="240" height="240" alt="QQ 登录二维码" hidden><p><button class="secondary" id="refreshQR" type="button">刷新登录二维码</button></p></div>`}<ul id="recent"></ul></section>
<form id="form"><section class="card"><h2>连接与会话</h2><div class="grid">
<label class="wide">连接方式<select id="connectionMode">${externalOnly ? '<option value="external">连接已有 OneBot v11 服务</option>' : `<option value="attach">连接已登录的 QQ · 选择账号</option><option value="desktop">从插件启动桌面 QQ · 原有方式</option><option value="external">连接已有 SnowLuma / OneBot</option><option value="managed">独立后台 QQ · 旧版兼容</option>`}</select><small id="modeHint"></small></label>
${externalOnly ? '' : `<label class="wide">桌面 QQ 程序路径<input id="qqPath" placeholder="留空自动查找已安装的 QQ" autocomplete="off"><small>填写 QQ.exe 的完整路径；使用桌面原有登录资料。</small></label>`}
<label class="wide">OneBot 正向 WebSocket 地址<input id="wsUrl" placeholder="ws://127.0.0.1:3001/" autocomplete="off"><small>使用同时提供动作和事件的连接地址，通常以 / 结尾。</small></label>
<label>机器人 QQ 号<input id="accountId" inputmode="numeric" autocomplete="off"><small id="accountHint"></small></label>
<label>访问令牌<input id="accessToken" type="password" autocomplete="new-password" placeholder="留空保留已保存令牌"><small id="tokenState"></small></label>
<label class="check wide"><input id="clearToken" type="checkbox">清除已保存令牌</label>
<label>工具权限<select id="permission"><option value="off">off · 不执行工具</option><option value="ask">ask · 仅直接允许的工具</option><option value="full">full · 执行已授权工具</option></select><small>ask 当前没有交互审批队列，需批准的调用会被拒绝。</small></label>
<div class="wide"><label class="check"><input id="showReplyReasoning" type="checkbox" aria-describedby="reasoningHint">显示公开思考</label><small id="reasoningHint">主干开启渠道思考展示时，QQ 私聊会在回复后单独显示公开思考。</small></div>
<div class="wide"><label class="check"><input id="voiceOnlyReply" type="checkbox" aria-describedby="voiceOnlyHint">纯语音回复</label><small id="voiceOnlyHint">仅限私聊。当 qq_say 成功用语音回复你时，省略随后的文字。不会强制每次都发语音。需要文字时，在消息末尾加「+文字」。旧版主干仍按原方式回复。</small></div>
<label class="wide">私聊白名单<textarea id="allowedUsers" placeholder="每行一个 QQ 号"></textarea><small>这些好友共用网页当前会话的历史和记忆，网页切换后下一条消息跟随；旧版主干保留原有独立会话。</small></label></div></section>
<section class="card"><h2>消息分段</h2><label class="check"><input id="segEnabled" type="checkbox">启用正则分段回复</label><div id="segOptions" hidden><div class="grid">
<label class="check wide"><input id="segOnlyLLM" type="checkbox">仅对 LLM 结果分段</label>
<label>间隔方法<select id="segIntervalMethod"><option value="random">random · 随机时间</option><option value="log">log · 根据消息长度</option></select></label>
<label id="segIntervalLabel">随机间隔时间（秒）<input id="segInterval" placeholder="1.5,3.5"><small>最小值,最大值；每段发送前等待，允许 0–60 秒。</small></label>
<label id="segLogLabel" hidden>对数底数<input id="segLogBase" type="number" step="any" min="1" max="100"><small>按字数计算，附加 0–0.5 秒随机时间，最长 60 秒。</small></label>
<label class="wide">分段回复字数阈值<input id="segMaxLength" type="number" min="1" max="32000"><small>回复总长度不超过此值才按正则分段，默认 150；更长的回复沿用原发送方式。</small></label>
<label class="wide">分段正则表达式<input id="segRegex" autocomplete="off" spellcheck="false"><small>每次完整匹配作为一段，未匹配的文字会保留。使用 JavaScript 正则内容，不加两侧斜杠；支持跨行匹配。</small></label>
<label class="wide">内容过滤正则表达式<input id="segCleanupRegex" autocomplete="off" spellcheck="false"><small>从每段中移除匹配内容；例如 [。？！] 去掉句末标点。留空保留全部内容，过滤后为空的段不发送。</small></label>
</div></div><p><small>仅改变 QQ 的发送形式，网页会话仍保存完整回复。原有 1500 字长度保护与最小发送间隔继续生效；关闭插件会取消尚未发送的段落。</small></p>
<details><summary>分段效果预览</summary><label>示例文本<textarea id="segPreviewText">你好！今天过得怎么样？我在这里陪你～</textarea></label><p><button class="secondary" id="segPreview" type="button">预览分段</button></p><p id="segPreviewNotice" role="status"></p><ol id="segPreviewResult" style="white-space:pre-wrap"></ol><small>使用表单中的设置预览，不保存、不调用模型、不发送 QQ 消息。</small></details></section>
<section class="card"><h2>连续来信</h2><label class="check"><input id="mergeIncoming" type="checkbox">回复前合并同一好友的连续来信</label><p><small id="mergeStatus"></small></p><small>首条立即开始处理，后续补充进入同一轮。提前接话仍可补充；正式文字或图片开始发送后，新消息进入下一轮。图片和语音需先完成识别。</small></section>
<section class="card"><h2>图库</h2><label id="galleryOptions" class="check"><input id="galleryEnabled" type="checkbox">使用图库收藏与发送图片</label><p><small id="galleryStatus"></small></p>
<label>表情包使用频率<select id="memeFrequency" aria-describedby="memeHint">
<option value="off">关闭 · 仅在你明确要求时发送</option>
<option value="natural" selected>自然 · 沿用原有聊天习惯</option>
<option value="active">活跃 · 表达情绪或开玩笑时主动考虑</option>
<option value="frequent">频繁 · 日常闲聊时也常考虑</option>
</select><small id="memeHint">图库可用时，模型会结合聊天内容和这项偏好决定是否发送表情包。普通图片仍可按需发送。</small></label></section>
<section class="card"><label>视频分享方式<select id="videoShareFormat"><option value="card">图文卡（封面＋标题＋链接）</option><option value="miniapp">小程序</option></select><small>小程序分享的部分视频可能无法播放，遇到这种情况可切换为图文卡。</small></label></section>
<section class="card"><h2>图片、语音与视频理解</h2>
<p id="videoStatus" role="status"></p>
<small>好友发来的 MP4 或 WebM 会临时保存在「视听理解」，不会自动收藏。采样方式、帧数上限、分析时长和对白转写跟随该插件的设置。画面沿用下方看图设置。</small>
<div class="grid">
<label class="wide">辅助看图模型<select id="visionModelId"></select><small>支持渠道附图的主干会先让当前对话模型看图，仅在它明确不支持图片时才调用这里选的模型。旧主干直接使用辅助模型。可选择支持视觉的 OpenAI 兼容模型，或留空。辅助描述默认输出上限为 2048 token。</small></label>
<label>语音识别方式<select id="speechMode"><option value="platform">协议端语音转写</option><option value="model">使用语音识别模型</option></select></label>
<label>语音识别模型<select id="sttModelId"></select><small>协议端不支持转写时，可选择独立 STT 模型。</small></label></div>
<p><small>识别失败会显示在处理状态中，不会把未识别的媒体当作已理解。识别调用有独立费用，暂未汇总到主干会话用量。</small></p></section>
<section class="card"><details><summary>连接与媒体限制</summary><div class="grid">
<label>请求超时（毫秒）<input id="requestTimeoutMs" type="number" min="1000" max="120000"></label>
<label>最长重连间隔（毫秒）<input id="reconnectMaxMs" type="number" min="1000" max="120000"></label>
<label>回复分段间隔（毫秒）<input id="minReplyIntervalMs" type="number" min="0" max="60000"></label>
<label>消息文字上限<input id="maxMessageChars" type="number" min="100" max="32000"></label>
<label>媒体大小上限（字节）<input id="maxMediaBytes" type="number" min="1024" max="26214400"></label>
<label>单条消息媒体数量<input id="maxMediaItems" type="number" min="1" max="16"></label>
<label class="wide">允许的媒体域名<textarea id="mediaHosts"></textarea><small>每行一个域名，允许其子域名。媒体地址不接受本地文件路径和重定向。</small></label><label class="wide">允许发送语音的目录<textarea id="voiceSendDirs"></textarea><small>每行一个绝对路径目录。qq_send_voice 只发送这些目录里的 .wav 普通文件；留空则不允许发送语音。</small></label></div></details></section>
<section class="card"><label class="check"><input id="enabled" type="checkbox">启用 QQ 私聊</label><p><small>关闭开关并保存或停用插件，会停止机器人回复，${externalOnly ? '外部 OneBot 服务会继续运行。' : '保留桌面 QQ 登录。只有独立后台模式会同时关闭其专用进程。'}只调整公开思考、图库开关或表情包使用频率时，QQ 会保持连接。保存其他设置会取消正在处理的任务。</small></p><div class="actions"><button id="save" type="submit">保存设置</button><button class="secondary" id="refresh" type="button">刷新状态与设置</button><button type="button" class="secondary" id="discard" hidden>放弃未保存的修改并重新读取</button></div><p id="notice" role="status"></p></section></form>
</main><script src="/plugins/qq/settings.js"></script></body></html>`;

export const script = `const byId=id=>document.getElementById(id);let revision='',current={};
const api=async(path,body)=>{const r=await fetch('/plugins/qq/'+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});const v=await r.json();if(!r.ok){const error=Error(v.error||'请求失败');error.status=r.status;error.code=v.code||'';throw error}return v};
const fields=['connectionMode',${externalOnly ? '' : "'qqPath',"}'wsUrl','accountId','permission','memeFrequency','videoShareFormat','visionModelId','speechMode','sttModelId','requestTimeoutMs','reconnectMaxMs','minReplyIntervalMs','maxMessageChars','maxMediaBytes','maxMediaItems'];
function segmentation(){return {enabled:byId('segEnabled').checked,onlyLLMResult:byId('segOnlyLLM').checked,maxLength:Number(byId('segMaxLength').value),regex:byId('segRegex').value,cleanupRegex:byId('segCleanupRegex').value,intervalMethod:byId('segIntervalMethod').value,interval:byId('segInterval').value,logBase:Number(byId('segLogBase').value)}}
function segmentationMode(){byId('segOptions').hidden=!byId('segEnabled').checked;byId('segIntervalLabel').hidden=byId('segIntervalMethod').value!=='random';byId('segLogLabel').hidden=byId('segIntervalMethod').value!=='log'}
function loadSegmentation(v){byId('segEnabled').checked=v.enabled;byId('segOnlyLLM').checked=v.onlyLLMResult;for(const [id,key] of [['segMaxLength','maxLength'],['segRegex','regex'],['segCleanupRegex','cleanupRegex'],['segIntervalMethod','intervalMethod'],['segInterval','interval'],['segLogBase','logBase']])byId(id).value=v[key];segmentationMode()}
${externalOnly ? `function mode(){byId('modeHint').textContent='本机回环地址可用 ws://，局域网和远程地址请用 wss://。令牌请填在下方，不要写进地址。';byId('accountHint').textContent='填写 OneBot 服务已登录的机器人 QQ 号。'}` : `function mode(){const m=byId('connectionMode').value;for(const id of ['wsUrl','accessToken','clearToken'])byId(id).closest('label').style.display=m==='external'?'':'none';byId('qqPath').closest('label').style.display=m==='desktop'?'':'none';byId('desktopPanel').hidden=m!=='desktop';byId('attachPanel').hidden=m!=='attach';byId('accountId').readOnly=m==='attach';byId('modeHint').textContent=m==='attach'?'选择已经登录的桌面账号，共用现有登录；关闭连接不会退出桌面 QQ。':m==='desktop'?'与桌面 QQ 共用同一个账号和登录，插件启停不退出桌面 QQ。':m==='managed'?'另开一个后台 QQ，使用独立登录资料；同账号可能与桌面登录冲突。':'连接已经运行的协议端；插件不管理外部程序的启停。';byId('accountHint').textContent=m==='attach'?'连接时自动填入所选账号。':m==='managed'?'可留空，扫码后识别；填写后只允许该账号登录。':'填写桌面或已有协议端实际登录的机器人 QQ 号。';}`}
function options(id,items){const s=byId(id);s.replaceChildren(new Option(id==='visionModelId'?'未配置辅助模型':'请选择',''));for(const x of items)s.add(new Option(x.name,x.id));}
function status(v){byId('videoStatus').textContent=v.videoAvailable?'已连接视听理解，可接收视频。':'视频识别暂不可用，请安装并启用视听理解。文字、图片和语音条仍可使用。';byId('mergeStatus').textContent=v.incomingMerge?.supported===false?'当前宿主不支持处理中追加，仍按原方式逐条回复。':v.incomingMerge?.enabled===false?'已关闭合并，按原方式逐条回复。':v.incomingMerge?.supported?'已启用处理中追加。':'连接后检查可用性。';byId("galleryOptions").hidden=v.mediaBridge?.mode!=="builtin";byId("galleryStatus").textContent=v.mediaBridge?.active?"图库可用：她可以收藏和发送图片，动图保留原图。":v.mediaBridge?.mode==="legacy"?"旧宿主通过插件管理启停图库接入。":v.mediaBridge?.enabled===false?"已关闭 QQ 的图库使用，识图和聊天仍可使用。":"图库暂不可用，启用或恢复图库后会自动接入；识图和聊天仍可使用。";const names={online:'已连接',connecting:'连接中',disconnected:'等待连接',stopped:'已停止',unconfigured:'等待配置',disabled:'连接已关闭',preparing:'正在校验托管组件',starting:'正在启动托管组件',waiting_login:'等待 QQ 扫码登录',failed:'托管组件已停止'};byId('status').textContent=(names[v.state]||v.state)+(v.engine?.accountId?' · QQ '+v.engine.accountId:'')+(v.error?' · '+v.error:'');${externalOnly ? '' : `const waiting=v.engine?.state==='waiting_login',qr=waiting?v.engine.qrCode:'';byId('loginPanel').hidden=!['preparing','starting','waiting_login'].includes(v.engine?.state);byId('refreshQR').disabled=!waiting;byId('loginQR').hidden=!qr;byId('loginHint').textContent=[v.engine?.loginNotice,qr?'请用机器人账号的手机 QQ 扫码，并在手机上确认登录。':(v.engine?.error||(waiting?'二维码尚未生成，可点击下方按钮重新获取。':'正在准备扫码登录，请稍候…'))].filter(Boolean).join(' ');if(qr)byId('loginQR').src=qr;else byId('loginQR').removeAttribute('src');`}byId('recent').replaceChildren(...(v.recent||[]).slice(0,6).map(n=>{const li=document.createElement('li');li.textContent=new Date(n.at).toLocaleTimeString()+' · '+n.status+(n.messageId?' · 消息 '+n.messageId:'')+(n.detail?' · '+n.detail:'');return li}));}
function applySettings(v){current=v.config;revision=v.revision;options('visionModelId',v.models.filter(m=>['chat','custom'].includes(m.type)));options('sttModelId',v.models.filter(m=>m.type==='stt'));for(const key of fields)byId(key).value=current[key];byId('allowedUsers').value=current.allowedUsers.join('\\n');byId('mediaHosts').value=current.mediaHosts.join('\\n');byId('voiceSendDirs').value=(current.voiceSendDirs||[]).join('\\n');byId('enabled').checked=current.enabled;byId('galleryEnabled').checked=current.galleryEnabled!==false;byId('mergeIncoming').checked=current.mergeIncoming!==false;byId('showReplyReasoning').checked=current.showReplyReasoning!==false;byId('tokenState').textContent=current.hasAccessToken?'已保存令牌，留空可保留':'尚未保存令牌';loadSegmentation(current.segmentedReply);mode();status(v.status);
  byId('voiceOnlyReply').checked=current.voiceOnlyReply===true;
  byId('accessToken').value='';byId('clearToken').checked=false;
  byId('discard').hidden=true;
  baseline=otherSettings();
  verifyPending=false;
}
function readForm(){
  const config={...current,segmentedReply:segmentation()};
  delete config.hasAccessToken;
  for(const key of fields)config[key]=byId(key).type==='number'?Number(byId(key).value):byId(key).value;
  config.enabled=byId('enabled').checked;
  config.galleryEnabled=byId('galleryEnabled').checked;
  config.mergeIncoming=byId('mergeIncoming').checked;
  config.showReplyReasoning=byId('showReplyReasoning').checked;
  config.voiceOnlyReply=byId('voiceOnlyReply').checked;
  config.allowedUsers=byId('allowedUsers').value.split(/[\\s,，]+/).filter(Boolean);
  config.mediaHosts=byId('mediaHosts').value.split(/[\\s,，]+/).filter(Boolean);
  config.voiceSendDirs=byId('voiceSendDirs').value.split(/[\\r\\n]+/).map(x=>x.trim()).filter(Boolean);
  config.accessToken=byId('accessToken').value;
  return {config,clearToken:byId('clearToken').checked};
}
// 开关冲突时可以直接显示服务端的真实开关。其它修改必须由用户决定是否放弃。
function otherSettings(){
  const draft=readForm();
  delete draft.config.enabled;
  return JSON.stringify(draft);
}
let busy=false,baseline='',statusVersion=0,conflictMessage,verifyPending=false,pollInFlight=0,pollStartedAt=0,pollRun=0;
function confirmSave(savedRevision,latest){
  applySettings(latest);
  byId('notice').textContent=latest.revision!==savedRevision
    ?'设置已保存；随后其他窗口又更新了设置，已显示当前生效的配置。':'设置已保存。';
}
async function pollStatus(){
  if(busy)return;
  // 慢网：一次只等一个读取。上一笔还没回来就不再发，免得后一次轮询把前一笔判成过期
  // （5 秒一轮、读取要 5.6 秒时，自动确认永远落不了地）。超过 30 秒没回来才允许重发。
  const started=Date.now();
  if(pollInFlight&&started-pollStartedAt<30000)return;
  const run=++pollRun;
  pollInFlight=run;pollStartedAt=started;
  const version=++statusVersion;
  try{
    if(verifyPending&&!dirty()){
      const latest=await api('config');
      if(version===statusVersion&&!dirty())confirmSave(revision,latest);
      return;
    }
    const value=await api('status');
    if(version!==statusVersion)return;
    status(value);
    if(conflictMessage)byId('notice').textContent=conflictMessage();
  }catch{}
  finally{if(pollInFlight===run)pollInFlight=0}
}
function dirty(){return revision&&(otherSettings()!==baseline||byId('enabled').checked!==current.enabled)}
function lock(value){
  busy=value;
  if(value){statusVersion++;conflictMessage=undefined}
  byId('form').inert=value;
  byId('save').disabled=value||!revision;
  ${externalOnly ? '' : `byId('attachPanel').inert=value;`}
}
async function refresh(discard=false){
  if(busy)return;
  if(!discard&&dirty()){
    byId('notice').textContent='还有未保存的修改。请先保存，或确认放弃后重新读取。';
    byId('discard').hidden=false;
    return;
  }
  lock(true);
  try{
    const initial=!revision;
    applySettings(await api('config'));
    byId('notice').textContent=initial?'':'已重新读取最新设置与状态。';
  }catch(e){byId('notice').textContent=e.message}
  finally{lock(false)}
}
async function conflict(error){
  verifyPending=false;
  const note=byId('notice');
  try{
    const latest=await api('config');
    if(otherSettings()!==baseline){
      status(latest.status);
      byId('discard').hidden=false;
      conflictMessage=()=>error.message+' 当前状态：'+byId('status').textContent+'。修改未保存，已保留原表单，请先复制要保留的内容，再放弃修改并重新读取。';
    }else{
      applySettings(latest);
      conflictMessage=()=>error.message+' 已重新读取最新设置（'+byId('status').textContent+'）；刚才的修改没有保存。'+
        (latest.config.enabled?'QQ 私聊仍启用，如需关闭请取消勾选并再次保存。':'请确认后再保存。');
    }
    note.textContent=conflictMessage();
    if(latest.status.state==='connecting')setTimeout(pollStatus,150);
  }catch(e){note.textContent=error.message+' 修改未保存，读取最新设置失败：'+e.message}
}
byId('form').onsubmit=async e=>{
  e.preventDefault();
  if(busy||!revision)return;
  lock(true);
  byId('notice').textContent='正在保存设置…';
  try{
    const saved=await api('config',{revision,...readForm()});
    // revision 只标识配置，连接状态可能在同一版本内变化。
    let latest;
    try{latest=await api('config')}catch(e){
      applySettings(saved);
      verifyPending=true;
      byId('status').textContent='当前连接状态待确认';
      byId('notice').textContent='设置已保存，读取最新设置失败，表单仅显示保存回执。请刷新确认。'+e.message;
      return;
    }
    confirmSave(saved.revision,latest);
  }catch(error){
    if(error.status===409)await conflict(error);
    else byId('notice').textContent=error.message;
  }finally{lock(false)}
};
byId('refresh').onclick=()=>refresh();
byId('discard').onclick=()=>refresh(true);
byId('form').oninput=()=>{conflictMessage=undefined;byId('discard').hidden=true;byId('notice').textContent='修改尚未保存。'};
refresh();
${externalOnly ? '' : `byId('connectionMode').onchange=mode;byId('refreshQR').onclick=async()=>{byId('refreshQR').disabled=true;try{await api('refresh-qr',{});status(await api('status'));}catch(e){byId('loginHint').textContent=e.message}finally{byId('refreshQR').disabled=false}};
byId('openDesktop').onclick=async()=>{byId('openDesktop').disabled=true;try{const v=await api('desktop/open',{});byId('desktopNotice').textContent=v.online?'已连接到桌面 QQ。':'已请求打开桌面 QQ，请在 QQ 窗口登录机器人账号。';}catch(e){byId('desktopNotice').textContent=e.message}finally{byId('openDesktop').disabled=false}};
byId('scanDesktop').onclick=async()=>{byId('scanDesktop').disabled=true;byId('connectDesktop').disabled=true;byId('attachNotice').textContent='正在读取桌面 QQ…';byId('desktopAccounts').replaceChildren(new Option('请选择账号',''));try{const v=await api('desktop/accounts',{});for(const a of v.accounts){if(a.available){const option=new Option((a.nickname||'QQ')+' · '+a.accountId+' · 进程 '+a.pid,a.id);option.dataset.accountId=a.accountId;byId('desktopAccounts').add(option);}}const failed=v.accounts.filter(a=>!a.available);byId('attachNotice').textContent=v.accounts.length?(failed.length?failed.map(a=>'进程 '+a.pid+'：'+a.error).join('；'):'请选择要连接的账号。'):'没有发现正在运行的桌面 QQ，请先正常打开 QQ 并登录。';}catch(e){byId('attachNotice').textContent=e.message}finally{byId('scanDesktop').disabled=false;byId('connectDesktop').disabled=false}};
byId('connectDesktop').onclick=async()=>{
  if(busy||!revision||byId('scanDesktop').disabled)return;
  const select=byId('desktopAccounts'),id=select.value,notice=byId('attachNotice');
  if(!id){notice.textContent='请先选择账号。';return}
  if(dirty()){notice.textContent='请先保存修改或刷新设置，再连接所选账号。';return}
  const accountId=select.selectedOptions[0]?.dataset.accountId||'';
  lock(true);
  notice.textContent='正在核对账号并连接…';
  try{
    const v=await api('desktop/connect',{id,accountId,revision});
    notice.textContent='已选择 QQ '+v.accountId+'。连接状态见上方。';
    try{applySettings(await api('config'))}catch(e){notice.textContent+=' 请刷新设置：'+e.message}
  }catch(e){
    notice.textContent=e.message;
    if(e.code==='attach_stale'||e.code==='attach_changed')select.value='';
    if(e.status===409)await conflict(e);
  }finally{lock(false)}
};`}
byId('segEnabled').onchange=segmentationMode;byId('segIntervalMethod').onchange=segmentationMode;
byId('segPreview').onclick=async()=>{byId('segPreview').disabled=true;byId('segPreviewResult').replaceChildren();try{const v=await api('segmentation/preview',{text:byId('segPreviewText').value,config:segmentation()});byId('segPreviewResult').replaceChildren(...v.texts.map((text,i)=>{const li=document.createElement('li');li.textContent=text;return li}));byId('segPreviewNotice').textContent='共 '+v.texts.length+' 段，仅预览，未发送。';}catch(e){byId('segPreviewNotice').textContent=e.message}finally{byId('segPreview').disabled=false}};
const timer=setInterval(pollStatus,5000);window.addEventListener('pagehide',()=>clearInterval(timer),{once:true});`;
