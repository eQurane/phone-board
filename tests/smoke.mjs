import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:https';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { cleanProfile } from './test-profile.cjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { WebSocket } from 'ws';
import { setTimeout as delay } from 'node:timers/promises';

const dir = await mkdtemp(join(tmpdir(), 'phoneboard-smoke-'));
const executable = process.env.PHONEBOARD_EXE || fileURLToPath(new URL('../target/x86_64-pc-windows-gnullvm/release/phoneboard.exe', import.meta.url));
let endpoint;
let child, editor, token, leaf, socket;
let credential = randomBytes(32).toString('hex');
const auth = secret => ({Authorization:'Bearer '+secret});
async function start(binary=executable,profile=dir){
  child = spawn(binary, ['--headless','--no-adb','--exit-on-eof'], {
    windowsHide: true, env: {...process.env, PHONEBOARD_TEST_PROFILE:profile, PHONEBOX_TEST_PROFILE:profile},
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
async function mobile(path,body,expected=200,protocol='10'){
  const protocolHeader = Number(protocol) < 8 ? 'x-phonebox-protocol' : 'x-phoneboard-protocol';
  return new Promise((resolve,reject)=>{
    // The only non-pinned request probes our own loopback listener, without credentials.
    const req=request(endpoint+path,{
      agent:false, method:body?'POST':'GET',
      ...(leaf ? {ca:leaf.pem} : {rejectUnauthorized:false}),
      headers:{[protocolHeader]:protocol,...(leaf?auth(credential):{}),'Content-Type':'application/json'}
    },res=>{
      const cert=res.socket.getPeerCertificate();
      if(!leaf){
        assert.equal(cert.subjectaltname,'IP Address:127.0.0.1');
        leaf={raw:cert.raw,pem:'-----BEGIN CERTIFICATE-----\n'+cert.raw.toString('base64')+'\n-----END CERTIFICATE-----'};
      }else assert.deepEqual(cert.raw,leaf.raw);
      const chunks=[];res.on('data',s=>chunks.push(s));
      res.on('end',()=>{try{
        const bytes=Buffer.concat(chunks);
        if(path.startsWith('/resources/') && expected===200){
          assert.equal(res.statusCode,200);
          return resolve(bytes);
        }
        const data=bytes.toString();
        assert.equal(res.statusCode,expected,path+' '+data);
        if(path==='/layout' && expected===200){
          assert.equal(res.headers[protocolHeader],String(protocol));
        }
        resolve(expected===200?JSON.parse(data):null);
      }catch(e){reject(e)}});
    });
    req.setTimeout(5000,()=>req.destroy(new Error('Timeout')));
    req.on('error',reject);
    req.end(body?JSON.stringify(body):undefined);
  });
}
const page=(id,cards,name='Обзор')=>({id,name,cards});
const dashboards=(cards,wide=[])=>({
  portrait:{pages:[page('portrait',cards)]},
  landscape:{pages:[page('landscape',wide)]},
});
const cardsFrom=(layout,view='portrait')=>layout.dashboards[view].pages[0].cards;
const wire=(version,cards,wide=[],options={})=>({version,dashboards:dashboards(cards,wide),...options});
const send = message => socket.send(JSON.stringify(message));
function report(version,visible,cards) {
  send({type:'saved',version});
  send({type:'visibility',version,visible,cards});
}
const visibility=(version,cards)=>report(version,true,cards.map(c=>c.id));
async function until(check,attempts=100){
  for(let i=0;i<attempts;i++){if(await check())return;await delay(80)}
  throw new Error('Timeout: '+check);
}
async function resources(){
  const upload=async(name,body,status=200)=>{
    const {revision}=await admin('library');
    const response=await fetch(editor+'/api/resources?'+new URLSearchParams({name,revision}),{
      method:'POST',headers:auth(token),body
    });
    assert.equal(response.status,status,name);
    if(status===200) return (await response.json()).resources.find(r=>r.id.startsWith(createHash('sha256').update(body).digest('hex')));
  };
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle r="8"/></svg>';
  await upload('bad.png','wrong data',400);
  const image=await upload('Знак.svg',svg);
  assert.deepEqual(await upload('copy.svg',svg),image);
  await stop();
  await start();
  assert.deepEqual((await admin('library')).resources,[image]);
  assert.equal(image.name,'Знак.svg');
  assert.deepEqual(await readdir(join(dir,'resources')),[image.id]);
  assert.equal(await (await fetch(editor+'/api/resources/'+image.id,{headers:auth(token)})).text(),svg);
  assert.equal((await fetch(editor+'/api/resources/'+image.id)).status,403);
  console.log('PASS: resource upload, deduplication and editor restart');
  await mobile('/layout',null,403);
  await mobile('/resources/'+image.id,null,403);
  await mobile('/pair',{name:'Resource panel',token:credential},202);
  await admin('approve',{code:(await admin('state')).pending.code});
  const fontBytes=await readFile(join(process.env.WINDIR,'Fonts','arial.ttf'));
  const font=await upload('Arial.ttf',fontBytes);
  const other=await upload('Mono.ttf',await readFile(join(process.env.WINDIR,'Fonts','consola.ttf')));
  const wide=await upload('wide.svg',svg.replace('16','17'));
  const unused=await upload('unused.svg',svg.replace('16','18'));
  const layer={x:0,y:0,w:80,h:40,color:'#ffffff',open:[]};
  const makeWidget=(id,kind)=>({id,name:id,width:240,height:120,layers:[
    {...layer,id:'title',kind:'text',text:'GPU',resource:font.id},
    {...layer,id:'logo',kind,resource:image.id},
  ]});
  const widgets=[makeWidget('one','icon'),makeWidget('two','image')];
  widgets[1].layers.push({...layer,id:'extra',kind:'image',resource:wide.id},
    {...layer,id:'group',kind:'group',hidden:true},
    {...layer,id:'hidden',kind:'image',parent:'group',resource:unused.id});
  const library=await admin('library',{...await admin('library'),widgets});
  const card=widget=>({id:widget.id,metric:'widget',widget,bar:false,label:widget.name,color:'#ffffff'});
  const publish=async items=>(await admin('publish',wire((await mobile('/layout')).version,
    items.slice(0,1).map(card),items.slice(1).map(card)))).version;
  await mobile('/resources/'+font.id,null,404);
  const original=await publish(widgets);
  assert.deepEqual(await mobile('/resources/'+font.id),fontBytes);
  assert.equal((await mobile('/resources/'+image.id)).toString(),svg);
  assert.equal((await mobile('/resources/'+wide.id)).toString(),svg.replace('16','17'));
  await mobile('/resources/'+unused.id,null,404);
  await mobile('/resources/'+other.id,null,404);
  const invalid=structuredClone(widgets[0]);
  invalid.layers[0].resource=image.id;
  await admin('publish',wire(original,[card(invalid)]),400);
  invalid.layers[0].resource='0'.repeat(64)+'.ttf';
  await admin('publish',wire(original,[card(invalid)]),400);
  console.log('PASS: only visible resources of both published dashboards are available to the panel');
  const remove={revision:library.revision,id:font.id};
  await admin('resources/remove',remove,400);
  await admin('resources/remove',{...remove,replacement:image.id},400);
  await admin('resources/remove',{...remove,replacement:other.id,revision:0},409);
  assert.deepEqual(await admin('library'),library);
  const updated=await admin('resources/remove',{...remove,replacement:other.id});
  assert.deepEqual(updated.widgets.map(w=>w.layers[0].resource),[other.id,other.id]);
  assert.ok(!updated.resources.some(r=>r.id===font.id));
  assert.deepEqual(await mobile('/resources/'+font.id),fontBytes);
  const changed=await publish(updated.widgets);
  await mobile('/resources/'+font.id,null,404);
  const deleted=await admin('library',{...updated,widgets:[]});
  await admin('storage',{action:'erase',confirmed:false},403);
  assert.deepEqual((await admin('storage',{action:'clear'})).errors,[]);
  const old=await admin('history/'+original);
  assert.deepEqual(cardsFrom(old)[0].widget,widgets[0]);
  assert.deepEqual(await admin('library'),deleted);
  assert.equal((await mobile('/layout')).version,changed);
  assert.deepEqual(Buffer.from(await (await fetch(editor+'/api/resources/'+font.id,{headers:auth(token)})).arrayBuffer()),fontBytes);
  await admin('publish',{...old,version:changed});
  assert.deepEqual(await mobile('/resources/'+font.id),fontBytes);
  for(let i=0;i<9;i++) await publish([]);
  await admin('history/'+original,null,404);
  assert.ok((await readdir(join(dir,'resources'))).includes(font.id));
  await publish([]);
  assert.deepEqual((await readdir(join(dir,'resources'))).sort(),deleted.resources.map(r=>r.id).sort());
  console.log('PASS: replacement, snapshot restoration and retention until the last reference expires');
}
async function prepareUpgrade(binary,protocol){
  await start(binary);
  await mobile('/layout',null,403,protocol);
  await mobile('/pair',{name:'Previous panel',token:credential},202,protocol);
  await admin('approve',{code:(await admin('state')).pending.code});
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>';
  const upload=await fetch(editor+'/api/resources?name=upgrade.svg&revision=0',{
    method:'POST',headers:auth(token),body:svg
  });
  assert.equal(upload.status,200);
  const library=await upload.json();
  const resource=library.resources[0].id;
  const widget={name:'Upgrade',id:'upgrade',width:200,height:100,layers:[
    {id:'image',kind:'image',x:0,y:0,w:80,h:40,resource,color:'#ffffff',open:[]}
  ]};
  const saved=await admin('library',{...library,widgets:[widget]});
  await mobile('/layout',null,426,'10');
  const first=await mobile('/layout',null,200,protocol);
  const second=wire(1,cardsFrom(first),[{id:'icon',metric:'widget',label:'Image',color:'#ffffff',bar:false,widget}],
    {orientation:'reverseLandscape'});
  await admin('publish',second);
  const snapshot=await mobile('/layout',null,200,protocol);
  const history=await admin('history');
  return {snapshot,history,first,saved,resource,svg};
}
async function upgrade(){
  const {snapshot,history,first,saved,resource,svg}=await prepareUpgrade(process.env.PHONEBOARD_07_EXE,'8');
  await stop();
  await start();
  delete snapshot.orientation;
  assert.equal((await admin('state')).panelSettings.values.orientation,'reverseLandscape');
  assert.deepEqual(await mobile('/layout'),snapshot);
  assert.deepEqual(await admin('library'),saved);
  assert.deepEqual(await admin('history'),history);
  assert.deepEqual(await admin('history/1'),first);
  assert.equal((await mobile('/resources/'+resource)).toString(),svg);
  console.log('PASS: 0.7 EXE upgrade preserves pairing, libraries, orientations and publication history');
}
async function screenUpgrade(){
  assert.ok(process.env.PHONEBOARD_08_EXE,'Set PHONEBOARD_08_EXE to the original 0.8 agent');
  const {chromium}=await import('node:module').then(m=>m.createRequire(import.meta.url)('playwright-core'));
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const {snapshot,history,saved,resource,svg}=await prepareUpgrade(process.env.PHONEBOARD_08_EXE,'9');
    const page=await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(editor+'/#'+token);
    await page.getByLabel('Поворот телефона').selectOption('reversePortrait');
    await page.getByRole('button',{name:'Вертикальный',exact:true}).click();
    await page.locator('.inspector input[type=text]').first().fill('Черновик 0.8');
    await page.getByText(/^Сохранён в/).waitFor();
    await page.getByRole('button',{name:'Виджеты',exact:true}).click();
    await page.getByRole('button',{name:'+ Создать виджет',exact:true}).click();
    await page.getByLabel('Название виджета').fill('Не закончен');
    await page.close();
    await stop();
    await start();
    const settings=(await admin('state')).panelSettings;
    await mobile('/layout',null,426,'9');
    assert.equal((await admin('state')).upgradeRequired,true);
    await admin('publish',snapshot,426);
    delete snapshot.orientation;
    assert.deepEqual(await mobile('/layout'),snapshot);
    assert.deepEqual(await admin('library'),saved);
    assert.equal((await mobile('/resources/'+resource)).toString(),svg);
    assert.equal((await admin('state')).upgradeRequired,false);
    assert.equal(settings.values.orientation,'reversePortrait');
    assert.equal(settings.publishedRotation,'reverseLandscape');
    assert.deepEqual(await admin('history'),history);
    assert.equal((await admin('history/2')).orientation,undefined);
    const current=await browser.newPage();
    current.setDefaultTimeout(6000);
    await current.goto(editor+'/#'+token);
    assert.equal(await current.getByLabel('Название виджета').inputValue(),'Не закончен');
    const click=name=>current.getByRole('button',{name,exact:true}).click();
    await click('← Назад');
    await click('Отбросить');
    await click('Закрыть');
    await current.waitForFunction(()=>[...document.querySelectorAll('.inspector input')].some(i=>i.value==='Черновик 0.8'));
    await click('Телефон');
    await click('Экран');
    await current.getByRole('button',{name:/Взять поворот публикации/}).click();
    await until(async()=> (await admin('state')).panelSettings.values.orientation==='reverseLandscape');
    await click('Закрыть');
    await click('История');
    await current.getByRole('button',{name:'В черновик',exact:true}).nth(1).click();
    await current.getByRole('dialog').waitFor({state:'hidden'});
    await current.getByText(/^Сохранён в/).waitFor();
    await current.close();
    await stop();
    await start();
    assert.equal((await admin('state')).panelSettings.values.orientation,'reverseLandscape');
    assert.deepEqual(await admin('history'),history);
    console.log('PASS: 0.8 pairing, protocol gate, both drafts, resources and rotation across history restore');
  } finally { await browser.close(); }
}
async function delivery(){
  await start();
  await mobile('/layout',null,403);
  await mobile('/pair',{name:'Delivery panel',token:credential},202);
  await admin('approve',{code:(await admin('state')).pending.code});
  const state=async()=> (await admin('state')).delivery;
  const samples=[];
  async function connect(){
    socket=new WebSocket(endpoint.replace('https:', 'wss:')+'/events',{
      headers:{...auth(credential),'X-PhoneBoard-Protocol':'10','X-PhoneBoard-Live':'1'},ca:leaf.pem
    });
    socket.on('message',data=>samples.push(JSON.parse(data)));
    await once(socket,'open');
    await until(async()=> (await admin('state')).connected);
  }
  async function disconnect(){
    socket.terminate();
    await until(async()=> !(await admin('state')).connected);
  }
  const initial=await mobile('/layout');
  await connect();
  assert.equal((await state()).applied,null);
  visibility(1,cardsFrom(initial));
  await until(async()=> (await state()).applied===1);
  if (process.argv.includes('--acceptance')) {
    const {default:check}=await import('./acceptance.cjs');
    const receiver=await mkdtemp(join(tmpdir(),'phoneboard-smoke-'));
    async function switchPC(){
      await stop();
      leaf=undefined;
      await start(executable,receiver);
      await mobile('/layout',null,403);
    }
    async function replacePhone(){
      credential=randomBytes(32).toString('hex');
      await mobile('/pair',{name:'Second phone',token:credential},202);
      await admin('approve',{code:(await admin('state')).pending.code});
      await connect();
    }
    try {
      await check({url:()=>editor+'/#'+token, samples, send, admin, mobile, until, connect, disconnect,
        replacePhone,switchPC,restart:async()=>{ await stop(); await start(); }});
    } finally {
      socket?.terminate();
      await stop();
      await cleanProfile(receiver);
    }
    return;
  }
  if (process.argv.includes('--live')) {
    const tab=new WebSocket(editor.replace('http:', 'ws:')+'/api/draft',{origin:editor});
    const answers=[];
    tab.on('message',data=>answers.push(JSON.parse(data)));
    try {
      await once(tab,'open');
      tab.send(token);
      await until(()=>answers.length);
      const generation=answers.shift().generation;
      const session=(await admin('state')).panelSession;
      const lockCard={id:'pc',metric:'widget',label:'PC',bar:false,color:'#ffffff',
        widget:{id:'desktop',name:'PC',width:240,height:60,layers:[
          {id:'lock',kind:'button',action:'lockComputer',x:0,y:0,w:240,h:60,color:'#ffffff',open:[]}
        ]}};
      const layout=wire(1,[{...cardsFrom(initial)[0],label:'LIVE',metric:'ram'},lockCard]);
      const preview={type:'preview',generation,session,layout,page:'portrait'};
      tab.send(JSON.stringify(preview));
      await until(()=>answers.length);
      assert.equal(answers[0].type,'preview');
      const run=answers.shift().run;
      assert.ok(run);
      await until(()=>samples.some(s=>s.type==='layout' && s.version===run));
      const live=await mobile('/live/'+run);
      assert.equal(cardsFrom(live)[0].label,'LIVE');
      assert.deepEqual(await mobile('/layout'),initial);
      assert.equal((await admin('history')).length,1);
      const commit=(version,cards)=>send({type:'visibility',version,cards,visible:true,committed:true});
      send({type:'saved',version:run});
      await until(()=>samples.some(s=>s.type==='present'&&s.version===run),20);
      assert.deepEqual((await admin('state')).panelPages.portrait,initial.dashboards.portrait.pages.map(p=>p.id));
      commit(run,cardsFrom(live).map(c=>c.id));
      await until(()=>samples.some(s=>s.type==='metrics'&&s.version===run&&s.metrics.values.ram));
      send({type:'visibility',version:1,cards:[],visible:true});
      send({type:'command',version:1,id:1,action:'mute',card:cardsFrom(live)[0].id,target:'not-a-session',value:1});
      await until(()=>samples.some(s=>s.type==='ack'&&s.id===1&&!s.ok));
      assert.deepEqual((await admin('state')).panelPages.portrait,['portrait']);
      assert.equal((await state()).applied,1);
      samples.length=0;
      let exiting=run;
      if (!process.argv.includes('--audio')) {
        const lock={type:'command',action:'lockComputer',target:'windows',card:'pc',button:'lock',version:run};
        for (const [id,change,ok] of [[2,{version:1},false],[3,{button:'other'},false],[4,{},true],[5,{},false]]) {
          if (id===5) commit(run,[]);
          await delay(80);
          send({...lock,...change,id});
          await until(()=>samples.some(s=>s.type==='ack'&&s.id===id&&s.ok===ok));
        }
      }
      if (process.argv.includes('--audio')) {
        const app=process.env.PHONEBOARD_TEST_MIXER;
        assert.match(app,/^phoneboard-[a-f0-9]+\.exe$/i);
        const id=cardsFrom(initial)[0].id;
        const layer={id:'gain',kind:'button',action:'volumeUp',app,step:5,x:0,y:0,w:120,h:60,color:'#ffffff',open:[]};
        const widget={id:'sound',name:'Test',width:240,height:60,layers:[layer]};
        const draft=wire(1,[{id,metric:'widget',label:'Test',bar:false,color:'#ffffff',widget}]);
        tab.send(JSON.stringify({...preview,layout:draft,run}));
        await until(()=>samples.some(s=>s.live));
        exiting=samples.find(s=>s.live).version;
        send({type:'saved',version:exiting});
        await until(()=>samples.some(s=>s.type==='present'&&s.version===exiting));
        commit(exiting,[id]);
        const channels=()=>samples.filter(s=>s.type==='media'&&s.version===exiting)
          .at(-1)?.media.mixer?.apps.filter(ch=>ch.label===app);
        await until(()=>channels()?.length===1);
        const [channel]=channels();
        assert.equal(channel.ambiguous,false);
        assert.equal(channel.volume,37);
        const command={type:'command',card:id,button:'gain',action:'volumeUp',target:channel.id,version:exiting};
        for (const [serial,change,ok] of [[2,{version:1},false],[3,{version:run},false],[4,{action:'volumeDown'},false],[5,{},true]]) {
          await delay(80);
          send({...command,...change,id:serial});
          await until(()=>samples.some(s=>s.type==='ack'&&s.id===serial&&s.ok===ok));
        }
        await until(()=>channels()?.[0].volume===42);
        console.log('PASS: Live Preview controls only the isolated Core Audio session, 37% -> 42%');
      }
      send({type:'endPreview',version:exiting});
      await until(()=>samples.some(s=>s.type==='layout'&&s.version===1));
      send({type:'saved',version:1});
      await until(()=>samples.some(s=>s.type==='present'&&s.version===1));
      commit(1,[]);
      await until(async()=>!(await admin('state')).live.run);
      await mobile('/live/'+run,null,404);
      assert.equal((await admin('history')).length,1);
      if (!process.argv.includes('--browser')) {
        samples.length=0;
        tab.send(JSON.stringify(preview));
        await until(()=>samples.some(s=>s.live));
        const next=samples.find(s=>s.live).version;
        send({type:'saved',version:next});
        await until(()=>samples.some(s=>s.type==='present'&&s.version===next));
        commit(next,[]);
        const published=await fetch(editor+'/api/publish',{method:'POST',
          headers:{...auth(token),'Content-Type':'application/json','X-Editor-Generation':String(generation)},
          body:JSON.stringify(layout)});
        assert.equal(published.status,200);
        await until(()=>samples.some(s=>s.type==='layout'&&s.version===2));
        send({type:'failed',version:2,reason:'space',retry:0});
        await until(async()=> (await state()).error==='space');
        samples.length=0;
        tab.close();
        await until(()=>samples.some(s=>s.type==='layout'));
        assert.equal(samples.find(s=>s.type==='layout').version,1);
        send({type:'saved',version:1});
        await until(()=>samples.some(s=>s.type==='present'&&s.version===1));
        commit(1,[]);
        await until(async()=>!(await admin('state')).live.run);
        assert.equal((await state()).error,'space');
        assert.equal((await state()).applied,1);
        await admin('retry-delivery',{version:2});
        await until(()=>samples.some(s=>s.type==='layout'&&s.version===2));
        console.log('PASS: closing Live Preview after a failed publication restores the working copy');
      }
      console.log('PASS: visible live snapshot, stale commands and return to publication');
    } finally { tab.terminate(); }
    if (process.argv.includes('--browser')) {
      const {default:check}=await import('./live.cjs');
      samples.length=0;
      await check({url:editor+'/#'+token,samples,send,admin,mobile,until});
    }
    return;
  }
  const empty=wire(1,[]);
  empty.dashboards.portrait.pages[0].id='new-only';
  await admin('publish',empty);
  await until(()=>samples.some(s=>s.type==='layout'&&s.version===2));
  send({type:'progress',version:2,files:1,totalFiles:3,bytes:120,totalBytes:900});
  await until(async()=> (await state()).progress?.bytes===120,10);
  send({type:'failed',version:2,reason:'space',retry:0});
  await until(async()=> (await state()).error==='space');
  assert.equal((await state()).applied,1);
  samples.length=0;
  await admin('retry-delivery',{version:2});
  await until(()=>samples.some(s=>s.type==='layout'&&s.version===2));
  assert.equal((await admin('history')).length,2);
  send({type:'saved',version:2});
  await until(async()=> (await state()).saved===2);
  assert.equal((await state()).applied,1);
  samples.length=0;
  await until(()=>samples.some(s=>s.type==='metrics'&&s.version===1));
  const pageId=initial.dashboards.portrait.pages[0].id;
  send({type:'screen',screen:{orientation:'portrait',width:393,height:800,density:2.75,
    safeInsets:{top:0,right:0,bottom:0,left:0}}});
  await until(async()=> (await admin('state')).screen?.orientation==='portrait');
  const panel=await admin('state');
  assert.deepEqual(panel.panelPages.portrait,[pageId]);
  await admin('open-page',{version:1,orientation:'portrait',pageId,session:panel.panelSession});
  await until(()=>samples.some(s=>s.type==='openPage'&&s.version===1));
  await disconnect();
  assert.equal((await state()).applied,1);
  await connect();
  report(2,false,[]);
  await delay(120);
  assert.equal((await state()).applied,1);
  report(2,true,[]);
  await until(async()=> (await state()).applied===2);
  await disconnect();
  await connect();
  // A queued report by itself cannot restore the old session's permissions.
  send({type:'visibility',version:2,visible:true,cards:[]});
  send({type:'screen',screen:{orientation:'portrait',width:393,height:800,density:2.75,
    safeInsets:{top:0,right:0,bottom:0,left:0}}});
  await until(async()=> (await admin('state')).screen?.orientation==='portrait');
  assert.equal((await admin('state')).panelVisible,null);
  const hashOf = version => samples.findLast(s=>s.type==='layout'&&s.version===version)?.sha256;
  send({type:'resume',version:2,sha256:hashOf(2)});
  send({type:'visibility',version:2,visible:true,cards:[]});
  await until(async()=> (await admin('state')).panelVisible===true);
  for(let version=2;version<=4;version++) await admin('publish',wire(version,cardsFrom(initial)));
  report(4,true,[]);
  assert.equal((await mobile('/layout')).version,5);
  assert.equal((await state()).applied,2);
  await disconnect();
  await connect();
  await until(()=>hashOf(5));
  send({type:'resume',version:5,sha256:hashOf(5)});
  await until(async()=> (await state()).applied===5);
  visibility(5,cardsFrom(initial));
  report(2,false,[]);
  send({type:'failed',version:2,reason:'space',retry:0});
  send({type:'resume',version:2,sha256:hashOf(2)});
  await until(async()=> (await admin('state')).panelVisible===true);
  assert.equal((await state()).applied,5);
  assert.equal((await state()).error,null);
  assert.equal((await admin('history')).length,5);
  if(!process.argv.includes('--browser')) {
    // WebView has committed #6. Its first report crosses the next publication.
    await admin('publish',wire(5,cardsFrom(initial)));
    send({type:'saved',version:6});
    await until(()=>samples.some(s=>s.type==='present'&&s.version===6));
    await admin('publish',wire(6,[]));
    send({type:'failed',version:7,reason:'storage',retry:0});
    send({type:'visibility',version:6,visible:true,committed:true,cards:cardsFrom(initial).map(c=>c.id)});
    await until(()=>samples.some(s=>s.type==='metrics'&&s.version===6));
    const actual=await state();
    assert.equal(actual.applied,6);
    assert.equal(actual.confirmed,false);
    assert.equal(actual.error,'storage');
    report(7,true,[]);
    await until(async()=> (await state()).applied===7);
    send({type:'visibility',version:6,visible:true,committed:true,cards:[]});
    await delay(120);
    assert.equal((await state()).applied,7);
    // #8 reached the screen, but the USB link dropped before its first visibility report.
    await admin('publish',wire(7,cardsFrom(initial)));
    await until(()=>samples.some(s=>s.type==='layout'&&s.version===8));
    const resume={type:'resume',version:8,sha256:hashOf(8)};
    send({type:'saved',version:8});
    await until(()=>samples.some(s=>s.type==='present'&&s.version===8));
    await disconnect();
    await admin('publish',wire(8,[]));
    for (const restart of [false,true]) {
      if (restart) { await stop(); await start(); }
      samples.length=0;
      await connect();
      send(resume);
      send({type:'failed',version:9,reason:'space',retry:0});
      await until(async()=> (await state()).error==='space');
      assert.equal((await state()).applied,8,'recover the actual phone version before delivering #9');
      assert.equal((await state()).confirmed,false);
      await until(()=>samples.some(s=>s.type==='present'&&s.version===8));
      send({type:'visibility',version:8,visible:true,cards:cardsFrom(initial).map(c=>c.id)});
      await until(()=>samples.some(s=>s.type==='metrics'&&s.version===8));
      await disconnect();
    }
    await connect();
    send({...resume,sha256:'0'.repeat(64)});
    send({type:'visibility',version:8,visible:true,cards:[]});
    send({type:'failed',version:9,reason:'space',retry:0});
    await until(async()=> (await state()).error==='space');
    assert.equal((await admin('state')).panelVisible,null,'mismatched snapshot must not restore permissions');
    await admin('retry-delivery',{version:9});
    send({type:'saved',version:9});
    await until(()=>samples.some(s=>s.type==='present'&&s.version===9));
    send({type:'failed',version:9,reason:'storage',retry:0});
    await until(async()=> (await state()).error==='storage',10);
    assert.equal((await state()).applied,8);
    assert.equal((await state()).ready,false);
    await admin('retry-delivery',{version:9});
    report(9,true,[]);
    await until(async()=> (await state()).applied===9);
    send(resume);
    send({type:'visibility',version:8,visible:true,cards:[]});
    await delay(120);
    assert.equal((await state()).applied,9);
  }
  if(process.argv.includes('--browser')) {
    const {default:check}=await import('./delivery.cjs');
    await check(editor+'/#'+token,send,()=>mobile('/layout'),async()=>{
      await disconnect();
      await mobile('/layout',null,426,'9');
    });
    assert.equal((await admin('history')).length,6);
    assert.equal((await admin('state')).upgradeRequired,true);
  }
  console.log('PASS: saved vs applied, old readings, reconnect, supersession and stale reports');
}
async function smoke(){
  await start();
  const widget={id:'badge',name:'GPU',width:360,height:200,layers:[
    {id:'title',kind:'text',text:'Видеокарта',color:'#abcdef',x:10,y:10,w:140,h:24,open:['text']}
  ]};
  const rankKeys=positions=>['processes.cpu','processes.ram'].flatMap(id=>positions.flatMap(n=>[id+':'+n+':name',id+':'+n+':value']));
  const ranks=rankKeys([1,5]);
  const clock=['date','dm','time','hm'].map(format=>'pc.clock:'+format);
  const watch='process.watch:PhoneBoard.exe';
  const missing='process.watch:absent-'+randomBytes(6).toString('hex')+'.exe';
  const extended={...widget,id:'processes',name:'Процессы',height:600,layers:[
    watch,watch+':ram',missing,missing+':ram',...ranks,...clock,
  ].map((source,i)=>({
    id:'v'+i,kind:'value',x:0,y:i*30,w:340,h:30,color:'#abcdef',open:['source'],source,fallback:'Нет данных',
  }))};
  const row={id:'row',kind:'row',x:0,y:0,w:360,h:100,color:'#123456',open:[],name:'Sensors',
    widthMode:'fill',heightMode:'hug',minW:80,maxW:700,minH:30,maxH:180,alignX:'between',alignY:'center',
    paddingTop:2,paddingRight:4,paddingBottom:6,paddingLeft:8,gap:12,wrap:true,opacity:.8,clip:true,
    radius:8,background:'#345678',rotation:-12.5};
  const nested={...widget,id:'nested',mode:'responsive',layers:[
    {...widget.layers[0],parent:'row',locked:true},row,{...row,kind:'column',id:'extra',hidden:true,parent:'row'}
  ]};
  const library={revision:0,widgets:[widget,extended,nested],favorites:['gpu','badge']};
  for (const patch of [{parent:'extra'},{parent:'title'},{parent:'orphan'},{opacity:2},{maxW:70},{alignY:'other'}]) {
    const invalid={...nested,layers:nested.layers.map(l=>l===row?{...row,...patch}:l)};
    await admin('library',{...library,widgets:[invalid]},400);
  }
  // A compact request can expand past the Android transport limit when serialized.
  const large={...widget.layers[0],text:'',thresholds:[{at:60,color:'#ffffff'}]};
  const full=wire(1,[{id:'test',metric:'widget',label:'Test',color:'#ffffff',bar:false,widget:{...widget,layers:[large]}}]);
  large.text='x'.repeat(1024*1024-Buffer.byteLength(JSON.stringify(full)));
  await admin('publish',full,413);
  await admin('library',{...library,widgets:[{...widget,layers:[{...widget.layers[0],w:8193}]}]},400);
  await admin('library',library);
  await stop();
  await start();
  assert.deepEqual(await admin('library'),{...library,revision:1});
  await admin('library',library,409);
  assert.equal((await admin('state')).layout.version,1);
  assert.ok((await admin('history'))[0].publishedAt>0);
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
  assert.equal(initial.migrationNotice,false);
  const sensors=initial.catalog.filter(item=>item.intervals);
  assert.equal(new Set(sensors.map(item=>item.id)).size,35);
  const quick=initial.catalog.filter(item=>item.quickAdd);
  assert.deepEqual(quick.map(item=>item.id),[
    'cpu','gpu','gpu.temp','gpu.used','ram','ram.used','disk.percent','disk.read','disk.write',
    'net.rx','net.tx','processes.cpu','processes.ram','process.watch','media.player','media.mixer','discord.voice'
  ]); // Navigation is added by the editor.
  assert.equal(initial.catalog.length,38);
  await mobile('/layout',null,403);
  await mobile('/api/discord',null,404);
  await mobile('/pair',{name:'Test phone',token:credential},202);
  const expected=createHash('sha256').update(leaf.raw).update(credential).digest('hex').slice(0,8).toUpperCase();
  assert.equal((await admin('state')).pending.code,expected);
  await admin('approve',{code:'wrong'},403);
  await admin('approve',{code:expected});
  const layout=await mobile('/layout');
  assert.equal(layout.version,1);
  const cards=cardsFrom(layout);
  // A paired but disconnected panel pauses sampling, not the editor's PC clock.
  await until(async()=>!(await admin('state')).connected);
  assert.match((await admin('state')).metrics?.values['pc.clock:time']?.value,/^\d\d:\d\d:\d\d$/);
  for (const old of ['6','7','8','9']) {
    await mobile('/layout',null,426,old);
    assert.equal((await admin('state')).upgradeRequired,true);
    await admin('publish',wire(1,[{...cards[0],metric:'gpu'}]),426);
    assert.deepEqual((await admin('state')).layout,layout);
  }
  const oldSocket=new WebSocket(endpoint.replace('https:', 'wss:')+'/events',{
    headers:{...auth(credential),'X-PhoneBoard-Protocol':'9'},ca:leaf.pem
  });
  const [,failure]=await once(oldSocket,'unexpected-response');
  assert.equal(failure.statusCode,426);
  failure.resume();
  await until(async()=>!(await admin('state')).upgradeRequired,200);
  assert.deepEqual(await mobile('/layout'),layout);
  const samples=[];
  socket=new WebSocket(endpoint.replace("https:", "wss:")+"/events",{headers:{...auth(credential),'X-PhoneBoard-Protocol':'10'},ca:leaf.pem});
  socket.on('message',data=>samples.push(JSON.parse(data)));
  socket.on('error',e=>{throw e});
  await until(()=>samples.some(s=>s.type==='layout' && s.version===1));
  visibility(1,cards);
  await until(()=>samples.some(s=>s.type==='metrics'));
  const stats=samples.find(s=>s.type==='metrics').metrics;
  assert.ok(stats.totalMiB>0 && stats.usedMiB>0 && stats.totalMiB>=stats.usedMiB);
  assert.ok([stats.cpu,stats.ram].every(v=>v>=0&&v<=100));
  console.log('Live Windows metrics',stats);
  const noPages={...layout,dashboards:{...layout.dashboards,portrait:{pages:[]}}};
  await admin('publish',noPages,400);
  await admin('publish',{...layout,orientation:'diagonal'},422);
  layout.orientation='reverseLandscape';
  cards.push({...cards[0],id:'test-card',label:'Тест'});
  await admin('publish',layout);
  await admin('publish',layout,409);
  await until(()=>samples.some(s=>s.type==='layout' && s.version===2));
  assert.equal(cardsFrom(await mobile('/layout')).length,3);
  const closed=once(socket,'close');socket.close();await closed;
  await stop();
  await start();
  assert.equal((await mobile('/layout')).version,2);
  assert.equal((await mobile('/layout')).orientation,undefined);
  await mobile('/layout',null,426,'5');
  socket=new WebSocket(endpoint.replace('https:', 'wss:')+'/events',{
    headers:{...auth(credential),'X-PhoneBoard-Protocol':'10'},ca:leaf.pem
  });
  socket.on('message',data=>samples.push(JSON.parse(data)));
  await once(socket,'open');
  await until(async()=> (await admin('state')).panelProtocol===10);
  await admin('publish',wire(2,[{...cards[0],metric:'process.watch',process:'../file.exe'}]),400);
  const mediaCards=initial.catalog.filter(item=>item.group==='Media').map(({id:metric,label,color,bar},i)=>({id:'m'+i,metric,label,color,bar}));
  let version=2;
  const unavailable=[];
  // Only the 14 ready-made indicators can be published as cards.
  const available=sensors.filter(item=>item.quickAdd);
  for(let i=0;i<available.length;i+=12){
    const cards=available.slice(i,i+12).map(({id:metric,label,color,bar},j)=>({
      id:'c'+j,metric,label,color,bar,...(metric==='process.watch'?{process:'phoneboard.exe'}:{})
    }));
    const ids=cards.map(c=>c.process ? c.metric+':'+c.process : c.metric);
    // A designer can use all PC sources, including those without a ready-made card.
    const allSources=i===0 ? {} : {monitoring:{rules:Object.fromEntries(sensors.map(d=>[d.id,{mode:'always'}]))}};
    await admin('publish',wire(version,cards,[],allSources));
    version++;
    await until(()=>samples.some(s=>s.type==='layout'&&s.version===version));
    assert.deepEqual(cardsFrom(await mobile('/layout')),cards);
    visibility(version,cards);
    const findSamples=()=>samples.filter(s=>s.type==='metrics'&&ids.every(key=>key in s.metrics.values));
    await until(()=>findSamples().length>=3);
    if(i!==0){
      const readings=(await admin('state')).metrics.values;
      assert.deepEqual(Object.keys(readings).sort(),[
        ...sensors.map(d=>d.id==='process.watch'?'process.watch:phoneboard.exe':d.id),
        'process.watch:phoneboard.exe:ram',...clock,...rankKeys([1,2,3,4,5]),
      ].sort());
      assert.ok(readings['ram.total'].value>0);
      assert.equal(typeof readings['gpu.model'].unit,'string');
    }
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
  const layers=sensors.map(({id},i)=>({
    id:'layer-'+i,kind:'value',x:0,y:i*30,w:300,h:30,color:'#abcdef',open:['source'],
    source:id==='process.watch'?'process.watch:phoneboard.exe':id,
  }));
  const combined={...cards[0],metric:'widget',bar:false,widget:{...widget,height:1100,mode:'responsive',layers:[
    {...row,kind:'column'},...layers.map(layer=>({...layer,parent:'row'})),
    {...layers[0],id:'plot',kind:'chart',source:'gpu',locked:true},
  ]},overrides:{'plot:source':'ram'}};
  await admin('publish',wire(version,[{...combined,overrides:{'plot:source':'media.player'}}]),400);
  await admin('publish',wire(version,[{...combined,overrides:{'plot:source':'gpu.model'}}]),400);
  await admin('library',{...library,revision:1,widgets:[{...widget,layers:[
    {...layers[0],kind:'chart',source:'gpu.model'},
  ]}]},400);
  await admin('publish',wire(version,[{...combined,overrides:{'plot:color':'#ffffff'}}]),400);
  await admin('publish',wire(version,[combined]));
  version++;
  await until(()=>samples.some(s=>s.type==='layout'&&s.version===version));
  assert.deepEqual(cardsFrom(await mobile('/layout')),[combined]);
  const first=samples.length;
  visibility(version,[combined]);
  await until(()=>samples.slice(first).some(s=>s.type==='metrics' && s.metrics.values.ram?.series?.length
    && layers.every(layer=>Object.hasOwn(s.metrics.values,layer.source))));
  console.log('PASS: one widget with 35 sources and a chart override over HTTPS and WSS');
  const processCard={...combined,widget:extended,overrides:{'v1:source':watch.toLowerCase()+':ram'}};
  for(const source of ['processes.cpu:0:value','processes.ram:6:name','pc.clock:invalid','process.watch:../test.exe:ram']){
    await admin('publish',wire(version,[{...processCard,overrides:{'v1:source':source}}]),400);
  }
  for(const source of ['processes.cpu:1:name','pc.clock:time']){
    await admin('publish',wire(version,[{...combined,overrides:{'plot:source':source}}]),400);
  }
  const watchRam=processCard.overrides['v1:source'];
  for(const current of [processCard,{...processCard,overrides:{...processCard.overrides,'v0:source':watch}}]){
    await admin('publish',wire(version,[current]));
    version++;
    await until(()=>samples.some(s=>s.type==='layout'&&s.version===version));
    assert.deepEqual(cardsFrom(await mobile('/layout')),[current]);
    const offset=samples.length;
    visibility(version,[current]);
    const readings=()=>samples.slice(offset).filter(s=>s.type==='metrics').at(-1)?.metrics.values;
    await until(()=>readings()?.[watch]?.value!=null && readings()?.[watchRam]?.value>0
      && ranks.every(key=>readings()?.[key]?.value!=null));
    const values=readings();
    assert.equal(values[missing].value,null);
    assert.equal(values[missing+':ram'].value,null);
    assert.equal(values[watchRam].unit,'МиБ');
    assert.equal(values[watch].unit,'%');
    assert.equal(values['processes.cpu'],undefined);
    assert.equal(values['processes.ram:2:name'],undefined);
    const local=(await admin('state')).metrics.values;
    for(const id of ['processes.cpu','processes.ram']){
      for(const n of [1,5]){
        assert.match(values[id+':'+n+':name'].value,/ \(\d+\)$/);
        assert.equal(typeof values[id+':'+n+':value'].value,'number');
        assert.equal(local[id+':'+n+':name'].value,local[id].rows[n-1].label);
      }
    }
    const date=values['pc.clock:date'].value, time=values['pc.clock:time'].value;
    assert.equal(values['pc.clock:dm'].value,date.slice(0,5));
    assert.equal(values['pc.clock:hm'].value,time.slice(0,5));
    const [day,month,year]=date.split('.').map(Number);
    assert.ok(Math.abs(Date.now()-new Date(year,month-1,day,...time.split(':').map(Number)))<5000);
    await until(()=>readings()?.['pc.clock:time']?.value!==time);
  }
  console.log('PASS: application, rank and Windows clock sources survive library restart and republication');
  const v2Closed=once(socket,'close');
  socket.close();await v2Closed;
  const frames=[];
  socket=new WebSocket(endpoint.replace("https:", "wss:")+"/events",{headers:{...auth(credential),'X-PhoneBoard-Protocol':'10'},ca:leaf.pem});
  socket.on('message',(data,binary)=>binary?frames.push(data):samples.push(JSON.parse(data)));
  await once(socket,'open');
  await until(async()=> (await admin('state')).panelProtocol===10);
  const command={type:'command',action:'pause',target:'nonexistent-session'};
  socket.send(JSON.stringify({...command,id:1,version}));
  await until(()=>samples.some(s=>s.type==='ack'&&s.id===1&&!s.ok));
  const control={...combined,id:'remote',widget:{id:'buttons',name:'Controls',width:200,height:160,
    layers:['playPause','volumeDown','discordMute','lockComputer'].map((action,i)=>({id:'cmd-'+i,kind:'button',action,
      x:0,y:i*40,w:200,h:40,color:'#ffffff',open:[]}))},overrides:undefined};
  await admin('publish',wire(version,[...mediaCards,control]));
  await until(()=>samples.some(s=>s.type==='layout'&&s.version===version+1));
  visibility(version+1,[control]);
  await until(()=>samples.some(s=>s.type==='discord'&&s.version===version+1));
  await until(()=>samples.some(s=>s.type==='media'&&s.version===version+1));
  const {player,mixer}=samples.find(s=>s.type==='media'&&s.version===version+1).media;
  if(player){
    assert.ok(Array.isArray(player.controls)&&player.id.length>0);
    assert.equal(player.title,'');
    assert.equal(player.artist,'');
    assert.ok(!player.cover);
  }
  if(mixer){
    assert.ok(mixer.master.volume>=0 && mixer.master.volume<=100);
    assert.deepEqual(mixer.apps,[]);
  }
  // Never perform a real media action on a developer's machine.
  socket.send(JSON.stringify({...command,id:2,card:'remote',button:'cmd-1',version:version+1}));
  await until(()=>samples.some(s=>s.type==='ack'&&s.id===2&&!s.ok));
  await delay(50);
  socket.send(JSON.stringify({...command,id:3,card:'remote',button:'cmd-0',version}));
  await until(()=>samples.some(s=>s.type==='ack'&&s.id===3&&!s.ok));
  await delay(60);
  const lock={type:'command',action:'lockComputer',card:'remote',button:'cmd-3',target:'windows',version:version+1,id:4};
  socket.send(JSON.stringify(lock));
  await until(()=>samples.some(s=>s.type==='ack'&&s.id===4&&s.ok));
  await delay(60);
  socket.send(JSON.stringify(lock));
  await until(()=>samples.some(s=>s.type==='ack'&&s.id===4&&!s.ok));
  visibility(version+1,mediaCards);
  await until(()=>samples.filter(s=>s.type==='media'&&s.version===version+1).length>=2);
  assert.equal(frames.length,0);
  socket.send(JSON.stringify({type:'spectrum',visible:true}));
  await delay(200);
  assert.equal(frames.length,0);
  console.log('Media: player available',!!player,'mixer available',!!mixer,'audio sessions',mixer?.apps.length);
  version++;
  const monitoring={profile:'custom',minutes:1,hidden:'hybrid',disconnected:false,rules:{
    'ram.used':{mode:'always',intervalMs:500},
    'ram':{mode:'visible',intervalMs:500},
    cpu:{mode:'off'}
  }};
  const charts=['ram.used','ram','cpu'].map((metric,i)=>({
    ...cards[0], id:'chart'+i, metric, chart:true
  }));
  const chartLayout=wire(version,charts,[],{monitoring});
  const v3Closed=once(socket,'close');socket.close();await v3Closed;
  await until(async()=>!(await admin('state')).connected);
  await admin('publish',{...chartLayout,monitoring:{...monitoring,minutes:61}},400);
  await admin('publish',wire(version,[{...charts[0],metric:'cpu.model'}],[],{monitoring}),400);
  await admin('publish',chartLayout);
  version++;
  await mobile('/layout',null,426,'3');
  const points=[];
  const openPageEvents=[];
  const subscribe=(visible,cards=visible?charts.map(c=>c.id):[],revision=version)=>
    report(revision,visible,cards);
  async function openPanel(protocol=10){
    socket=new WebSocket(endpoint.replace('https:', 'wss:')+'/events',{headers:{...auth(credential),'X-PhoneBoard-Protocol':String(protocol)},ca:leaf.pem});
    socket.on('message',data=>{
      const event=JSON.parse(data);
      if(event.type==='metrics')points.push(event.metrics.values);
      if(event.type==='openPage')openPageEvents.push(event);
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
  assert.ok(tail('ram').some(([,v])=>v===null));
  subscribe(true,['chart0']);
  await until(()=>points.at(-1)['ram'].value===null);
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
  await admin('publish',wire(version,charts,[],{monitoring}));
  version++;
  await delay(650);
  const beforeReady=points.length;
  subscribe(true);
  await until(()=>points.length>beforeReady);
  const appended=series(points.at(-1),'ram.used').slice(continuous);
  assert.ok(appended.length && appended.every(([,v])=>v!==null),'always survives re-publication');
  console.log('PASS: visibility, hybrid pause, independent history, USB gap, legacy rejection');

  const transitionPage=(id,exclusive)=>page(id,Array.from({length:12},(_,i)=>({
    ...charts[0], id:(id+'-'+i+'-').padEnd(47,'x'),
    ...(i===11?{metric:exclusive,chart:false}:{}),
  })));
  const source=transitionPage('source','ram');
  const target={...transitionPage('target','disk.percent'),rotation:{included:false,durationSeconds:15}};
  const transitioning=wire(version,source.cards,[],{
    monitoring:{...monitoring,rules:{...monitoring.rules,'ram.used':{mode:'visible',intervalMs:500}}},
  });
  transitioning.dashboards.portrait.pages=[source,target];
  await admin('publish',transitioning);
  version++;
  const idsFor=page=>page.cards.map(card=>card.id);
  const sourceIds=idsFor(source),targetIds=idsFor(target);
  const bothIds=[...sourceIds,...targetIds];
  assert.equal(new Set(bothIds).size,24);
  assert.ok(JSON.stringify({type:'visibility',visible:true,version,cards:bothIds}).length>1024);
  function visiblePages(sourceVisible,targetVisible){
    const values=points.at(-1);
    return values?.['ram.used']?.value>0
      && (sourceVisible?values['ram']?.value>0:values['ram']?.value===null)
      && (targetVisible?values['disk.percent']?.value>0:values['disk.percent']?.value===null);
  }
  subscribe(true,sourceIds);
  await until(()=>visiblePages(true,false));
  const transitionHistory=series(points.at(-1),'ram.used').length;
  subscribe(true,bothIds);
  await until(()=>visiblePages(true,true));
  subscribe(true,sourceIds);
  await until(()=>visiblePages(true,false));
  subscribe(true,bothIds);
  await until(()=>visiblePages(true,true));
  subscribe(true,targetIds);
  await until(()=>visiblePages(false,true));
  const beforeStale=points.length;
  subscribe(true,sourceIds,version-1);
  await until(()=>points.length>beforeStale && series(points.at(-1),'ram.used').length>transitionHistory);
  assert.ok(visiblePages(false,true),'stale publication leaves transition result in effect');
  assert.ok(series(points.at(-1),'ram.used').slice(transitionHistory).every(([,v])=>v!==null),'shared visible metric continues throughout the transitions');
  console.log('PASS: 24 visible cards, cancellation, completion, shared history and stale report rejection');

  const rect={x:25,y:50,w:975,h:950};
  const wide={...charts[1],id:'wide',label:'Горизонтально',rect};
  const dual=wire(version,[charts[0]],[wide],{monitoring});
  dual.dashboards.portrait.pages.push(page('details',[charts[1]]));
  for(const bad of [
    [{...wide,id:charts[0].id}], [{...wide,rect:{...rect,w:976}}],
    [{...wide,rect:{...rect,h:149}}], [wide,charts[2]],
  ]) await admin('publish',{...dual,dashboards:{...dual.dashboards,landscape:{pages:[page('landscape',bad)]}}},400);
  await admin('publish',dual);
  version++;
  await mobile('/layout',null,426,'5');
  const loaded=await mobile('/layout');
  assert.deepEqual(loaded.dashboards,dual.dashboards);
  points.length=0;
  subscribe(true,['wide']);
  await until(()=>points.at(-1)?.['ram']?.value>0);
  points.length=0;
  subscribe(true,[charts[1].id]);
  await until(()=>points.at(-1)?.['ram']?.value>0);
  subscribe(true,[charts[0].id]);
  await until(()=>points.at(-1)?.['ram']?.value===null);
  assert.ok(points.at(-1)['ram.used'].value>0);

  const openPage=(pageId,orientation,session,expected=200,revision=version)=>
    admin('open-page',{pageId,orientation,session,version:revision},expected);
  const reportScreen=async orientation=>{
    const wide=orientation==='landscape';
    socket.send(JSON.stringify({type:'screen',screen:{orientation,width:wide?800:393,height:wide?393:800,
      density:2.75,safeInsets:{top:0,right:0,bottom:0,left:0}}}));
    let state;
    await until(async()=>{
      state=await admin('state');
      return state.screen?.orientation===orientation && state.panelVisible===true;
    });
    return state;
  };
  const withoutScreen=await admin('state');
  await openPage('details','portrait',withoutScreen.panelSession,409);
  const portrait=await reportScreen('portrait');
  const session=portrait.panelSession;
  await openPage('details','portrait',session,409,version-1);
  await openPage('draft-only','portrait',session,404);
  await openPage('landscape','landscape',session,409);
  await openPage('details','portrait',session);
  await until(()=>openPageEvents.length);
  assert.deepEqual(openPageEvents.splice(0),[{type:'openPage',version,orientation:'portrait',pageId:'details'}]);
  assert.deepEqual(await mobile('/layout'),loaded,'opening a page preserves the published snapshot');
  await reportScreen('landscape');
  await openPage('details','portrait',session,409);
  await openPage('landscape','landscape',session);
  await until(()=>openPageEvents.length);
  assert.deepEqual(openPageEvents.splice(0),[{type:'openPage',version,orientation:'landscape',pageId:'landscape'}]);

  socket.terminate();
  await until(async()=>!(await admin('state')).connected);
  await openPage('details','portrait',session,409);
  await openPanel();
  subscribe(true,[charts[0].id]);
  const reconnected=await reportScreen('portrait');
  assert.notEqual(reconnected.panelSession,session);
  await openPage('details','portrait',session,409);
  await openPage('details','portrait',reconnected.panelSession);
  await until(()=>openPageEvents.length);
  assert.deepEqual(openPageEvents.splice(0),[{type:'openPage',version,orientation:'portrait',pageId:'details'}]);
  console.log('PASS: open published page on the current orientation and WSS session without replay');

  const pages=(prefix,count=32,cardCount=12)=>Array.from({length:count},(_,index)=>page(
    prefix+'-'+index,Array.from({length:cardCount},(_,card)=>({
      ...charts[0],id:prefix+'-'+index+'-'+card,label:'Показатель '+(card+1),
    })), 'Страница '+(index+1),
  ));
  const maximum={version,monitoring,dashboards:{portrait:{pages:pages('p')},landscape:{pages:pages('l')}}};
  assert.ok(Buffer.byteLength(JSON.stringify(maximum))>32768);
  for(const invalid of [
    [],pages('l',33),pages('l',1,13),[maximum.dashboards.portrait.pages[0]],
    [page('duplicate-cards',[maximum.dashboards.portrait.pages[0].cards[0]])],
  ]) {
    await admin('publish',{...maximum,dashboards:{...maximum.dashboards,landscape:{pages:invalid}}},400);
    assert.deepEqual(await mobile('/layout'),loaded);
  }
  const disconnect=once(socket,'close');socket.close();await disconnect;
  await until(async()=>!(await admin('state')).connected);
  await admin('publish',maximum);
  const last={...maximum,version:++version};
  await admin('publish',maximum,409);
  await stop();
  await start();
  assert.deepEqual(await mobile('/layout'),last);
  assert.deepEqual((await admin('state')).layout,last);
  await openPanel();
  points.length=0;
  subscribe(true,[last.dashboards.landscape.pages.at(-1).cards.at(-1).id]);
  await until(()=>points.at(-1)?.['ram.used']?.value>0);
  console.log('PASS: v10 pages, page subscriptions, protocol gate, maximum layout and disconnected publication survive restart');

  const discordCard={id:'voice',metric:'discord.voice',label:'Голос',bar:false,color:'#a9a3fa',parts:['controls','channel']};
  const voiceLayout=card=>{
    const layout=wire(version,[charts[0]],[wide],{monitoring});
    layout.dashboards.portrait.pages.push(page('call',[card],'Discord'));
    return layout;
  };
  const withDiscord=voiceLayout(discordCard);
  const discordFrames=[];
  socket.on('message',data=>discordFrames.push(JSON.parse(data)));
  await admin('publish',voiceLayout({...discordCard,parts:['unknown']}),422);
  for(const parts of [[],['controls','controls']]){
    await admin('publish',voiceLayout({...discordCard,parts}),400);
  }
  await admin('publish',voiceLayout({...discordCard,metric:'discord.mute'}),400);
  await admin('publish',withDiscord);
  version++;
  await mobile('/layout',null,426,'6');
  const publishedVoice={...withDiscord,version};
  assert.deepEqual(await mobile('/layout'),publishedVoice);
  subscribe(true,[charts[0].id]);
  const screen7=await reportScreen('portrait');
  await openPage('call','portrait',screen7.panelSession);
  await until(()=>openPageEvents.length);
  assert.deepEqual(openPageEvents.splice(0),[{type:'openPage',version,orientation:'portrait',pageId:'call'}]);
  subscribe(true,['voice'],version-1);
  await delay(350);
  assert.ok(!discordFrames.some(f=>f.type==='discord'));
  subscribe(true,[charts[0].id,'voice']);
  await until(()=>discordFrames.some(f=>f.type==='discord'));
  const packet=discordFrames.find(f=>f.type==='discord');
  assert.equal(packet.version,version);
  assert.equal(packet.discord.status,'disabled');
  assert.equal(packet.discord.clientId,undefined);
  const action={type:'discordCommand',version,card:'voice',revision:packet.discord.revision,action:'mute',target:'',value:1};
  socket.send(JSON.stringify({...action,id:1}));
  await until(()=>discordFrames.some(f=>f.type==='ack' && f.id===1 && !f.ok));
  subscribe(true,[charts[0].id]);
  socket.send(JSON.stringify({...action,id:2}));
  await until(()=>discordFrames.some(f=>f.type==='ack' && f.id===2 && !f.ok));
  subscribe(true,['voice']);
  await until(()=>discordFrames.filter(f=>f.type==='discord').length===2);
  subscribe(false);
  socket.send(JSON.stringify({...action,id:3}));
  await until(()=>discordFrames.some(f=>f.type==='ack' && f.id===3 && !f.ok));
  console.log('PASS: v10 Discord on a second page, visibility, page changes, command rejection and protocol gate');
  const voiceClosed=once(socket,'close');socket.close();await voiceClosed;
  await stop();

  // Open a 0.6 publication with every removed card type, including an entire page of spectrum.
  const retired=['cpu.model','cpu.cores','cpu.logical','cpu.peak','cpu.frequency','gpu.model','gpu.power',
    'gpu.total','gpu.free','gpu.percent','gpu.encoder','gpu.decoder','ram.installed','ram.total','ram.free',
    'disk.letter','disk.total','disk.used','disk.free','disk.active','processes.count',
    'discord.controls','discord.channel','discord.members','discord.profile','discord.connection',
    'discord.volume','discord.mute','discord.deaf','discord.disconnect'];
  const previous={version:version+1,orientation:'reverseLandscape',monitoring,dashboards:{}};
  const expectedLayout=structuredClone(previous);
  delete expectedLayout.orientation;
  for(const view of ['portrait','landscape']){
    const music=view+'-music';
    const dashboard={
      rotation:{enabled:true,interactionPauseSeconds:18},
      navigation:{indicator:'names',position:'top',visibility:'always',placement:'overlay',showArrows:true,showCountdown:true},
      pages:[
        {...page(view,[{...discordCard,id:view+'-voice',rect},
          {...cards[0],id:view+'-jump',metric:'navigation.button',bar:false,rect,
            navigation:{action:'page',icon:'arrowRight',size:'medium',targetPageId:music}}],'Звонок'),
          responsiveOrder:[view+'-jump',view+'-voice'],
          canvas:{width:360,height:800,mode:'responsive',alignX:'center',alignY:'center',letterboxColor:'#111417'}},
        {...page(music,[],'Музыка'),rotation:{included:false,durationSeconds:26}},
        ...pages(view,1),
        ...pages(view+'-retired',3,0),
      ],
    };
    expectedLayout.dashboards[view]=structuredClone(dashboard);
    previous.dashboards[view]=dashboard;
    const oldCard=(metric,i)=>({...cards[0],metric,id:view+'-old-'+i});
    dashboard.pages[0].cards.push({...oldCard('cpu.model',31),rect});
    dashboard.pages[0].responsiveOrder.splice(1,0,view+'-old-31');
    dashboard.pages[1].cards.push(oldCard('media.spectrum',30));
    retired.forEach((metric,i)=>dashboard.pages[3+Math.floor(i/12)].cards.push(oldCard(metric,i)));
  }
  if(process.env.PHONEBOARD_06_EXE){
    await start(process.env.PHONEBOARD_06_EXE);
    await admin('publish',{...previous,version});
    assert.deepEqual(await mobile('/layout',null,200,'7'),previous);
    await stop();
  }else{
    const {DatabaseSync}=await import('node:sqlite');
    const db=new DatabaseSync(join(dir,'profile.db'));
    try{
      db.prepare('INSERT INTO publications(version,layout) VALUES (?,?)').run(previous.version,JSON.stringify(previous));
    }finally{db.close()}
  }
  await start();
  assert.equal((await admin('state')).migrationNotice,true);
  assert.deepEqual(await mobile('/layout'),expectedLayout);
  await admin('dismiss-migration',{});
  await mobile('/layout',null,426,'7');
  await admin('publish',expectedLayout,426);
  assert.deepEqual(await mobile('/layout'),expectedLayout);
  for(const metric of [...retired,'media.spectrum']){
    await admin('publish',wire(previous.version,[{...cards[0],metric}]),400);
  }
  expectedLayout.dashboards.portrait.pages[1].name='После обновления';
  await admin('publish',expectedLayout);
  expectedLayout.version++;
  await stop();
  await start();
  assert.equal((await admin('state')).migrationNotice,false);
  assert.deepEqual(await mobile('/layout'),expectedLayout);
  await openPanel();
  console.log('PASS: migrated 0.6 layout, navigation, Responsive, pairing, one-time notice and restart');
  await admin('revoke',{});
  await until(()=>socket.readyState===WebSocket.CLOSED);
  await mobile('/layout',null,403);
  await stop();
  await start();
  await mobile('/layout',null,403);
  const persisted=await admin('state');
  assert.deepEqual(persisted.layout,expectedLayout);
  assert.deepEqual(persisted.layout.monitoring,monitoring);
  await until(async()=> (await admin('state')).metrics?.values?.['ram.used']?.series?.length>0);
  assert.ok((await admin('state')).metrics.values['ram.used'].series.length<=2,'history stays in memory');
  console.log('PASS: auth, pairing, WSS, CPU/RAM, layout validation, publish, restart, revocation');
  const single={...cards[0],metric:'widget',widget,bar:false,overrides:{'title:text':'Моя карта'}};
  const firstVersion=persisted.layout.version+1;
  const snapshot=wire(firstVersion-1,[single]);
  await admin('publish',snapshot);
  await admin('library',{revision:1,widgets:[],favorites:[]});
  for(let n=0;n<9;n++) await admin('publish',wire(firstVersion+n,[]));
  const history=await admin('history');
  assert.deepEqual(history.map(row=>row.version),Array.from({length:10},(_,i)=>firstVersion+9-i));
  assert.ok(history.every(row=>row.publishedAt>0));
  const old=await admin('history/'+firstVersion);
  assert.deepEqual(old,{...snapshot,version:firstVersion});
  assert.equal((await admin('state')).layout.version,firstVersion+9);
  assert.deepEqual((await admin('library')).widgets,[]);
  await admin('publish',{...old,version:firstVersion+9});
  assert.deepEqual(cardsFrom((await admin('state')).layout),[single]);
  await admin('history/'+firstVersion,null,404);
  console.log('PASS: widget snapshots and ten dated publications survive library deletion');
}
try{
  if(process.argv.includes('--screen-upgrade')) await screenUpgrade();
  else if(process.argv.includes('--upgrade')) {
    assert.ok(process.env.PHONEBOARD_07_EXE);
    await upgrade();
  } else if(process.argv.some(arg=>['--delivery','--live','--acceptance'].includes(arg))) await delivery();
  else {
    if(process.argv.includes('--resources')) await start();
    else await smoke();
    await resources();
  }
}finally{
  socket?.terminate();
  await stop();
  await cleanProfile(dir);
}
