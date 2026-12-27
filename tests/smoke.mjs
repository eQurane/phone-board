import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:https';
import { mkdtemp, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { WebSocket } from 'ws';
import { setTimeout as delay } from 'node:timers/promises';

const dir = await mkdtemp(join(tmpdir(), 'phonebox-smoke-'));
const executable = process.env.PHONEBOX_EXE || fileURLToPath(new URL('../target/x86_64-pc-windows-gnullvm/release/phonebox.exe', import.meta.url));
let endpoint;
let child, editor, token, leaf, socket;
const credential = randomBytes(32).toString('hex');
const auth = secret => ({Authorization:'Bearer '+secret});
async function start(){
  child = spawn(executable, ['--headless','--no-adb'], {
    windowsHide: true, env: {...process.env, PHONEBOX_TEST_PROFILE:dir},
    stdio:['ignore','pipe','inherit'],
  });
  const output = createInterface({input:child.stdout});
  const url = await Promise.race([
    once(output,'line').then(([line])=>new URL(line)),
    once(child,'exit').then(([code])=>{throw new Error('Startup failed '+code)}),
    delay(10000,null,{ref:false}).then(()=>{throw new Error('No editor address')}),
  ]);
  editor = url.origin;
  endpoint = "https://127.0.0.1:" + Number(url.searchParams.get("testPort"));
  token = url.hash.slice(1);
  assert.equal(token.length,64);
  output.close();
}
async function stop(){
  if(child && child.exitCode === null && !child.killed){
    const closed=once(child,'exit');
    child.kill();
    await closed;
  }
}
async function admin(path,body,expected=200){
  const res=await fetch(editor+'/api/'+path,{
    method:body?'POST':'GET',headers:{...auth(token),'Content-Type':'application/json'},
    body:body&&JSON.stringify(body),signal:AbortSignal.timeout(5000)
  });
  const text=await res.text();
  assert.equal(res.status,expected,path+' '+res.status+' '+text);
  return expected===200 ? JSON.parse(text):null;
}
async function mobile(path,body,expected=200){
  return new Promise((resolve,reject)=>{
    // The only non-pinned request probes our own loopback listener, without credentials.
    const req=request(endpoint+path,{
      agent:false, method:body?'POST':'GET',
      ...(leaf ? {ca:leaf.pem} : {rejectUnauthorized:false}),
      headers:{'X-PhoneBox-Protocol':'2',...(leaf?auth(credential):{}),'Content-Type':'application/json'}
    },res=>{
      const cert=res.socket.getPeerCertificate();
      if(!leaf){
        assert.equal(cert.subjectaltname,'IP Address:127.0.0.1');
        leaf={raw:cert.raw,pem:'-----BEGIN CERTIFICATE-----\n'+cert.raw.toString('base64')+'\n-----END CERTIFICATE-----'};
      }else assert.deepEqual(cert.raw,leaf.raw);
      let data='';res.setEncoding('utf8');res.on('data',s=>data+=s);
      res.on('end',()=>{try{
        assert.equal(res.statusCode,expected,path+' '+data);
        resolve(expected===200?JSON.parse(data):null);
      }catch(e){reject(e)}});
    });
    req.setTimeout(5000,()=>req.destroy(new Error('Timeout')));
    req.on('error',reject);
    req.end(body?JSON.stringify(body):undefined);
  });
}
async function until(check){
  for(let i=0;i<100;i++){if(await check())return;await delay(80)}
  throw new Error('Timeout: '+check);
}
try{
  await start();
  const html=await (await fetch(editor)).text();
  assert.match(html,/app\.js/);
  assert.equal((await fetch(editor+'/api/state')).status,403);
  assert.equal((await fetch(editor+'/api/state',{headers:{...auth(token),Origin:'https://example.org'}})).status,403);
  const initial=await admin('state');
  assert.equal(initial.paired,false);
  assert.equal(initial.catalog.length,35);
  assert.equal(new Set(initial.catalog.map(d=>d.id)).size,35);
  await mobile('/layout',null,403);
  await mobile('/pair',{name:'Test phone',token:credential},202);
  const expected=createHash('sha256').update(leaf.raw).update(credential).digest('hex').slice(0,8).toUpperCase();
  assert.equal((await admin('state')).pending.code,expected);
  await admin('approve',{code:'wrong'},403);
  await admin('approve',{code:expected});
  const layout=await mobile('/layout');
  assert.equal(layout.version,1);
  const samples=[];
  socket=new WebSocket(endpoint.replace("https:", "wss:")+"/events",{headers:{...auth(credential),'X-PhoneBox-Protocol':'2'},ca:leaf.pem});
  socket.on('message',data=>samples.push(JSON.parse(data)));
  socket.on('error',e=>{throw e});
  await until(()=>samples.some(s=>s.type==='metrics'));
  const stats=samples.find(s=>s.type==='metrics').metrics;
  assert.ok(stats.totalMiB>0 && stats.usedMiB>0 && stats.totalMiB>=stats.usedMiB);
  assert.ok([stats.cpu,stats.ram].every(v=>v>=0&&v<=100));
  console.log('Live Windows metrics',stats);
  await admin('publish',{...layout,cards:[]},400);
  layout.cards.push({...layout.cards[0],id:'test-card',label:'Тест'});
  await admin('publish',layout);
  await admin('publish',layout,409);
  await until(()=>samples.some(s=>s.type==='layout' && s.version===2));
  assert.equal((await mobile('/layout')).cards.length,3);
  const closed=once(socket,'close');socket.close();await closed;
  await stop();
  await start();
  assert.equal((await mobile('/layout')).version,2);
  // An active legacy client must not be sent a layout that it cannot render.
  const legacy=new WebSocket(endpoint.replace('https:', 'wss:')+'/events',{headers:auth(credential),ca:leaf.pem});
  await once(legacy,'open');
  await until(async()=> (await admin('state')).panelProtocol===1);
  const extended={version:2,cards:[{...layout.cards[0],metric:'gpu'}]};
  await admin('publish',extended,426);
  const legacyClosed=once(legacy,'close');
  legacy.close();await legacyClosed;
  socket=new WebSocket(endpoint.replace("https:", "wss:")+"/events",{headers:{...auth(credential),'X-PhoneBox-Protocol':'2'},ca:leaf.pem});
  socket.on('message',data=>samples.push(JSON.parse(data)));
  await once(socket,'open');
  await until(async()=> (await admin('state')).panelProtocol===2);
  await admin('publish',{version:2,cards:[{...layout.cards[0],metric:'process.watch',process:'../file.exe'}]},400);
  let version=2;
  const unavailable=[];
  // No process names or titles in logs. Feed the full catalog in 12-card pages.
  for(let i=0;i<initial.catalog.length;i+=12){
    const cards=initial.catalog.slice(i,i+12).map(({id:metric,label,color,bar},j)=>({
      id:'c'+j,metric,label,color,bar,...(metric==='process.watch'?{process:'phonebox.exe'}:{})
    }));
    const ids=cards.map(c=>c.process ? c.metric+':'+c.process : c.metric);
    await admin('publish',{version,cards});
    version++;
    await until(()=>samples.some(s=>s.type==='layout'&&s.version===version));
    assert.deepEqual((await mobile('/layout')).cards,cards);
    const findSamples=()=>samples.filter(s=>s.type==='metrics'&&ids.every(key=>key in s.metrics.values));
    await until(()=>findSamples().length>=(i===24?5:3));
    const values=findSamples().at(-1).metrics.values;
    for (const id of ids){
      const point=values[id];
      assert.equal(typeof point.unit,'string',id);
      assert.ok(point.value===null || typeof point.value==='string'||Number.isFinite(point.value),id);
      if(point.percent!==undefined)assert.ok(point.percent>=0&&point.percent<=100,id);
      if(point.value===null)unavailable.push(id);
      if(point.rows)assert.ok(point.rows.every(r=>typeof r.label==='string'&&typeof r.value==='string'),id);
    }
    assert.ok(Object.keys(values).every(id=>ids.includes(id)||id==='cpu'||id==='ram'));
    console.log('Sampled',ids.length,'metrics',ids.map(id=>id.startsWith('process')?id:(id+'='+values[id].value)).join(', '));
  }
  console.log('Unavailable on this machine:',unavailable.length?unavailable.join(', '):'none');
  await admin('revoke',{});
  await until(()=>socket.readyState===WebSocket.CLOSED);
  await mobile('/layout',null,403);
  await stop();
  await start();
  await mobile('/layout',null,403);
  console.log('PASS: auth, pairing, WSS, CPU/RAM, layout validation, publish, restart, revocation');
}finally{
  socket?.terminate();
  await stop();
  await unlink(join(dir,'profile.db')).catch(()=>{});
  await rmdir(dir).catch(()=>{});
}
