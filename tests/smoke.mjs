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
  child = spawn(executable, ['--headless','--no-adb','--exit-on-eof'], {
    windowsHide: true, env: {...process.env, PHONEBOX_TEST_PROFILE:dir},
    stdio:['pipe','pipe','inherit'],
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
    const closed=once(child,'close');
    const fallback=setTimeout(()=>child.kill(),8000);
    child.stdin.end();
    try {
      const [code]=await closed;
      assert.equal(code,0,'Agent must shut down cleanly');
    } finally {
      clearTimeout(fallback);
    }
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
async function mobile(path,body,expected=200,protocol='3'){
  return new Promise((resolve,reject)=>{
    // The only non-pinned request probes our own loopback listener, without credentials.
    const req=request(endpoint+path,{
      agent:false, method:body?'POST':'GET',
      ...(leaf ? {ca:leaf.pem} : {rejectUnauthorized:false}),
      headers:{'X-PhoneBox-Protocol':protocol,...(leaf?auth(credential):{}),'Content-Type':'application/json'}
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
  assert.equal((await fetch(editor+'/api/discord')).status,403);
  assert.equal((await fetch(editor+'/api/discord',{method:'DELETE',headers:auth(credential)})).status,403);
  const disabled={status:'disabled',revision:0,clientId:null,channel:null,mute:null,deaf:null};
  assert.deepEqual(await admin('discord'), disabled);
  await admin('discord',{},400);
  await admin('discord',{clientId:'invalid',clientSecret:'dummy'},400);
  await admin('discord/voice',{action:'mute',value:true,revision:0},503);
  await admin('discord/voice',{action:'mute',value:false,revision:123},409);
  await admin('discord/voice',{action:'other',value:true,revision:0},422);
  const removed=await fetch(editor+'/api/discord',{method:'DELETE',headers:auth(token)});
  assert.equal(removed.status,200);
  assert.deepEqual(await removed.json(),{...disabled,revision:1});
  assert.equal((await fetch(editor+'/api/state',{headers:{...auth(token),Origin:'https://example.org'}})).status,403);
  const initial=await admin('state');
  assert.equal(initial.paired,false);
  assert.equal(initial.catalog.length,48);
  assert.equal(new Set(initial.catalog.map(d=>d.id)).size,48);
  const sensors=initial.catalog.filter(item=>item.intervals);
  assert.equal(initial.catalog.filter(item=>item.group==='Discord').length,10);
  assert.equal(sensors.length,35);
  await mobile('/layout',null,403);
  await mobile('/api/discord',null,404);
  await mobile('/pair',{name:'Test phone',token:credential},202);
  const expected=createHash('sha256').update(leaf.raw).update(credential).digest('hex').slice(0,8).toUpperCase();
  assert.equal((await admin('state')).pending.code,expected);
  await admin('approve',{code:'wrong'},403);
  await admin('approve',{code:expected});
  const layout=await mobile('/layout');
  assert.equal(layout.version,1);
  const samples=[];
  socket=new WebSocket(endpoint.replace("https:", "wss:")+"/events",{headers:{...auth(credential),'X-PhoneBox-Protocol':'3'},ca:leaf.pem});
  socket.on('message',data=>samples.push(JSON.parse(data)));
  socket.on('error',e=>{throw e});
  await until(()=>samples.some(s=>s.type==='metrics'));
  const stats=samples.find(s=>s.type==='metrics').metrics;
  assert.ok(stats.totalMiB>0 && stats.usedMiB>0 && stats.totalMiB>=stats.usedMiB);
  assert.ok([stats.cpu,stats.ram].every(v=>v>=0&&v<=100));
  console.log('Live Windows metrics',stats);
  await admin('publish',{...layout,cards:[]},400);
  await admin('publish',{...layout,orientation:'diagonal'},422);
  layout.orientation='reverseLandscape';
  layout.cards.push({...layout.cards[0],id:'test-card',label:'Тест'});
  await admin('publish',layout);
  await admin('publish',layout,409);
  await until(()=>samples.some(s=>s.type==='layout' && s.version===2));
  assert.equal((await mobile('/layout')).cards.length,3);
  const closed=once(socket,'close');socket.close();await closed;
  await stop();
  await start();
  assert.equal((await mobile('/layout')).version,2);
  assert.equal((await mobile('/layout')).orientation,'reverseLandscape');
  await mobile('/layout',null,426,'2');
  await admin('publish',{version:2,cards:layout.cards});
  // An active legacy client must not be sent a layout that it cannot render.
  const legacy=new WebSocket(endpoint.replace('https:', 'wss:')+'/events',{headers:auth(credential),ca:leaf.pem});
  await once(legacy,'open');
  await until(async()=> (await admin('state')).panelProtocol===1);
  const extended={version:3,cards:[{...layout.cards[0],metric:'gpu'}]};
  await admin('publish',extended,426);
  const legacyClosed=once(legacy,'close');
  legacy.close();await legacyClosed;
  socket=new WebSocket(endpoint.replace("https:", "wss:")+"/events",{headers:{...auth(credential),'X-PhoneBox-Protocol':'2'},ca:leaf.pem});
  socket.on('message',data=>samples.push(JSON.parse(data)));
  await once(socket,'open');
  await until(async()=> (await admin('state')).panelProtocol===2);
  await admin('publish',{version:3,cards:[{...layout.cards[0],metric:'process.watch',process:'../file.exe'}]},400);
  const mediaCards=initial.catalog.filter(item=>item.group==='Media').map(({id:metric,label,color,bar},i)=>({id:'m'+i,metric,label,color,bar}));
  await admin('publish',{version:3,cards:mediaCards},426);
  let version=3;
  const unavailable=[];
  // No process names or titles in logs. Feed the full catalog in 12-card pages.
  for(let i=0;i<sensors.length;i+=12){
    const cards=sensors.slice(i,i+12).map(({id:metric,label,color,bar},j)=>({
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
  const v2Closed=once(socket,'close');
  socket.close();await v2Closed;
  const frames=[];
  socket=new WebSocket(endpoint.replace("https:", "wss:")+"/events",{headers:{...auth(credential),'X-PhoneBox-Protocol':'3'},ca:leaf.pem});
  socket.on('message',(data,binary)=>binary?frames.push(data):samples.push(JSON.parse(data)));
  await once(socket,'open');
  await until(async()=> (await admin('state')).panelProtocol===3);
  const command={type:'command',action:'pause',target:'nonexistent-session'};
  socket.send(JSON.stringify({...command,id:1,version}));
  await until(()=>samples.some(s=>s.type==='ack'&&s.id===1&&!s.ok));
  await admin('publish',{version,cards:mediaCards});
  await mobile('/layout',null,426,'2');
  await until(()=>samples.some(s=>s.type==='media'));
  const {player,mixer}=samples.find(s=>s.type==='media').media;
  if(player)assert.ok(Array.isArray(player.controls)&&player.id.length>0);
  if(mixer)assert.ok(mixer.master.volume>=0 && mixer.master.volume<=100 && Array.isArray(mixer.apps));
  // Never perform a real media action on a developer's machine.
  socket.send(JSON.stringify({...command,id:2,version:version+1}));
  await until(()=>samples.some(s=>s.type==='ack'&&s.id===2&&!s.ok));
  await delay(50);
  socket.send(JSON.stringify({...command,id:3,version}));
  await until(()=>samples.some(s=>s.type==='ack'&&s.id===3&&!s.ok));
  assert.equal(frames.length,0);
  if(process.env.PHONEBOX_TEST_SPECTRUM==='1'){
    socket.send(JSON.stringify({type:'spectrum',visible:true}));
    await until(()=>frames.length>0);
    assert.ok(frames.every(b=>b[0]===1 && [1,33].includes(b.length)));
    if(frames[0].length===33)await until(()=>frames.length>=5);
    socket.send(JSON.stringify({type:'spectrum',visible:false}));
    await delay(180);
    const count=frames.length;
    await delay(250);
    assert.equal(frames.length,count);
    console.log('Spectrum frame bytes:', frames[0].length,'frames before pause:',count);
  }
  console.log('Media: player available',!!player,'mixer available',!!mixer,'audio sessions',mixer?.apps.length);
  version++;
  const monitoring={profile:'custom',minutes:1,hidden:'hybrid',disconnected:false,rules:{
    'ram.used':{mode:'always',intervalMs:500},
    'ram.free':{mode:'visible',intervalMs:500},
    cpu:{mode:'off'}
  }};
  const charts=['ram.used','ram.free','cpu'].map((metric,i)=>({
    ...layout.cards[0], id:'chart'+i, metric, chart:true
  }));
  const chartLayout={version,cards:charts,monitoring};
  await admin('publish',chartLayout,426);
  const v3Closed=once(socket,'close');socket.close();await v3Closed;
  await until(async()=>!(await admin('state')).connected);
  await admin('publish',{...chartLayout,monitoring:{...monitoring,minutes:61}},400);
  await admin('publish',{...chartLayout,cards:[{...charts[0],metric:'cpu.model'}]},400);
  await admin('publish',chartLayout);
  version++;
  await mobile('/layout',null,426,'3');
  const points=[];
  const subscribe=(visible,cards=visible?charts.map(c=>c.id):[],revision=version)=>
    socket.send(JSON.stringify({type:'visibility',visible,cards,version:revision}));
  async function openPanel(protocol=4){
    socket=new WebSocket(endpoint.replace('https:', 'wss:')+'/events',{headers:{...auth(credential),'X-PhoneBox-Protocol':String(protocol)},ca:leaf.pem});
    socket.on('message',data=>{
      const event=JSON.parse(data);
      if(event.type==='metrics')points.push(event.metrics.values);
    });
    await once(socket,'open');
    await until(async()=> (await admin('state')).panelProtocol===protocol);
  }
  await openPanel();
  subscribe(true,['chart0'],version-1);
  subscribe(true,['unknown']);
  await delay(180);
  assert.equal(points.length,0,'wait for valid visibility');
  subscribe(true);
  await until(()=>points.length>=3);
  const prior=points.at(-1);
  const series=(p,id)=>p[id].series;
  assert.equal(prior.cpu.value,null);
  assert.equal(prior.cpu.series,undefined);
  assert.ok(series(prior,'ram.used').length>=3);
  subscribe(false);
  await delay(150);
  const stopped=points.length;
  await delay(1250);
  assert.equal(points.length,stopped,'no frames to a hidden screen');
  subscribe(true);
  await until(()=>points.length>stopped);
  const resumed=points.at(-1);
  const tail=(key)=>series(resumed,key).slice(series(prior,key).length);
  assert.ok(series(resumed,'ram.used').length>=series(prior,'ram.used').length+2);
  assert.ok(!tail('ram.used').some(([,v])=>v===null));
  assert.ok(tail('ram.free').some(([,v])=>v===null));
  subscribe(true,['chart0']);
  await until(()=>points.at(-1)['ram.free'].value===null);
  const end=once(socket,'close');socket.close();await end;
  await until(async()=>!(await admin('state')).connected);
  await delay(700);
  const beforeReconnect=points.length;
  await openPanel();subscribe(true);
  await until(()=>points.length>beforeReconnect);
  assert.ok(series(points.at(-1),'ram.used').slice(series(resumed,'ram.used').length).some(([,v])=>v===null),'gap after USB loss');
  // Re-publishing a label must not interrupt an always-on source while
  // the client fetches the new layout and recomputes intersections.
  const continuous=series(points.at(-1),'ram.used').length;
  charts[0].label='Память';
  await admin('publish',{version,cards:charts,monitoring});
  version++;
  await delay(650);
  const beforeReady=points.length;
  subscribe(true);
  await until(()=>points.length>beforeReady);
  const appended=series(points.at(-1),'ram.used').slice(continuous);
  assert.ok(appended.length && appended.every(([,v])=>v!==null),'always survives re-publication');
  console.log('PASS: v4 visibility, hybrid pause, independent history, USB gap, legacy rejection');
  const rect={x:25,y:50,w:975,h:950};
  const wide={...charts[1],id:'wide',label:'Горизонтально',rect};
  const dual={version,cards:[charts[0]],landscape:[wide],monitoring};
  await admin('publish',dual,426);
  const closed4=once(socket,'close');socket.close();await closed4;
  await until(async()=>!(await admin('state')).connected);
  await openPanel(5);
  for(const bad of [
    [], [{...wide,id:charts[0].id}], [{...wide,rect:{...rect,w:976}}],
    [{...wide,rect:{...rect,h:149}}], [wide,charts[2]],
  ]) await admin('publish',{...dual,landscape:bad},400);
  await admin('publish',dual);
  version++;
  await mobile('/layout',null,426,'4');
  assert.deepEqual((await mobile('/layout',null,200,'5')).landscape,[wide]);
  points.length=0;
  subscribe(true,['wide']);
  await until(()=>points.at(-1)?.['ram.free']?.value>0);
  subscribe(true,[charts[0].id]);
  await until(()=>points.at(-1)?.['ram.free']?.value===null);
  assert.ok(points.at(-1)['ram.used'].value>0);
  console.log('PASS: v5 layouts, geometry, orientation subscriptions, rejection by older panels');
  const discordCard={id:'voice',metric:'discord.voice',label:'Голос',bar:false,color:'#a9a3fa',parts:['controls','channel']};
  const withDiscord={version,cards:[discordCard,charts[0]],landscape:[wide],monitoring};
  await admin('publish',withDiscord,426);
  const closed5=once(socket,'close');socket.close();await closed5;
  await until(async()=>!(await admin('state')).connected);
  await openPanel(6);
  const discordFrames=[];
  socket.on('message',data=>discordFrames.push(JSON.parse(data)));
  await admin('publish',{...withDiscord,cards:[{...discordCard,parts:['unknown']}]},422);
  for(const parts of [[],['controls','controls']]){
    await admin('publish',{...withDiscord,cards:[{...discordCard,parts}]},400);
  }
  await admin('publish',{...withDiscord,cards:[{...discordCard,metric:'discord.mute'}]},400);
  await admin('publish',withDiscord);
  version++;
  await mobile('/layout',null,426,'5');
  assert.deepEqual((await mobile('/layout',null,200,'6')).cards,withDiscord.cards);
  subscribe(true,['wide']);
  await delay(350);
  assert.ok(!discordFrames.some(f=>f.type==='discord'));
  subscribe(true,['voice']);
  await until(()=>discordFrames.some(f=>f.type==='discord'));
  const packet=discordFrames.find(f=>f.type==='discord');
  assert.equal(packet.version,version);
  assert.equal(packet.discord.status,'disabled');
  assert.equal(packet.discord.clientId,undefined);
  const action={type:'discordCommand',version,card:'voice',revision:packet.discord.revision,action:'mute',target:'',value:1};
  socket.send(JSON.stringify({...action,id:1}));
  await until(()=>discordFrames.some(f=>f.type==='ack' && f.id===1 && !f.ok));
  subscribe(false);
  socket.send(JSON.stringify({...action,id:2}));
  await until(()=>discordFrames.some(f=>f.type==='ack' && f.id===2 && !f.ok));
  console.log('PASS: v6 Discord layout, visibility, command rejection, protocol fallback');
  await admin('revoke',{});
  await until(()=>socket.readyState===WebSocket.CLOSED);
  await mobile('/layout',null,403);
  await stop();
  await start();
  await mobile('/layout',null,403);
  const persisted=await admin('state');
  assert.deepEqual(persisted.layout.cards,withDiscord.cards);
  assert.deepEqual(persisted.layout.landscape,[wide]);
  assert.deepEqual(persisted.layout.monitoring,monitoring);
  await until(async()=> (await admin('state')).metrics?.values?.['ram.used']?.series?.length>0);
  assert.ok((await admin('state')).metrics.values['ram.used'].series.length<=2,'history stays in memory');
  console.log('PASS: auth, pairing, WSS, CPU/RAM, layout validation, publish, restart, revocation');
}finally{
  socket?.terminate();
  await stop();
  await unlink(join(dir,'profile.db')).catch(()=>{});
  await rmdir(dir).catch(()=>{});
}
