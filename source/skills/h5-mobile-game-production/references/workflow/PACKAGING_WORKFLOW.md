# 打包流程

## 单游戏

根目录必须是游戏本身，不能再套一层临时目录。至少包括：

```text
index.html
manifest.json
icon.png
asset_map.json
game_config.json
cover/poster.jpg
```

`index.html` 是唯一启动入口。注意旧 PDF 中出现过 `index.htlm` 拼写，当前审核材料明确按 `index.html` 执行。

## 包体

当前 bundled 规则按：除 `cover/` 外主包 <= 20MB；poster <500KB；preview（如有）<=2MB。

## 批次

批次 ZIP 直接包含游戏目录，不包含单游戏 ZIP。每批最多 10 个产品。目录名只使用英文字母、数字、连字符。

批次命名：

```text
开发者代码-YYYYMMDD-当天批次-产品数量.zip
```

例如 `AB-20260920-1-3.zip`。

旧 PDF 同时给出整个批次 ZIP 不超过 40MB 的要求；在未获得更高优先级新文件修改该规则前，本 Skill 的批次脚本仍保守检查 40MB。
