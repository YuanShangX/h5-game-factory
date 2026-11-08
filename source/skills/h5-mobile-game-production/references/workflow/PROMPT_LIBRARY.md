# AI 素材 Prompt 库

下面是结构模板，不绑定某一家生图模型。

## Style Anchor

```text
Create a polished art-direction anchor image for a portrait mobile H5 game.
Theme: <THEME>.
Style: cute 2.5D Q-version toy-diorama casual mobile game art, rounded forms,
soft glossy materials, readable silhouettes, bright but controlled palette,
premium production quality, layered depth, no readable text.
Show the main gameplay fantasy and enough environment to define a consistent visual language.
```

## Isolated asset sheet

```text
Use the supplied style-anchor image as the strict art-direction reference.
Create a clean game asset sheet with <N> separate <CATEGORY> assets.
Keep the same perspective, materials, palette, proportions and lighting.
Arrange assets with generous spacing. Transparent background. No text labels.
Each object must be complete and not overlap another object.
```

## Character poses

```text
Same character, same costume, same proportions, same face design.
Create full-body poses: idle, guide/point, celebration, alarm/failure.
Transparent background, no text, enough separation for automatic sprite extraction.
```

## UI icons

```text
Create a coherent set of mobile game UI icons: pause, resume, home, restart,
sound on/off, skill icons, warning, reward.
Same frame treatment and material language. Strong silhouette at 64–96 px.
Transparent background. No letters or words.
```

## Background

```text
Create a 9:16 portrait gameplay background in the exact same style.
Keep the central gameplay area relatively calm and readable.
Use foreground/midground/background depth, but avoid giant objects behind HUD zones.
No text.
```
