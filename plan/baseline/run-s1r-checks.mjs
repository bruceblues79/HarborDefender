// S1R 专项验收（S1R-7 + RNG 结构证据）：
// 1) index 复用不串流：同一 entity.index 跨 generation 派生出的玩法随机序列必须不同，
//    证明种子绑定了 (rootSeed, index, generation)，不是只绑 index；
// 2) 实体确实在消耗自己的流：守方炮台开火后 GameRng 组件的 seedVersion 被写入
//    当前根种子版本（只有 nextGameRandom 会写它）；
// 3) 预览函数纯函数：同 (index, generation) 两次调用返回相同序列。
//
// 用法：node plan/baseline/run-s1r-checks.mjs
// 落盘：plan/baseline/s1r-checks.json
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { withFixture, WORKSPACE_ROOT } from '../fixture/harness.mjs';

const SEED = 20261229;
const DT = 1 / 60;

const result = await withFixture(async (page) => {
  return page.evaluate(async (cfg) => {
    const f = window.__hdFixture;
    f.seed(cfg.seed);
    await f.bootBattle();
    f.freeze();
    f.reset();
    f.seed(cfg.seed);
    f.beginLevel(
      {
        name: 's1r-checks',
        startMoney: 999,
        initialUnits: ['cannon', 'cannon', 'cannon'],
        waves: [{ units: [] }],
      },
      { pauseDirector: true },
    );

    const root = f.gameRngState(0, 1); // may be null before any entity? not used
    const defendersBefore = f
      .getState()
      .cores.filter((c) => c.faction === 'defender')
      .map((c) => c.index);

    // Let the battery fire for 12 s so every cannon consumes its own stream.
    for (let i = 0; i < 720; i += 1) f.step(1, cfg.dt);

    const defendersAfter = defendersBefore.map((index) => ({
      index,
      rng: f.gameRngState(index, 3),
    }));

    // --- index reuse: kill a pirate, spawn a new one into the same slot ---
    f.reset();
    f.seed(cfg.seed + 1);
    f.beginLevel(
      {
        name: 's1r-reuse',
        startMoney: 999,
        initialUnits: ['cannon', 'cannon', 'cannon'],
        waves: [{ units: [] }],
      },
      { pauseDirector: true },
    );
    const firstIndex = f.spawnAt('pirate-ship', {
      x: 0,
      z: -7,
      stopped: true,
      holdFire: false,
    });
    // Two updates: acquire target + fire + roll next cooldown from its stream.
    f.step(2, cfg.dt);
    const firstRole = f.entityRole(firstIndex);
    const firstRng = f.gameRngState(firstIndex, 4);
    f.setHealth(firstIndex, 0);
    f.step(1, cfg.dt);
    const afterKill = f.entityRole(firstIndex);

    const secondIndex = f.spawnAt('pirate-ship', {
      x: 0,
      z: -7,
      stopped: true,
      holdFire: false,
    });
    f.step(2, cfg.dt);
    const secondRole = f.entityRole(secondIndex);
    const secondRng = f.gameRngState(secondIndex, 4);
    // Pure preview: calling again must return the same sequence.
    const secondRngAgain = f.gameRngState(secondIndex, 4);

    // Query order snapshot (diagnostic; S1R-4 uses it to prove perturbation).
    const order = f.queryOrder();

    return {
      seed: cfg.seed,
      rootProbe: root,
      defendersAfterFire: defendersAfter,
      reuse: {
        firstIndex,
        firstRole,
        firstRng,
        afterKill,
        secondIndex,
        secondRole,
        secondRng,
        secondRngAgain,
        sameIndex: firstIndex === secondIndex,
        generationIncremented:
          firstRng !== null &&
          secondRng !== null &&
          secondRng.generation === firstRng.generation + 1,
        firstValueDiffers:
          firstRng !== null &&
          secondRng !== null &&
          firstRng.stream[0] !== secondRng.stream[0],
        streamsDiffer:
          firstRng !== null &&
          secondRng !== null &&
          JSON.stringify(firstRng.stream) !== JSON.stringify(secondRng.stream),
        previewPure:
          secondRng !== null &&
          secondRngAgain !== null &&
          JSON.stringify(secondRng.stream) ===
            JSON.stringify(secondRngAgain.stream),
      },
      order,
    };
  }, { seed: SEED, dt: DT });
});

const defendersConsumed =
  result.defendersAfterFire.length > 0 &&
  result.defendersAfterFire.every(
    (d) =>
      d.rng &&
      d.rng.hasGameRng === true &&
      d.rng.stateVersion === d.rng.rootSeedVersion &&
      typeof d.rng.state === 'number',
  );

const reuseOk =
  result.reuse.sameIndex === true &&
  result.reuse.generationIncremented === true &&
  result.reuse.firstValueDiffers === true &&
  result.reuse.streamsDiffer === true &&
  result.reuse.previewPure === true &&
  result.reuse.afterKill.exists === false &&
  result.reuse.secondRole.exists === true;

const checks = [
  {
    name: 'S1R-7 index reuse does not inherit the dead stream',
    ok: reuseOk,
    detail: result.reuse,
  },
  {
    name: 'S1R-2 entities draw from their own GameRng stream (seedVersion stamped)',
    ok: defendersConsumed,
    detail: result.defendersAfterFire,
  },
];

const payload = {
  schema: 'harbor-defender/s1r-checks@1',
  generatedBy: 'plan/baseline/run-s1r-checks.mjs',
  allOk: checks.every((c) => c.ok),
  checks,
  orderSnapshot: result.order,
  reuse: result.reuse,
  defendersAfterFire: result.defendersAfterFire,
};

const outDir = path.join(WORKSPACE_ROOT, 'plan', 'baseline');
mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 's1r-checks.json');
writeFileSync(outFile, `${JSON.stringify(payload, null, 2)}\n`);
for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}`);
console.log(`allOk=${payload.allOk}`);
console.log(`written: ${outFile}`);
process.exit(payload.allOk ? 0 : 1);
