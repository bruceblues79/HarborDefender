// S0-1 / S0-2 / S0-3 验收场景驱动。跑通后把可复查的 JSON 落盘到
// plan/baseline/s0-scenarios.json。
//
// 用法：node plan/fixture/run-s0-scenarios.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { withFixture, WORKSPACE_ROOT } from './harness.mjs';

const OUT_DIR = path.join(WORKSPACE_ROOT, 'plan', 'baseline');

const result = await withFixture(async (page) => {
  await page.evaluate(async () => {
    const f = window.__hdFixture;
    // Deterministic mount-time cooldown rolls (CannonFireSystem rolls on
    // mount), then the per-scenario seeds below drive the gameplay stream.
    f.seed(1000);
    await f.bootBattle();
    f.freeze();
  });

  // ------------------------------------------------------------ S0-1
  // 两敌人先后命中同一炮台：两次 hit 事件、同一 victim、attacker 各自可辨。
  const s01 = await page.evaluate(() => {
    const f = window.__hdFixture;
    const spec = {
      name: 'fixture-s0-1',
      startMoney: 9999,
      initialUnits: ['cannon', 'cannon', 'cannon'],
      waves: [{ units: [] }],
    };
    f.reset();
    f.seed(1001);
    f.beginLevel(spec, { pauseDirector: true });
    const before = f.getState();
    const cannon0 = before.defenders[0].index;

    // 两个海盗船泊位在开火线内（z = SHIP_STOP_Z_MIN = -8.0），先扣住开火。
    const a = f.spawnAt('pirate-ship', { x: 1.6, z: -8.0, holdFire: true });
    const b = f.spawnAt('pirate-ship', { x: -1.6, z: -8.0, holdFire: true });
    const spawnInfo = {
      a: { index: a, generation: f.entityInfo(a).generation },
      b: { index: b, generation: f.entityInfo(b).generation },
      cannon0,
    };

    const fireA = f.forceFire(a, cannon0);
    let hitA = null;
    let stepsA = 0;
    for (let i = 0; i < 300 && !hitA; i += 1) {
      f.step(1);
      stepsA += 1;
      const hits = f
        .getReport()
        .events.filter((e) => e.type === 'hit' && e.victimIndex === cannon0);
      if (hits.length >= 1) hitA = hits[0];
    }

    const fireB = f.forceFire(b, cannon0);
    let hitB = null;
    let stepsB = 0;
    for (let i = 0; i < 300 && !hitB; i += 1) {
      f.step(1);
      stepsB += 1;
      const hits = f
        .getReport()
        .events.filter((e) => e.type === 'hit' && e.victimIndex === cannon0);
      if (hits.length >= 2) hitB = hits[1];
    }

    const report = f.getReport();
    const hitsOnCannon = report.events.filter(
      (e) => e.type === 'hit' && e.victimIndex === cannon0,
    );
    const firesFromA = report.events.filter(
      (e) => e.type === 'fire' && e.attackerIndex === a,
    );
    const firesFromB = report.events.filter(
      (e) => e.type === 'fire' && e.attackerIndex === b,
    );
    return {
      ok:
        Boolean(hitA) &&
        Boolean(hitB) &&
        hitA.attackerIndex === a &&
        hitB.attackerIndex === b &&
        hitA.victimIndex === hitB.victimIndex &&
        hitA.attackerIndex !== hitB.attackerIndex,
      spawnInfo,
      fireA,
      fireB,
      stepsToFirstHit: stepsA,
      stepsToSecondHit: stepsB,
      hitsOnCannon,
      firesFromA,
      firesFromB,
      cannonHealthAfter: f
        .getState()
        .defenders.find((d) => d.index === cannon0)?.health,
    };
  });

  // ------------------------------------------------------------ S0-2
  // 目标在 > 7.5 m：泊位可指定，dump 三门炮口到目标 hit_core 的距离。
  const s02 = await page.evaluate(() => {
    const f = window.__hdFixture;
    f.reset();
    f.seed(1002);
    f.beginLevel(
      {
        name: 'fixture-s0-2',
        startMoney: 9999,
        initialUnits: ['cannon', 'cannon', 'cannon'],
        waves: [{ units: [] }],
      },
      { pauseDirector: true },
    );
    // 指定泊位 (5, -9)：离三门炮口均 > 7.5 m；fireLineZ 覆写为 -9 以便它
    // 仍处在「可以开火」的合法状态（后续 V4 可直接复用）。
    const target = f.spawnAt('pirate-ship', {
      x: 5,
      z: -9,
      holdFire: true,
      fireLineZ: -9,
    });
    const distances = f.distances();
    const targetInfo = f.getState().units.find((u) => u.index === target);
    const minDistance = Math.min(
      ...distances.map((d) => (d.distance === null ? Infinity : d.distance)),
    );
    return {
      ok: Boolean(target) && distances.length >= 3 && minDistance > 7.5,
      targetIndex: target,
      targetPosition: targetInfo?.position,
      fireLineZ: -9,
      distances,
      minDistance,
    };
  });

  // ------------------------------------------------------------ S0-3
  // 击杀后立刻刷同类型新单位：dump 旧/新实体 index 与 generation。
  const s03 = await page.evaluate(() => {
    const f = window.__hdFixture;
    f.reset();
    f.seed(1003);
    f.beginLevel(
      {
        name: 'fixture-s0-3',
        startMoney: 9999,
        initialUnits: ['cannon', 'cannon', 'cannon'],
        waves: [{ units: [] }],
      },
      { pauseDirector: true },
    );
    const oldIndex = f.spawnAt('pirate-ship', {
      x: 1.6,
      z: -8,
      holdFire: true,
    });
    const oldBefore = f.entityInfo(oldIndex);
    f.setHealth(oldIndex, 0);
    f.step(1); // ShellHitSystem 的死亡清扫在同一帧杀掉并 dispose
    const oldAfter = f.entityInfo(oldIndex);
    // 立刻刷同类型新单位（同一帧之后立刻 spawn）
    const newIndex = f.spawnAt('pirate-ship', {
      x: -1.6,
      z: -8,
      holdFire: true,
    });
    const newInfo = f.entityInfo(newIndex);
    const report = f.getReport();
    const spawns = report.events.filter((e) => e.type === 'spawn');
    const death = report.events.find(
      (e) => e.type === 'death' && e.entityIndex === oldIndex,
    );
    return {
      ok: Boolean(death) && Boolean(newIndex),
      oldIndex,
      newIndex,
      indexReused: oldIndex === newIndex,
      oldBefore,
      oldAfter,
      newInfo,
      spawns,
      death,
      deaths: report.summary.deaths,
    };
  });

  return { s01, s02, s03 };
});

mkdirSync(OUT_DIR, { recursive: true });
const outFile = path.join(OUT_DIR, 's0-scenarios.json');
writeFileSync(
  outFile,
  `${JSON.stringify(
    {
      generatedBy: 'plan/fixture/run-s0-scenarios.mjs',
      ...result,
    },
    null,
    2,
  )}\n`,
);

const line = (name, ok) => `${ok ? 'PASS' : 'FAIL'}  ${name}`;
console.log(line('S0-1 两敌人先后命中同一炮台', result.s01.ok));
console.log(
  JSON.stringify(
    {
      cannon0: result.s01.spawnInfo.cannon0,
      a: result.s01.spawnInfo.a,
      b: result.s01.spawnInfo.b,
      hits: result.s01.hitsOnCannon.map((h) => ({
        step: h.step,
        attackerIndex: h.attackerIndex,
        shellIndex: h.shellIndex,
        victimIndex: h.victimIndex,
        damage: h.damage,
        victimHealthAfter: h.victimHealthAfter,
      })),
    },
    null,
    2,
  ),
);
console.log(line('S0-2 目标在 > 7.5 m', result.s02.ok));
console.log(
  JSON.stringify(
    {
      targetIndex: result.s02.targetIndex,
      targetPosition: result.s02.targetPosition,
      minDistance: result.s02.minDistance,
      distances: result.s02.distances,
    },
    null,
    2,
  ),
);
console.log(line('S0-3 击杀后立刻刷同类型新单位', result.s03.ok));
console.log(
  JSON.stringify(
    {
      oldIndex: result.s03.oldIndex,
      newIndex: result.s03.newIndex,
      indexReused: result.s03.indexReused,
      oldBefore: result.s03.oldBefore,
      oldAfter: result.s03.oldAfter,
      newInfo: result.s03.newInfo,
      death: result.s03.death,
    },
    null,
    2,
  ),
);
console.log(`\nwritten: ${outFile}`);
process.exit(result.s01.ok && result.s02.ok && result.s03.ok ? 0 : 1);
