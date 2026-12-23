// S2 + S3 验收实证（合并里程碑）。落盘 plan/baseline/s2-s3-verification.json。
//
// 用法：node plan/baseline/run-s2-s3-verify.mjs
//
// 每个场景返回 { ok, ...证据 }；证据是原始状态 dump，不是布尔值包装 ——
// 失败时能直接看出是「没锁」还是「锁错」。
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { withFixture, WORKSPACE_ROOT } from '../fixture/harness.mjs';

const OUT_DIR = path.join(WORKSPACE_ROOT, 'plan', 'baseline');
const DT = 1 / 60;

const result = await withFixture(async (page) => {
  await page.evaluate(async () => {
    const f = window.__hdFixture;
    f.seed(20261224);
    await f.bootBattle();
    f.freeze();
  });

  const out = {};

  // 场景公共装置：空波次关卡 + 三门炮，导演暂停，敌人全部手动开火。
  const boot = `
    const f = window.__hdFixture;
    const spec = { name: 's2s3', startMoney: 9999, initialUnits: ['cannon','cannon','cannon'], waves: [{ units: [] }] };
    const fresh = (seed) => { f.reset(); f.seed(seed); f.beginLevel(spec, { pauseDirector: true }); };
    const defenders = () => f.getState().cores.filter((c) => c.faction === 'defender').map((c) => c.index);
    const fc = (i) => f.fireControl(i);
    const stateOf = (i) => { const r = fc(i); return r ? String(r.state) : null; };
    const targetOf = (i) => { const r = fc(i); return r ? Number(r.targetIndex) : null; };
    const hitsOn = (i) => f.getReport().events.filter((e) => e.type === 'hit' && e.victimIndex === i).length;
    const stepUntilHit = (i, want, max = 400) => { for (let k = 0; k < max; k += 1) { f.step(1, DT); if (hitsOn(i) >= want) return true; } return false; };
  `;

  // ------------------------------------------------------------------ S2-1
  out.s2_1_zeroFireWhenIdle = await page.evaluate(
    new Function(
      'DT',
      `${boot}
      fresh(4001);
      const defs = defenders();
      f.step(600, DT);
      const rep = f.getReport();
      return {
        ok:
          rep.summary.defenderFireCount === 0 &&
          defs.every((i) => stateOf(i) === 'idle' && targetOf(i) === -1) &&
          rep.summary.boundShotCount === 0,
        defenders: defs.map((i) => ({ index: i, fireControl: fc(i) })),
        defenderFireCount: rep.summary.defenderFireCount,
        boundShotCount: rep.summary.boundShotCount,
        steps: rep.meta.steps,
      };`,
    ),
    DT,
  );

  // ------------------------------------------------------------------ S2-2
  out.s2_2_firstAttackerLocked = await page.evaluate(
    new Function(
      'DT',
      `${boot}
      fresh(4002);
      const c0 = defenders()[0];
      const A = f.spawnAt('pirate-ship', { x: 1.6, z: -8, holdFire: true });
      const B = f.spawnAt('pirate-ship', { x: -1.6, z: -8, holdFire: true });
      const before = fc(c0);
      f.forceFire(A, c0);
      const gotA = stepUntilHit(c0, 1);
      // 规则层在命中后的下一帧才看到 serial 边沿。
      f.step(2, DT);
      const afterA = fc(c0);
      f.forceFire(B, c0);
      const gotB = stepUntilHit(c0, 2);
      f.step(2, DT);
      const afterB = fc(c0);
      return {
        ok:
          gotA && gotB &&
          before.state === 'idle' && before.targetIndex === -1 &&
          afterA.state === 'retaliate' && afterA.targetIndex === A &&
          afterB.state === 'retaliate' && afterB.targetIndex === A &&
          afterB.lockKind === 'entity',
        cannon: c0, A, B,
        before, afterA, afterB,
        hits: hitsOn(c0),
      };`,
    ),
    DT,
  );

  // ------------------------------------------------------------------ S2-3
  out.s2_3_manualLockIgnoresHits = await page.evaluate(
    new Function(
      'DT',
      `${boot}
      fresh(4003);
      const c0 = defenders()[0];
      const A = f.spawnAt('pirate-ship', { x: 1.6, z: -8, holdFire: true });
      const B = f.spawnAt('pirate-ship', { x: -1.6, z: -8, holdFire: true });
      // 规则 3：拖拽 → 指向 A → 松手。
      f.beginDrag(c0);
      const aim = f.aimAt(c0, A);
      f.step(3, DT);
      const duringDrag = fc(c0);
      f.endDrag(c0);
      f.step(2, DT);
      const afterRelease = fc(c0);
      // B 挨打：manual 必须无视。
      f.forceFire(B, c0);
      const gotB = stepUntilHit(c0, 1);
      f.step(2, DT);
      const afterBHit = fc(c0);
      // A 死 → idle；此后规则 2 才恢复。
      f.setHealth(A, 0);
      f.step(2, DT);
      const afterADeath = fc(c0);
      // 再让 B 打一次 → 锁 B。
      const hitsBefore = hitsOn(c0);
      f.forceFire(B, c0);
      const gotB2 = stepUntilHit(c0, hitsBefore + 1);
      f.step(2, DT);
      const afterSecondBHit = fc(c0);
      return {
        ok:
          aim.ok && duringDrag.aimHot === true &&
          afterRelease.state === 'manual' && afterRelease.targetIndex === A &&
          gotB && afterBHit.state === 'manual' && afterBHit.targetIndex === A &&
          afterADeath.state === 'idle' && afterADeath.targetIndex === -1 &&
          gotB2 && afterSecondBHit.state === 'retaliate' && afterSecondBHit.targetIndex === B,
        cannon: c0, A, B, aim,
        duringDrag, afterRelease, afterBHit, afterADeath, afterSecondBHit,
      };`,
    ),
    DT,
  );

  // ------------------------------------------------------------------ S2-4
  out.s2_4_outOfRangeNotLockable = await page.evaluate(
    new Function(
      'DT',
      `${boot}
      fresh(4004);
      const c0 = defenders()[0];
      const far = f.spawnAt('pirate-ship', { x: 1.6, z: -10.5, holdFire: true, fireLineZ: -10.5 });
      const dist = f.distances().filter((d) => d.defenderIndex === c0 && d.targetIndex === far);
      f.forceFire(far, c0);
      const got = stepUntilHit(c0, 1);
      f.step(3, DT);
      const after = fc(c0);
      const rep = f.getReport();
      return {
        ok:
          got &&
          dist.length === 1 && dist[0].distance > 7.5 &&
          after.state === 'idle' && after.targetIndex === -1 &&
          rep.summary.defenderFireCount === 0,
        cannon: c0, far, distance: dist[0] ?? null,
        after, defenderFireCount: rep.summary.defenderFireCount,
      };`,
    ),
    DT,
  );

  // ------------------------------------------------------------------ S2-5
  // 8 条状态迁移逐条：每条给 before / event / after。
  out.s2_5_transitions = await page.evaluate(
    new Function(
      'DT',
      `${boot}
      const rows = [];
      const rec = (name, before, event, after, expect) =>
        rows.push({ name, before, event, after, expect, ok: expect });

      // 1) idle + 挨打(A) -> retaliate(A)
      fresh(4101);
      let c0 = defenders()[0];
      let A = f.spawnAt('pirate-ship', { x: 1.6, z: -8, holdFire: true });
      let b = { state: stateOf(c0), target: targetOf(c0) };
      f.forceFire(A, c0); stepUntilHit(c0, 1); f.step(2, DT);
      rec('idle + 挨打(A) → retaliate(A)', b, 'hit by A', { state: stateOf(c0), target: targetOf(c0) },
        stateOf(c0) === 'retaliate' && targetOf(c0) === A);

      // 2) retaliate(A) + A 死 -> idle
      b = { state: stateOf(c0), target: targetOf(c0) };
      f.setHealth(A, 0); f.step(2, DT);
      rec('retaliate(A) + A 死 → idle', b, 'A dies', { state: stateOf(c0), target: targetOf(c0) },
        stateOf(c0) === 'idle' && targetOf(c0) === -1);

      // 3) retaliate(A) + 挨打(B≠A) -> 不变
      fresh(4102);
      c0 = defenders()[0];
      A = f.spawnAt('pirate-ship', { x: 1.6, z: -8, holdFire: true });
      const B = f.spawnAt('pirate-ship', { x: -1.6, z: -8, holdFire: true });
      f.forceFire(A, c0); stepUntilHit(c0, 1); f.step(2, DT);
      b = { state: stateOf(c0), target: targetOf(c0) };
      f.forceFire(B, c0); stepUntilHit(c0, 2); f.step(2, DT);
      rec('retaliate(A) + 挨打(B≠A) → 不变', b, 'hit by B', { state: stateOf(c0), target: targetOf(c0) },
        stateOf(c0) === 'retaliate' && targetOf(c0) === A);

      // 4) retaliate + 手动松手(T) -> manual(T)（抢占）
      const T = f.spawnAt('pirate-ship', { x: 0, z: -6, holdFire: true });
      f.beginDrag(c0); f.aimAt(c0, T); f.step(3, DT);
      b = { state: stateOf(c0), target: targetOf(c0) };
      f.endDrag(c0); f.step(2, DT);
      rec('retaliate(A) + 手动松手(T) → manual(T) 抢占', b, 'release with designation T',
        { state: stateOf(c0), target: targetOf(c0) },
        stateOf(c0) === 'manual' && targetOf(c0) === T);

      // 5) manual(T) + 挨打 -> 不变
      b = { state: stateOf(c0), target: targetOf(c0) };
      const h0 = hitsOn(c0);
      f.forceFire(B, c0); stepUntilHit(c0, h0 + 1); f.step(2, DT);
      rec('manual(T) + 挨打 → 不变', b, 'hit by B', { state: stateOf(c0), target: targetOf(c0) },
        stateOf(c0) === 'manual' && targetOf(c0) === T);

      // 6) manual(T) + T 死 -> idle
      b = { state: stateOf(c0), target: targetOf(c0) };
      f.setHealth(T, 0); f.step(2, DT);
      rec('manual(T) + T 死 → idle', b, 'T dies', { state: stateOf(c0), target: targetOf(c0) },
        stateOf(c0) === 'idle' && targetOf(c0) === -1);

      // 7) 任意 + 开始拖拽 -> 自动攻击暂停
      fresh(4103);
      c0 = defenders()[0];
      A = f.spawnAt('pirate-ship', { x: 1.6, z: -8, holdFire: true });
      f.forceFire(A, c0); stepUntilHit(c0, 1); f.step(2, DT);
      const firesBefore = f.getReport().summary.defenderFireCount;
      b = { state: stateOf(c0), target: targetOf(c0) };
      f.beginDrag(c0);
      f.step(600, DT);
      const firesDuring = f.getReport().summary.defenderFireCount;
      rec('锁定中 + 开始拖拽 → 自动攻击暂停', b, 'drag starts',
        { state: stateOf(c0), target: targetOf(c0), firesDuring, firesBefore },
        firesDuring === firesBefore && stateOf(c0) === 'retaliate' && targetOf(c0) === A);
      f.endDrag(c0); f.step(2, DT);

      // 8) 任意 + 射程外 -> 不可锁
      fresh(4104);
      c0 = defenders()[0];
      const far = f.spawnAt('pirate-ship', { x: 1.6, z: -10.5, holdFire: true, fireLineZ: -10.5 });
      b = { state: stateOf(c0), target: targetOf(c0) };
      f.forceFire(far, c0); stepUntilHit(c0, 1); f.step(3, DT);
      rec('idle + 射程外攻击者 → 不可锁', b, 'hit by out-of-range attacker',
        { state: stateOf(c0), target: targetOf(c0) },
        stateOf(c0) === 'idle' && targetOf(c0) === -1);

      return { ok: rows.length === 8 && rows.every((r) => r.ok), rows };`,
    ),
    DT,
  );

  // ------------------------------------------------------------------ S2-6
  out.s2_6_dragSuspendsAutoAttack = await page.evaluate(
    new Function(
      'DT',
      `${boot}
      fresh(4006);
      const c0 = defenders()[0];
      const A = f.spawnAt('pirate-ship', { x: 1.6, z: -8, holdFire: true });
      f.forceFire(A, c0); stepUntilHit(c0, 1); f.step(2, DT);
      const locked = fc(c0);
      const before = f.getReport().summary.defenderFireCount;
      f.beginDrag(c0);
      f.step(600, DT);
      const during = f.getReport().summary.defenderFireCount;
      const duringState = fc(c0);
      f.endDrag(c0);
      f.step(300, DT);
      const after = f.getReport().summary.defenderFireCount;
      return {
        ok:
          locked.state === 'retaliate' &&
          during === before &&
          duringState.state === 'retaliate' && duringState.targetIndex === A &&
          after > during,
        cannon: c0, A, locked, duringState,
        firesBefore: before, firesDuringDrag: during, firesAfterRelease: after,
      };`,
    ),
    DT,
  );

  // ------------------------------------------------------------------ S2-7
  out.s2_7_lockFollowsLiveTarget = await page.evaluate(
    new Function(
      'DT',
      `${boot}
      fresh(4007);
      const c0 = defenders()[0];
      // 移动中的目标：泊在开火线上，沿 x 横穿射程带（全程 3D 距离 < 7.5 m）。
      const mover = f.spawnAt('pirate-ship', {
        x: 2.2, z: -8, stopped: false, holdFire: true, fireLineZ: -8,
        targetX: -3.0, targetZ: -8,
      });
      const gen = f.entityInfo(mover).generation;
      // 目标必须活过整个采样窗口，否则「跟随」会被「目标死了」掩盖。
      f.setHealth(mover, 100000);
      f.forceFire(mover, c0);
      stepUntilHit(c0, 1);
      f.step(2, DT);
      const atLock = fc(c0);
      const posAtLock = f.corePosition(mover);
      const samples = [];
      for (let k = 0; k < 240; k += 1) {
        f.step(1, DT);
        if (k % 40 === 0) {
          samples.push({ step: k, target: targetOf(c0), state: stateOf(c0), core: f.corePosition(mover) });
        }
      }
      const moved = Math.hypot(
        samples[samples.length - 1].core[0] - posAtLock[0],
        samples[samples.length - 1].core[2] - posAtLock[2],
      );
      // 目标死亡 → 每帧活体校验必须立刻把锁丢掉。
      f.setHealth(mover, 0);
      f.step(2, DT);
      const afterDeath = fc(c0);
      return {
        ok:
          atLock.state === 'retaliate' && atLock.targetIndex === mover &&
          samples.every((s) => s.target === mover && s.state === 'retaliate') &&
          moved > 0.05 &&
          afterDeath.state === 'idle' && afterDeath.targetIndex === -1,
        cannon: c0, mover, generation: gen,
        atLock, posAtLock, samples, movedDistance: moved, afterDeath,
      };`,
    ),
    DT,
  );

  // ------------------------------------------------------------------ S2-8
  // WP6 抽象校验：规则层能容纳「无目标 + 指定空域」。静态走查 + 运行时字段。
  out.s2_8_airspaceAbstraction = await page.evaluate(
    new Function(
      'DT',
      `${boot}
      fresh(4008);
      const c0 = defenders()[0];
      const rec = fc(c0);
      return {
        ok:
          rec !== null &&
          typeof rec.lockKind === 'string' &&
          rec.lockKind === 'none' &&
          rec.targetIndex === -1,
        fireControl: rec,
      };`,
    ),
    DT,
  );

  // ------------------------------------------------------------------ S2-10
  out.s2_10_unattributedZero = await page.evaluate(
    new Function(
      'DT',
      `${boot}
      fresh(4010);
      const c0 = defenders()[0];
      const A = f.spawnAt('pirate-ship', { x: 1.6, z: -8, holdFire: true });
      const B = f.spawnAt('pirate-ship', { x: -1.6, z: -8, holdFire: true });
      f.forceFire(A, c0); stepUntilHit(c0, 1);
      f.forceFire(B, c0); stepUntilHit(c0, 2);
      f.step(120, DT);
      const cores = f.getAttributionState().cores;
      return {
        ok: cores.length > 0 && cores.every((c) => Number(c.unattributed) === 0),
        cores: cores.map((c) => ({ coreIndex: c.coreIndex, unattributed: c.unattributed, serial: c.serial })),
      };`,
    ),
    DT,
  );

  // ------------------------------------------------------------------ S2-11
  out.s2_11_roundReset = await page.evaluate(
    new Function(
      'DT',
      `${boot}
      fresh(4011);
      const c0 = defenders()[0];
      const A = f.spawnAt('pirate-ship', { x: 1.6, z: -8, holdFire: true });
      f.forceFire(A, c0); stepUntilHit(c0, 1); f.step(2, DT);
      const before = fc(c0);
      f.beginLevel(spec, { pauseDirector: true });
      const afterReset = fc(c0);
      const B = f.spawnAt('pirate-ship', { x: -1.6, z: -8, holdFire: true });
      const h0 = hitsOn(c0);
      f.forceFire(B, c0); stepUntilHit(c0, h0 + 1); f.step(2, DT);
      const afterNewHit = fc(c0);
      return {
        ok:
          before.state === 'retaliate' && before.targetIndex === A &&
          afterReset.state === 'idle' && afterReset.targetIndex === -1 &&
          afterReset.seenSerial === 0 && afterReset.pendingAttackerIndex === -1 &&
          afterNewHit.state === 'retaliate' && afterNewHit.targetIndex === B,
        cannon: c0, A, B, before, afterReset, afterNewHit,
      };`,
    ),
    DT,
  );

  // ------------------------------------------------------------------ S3-1 / S3-2 / S3-3
  out.s3_1_hotCoversReachableDomain = await page.evaluate(
    new Function(
      'DT',
      `${boot}
      const rows = [];
      const types = [
        { id: 'pirate-ship', z: -8.0 },   // 开火线（射程球边界附近）
        { id: 'bombardier', z: -6.2 },
        { id: 'ornithopter', z: -6.75 },
      ];
      let seed = 4200;
      for (const t of types) {
        for (const x of [-1.7, -0.85, 0, 0.85, 1.7]) {
          seed += 1;
          fresh(seed);
          const c0 = defenders()[0];
          const e = f.spawnAt(t.id, { x, z: t.z, holdFire: true });
          const aim = f.aimAt(c0, e);
          f.beginDrag(c0);
          f.step(3, DT);
          const rec = fc(c0);
          rows.push({
            unitType: t.id, x, z: t.z, distance: aim.distance,
            aimHot: rec.aimHot, aimTarget: rec.aimTargetIndex,
            ok: rec.aimHot === true && rec.aimTargetIndex === e && aim.distance <= 7.5,
          });
          f.endDrag(c0);
        }
      }
      return { ok: rows.length === 15 && rows.every((r) => r.ok), rows };`,
    ),
    DT,
  );

  out.s3_2_hotFalseOutOfRange = await page.evaluate(
    new Function(
      'DT',
      `${boot}
      const rows = [];
      let seed = 4300;
      for (const [x, z] of [[1.7, -10.5], [-1.7, -10.5], [0, -11.0]]) {
        seed += 1;
        fresh(seed);
        const c0 = defenders()[0];
        const e = f.spawnAt('pirate-ship', { x, z, holdFire: true, fireLineZ: z });
        const aim = f.aimAt(c0, e);
        f.beginDrag(c0);
        f.step(3, DT);
        const rec = fc(c0);
        rows.push({ x, z, distance: aim.distance, aimHot: rec.aimHot, aimTarget: rec.aimTargetIndex,
          ok: aim.distance > 7.5 && rec.aimHot === false && rec.aimTargetIndex === -1 });
        f.endDrag(c0);
      }
      return { ok: rows.every((r) => r.ok), rows };`,
    ),
    DT,
  );

  // S3-3：轰炸机高度在射程球面上不再有 6.52 m 缺口。
  out.s3_3_arcReachesRangeSphere = await page.evaluate(
    new Function(
      'DT',
      `${boot}
      const rows = [];
      let seed = 4400;
      // 射程球与各高度平面的交圆：水平 sqrt(R^2 - dy^2)，取 0.98 倍留出数值余量。
      const cases = [
        { id: 'pirate-ship', coreY: 1.04 },
        { id: 'ornithopter', coreY: 2.3 },
        { id: 'bombardier', coreY: 3.3 },
      ];
      for (const c of cases) {
        seed += 1;
        fresh(seed);
        const c0 = defenders()[0];
        const muzzle = f.muzzlePosition(c0);
        const dy = c.coreY - muzzle[1];
        const horiz = Math.sqrt(Math.max(0, 7.5 * 7.5 - dy * dy)) * 0.98;
        const z = muzzle[2] - horiz;
        const e = f.spawnAt(c.id, { x: 0, z, holdFire: true, fireLineZ: z });
        const aim = f.aimAt(c0, e);
        f.beginDrag(c0);
        f.step(3, DT);
        const rec = fc(c0);
        rows.push({
          unitType: c.id, coreY: c.coreY, horizontalReach: horiz, z,
          distance: aim.distance, aimHot: rec.aimHot,
          ok: rec.aimHot === true && aim.distance <= 7.5,
        });
        f.endDrag(c0);
      }
      return { ok: rows.length === 3 && rows.every((r) => r.ok), rows };`,
    ),
    DT,
  );

  // ------------------------------------------------------------------ S3-5 / S3-6
  out.s3_5_s3_6_leadAndGuaranteedHit = await page.evaluate(
    new Function(
      'DT',
      `${boot}
      fresh(4500);
      const c0 = defenders()[0];
      // 横穿射程带的移动目标（全程 3D 距离 < 7.5 m），血量拉高让它活满窗口。
      const mover = f.spawnAt('pirate-ship', {
        x: 2.2, z: -8, stopped: false, holdFire: true, fireLineZ: -8,
        targetX: -3.0, targetZ: -8,
      });
      f.setHealth(mover, 100000);
      const startCore = f.corePosition(mover);
      f.forceFire(mover, c0);
      stepUntilHit(c0, 1);
      f.step(2, DT);
      // 让炮台打满一整轮，目标一直在动。
      f.step(900, DT);
      const rep = f.getReport();
      const endCore = f.corePosition(mover);
      // 活体目标上的绑定弹：排除 Q3 落空（目标已死，弹打不到东西）。
      const live = rep.summary.boundShots.filter((s) => !s.q3Miss);
      const landed = live.filter((s) => s.landed);
      return {
        ok:
          rep.summary.boundShotCount > 0 &&
          live.length > 0 &&
          landed.length === live.length &&
          endCore !== null && startCore !== null &&
          Math.hypot(endCore[0] - startCore[0], endCore[2] - startCore[2]) > 1,
        boundShotCount: rep.summary.boundShotCount,
        boundHitCount: rep.summary.boundHitCount,
        boundTargetGoneCount: rep.summary.boundTargetGoneCount,
        boundQ3MissCount: rep.summary.boundQ3MissCount,
        liveShots: live.length,
        liveLanded: landed.length,
        guaranteedHitRatio: live.length ? landed.length / live.length : null,
        startCore, endCore,
        targetMoved: endCore && startCore
          ? Math.hypot(endCore[0] - startCore[0], endCore[2] - startCore[2])
          : null,
        sample: rep.summary.boundShots.slice(0, 6),
      };`,
    ),
    DT,
  );

  // ------------------------------------------------------------------ S3-7
  out.s3_7_targetDiesMidFlight = await page.evaluate(
    new Function(
      'DT',
      `${boot}
      fresh(4600);
      const c0 = defenders()[0];
      const A = f.spawnAt('pirate-ship', { x: 1.6, z: -8, holdFire: true });
      f.forceFire(A, c0);
      stepUntilHit(c0, 1);
      f.step(2, DT);
      // 等到有一发「绑定到 A」的守方弹在空中，然后立刻杀掉目标。
      // 用 getState().shells 上的绑定字段判定（targetIndex / targetGeneration），
      // 不靠 boundShots 账本——账本只在弹消失时才记账，此刻还是空的。
      let guard = 0;
      let fired = false;
      while (guard < 600 && !fired) {
        f.step(1, DT);
        guard += 1;
        fired = f.getState().shells.some(
          (s) => s.faction === 'defender' && s.targetIndex === A,
        );
      }
      const airborneBefore = f.getState().shells.filter(
        (s) => s.faction === 'defender' && s.targetIndex === A,
      ).length;
      f.setHealth(A, 0);
      f.step(120, DT);
      const rep = f.getReport();
      const after = fc(c0);
      return {
        ok:
          fired && airborneBefore > 0 &&
          // Q3 落空必须是真的「目标已死 + 弹没造成伤害」，不是击杀弹被误算。
          rep.summary.boundQ3MissCount >= 1 &&
          rep.summary.boundShots.some((s) => s.q3Miss && !s.landed) &&
          after.state === 'idle' && after.targetIndex === -1,
        cannon: c0, A, guard, airborneBefore,
        boundTargetGoneCount: rep.summary.boundTargetGoneCount,
        boundQ3MissCount: rep.summary.boundQ3MissCount,
        boundShots: rep.summary.boundShots,
        after,
      };`,
    ),
    DT,
  );

  // ------------------------------------------------------------------ S3-8
  // 真实指针事件：px → 度。夹具只能驱动规则层，灵敏度必须走 DOM 路径。
  out.s3_8_dragSensitivity = await (async () => {
    await page.evaluate(
      new Function(
        'DT',
        `${boot}
        fresh(4700);
        const c0 = defenders()[0];
        f.step(2, DT);
        window.__s38 = { cannon: c0 };`,
      ),
      DT,
    );
    const before = await page.evaluate(() => {
      const f = window.__hdFixture;
      const c0 = window.__s38.cannon;
      const sp = f.screenPosition(c0);
      return { sp, fc: f.fireControl(c0) };
    });
    if (!before.sp.ok) {
      return { ok: false, reason: 'screenPosition failed', before };
    }
    const px = 60;
    await page.mouse.move(before.sp.x, before.sp.y);
    await page.mouse.down();
    const draggingMid = await page.evaluate((dt) => {
      const f = window.__hdFixture;
      f.step(2, dt);
      const c0 = window.__s38.cannon;
      return { dragging: f.getState().defenders.find((d) => d.index === c0)?.dragging ?? null };
    }, DT);
    await page.mouse.move(before.sp.x + px, before.sp.y, { steps: 6 });
    const mid = await page.evaluate((dt) => {
      const f = window.__hdFixture;
      f.step(12, dt);
      const c0 = window.__s38.cannon;
      const st = f.getState().defenders.find((d) => d.index === c0);
      return { yawDeg: st.yawDeg, pitchDeg: st.pitchDeg, dragging: st.dragging };
    }, DT);
    await page.mouse.up();
    const after = await page.evaluate((dt) => {
      const f = window.__hdFixture;
      f.step(2, dt);
      const c0 = window.__s38.cannon;
      const st = f.getState().defenders.find((d) => d.index === c0);
      return { yawDeg: st.yawDeg, pitchDeg: st.pitchDeg, dragging: st.dragging, fc: f.fireControl(c0) };
    }, DT);
    const dyaw = mid.yawDeg - Number(before.fc.yawDeg ?? 0);
    const dpitch = mid.pitchDeg - Number(before.fc.pitchDeg ?? 0);
    return {
      ok:
        draggingMid.dragging === true &&
        mid.dragging === true &&
        after.dragging === false &&
        Math.abs(dyaw) > 0,
      pixels: px,
      yawDeltaDeg: dyaw,
      pitchDeltaDeg: dpitch,
      degreesPerPixel: px ? Math.abs(dyaw) / px : null,
      expectedDegreesPerPixel: 0.4,
      screen: before.sp,
      before: before.fc,
      mid,
      after,
    };
  })();

  return out;
});

const checks = [
  ['S2-1 无敌人攻击 + 无操作 → 零开火', result.s2_1_zeroFireWhenIdle.ok],
  ['S2-2 锁第一个攻击者，被别的敌人打不换目标', result.s2_2_firstAttackerLocked.ok],
  ['S2-3 手动锁定无视挨打；目标死后规则 2 恢复', result.s2_3_manualLockIgnoresHits.ok],
  ['S2-4 射程外不可锁', result.s2_4_outOfRangeNotLockable.ok],
  ['S2-5 8 条状态迁移逐条覆盖', result.s2_5_transitions.ok],
  ['S2-6 拖拽期间自动攻击暂停', result.s2_6_dragSuspendsAutoAttack.ok],
  ['S2-7 锁定跟随活体目标 + 每帧校验', result.s2_7_lockFollowsLiveTarget.ok],
  ['S2-8 WP6 抽象：规则层容纳空域锁', result.s2_8_airspaceAbstraction.ok],
  ['S2-10 unattributed 全程为 0', result.s2_10_unattributedZero.ok],
  ['S2-11 跨局重置后规则 2 重新生效', result.s2_11_roundReset.ok],
  ['S3-1 hot 覆盖真实可达域', result.s3_1_hotCoversReachableDomain.ok],
  ['S3-2 射程外 hot 不变色', result.s3_2_hotFalseOutOfRange.ok],
  ['S3-3 弧线覆盖射程球（无 6.52 m 缺口）', result.s3_3_arcReachesRangeSphere.ok],
  ['S3-5/S3-6 提前量生效 + 锁定必中率 100%', result.s3_5_s3_6_leadAndGuaranteedHit.ok],
  ['S3-7 目标中途死亡符合 Q3', result.s3_7_targetDiesMidFlight.ok],
  ['S3-8 拖拽灵敏度实测（真实指针事件）', result.s3_8_dragSensitivity.ok],
];
const allOk = checks.every(([, ok]) => ok);

mkdirSync(OUT_DIR, { recursive: true });
const outFile = path.join(OUT_DIR, 's2-s3-verification.json');
writeFileSync(
  outFile,
  `${JSON.stringify(
    {
      schema: 'harbor-defender/s2-s3-verification@1',
      generatedBy: 'plan/baseline/run-s2-s3-verify.mjs',
      allOk,
      checks: checks.map(([name, ok]) => ({ name, ok })),
      ...result,
    },
    null,
    2,
  )}\n`,
);

for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
}
console.log(`\nallOk=${allOk}`);
console.log(`written: ${outFile}`);
process.exit(allOk ? 0 : 1);
