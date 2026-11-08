// adapters/safegrid.js — 把旧游戏 SafeGrid 的既有测试接口映射成 window.__gameTest v1。
//
// 通过 Playwright addInitScript 注入，不改游戏源码。演示"旧游戏用薄 shim 适配、
// 新游戏在模板内置钩子"的迁移路径。
//
// SafeGrid 既有接口：
//   window.SafeGrid.startLevel(lv)  -> 置 active=true 并载入关卡
//   window.SafeGrid.state()         -> { lv, won, lost, active, order:[安全格翻开顺序], ... }
//   window.SafeGrid.tap(idx)        -> 翻开扁平索引 idx 的格子
//   window.SafeGrid.levels()        -> 关卡数组
//   window.SafeGrid.resetProgress() -> 清进度

(function attach() {
  if (window.__gameTest) return;
  var SG = window.SafeGrid;
  if (!SG || typeof SG.state !== 'function' || typeof SG.startLevel !== 'function') {
    // 游戏脚本尚未就绪，稍后重试。
    setTimeout(attach, 50);
    return;
  }

  window.__gameTest = {
    version: 1,
    meta: { name: 'SafeGrid', kind: 'puzzle', hasLoseState: true },

    listLevels: function () {
      var ls = SG.levels ? SG.levels() : null;
      return ls ? ls.length : 0;
    },

    getState: function () {
      var s = SG.state();
      var screen = s.won ? 'win' : s.lost ? 'lose' : s.active ? 'play' : 'home';
      return {
        screen: screen,
        level: s.lv || 0,
        won: !!s.won,
        lost: !!s.lost,
        revealed: s.revealed,
        safeTotal: s.safeTotal,
      };
    },

    startLevel: function (n) {
      SG.startLevel(n);
    },

    // 制胜走法 = 安全格翻开顺序（startLevel 后由 layout.order 提供）。
    getPlan: function () {
      var s = SG.state();
      return (s.order || []).slice();
    },

    applyMove: function (idx) {
      SG.tap(idx);
    },

    // 失败态：点一个雷即失败（state().mines 给出雷的索引）。
    forceLose: function () {
      var s = SG.state();
      if (s.mines && s.mines.length) SG.tap(s.mines[0]);
    },

    // SafeGrid 用 id 按钮而非 data-qa，故用契约方法映射到其 API。
    retry: function () { var s = SG.state(); SG.startLevel(s.lv || 1); },
    replay: function () { var s = SG.state(); SG.startLevel(s.lv || 1); },
    next: function () {
      var s = SG.state();
      var total = (SG.levels && SG.levels().length) || 1;
      SG.startLevel(Math.min((s.lv || 1) + 1, total));
    },

    reset: function () {
      if (SG.resetProgress) SG.resetProgress();
    },
  };
})();
