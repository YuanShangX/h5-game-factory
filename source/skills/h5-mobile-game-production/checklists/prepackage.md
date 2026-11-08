# 打包前 Checklist

- [ ] 根目录存在 index.html / manifest.json / icon.png / asset_map.json / game_config.json / cover/poster.jpg
- [ ] icon.png 为 512×512 PNG
- [ ] poster <500KB
- [ ] 主包（不含 cover）<=20MB
- [ ] 无 node_modules / .git / *.map / screenshots / tests / qa / evidence
- [ ] 无嵌套 zip
- [ ] manifest 名称和目录/HTML title 一致
- [ ] languages 包含 en
- [ ] asset_map 资源完整
- [ ] window.lib.getAsset 存在
- [ ] window.gameConfig.get/set 存在
- [ ] 业务参数从 game_config 读取
- [ ] safe area 已接入并实际使用
- [ ] 持久化优先 bridge.storage
- [ ] 无禁止 Web API
- [ ] 无 http:// / ws:// 实际出站
- [ ] 有结束态与 Play Again/Restart
- [ ] 二次开局无状态残留
