// adapters/observatory.js — ObservatorySignalSequence（实时记忆序列/Simon）适配。
//
// 该游戏 tap 仅在 input 相位有效，回合间有 playback 与计时，不适合立即应用走法的
// getPlan 模型，故用 autoWin 策略：监听相位，在每轮 input 期按 sequences 的正确序列点击。
//
// 既有接口：window.__observatory = { sequences, startLevel(index0), tap(beacon), state }
//   sequences[level][round] = 该轮正确的 beacon 序列
//   state.phase ∈ watch|input|lock|success|failure|paused ; state.level(0基)/round
//   startLevel 为 0 基索引；本契约 startLevel 为 1 基，故 n->n-1。

(function attach() {
  if (window.__gameTest) return;
  var OB = window.__observatory;
  if (!OB || !OB.sequences || typeof OB.startLevel !== 'function' || typeof OB.tap !== 'function' || !OB.state) {
    setTimeout(attach, 50);
    return;
  }

  var SEQ = OB.sequences;
  var st = OB.state;
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  // 驱动“当前关”到 success：逐轮等待 input 相位并按正确序列点击。
  async function driveToSuccess(maxMs) {
    var deadline = Date.now() + (maxMs || 45000);
    var submittedRound = -1;
    while (st.phase !== 'success' && st.phase !== 'failure') {
      if (Date.now() > deadline) return;
      if (st.phase === 'input' && st.round !== submittedRound) {
        var pattern = (SEQ[st.level] && SEQ[st.level][st.round]) || [];
        for (var i = 0; i < pattern.length; i++) { OB.tap(pattern[i]); await sleep(70); }
        submittedRound = st.round;               // 防止本轮重复提交
      } else if (st.phase !== 'input') {
        submittedRound = -1;                      // 进入下一轮的 input 窗口前复位
      }
      await sleep(50);
    }
  }

  // 驱动到 failure：等 input 相位后连点错误 beacon，耗尽 lives。
  async function driveToFail(maxMs) {
    var deadline = Date.now() + (maxMs || 30000);
    while (st.phase !== 'failure' && st.phase !== 'success') {
      if (Date.now() > deadline) return;
      if (st.phase === 'input') {
        var expected = (SEQ[st.level] && SEQ[st.level][st.round] && SEQ[st.level][st.round][st.input]);
        var wrong = expected === 0 ? 1 : 0;       // 任一 != expected 的 beacon
        OB.tap(wrong);
        await sleep(60);
      } else {
        await sleep(60);
      }
    }
  }

  window.__gameTest = {
    version: 1,
    meta: { name: 'Observatory Signal Sequence', kind: 'casual', hasLoseState: true },

    listLevels: function () { return SEQ.length; },

    getState: function () {
      return {
        screen: st.phase === 'success' ? 'win' : st.phase === 'failure' ? 'lose'
          : st.phase === 'paused' ? 'pause' : (st.phase === 'idle' ? 'home' : 'play'),
        level: (st.level || 0) + 1,
        round: st.round,
        lives: st.lives,
        won: st.phase === 'success',
        lost: st.phase === 'failure'
      };
    },

    startLevel: function (n) { OB.startLevel((n | 0) - 1); },

    // 实时类：无立即走法列表，用 autoWin。
    getPlan: function () { return null; },
    // L5 有 14 回合、序列最长 6，实测约 150s；上限留足余量。
    autoWin: function () { return driveToSuccess(240000); },

    forceLose: function () { return driveToFail(30000); },

    // 结算/重开：映射到 observatory 的 startLevel（其 retry/replay/next 按钮亦如此）。
    retry: function () { OB.startLevel(st.level); },
    replay: function () { OB.startLevel(st.level); },
    next: function () { OB.startLevel(Math.min(st.level + 1, SEQ.length - 1)); },

    reset: function () { /* 进度存储在 bridge.storage；无需强制清空即可重跑 */ }
  };
})();
