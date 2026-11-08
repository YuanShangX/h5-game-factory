# QA 与审核流程

## 第一层：文件结构

检查必需文件、唯一入口、禁止目录/扩展名、嵌套 ZIP、cover 文件、命名。

## 第二层：元数据

解析 `manifest.json`、`asset_map.json`、`game_config.json`。所有 JSON 必须能解析。

## 第三层：静态源码

搜索：

- required global APIs;
- `window.gameConfig.get(` 的实际调用；
- `bridge.viewport.getSafeArea()`；
- `bridge.storage`；
- 禁止 API；
- 不安全协议；
- 明显硬编码业务参数；
- reset/restart/result 线索。

静态搜索可能误报注释/字符串，因此脚本输出 WARN 时需要人工判断。

## 第四层：资源一致性

实际引用的本地图片/音频/视频应存在，且应尽量在 `asset_map.json` 中登记。删除未引用资源，避免包体浪费。

## 第五层：语法

如果有 Node.js：

```bash
python scripts/js_syntax_check.py /path/to/Game
```

## 第六层：浏览器冒烟

如果安装 Playwright：

```bash
python scripts/smoke_test.py /path/to/Game
```

检查页面启动、Canvas、Home、Play、Pause、Resume、Restart、无严重 console/page errors。

## 第七层：人工游玩

静态和冒烟都通过后，再实际玩完整关卡。尤其关注二次开局、最后一关、输入锁死、暂停时间漂移、实体/粒子泄漏。

## 判定

任何硬性项 FAIL -> 不交付。证据不足 -> 不写“通过”，先补证据或人工确认。
