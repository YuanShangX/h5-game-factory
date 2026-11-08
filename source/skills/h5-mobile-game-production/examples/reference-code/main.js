(() => {
  'use strict';

  const W = 720, H = 1280;
  const canvas = document.getElementById('gameCanvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const clamp = (v,a,b) => Math.max(a,Math.min(b,v));
  const lerp = (a,b,t) => a+(b-a)*t;
  const rand = (a,b) => a+Math.random()*(b-a);
  const pick = (arr) => arr[(Math.random()*arr.length)|0];
  const now = () => performance.now()/1000;

  // Required runtime asset API.
  window.lib = window.lib || {};
  window.lib.assets = Object.assign({}, window.__ASSET_PATHS__ || {});
  window.lib.getAsset = function(assetId, fallback) {
    return window.lib.assets[assetId] || fallback || assetId;
  };

  // Required runtime config API. Data mirrors game_config.json for robust file:// loading.
  const configData = JSON.parse(JSON.stringify(window.__GAME_CONFIG_DATA__ || {}));
  const pathParts = (p) => String(p).split('.').filter(Boolean);
  window.gameConfig = window.gameConfig || {};
  window.gameConfig.get = function(path, fallback) {
    let cur = configData;
    for (const part of pathParts(path)) {
      const key = /^\d+$/.test(part) ? Number(part) : part;
      if (cur == null || !(key in cur)) return fallback;
      cur = cur[key];
    }
    return cur === undefined ? fallback : cur;
  };
  window.gameConfig.set = function(path, value) {
    const parts = pathParts(path);
    if (!parts.length) return false;
    let cur = configData;
    for (let i=0;i<parts.length-1;i++) {
      const key = /^\d+$/.test(parts[i]) ? Number(parts[i]) : parts[i];
      const next = /^\d+$/.test(parts[i+1]) ? [] : {};
      if (cur[key] == null || typeof cur[key] !== 'object') cur[key] = next;
      cur = cur[key];
    }
    const last = /^\d+$/.test(parts.at(-1)) ? Number(parts.at(-1)) : parts.at(-1);
    cur[last] = value;
    return true;
  };

  // Safe area: use native bridge when available and apply it to DOM and Canvas layout.
  let safeArea = { top:0, right:0, bottom:0, left:0 };
  try {
    if (window.bridge && window.bridge.viewport && window.bridge.viewport.getSafeArea) {
      const nativeSafeArea = window.bridge.viewport.getSafeArea();
      if (nativeSafeArea && typeof nativeSafeArea === 'object') safeArea = Object.assign(safeArea, nativeSafeArea);
    }
  } catch (_) {}
  document.documentElement.style.setProperty('--safe-top', `${Number(safeArea.top)||0}px`);
  document.documentElement.style.setProperty('--safe-right', `${Number(safeArea.right)||0}px`);
  document.documentElement.style.setProperty('--safe-bottom', `${Number(safeArea.bottom)||0}px`);
  document.documentElement.style.setProperty('--safe-left', `${Number(safeArea.left)||0}px`);
  let safeTopDesign = 0, safeBottomDesign = 0;
  function updateSafeDesign() {
    const r = canvas.getBoundingClientRect();
    const sy = H / Math.max(1,r.height);
    safeTopDesign = clamp((Number(safeArea.top)||0)*sy,0,90);
    safeBottomDesign = clamp((Number(safeArea.bottom)||0)*sy,0,90);
  }
  window.addEventListener('resize', updateSafeDesign);
  updateSafeDesign();

  // Storage prefers native bridge.storage, with a small local fallback.
  async function saveValue(key, value) {
    try {
      if (window.bridge && window.bridge.storage && window.bridge.storage.set) {
        return await window.bridge.storage.set(key, JSON.stringify(value));
      }
    } catch (_) {}
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
  }
  async function loadValue(key, fallback) {
    try {
      if (window.bridge && window.bridge.storage && window.bridge.storage.get) {
        const v = await window.bridge.storage.get(key);
        if (v !== undefined && v !== null && v !== '') return typeof v === 'string' ? JSON.parse(v) : v;
      }
    } catch (_) {}
    try {
      const v = localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch (_) { return fallback; }
  }

  const imageIds = [
    'bg_sky_city','key_art',
    'train_blue','train_red','train_yellow','train_hazard','train_royal',
    'station_harbor','station_factory','station_solar','station_cargo','station_central',
    'dispatcher_idle','dispatcher_point','dispatcher_cheer','dispatcher_alarm','corgi_idle','corgi_run',
    'decor_switch_lever','decor_signal','decor_tunnel','decor_bridge',
    'ui_pause','ui_play','ui_home','ui_restart','ui_sound_on','ui_sound_off','ui_freeze','ui_auto','ui_repair','ui_warning','ui_combo','ui_sparkle','ui_coin'
  ];
  const images = {};
  async function loadImages() {
    let done=0;
    await Promise.all(imageIds.map(id => new Promise(resolve => {
      const im = new Image();
      im.onload = () => { images[id]=im; done++; $('#loadBar').style.width=`${Math.round(done/imageIds.length*100)}%`; resolve(); };
      im.onerror = () => { done++; $('#loadBar').style.width=`${Math.round(done/imageIds.length*100)}%`; resolve(); };
      im.src = window.lib.getAsset(id);
    })));
  }

  class AudioManager {
    constructor(){ this.enabled=true; this.bgm=null; this.last={}; }
    init(){
      this.bgm = new Audio(window.lib.getAsset('audio_bgm'));
      this.bgm.loop = true; this.bgm.volume=.23; this.bgm.preload='auto';
    }
    music(){ if(!this.enabled||!this.bgm)return; this.bgm.play().catch(()=>{}); }
    stop(){ if(this.bgm) this.bgm.pause(); }
    sfx(name, volume=.45){
      if(!this.enabled) return;
      const t=performance.now(); if(this.last[name] && t-this.last[name]<55) return; this.last[name]=t;
      const a=new Audio(window.lib.getAsset('audio_'+name)); a.volume=volume; a.play().catch(()=>{});
    }
    toggle(){ this.enabled=!this.enabled; if(this.enabled)this.music();else this.stop(); updateSoundIcon(); saveValue('cloudrail_audio',{enabled:this.enabled}); }
  }
  const audio = new AudioManager(); audio.init();

  const screens = {
    home:$('#homeScreen'), levels:$('#levelScreen'), how:$('#howScreen'), pause:$('#pauseScreen'), result:$('#resultScreen')
  };
  function showScreen(name){ Object.values(screens).forEach(el=>el.classList.add('hidden')); if(name) screens[name].classList.remove('hidden'); }
  let toastTimer=0;
  function toast(msg){ const el=$('#toast'); el.textContent=msg; el.classList.add('show'); clearTimeout(toastTimer); toastTimer=setTimeout(()=>el.classList.remove('show'),1200); }
  function updateSoundIcon(){ $('#soundBtn img').src=window.lib.getAsset(audio.enabled?'ui_sound_on':'ui_sound_off'); }

  const STATION_META = [
    {key:'harbor', label:'HARBOR', train:'blue', color:'#43a9ff'},
    {key:'factory',label:'FACTORY',train:'red',color:'#ef5c4f'},
    {key:'solar',label:'SOLAR',train:'yellow',color:'#ffd44c'},
    {key:'cargo',label:'CARGO',train:'hazard',color:'#78d06a'},
    {key:'central',label:'CENTRAL',train:'royal',color:'#d8b8ff'}
  ];

  const THEMES = {
    sunny:{tint:null, fog:0, rain:false}, harbor:{tint:'rgba(65,190,220,.08)',fog:0,rain:false},
    storm:{tint:'rgba(35,55,105,.35)',fog:.12,rain:true}, industrial:{tint:'rgba(110,70,40,.15)',fog:.06,rain:false},
    sunset:{tint:'rgba(255,105,45,.23)',fog:.03,rain:false}, fog:{tint:'rgba(190,220,235,.18)',fog:.26,rain:false},
    night:{tint:'rgba(10,28,80,.55)',fog:.10,rain:false}, finale:{tint:'rgba(60,36,120,.36)',fog:.06,rain:false}
  };

  const MAP_PRESETS = [
    {hub:[360,300],left:[225,505],right:[500,495],mid:[455,690],stationY:940,bends:[-55,0,50]},
    {hub:[350,330],left:[180,520],right:[535,500],mid:[410,700],stationY:945,bends:[60,-20,-65]},
    {hub:[375,350],left:[250,545],right:[500,540],mid:[535,710],stationY:950,bends:[-90,45,80]},
    {hub:[350,385],left:[175,555],right:[520,560],mid:[420,745],stationY:955,bends:[80,-60,35]}
  ];

  function buildGraph(mapIndex, activeStations) {
    const p=MAP_PRESETS[mapIndex%MAP_PRESETS.length];
    const sy=140+safeTopDesign*.35;
    const nodes={
      s0:{id:'s0',x:100,y:sy,kind:'spawn',outs:['e0']}, s1:{id:'s1',x:360,y:sy-18,kind:'spawn',outs:['e1']}, s2:{id:'s2',x:620,y:sy,kind:'spawn',outs:['e2']},
      hub:{id:'hub',x:p.hub[0],y:p.hub[1],kind:'junction',choice:0,outs:['e3','e4'],brokenUntil:0,autoOnce:false},
      left:{id:'left',x:p.left[0],y:p.left[1],kind:'junction',choice:0,outs:['e5','e6'],brokenUntil:0,autoOnce:false},
      right:{id:'right',x:p.right[0],y:p.right[1],kind:'junction',choice:0,outs:['e7','e8'],brokenUntil:0,autoOnce:false},
      mid:{id:'mid',x:p.mid[0],y:p.mid[1],kind:'junction',choice:0,outs:['e9','e10'],brokenUntil:0,autoOnce:false},
      st0:{id:'st0',x:82,y:p.stationY,kind:'station',station:0}, st1:{id:'st1',x:220,y:p.stationY+6,kind:'station',station:1},
      st2:{id:'st2',x:360,y:p.stationY,kind:'station',station:2}, st3:{id:'st3',x:500,y:p.stationY+6,kind:'station',station:3}, st4:{id:'st4',x:638,y:p.stationY,kind:'station',station:4}
    };
    const edges={};
    function edge(id,from,to,bend=0){
      const a=nodes[from],b=nodes[to]; const mx=(a.x+b.x)/2, my=(a.y+b.y)/2; const dx=b.x-a.x,dy=b.y-a.y; const len=Math.hypot(dx,dy)||1;
      const cx=mx + (-dy/len)*bend, cy=my + (dx/len)*bend;
      const e={id,from,to,cx,cy}; e.length=curveLength(a,e,b); edges[id]=e;
    }
    edge('e0','s0','hub',p.bends[0]); edge('e1','s1','hub',p.bends[1]); edge('e2','s2','hub',p.bends[2]);
    edge('e3','hub','left',-18); edge('e4','hub','right',18);
    edge('e5','left','st0',25); edge('e6','left','st1',-16);
    edge('e7','right','mid',-30); edge('e8','right','st4',25);
    edge('e9','mid','st2',28); edge('e10','mid','st3',-18);
    // Hide inactive stations by redirecting routes to active leaves during early levels.
    if(activeStations<5){
      if(activeStations<2) activeStations=2;
      if(activeStations===2){ nodes.hub.outs=['e3']; }
      else if(activeStations===3){ nodes.right.outs=['e7']; nodes.mid.outs=['e9']; }
      else if(activeStations===4){ nodes.right.outs=['e7']; }
    }
    return {nodes,edges};
  }
  function curvePoint(a,e,b,t){ const q=1-t; return {x:q*q*a.x+2*q*t*e.cx+t*t*b.x,y:q*q*a.y+2*q*t*e.cy+t*t*b.y}; }
  function curveTangent(a,e,b,t){ return {x:2*(1-t)*(e.cx-a.x)+2*t*(b.x-e.cx),y:2*(1-t)*(e.cy-a.y)+2*t*(b.y-e.cy)}; }
  function curveLength(a,e,b){ let len=0,last=a; for(let i=1;i<=16;i++){const p=curvePoint(a,e,b,i/16);len+=Math.hypot(p.x-last.x,p.y-last.y);last=p;}return len; }

  class Particle {
    constructor(x,y,type='spark',color='#ffd35d'){this.x=x;this.y=y;this.type=type;this.color=color;this.life=rand(.4,.9);this.max=this.life;this.vx=rand(-90,90);this.vy=rand(-130,-20);this.size=rand(3,8);}
    update(dt){this.life-=dt;this.x+=this.vx*dt;this.y+=this.vy*dt;this.vy+=180*dt;}
    draw(c){const a=clamp(this.life/this.max,0,1);c.save();c.globalAlpha=a;c.fillStyle=this.color;c.translate(this.x,this.y);c.rotate(this.life*5);if(this.type==='star'){c.beginPath();for(let i=0;i<8;i++){let r=i%2?this.size*.42:this.size;let ang=i*Math.PI/4-Math.PI/2;let px=Math.cos(ang)*r,py=Math.sin(ang)*r;i?c.lineTo(px,py):c.moveTo(px,py)}c.closePath();c.fill();}else{c.fillRect(-this.size/2,-this.size/2,this.size,this.size)}c.restore();}
  }

  class Train {
    constructor(game,spawnId,target,variant,express=false){
      this.game=game;this.id=++game.trainSeq;this.target=target;this.variant=variant;this.express=express;
      this.nodeId=spawnId;this.edge=null;this.t=0;this.age=0;this.done=false;this.crashed=false;this.speedFactor=1;this.effectUntil=0;this.lastPos={x:0,y:0};this.expected=0;
      this.chooseNext();
    }
    chooseNext(){
      const g=this.game.graph,n=g.nodes[this.nodeId];
      if(!n||n.kind==='station'){ if(n)this.game.arrive(this,n.station); return; }
      let outs=n.outs||[]; if(!outs.length){this.done=true;return;}
      let idx=0;
      if(n.kind==='junction'){
        if(this.game.autoUntil>now() || n.autoOnce){ const ideal=this.game.idealOutgoing(n.id,this.target); if(ideal>=0)n.choice=ideal; if(n.autoOnce)n.autoOnce=false; }
        idx=clamp(n.choice|0,0,outs.length-1);
      }
      this.edge=g.edges[outs[idx]];this.t=0;
      if(!this.edge){this.done=true;return;}
    }
    position(){
      if(!this.edge)return this.lastPos;const g=this.game.graph,a=g.nodes[this.edge.from],b=g.nodes[this.edge.to];return curvePoint(a,this.edge,b,this.t);
    }
    tangent(){ if(!this.edge)return{x:1,y:0};const g=this.game.graph,a=g.nodes[this.edge.from],b=g.nodes[this.edge.to];return curveTangent(a,this.edge,b,this.t); }
    update(dt){
      if(this.done||!this.edge)return;this.age+=dt;
      let slow=this.game.freezeUntil>now()?window.gameConfig.get('skills.freezeSpeed',.35):1;
      if(this.effectUntil<now())this.speedFactor=1;
      const base=window.gameConfig.get('gameplay.baseTrainSpeed',78)*this.game.level.speed*(this.express?1.32:1)*(this.variant==='hazard'?.90:1)*this.speedFactor*slow;
      this.t += (base*dt)/Math.max(1,this.edge.length);
      if(this.t>=1){ this.t=1; this.lastPos=this.position(); this.nodeId=this.edge.to;this.edge=null;this.chooseNext(); }
    }
    swipe(dir){
      if(this.done)return;
      if(dir<0){ if(this.variant==='hazard'){toast('HAZARD CARGO: NO TURBO');audio.sfx('warning');return;} this.speedFactor=1.55;this.effectUntil=now()+2.2;toast('TURBO');audio.sfx('skill'); }
      else { if(this.express){toast('EXPRESS: BRAKES LOCKED');audio.sfx('warning');return;} this.speedFactor=.48;this.effectUntil=now()+2.4;toast('BRAKE');audio.sfx('switch'); }
    }
    draw(c){
      if(this.done)return;const p=this.position(),tan=this.tangent(),ang=Math.atan2(tan.y,tan.x);const im=images['train_'+this.variant];
      c.save();c.translate(p.x,p.y);c.rotate(ang);if(tan.x<0)c.scale(1,-1);
      if(this.express){c.shadowColor='#ffe168';c.shadowBlur=18;}
      if(im){const w=this.variant==='royal'?112:102,h=w*(im.height/im.width);c.drawImage(im,-w*.48,-h*.50,w,h);}
      else {c.fillStyle=STATION_META[this.target].color;c.fillRect(-30,-14,60,28)}
      c.restore();
      // Destination badge for readability.
      c.save();c.translate(p.x,p.y-38);c.fillStyle='rgba(10,35,78,.86)';c.strokeStyle='rgba(255,255,255,.75)';c.lineWidth=2;c.beginPath();c.arc(0,0,15,0,Math.PI*2);c.fill();c.stroke();c.fillStyle=STATION_META[this.target].color;c.beginPath();c.arc(0,0,7,0,Math.PI*2);c.fill();c.restore();
    }
  }

  class Game {
    constructor(){
      this.mode='home';this.levelIndex=0;this.level=null;this.graph=null;this.trains=[];this.particles=[];this.trainSeq=0;this.score=0;this.combo=0;this.bestCombo=0;this.lives=3;this.delivered=0;this.mistakes=0;this.energy=30;this.timeLeft=0;this.spawnClock=0;this.incidentClock=0;this.freezeUntil=0;this.autoUntil=0;this.rushUntil=0;this.fogUntil=0;this.startedAt=0;this.lastDelivery=0;this.shake=0;this.pointer=null;this.completed=false;this.finalRushShown=false;this.pauseStarted=0;
    }
    reset(levelIndex){
      this.levelIndex=clamp(levelIndex,0,window.gameConfig.get('levels',[]).length-1);this.level=window.gameConfig.get('levels.'+this.levelIndex,{});this.graph=buildGraph(this.level.map||0,this.level.stations||2);
      this.trains=[];this.particles=[];this.trainSeq=0;this.score=0;this.combo=0;this.bestCombo=0;this.lives=window.gameConfig.get('gameplay.startLives',3);this.delivered=0;this.mistakes=0;this.energy=35;this.timeLeft=this.level.duration;this.spawnClock=.8;this.incidentClock=window.gameConfig.get('incidents.checkEvery',9);this.freezeUntil=0;this.autoUntil=0;this.rushUntil=0;this.fogUntil=0;this.startedAt=now();this.lastDelivery=0;this.shake=0;this.completed=false;this.finalRushShown=false;this.pauseStarted=0;this.mode='game';showScreen(null);audio.music();toast(this.level.name.toUpperCase());
    }
    start(levelIndex){this.reset(levelIndex);}
    pause(){if(this.mode!=='game')return;this.pauseStarted=now();this.mode='pause';showScreen('pause');audio.sfx('ui');}
    resume(){if(this.mode!=='pause')return;const shift=Math.max(0,now()-this.pauseStarted);if(this.freezeUntil>0)this.freezeUntil+=shift;if(this.autoUntil>0)this.autoUntil+=shift;if(this.rushUntil>0)this.rushUntil+=shift;if(this.fogUntil>0)this.fogUntil+=shift;for(const n of Object.values(this.graph.nodes)){if(n.brokenUntil>0)n.brokenUntil+=shift;}this.pauseStarted=0;this.mode='game';showScreen(null);audio.sfx('ui');}
    home(){this.mode='home';this.trains=[];showScreen('home');audio.music();}
    idealOutgoing(nodeId,target){
      const node=this.graph.nodes[nodeId],outs=node.outs||[];
      for(let i=0;i<outs.length;i++){const e=this.graph.edges[outs[i]];if(e&&this.reachable(e.to,target,new Set()))return i;}return -1;
    }
    reachable(nodeId,target,seen){
      if(seen.has(nodeId))return false;seen.add(nodeId);const n=this.graph.nodes[nodeId];if(!n)return false;if(n.kind==='station')return n.station===target;
      return (n.outs||[]).some(eid=>{const e=this.graph.edges[eid];return e&&this.reachable(e.to,target,new Set(seen));});
    }
    toggleJunction(n){
      if(n.brokenUntil>now()){toast('JUNCTION OFFLINE');audio.sfx('warning');return;}
      if(!n.outs||n.outs.length<2){toast('ROUTE FIXED');return;}
      n.choice=(n.choice+1)%n.outs.length;audio.sfx('switch');this.spark(n.x,n.y,8,'#ffd45c');
    }
    armRouteLock(n){if(n.kind!=='junction'||n.brokenUntil>now())return;n.autoOnce=true;toast('NEXT TRAIN AUTO-ROUTED');audio.sfx('skill');this.spark(n.x,n.y,12,'#7de8ff');}
    spawnTrain(){
      const active=clamp(this.level.stations||2,2,5);let target=(Math.random()*active)|0;let variant=STATION_META[target].train, express=false;
      if(this.level.express&&active>=5&&Math.random()<.12){target=4;variant='royal';express=true;}
      else if(this.level.hazard&&active>=4&&Math.random()<.14){target=3;variant='hazard';}
      const spawns=['s0','s1','s2'];const s=pick(spawns);this.trains.push(new Train(this,s,target,variant,express));
      if(express){toast('EXPRESS INCOMING');audio.sfx('warning');}
    }
    arrive(train,stationIndex){
      if(train.done)return;train.done=true;const p=train.lastPos;
      if(stationIndex===train.target){
        this.delivered++;this.combo++;this.bestCombo=Math.max(this.bestCombo,this.combo);const base=window.gameConfig.get('gameplay.deliveryScore',500);const multi=1+Math.min(this.combo,15)*.06;let gain=Math.round(base*multi);if(train.express)gain+=window.gameConfig.get('gameplay.expressBonus',1200);this.score+=gain;
        const eGain=window.gameConfig.get('skills.energyPerDelivery',18)+Math.min(10,this.combo*window.gameConfig.get('skills.energyPerComboStep',2));this.energy=clamp(this.energy+eGain,0,100);this.lastDelivery=now();audio.sfx(this.combo>=4?'combo':'delivery');this.spark(p.x,p.y,window.gameConfig.get('visuals.particleCount',26),STATION_META[stationIndex].color,'star');
        if(this.combo===5||this.combo===10||this.combo===15)toast('COMBO x'+this.combo);
      } else {
        this.mistake('WRONG STATION',p.x,p.y,1);this.score=Math.max(0,this.score-window.gameConfig.get('gameplay.wrongStationPenalty',450));
      }
    }
    mistake(label,x,y,lifeLoss=1){
      this.combo=0;this.lives-=lifeLoss;this.mistakes++;this.shake=window.gameConfig.get('visuals.screenShake',8);audio.sfx('crash',.55);this.spark(x,y,28,'#ff8a4e');toast(label+'  •  SHIELD -1');if(this.lives<=0)this.finish(false);
    }
    checkCollisions(){
      const d=window.gameConfig.get('gameplay.collisionDistance',42);
      for(let i=0;i<this.trains.length;i++){
        const a=this.trains[i];if(a.done||a.age<1.0)continue;const pa=a.position();
        for(let j=i+1;j<this.trains.length;j++){
          const b=this.trains[j];if(b.done||b.age<1.0)continue;const pb=b.position();
          if(Math.hypot(pa.x-pb.x,pa.y-pb.y)<d){a.done=b.done=true;this.mistake('COLLISION', (pa.x+pb.x)/2,(pa.y+pb.y)/2,1);return;}
        }
      }
    }
    spark(x,y,count,color,type='spark'){for(let i=0;i<count;i++)this.particles.push(new Particle(x,y,type,color));}
    incident(){
      if(Math.random()>this.level.incidents)return;
      const options=['breakdown','rush','fog'];const type=pick(options);
      if(type==='breakdown'){
        const js=Object.values(this.graph.nodes).filter(n=>n.kind==='junction');const n=pick(js);n.brokenUntil=now()+window.gameConfig.get('incidents.breakdownDuration',6);toast('JUNCTION FAILURE');audio.sfx('warning');
      } else if(type==='rush') {this.rushUntil=now()+window.gameConfig.get('incidents.rushDuration',12);toast('RUSH HOUR');audio.sfx('warning');}
      else {this.fogUntil=now()+window.gameConfig.get('incidents.fogDuration',7);toast('FOG BANK');audio.sfx('warning');}
    }
    useSkill(kind){
      if(this.mode!=='game')return;let cost=0;
      if(kind==='freeze'){cost=window.gameConfig.get('skills.freezeCost',55);if(this.energy<cost){toast('NEED MORE ENERGY');return;}this.energy-=cost;this.freezeUntil=now()+window.gameConfig.get('skills.freezeDuration',4);toast('TIME FREEZE');}
      if(kind==='auto'){cost=window.gameConfig.get('skills.autoCost',70);if(this.energy<cost){toast('NEED MORE ENERGY');return;}this.energy-=cost;this.autoUntil=now()+window.gameConfig.get('skills.autoDuration',5.5);toast('AUTO SWITCH');}
      if(kind==='repair'){cost=window.gameConfig.get('skills.repairCost',35);if(this.energy<cost){toast('NEED MORE ENERGY');return;}const broken=Object.values(this.graph.nodes).filter(n=>n.kind==='junction'&&n.brokenUntil>now());if(!broken.length){toast('NO REPAIR NEEDED');return;}this.energy-=cost;broken.forEach(n=>n.brokenUntil=0);toast('REPAIR DRONE');}
      audio.sfx('skill');
    }
    update(dt){
      if(this.mode!=='game'||this.completed)return;
      this.timeLeft-=dt;if(this.timeLeft<=0){this.timeLeft=0;this.finish(this.delivered>=this.level.target);return;}
      const final=window.gameConfig.get('gameplay.finalRushSeconds',20);if(this.timeLeft<=final&&!this.finalRushShown){this.finalRushShown=true;this.rushUntil=now()+final;toast('FINAL RUSH');audio.sfx('warning');}
      let interval=this.level.spawnInterval;if(this.rushUntil>now())interval*=window.gameConfig.get('incidents.rushSpawnMultiplier',.58);
      this.spawnClock-=dt;if(this.spawnClock<=0){this.spawnTrain();this.spawnClock=interval*rand(.82,1.15);}
      this.incidentClock-=dt;if(this.incidentClock<=0){this.incident();this.incidentClock=window.gameConfig.get('incidents.checkEvery',9)*rand(.82,1.25);}
      for(const t of this.trains)t.update(dt);this.checkCollisions();this.trains=this.trains.filter(t=>!t.done||Math.random()<0);
      for(const p of this.particles)p.update(dt);this.particles=this.particles.filter(p=>p.life>0);
      this.shake=Math.max(0,this.shake-dt*24);
    }
    finish(success){
      if(this.completed)return;this.completed=true;this.mode='result';
      const ratio=this.delivered/Math.max(1,this.level.target);let rank=success?(ratio>=1.28&&this.mistakes===0?'S':ratio>=1.08?'A':'B'):'C';
      $('#resultEyebrow').textContent=success?'SHIFT COMPLETE':'DISPATCH FAILED';$('#resultTitle').textContent=rank+' RANK';$('#resDelivered').textContent=this.delivered+'/'+this.level.target;$('#resCombo').textContent='x'+this.bestCombo;$('#resScore').textContent=this.score.toLocaleString();$('#resultMascot').src=window.lib.getAsset(success?'dispatcher_cheer':'dispatcher_alarm');$('#nextBtn').style.display=success&&this.levelIndex<window.gameConfig.get('levels',[]).length-1?'block':'none';showScreen('result');audio.sfx(success?'combo':'warning');
      if(success){progress.unlocked=Math.max(progress.unlocked,this.levelIndex+2);progress.ranks[this.levelIndex]=betterRank(progress.ranks[this.levelIndex],rank);progress.bestScores[this.levelIndex]=Math.max(progress.bestScores[this.levelIndex]||0,this.score);saveValue('cloudrail_progress',progress);buildLevelGrid();}
    }
  }
  const game=new Game();
  let progress={unlocked:1,ranks:{},bestScores:{}};
  function betterRank(oldRank,newRank){const v={C:1,B:2,A:3,S:4};return(v[newRank]||0)>(v[oldRank]||0)?newRank:(oldRank||newRank);}

  function pathSamples(edge,steps=24){const a=game.graph.nodes[edge.from],b=game.graph.nodes[edge.to],pts=[];for(let i=0;i<=steps;i++)pts.push(curvePoint(a,edge,b,i/steps));return pts;}
  function drawTrack(edge){
    const a=game.graph.nodes[edge.from],b=game.graph.nodes[edge.to];if(!a||!b)return;const pts=pathSamples(edge,26);
    ctx.save();ctx.lineCap='round';ctx.lineJoin='round';
    // stone bed
    ctx.strokeStyle='#dacaa9';ctx.lineWidth=23;ctx.beginPath();pts.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.stroke();
    ctx.strokeStyle='#8a6b45';ctx.lineWidth=13;ctx.beginPath();pts.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.stroke();
    // sleepers
    for(let i=1;i<pts.length-1;i+=2){const p=pts[i],q=pts[i+1];const dx=q.x-p.x,dy=q.y-p.y,l=Math.hypot(dx,dy)||1,nx=-dy/l,ny=dx/l;ctx.strokeStyle='#6c4528';ctx.lineWidth=5;ctx.beginPath();ctx.moveTo(p.x-nx*10,p.y-ny*10);ctx.lineTo(p.x+nx*10,p.y+ny*10);ctx.stroke();}
    // rails
    for(const off of [-5,5]){ctx.strokeStyle='#dce8ef';ctx.lineWidth=2.8;ctx.beginPath();for(let i=0;i<pts.length;i++){const p=pts[i],q=pts[Math.min(i+1,pts.length-1)],dx=q.x-p.x,dy=q.y-p.y,l=Math.hypot(dx,dy)||1,nx=-dy/l,ny=dx/l;const x=p.x+nx*off,y=p.y+ny*off;i?ctx.lineTo(x,y):ctx.moveTo(x,y);}ctx.stroke();}
    ctx.restore();
  }
  function drawJunction(n){
    const broken=n.brokenUntil>now();ctx.save();ctx.translate(n.x,n.y);
    if(n.autoOnce||game.autoUntil>now()){ctx.shadowColor='#61ecff';ctx.shadowBlur=20;ctx.fillStyle='rgba(84,222,255,.30)';ctx.beginPath();ctx.arc(0,0,31,0,Math.PI*2);ctx.fill();}
    ctx.fillStyle=broken?'#9a3f43':'#245f9d';ctx.strokeStyle=broken?'#ff9d7d':'#ffd55f';ctx.lineWidth=5;ctx.beginPath();ctx.arc(0,0,21,0,Math.PI*2);ctx.fill();ctx.stroke();
    ctx.rotate((n.choice?1:-1)*.55);ctx.strokeStyle='#fff0ae';ctx.lineWidth=6;ctx.lineCap='round';ctx.beginPath();ctx.moveTo(-8,6);ctx.lineTo(10,-6);ctx.stroke();
    if(broken){ctx.rotate(.55);ctx.fillStyle='#ffde73';ctx.font='900 18px Arial';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText('!',0,-35);}
    ctx.restore();
  }
  function drawStations(){
    const active=game.level?game.level.stations:5;
    for(let i=0;i<active;i++){const n=game.graph.nodes['st'+i],m=STATION_META[i],im=images['station_'+m.key];const w=i===4?118:105,h=im?w*im.height/im.width:w;ctx.save();ctx.shadowColor='rgba(20,40,70,.28)';ctx.shadowBlur=8;if(im)ctx.drawImage(im,n.x-w/2,n.y-h*.72,w,h);ctx.fillStyle='rgba(10,40,87,.78)';roundRect(ctx,n.x-48,n.y+37,96,23,10);ctx.fill();ctx.fillStyle='#fff4ce';ctx.font='900 10px Arial';ctx.textAlign='center';ctx.fillText(m.label,n.x,n.y+53);ctx.restore();}
  }
  function roundRect(c,x,y,w,h,r){r=Math.min(r,w/2,h/2);c.beginPath();c.moveTo(x+r,y);c.arcTo(x+w,y,x+w,y+h,r);c.arcTo(x+w,y+h,x,y+h,r);c.arcTo(x,y+h,x,y,r);c.arcTo(x,y,x+w,y,r);c.closePath();}
  function drawBackground(){
    const bg=images.bg_sky_city;if(bg)ctx.drawImage(bg,0,0,W,H);else{const g=ctx.createLinearGradient(0,0,0,H);g.addColorStop(0,'#62b8f5');g.addColorStop(1,'#d9f2ff');ctx.fillStyle=g;ctx.fillRect(0,0,W,H);}
    const theme=THEMES[game.level?.theme||'sunny']||THEMES.sunny;if(theme.tint){ctx.fillStyle=theme.tint;ctx.fillRect(0,0,W,H);}if(theme.rain){ctx.save();ctx.strokeStyle='rgba(190,225,255,.45)';ctx.lineWidth=2;for(let i=0;i<55;i++){const x=(i*97+performance.now()*.12)%W,y=(i*59+performance.now()*.22)%H;ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x-8,y+20);ctx.stroke();}ctx.restore();}
  }
  function drawCloudFog(alpha){ctx.save();ctx.fillStyle=`rgba(235,246,255,${alpha})`;for(let i=0;i<14;i++){const x=((i*91+performance.now()*.015*(i%3+1))%(W+200))-100;const y=260+(i%6)*115;ctx.beginPath();ctx.ellipse(x,y,90+(i%4)*15,40+(i%3)*10,0,0,Math.PI*2);ctx.fill();}ctx.restore();}
  function drawHud(){
    const top=24+safeTopDesign;
    ctx.save();ctx.fillStyle='rgba(9,39,83,.78)';roundRect(ctx,18,top,684,80,24);ctx.fill();ctx.strokeStyle='rgba(255,255,255,.35)';ctx.lineWidth=2;ctx.stroke();
    ctx.textBaseline='middle';ctx.fillStyle='#ffe078';ctx.font='900 14px Arial';ctx.fillText('SCORE',36,top+22);ctx.fillText('COMBO',246,top+22);ctx.fillText('TIME',430,top+22);
    ctx.fillStyle='white';ctx.font='900 24px Arial';ctx.fillText(String(game.score),36,top+52);ctx.fillText('x'+game.combo,246,top+52);const mm=Math.floor(game.timeLeft/60),ss=Math.floor(game.timeLeft%60);ctx.fillText(`${mm}:${String(ss).padStart(2,'0')}`,430,top+52);
    ctx.fillStyle='#ff9a92';ctx.font='900 22px Arial';ctx.fillText('◆'.repeat(Math.max(0,game.lives)),560,top+52);
    const pim=images.ui_pause;if(pim)ctx.drawImage(pim,648,top+15,42,42);
    ctx.restore();
  }
  function drawSkillBar(){
    const y=H-150-safeBottomDesign;ctx.save();ctx.fillStyle='rgba(8,38,83,.88)';roundRect(ctx,28,y,664,122,28);ctx.fill();ctx.strokeStyle='rgba(255,255,255,.35)';ctx.lineWidth=2;ctx.stroke();
    const skills=[['freeze','FREEZE',window.gameConfig.get('skills.freezeCost',55)],['auto','AUTO',window.gameConfig.get('skills.autoCost',70)],['repair','REPAIR',window.gameConfig.get('skills.repairCost',35)]];
    const xs=[142,360,578];
    for(let i=0;i<3;i++){const [id,label,cost]=skills[i],im=images['ui_'+id],ready=game.energy>=cost;ctx.globalAlpha=ready?1:.45;if(im)ctx.drawImage(im,xs[i]-38,y+10,76,76);ctx.globalAlpha=1;ctx.fillStyle=ready?'#fff5c7':'#9fb3cc';ctx.font='900 11px Arial';ctx.textAlign='center';ctx.fillText(label,xs[i],y+96);ctx.fillStyle='#ffd45d';ctx.fillText(cost+'%',xs[i],y+110);}
    // energy meter
    ctx.fillStyle='rgba(255,255,255,.16)';roundRect(ctx,74,y+4,572,7,4);ctx.fill();const ew=572*game.energy/100;if(ew>0){ctx.fillStyle='#62e8ff';roundRect(ctx,74,y+4,ew,7,4);ctx.fill();}
    ctx.restore();
  }
  function drawGame(){
    ctx.save();if(game.shake>0)ctx.translate(rand(-game.shake,game.shake),rand(-game.shake,game.shake));drawBackground();
    // playfield wash for readability
    ctx.fillStyle='rgba(245,250,255,.13)';roundRect(ctx,24,128+safeTopDesign,672,900-safeTopDesign*.2,34);ctx.fill();
    for(const e of Object.values(game.graph.edges))drawTrack(e);drawStations();
    for(const n of Object.values(game.graph.nodes))if(n.kind==='junction')drawJunction(n);
    for(const t of game.trains)t.draw(ctx);for(const p of game.particles)p.draw(ctx);
    const theme=THEMES[game.level.theme]||THEMES.sunny;if(theme.fog>0)drawCloudFog(theme.fog);if(game.fogUntil>now())drawCloudFog(.52);
    if(game.freezeUntil>now()){ctx.fillStyle='rgba(80,190,255,.12)';ctx.fillRect(0,0,W,H);}
    drawHud();drawSkillBar();ctx.restore();
  }
  function drawIdleScene(){
    const bg=images.bg_sky_city;if(bg)ctx.drawImage(bg,0,0,W,H);else{ctx.fillStyle='#73c4fa';ctx.fillRect(0,0,W,H);}ctx.fillStyle='rgba(14,57,119,.10)';ctx.fillRect(0,0,W,H);
    // drifting sparkle lights
    for(let i=0;i<16;i++){const x=(i*113+performance.now()*.012*(i%3+1))%W,y=180+(i*71)%760,r=2+(i%3);ctx.fillStyle=`rgba(255,246,185,${.25+(i%4)*.1})`;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
  }
  function render(){
    ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,W,H);if(game.mode==='game'||game.mode==='pause'||game.mode==='result')drawGame();else drawIdleScene();
  }

  function toCanvasPoint(ev){const r=canvas.getBoundingClientRect();return{x:(ev.clientX-r.left)*W/r.width,y:(ev.clientY-r.top)*H/r.height};}
  function nearestTrain(p){let best=null,bd=window.gameConfig.get('gameplay.trainSwipeRadius',58);for(const t of game.trains){if(t.done)continue;const q=t.position(),d=Math.hypot(p.x-q.x,p.y-q.y);if(d<bd){bd=d;best=t;}}return best;}
  function nearestJunction(p){let best=null,bd=window.gameConfig.get('gameplay.junctionTapRadius',42);for(const n of Object.values(game.graph.nodes)){if(n.kind!=='junction')continue;const d=Math.hypot(p.x-n.x,p.y-n.y);if(d<bd){bd=d;best=n;}}return best;}
  canvas.addEventListener('pointerdown',ev=>{
    if(game.mode!=='game')return;const p=toCanvasPoint(ev);game.pointer={id:ev.pointerId,start:p,time:performance.now(),train:nearestTrain(p),junction:nearestJunction(p)};try{canvas.setPointerCapture(ev.pointerId)}catch(_){}
  });
  canvas.addEventListener('pointerup',ev=>{
    if(game.mode!=='game'||!game.pointer)return;const p=toCanvasPoint(ev),s=game.pointer.start,dy=p.y-s.y,dx=p.x-s.x,d=Math.hypot(dx,dy),held=performance.now()-game.pointer.time;
    if(game.pointer.train&&Math.abs(dy)>35&&Math.abs(dy)>Math.abs(dx)*1.2)game.pointer.train.swipe(dy);
    else if(game.pointer.junction&&held>420&&d<28)game.armRouteLock(game.pointer.junction);
    else if(game.pointer.junction&&d<35)game.toggleJunction(game.pointer.junction);
    else {
      const py=H-150-safeBottomDesign;if(p.y>py&&p.x<250)game.useSkill('freeze');else if(p.y>py&&p.x<470)game.useSkill('auto');else if(p.y>py)game.useSkill('repair');
      const top=24+safeTopDesign;if(p.y>top&&p.y<top+90&&p.x>625)game.pause();
    }
    game.pointer=null;
  });
  canvas.addEventListener('pointercancel',()=>game.pointer=null);

  function buildLevelGrid(){
    const grid=$('#levelGrid');grid.innerHTML='';const levels=window.gameConfig.get('levels',[]);
    levels.forEach((lv,i)=>{const b=document.createElement('button');b.className='level-card'+(i+1>progress.unlocked?' locked':'');b.disabled=i+1>progress.unlocked;b.innerHTML=`<span class="level-num">${i+1}</span><span class="level-copy"><b>${lv.name.toUpperCase()}</b><small>${Math.round(lv.duration/60*10)/10} min • Target ${lv.target}</small></span><span class="rank">${progress.ranks[i]||'—'}</span>`;b.addEventListener('click',()=>{audio.sfx('ui');game.start(i)});grid.appendChild(b);});
  }

  $('#playBtn').addEventListener('click',()=>{audio.sfx('ui');audio.music();game.start(Math.max(0,Math.min(progress.unlocked-1,window.gameConfig.get('levels',[]).length-1)));});
  $('#levelsBtn').addEventListener('click',()=>{audio.sfx('ui');buildLevelGrid();game.mode='levels';showScreen('levels');});
  $('#howBtn').addEventListener('click',()=>{audio.sfx('ui');game.mode='how';showScreen('how');});
  $('#soundBtn').addEventListener('click',()=>audio.toggle());
  $$('.back-home').forEach(b=>b.addEventListener('click',()=>{audio.sfx('ui');game.home();}));
  $$('.close-how').forEach(b=>b.addEventListener('click',()=>{audio.sfx('ui');if(game.mode==='pause'){showScreen('pause')}else game.home();}));
  $('#resumeBtn').addEventListener('click',()=>game.resume());
  $('#restartBtn').addEventListener('click',()=>{audio.sfx('ui');game.reset(game.levelIndex);});
  $('#pauseHowBtn').addEventListener('click',()=>{audio.sfx('ui');showScreen('how');game.mode='pause';});
  $('#pauseHomeBtn').addEventListener('click',()=>{audio.sfx('ui');game.home();});
  $('#againBtn').addEventListener('click',()=>game.reset(game.levelIndex));
  $('#nextBtn').addEventListener('click',()=>game.start(game.levelIndex+1));
  $('#resultHomeBtn').addEventListener('click',()=>game.home());

  let last=performance.now();
  function frame(t){const dt=Math.min(.034,(t-last)/1000);last=t;game.update(dt);render();requestAnimationFrame(frame);}

  async function boot(){
    await loadImages();const saved=await loadValue('cloudrail_progress',null);if(saved&&typeof saved==='object')progress=Object.assign(progress,saved);progress.unlocked=clamp(progress.unlocked||1,1,window.gameConfig.get('levels',[]).length);const a=await loadValue('cloudrail_audio',null);if(a&&typeof a.enabled==='boolean')audio.enabled=a.enabled;updateSoundIcon();buildLevelGrid();$('#loading').classList.remove('active');$('#loading').classList.add('hidden');game.mode='home';showScreen('home');requestAnimationFrame(frame);
  }
  boot();
})();
