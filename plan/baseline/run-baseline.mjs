// S0-5 改造前行为基线：录「同一关卡」的敌我开火次数 / 伤害总量 / 死亡顺序。
//
// 关卡：stock beginLevel()（endless 种子波：3 × pirate-ship；3 门加农炮；
//       startMoney 320），完全走正式流程、不暂停导演、不注入关卡、
//       不指定泊位 —— 录的是改造前的真实自动战斗行为。
// 确定性：固定时间步 dt=1/60 s，播种 RNG seed=20261223，最多 60 s
//       （3600 帧），GameOver 即停。
// 用法：node plan/baseline/run-baseline.mjs
// 复跑：两次运行输出同一份 baseline.json（字节一致）即证明可复现。
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { withFixture, WORKSPACE_ROOT } from '../fixture/harness.mjs';
import { verifyDeterminism } from './self-check.mjs';

const IS_CHILD = process.env.HD_BASELINE_CHILD === '1';

const CONFIG = {
  seed: 20261223,
  dt: 1 / 60,
  maxFrames: 3600,
  level: 'stock beginLevel() — endless seed wave [pirate-ship ×3], 3 cannons',
};

const OUT_DIR = process.env.HD_BASELINE_DIR
  ? path.resolve(process.env.HD_BASELINE_DIR)
  : path.join(WORKSPACE_ROOT, 'plan', 'baseline');

const result = await withFixture(async (page) => {
  return page.evaluate((cfg) => {
    const f = window.__hdFixture;
    return (async () => {
      // Seed before battle setup: CannonFireSystem rolls each cannon's first
      // cooldown when the unit mounts, so the mount roll must be deterministic
      // too. Re-seed after setup to isolate the gameplay RNG stream.
      f.seed(cfg.seed);
      await f.bootBattle();
      f.freeze();
      f.reset();
      f.seed(cfg.seed);
      f.beginLevel(); // stock path, untouched
      let frames = 0;
      let overAtStep = null;
      for (let i = 0; i < cfg.maxFrames; i += 1) {
        f.step(1, cfg.dt);
        frames += 1;
        if (f.directorState().gameOver) {
          overAtStep = frames;
          break;
        }
      }
      const report = f.getReport();
      return {
        config: cfg,
        frames,
        gameOverAtFrame: overAtStep,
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
    })();
  }, CONFIG);
});

mkdirSync(OUT_DIR, { recursive: true });
const outFile = path.join(OUT_DIR, 'baseline.json');
writeFileSync(
  outFile,
  `${JSON.stringify(
    {
      schema: 'harbor-defender/baseline@1',
      generatedBy: 'plan/baseline/run-baseline.mjs',
      ...result,
    },
    null,
    2,
  )}\n`,
);

console.log('baseline (pre-refactor, stock endless seed wave)');
console.log(
  JSON.stringify(
    {
      config: result.config,
      frames: result.frames,
      gameOverAtFrame: result.gameOverAtFrame,
      director: result.director,
      summary: result.summary,
    },
    null,
    2,
  ),
);
console.log(`\nwritten: ${outFile}`);
if (!IS_CHILD) {
  verifyDeterminism({
    scriptUrl: import.meta.url,
    outDir: OUT_DIR,
    fileNames: ['baseline.json'],
  });
}
process.exit(0);
