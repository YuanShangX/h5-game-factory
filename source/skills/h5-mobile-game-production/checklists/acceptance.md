# 人工验收 Checklist

## Gameplay
- [ ] 新安装首次启动正常
- [ ] 教程可理解且不遮挡
- [ ] 一局可以从开始完整走到成功/失败
- [ ] 每个输入动作至少实际测试 10 次
- [ ] 后期强度不是纯加速
- [ ] 最终阶段有明显高潮

## State
- [ ] Pause -> Resume 时间正确
- [ ] Pause -> Restart 正确
- [ ] Game -> Home -> Game 正确
- [ ] Fail -> Play Again 正确
- [ ] Win -> Next 正确
- [ ] Win -> Play Again 正确
- [ ] 二次、三次开局无旧实体/粒子/计时器

## Visual / UX
- [ ] HUD 不进刘海/圆角危险区
- [ ] 点击区足够大
- [ ] 重要事件有提前 telegraph
- [ ] Disabled skill 有状态
- [ ] 字体/按钮/图标风格一致
- [ ] 低性能场景仍可玩

## Package
- [ ] run_full_qa.py 无 FAIL
- [ ] JS syntax check 通过或已人工替代检查
- [ ] 浏览器 smoke test 通过或说明未执行原因
