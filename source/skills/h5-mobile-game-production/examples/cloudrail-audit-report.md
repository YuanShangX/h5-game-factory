# H5 Package Audit: Cloudrail-Dispatch

| Status | Check | Detail |
|---|---|---|
| PASS | required file | index.html exists |
| PASS | required file | manifest.json exists |
| PASS | required file | icon.png exists |
| PASS | required file | asset_map.json exists |
| PASS | required file | game_config.json exists |
| PASS | required file | cover/poster.jpg exists |
| PASS | entry html | root html files: ['index.html'] |
| PASS | forbidden files | none |
| PASS | nested zip | none |
| PASS | main package size | 5.89 MB / 20 MB |
| PASS | poster size | 149.83 KB / <500 KB |
| PASS | icon dimensions | (512, 512) / expected (512, 512) |
| PASS | manifest json | valid JSON |
| PASS | manifest fields | complete |
| PASS | manifest name | 'Cloudrail-Dispatch' |
| PASS | name sync | folder='Cloudrail-Dispatch', manifest.name='Cloudrail-Dispatch' |
| PASS | shortDescription | length=56 |
| PASS | version | '1.0.0' |
| PASS | category | 'arcade' |
| PASS | languages | ['en'] |
| PASS | cover.poster | 'cover/poster.jpg' |
| PASS | short_name sync | 'Cloudrail-Dispatch' vs 'Cloudrail-Dispatch' |
| PASS | HTML title sync | title='Cloudrail-Dispatch', name='Cloudrail-Dispatch' |
| PASS | asset_map json | valid JSON |
| PASS | asset_map assets | 47 entries |
| PASS | asset_map schema | ok |
| PASS | asset_map files | all exist |
| PASS | referenced assets registered | all obvious literal refs registered |
| PASS | game_config json | valid JSON |
| PASS | game_config content | non-empty object |
| PASS | window.lib | found |
| PASS | window.lib.getAsset | found |
| PASS | window.gameConfig | found |
| PASS | window.gameConfig.get | found |
| PASS | window.gameConfig.set | found |
| PASS | safe area bridge | found |
| PASS | bridge storage | persistence detected; bridge.storage found |
| PASS | forbidden Web APIs | none |
| PASS | insecure protocol literals | none |
| PASS | game loop evidence | restart/result/reset signals found |

**Overall: PASS**
Failures: 0; Warnings: 0.

> Static PASS is not formal platform approval. Runtime/mobile play testing is still required.