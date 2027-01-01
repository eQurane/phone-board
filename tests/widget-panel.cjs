// Drives the packaged panel's message boundary without a USB connection.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

function publication(version, pageMode, mode) {
  const box = {color:'#88ccaa',x:0,y:0,w:140,h:40,open:[]};
  const widget = {id:'meter',name:'GPU',width:360,height:200,mode,layers:[
    {...box,id:'outer',kind:'column',widthMode:'fill',heightMode:'fill'},
    {...box,id:'readings',parent:'outer',kind:'row',widthMode:'fill',heightMode:'hug',wrap:true},
    {...box,id:'one',parent:'readings',kind:'text',locked:true,text:'GPU'},
    {...box,id:'two',parent:'readings',kind:'text',text:'95 %'},
    {...box,id:'three',parent:'outer',kind:'text',hidden:true,text:'hidden'},
  ]};
  const cards = [300,600].map((w,i)=>({
    id:'card-'+i,label:'GPU',metric:'widget',bar:false,color:'#ffffff',widget,
    rect:{x:i*350,y:0,w,h:750},
  }));
  const canvas = {mode:pageMode,width:800,height:320,alignX:'center',alignY:'center',letterboxColor:'#111417'};
  return {version,dashboards:{
    portrait:{pages:[{id:'one',name:'One',cards:[]}]},
    landscape:{pages:[{id:'two',name:'Two',canvas,cards,responsiveOrder:cards.map(c=>c.id)}]},
  }};
}

async function check() {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1080,height:600}});
    const errors = [];
    page.on('pageerror',err=>errors.push(err.message));
    await page.goto(pathToFileURL(join(__dirname,'../web/dist/panel/index.html')).href);
    let version = 0;
    for (const pageMode of ['fit','stretch','responsive']) {
      for (const mode of ['fit','stretch','responsive']) {
        const layout = publication(++version,pageMode,mode);
        await page.evaluate(layout=>window.postMessage(JSON.stringify({type:'layout',layout}),'*'),layout);
        await page.waitForFunction(({mode,pageMode})=>{
          const shapes = Array.from(document.querySelectorAll('svg[aria-label="GPU"]'));
          return shapes.length===2 && shapes.every(svg=> {
            const box = svg.viewBox.baseVal;
            if (mode === 'responsive') return svg.clientWidth>0 && Math.abs(box.width-svg.clientWidth)<1 &&
              Math.abs(box.height-svg.clientHeight)<1 && (pageMode==='responsive'||box.width<500);
            return box.width===360 && box.height===200 &&
              svg.getAttribute('preserveAspectRatio')===(mode==='stretch'?'none':'xMidYMid meet');
          });
        },{mode,pageMode},{timeout:4000});
        const shapes = page.locator('svg[aria-label="GPU"]');
        assert.deepEqual(await shapes.allTextContents(),['GPU95 %','GPU95 %']);
        if (pageMode !== 'responsive') {
          const ys = await shapes.evaluateAll(items=>items.map(svg=>{
            const [a,b] = svg.querySelectorAll('text');
            return b.getBoundingClientRect().top - a.getBoundingClientRect().top;
          }));
          assert.equal(ys[0]>1,mode==='responsive');
          assert.equal(ys[1],0);
        }
      }
    }
    await page.addInitScript(()=>{
      window.sent=[];
      window.PhoneBoard={postMessage:raw=>window.sent.push(JSON.parse(raw))};
    });
    await page.reload();
    page.setDefaultTimeout(4500);
    const layout=publication(++version,'fit','fit');
    const pages=layout.dashboards.landscape.pages;
    const card=pages[0].cards[0];
    pages[0].cards=[card];
    pages[0].responsiveOrder=[card.id];
    card.rect={x:0,y:0,w:1000,h:1000};
    const box={color:'#ccffff',open:[],x:0,y:0,w:160,h:40,font:15};
    const btn=(id,action,x,y)=>({...box,id,kind:'button',action,x,y});
    card.widget.layers=[
      {...box,id:'art',kind:'cover',w:40},{...box,id:'track',kind:'track',x:48},
      {...box,id:'level',kind:'volume',app:'player.exe',x:240,w:100},
      btn('toggle','playPause',0,44), {...btn('up','volumeUp',180,44),app:'player.exe'},
      btn('mic','discordMute',0,88),btn('pin','togglePin',180,88),
      {...btn('goto','page',0,132),targetPageId:'third'},
      btn('leave','disconnect',180,132),
    ];
    pages.push({id:'third',name:'Third',cards:[{id:'back',label:'Back',metric:'widget',bar:false,color:'#ffffff',
      widget:{...card.widget,id:'back',layers:[btn('prev','previous',0,0)]}}]});
    const emit = event=>page.evaluate(data=>window.postMessage(JSON.stringify(data),'*'),event);
    await emit({type:'layout',layout});
    await page.waitForFunction(()=>window.sent.some(m=>m.type==='visibility'&&m.cards.includes('card-0')));
    const player={id:'song',title:'Test track',artist:'Artist',playing:true,controls:['play','pause'],positionMs:0,durationMs:1};
    const master={id:'mix',label:'Master',volume:80,muted:false};
    const mixer={master,apps:[{...master,id:'app',label:'Player.exe',volume:0}]};
    await emit({type:'media',version,media:{player,mixer}});
    const button = name=>page.getByRole('button',{name,exact:true});
    await page.getByText('Test track',{exact:true}).waitFor();
    await page.getByText('0 %',{exact:true}).waitFor();
    await page.getByText('♪',{exact:true}).waitFor();
    const cover = await page.evaluate(()=>document.createElement('canvas').toDataURL());
    await emit({type:'media',version,media:{player:{...player,cover},mixer}});
    await page.locator('image[href^="data:image/png"]').waitFor();
    await emit({type:'media',version,media:{player:{...player,cover:'data:image/png;base64,AAAA'},mixer}});
    await page.getByText('♪',{exact:true}).waitFor();
    await emit({type:'media',version:version-1,media:{player:null,mixer:null}});
    await button('Пауза').click();
    await emit({type:'media',version,media:{player:{...player,playing:false},mixer}});
    await button('Слушать').click();
    await button('Громче').click();
    await emit({type:'media',version,media:{player,mixer:{master,apps:[...mixer.apps,{...mixer.apps[0],id:'other'}]}}});
    await page.waitForFunction(()=>!document.body.textContent.includes('0 %'));
    assert.ok(await button('Громче').isDisabled());
    await emit({type:'media',version,media:{player:null,mixer:{master,apps:[]}}});
    await page.waitForFunction(()=>!document.body.textContent.includes('Test track'));
    assert.ok(await button('Громче').isDisabled());
    await emit({type:'discord',version,discord:{status:'connected',revision:4,mute:false,deaf:null,
      channel:null,username:null,guild:null,volume:null,ping:null,averagePing:null,elapsed:null,pings:[],members:[],memberCount:0}});
    await button('Discord · Микрофон').click();
    await emit({type:'ack',id:4,ok:true});
    await emit({type:'discord',version,discord:{status:'connected',revision:5,mute:true,deaf:null,
      channel:'Test',username:null,guild:null,volume:null,ping:null,averagePing:null,elapsed:null,pings:[],members:[],memberCount:0}});
    await button('Discord · Выйти из канала').click();
    await button('Выйти из канала?').waitFor();
    assert.equal(await page.evaluate(()=>window.sent.filter(m=>m.action==='disconnect').length),0);
    await button('Выйти из канала?').click();
    assert.deepEqual(await page.evaluate(()=>window.sent.filter(m=>m.action).map(m=>
      [m.card,m.button,m.action,m.target,m.version,m.value??null,m.revision??null])),[
      [card.id,'toggle','pause','song',version,null,null],[card.id,'toggle','play','song',version,null,null],
      [card.id,'up','volumeUp','app',version,null,null],[card.id,'mic','mute','',version,1,4],
      [card.id,'leave','disconnect','',version,0,5],
    ]);
    await button('Закрепить').click();
    await button('Открепить').waitFor();
    await button('К странице').click();
    await button('Предыдущая страница').click();
    await button('Закрепить').waitFor();
    // Hold a real pointer on the active page while three snapshots arrive.
    await page.waitForTimeout(380);
    await page.mouse.move(7,7);
    await page.mouse.down();
    for (const n of [1,2,3]) {
      await emit({type:'target',version:version+n});
      await emit({type:'layout',layout:{...layout,version:version+n}});
    }
    await page.waitForTimeout(150);
    const switches = () => page.evaluate(v=>window.sent.filter(m=>m.type==='visibility'&&m.visible&&m.version>v).map(m=>m.version),version);
    assert.deepEqual(await switches(),[]);
    assert.deepEqual(await page.evaluate(()=>window.sent.filter(m=>m.type==='discard').map(m=>m.version)),
      [version+1,version+2]);
    await page.mouse.up();
    await page.waitForFunction(v=>window.sent.some(m=>m.type==='visibility'&&m.visible&&m.version===v),version+3);
    assert.deepEqual([...new Set(await switches())],[version+3]);
    await button('Закрепить').click();
    const liveVersion=2**52;
    const live={...layout,version:liveVersion,livePage:'third'};
    await emit({type:'target',version:liveVersion});
    await emit({type:'layout',layout:live});
    await button('Завершить Live Preview').waitFor();
    await button('Предыдущая страница').click();
    await button('Закрепить').waitFor();
    await emit({type:'layout',layout:{...live,version:liveVersion+1}});
    await button('Закрепить').waitFor();
    await page.waitForFunction(v=>window.sent.some(m=>m.type==='visibility'&&m.version===v),liveVersion+1);
    await emit({type:'media',version:liveVersion+1,media:{player,mixer}});
    const pause=button('Пауза');
    const actions = ()=>page.evaluate(()=>window.sent.filter(m=>m.action).length);
    async function cancelledPress(control, update, changed, reason, position) {
      const before = await actions();
      await control.hover({position});
      await page.mouse.down();
      await update();
      await changed.waitFor();
      await page.mouse.up();
      assert.equal(await actions(),before,reason);
    }
    // Live telemetry can change the meaning of a toggle without a new layout.
    await cancelledPress(pause,()=>emit({type:'media',version:liveVersion+1,media:{player:{...player,playing:false},mixer}}),
      button('Слушать'),'an interrupted Pause must not start playback');
    await cancelledPress(button('Громче'),()=>emit({type:'media',version:liveVersion+1,media:{player,mixer:{master,
      apps:[{...mixer.apps[0],id:'replacement',volume:51}]}}}),page.getByText('51 %',{exact:true}),
      'a new audio session with the same name must not inherit a press');
    await emit({type:'media',version:liveVersion+1,media:{player,mixer}});
    await pause.hover();
    await page.mouse.down();
    const replaced=structuredClone(live);
    replaced.version=liveVersion+2;
    replaced.dashboards.landscape.pages[0].cards[0].widget.layers.find(l=>l.id==='toggle').action='lockComputer';
    await emit({type:'target',version:replaced.version});
    await emit({type:'layout',layout:replaced});
    await page.waitForTimeout(100);
    assert.equal(await pause.count(),1);
    await page.mouse.up();
    await button('Заблокировать компьютер').waitFor();
    const tap=await page.evaluate(()=>window.sent.filter(m=>m.action).at(-1));
    assert.deepEqual([tap.version,tap.action],[liveVersion+1,'pause']);
    await emit({type:'layout',layout:{...live,version:liveVersion+3,liveSelection:1}});
    await button('Предыдущая страница').waitFor();
    await button('Завершить Live Preview').click();
    await page.waitForFunction(()=>window.sent.some(m=>m.type==='endPreview'));
    await emit({type:'target',version:version+3});
    await emit({type:'layout',layout:{...layout,version:version+3}});
    await button('Открепить').waitFor();
    assert.equal(await button('Завершить Live Preview').count(),0);
    const builtIn=publication(version+4,'fit','fit');
    builtIn.dashboards.landscape.pages[0].cards.forEach((c,i)=>{
      delete c.widget;
      c.metric=i ? 'media.mixer' : 'media.player';
    });
    await emit({type:'target',version:builtIn.version});
    await emit({type:'layout',layout:builtIn});
    await page.waitForFunction(v=>window.sent.some(m=>m.type==='visibility'&&m.version===v&&m.cards.length===2),builtIn.version);
    const updateMedia=(player,mixer)=>emit({type:'media',version:builtIn.version,media:{player,mixer}});
    await updateMedia(player,mixer);
    const before = await actions();
    await cancelledPress(pause,()=>updateMedia({...player,playing:false},mixer),
      button('Воспроизвести'),'a built-in player must not invert the pressed action');
    const mute=button('Звук · Master');
    await cancelledPress(mute,()=>updateMedia(player,{...mixer,master:{...master,muted:true}}),
      page.getByRole('button',{name:'Звук · Master',pressed:false}),'a mute press must not unmute the channel');
    await mute.click();
    assert.equal(await actions(),before+1);
    const voice=publication(version+5,'fit','fit');
    const voicePage=voice.dashboards.landscape.pages[0];
    voicePage.cards=[{id:'voice',metric:'discord.voice',label:'Discord',bar:false,color:'#ffffff'}];
    voicePage.responsiveOrder=['voice'];
    await emit({type:'target',version:voice.version});
    await emit({type:'layout',layout:voice});
    await page.waitForFunction(()=>window.sent.some(m=>m.type==='visibility'&&m.cards.includes('voice')));
    const memberMute = localMute=>emit({type:'discord',version:voice.version,discord:{
      status:'connected',revision:localMute?12:11,mute:false,deaf:false,channel:'Test',username:null,guild:null,
      volume:null,ping:null,averagePing:null,elapsed:null,pings:[],memberCount:1,
      members:[{id:'123',name:'Test',self:false,bot:false,speaking:false,mute:false,deaf:false,localMute,volume:100}],
    }});
    await memberMute(false);
    const member=button('Приглушение — Test');
    await cancelledPress(member,()=>memberMute(true),page.getByRole('button',{name:'Приглушение — Test',pressed:true}),
      'a changed Discord state must not invert a pending mute',{x:5,y:12});
    await member.press('Enter');
    assert.equal(await actions(),before+2);
    card.widget.layers=[btn('lock','lockComputer',0,0)];
    await emit({type:'target',version:version+6});
    await emit({type:'layout',layout:{...layout,version:version+6}});
    await button('Заблокировать компьютер').click();
    const lock=await page.evaluate(()=>window.sent.filter(m=>m.action).at(-1));
    assert.deepEqual([lock.action,lock.target,lock.card,lock.button],['lockComputer','windows',card.id,'lock']);
    assert.deepEqual(errors,[]);
    console.log('PASS: widget media, unavailable targets, voice commands, pinning and page links');
    console.log('PASS: square and wide widgets across nine panel/page scaling combinations');
  } finally { await browser.close(); }
}
check().catch(e=>{console.error(e);process.exitCode=1;});
