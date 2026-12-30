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
    assert.deepEqual(errors,[]);
    console.log('PASS: square and wide widgets across nine panel/page scaling combinations');
  } finally { await browser.close(); }
}
check().catch(e=>{console.error(e);process.exitCode=1;});
