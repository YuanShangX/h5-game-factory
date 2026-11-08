/*
 * Shaman Blocks — offline HTML5 Canvas port.
 * Rules and numbers adapted from the supplied Cocos Creator 2.4.13 TypeScript
 * GameView.ts / logic/common/config.ts; assets are from that source project.
 * No Vivo/WeChat/Douyin APIs, adverts, network requests or remote dependencies.
 */
(function () {
  'use strict';
  var assetPaths = window.SHAMAN_ASSETS || {};
  var frames = window.SHAMAN_FRAMES || {};
  var CFG = window.gameConfig;
  var C = function (path, fallback) { return CFG.get(path, fallback); };
  var W = 750, H = 1334;
  var X = C('board.originX',119), Y = C('board.originY',307);
  var COLS = C('board.cols',8), ROWS = C('board.rows',10), CELL = C('board.cellSize',64);
  var TAU = Math.PI * 2;
  var images = {};
  var audio = {};
  var soundNames = ['move','drop','clear','fail','tap','knock','magic','coins','start','bgm'];
  var btnColors = {
    green:['#a9ea3c','#53b31f','#245d2f','#edff97'],
    blue:['#6de8ff','#238bcf','#15578e','#d4f7ff'],
    amber:['#ffe06c','#e99832','#8e4c21','#fff1ac'],
    brown:['#bd8051','#7d4a2e','#452c24','#eed3a6'],
    red:['#ff9a70','#d95835','#842f31','#fff0b5']
  };
  var clamp = function(v,min,max){return Math.min(max,Math.max(min,v));};
  var rnd = function(a,b){return Math.floor(Math.random()*(b-a+1))+a;};
  var pct = function(n){return Math.random()*100 < n;};
  var wait = function(ms){return new Promise(function(ok){setTimeout(ok,ms);});};
  var now = function(){return performance.now();};

  function path(id) { return (window.lib && window.lib.getAsset) ? window.lib.getAsset(id) : assetPaths[id]; }
  function img(id){return images[id]||null;}
  function drawImg(g,id,x,y,w,h,opacity){
    var im=img(id); if(!im) return;
    g.save(); if(opacity!==undefined)g.globalAlpha=opacity;
    g.drawImage(im,x,y,w,h);g.restore();
  }
  function rounded(g,x,y,w,h,r){
    r=Math.min(r,w/2,h/2);g.beginPath();g.moveTo(x+r,y);g.lineTo(x+w-r,y);g.quadraticCurveTo(x+w,y,x+w,y+r);g.lineTo(x+w,y+h-r);g.quadraticCurveTo(x+w,y+h,x+w-r,y+h);g.lineTo(x+r,y+h);g.quadraticCurveTo(x,y+h,x,y+h-r);g.lineTo(x,y+r);g.quadraticCurveTo(x,y,x+r,y);g.closePath();
  }
  function panel(g,x,y,w,h,alpha){
    g.save();g.shadowColor='rgba(43,19,12,.34)';g.shadowBlur=22;g.shadowOffsetY=10;
    rounded(g,x,y,w,h,25);g.fillStyle='rgba(64,36,31,'+(alpha===undefined?0.89:alpha)+')';g.fill();g.shadowBlur=0;g.shadowOffsetY=0;
    g.lineWidth=6;g.strokeStyle='#cb9b5b';g.stroke();
    rounded(g,x+7,y+7,w-14,h-14,20);g.lineWidth=2;g.strokeStyle='rgba(255,227,165,.46)';g.stroke();g.restore();
  }
  function txt(g,value,x,y,size,color,opts){
    opts=opts||{};g.save();g.textAlign=opts.align||'center';g.textBaseline=opts.baseline||'middle';
    g.font=(opts.weight||'900')+' '+size+'px '+(opts.family||'system-ui, -apple-system, sans-serif');
    if(opts.shadow!==false){g.shadowColor=opts.shadowColor||'rgba(47,28,23,.90)';g.shadowBlur=opts.shadowBlur||0;g.shadowOffsetY=opts.shadowOffsetY===undefined?4:opts.shadowOffsetY;}
    if(opts.stroke!==false){g.lineJoin='round';g.lineWidth=opts.strokeWidth===undefined?5:opts.strokeWidth;g.strokeStyle=opts.strokeColor||'rgba(84,36,25,.80)';g.strokeText(String(value),x,y);}
    g.fillStyle=color||'#fff8dc';g.fillText(String(value),x,y);g.restore();
  }
  function atlas(g,color,length,x,y,w,h,alpha){
    var k=String(color)+String(length), f=frames[k], im=img('blocks');
    if(!im||!f) return;
    g.save(); if(alpha!==undefined)g.globalAlpha=alpha;
    g.drawImage(im,f[0],f[1],f[2],f[3],x,y,w,h);g.restore();
  }
  function hexText(g,value,x,y,size){ txt(g,value,x,y,size,'#fff7d1',{strokeColor:'#432719',strokeWidth:5}); }

  function SaveStore(){this.key='shaman_blocks_offline_v1';}
  SaveStore.prototype.native=function(){return window.bridge&&window.bridge.storage?window.bridge.storage:null;};
  SaveStore.prototype.parse=function(s){if(typeof s==='string'){try{return JSON.parse(s);}catch(_){return null;}}if(s&&typeof s==='object')return s;return null;};
  SaveStore.prototype.read=function(callback){
    var local=null;
    try {local=this.parse(window.localStorage.getItem(this.key));} catch(_){}
    if(local)callback(local);
    var st=this.native();if(!st)return;
    var method=(typeof st.get==='function'?st.get:(typeof st.getItem==='function'?st.getItem:null));
    if(!method)return;
    try{
      var p=method.call(st,this.key);
      if(p&&typeof p.then==='function')p.then(function(value){if(value&&value.value!==undefined)value=value.value;var data=this.parse(value);if(data)callback(data);}.bind(this)).catch(function(){});
      else {if(p&&p.value!==undefined)p=p.value;var d=this.parse(p);if(d)callback(d);}
    }catch(_){}
  };
  SaveStore.prototype.write=function(data){
    var s=JSON.stringify(data);
    try{window.localStorage.setItem(this.key,s);}catch(_){}
    var st=this.native();if(!st)return;
    var method=(typeof st.set==='function'?st.set:(typeof st.setItem==='function'?st.setItem:null));
    if(!method)return;
    try{var r=method.call(st,this.key,s);if(r&&typeof r.catch==='function')r.catch(function(){});}catch(_){}
  };

  function Game(canvas){
    this.canvas=canvas;this.g=canvas.getContext('2d',{alpha:false});
    this.store=new SaveStore();
    this.state='loading';this.modal=null;this.buttons=[];this.pressed=null;this.pointer=null;this.drag=null;
    this.pieces=[];this.preview=[];this.fx=[];this.id=0;this.runId=0;this.score=0;this.level=1;
    this.best=0;this.coins=0;this.hammers=C('powerups.initialHammers',2);this.sprites=C('powerups.initialSprites',2);
    this.rowsCleared=0;this.combo=0;this.moves=0;this.turn=0;this.magicColor=3;
    this.totalEarned=0;this.busy=false;this.musicOn=true;this.effectsOn=true;this.saved=false;
    this.toastText='';this.toastExpires=0;this.flash=0;this.tutorialSeen=false;this.progress=0;
    this.last=now();this.clock=this.last;this.startTime=0;this.playingPointer=false;
    this.handleEvents();this.resize();
    this.store.read(this.applySaved.bind(this));
    this.load();
    window.__shamanGame=this;
    requestAnimationFrame(this.frame.bind(this));
  }
  Game.prototype.applySaved=function(data){
    if(this.state!=='loading'&&this.state!=='home') return;
    this.best=Math.max(0,Number(data.best)||0);
    this.coins=Math.max(0,Number(data.coins)||0);
    this.hammers=Math.max(0,Number.isFinite(data.hammers)?data.hammers:C('powerups.initialHammers',2));
    this.sprites=Math.max(0,Number.isFinite(data.sprites)?data.sprites:C('powerups.initialSprites',2));
    this.musicOn=data.musicOn!==false;this.effectsOn=data.effectsOn!==false;
    this.tutorialSeen=!!data.tutorialSeen;
  };
  Game.prototype.save=function(){
    this.store.write({best:this.best,coins:this.coins,hammers:this.hammers,sprites:this.sprites,
      musicOn:this.musicOn,effectsOn:this.effectsOn,tutorialSeen:this.tutorialSeen});
  };
  Game.prototype.load=function(){
    var keys=Object.keys(assetPaths),promises=[],self=this;
    keys.forEach(function(key){
      if(soundNames.indexOf(key)!==-1)return;
      promises.push(new Promise(function(done){
        var im=new Image();im.onload=function(){images[key]=im;self.progress+=1;done();};
        im.onerror=function(){console.warn('Could not load offline image:',key);self.progress+=1;done();};
        im.src=path(key);
      }));
    });
    soundNames.forEach(function(k){
      try {var a=new Audio(path(k));a.preload='auto';a.loop=(k==='bgm');
        a.volume=k==='bgm'?C('audio.musicVolume',.22):C('audio.effectVolume',.52);
        audio[k]=a;
      }catch(_){}
    });
    Promise.all(promises).then(function(){self.state='home';}).catch(function(){self.state='home';});
  };
  Game.prototype.playSound=function(k){
    if(!this.effectsOn)return;var a=audio[k];if(!a)return;
    try {a.pause();a.currentTime=0;var p=a.play();if(p&&p.catch)p.catch(function(){});}catch(_){}
  };
  Game.prototype.music=function(){
    var a=audio.bgm;if(!a)return;
    if(this.musicOn&&(this.state==='game'||this.state==='home')&&document.visibilityState!=='hidden'){
      try{var p=a.play();if(p&&p.catch)p.catch(function(){});}catch(_){}
    }else{try{a.pause();}catch(_){}}
  };
  Game.prototype.resize=function(){
    var dpr=clamp(window.devicePixelRatio||1,1,2);
    var style=window.getComputedStyle(document.body);
    var paddingX=(parseFloat(style.paddingLeft)||0)+(parseFloat(style.paddingRight)||0);
    var paddingY=(parseFloat(style.paddingTop)||0)+(parseFloat(style.paddingBottom)||0);
    var availWidth=Math.max(1,(window.innerWidth||W)-paddingX);
    var availHeight=Math.max(1,(window.innerHeight||H)-paddingY);
    var scale=Math.min(availWidth/W,availHeight/H);
    this.canvas.style.width=Math.floor(W*scale)+'px';
    this.canvas.style.height=Math.floor(H*scale)+'px';
    this.canvas.width=Math.round(W*dpr);this.canvas.height=Math.round(H*dpr);
    this.g.setTransform(dpr,0,0,dpr,0,0);
  };
  Game.prototype.pos=function(e){
    var rect=this.canvas.getBoundingClientRect();
    return {x:(e.clientX-rect.left)*W/rect.width,y:(e.clientY-rect.top)*H/rect.height};
  };
  Game.prototype.register=function(x,y,w,h,onClick){this.buttons.push({x:x,y:y,w:w,h:h,onClick:onClick});};
  Game.prototype.inside=function(b,p){return p.x>=b.x&&p.x<=b.x+b.w&&p.y>=b.y&&p.y<=b.y+b.h;};
  Game.prototype.handleEvents=function(){
    var self=this,el=this.canvas;
    window.addEventListener('resize',function(){self.resize();});
    document.addEventListener('visibilitychange',function(){self.music();if(document.visibilityState==='hidden')self.save();});
    el.addEventListener('contextmenu',function(e){e.preventDefault();});
    el.addEventListener('pointerdown',function(e){
      if(self.pointer!==null)return;
      e.preventDefault();var p=self.pos(e);self.pointer=e.pointerId;
      try{el.setPointerCapture(e.pointerId);}catch(_){}
      for(var i=self.buttons.length-1;i>=0;i--){
        if(self.inside(self.buttons[i],p)){self.pressed=self.buttons[i];self.playSound('tap');return;}
      }
      if(self.state==='game'&&!self.modal&&!self.busy){
        var piece=self.findPiece(p);
        if(piece){
          var bound=self.dragBounds(piece);
          self.drag={piece:piece,x:p.x,orig:piece.col,current:piece.col,min:bound[0],max:bound[1],moved:false};
          self.tutorialSeen=true;
          self.save();
        }
      }
    },{passive:false});
    el.addEventListener('pointermove',function(e){
      if(e.pointerId!==self.pointer)return;
      if(self.drag){
        var p=self.pos(e),d=self.drag;
        d.current=clamp(d.orig+(p.x-d.x)/CELL,d.min,d.max);
        d.moved=d.moved||Math.abs(p.x-d.x)>7;
      }
    },{passive:false});
    function end(e){
      if(e.pointerId!==self.pointer)return;
      var p=self.pos(e);self.pointer=null;
      if(self.pressed){var b=self.pressed;self.pressed=null;
        if(self.inside(b,p)) b.onClick();return;
      }
      if(self.drag){var d=self.drag;self.drag=null;
        if(self.state!=='game'||self.busy)return;
        var snap=clamp(Math.round(d.current),d.min,d.max);
        d.piece.col=snap;
        if(snap!==d.orig){self.playSound('move');self.combo=0;self.moves++;self.resolve(true);}
        else if(!d.moved){self.toast('Drag a block LEFT or RIGHT to fill a row.');}
      }
    }
    el.addEventListener('pointerup',end);
    el.addEventListener('pointercancel',function(e){
      if(e.pointerId===self.pointer){self.pressed=null;self.pointer=null;self.drag=null;}
    });
    window.addEventListener('keydown',function(e){
      if(e.key==='Escape'||e.key==='p'||e.key==='P'){
        if(self.state==='game')self.modal=self.modal?null:'pause';else if(self.modal)self.modal=null;
      }
      if((e.key==='Enter'||e.key===' ')&&self.state==='home'&&!self.modal){e.preventDefault();self.start();}
    });
  };
  Game.prototype.findPiece=function(p){
    if(p.x<X||p.x>X+COLS*CELL||p.y<Y||p.y>Y+ROWS*CELL)return null;
    for(var i=this.pieces.length-1;i>=0;i--){
      var b=this.pieces[i],bx=X+b.col*CELL,by=Y+b.row*CELL;
      if(p.x>=bx&&p.x<bx+b.length*CELL&&p.y>=by&&p.y<by+CELL)return b;
    }
    return null;
  };
  Game.prototype.dragBounds=function(piece){
    var left=0,right=COLS-piece.length;
    this.pieces.forEach(function(p){
      if(p===piece||p.row!==piece.row)return;
      if(p.col+p.length<=piece.col)left=Math.max(left,p.col+p.length);
      else if(p.col>=piece.col+piece.length)right=Math.min(right,p.col-piece.length);
    });
    return [left,right];
  };
  Game.prototype.toast=function(t){this.toastText=t;this.toastExpires=now()+C('timing.toastMs',1900);};
  Game.prototype.getDifficulty=function(){
    var levels=C('difficulty',[]);return levels[clamp(this.level-1,0,levels.length-1)]||{probability_1:100};
  };
  Game.prototype.makePreview=function(tutorial){
    if(tutorial){return C('generation.tutorialRow',[]).map(function(i){return {col:i.column,length:i.length};});}
    var blanks=[];
    var num=rnd(C('generation.blankMin',1),C('generation.blankMax',3));
    while(blanks.length<num){var c=rnd(0,COLS-1);if(blanks.indexOf(c)<0)blanks.push(c);}
    var occupied=[],blocks=[],diff=this.getDifficulty();
    for(var i=0;i<COLS;i++)occupied[i]=blanks.indexOf(i)<0;
    for(var a=0;a<COLS;){
      if(!occupied[a]){a++;continue;}
      var until=a;while(until<COLS&&occupied[until])until++;
      var at=a;
      while(at<until){
        var available=until-at,n=1;
        if(available>=4&&pct(diff.probability_4))n=4;
        else if(available>=3&&pct(diff.probability_3))n=3;
        else if(available>=2&&pct(diff.probability_2))n=2;
        // Guaranteed fallback prevents infinite generation loops in original TS.
        blocks.push({col:at,length:n});at+=n;
      }
      a=until;
    }
    return blocks;
  };
  Game.prototype.spawn=function(){
    // Existing rows rise one step when a new bottom wave comes in.
    this.pieces.forEach(function(b){b.row-=1;});
    var before=this.preview.slice();this.preview=this.makePreview(false);
    var self=this;
    before.forEach(function(p){
      var col=rnd(1,5);
      self.pieces.push({id:++self.id,row:ROWS-1,col:p.col,length:p.length,color:col,vx:p.col,vy:ROWS+.7,alpha:1});
    });
    this.playSound('drop');
  };
  Game.prototype.start=function(){
    this.runId++;this.state='game';this.modal=null;this.pieces=[];this.fx=[];this.preview=[];
    this.id=0;this.score=0;this.level=1;this.combo=0;this.turn=0;this.moves=0;
    this.totalEarned=0;this.rowsCleared=0;this.busy=false;this.flash=0;
    this.magicColor=rnd(1,5);this.startTime=now();
    var initial=C('generation.firstRows',2);
    this.preview=this.makePreview(true);
    for(var i=0;i<initial;i++){
      this.spawn();
      if(i===0)this.preview=this.makePreview(true);
      this.pieces.forEach(function(b){b.vy=b.row;});
    }
    this.playSound('start');this.music();
    this.toast('SLIDE BLOCKS SIDEWAYS  •  FILL AN ENTIRE ROW');
  };
  Game.prototype.overlap=function(a,b){return a.col<b.col+b.length && b.col<a.col+a.length;};
  Game.prototype.settle=function(){
    var fixed=[],moved=false;
    var sorted=this.pieces.slice().sort(function(a,b){return b.row-a.row||a.col-b.col;});
    for(var i=0;i<sorted.length;i++){
      var b=sorted[i],target=b.row;
      for(var row=b.row+1;row<ROWS;row++){
        var collision=false;
        for(var j=0;j<fixed.length;j++)if(fixed[j].row===row&&this.overlap(b,fixed[j])){collision=true;break;}
        if(collision)break;
        target=row;
      }
      if(target!==b.row){b.row=target;moved=true;}
      fixed.push(b);
    }
    if(moved)this.playSound('drop');
    return moved;
  };
  Game.prototype.fullRows=function(){
    var full=[];
    for(var r=0;r<ROWS;r++){
      var occ=0;
      this.pieces.forEach(function(b){if(b.row===r)for(var c=b.col;c<b.col+b.length;c++)occ|=(1<<c);});
      if(occ===(1<<COLS)-1)full.push(r);
    }
    return full;
  };
  Game.prototype.particles=function(rows,extra){
    var self=this;rows.forEach(function(r){
      for(var c=0;c<COLS;c++){
        var col=self.getCellColor(r,c)||rnd(1,5),px=X+(c+.5)*CELL,py=Y+(r+.5)*CELL;
        for(var n=0;n<(extra?6:3);n++){
          self.fx.push({x:px,y:py,vx:(Math.random()-.5)*460,vy:(Math.random()-.8)*440,
            size:rnd(6,16),life:rnd(420,800),age:0,color:['','#ff69b2','#ff5b72','#ffe54b','#66e6cc','#65b6ff'][col],kind:n%2});
        }
      }
    });
    if(this.fx.length>250)this.fx=this.fx.slice(-250);
  };
  Game.prototype.getCellColor=function(r,c){
    for(var i=0;i<this.pieces.length;i++){
      var b=this.pieces[i];if(b.row===r&&c>=b.col&&c<b.col+b.length)return b.color;
    }
    return 0;
  };
  Game.prototype.resolve=async function(consumeTurn){
    var stamp=this.runId;this.busy=true;this.turn++;
    await wait(C('timing.moveMs',130));if(stamp!==this.runId)return;
    var chain=0;
    for(var tries=0;tries<ROWS+2;tries++){
      this.settle();await wait(C('timing.fallMs',240));if(stamp!==this.runId)return;
      var full=this.fullRows();if(!full.length)break;
      chain+=full.length;this.combo+=full.length;this.rowsCleared+=full.length;
      var gain=this.level*full.length*this.combo;
      this.score+=gain;this.totalEarned+=gain;
      this.toast('+'+gain+' POINTS'+(this.combo>1?'  •  COMBO x'+this.combo:''));
      this.flash=0.8;this.particles(full,true);this.playSound('clear');
      await wait(C('timing.clearMs',380));if(stamp!==this.runId)return;
      this.pieces=this.pieces.filter(function(b){return full.indexOf(b.row)<0;});
      var per=C('scoring.levelUpEveryClearedRows',10);
      if(this.rowsCleared>=per&&this.level<C('difficulty',[]).length){
        this.rowsCleared-=per;this.level++;this.toast('LEVEL UP!  •  LEVEL '+this.level);
      }
    }
    if(stamp!==this.runId)return;
    if(this.pieces.some(function(b){return b.row<=0;})){
      this.gameOver();return;
    }
    if(consumeTurn||!this.pieces.some(function(b){return b.row===ROWS-1;})){
      this.spawn();
      await wait(C('timing.newRowMs',340));if(stamp!==this.runId)return;
      // Check potential full rows and cascades after the next wave appears.
      await this.resolveAfterSpawn(stamp);
    }
    if(stamp===this.runId)this.busy=false;
  };
  Game.prototype.resolveAfterSpawn=async function(stamp){
    for(var tries=0;tries<ROWS+2;tries++){
      if(stamp!==this.runId)return;
      this.settle();await wait(C('timing.fallMs',240));if(stamp!==this.runId)return;
      var full=this.fullRows();if(!full.length)break;
      this.combo+=full.length;this.rowsCleared+=full.length;
      var points=this.level*full.length*this.combo;
      this.score+=points;this.totalEarned+=points;
      this.toast('+'+points+' POINTS'+(this.combo>1?'  •  COMBO x'+this.combo:''));
      this.flash=.8;this.particles(full,true);this.playSound('clear');
      await wait(C('timing.clearMs',380));if(stamp!==this.runId)return;
      this.pieces=this.pieces.filter(function(b){return full.indexOf(b.row)<0;});
      if(this.rowsCleared>=C('scoring.levelUpEveryClearedRows',10)&&this.level<C('difficulty',[]).length){
        this.rowsCleared-=C('scoring.levelUpEveryClearedRows',10);this.level++;
        this.toast('LEVEL UP!  •  LEVEL '+this.level);
      }
    }
    if(stamp!==this.runId)return;
    if(this.pieces.some(function(b){return b.row<=0;})){this.gameOver();return;}
    // If a combo emptied the bottom, prepare one playable wave again.
    if(!this.pieces.some(function(b){return b.row===ROWS-1;})){
      this.spawn();await wait(C('timing.newRowMs',340));if(stamp!==this.runId)return;
      this.settle();
    }
  };
  Game.prototype.gameOver=function(){
    if(this.state!=='game')return;
    this.busy=false;this.state='over';this.modal=null;this.playSound('fail');
    var earns=Math.max(0,Math.floor(this.score*C('scoring.coinsEarnedPerPoint',1)));
    this.coins+=earns;
    this.newRecord=this.score>this.best;
    if(this.newRecord)this.best=this.score;
    this.earnedCoins=earns;
    this.save();
  };
  Game.prototype.booster=function(kind){
    if(this.state!=='game'||this.busy||this.modal)return;
    var self=this;
    if(kind==='hammer'){
      if(this.hammers<=0){this.modal='shop';return;}
      var large=this.pieces.filter(function(b){return b.length>=3;});
      if(!large.length){this.toast('NO LARGE BLOCKS TO BREAK');return;}
      this.hammers--;
      var newParts=[];
      this.pieces=this.pieces.filter(function(b){return b.length<3;});
      large.forEach(function(b){
        for(var a=0;a<b.length;a++)newParts.push({id:++self.id,col:b.col+a,row:b.row,length:1,color:b.color,vx:b.col+a,vy:b.row,alpha:1});
      });
      this.pieces=this.pieces.concat(newParts);
      this.particles(large.map(function(b){return b.row;}),false);
      this.playSound('knock');this.combo=0;this.save();this.resolve(false);
    }else{
      if(this.sprites<=0){this.modal='shop';return;}
      var target=this.magicColor;
      var found=this.pieces.some(function(b){return b.color===target;});
      if(!found){this.toast('NO MATCHING MONSTERS YET');return;}
      this.sprites--;
      var toRemove=this.pieces.filter(function(b){return b.color===target;});
      this.particles(toRemove.map(function(b){return b.row;}),true);
      this.pieces=this.pieces.filter(function(b){return b.color!==target;});
      this.magicColor=rnd(1,5);this.playSound('magic');this.combo=0;this.save();this.resolve(false);
    }
  };
  Game.prototype.buy=function(kind){
    var price=C('powerups.'+(kind==='hammer'?'hammerCoinPrice':'spriteCoinPrice'),200);
    if(this.coins<price){this.toast('NOT ENOUGH COINS — PLAY TO EARN MORE');return;}
    var amt=C('powerups.purchaseQuantity',2);
    this.coins-=price;
    if(kind==='hammer')this.hammers+=amt;else this.sprites+=amt;
    this.save();this.playSound('coins');this.toast('PURCHASED +'+amt+' '+(kind==='hammer'?'HAMMERS':'MONSTERS'));
    this.modal=null;
  };
  Game.prototype.frame=function(timestamp){
    var dt=Math.min(.06,(timestamp-this.last)/1000||0);this.last=timestamp;this.clock=timestamp;
    var g=this.g, dpr=this.canvas.width/W;
    g.setTransform(dpr,0,0,dpr,0,0);g.clearRect(0,0,W,H);
    this.buttons=[];
    this.drawBackground(g);
    if(this.state==='loading')this.drawLoading(g);
    else if(this.state==='home')this.drawHome(g);
    else {this.updatePieces(dt);this.drawGame(g);if(this.state==='over')this.drawOver(g);}
    if(this.modal){this.buttons=[];this.drawModal(g);}
    this.drawToast(g);
    this.updateFx(dt);
    requestAnimationFrame(this.frame.bind(this));
  };
  Game.prototype.drawBackground=function(g){
    drawImg(g,'background',0,0,W,H);
    var v=g.createLinearGradient(0,0,0,H);v.addColorStop(0,'rgba(9,45,37,.06)');v.addColorStop(.6,'rgba(21,79,26,.04)');v.addColorStop(1,'rgba(20,58,24,.25)');g.fillStyle=v;g.fillRect(0,0,W,H);
    // Small ambient fireflies for visible animation even before the first touch.
    for(var i=0;i<12;i++){
      var x=60+(i*67)%690,y=110+((i*151+this.clock*.018*(i%3+1))%1130);
      g.globalAlpha=.14+.16*Math.sin(this.clock*.0015+i*2);g.fillStyle='#fff7b0';
      g.beginPath();g.arc(x,y,2+(i%3),0,TAU);g.fill();g.globalAlpha=1;
    }
  };
  Game.prototype.drawLoading=function(g){
    drawImg(g,'monster',85,240,580,186);
    txt(g,'SHAMAN BLOCKS',375,500,57,'#fff1c4',{strokeWidth:8});
    panel(g,112,695,526,100,.85);
    g.fillStyle='#392a28';rounded(g,133,725,484,38,17);g.fill();
    var n=Object.keys(assetPaths).filter(function(k){return !/\.mp3$/i.test(assetPaths[k]);}).length;
    g.fillStyle='#f8c84b';rounded(g,137,729,Math.max(20,476*(this.progress/Math.max(1,n))),30,15);g.fill();
    txt(g,'LOADING OFFLINE ASSETS...',375,856,30,'#ffffff');
  };
  Game.prototype.drawButton=function(g,x,y,w,h,label,color,fn,opts){
    opts=opts||{};var cc=btnColors[color]||btnColors.green;
    g.save();g.shadowColor='rgba(33,27,16,.4)';g.shadowBlur=12;g.shadowOffsetY=6;
    rounded(g,x,y+4,w,h,Math.min(31,h*.3));g.fillStyle=cc[2];g.fill();g.shadowBlur=0;g.shadowOffsetY=0;
    var gradient=g.createLinearGradient(0,y,0,y+h);gradient.addColorStop(0,cc[0]);gradient.addColorStop(.52,cc[1]);gradient.addColorStop(1,cc[2]);
    rounded(g,x+5,y+2,w-10,h-10,Math.min(28,h*.26));g.fillStyle=gradient;g.fill();
    rounded(g,x+8,y+5,w-16,(h-10)*.48,Math.min(22,h*.24));g.fillStyle='rgba(255,255,255,.18)';g.fill();
    rounded(g,x+7,y+4,w-14,h-13,Math.min(24,h*.25));g.strokeStyle=cc[3];g.lineWidth=3;g.stroke();
    txt(g,label,x+w/2,y+h/2-1,opts.size||Math.min(39,w/Math.max(6,label.length)*1.35), '#fffbea',{strokeColor:cc[2],strokeWidth:5});
    g.restore();if(fn)this.register(x,y,w,h,fn);
  };
  Game.prototype.drawHome=function(g){
    var bob=Math.sin(this.clock*.0025)*9;
    txt(g,'SHAMAN',375,164,90,'#ffe26c',{strokeWidth:11,strokeColor:'#985329'});
    txt(g,'BLOCKS',375,272,108,'#fff4c9',{strokeWidth:12,strokeColor:'#a35728'});
    drawImg(g,'monster',51,329+bob,648,207);
    panel(g,84,592,582,212,.81);
    txt(g,'SLIDE  •  MATCH  •  CLEAR',375,633,31,'#ffe89d',{strokeWidth:4});
    atlas(g,1,2,122,672,183,69);atlas(g,4,1,326,672,88,69);atlas(g,5,2,429,672,183,69);
    var self=this;
    this.drawButton(g,169,845,412,115,'PLAY', 'green',function(){self.start();},{size:54});
    this.drawButton(g,109,996,254,89,'HOW TO PLAY','blue',function(){self.modal='help';},{size:29});
    this.drawButton(g,388,996,254,89,'SETTINGS','brown',function(){self.modal='settings';},{size:32});
    drawImg(g,'coin',262,1139,59,58);
    txt(g,this.coins,353,1170,40,'#ffed9b',{align:'left'});
    txt(g,'BEST  '+this.best,375,1255,31,'#ffffff',{strokeWidth:6});
  };
  Game.prototype.updatePieces=function(dt){
    var amt=1-Math.exp(-14*dt);
    this.pieces.forEach(function(b){
      if(!Number.isFinite(b.vx))b.vx=b.col;if(!Number.isFinite(b.vy))b.vy=b.row;
      b.vx+=(b.col-b.vx)*amt;b.vy+=(b.row-b.vy)*amt;
    });
  };
  Game.prototype.drawBoard=function(g){
    var bw=COLS*CELL,bh=ROWS*CELL;
    // A deep wooden backing behind the source's checker cells.
    g.save();g.shadowColor='rgba(23,15,12,.62)';g.shadowBlur=18;g.shadowOffsetY=9;
    g.fillStyle='#391f1b';g.fillRect(X-14,Y-14,bw+28,bh+28);g.restore();
    for(var r=0;r<ROWS;r++)for(var c=0;c<COLS;c++){
      drawImg(g,(r+c)%2===0?'gridDark':'gridLight',X+c*CELL,Y+r*CELL,CELL,CELL);
      g.fillStyle=(r+c)%2===0?'rgba(77,51,43,.27)':'rgba(144,105,68,.14)';g.fillRect(X+c*CELL,Y+r*CELL,CELL,CELL);
    }
    drawImg(g,'frameSides',X-18,Y-8,17,bh+16);
    drawImg(g,'frameSides',X+bw+1,Y-8,17,bh+16);
    drawImg(g,'frameTop',X-16,Y-16,bw+32,35);
    drawImg(g,'frameBottom',X-16,Y+bh-5,bw+32,36);
  };
  Game.prototype.drawGame=function(g){
    this.drawTopHud(g);
    var bob=Math.sin(this.clock*.002)*3;
    drawImg(g,'monster',26,101+bob,698,224);
    // Level and score are placed over the wood rail just above the 8x10 board.
    panel(g,94,245,254,62,.84);panel(g,402,245,254,62,.84);
    txt(g,'LEVEL '+this.level,222,274,31,'#ffecac',{strokeWidth:4});
    txt(g,'SCORE '+this.score,529,274,31,'#fff4d7',{strokeWidth:4});
    this.drawBoard(g);
    this.drawPieces(g);
    this.drawPreview(g);
    this.drawControls(g);
    if(!this.tutorialSeen&&this.state==='game'){
      if(Math.sin(this.clock*.003)>-.3){
        panel(g,147,587,456,66,.93);
        txt(g,'DRAG BLOCKS LEFT OR RIGHT',375,618,26,'#ffedae',{strokeWidth:3});
        drawImg(g,'hand',486+Math.sin(this.clock*.003)*30,697,91,90,.84);
      }
    }
    if(this.flash>0){
      g.save();g.fillStyle='rgba(255,237,151,'+(this.flash*.22)+')';g.fillRect(X,Y,COLS*CELL,ROWS*CELL);g.restore();
    }
  };
  Game.prototype.drawTopHud=function(g){
    panel(g,32,40,215,65,.83);drawImg(g,'coin',42,39,65,63);
    txt(g,Number(this.coins).toLocaleString('en-US'),130,72,32,'#fff2ad',{align:'left',strokeWidth:4});
    var self=this;
    this.drawButton(g,583,40,134,68,'II','brown',function(){if(self.state==='game')self.modal='pause';},{size:34});
    if(this.state==='game')txt(g,'OFFLINE',377,74,25,'#ffffff',{strokeWidth:4});
  };
  Game.prototype.drawPieces=function(g){
    this.pieces.forEach(function(b){
      var dragging=this.drag&&this.drag.piece===b;
      var col=dragging?this.drag.current:b.vx;
      var px=X+col*CELL, py=Y+b.vy*CELL;
      if(dragging){
        g.fillStyle='rgba(241,241,221,.22)';g.fillRect(X+b.col*CELL,Y+b.row*CELL,b.length*CELL,CELL);
        g.shadowColor='#fffdd3';g.shadowBlur=22;
      }
      atlas(g,b.color,b.length,px,py,b.length*CELL,CELL);
      g.shadowBlur=0;
    }.bind(this));
  };
  Game.prototype.drawPreview=function(g){
    panel(g,90,962,570,104,.86);
    txt(g,'NEXT ROW',375,988,22,'#fff1b6',{strokeWidth:3});
    var start=119,w=COLS*CELL;
    g.fillStyle='#34241e';rounded(g,start,1010,w,29,11);g.fill();
    for(var c=0;c<COLS;c++){
      g.fillStyle=c%2===0?'#5e4d3f':'#493a32';g.fillRect(start+c*CELL+2,1012,CELL-4,25);
    }
    this.preview.forEach(function(p){
      drawImg(g,'hint',start+p.col*CELL+2,1014,p.length*CELL-4,21,.93);
      g.fillStyle='rgba(114,236,240,.22)';g.fillRect(start+p.col*CELL+2,1016,p.length*CELL-4,17);
    });
  };
  Game.prototype.drawControls=function(g){
    var self=this;
    // The original hammer and colored imp graphics are retained. Advertising is removed.
    drawImg(g,'base',113,1101,126,104);
    drawImg(g,'hammer',135,1068,89,104);
    if(this.hammers>0){this.drawCount(g,229,1090,this.hammers);}else this.drawCount(g,229,1090,'+');
    txt(g,'HAMMER',178,1221,28,'#fff7db',{strokeWidth:5});
    this.register(109,1084,155,137,function(){self.booster('hammer');});
    drawImg(g,'base',308,1101,126,104);
    drawImg(g,'sprite'+this.magicColor,326,1084,104,90);
    if(this.sprites>0){this.drawCount(g,426,1090,this.sprites);}else this.drawCount(g,426,1090,'+');
    txt(g,'MONSTER',374,1221,28,'#fff7db',{strokeWidth:5});
    this.register(302,1084,160,137,function(){self.booster('sprite');});
    drawImg(g,'base',503,1101,126,104);
    drawImg(g,'coin',535,1091,71,72);
    txt(g,'SHOP',568,1221,28,'#fff7db',{strokeWidth:5});
    this.register(492,1084,157,137,function(){self.modal='shop';});
    txt(g,'SLIDE A BLOCK   →   COMPLETE A ROW',375,1290,25,'#ffffff',{strokeWidth:5});
  };
  Game.prototype.drawCount=function(g,x,y,count){
    g.save();g.fillStyle='#2d693a';g.strokeStyle='#f8eaa8';g.lineWidth=4;g.beginPath();g.arc(x,y,24,0,TAU);g.fill();g.stroke();
    txt(g,String(count),x,y+1,24,'#fff9d8',{strokeWidth:2});g.restore();
  };
  Game.prototype.drawOver=function(g){
    var self=this;g.fillStyle='rgba(15,26,28,.64)';g.fillRect(0,0,W,H);
    panel(g,76,323,598,737,.95);
    txt(g,'GAME OVER',375,411,70,'#ffd061',{strokeWidth:10,strokeColor:'#8e422b'});
    if(this.newRecord)txt(g,'★  NEW RECORD!  ★',375,492,34,'#ffec8d',{strokeWidth:5});
    else txt(g,'GREAT RUN!',375,490,35,'#fff0cb');
    txt(g,'YOUR SCORE',375,572,34,'#fff2bf');
    txt(g,this.score,375,644,81,'#ffef8e',{strokeWidth:8});
    txt(g,'BEST  '+this.best,375,726,35,'#ffffff');
    drawImg(g,'coin',248,772,52,52);txt(g,'+'+this.earnedCoins+' COINS',405,796,32,'#ffe79a',{strokeWidth:5});
    this.drawButton(g,153,850,446,90,'PLAY AGAIN','green',function(){self.start();},{size:38});
    this.drawButton(g,239,951,272,78,'HOME','brown',function(){self.state='home';self.music();},{size:32});
  };
  Game.prototype.drawModal=function(g){
    var self=this;g.fillStyle='rgba(15,25,21,.68)';g.fillRect(0,0,W,H);
    panel(g,73,316,604,692,.97);
    if(this.modal==='help'){
      txt(g,'HOW TO PLAY',375,384,48,'#ffea94',{strokeWidth:7});
      atlas(g,1,3,137,450,270,74);atlas(g,4,2,418,450,165,74);
      txt(g,'DRAG pieces horizontally',375,576,31,'#fff3d8');
      txt(g,'and let them fall into gaps.',375,623,31,'#fff3d8');
      g.fillStyle='#6f584b';rounded(g,161,682,430,60,9);g.fill();
      for(var n=0;n<8;n++)atlas(g,((n%5)+1),1,169+n*52,687,52,50);
      txt(g,'CLEAR a full row of 8 blocks!',375,783,29,'#ffef8f');
      txt(g,'Hammer: split long pieces.',375,842,26,'#fff3d8');
      txt(g,'Monster: remove its own color.',375,886,26,'#fff3d8');
      this.drawButton(g,220,928,310,70,'GOT IT','green',function(){self.modal=null;},{size:32});
    }else if(this.modal==='pause'){
      txt(g,'PAUSED',375,410,66,'#ffec94',{strokeWidth:8});
      txt(g,'SCORE  '+this.score+'    •    LEVEL '+this.level,375,520,29,'#ffffff');
      this.drawButton(g,159,604,432,89,'RESUME','green',function(){self.modal=null;},{size:40});
      this.drawButton(g,159,710,432,89,'RESTART','amber',function(){self.start();},{size:36});
      this.drawButton(g,159,818,432,89,'HOME','brown',function(){self.state='home';self.modal=null;self.music();},{size:38});
    }else if(this.modal==='settings'){
      txt(g,'SETTINGS',375,411,59,'#ffec94',{strokeWidth:9});
      this.drawButton(g,167,536,416,89,'MUSIC  '+(this.musicOn?'ON':'OFF'),'blue',function(){self.musicOn=!self.musicOn;self.music();self.save();},{size:34});
      this.drawButton(g,167,650,416,89,'SOUND  '+(this.effectsOn?'ON':'OFF'),'blue',function(){self.effectsOn=!self.effectsOn;self.save();},{size:34});
      txt(g,'100% OFFLINE',375,808,30,'#ffffff');
      this.drawButton(g,195,910,360,75,'DONE','green',function(){self.modal=null;},{size:36});
    }else if(this.modal==='shop'){
      txt(g,'BOOSTER SHOP',375,390,51,'#ffec94',{strokeWidth:7});
      drawImg(g,'coin',303,461,52,51);txt(g,String(this.coins),387,488,38,'#fff4bd',{align:'left'});
      drawImg(g,'hammer',134,574,86,102);txt(g,'HAMMERS  +'+C('powerups.purchaseQuantity',2),414,611,31,'#ffffff');
      this.drawButton(g,282,661,308,69,C('powerups.hammerCoinPrice',200)+' COINS','amber',function(){self.buy('hammer');},{size:32});
      drawImg(g,'sprite3',133,774,94,86);txt(g,'MONSTERS  +'+C('powerups.purchaseQuantity',2),414,801,30,'#ffffff');
      this.drawButton(g,282,866,308,69,C('powerups.spriteCoinPrice',200)+' COINS','amber',function(){self.buy('sprite');},{size:32});
      this.drawButton(g,560,320,70,63,'X','red',function(){self.modal=null;},{size:30});
    }
  };
  Game.prototype.drawToast=function(g){
    if(!this.toastText||this.toastExpires<this.clock)return;
    var progress=clamp((this.toastExpires-this.clock)/300,0,1);
    g.save();g.globalAlpha=progress;rounded(g,107,188,536,50,21);g.fillStyle='rgba(43,38,26,.83)';g.fill();
    txt(g,this.toastText,375,214,Math.min(23,570/(this.toastText.length*.72)),'#fff4d7',{strokeWidth:2});g.restore();
  };
  Game.prototype.updateFx=function(dt){
    if(this.flash>0)this.flash=Math.max(0,this.flash-dt*2);
    var g=this.g;
    for(var i=this.fx.length-1;i>=0;i--){
      var p=this.fx[i];p.age+=dt*1000;p.x+=p.vx*dt;p.y+=p.vy*dt;p.vy+=750*dt;
      if(p.age>=p.life){this.fx.splice(i,1);continue;}
      g.save();g.globalAlpha=1-p.age/p.life;g.translate(p.x,p.y);g.rotate(p.age*.012);
      g.fillStyle=p.color;
      if(p.kind===0)g.fillRect(-p.size/2,-p.size/2,p.size,p.size);
      else{g.beginPath();g.arc(0,0,p.size*.48,0,TAU);g.fill();}
      g.restore();
    }
  };

  // Platform-required local resolver. Return local asset URLs and never use fetch/CDN.
  window.lib=window.lib||{};
  if(typeof window.lib.getAsset!=='function'){
    window.lib.getAsset=function(assetId){return assetPaths[assetId]||'';};
  }
  var canvas=document.getElementById('gameCanvas');
  if(canvas)new Game(canvas);
})();
