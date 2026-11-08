# window.__gameTest v2

Every audited game exposes a deterministic test hook on `window`.

```ts
window.__gameTest = {
  version: 2,
  meta: {
    name: string,
    kind: 'puzzle' | 'casual' | 'arcade' | 'action' | 'runner',
    directPlay: true,
    autoNext: boolean,
    hasLoseState?: boolean
  },
  getState(): {
    screen: 'play' | 'pause' | 'win' | 'lose',
    level?: number,
    won?: boolean,
    lost?: boolean,
    paused?: boolean
  },
  listLevels(): number | Array<unknown>,
  startGame?(): void,
  startLevel(levelId: number): void,
  getPlan?(): unknown[],
  applyMove?(move: unknown): void,
  applyInput?(input: unknown): void,
  step?(dtMs: number): void,
  pause?(): void,
  resume?(): void,
  restart?(): void,
  forceLose?(): void,
  retry?(): void,
  autoWin?(): void,
  replay?(): void,
  next?(): void
};
```

The root entry must be playable immediately after load. A blocking Home or Start screen is not accepted. Rules and help belong in the pause menu. A completed level must automatically enter the next level when more than one level exists; `next()` is an optional compatibility helper and is not required for acceptance.

For continuous games (`arcade`, `action`, `runner`), `applyInput` or `step` is required so the Harness can apply sustained input for a long-runtime check. A real loss must be followed by an immediate clean restart through `restart()` or `retry()`.
