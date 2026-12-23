// S1 依赖的四个补充行为基线：S0 的 stock 基线只覆盖 pirate-ship / cannon，
// 激光与死光两条 directDamage 路径一次都没触发。S1 改动代码之前先录这四份。
//
//   bombardier  3 × bombardier 波（高度 3.3 m 弹道）
//   ornithopter 3 × ornithopter 波（高度 2.3 m、最快周期 1.2 s）
//   mixed       海盗船 + 轰炸机 + 扑翼机混合波（多 unitType 并存）
//   boss        spawnAt('boss_islewrath')：4 炮塔 + 激光 + 升起的 chief 六核，
//               覆盖激光（直接写血）与死光闪电 / 扫射（直接写血）
//
// 每份 JSON 结构与 plan/baseline/baseline.json 相同，可逐字段对比。
// 确定性：固定 dt=1/60、固定 seed、GameOver 即停（boss 场景暂停导演并治疗守方
// 以保住靶子，否则 4 炮塔 + 激光会在 chief 升起前打死全部 3 门炮）。
//
// 用法：node plan/baseline/run-s1-baselines.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { withFixture, WORKSPACE_ROOT } from '../fixture/harness.mjs';
import { verifyDeterminism } from './self-check.mjs';

const IS_CHILD = process.env.HD_BASELINE_CHILD === '1';

const DT = 1 / 60;
const OUT_DIR = process.env.HD_BASELINE_DIR
  ? path.resolve(process.env.HD_BASELINE_DIR)
  : path.join(WORKSPACE_ROOT, 'plan', 'baseline');

const SCENARIOS = [
  {
    id: 'bombardier',
    seed: 20261224,
    maxFrames: 3600,
    kind: 'wave',
    config: {
      level:
        'injected level — 1 wave [bombardier ×3], 3 cannons (stock systems, director running)',
      units: ['bombardier', 'bombardier', 'bombardier'],
      startMoney: 320,
    },
  },
  {
    id: 'ornithopter',
    seed: 20261225,
    maxFrames: 3600,
    kind: 'wave',
    config: {
      level:
        'injected level — 1 wave [ornithopter ×3], 3 cannons (stock systems, director running)',
      units: ['ornithopter', 'ornithopter', 'ornithopter'],
      startMoney: 320,
    },
  },
  {
    id: 'mixed',
    seed: 20261226,
    maxFrames: 4800,
    kind: 'wave',
    config: {
      level:
        'injected level — 1 wave [pirate-ship, bombardier, ornithopter ×2], 3 cannons (stock systems, director running)',
      units: [
        'pirate-ship',
        'bombardier',
        'ornithopter',
        'pirate-ship',
        'bombardier',
        'ornithopter',
      ],
      startMoney: 320,
    },
  },
  {
    id: 'boss',
    seed: 20261227,
    maxFrames: 1680,
    kind: 'boss',
    config: {
      level:
        "spawnAt('boss_islewrath') at (0, -7), director paused; 3 cannons healed to 100 each frame; kill all 5 turret parts after 480 frames to raise the chief; 28 s total",
      killTurretsAtFrame: 480,
      healDefenders: true,
      startMoney: 9999,
    },
  },
];

const results = await withFixture(async (page) => {
  await page.evaluate(async () => {
    const f = window.__hdFixture;
    // Deterministic mount-time cooldown rolls; the first scenario resets and
    // seeds again, so the boot roll only needs to be repeatable.
    f.seed(20261223);
    await f.bootBattle();
    f.freeze();
  });
  const out = {};
  for (const scenario of SCENARIOS) {
    out[scenario.id] = await page.evaluate((sc) => {
      const f = window.__hdFixture;
      const dt = 1 / 60;
      f.reset();
      // Re-seed the mount-time rolls too only on the very first scenario is
      // not needed: cannons already mounted; per-scenario seed drives gameplay.
      f.seed(sc.seed);

      let frames = 0;
      let gameOverAtFrame = null;
      if (sc.kind === 'wave') {
        f.beginLevel({
          name: `baseline-${sc.id}`,
          startMoney: sc.config.startMoney,
          initialUnits: ['cannon', 'cannon', 'cannon'],
          waves: [{ units: sc.config.units }],
        });
        for (let i = 0; i < sc.maxFrames; i += 1) {
          f.step(1, dt);
          frames += 1;
          if (f.directorState().gameOver) {
            gameOverAtFrame = frames;
            break;
          }
        }
      } else {
        f.beginLevel(
          {
            name: `baseline-${sc.id}`,
            startMoney: sc.config.startMoney,
            initialUnits: ['cannon', 'cannon', 'cannon'],
            waves: [{ units: [] }],
          },
          { pauseDirector: true },
        );
        const cannonIndices = f
          .getState()
          .cores.filter((c) => c.faction === 'defender')
          .map((c) => c.index);
        const bossIndex = f.spawnAt('boss_islewrath', { x: 0, z: -7 });
        let killedTurrets = false;
        for (let i = 0; i < sc.maxFrames; i += 1) {
          if (sc.config.healDefenders) {
            for (const idx of cannonIndices) {
              const info = f.entityInfo(idx);
              if (info.exists) f.setHealth(idx, 100);
            }
          }
          f.step(1, dt);
          frames += 1;
          if (sc.config.healDefenders) {
            for (const idx of cannonIndices) {
              const info = f.entityInfo(idx);
              if (info.exists) f.setHealth(idx, 100);
            }
          }
          if (
            !killedTurrets &&
            frames >= sc.config.killTurretsAtFrame &&
            bossIndex !== null
          ) {
            // Knock out every boss turret part (4 guns + laser) so the
            // phase-two chief mounts and starts its death light.
            const turretCores = f
              .getState()
              .cores.filter(
                (c) =>
                  c.faction === 'attacker' &&
                  c.unitType === 'islewrath-turret' &&
                  c.health !== null &&
                  !c.destroyed,
              );
            for (const core of turretCores) f.setHealth(core.index, 0);
            killedTurrets = true;
          }
        }
      }

      const report = f.getReport();
      return {
        config: { seed: sc.seed, dt, maxFrames: sc.maxFrames, ...sc.config },
        frames,
        gameOverAtFrame,
        director: f.directorState(),
        summary: report.summary,
        events: report.events,
        stateSequence: report.stateSequence,
        finalState: {
          time: report.finalState.time,
          steps: report.finalState.steps,
          defenders: report.finalState.defenders,
          units: report.finalState.units,
          cores: report.finalState.cores,
        },
      };
    }, scenario);
  }
  return out;
});

mkdirSync(OUT_DIR, { recursive: true });
for (const scenario of SCENARIOS) {
  const outFile = path.join(OUT_DIR, `baseline-${scenario.id}.json`);
  const payload = results[scenario.id];
  writeFileSync(
    outFile,
    `${JSON.stringify(
      {
        schema: 'harbor-defender/baseline@1',
        generatedBy: 'plan/baseline/run-s1-baselines.mjs',
        scenario: scenario.id,
        ...payload,
      },
      null,
      2,
    )}\n`,
  );
  const s = payload.summary;
  console.log(
    `${scenario.id.padEnd(12)} frames=${payload.frames} gameOver=${payload.gameOverAtFrame} ` +
      `fire=${s.defenderFireCount}/${s.attackerFireCount} hit=${s.hitCount} ` +
      `direct=${s.directDamageCount} dmgA=${s.damageToAttackers} dmgD=${s.damageToDefenders} ` +
      `deaths=${s.deaths.length} units=${JSON.stringify(s.fireByUnitType)}`,
  );
  console.log(`  written: ${outFile}`);
}
if (!IS_CHILD) {
  verifyDeterminism({
    scriptUrl: import.meta.url,
    outDir: OUT_DIR,
    fileNames: SCENARIOS.map((s) => `baseline-${s.id}.json`),
  });
}
process.exit(0);
