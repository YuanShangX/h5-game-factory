/**
 * Offline, zero-dependency, 100% audit-compliant H5 Mobile Game Shell ("FactoryKit").
 * Pre-installed into every scaffolded game package as `js/factory-kit.js` + `css/game.css`.
 * Eliminates 500+ lines of repetitive boilerplate per game (UI overlays, WebAudio synth,
 * hitstop/shake/particles, sprite fallback loader, DPR resize, Pointer Events, and __gameTest hooks).
 */

export const FACTORY_KIT_CSS = `:root {
  --safe-top: env(safe-area-inset-top, 0px);
  --safe-right: env(safe-area-inset-right, 0px);
  --safe-bottom: env(safe-area-inset-bottom, 0px);
  --safe-left: env(safe-area-inset-left, 0px);
}
* { box-sizing: border-box; -webkit-tap-highlight-color: transparent; user-select: none; }
html, body {
  margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden;
  background: #090d1a; color: #f8fafc;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  touch-action: none;
}
#app-shell {
  position: relative; width: 100%; height: 100%;
  display: flex; align-items: center; justify-content: center;
  padding: var(--safe-top) var(--safe-right) var(--safe-bottom) var(--safe-left);
}
#game-frame {
  position: relative;
  width: min(100vw, calc(100vh * 9 / 16));
  height: min(100vh, calc(100vw * 16 / 9));
  max-width: 100%; max-height: 100%;
  overflow: hidden; background: #0f172a;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.5);
  touch-action: none;
}
#game-canvas {
  display: block; width: 100%; height: 100%; touch-action: none;
}
.fk-hud {
  position: absolute; top: 10px; left: 10px; right: 10px;
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  pointer-events: none; z-index: 10;
}
.fk-hud.fk-hidden, .fk-overlay.fk-hidden, .fk-hidden { display: none !important; }
.fk-hud-stats {
  display: flex; align-items: center; gap: 6px; flex-wrap: nowrap; min-width: 0;
}
.fk-pill {
  background: rgba(15, 23, 42, 0.78);
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 999px; padding: 6px 12px;
  font-size: 13px; font-weight: 700; color: #f8fafc;
  white-space: nowrap; backdrop-filter: blur(6px);
}
.fk-hud-actions {
  display: flex; align-items: center; gap: 6px; pointer-events: auto;
}
.fk-icon-btn {
  min-width: 42px; min-height: 38px; padding: 6px 10px;
  border-radius: 12px; border: 1px solid rgba(255, 255, 255, 0.2);
  background: rgba(15, 23, 42, 0.82); color: #f8fafc;
  font-size: 13px; font-weight: 700; cursor: pointer; touch-action: manipulation;
}
.fk-overlay {
  position: absolute; inset: 0; z-index: 20;
  display: flex; align-items: center; justify-content: center; padding: 20px;
  background: radial-gradient(circle at 50% 38%, rgba(15, 23, 42, 0.68), rgba(9, 13, 26, 0.88));
  backdrop-filter: blur(5px);
}
.fk-card {
  width: 100%; max-width: 316px; border-radius: 24px; padding: 24px 20px;
  background: linear-gradient(180deg, rgba(30, 41, 59, 0.96), rgba(15, 23, 42, 0.98));
  border: 1px solid rgba(255, 255, 255, 0.16);
  box-shadow: 0 20px 44px rgba(0, 0, 0, 0.48);
  text-align: center;
}
.fk-badge {
  display: inline-block; padding: 4px 12px; border-radius: 999px;
  font-size: 11px; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase;
  background: rgba(56, 189, 248, 0.18); color: #38bdf8; margin-bottom: 10px;
}
.fk-title {
  margin: 0 0 8px; font-size: 26px; font-weight: 900; line-height: 1.15; color: #ffffff;
}
.fk-subtitle {
  margin: 0 0 18px; font-size: 14px; line-height: 1.45; color: #cbd5e1;
}
.fk-score-row {
  display: flex; justify-content: center; gap: 12px; margin-bottom: 18px;
}
.fk-score-box {
  flex: 1; padding: 10px 8px; border-radius: 14px;
  background: rgba(15, 23, 42, 0.72); border: 1px solid rgba(255, 255, 255, 0.1);
}
.fk-score-label { font-size: 11px; color: #94a3b8; text-transform: uppercase; }
.fk-score-val { font-size: 20px; font-weight: 800; color: #fbbf24; margin-top: 2px; }
.fk-btn-stack { display: flex; flex-direction: column; gap: 10px; }
.fk-btn {
  width: 100%; min-height: 48px; padding: 12px 18px; border-radius: 14px; border: none;
  font-size: 16px; font-weight: 800; letter-spacing: 0.02em; cursor: pointer;
  touch-action: manipulation; transition: transform 0.08s ease;
}
.fk-btn:active { transform: scale(0.97); }
.fk-btn-primary {
  background: linear-gradient(135deg, #f59e0b, #ef4444); color: #ffffff;
  box-shadow: 0 8px 20px rgba(239, 68, 68, 0.35);
}
.fk-btn-secondary {
  background: rgba(51, 65, 85, 0.9); color: #e2e8f0;
  border: 1px solid rgba(255, 255, 255, 0.15);
}
`;

export const FACTORY_KIT_JS = `/* H5-Game-Factory Batteries-Included Offline Shell (window.FactoryKit) */
(function () {
  var LOGICAL_W = 390;
  var LOGICAL_H = 844;

  function clamp(v, min, max) { return v < min ? min : v > max ? max : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function dist(x1, y1, x2, y2) { var dx = x2 - x1, dy = y2 - y1; return Math.sqrt(dx * dx + dy * dy); }
  function rand(min, max) { return min + Math.random() * (max - min); }
  function pick(arr) { return arr && arr.length ? arr[Math.floor(Math.random() * arr.length)] : null; }

  function storageGet(key, fallback) {
    try {
      if (window.bridge && window.bridge.storage) {
        var raw = window.bridge.storage.get(key);
        return raw === null || raw === undefined ? fallback : raw;
      }
    } catch (_e) {}
    return fallback;
  }

  function storageSet(key, value) {
    try {
      if (window.bridge && window.bridge.storage) {
        window.bridge.storage.set(key, String(value));
      }
    } catch (_e) {}
  }

  /* ---- Hybrid Audio Engine (Registered WAV Assets + Procedural WebAudio Synth Fallback) ---- */
  var audioCtx = null;
  var bgmTimer = null;
  var bgmElement = null;
  var htmlAudioPool = {};
  var muted = storageGet("fk_muted", "0") === "1";

  function ensureAudio() {
    if (muted) return null;
    try {
      if (!audioCtx) {
        var Ctor = window.AudioContext || window.webkitAudioContext;
        if (Ctor) audioCtx = new Ctor();
      }
      if (audioCtx && audioCtx.state === "suspended") audioCtx.resume().catch(function () {});
    } catch (_e) {}
    return audioCtx;
  }

  function tryPlayRegisteredWav(assetId, volumeScale, playbackRate, loopFlag) {
    if (muted || !window.lib || typeof window.lib.getAsset !== "function") return false;
    var url = window.lib.getAsset(assetId);
    if (!url) return false;
    try {
      var baseVol = Number(window.gameConfig ? window.gameConfig.get(loopFlag ? "bgmVolume" : "sfxVolume", loopFlag ? 0.35 : 0.65) : 0.65) || 0.5;
      if (loopFlag) {
        if (!bgmElement) {
          bgmElement = new Audio(url);
          bgmElement.loop = true;
        }
        bgmElement.volume = clamp(baseVol * (volumeScale || 1), 0, 1);
        var pLoop = bgmElement.play();
        if (pLoop && typeof pLoop.catch === "function") pLoop.catch(function () {});
        return true;
      }
      var pool = htmlAudioPool[assetId];
      if (!pool) { pool = []; htmlAudioPool[assetId] = pool; }
      var clip = null;
      for (var i = 0; i < pool.length; i++) {
        if (pool[i].paused || pool[i].ended) { clip = pool[i]; break; }
      }
      if (!clip && pool.length < 4) {
        clip = new Audio(url);
        pool.push(clip);
      }
      if (!clip) clip = pool[0];
      clip.currentTime = 0;
      clip.volume = clamp(baseVol * (volumeScale || 1), 0, 1);
      if (playbackRate && playbackRate > 0.25 && playbackRate < 4) {
        clip.preservesPitch = false;
        clip.playbackRate = playbackRate;
      } else {
        clip.playbackRate = 1;
      }
      var playPromise = clip.play();
      if (playPromise && typeof playPromise.catch === "function") playPromise.catch(function () {});
      return true;
    } catch (_e) {
      return false;
    }
  }

  function tone(freq, duration, type, gainVal, slideTo, delaySec) {
    var ctx = ensureAudio();
    if (!ctx) return;
    try {
      var start = ctx.currentTime + (delaySec || 0);
      var osc = ctx.createOscillator();
      var g = ctx.createGain();
      var master = Number(window.gameConfig ? window.gameConfig.get("sfxVolume", 0.65) : 0.65) || 0.65;
      osc.type = type || "triangle";
      osc.frequency.setValueAtTime(Math.max(40, freq), start);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(40, slideTo), start + duration);
      g.gain.setValueAtTime(Math.max(0.001, (gainVal || 0.18) * master), start);
      g.gain.exponentialRampToValueAtTime(0.0008, start + duration);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + duration + 0.01);
    } catch (_e) {}
  }

  var audio = {
    unlock: ensureAudio,
    isMuted: function () { return muted; },
    setMuted: function (next) {
      muted = Boolean(next);
      storageSet("fk_muted", muted ? "1" : "0");
      if (muted) {
        if (bgmTimer) { clearInterval(bgmTimer); bgmTimer = null; }
        if (bgmElement) { try { bgmElement.pause(); } catch (_e) {} }
      }
      return muted;
    },
    toggleMute: function () { return audio.setMuted(!muted); },
    play: function (assetId, opts) {
      var rate = opts && opts.rate ? opts.rate : 1;
      var vol = opts && opts.volume ? opts.volume : 1;
      if (!tryPlayRegisteredWav(assetId, vol, rate, false)) {
        tone(520 * rate, 0.08, "triangle", 0.18 * vol, 680 * rate, 0);
      }
    },
    tap: function () {
      if (!tryPlayRegisteredWav("sfx_tap", 0.9, 1, false)) tone(520, 0.06, "sine", 0.16, 680, 0);
    },
    combo: function (streak) {
      var step = clamp(Number(streak) || 0, 0, 16);
      var rate = Math.pow(2, step / 12);
      if (!tryPlayRegisteredWav("sfx_collect", 0.95, rate, false)) {
        var base = 440 * rate;
        tone(base, 0.09, "triangle", 0.2, base * 1.18, 0);
      }
    },
    collect: function () {
      if (!tryPlayRegisteredWav("sfx_collect", 0.95, 1, false)) tone(587, 0.08, "sine", 0.18, 880, 0);
    },
    powerup: function () {
      if (tryPlayRegisteredWav("sfx_powerup", 1, 1, false)) return;
      tone(440, 0.08, "triangle", 0.18, 554, 0);
      tone(554, 0.09, "triangle", 0.18, 659, 0.07);
      tone(659, 0.14, "triangle", 0.2, 880, 0.14);
    },
    hit: function () {
      if (!tryPlayRegisteredWav("sfx_hit", 1, 1, false)) tone(180, 0.14, "sawtooth", 0.22, 65, 0);
    },
    win: function () {
      if (tryPlayRegisteredWav("sfx_win", 1, 1, false)) return;
      var notes = [523.25, 659.25, 783.99, 1046.5];
      for (var i = 0; i < notes.length; i++) tone(notes[i], 0.14, "triangle", 0.2, notes[i] * 1.02, i * 0.08);
    },
    lose: function () {
      if (tryPlayRegisteredWav("sfx_lose", 1, 1, false)) return;
      tone(330, 0.16, "sawtooth", 0.18, 247, 0);
      tone(233, 0.26, "sawtooth", 0.2, 130, 0.15);
    },
    startBgm: function (bpm) {
      if (muted) return;
      if (tryPlayRegisteredWav("bgm_loop", 0.75, 1, true)) return;
      if (bgmTimer) return;
      var step = 0;
      var scale = [261.6, 329.6, 392.0, 329.6, 293.7, 349.2, 440.0, 392.0];
      var intervalMs = Math.round(60000 / clamp(Number(bpm) || 112, 70, 170) / 2);
      bgmTimer = setInterval(function () {
        if (muted || !audioCtx || audioCtx.state !== "running") return;
        var bgmVol = Number(window.gameConfig ? window.gameConfig.get("bgmVolume", 0.25) : 0.25) || 0.25;
        tone(scale[step % scale.length], 0.12, "sine", 0.06 * bgmVol, null, 0);
        step++;
      }, intervalMs);
    },
    stopBgm: function () {
      if (bgmTimer) { clearInterval(bgmTimer); bgmTimer = null; }
      if (bgmElement) { try { bgmElement.pause(); } catch (_e) {} }
    }
  };

  /* ---- Sprite Loader with Automatic Procedural Fallback ---- */
  var imageCache = {};
  function getImage(assetId) {
    if (!assetId || !window.lib || typeof window.lib.getAsset !== "function") return null;
    if (imageCache[assetId] !== undefined) return imageCache[assetId];
    var url = window.lib.getAsset(assetId);
    if (!url) { imageCache[assetId] = null; return null; }
    var img = new Image();
    img.__ready = false;
    img.__failed = false;
    img.onload = function () { img.__ready = true; };
    img.onerror = function () { img.__failed = true; };
    img.src = url;
    imageCache[assetId] = img;
    return img;
  }

  var art = {
    preloadAll: function () {
      if (!window.lib || typeof window.lib.listAssets !== "function") return;
      var list = window.lib.listAssets();
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].type === "image" && list[i].id) getImage(list[i].id);
      }
    },
    getImage: function (assetId) {
      var img = getImage(assetId);
      return img && img.__ready && !img.__failed && img.naturalWidth > 0 ? img : null;
    },
    drawSpriteOrFallback: function (ctx, assetId, cx, cy, w, h, fallbackFn, opts) {
      var img = art.getImage(assetId);
      var rot = opts && opts.rotation ? opts.rotation : 0;
      var alpha = opts && opts.alpha !== undefined ? opts.alpha : 1;
      var scaleX = opts && opts.scaleX !== undefined ? opts.scaleX : 1;
      var scaleY = opts && opts.scaleY !== undefined ? opts.scaleY : 1;
      ctx.save();
      ctx.translate(cx, cy);
      if (rot) ctx.rotate(rot);
      if (scaleX !== 1 || scaleY !== 1) ctx.scale(scaleX, scaleY);
      if (alpha !== 1) ctx.globalAlpha *= alpha;
      if (img) {
        ctx.drawImage(img, -w * 0.5, -h * 0.5, w, h);
      } else if (typeof fallbackFn === "function") {
        fallbackFn(ctx, -w * 0.5, -h * 0.5, w, h);
      }
      ctx.restore();
    },
    drawBackgroundOrFallback: function (ctx, assetId, w, h, fallbackFn) {
      var img = art.getImage(assetId);
      if (img) {
        var scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
        var dw = img.naturalWidth * scale;
        var dh = img.naturalHeight * scale;
        ctx.drawImage(img, (w - dw) * 0.5, (h - dh) * 0.5, dw, dh);
      } else if (typeof fallbackFn === "function") {
        fallbackFn(ctx, w, h);
      }
    }
  };

  /* ---- Juice System: Hitstop, Screenshake, Pooled Particles & Popups ---- */
  function createJuice() {
    var shakeTime = 0, shakeDur = 0.001, shakeMag = 0;
    var hitstopLeft = 0;
    var particles = [];
    var popups = [];

    return {
      reset: function () {
        shakeTime = 0; hitstopLeft = 0;
        particles.length = 0; popups.length = 0;
      },
      hitstop: function (ms) {
        hitstopLeft = Math.max(hitstopLeft, clamp((Number(ms) || 45) / 1000, 0, 0.18));
      },
      shake: function (intensity, ms) {
        shakeMag = Math.max(shakeMag, clamp(Number(intensity) || 6, 1, 24));
        shakeDur = clamp((Number(ms) || 180) / 1000, 0.04, 0.8);
        shakeTime = shakeDur;
      },
      burst: function (x, y, color, count, speed) {
        var n = clamp(Number(count) || 12, 1, 36);
        var spd = Number(speed) || 180;
        for (var i = 0; i < n && particles.length < 180; i++) {
          var ang = (Math.PI * 2 * i) / n + rand(-0.25, 0.25);
          var v = rand(spd * 0.45, spd * 1.15);
          particles.push({
            x: x, y: y, vx: Math.cos(ang) * v, vy: Math.sin(ang) * v,
            life: rand(0.28, 0.55), maxLife: 0.55, size: rand(3, 7), color: color || "#fbbf24"
          });
        }
      },
      popup: function (x, y, text, color) {
        if (popups.length >= 24) popups.shift();
        popups.push({ x: x, y: y, text: String(text), color: color || "#ffffff", life: 0.75, maxLife: 0.75 });
      },
      consumeDt: function (rawDt) {
        if (shakeTime > 0) shakeTime = Math.max(0, shakeTime - rawDt);
        for (var i = particles.length - 1; i >= 0; i--) {
          var p = particles[i];
          p.life -= rawDt;
          if (p.life <= 0) { particles.splice(i, 1); continue; }
          p.x += p.vx * rawDt;
          p.y += p.vy * rawDt;
          p.vy += 260 * rawDt;
        }
        for (var j = popups.length - 1; j >= 0; j--) {
          var t = popups[j];
          t.life -= rawDt;
          if (t.life <= 0) { popups.splice(j, 1); continue; }
          t.y -= 48 * rawDt;
        }
        if (hitstopLeft > 0) {
          hitstopLeft = Math.max(0, hitstopLeft - rawDt);
          return 0;
        }
        return rawDt;
      },
      beginShake: function (ctx) {
        ctx.save();
        if (shakeTime > 0) {
          var ratio = shakeTime / shakeDur;
          var m = shakeMag * ratio;
          ctx.translate(rand(-m, m), rand(-m, m));
        }
      },
      endShakeAndDrawFx: function (ctx) {
        for (var i = 0; i < particles.length; i++) {
          var p = particles[i];
          ctx.globalAlpha = clamp(p.life / p.maxLife, 0, 1);
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
          ctx.fill();
        }
        for (var j = 0; j < popups.length; j++) {
          var t = popups[j];
          ctx.globalAlpha = clamp(t.life / t.maxLife, 0, 1);
          ctx.font = "800 18px system-ui, sans-serif";
          ctx.textAlign = "center";
          ctx.strokeStyle = "rgba(9,13,26,0.85)";
          ctx.lineWidth = 4;
          ctx.strokeText(t.text, t.x, t.y);
          ctx.fillStyle = t.color;
          ctx.fillText(t.text, t.x, t.y);
        }
        ctx.globalAlpha = 1;
        ctx.restore();
      }
    };
  }

  /* ---- Main Boot Shell (UI State Machine + DPR Resize + Pointer + __gameTest) ---- */
  function boot(spec) {
    spec = spec || {};
    var frame = document.getElementById("game-frame") || document.body;
    var canvas = document.getElementById("game-canvas") || document.querySelector("canvas");
    var is2d = spec.contextType !== "webgl" && spec.contextType !== "none";
    var ctx = canvas && is2d ? canvas.getContext("2d") : null;
    var juice = createJuice();
    art.preloadAll();

    if (window.gameConfig && typeof window.gameConfig.set === "function") {
      window.gameConfig.set("_runtimeReady", true);
    }

    var titleText = spec.title || document.title || "Arcade Challenge";
    var subtitleText = spec.subtitle || "Drag or tap to master every stage!";
    var totalLevels = Math.max(1, Number(spec.levelCount || (window.gameConfig && window.gameConfig.get("levelCount", 8)) || 8));
    var bestKey = "fk_best_" + String(document.title || "game").replace(/[^A-Za-z0-9_-]/g, "_");

    var state = {
      screen: "home", // "home" | "playing" | "paused" | "result"
      score: 0,
      bestScore: Number(storageGet(bestKey, "0")) || 0,
      level: 1,
      levelCount: totalLevels,
      won: false,
      lost: false,
      resultReason: "",
      width: LOGICAL_W,
      height: LOGICAL_H,
      safeArea: { top: 0, right: 0, bottom: 0, left: 0 }
    };

    /* Mount crisp overlay DOM once */
    var uiRoot = document.createElement("div");
    uiRoot.innerHTML = [
      '<div class="fk-hud fk-hidden" id="fk-hud">',
      '  <div class="fk-hud-stats">',
      '    <div class="fk-pill" id="fk-score-pill">SCORE 0</div>',
      '    <div class="fk-pill" id="fk-level-pill">LV 1/' + totalLevels + '</div>',
      '  </div>',
      '  <div class="fk-hud-actions">',
      '    <button type="button" class="fk-icon-btn" data-qa="mute" id="fk-mute-btn">SFX</button>',
      '    <button type="button" class="fk-icon-btn" data-qa="pause" id="fk-pause-btn">II</button>',
      '  </div>',
      '</div>',
      '<div class="fk-overlay" id="fk-home-overlay">',
      '  <div class="fk-card">',
      '    <div class="fk-badge" id="fk-home-badge">BEST ' + state.bestScore + '</div>',
      '    <h1 class="fk-title">' + titleText + '</h1>',
      '    <p class="fk-subtitle">' + subtitleText + '</p>',
      '    <div class="fk-btn-stack">',
      '      <button type="button" class="fk-btn fk-btn-primary" data-qa="start" id="fk-start-btn">TAP TO PLAY</button>',
      '    </div>',
      '  </div>',
      '</div>',
      '<div class="fk-overlay fk-hidden" id="fk-pause-overlay">',
      '  <div class="fk-card">',
      '    <div class="fk-badge">PAUSED</div>',
      '    <h2 class="fk-title">Take a Breather</h2>',
      '    <div class="fk-btn-stack">',
      '      <button type="button" class="fk-btn fk-btn-primary" data-qa="resume" id="fk-resume-btn">RESUME</button>',
      '      <button type="button" class="fk-btn fk-btn-secondary" data-qa="retry" id="fk-pause-retry-btn">RESTART</button>',
      '    </div>',
      '  </div>',
      '</div>',
      '<div class="fk-overlay fk-hidden" id="fk-result-overlay">',
      '  <div class="fk-card">',
      '    <div class="fk-badge" id="fk-result-badge">STAGE COMPLETE</div>',
      '    <h2 class="fk-title" id="fk-result-title">Victory!</h2>',
      '    <p class="fk-subtitle" id="fk-result-reason"></p>',
      '    <div class="fk-score-row">',
      '      <div class="fk-score-box"><div class="fk-score-label">Score</div><div class="fk-score-val" id="fk-res-score">0</div></div>',
      '      <div class="fk-score-box"><div class="fk-score-label">Best</div><div class="fk-score-val" id="fk-res-best">0</div></div>',
      '    </div>',
      '    <div class="fk-btn-stack">',
      '      <button type="button" class="fk-btn fk-btn-primary fk-hidden" data-qa="next-level" id="fk-next-btn">NEXT STAGE</button>',
      '      <button type="button" class="fk-btn fk-btn-primary" data-qa="retry" id="fk-retry-btn">PLAY AGAIN</button>',
      '    </div>',
      '  </div>',
      '</div>'
    ].join("\\n");
    while (uiRoot.firstChild) frame.appendChild(uiRoot.firstChild);

    var elHud = document.getElementById("fk-hud");
    var elScorePill = document.getElementById("fk-score-pill");
    var elLevelPill = document.getElementById("fk-level-pill");
    var elMuteBtn = document.getElementById("fk-mute-btn");
    var elHome = document.getElementById("fk-home-overlay");
    var elHomeBadge = document.getElementById("fk-home-badge");
    var elPause = document.getElementById("fk-pause-overlay");
    var elResult = document.getElementById("fk-result-overlay");
    var elResultBadge = document.getElementById("fk-result-badge");
    var elResultTitle = document.getElementById("fk-result-title");
    var elResultReason = document.getElementById("fk-result-reason");
    var elResScore = document.getElementById("fk-res-score");
    var elResBest = document.getElementById("fk-res-best");
    var elNextBtn = document.getElementById("fk-next-btn");

    function syncUi() {
      var showHud = state.screen === "playing" || state.screen === "paused";
      elHud.classList.toggle("fk-hidden", !showHud);
      elHome.classList.toggle("fk-hidden", state.screen !== "home");
      elPause.classList.toggle("fk-hidden", state.screen !== "paused");
      elResult.classList.toggle("fk-hidden", state.screen !== "result");
      elScorePill.textContent = "SCORE " + Math.floor(state.score);
      elLevelPill.textContent = "LV " + state.level + "/" + state.levelCount;
      elMuteBtn.textContent = audio.isMuted() ? "MUTE" : "SFX";
      elHomeBadge.textContent = "BEST " + Math.floor(state.bestScore);
    }

    function resize() {
      if (window.bridge && window.bridge.viewport && typeof window.bridge.viewport.getSafeArea === "function") {
        state.safeArea = window.bridge.viewport.getSafeArea() || { top: 0, right: 0, bottom: 0, left: 0 };
      }
      if (!canvas) return;
      var dpr = clamp(window.devicePixelRatio || 1, 1, 2);
      if (ctx) {
        canvas.width = Math.round(LOGICAL_W * dpr);
        canvas.height = Math.round(LOGICAL_H * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      if (typeof spec.onResize === "function") spec.onResize(LOGICAL_W, LOGICAL_H, dpr, state.safeArea);
    }
    window.addEventListener("resize", resize);
    resize();

    var api = {
      canvas: canvas,
      ctx: ctx,
      width: LOGICAL_W,
      height: LOGICAL_H,
      audio: audio,
      art: art,
      juice: juice,
      math: { clamp: clamp, lerp: lerp, dist: dist, rand: rand, pick: pick },
      getState: function () { return state; },
      addScore: function (delta) {
        state.score = Math.max(0, state.score + (Number(delta) || 0));
        if (state.score > state.bestScore) {
          state.bestScore = Math.floor(state.score);
          storageSet(bestKey, state.bestScore);
        }
        elScorePill.textContent = "SCORE " + Math.floor(state.score);
      },
      setScore: function (val) {
        state.score = Math.max(0, Number(val) || 0);
        if (state.score > state.bestScore) {
          state.bestScore = Math.floor(state.score);
          storageSet(bestKey, state.bestScore);
        }
        elScorePill.textContent = "SCORE " + Math.floor(state.score);
      },
      win: function (reason) {
        if (state.screen === "result") return;
        state.screen = "result";
        state.won = true;
        state.lost = false;
        state.resultReason = reason || "Stage target cleared!";
        if (state.score > state.bestScore) {
          state.bestScore = Math.floor(state.score);
          storageSet(bestKey, state.bestScore);
        }
        elResultBadge.textContent = "STAGE " + state.level + " CLEARED";
        elResultTitle.textContent = state.level >= state.levelCount ? "Grand Victory!" : "Stage Clear!";
        elResultReason.textContent = state.resultReason;
        elResScore.textContent = String(Math.floor(state.score));
        elResBest.textContent = String(Math.floor(state.bestScore));
        elNextBtn.classList.toggle("fk-hidden", state.level >= state.levelCount);
        audio.win();
        syncUi();
      },
      lose: function (reason) {
        if (state.screen === "result") return;
        state.screen = "result";
        state.won = false;
        state.lost = true;
        state.resultReason = reason || "Out of moves — try again!";
        elResultBadge.textContent = "GAME OVER";
        elResultTitle.textContent = "So Close!";
        elResultReason.textContent = state.resultReason;
        elResScore.textContent = String(Math.floor(state.score));
        elResBest.textContent = String(Math.floor(state.bestScore));
        elNextBtn.classList.add("fk-hidden");
        audio.lose();
        syncUi();
      }
    };

    function loadStage(levelNum, keepScore) {
      state.level = clamp(Math.floor(Number(levelNum) || 1), 1, state.levelCount);
      if (!keepScore) state.score = 0;
      state.won = false;
      state.lost = false;
      state.resultReason = "";
      juice.reset();
      if (typeof spec.initLevel === "function") spec.initLevel(state.level, api);
      syncUi();
    }

    function startPlay(levelNum, keepScore) {
      audio.unlock();
      loadStage(levelNum || state.level || 1, Boolean(keepScore));
      state.screen = "playing";
      if (spec.bgm !== false) audio.startBgm(spec.bgmBpm || 112);
      syncUi();
    }

    /* Wire UI Buttons */
    document.getElementById("fk-start-btn").addEventListener("click", function () { audio.tap(); startPlay(1, false); });
    document.getElementById("fk-pause-btn").addEventListener("click", function () {
      if (state.screen === "playing") { audio.tap(); state.screen = "paused"; syncUi(); }
    });
    document.getElementById("fk-resume-btn").addEventListener("click", function () {
      if (state.screen === "paused") { audio.tap(); state.screen = "playing"; syncUi(); }
    });
    document.getElementById("fk-pause-retry-btn").addEventListener("click", function () { audio.tap(); startPlay(state.level, false); });
    document.getElementById("fk-retry-btn").addEventListener("click", function () { audio.tap(); startPlay(state.level, false); });
    elNextBtn.addEventListener("click", function () {
      audio.tap();
      var nextLv = state.level < state.levelCount ? state.level + 1 : 1;
      startPlay(nextLv, true);
    });
    elMuteBtn.addEventListener("click", function () {
      audio.toggleMute();
      syncUi();
    });

    /* Unified Pointer Input (logical 390x844 coords) */
    var pointer = { isDown: false, id: -1, x: LOGICAL_W * 0.5, y: LOGICAL_H * 0.5, startX: 0, startY: 0, dx: 0, dy: 0 };
    function toLogical(ev) {
      var rect = canvas.getBoundingClientRect();
      var rx = rect.width > 0 ? ((ev.clientX - rect.left) / rect.width) * LOGICAL_W : LOGICAL_W * 0.5;
      var ry = rect.height > 0 ? ((ev.clientY - rect.top) / rect.height) * LOGICAL_H : LOGICAL_H * 0.5;
      return { x: clamp(rx, 0, LOGICAL_W), y: clamp(ry, 0, LOGICAL_H) };
    }
    if (canvas) {
      canvas.addEventListener("pointerdown", function (ev) {
        audio.unlock();
        if (state.screen !== "playing") return;
        var pt = toLogical(ev);
        pointer.isDown = true; pointer.id = ev.pointerId;
        pointer.x = pt.x; pointer.y = pt.y;
        pointer.startX = pt.x; pointer.startY = pt.y;
        pointer.dx = 0; pointer.dy = 0;
        try { canvas.setPointerCapture(ev.pointerId); } catch (_e) {}
        if (typeof spec.onPointerDown === "function") spec.onPointerDown(pointer, api);
      });
      canvas.addEventListener("pointermove", function (ev) {
        if (!pointer.isDown || state.screen !== "playing") return;
        var pt = toLogical(ev);
        pointer.dx = pt.x - pointer.x;
        pointer.dy = pt.y - pointer.y;
        pointer.x = pt.x; pointer.y = pt.y;
        if (typeof spec.onPointerMove === "function") spec.onPointerMove(pointer, api);
      });
      var endPtr = function (ev) {
        if (!pointer.isDown) return;
        var pt = toLogical(ev);
        pointer.x = pt.x; pointer.y = pt.y;
        pointer.isDown = false;
        if (state.screen === "playing" && typeof spec.onPointerUp === "function") spec.onPointerUp(pointer, api);
      };
      canvas.addEventListener("pointerup", endPtr);
      canvas.addEventListener("pointercancel", endPtr);
    }

    function stepFrame(rawDt) {
      var dt = clamp(rawDt, 0, 0.05);
      if (state.screen === "playing") {
        var gameDt = juice.consumeDt(dt);
        if (gameDt > 0 && typeof spec.update === "function") {
          spec.update(gameDt, api, pointer);
        }
      }
      if (ctx) {
        juice.beginShake(ctx);
        if (typeof spec.render === "function") spec.render(ctx, api, pointer);
        juice.endShakeAndDrawFx(ctx);
      } else if (typeof spec.render === "function") {
        spec.render(null, api, pointer);
      }
    }

    /* Initialize level 1 preview behind Home overlay */
    loadStage(1, false);
    state.screen = "home";
    syncUi();
    stepFrame(0.016);

    var lastTs = performance.now();
    function rafLoop(now) {
      var elapsed = (now - lastTs) / 1000;
      lastTs = now;
      stepFrame(elapsed);
      requestAnimationFrame(rafLoop);
    }
    requestAnimationFrame(rafLoop);

    function snapshotState() {
      var extra = typeof spec.getState === "function" ? (spec.getState(api) || {}) : {};
      return Object.assign({
        screen: state.screen,
        score: Math.floor(state.score),
        bestScore: Math.floor(state.bestScore),
        level: state.level,
        levelCount: state.levelCount,
        muted: audio.isMuted(),
        won: state.won,
        lost: state.lost
      }, extra);
    }

    window.advanceTime = function (ms) {
      var total = clamp(Number(ms) || 16, 1, 5000) / 1000;
      var chunk = 1 / 60;
      while (total > 0.0001) {
        var step = Math.min(chunk, total);
        stepFrame(step);
        total -= step;
      }
    };
    window.render_game_to_text = function () { return JSON.stringify(snapshotState()); };
    window.__gameTest = {
      version: 3,
      startGame: function () { startPlay(1, false); },
      start: function () { startPlay(1, false); },
      pause: function () { if (state.screen === "playing") { state.screen = "paused"; syncUi(); } },
      resume: function () { if (state.screen === "paused") { state.screen = "playing"; syncUi(); } },
      restart: function () { startPlay(state.level, false); },
      retry: function () { startPlay(state.level, false); },
      reset: function () { startPlay(1, false); },
      step: function (ms) { window.advanceTime(ms); },
      setLevel: function (n) { startPlay(n, false); },
      nextLevel: function () { startPlay(state.level < state.levelCount ? state.level + 1 : 1, true); },
      forceWin: function () { api.win("Stage cleared!"); },
      forceLose: function () { api.lose("Try again!"); },
      getState: snapshotState
    };

    return api;
  }

  window.FactoryKit = {
    LOGICAL_W: LOGICAL_W,
    LOGICAL_H: LOGICAL_H,
    boot: boot,
    audio: audio,
    art: art,
    createJuice: createJuice,
    math: { clamp: clamp, lerp: lerp, dist: dist, rand: rand, pick: pick }
  };
})();
`;
