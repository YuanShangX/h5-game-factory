import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

export async function contentHash(root) {
  const files=[];
  async function visit(dir) {
    for (const entry of await fs.readdir(dir,{withFileTypes:true})) {
      if (['.git','node_modules','__pycache__'].includes(entry.name)) continue;
      const full=path.join(dir,entry.name);
      if (entry.isDirectory()) await visit(full);
      else if(entry.isFile()) files.push(path.relative(root,full).split(path.sep).join('/'));
    }
  }
  await visit(root); const lines=[];
  for(const file of files.sort()) lines.push(file+'\0'+crypto.createHash('sha256').update(await fs.readFile(path.join(root,file))).digest('hex')+'\n');
  return crypto.createHash('sha256').update(lines.join('')).digest('hex');
}

// Observe actual HTMLMediaElement promises/events, independently of game hooks.
export function audioProbe() {
  window.__audioObserved=[];window.__audioSummary={requested:0,playing:0,failures:0,maxBgm:0,maxSfx:0,sources:{}}; const play=HTMLMediaElement.prototype.play,mediaElements=new Set();
  HTMLMediaElement.prototype.play=function(...args) {
    const media=this;mediaElements.add(media); const add=(event)=>{const active=[...mediaElements].filter(m=>!m.paused&&!m.ended),bgm=active.filter(m=>m.loop).length,sfx=active.filter(m=>!m.loop).length,src=media.currentSrc||media.src,summary=window.__audioSummary;summary.maxBgm=Math.max(summary.maxBgm,bgm);summary.maxSfx=Math.max(summary.maxSfx,sfx);if(event==='requested')summary.requested++;if(event==='playing'){summary.playing++;summary.sources[src]=(summary.sources[src]||0)+1;}if(event.startsWith('error:'))summary.failures++;window.__audioObserved.push({event,src,muted:media.muted,paused:media.paused,activeBgm:bgm,activeSfx:sfx}); if(window.__audioObserved.length>300)window.__audioObserved.shift();};
    add('requested'); const result=play.apply(this,args);
    if(result?.then)result.then(()=>add('playing'),e=>add((e.name==='AbortError'?'cancelled:':'error:')+e.name));
    return result;
  };
  for(const name of ['AudioBufferSourceNode','OscillatorNode']) {
    const proto=window[name]?.prototype;if(!proto)continue;const start=proto.start;
    proto.start=function(...args){
      const source=this;try {const result=start.apply(this,args);window.__audioObserved.push({event:source.context.state==='running'?'playing':'scheduled',backend:'webaudio',contextState:source.context.state});return result;}
      catch(e){window.__audioObserved.push({event:'error:'+e.name,backend:'webaudio'});throw e;}
    };
  }
}

// Plans may describe DOM controls, canvas coordinates, held input and drags.
export async function replayUI(page,move) {
  if(move.selector||move.action) {
    const target=page.locator(move.selector||`[data-action="${move.action}"]`);
    if(!move.durationMs&&!move.moves?.length)return target.tap();
    const box=await target.boundingBox();if(!box)throw Error('Replay control missing');move={...move,x:box.x+box.width/2,y:box.y+box.height/2};
  }
  if(!Number.isFinite(move.x)||!Number.isFinite(move.y))throw Error('Replay requires selector, action or coordinates');
  await page.mouse.move(move.x,move.y);await page.mouse.down();
  try {for(const point of move.moves||[]){await page.mouse.move(point.x,point.y);await page.evaluate(ms=>window.__gameTest.step(ms),point.durationMs||16);}await page.evaluate(ms=>window.__gameTest.step(ms),move.durationMs||16);}
  finally {await page.mouse.up();}
}

export function runtimeProbe() {
  window.__runtimeApiCalls=[];
  for(const [owner,name] of [[navigator.mediaDevices,'getUserMedia'],[navigator,'getUserMedia'],[window,'open'],[window,'RTCPeerConnection']]) {
    if(!owner||!owner[name])continue;
    owner[name]=function(){window.__runtimeApiCalls.push(name);throw Error('Prohibited runtime API: '+name);};
  }
}

export async function runBehavioral(browser,root,url) {
  let spec;
  try { spec=JSON.parse(await fs.readFile(path.join(root,'qa-scenarios.json'),'utf8')); }
  catch(e) { if(e.code==='ENOENT')return {status:'NOT_APPLICABLE',reason:'legacy game without pipeline-v2 scenarios'}; throw e; }
  const report={schema:'h5-behavioral/v1',generated_at:new Date().toISOString(),content_sha256:await contentHash(root),tool_version:1,seeds:spec.seeds,strategies:[],ui:[],offline:[],errors:[]};
  const inv=JSON.parse(await fs.readFile(path.join(root,'gameplay-invariants.json'),'utf8'));
  if(spec.schema!=='h5-qa-scenarios/v1'||!Array.isArray(spec.seeds)||spec.seeds.length!==20||spec.seeds.some((s,i)=>s!==i)||!inv.invariants?.length) throw Error('Invalid scenarios or missing seeds 0..19/invariants');
  const variants=[{}];
  for(const [name,p] of Object.entries(spec.parameters||{})) {
    if(![p.min,p.default,p.max].every(Number.isFinite)||p.min>p.default||p.default>p.max)throw Error('Invalid parameter bounds: '+name);
    for(const value of new Set([p.min,p.default,p.max]))variants.push({[name]:value});
  }
  variants.push(...(spec.combinations||[]));
  const context=await browser.newContext({viewport:{width:390,height:700},hasTouch:true});
  const page=await context.newPage(); await page.addInitScript(audioProbe);await page.addInitScript(runtimeProbe);
  await context.route('**/*',route=>{const u=new URL(route.request().url());if(['http:','https:'].includes(u.protocol)&&u.origin!==new URL(url).origin){report.errors.push('external-request:'+u.href);return route.abort();}return route.continue();});
  page.on('pageerror',e=>report.errors.push(e.message)); page.on('console',m=>{if(m.type()==='error')report.errors.push(m.text());});
  try {
    await page.goto(url); await page.waitForFunction(()=>window.__gameTest?.meta?.pipelineVersion===2);
    await page.locator('[data-qa="start"]').tap();
    await page.waitForTimeout(250);
    const levels=await page.evaluate(()=>window.__gameTest.listLevels());
    for(const level of levels) {
      const id=typeof level==='object'?level.id:level;
      await page.evaluate(level=>window.__gameTest.reset({seed:0,level,deterministic:true}),id);
      const plan=await page.evaluate(()=>window.__gameTest.getPlan());
      if(!Array.isArray(plan)||!plan.length)throw Error('Missing legal UI replay for level '+id);
      for(const move of plan) await replayUI(page,move);
      const state=await page.evaluate(()=>window.__gameTest.getState());
      report.ui.push({level:id,inputs:plan.length,won:state.won,score:state.score});
    }
    // Simulation policies use the same input router and clock as the real controls.
    report.strategies=await page.evaluate(({spec,inv,variants})=>{
      const gt=window.__gameTest, rows=[];
      const equal=(a,b)=>{if(a===b)return true;if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;return Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&equal(a[k],b[k]));};
      const check=state=>inv.invariants.filter(i=>{
        let v=state;for(const k of i.path.split('.'))v=v?.[k];
        const numeric=typeof v==='number'&&Number.isFinite(v);
        return !({exists:()=>v!=null,finite:()=>numeric,eq:()=>equal(v,i.value),gte:()=>numeric&&v>=i.value,lte:()=>numeric&&v<=i.value,one_of:()=>Array.isArray(i.value)&&i.value.some(x=>equal(v,x))}[i.op]?.());
      }).map(i=>i.id);
      const press=(action,id=51)=>{gt.applyInput({phase:'start',action,pointerId:id,value:1});gt.applyInput({phase:'end',action,pointerId:id,value:0});};
      const policies=['legal','idle','spam','hold','fixed-rhythm'];
      for(const parameters of variants)for(const seed of spec.seeds)for(const level of gt.listLevels())for(const policy of policies) {
        const id=typeof level==='object'?level.id:level;
        gt.reset({seed,parameters,level:id,deterministic:true});
        const initial=gt.getState(); let violations=check(initial), steps=0, rng=(seed+1)*1234567;
        let plan=policy==='legal'?gt.getPlan():[];
        if(policy==='legal'&&(!Array.isArray(plan)||!plan.length))violations.push('missing-legal-plan');
        if(policy==='hold')gt.applyInput({phase:'start',action:gt.meta.actions[0],pointerId:51,value:1});
        for(;steps<(spec.maxSteps||100);steps++) {
          if(gt.getState().won||gt.getState().lost)break;
          if(policy==='legal') {
            const move=plan[steps];if(!move)break;
            if(move.action||Number.isFinite(move.x)) {
              gt.applyInput({...move,phase:'start',pointerId:51,value:1});
              for(const point of move.moves||[]){gt.applyInput({...move,...point,phase:'move',pointerId:51,value:1});gt.step(point.durationMs||16);}
              if(move.durationMs)gt.step(move.durationMs);
              gt.applyInput({...move,phase:'end',pointerId:51,value:0});
            } else if(gt.applyMove)gt.applyMove(move);else throw Error('Unsupported legal replay');
          }
          else if(policy==='spam') {rng=(Math.imul(rng,1664525)+1013904223)>>>0;press(gt.meta.actions[(rng>>>16)%gt.meta.actions.length]);}
          else if(policy==='fixed-rhythm')press(gt.meta.actions[steps%gt.meta.actions.length]);
          gt.step(policy==='legal'?16:500);
          violations.push(...check(gt.getState()));
        }
        gt.applyInput({phase:'cancel-all'});
        const input=gt.getInputState();
        const nonzero=v=>typeof v==='number'?Math.abs(v)>.00001:Array.isArray(v)?v.some(nonzero):v&&typeof v==='object'?Object.values(v).some(nonzero):v===true;
        if(nonzero(input))violations.push('input-release');
        const state=gt.getState();
        let mirror;try{mirror=JSON.parse(window.render_game_to_text());}catch{violations.push('text-json');}
        if(mirror&&JSON.stringify(mirror)!==JSON.stringify(state))violations.push('state-mirror');
        for(const field of ['screen','player','score','lives','level','enemies','interactables','won','lost'])if(!(field in state))violations.push('missing-state:'+field);
        rows.push({seed,level:id,parameters,policy,steps,won:state.won,lost:state.lost,score:state.score,reason:state.lossReason||null,violations:[...new Set(violations)]});
      }
      gt.reset({seed:0,level:1,deterministic:true}); const a=JSON.stringify(gt.getState());gt.step(100);gt.reset({seed:0,level:1,deterministic:true});
      if(a!==JSON.stringify(gt.getState()))rows.push({policy:'reset',violations:['nondeterministic-reset']});
      return rows;
    },{spec,inv,variants});
    await page.evaluate(()=>window.__gameTest.reset({seed:0,level:1,deterministic:false}));
    await page.locator('[data-qa="pause"]').tap(); await page.locator('[data-qa="resume"]').tap();
    await page.locator('[data-qa="mute"]').tap();
    report.mute=await page.evaluate(()=>window.__gameTest.getAudioState().muted===true);
    await page.locator('[data-qa="mute"]').tap();
    await page.waitForTimeout(250); report.audio=await page.evaluate(()=>window.__audioObserved);
    report.audioSummary=await page.evaluate(()=>window.__audioSummary);
    report.runtimeApiCalls=await page.evaluate(()=>window.__runtimeApiCalls);
    // A real loss through normal actions must expose a working visible retry.
    await page.evaluate(()=>window.__gameTest.reset({seed:0,level:1,deterministic:true}));
    for(let i=0;i<spec.maxSteps;i++) {
      if(await page.evaluate(()=>window.__gameTest.getState().lost))break;
      await page.locator(`[data-action="${spec.lossAction}"]`).tap();
    }
    report.realLoss=await page.evaluate(()=>window.__gameTest.getState().lost);
    if(report.realLoss){await page.locator('[data-qa="retry"]').tap();report.retry=await page.evaluate(()=>!window.__gameTest.getState().lost&&window.__gameTest.getState().screen==='play');}
    for(const vp of [[320,568],[360,640],[375,667],[390,700],[428,926],[430,760]]) {
      await page.setViewportSize({width:vp[0],height:vp[1]});
      await page.goto(pathToFileURL(path.join(root,'index.html')).href);
      await page.waitForFunction(()=>window.__gameTest?.getState); await page.locator('[data-qa="start"]').tap();
      const commands=await page.evaluate(()=>window.__gameTest.getPlan());
      for(const command of commands)await replayUI(page,command);
      const state=await page.evaluate(()=>window.__gameTest.getState());
      report.offline.push({viewport:vp.join('x'),won:state.won});
      report.runtimeApiCalls.push(...await page.evaluate(()=>window.__runtimeApiCalls));
    }
    const legal=report.strategies.filter(r=>r.policy==='legal');
    report.failures=[];
    if(legal.some(r=>!r.won)||!legal.length||report.ui.some(r=>!r.won))report.failures.push('legal-strategy-failed');
    if(report.strategies.some(r=>r.violations.length))report.failures.push('invariant-failed');
    for(const policy of ['idle','spam','hold','fixed-rhythm']) {
      const rows=report.strategies.filter(r=>r.policy===policy), rate=rows.filter(r=>r.won).length/rows.length;
      if(rate>(spec.maxExploitWinRate??0.05))report.failures.push('exploit:'+policy);
    }
    if(!report.realLoss||!report.retry)report.failures.push('loss-retry');
    if(!report.mute||!report.audio.some(e=>e.event==='playing')||report.audio.some(e=>e.event.startsWith('error:')))report.failures.push('actual-audio');
    if(report.audioSummary.maxBgm>1)report.failures.push('actual-bgm-concurrency');
    if(report.audioSummary.failures)report.failures.push('actual-audio-play-failures');
    if(report.offline.some(r=>!r.won))report.failures.push('offline-play');
    if(report.errors.length)report.failures.push('runtime-errors');
    if(report.runtimeApiCalls.length)report.failures.push('prohibited-runtime-api');
    report.status=report.failures.length?'FAIL':'PASS'; return report;
  } finally {await context.close();}
}
