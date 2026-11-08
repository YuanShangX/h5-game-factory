(function(){
  'use strict';
  window.lib = window.lib || {};
  window.lib.assets = Object.assign({}, window.__ASSET_PATHS__ || {});
  window.lib.getAsset = function(assetId, fallback){ return window.lib.assets[assetId] || fallback || assetId; };

  const data = window.__GAME_CONFIG_DATA__ || {};
  window.gameConfig = window.gameConfig || {};
  window.gameConfig.data = data;
  window.gameConfig.get = function(path, fallback){
    const parts=String(path).split('.'); let cur=data;
    for(const part of parts){ if(cur==null || !(part in cur)) return fallback; cur=cur[part]; }
    return cur;
  };
  window.gameConfig.set = function(path,value){
    const parts=String(path).split('.'); let cur=data;
    for(let i=0;i<parts.length-1;i++){ const k=parts[i]; if(!cur[k]||typeof cur[k]!=='object')cur[k]={}; cur=cur[k]; }
    cur[parts[parts.length-1]]=value; return value;
  };

  function applySafeArea(){
    let s={top:0,right:0,bottom:0,left:0};
    try{ if(window.bridge&&bridge.viewport&&bridge.viewport.getSafeArea){ s=bridge.viewport.getSafeArea()||s; } }catch(e){}
    const st=document.documentElement.style;
    st.setProperty('--safe-top',(s.top||0)+'px'); st.setProperty('--safe-right',(s.right||0)+'px'); st.setProperty('--safe-bottom',(s.bottom||0)+'px'); st.setProperty('--safe-left',(s.left||0)+'px');
  }
  applySafeArea();

  async function saveValue(key,value){
    try{ if(window.bridge&&bridge.storage&&bridge.storage.set) return await bridge.storage.set(key,JSON.stringify(value)); }catch(e){}
    try{ localStorage.setItem(key,JSON.stringify(value)); }catch(e){}
  }

  const canvas=document.getElementById('gameCanvas'),ctx=canvas.getContext('2d');
  const screens=[...document.querySelectorAll('.screen')];
  let state='home', score=0, timeLeft=window.gameConfig.get('gameplay.levelDuration',180), raf=0, last=0;
  function show(id){ screens.forEach(x=>x.classList.toggle('active',x.id===id)); }
  function resetGame(){ score=0; timeLeft=window.gameConfig.get('gameplay.levelDuration',180); state='game'; show(''); }
  function finish(){ state='result'; show('resultScreen'); saveValue('template_progress',{best:score}); }
  function frame(t){ const dt=Math.min(.05,(t-last)/1000||0); last=t; if(state==='game'){timeLeft-=dt;if(timeLeft<=0)finish();} draw(); raf=requestAnimationFrame(frame); }
  function draw(){ ctx.clearRect(0,0,canvas.width,canvas.height); ctx.fillStyle='#78c8ff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='#12335c';ctx.font='bold 36px system-ui';ctx.fillText(state.toUpperCase(),40,80);if(state==='game')ctx.fillText('TIME '+Math.ceil(timeLeft),40,130); }
  document.getElementById('playBtn').onclick=resetGame;
  document.getElementById('restartBtn').onclick=resetGame;
  document.getElementById('againBtn').onclick=resetGame;
  document.getElementById('resumeBtn').onclick=()=>{state='game';show('')};
  document.getElementById('homeBtn').onclick=document.getElementById('resultHomeBtn').onclick=()=>{state='home';show('homeScreen')};
  // Add a visible pause button in production; this minimal scaffold keeps the required pause screen wired.
  requestAnimationFrame(frame);
})();
