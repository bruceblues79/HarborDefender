// S1R 专项验收（S1R-7 + RNG 结构证据）：
// 1) index 复用不串流：同一 entity.index 跨 generation 的**真实运行时抽取序列**
//    必须不同，且必须等于 deriveStreamSeed(root, index, generation) 推进的结果，
//    证明种子绑定了 (rootSeed, index, generation) 且新实体没有继承死实体的 state；
// 2) 实体确实在消耗自己的流：守方炮台开火后 GameRng 组件的 seedVersion 被写入
//    当前根种子版本（只有 nextGameRandom 会写它）；
// 3) 预览函数纯函数：同 (index, generation) 两次调用返回相同序列（辅助证据）。
//
// 修复记录：初版用 `gameRngState().stream`（**纯函数预览**，不读实体真实
// GameRng.state）做核心断言，`previewPure` 因此恒真，S1R-7 实际只证明了
// deriveStreamSeed 随 generation 变化，无法证伪「种子只绑 index」。
// 现在核心断言改用 `drawGameRandom()` —— 它调用玩法系统同一个 nextGameRandom。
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
    // **Real draws** from the live stream — not the pure preview. This is the
    // runtime evidence that the entity consumes its own (root,index,gen) stream.
    const firstDraw = f.drawGameRandom(firstIndex, 4);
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
    const secondDraw = f.drawGameRandom(secondIndex, 4);
    // Auxiliary only: the preview function is a pure function of
    // (root, index, generation), so two calls must agree. It says nothing
    // about the runtime stream — the derived-chain check below does.
    const secondPreviewA = f.gameRngState(secondIndex, 4);
    const secondPreviewB = f.gameRngState(secondIndex, 4);

    // Query order snapshot (diagnostic; S1R-4 uses it to prove perturbation).
    const order = f.queryOrder();

    return {
      seed: cfg.seed,
      rootProbe: root,
      defendersAfterFire: defendersAfter,
      reuse: {
        firstIndex,
        firstRole,
        firstDraw,
        afterKill,
        secondIndex,
        secondRole,
        secondDraw,
        previewPure:
          secondPreviewA !== null &&
          secondPreviewB !== null &&
          JSON.stringify(secondPreviewA.stream) ===
            JSON.stringify(secondPreviewB.stream),
        sameIndex: firstIndex === secondIndex,
        generationIncremented:
          firstDraw !== null &&
          secondDraw !== null &&
          secondDraw.generation === firstDraw.generation + 1,
      },
      order,
    };
  }, { seed: SEED, dt: DT });
});

/**
 * Locate a real draw inside the pure derived chain.
 *
 * `derived.states[i]` is the state after the (i+1)-th draw of a stream seeded
 * from (root, index, generation). A live entity that already consumed `k`
 * draws must therefore have `stateBefore === derived.states[k-1]`, its
 * `values` must equal `derived.values[k..k+n)`, and `stateAfter` must equal
 * `derived.states[k+n-1]`.
 *
 * The decisive case is `offset === 0`: the entity's stored state is nowhere in
 * the chain derived from its own (index, generation), which is exactly what
 * inheriting a dead occupant's stream looks like.
 */
function checkAgainstDerivedChain(draw) {
  if (!draw || !draw.derived) return { ok: false, reason: 'no draw' };
  const { derived, stateBefore, values, stateAfter } = draw;
  // GameRng.state lives in an Int32 field; normalise both sides to uint32.
  const before = stateBefore === null ? null : stateBefore >>> 0;
  const offset = before === null ? 0 : derived.states.indexOf(before) + 1;
  if (offset === 0) {
    return {
      ok: false,
      offset: 0,
      reason: 'stateBefore not found in the derived chain (inherited state?)',
      stateBefore: before,
    };
  }
  const expectedValues = derived.values.slice(offset, offset + values.length);
  const valuesMatch =
    expectedValues.length === values.length &&
    expectedValues.every((v, i) => v === values[i]);
  const expectedStateAfter = derived.states[offset + values.length - 1];
  const stateMatches = expectedStateAfter === (stateAfter >>> 0);
  return {
    ok: valuesMatch && stateMatches,
    offset,
    valuesMatch,
    stateMatches,
    expectedStateAfter,
    actualStateAfter: stateAfter >>> 0,
  };
}

const firstChain = checkAgainstDerivedChain(result.reuse.firstDraw);
const secondChain = checkAgainstDerivedChain(result.reuse.secondDraw);

/**
 * Direct "no inheritance" evidence: the new occupant's stored state must not
 * appear anywhere in the chain derived from the **dead** entity's identity.
 * If the pool handed the old `GameRng.state` to the new entity, this is where
 * it shows up. (Cross-generation seed aliasing would also show here.)
 */
const inheritedFromDead =
  result.reuse.firstDraw?.derived?.states.includes(
    result.reuse.secondDraw?.stateBefore >>> 0,
  ) === true;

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
  // Real runtime draws must differ across generations.
  JSON.stringify(result.reuse.firstDraw?.values) !==
    JSON.stringify(result.reuse.secondDraw?.values) &&
  // And each must sit on its own derived chain — this is what rules out
  // inheriting the dead entity's stream.
  firstChain.ok === true &&
  secondChain.ok === true &&
  // Direct evidence: the new occupant's state is nowhere in the dead
  // entity's derived chain.
  inheritedFromDead === false &&
  result.reuse.afterKill.exists === false &&
  result.reuse.secondRole.exists === true;

const checks = [
  {
    name: 'S1R-7 index reuse does not inherit the dead stream (real runtime draws)',
    ok: reuseOk,
    detail: { ...result.reuse, firstChain, secondChain, inheritedFromDead },
  },
  {
    name: 'S1R-7b preview function is a pure function of (root, index, generation)',
    ok: result.reuse.previewPure === true,
    detail: { previewPure: result.reuse.previewPure },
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
