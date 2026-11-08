/* Offline copy of game_config.json. JSON stays available for platform editors. */
(function(){
var data={"version":"1.0.0","board":{"cols":8,"rows":10,"cellSize":64,"originX":119,"originY":307},"generation":{"blankMin":1,"blankMax":3,"firstRows":2,"tutorialRow":[{"column":0,"length":3},{"column":3,"length":1},{"column":5,"length":1},{"column":6,"length":2}]},"difficulty":[{"probability_1":20,"probability_2":30,"probability_3":10,"probability_4":0},{"probability_1":50,"probability_2":40,"probability_3":20,"probability_4":10},{"probability_1":40,"probability_2":50,"probability_3":30,"probability_4":20},{"probability_1":40,"probability_2":60,"probability_3":40,"probability_4":30},{"probability_1":30,"probability_2":70,"probability_3":50,"probability_4":40},{"probability_1":20,"probability_2":30,"probability_3":60,"probability_4":60},{"probability_1":50,"probability_2":40,"probability_3":70,"probability_4":70},{"probability_1":40,"probability_2":50,"probability_3":80,"probability_4":80},{"probability_1":40,"probability_2":60,"probability_3":90,"probability_4":90},{"probability_1":30,"probability_2":70,"probability_3":100,"probability_4":100}],"scoring":{"levelUpEveryClearedRows":10,"coinsEarnedPerPoint":1,"bestBonus":0},"powerups":{"initialHammers":2,"initialSprites":2,"hammerCoinPrice":200,"spriteCoinPrice":200,"purchaseQuantity":2},"timing":{"moveMs":130,"fallMs":240,"clearMs":380,"newRowMs":340,"toastMs":1900},"audio":{"musicVolume":0.22,"effectVolume":0.52},"appearance":{"safeZoneTop":0.05,"safeZoneBottom":0.05}};
function parts(path){return String(path).split('.');}
if(window.gameConfig && typeof window.gameConfig.get==='function' && typeof window.gameConfig.set==='function')return;
window.gameConfig={
  data:data,
  get:function(path,fallback){if (!path) return data;var x=data;var k=parts(path);for(var i=0;i<k.length;i++){if(x===null||typeof x!=='object'||!(k[i] in x))return fallback;x=x[k[i]];}return x;},
  set:function(path,value){var keys=parts(path);var obj=data;for(var i=0;i<keys.length-1;i++){if(!obj[keys[i]]||typeof obj[keys[i]]!=='object')obj[keys[i]]={};obj=obj[keys[i]];}obj[keys[keys.length-1]]=value;return value;}
};
})();
