// S1 验收实证：S1-2（三条路径 attacker）、S1-3（V8 死亡唯一真相）、
// S1-4（V9 index 复用不错锁）、S1-5（池化壳无脏字段）。
// 落盘 plan/baseline/s1-verification.json，可反复运行。
//
// 用法：node plan/baseline/run-s1-verify.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { withFixture, WORKSPACE_ROOT } from '../fixture/harness.mjs';

const OUT_DIR = path.join(WORKSPACE_ROOT, 'plan', 'baseline');
const DT = 1 / 60;

const result = await withFixture(async (page) => {
  await page.evaluate(async () => {
    const f = window.__hdFixture;
    f.seed(20261223);
    await f.bootBattle();
    f.freeze();
  });

  const out = {};

  // ---------------------------------------------------------------- S1-2 shell
  out.shellAttribution = await page.evaluate((dt) => {
    const f = window.__hdFixture;
    const spec = {
      name: 's1-shell',
      startMoney: 9999,
      initialUnits: ['cannon', 'cannon', 'cannon'],
      waves: [{ units: [] }],
    };
    f.reset();
    f.seed(3001);
    f.beginLevel(spec, { pauseDirector: true });
    const cannon0 = f.getState().cores.find((c) => c.faction === 'defender').index;
    const pirate = f.spawnAt('pirate-ship', { x: 1.6, z: -8, holdFire: true });
    const pirateGen = f.entityInfo(pirate).generation;
    const ff = f.forceFire(pirate, cannon0);
    f.step(1, dt);
    const inflight = f.getAttributionState().shells.find(
      (s) => s.airborne && s.shooterIndex === pirate,
    );
    let hit = null;
    let attr = null;
    for (let i = 0; i < 300; i += 1) {
      f.step(1, dt);
      const rep = f.getReport();
      hit = rep.events.find((e) => e.type === 'hit' && e.victimIndex === cannon0);
      if (hit) {
        attr = f.getAttributionState().cores.find((c) => c.coreIndex === cannon0);
        break;
      }
    }
    return {
      ok:
        Boolean(inflight) &&
        inflight.shooterIndex === pirate &&
        inflight.shooterGeneration === pirateGen &&
        Boolean(hit) &&
        Boolean(attr) &&
        attr.source === 'shell' &&
        attr.attackerIndex === pirate &&
        attr.attackerGeneration === pirateGen &&
        attr.resolved?.unitType === 'pirate-ship' &&
        attr.serial === 1,
      forceFire: ff,
      pirate: { index: pirate, generation: pirateGen },
      inflightShell: inflight,
      hit: hit
        ? {
            step: hit.step,
            attackerIndex: hit.attackerIndex,
            shellIndex: hit.shellIndex,
            victimIndex: hit.victimIndex,
            damage: hit.damage,
          }
        : null,
      attributionAfterHit: attr,
    };
  }, DT);

  // ---------------------------------------------------------------- S1-3 shell kill
  out.shellKill = await page.evaluate((dt) => {
    const f = window.__hdFixture;
    const spec = {
      name: 's1-shell-kill',
      startMoney: 9999,
      initialUnits: ['cannon', 'cannon', 'cannon'],
      waves: [{ units: [] }],
    };
    f.reset();
    f.seed(3002);
    f.beginLevel(spec, { pauseDirector: true });
    const cannon0 = f.getState().cores.find((c) => c.faction === 'defender').index;
    f.setHealth(cannon0, 9);
    const pirate = f.spawnAt('pirate-ship', { x: 1.6, z: -8, holdFire: true });
    const pirateGen = f.entityInfo(pirate).generation;
    f.forceFire(pirate, cannon0);
    let death = null;
    for (let i = 0; i < 300; i += 1) {
      f.step(1, dt);
      const deaths = f.getReport().events.filter((e) => e.type === 'death');
      death = deaths.find((e) => e.entityIndex === cannon0);
      if (death) break;
    }
    const report = f.getReport();
    const deaths = report.events.filter((e) => e.type === 'death');
    const damageEvents = report.events.filter(
      (e) => (e.type === 'hit' || e.type === 'damage') && e.victimIndex === cannon0,
    );
    const attr = f.getAttributionState().cores.find((c) => c.coreIndex === cannon0);
    const state = f.getState();
    const ghosts = state.cores.filter(
      (c) => c.health !== null && c.health <= 0 && !c.destroyed,
    );
    return {
      ok:
        Boolean(death) &&
        deaths.filter((d) => d.entityIndex === cannon0).length === 1 &&
        damageEvents.length === 1 &&
        damageEvents[0].step === death.step &&
        attr?.source === 'shell' &&
        attr?.attackerIndex === pirate &&
        attr?.attackerGeneration === pirateGen &&
        attr?.resolved?.unitType === 'pirate-ship' &&
        ghosts.length === 0 &&
        state.cores.find((c) => c.index === cannon0)?.destroyed === true,
      victim: cannon0,
      death,
      deaths,
      damageEvents: damageEvents.map((e) => ({
        type: e.type,
        step: e.step,
        damage: e.damage,
        victimHealthAfter: e.victimHealthAfter,
      })),
      attributionAfterKill: attr,
      finalVictim: state.cores.find((c) => c.index === cannon0),
      zeroHpGhosts: ghosts,
    };
  }, DT);

  // ---------------------------------------------------------------- S1-2 laser
  out.laserAttribution = await page.evaluate((dt) => {
    const f = window.__hdFixture;
    const spec = {
      name: 's1-laser',
      startMoney: 9999,
      initialUnits: ['cannon', 'cannon', 'cannon'],
      waves: [{ units: [] }],
    };
    f.reset();
    f.seed(3003);
    f.beginLevel(spec, { pauseDirector: true });
    f.spawnAt('boss_islewrath', { x: 0, z: -7 });
    const turretCores = f
      .getState()
      .cores.filter(
        (c) => c.faction === 'attacker' && c.unitType === 'islewrath-turret',
      );
    const roles = turretCores.map((c) => ({ core: c.index, ...f.entityRole(c.index) }));
    const laser = roles.find((r) => r.hasLaserCycle);
    const guns = roles.filter((r) => r.hasGunCycle);
    for (const gun of guns) f.setHealth(gun.core, 0);
    f.step(1, dt); // death sweep disposes the 4 gun parts
    let laserFire = null;
    let laserDamage = null;
    let attr = null;
    let attrStep = null;
    for (let i = 0; i < 900; i += 1) {
      f.step(1, dt);
      const rep = f.getReport();
      if (!laserFire) {
        laserFire =
          rep.events.find(
            (e) => e.type === 'fire' && e.attackerIndex === laser.core,
          ) ?? null;
      }
      const as = f.getAttributionState();
      const hit = as.cores.find(
        (c) => c.coreFaction === 'defender' && c.source === 'laser' && c.serial > 0,
      );
      if (hit) {
        attr = hit;
        attrStep = i + 2;
        laserDamage = rep.events.find(
          (e) =>
            (e.type === 'hit' || e.type === 'damage') &&
            e.victimIndex === hit.coreIndex,
        );
        break;
      }
    }
    return {
      ok:
        Boolean(laser) &&
        Boolean(laserFire) &&
        laserFire.shellIndex === null &&
        Boolean(attr) &&
        attr.attackerIndex === laser.core &&
        attr.attackerGeneration === laser.generation &&
        attr.resolved?.unitType === 'islewrath-turret' &&
        attr.resolved?.index === laser.core,
      laserEntity: { index: laser?.core, generation: laser?.generation },
      gunEntitiesKilled: guns.map((g) => ({ index: g.core, generation: g.generation })),
      laserFire: laserFire
        ? {
            step: laserFire.step,
            attackerIndex: laserFire.attackerIndex,
            attackerUnitType: laserFire.attackerUnitType,
            shellIndex: laserFire.shellIndex,
          }
        : null,
      attribution: attr,
      capturedAtStep: attrStep,
      damageEvent: laserDamage
        ? {
            step: laserDamage.step,
            victimIndex: laserDamage.victimIndex,
            victimHealthAfter: laserDamage.victimHealthAfter,
            damage: laserDamage.damage,
          }
        : null,
    };
  }, DT);

  // ---------------------------------------------------------------- S1-3 laser kill
  out.laserKill = await page.evaluate((dt) => {
    const f = window.__hdFixture;
    const spec = {
      name: 's1-laser-kill',
      startMoney: 9999,
      initialUnits: ['cannon', 'cannon', 'cannon'],
      waves: [{ units: [] }],
    };
    f.reset();
    f.seed(3004);
    f.beginLevel(spec, { pauseDirector: true });
    const defenders = f
      .getState()
      .cores.filter((c) => c.faction === 'defender')
      .map((c) => c.index);
    f.spawnAt('boss_islewrath', { x: 0, z: -7 });
    const turretCores = f
      .getState()
      .cores.filter(
        (c) => c.faction === 'attacker' && c.unitType === 'islewrath-turret',
      );
    const roles = turretCores.map((c) => ({ core: c.index, ...f.entityRole(c.index) }));
    const laser = roles.find((r) => r.hasLaserCycle);
    for (const gun of roles.filter((r) => r.hasGunCycle)) {
      f.setHealth(gun.core, 0);
    }
    f.step(1, dt); // guns disposed; laser remains
    // 48% of 100 max = 48 damage: 30 hp is lethal when the laser lands.
    for (const index of defenders) f.setHealth(index, 30);
    let death = null;
    for (let i = 0; i < 1200; i += 1) {
      f.step(1, dt);
      const deaths = f.getReport().events.filter((e) => e.type === 'death');
      death = deaths.find((d) => defenders.includes(d.entityIndex)) ?? null;
      if (death) break;
    }
    const report = f.getReport();
    const deaths = report.events.filter((e) => e.type === 'death');
    const damageEvents = report.events.filter(
      (e) =>
        (e.type === 'hit' || e.type === 'damage') &&
        death &&
        e.victimIndex === death.entityIndex,
    );
    const as = f.getAttributionState();
    const attr = death
      ? as.cores.find((c) => c.coreIndex === death.entityIndex)
      : null;
    const state = f.getState();
    const ghosts = state.cores.filter(
      (c) => c.health !== null && c.health <= 0 && !c.destroyed,
    );
    return {
      ok:
        Boolean(death) &&
        deaths.filter((d) => d.entityIndex === death.entityIndex).length === 1 &&
        damageEvents.length === 1 &&
        damageEvents[0].step === death.step &&
        attr?.source === 'laser' &&
        attr?.attackerIndex === laser.core &&
        attr?.attackerGeneration === laser.generation &&
        attr?.resolved?.unitType === 'islewrath-turret' &&
        ghosts.length === 0 &&
        state.cores.find((c) => c.index === death.entityIndex)?.destroyed === true,
      laserEntity: { index: laser.core, generation: laser.generation },
      victim: death?.entityIndex ?? null,
      death,
      deaths,
      damageEvents: damageEvents.map((e) => ({
        type: e.type,
        step: e.step,
        damage: e.damage,
        victimHealthAfter: e.victimHealthAfter,
      })),
      attributionAfterKill: attr,
      finalVictim: death ? state.cores.find((c) => c.index === death.entityIndex) : null,
      zeroHpGhosts: ghosts,
    };
  }, DT);

  // ---------------------------------------------------------------- S1-2 death light (lightning + sweep)
  out.deathLightAttribution = await page.evaluate((dt) => {
    const f = window.__hdFixture;
    const spec = {
      name: 's1-death-light',
      startMoney: 9999,
      initialUnits: ['cannon', 'cannon', 'cannon'],
      waves: [{ units: [] }],
    };
    f.reset();
    f.seed(3005);
    f.beginLevel(spec, { pauseDirector: true });
    f.spawnAt('boss_islewrath', { x: 0, z: -7 });
    const turretCores = f
      .getState()
      .cores.filter(
        (c) => c.faction === 'attacker' && c.unitType === 'islewrath-turret',
      );
    for (const c of turretCores) f.setHealth(c.index, 0);
    f.step(1, dt); // death sweep disposes all 5 turret parts
    const defenders = f
      .getState()
      .cores.filter((c) => c.faction === 'defender')
      .map((c) => c.index);
    // Attribution components persist on the persistent defender cores across
    // scenario resets: baseline the serials instead of assuming zero, else
    // a stale write from an earlier scenario reads as a fresh hit.
    const startAttr = f.getAttributionState().cores;
    const prevSerial = new Map(
      defenders.map((i) => [
        i,
        Number(startAttr.find((c) => c.coreIndex === i)?.serial ?? 0),
      ]),
    );
    const events = [];
    let chief = null;
    let lightning = null;
    let sweep = null;
    for (let frame = 0; frame < 1700; frame += 1) {
      // Keep the defenders alive so every beat has a target; heal BEFORE the
      // step so the post-step health delta is exactly this frame's damage.
      for (const index of defenders) {
        if (f.entityInfo(index).exists) f.setHealth(index, 100);
      }
      f.step(1, dt);
      const as = f.getAttributionState();
      const chiefCore = as.cores.find((c) => c.coreUnitType === 'islewrath-chief');
      if (chiefCore) {
        chief = { index: chiefCore.coreIndex, generation: chiefCore.coreGeneration };
      }
      for (const core of as.cores) {
        if (core.coreFaction !== 'defender') continue;
        const prev = prevSerial.get(core.coreIndex) ?? 0;
        if (core.serial <= prev) continue;
        prevSerial.set(core.coreIndex, core.serial);
        const damage = 100 - Number(core.coreHealth);
        const entry = {
          frame: frame + 2,
          stepFrame: frame + 2,
          coreIndex: core.coreIndex,
          damage,
          serial: core.serial,
          source: core.source,
          attackerIndex: core.attackerIndex,
          attackerGeneration: core.attackerGeneration,
          resolved: core.resolved,
        };
        events.push(entry);
        if (damage === 60 && !lightning) lightning = entry;
        if (damage === 40 && !sweep) sweep = entry;
      }
      if (lightning && sweep) break;
    }
    const chiefIndex = chief?.index ?? null;
    const chiefOk = (e) =>
      Boolean(e) &&
      e.source === 'death-light' &&
      e.attackerIndex === chiefIndex &&
      e.attackerGeneration === chief?.generation &&
      e.resolved?.unitType === 'islewrath-chief' &&
      e.resolved?.index === chiefIndex;
    return {
      ok:
        Boolean(chief) &&
        chiefOk(lightning) &&
        chiefOk(sweep) &&
        events.every(
          (e) =>
            e.source === 'death-light' && e.attackerIndex === chiefIndex,
        ),
      chief,
      lightning,
      sweep,
      allDeathLightHits: events,
    };
  }, DT);

  // ---------------------------------------------------------------- S1-3 death light kill
  out.deathLightKill = await page.evaluate((dt) => {
    const f = window.__hdFixture;
    const spec = {
      name: 's1-death-light-kill',
      startMoney: 9999,
      initialUnits: ['cannon', 'cannon', 'cannon'],
      waves: [{ units: [] }],
    };
    f.reset();
    f.seed(3006);
    f.beginLevel(spec, { pauseDirector: true });
    f.spawnAt('boss_islewrath', { x: 0, z: -7 });
    const turretCores = f
      .getState()
      .cores.filter(
        (c) => c.faction === 'attacker' && c.unitType === 'islewrath-turret',
      );
    for (const c of turretCores) f.setHealth(c.index, 0);
    f.step(1, dt);
    const defenders = f
      .getState()
      .cores.filter((c) => c.faction === 'defender')
      .map((c) => c.index);
    // 60% of 100 max = 60 lightning damage: 50 hp is lethal on the first bolt.
    for (const index of defenders) f.setHealth(index, 50);
    let death = null;
    for (let i = 0; i < 600; i += 1) {
      f.step(1, dt);
      const deaths = f.getReport().events.filter((e) => e.type === 'death');
      death = deaths.find((d) => defenders.includes(d.entityIndex)) ?? null;
      if (death) break;
    }
    const report = f.getReport();
    const deaths = report.events.filter((e) => e.type === 'death');
    const damageEvents = report.events.filter(
      (e) =>
        (e.type === 'hit' || e.type === 'damage') &&
        death &&
        e.victimIndex === death.entityIndex,
    );
    const as = f.getAttributionState();
    const attr = death
      ? as.cores.find((c) => c.coreIndex === death.entityIndex)
      : null;
    const chiefCore = as.cores.find((c) => c.coreUnitType === 'islewrath-chief');
    const state = f.getState();
    const ghosts = state.cores.filter(
      (c) => c.health !== null && c.health <= 0 && !c.destroyed,
    );
    return {
      ok:
        Boolean(death) &&
        deaths.filter((d) => d.entityIndex === death.entityIndex).length === 1 &&
        damageEvents.length === 1 &&
        damageEvents[0].step === death.step &&
        attr?.source === 'death-light' &&
        attr?.attackerIndex === chiefCore?.coreIndex &&
        attr?.attackerGeneration === chiefCore?.coreGeneration &&
        attr?.resolved?.unitType === 'islewrath-chief' &&
        ghosts.length === 0 &&
        state.cores.find((c) => c.index === death.entityIndex)?.destroyed === true,
      chief: chiefCore
        ? { index: chiefCore.coreIndex, generation: chiefCore.coreGeneration }
        : null,
      victim: death?.entityIndex ?? null,
      death,
      deaths,
      damageEvents: damageEvents.map((e) => ({
        type: e.type,
        step: e.step,
        damage: e.damage,
        victimHealthAfter: e.victimHealthAfter,
      })),
      attributionAfterKill: attr,
      finalVictim: death ? state.cores.find((c) => c.index === death.entityIndex) : null,
      zeroHpGhosts: ghosts,
    };
  }, DT);

  // ---------------------------------------------------------------- S1-4 index reuse
  out.indexReuse = await page.evaluate((dt) => {
    const f = window.__hdFixture;
    const spec = {
      name: 's1-reuse',
      startMoney: 9999,
      initialUnits: ['cannon', 'cannon', 'cannon'],
      waves: [{ units: [] }],
    };
    f.reset();
    f.seed(3007);
    f.beginLevel(spec, { pauseDirector: true });
    const cannon0 = f.getState().cores.find((c) => c.faction === 'defender').index;
    const oldPirate = f.spawnAt('pirate-ship', { x: 1.6, z: -8, holdFire: true });
    const oldGen = f.entityInfo(oldPirate).generation;
    f.forceFire(oldPirate, cannon0);
    for (let i = 0; i < 300; i += 1) {
      f.step(1, dt);
      if (f.getReport().events.some((e) => e.type === 'hit')) break;
    }
    const beforeKill = f.getAttributionState().cores.find(
      (c) => c.coreIndex === cannon0,
    );
    // Kill the attacker; the very next spawn reuses the slot.
    f.setHealth(oldPirate, 0);
    f.step(1, dt);
    const oldAfter = f.entityInfo(oldPirate);
    const newPirate = f.spawnAt('pirate-ship', { x: -1.6, z: -8, holdFire: true });
    const newInfo = f.entityInfo(newPirate);
    const afterRespawn = f.getAttributionState().cores.find(
      (c) => c.coreIndex === cannon0,
    );
    return {
      ok:
        Boolean(beforeKill) &&
        beforeKill.resolved?.unitType === 'pirate-ship' &&
        oldAfter.exists === false &&
        newPirate === oldPirate &&
        newInfo.generation !== oldGen &&
        afterRespawn.attackerIndex === oldPirate &&
        afterRespawn.attackerGeneration === oldGen &&
        afterRespawn.resolved === null &&
        afterRespawn.indexOccupant?.index === oldPirate &&
        afterRespawn.indexOccupant?.generation === newInfo.generation &&
        afterRespawn.indexOccupant?.unitType === 'pirate-ship',
      oldPirate: { index: oldPirate, generation: oldGen },
      oldAfterKill: oldAfter,
      respawned: { index: newPirate, ...newInfo, indexReused: newPirate === oldPirate },
      attributionBeforeKill: beforeKill,
      attributionAfterRespawn: afterRespawn,
    };
  }, DT);

  // ---------------------------------------------------------------- S1-4 stale shell shooter identity
  out.indexReuseInFlight = await page.evaluate((dt) => {
    const f = window.__hdFixture;
    const spec = {
      name: 's1-reuse-inflight',
      startMoney: 9999,
      initialUnits: ['cannon', 'cannon', 'cannon'],
      waves: [{ units: [] }],
    };
    f.reset();
    f.seed(3008);
    f.beginLevel(spec, { pauseDirector: true });
    const cannon0 = f.getState().cores.find((c) => c.faction === 'defender').index;
    const oldPirate = f.spawnAt('pirate-ship', { x: 1.6, z: -8, holdFire: true });
    const oldGen = f.entityInfo(oldPirate).generation;
    f.forceFire(oldPirate, cannon0);
    f.step(1, dt);
    const shellAtLaunch = f.getAttributionState().shells.find(
      (s) => s.airborne && s.shooterIndex === oldPirate,
    );
    // Kill the shooter while its shell is still in flight, then reuse the slot.
    f.setHealth(oldPirate, 0);
    f.step(1, dt);
    const newPirate = f.spawnAt('pirate-ship', { x: -1.6, z: -8, holdFire: true });
    const newInfo = f.entityInfo(newPirate);
    let hit = null;
    for (let i = 0; i < 300; i += 1) {
      f.step(1, dt);
      hit = f
        .getReport()
        .events.find((e) => e.type === 'hit' && e.victimIndex === cannon0);
      if (hit) break;
    }
    const attr = f.getAttributionState().cores.find((c) => c.coreIndex === cannon0);
    return {
      ok:
        Boolean(shellAtLaunch) &&
        shellAtLaunch.shooterGeneration === oldGen &&
        newPirate === oldPirate &&
        newInfo.generation !== oldGen &&
        Boolean(hit) &&
        attr?.source === 'shell' &&
        attr?.attackerIndex === oldPirate &&
        attr?.attackerGeneration === oldGen &&
        attr?.resolved === null &&
        attr?.indexOccupant?.generation === newInfo.generation &&
        attr.indexOccupant.generation !== attr.attackerGeneration,
      oldPirate: { index: oldPirate, generation: oldGen },
      respawned: { index: newPirate, ...newInfo, indexReused: newPirate === oldPirate },
      shellAtLaunch,
      hit: hit
        ? { step: hit.step, attackerIndex: hit.attackerIndex, shellIndex: hit.shellIndex }
        : null,
      attributionAfterHit: attr,
    };
  }, DT);

  // ---------------------------------------------------------------- S1-5 pooled shell
  out.pooledShell = await page.evaluate((dt) => {
    const f = window.__hdFixture;
    const spec = {
      name: 's1-pool',
      startMoney: 9999,
      initialUnits: ['cannon', 'cannon', 'cannon'],
      waves: [{ units: [] }],
    };
    f.reset();
    f.seed(3009);
    f.beginLevel(spec, { pauseDirector: true });
    const cannon0 = f.getState().cores.find((c) => c.faction === 'defender').index;
    const p1 = f.spawnAt('pirate-ship', { x: 1.6, z: -8, holdFire: true });
    const p1Gen = f.entityInfo(p1).generation;
    f.forceFire(p1, cannon0);
    f.step(1, dt);
    const firstShell = f.getAttributionState().shells.find(
      (s) => s.airborne && s.shooterIndex === p1,
    );
    for (let i = 0; i < 300; i += 1) {
      f.step(1, dt);
      if (f.getReport().events.some((e) => e.type === 'hit')) break;
    }
    const poolAfterRecycle = f.getShellPoolState();
    const recycledSlot = poolAfterRecycle.find((s) => s.index === firstShell.index);

    // Remove the first shooter so its auto-fire cannot interfere, keep the
    // target alive, then keep firing fresh pirates (plus the auto-firing
    // cannons) until the shared pool hands the SAME slot back out.
    f.setHealth(p1, 0);
    f.step(1, dt);
    const defenders = f
      .getState()
      .cores.filter((c) => c.faction === 'defender')
      .map((c) => c.index);
    let refired = null;
    let refireCycle = null;
    for (let cycle = 1; cycle <= 80 && !refired; cycle += 1) {
      for (const index of defenders) {
        if (f.entityInfo(index).exists) f.setHealth(index, 100);
      }
      const pi = f.spawnAt('pirate-ship', {
        x: cycle % 2 === 0 ? 1.6 : -1.6,
        z: -8,
        holdFire: true,
      });
      if (pi === null) continue;
      const piGen = f.entityInfo(pi).generation;
      f.forceFire(pi, cannon0);
      f.step(1, dt);
      const shells = f.getAttributionState().shells;
      const reused = shells.find((s) => s.index === firstShell.index);
      if (reused) {
        const role = reused.shooterIndex >= 0 ? f.entityRole(reused.shooterIndex) : null;
        refired = {
          cycle,
          shell: reused,
          shooterRole: role,
          firedByCyclePirate: reused.shooterIndex === pi && reused.shooterGeneration === piGen,
          differsFromFirstPair:
            reused.shooterIndex !== p1 || reused.shooterGeneration !== p1Gen,
          resolvedGenerationMatches:
            Boolean(role) &&
            role.exists === true &&
            role.generation === reused.shooterGeneration,
          poolSlot: f.getShellPoolState().find((s) => s.index === firstShell.index),
        };
        refireCycle = cycle;
        break;
      }
      // Let this shot land, then remove the pirate before it auto-fires.
      for (let i = 0; i < 120; i += 1) {
        f.step(1, dt);
        if (f.getReport().events.some((e) => e.type === 'hit' && e.victimFaction === 'defender')) {
          break;
        }
      }
      f.setHealth(pi, 0);
      f.step(1, dt);
    }
    return {
      ok:
        Boolean(firstShell) &&
        Boolean(recycledSlot) &&
        recycledSlot.airborne === false &&
        recycledSlot.hasShellFaction === false &&
        recycledSlot.shooterIndex === null &&
        recycledSlot.shooterGeneration === null &&
        recycledSlot.visible === false &&
        Boolean(refired) &&
        refired.shell.airborne === true &&
        refired.shell.shooterIndex >= 0 &&
        refired.differsFromFirstPair === true &&
        refired.resolvedGenerationMatches === true &&
        refired.poolSlot?.hasShellFaction === true &&
        refired.poolSlot?.shooterIndex === refired.shell.shooterIndex &&
        refired.poolSlot?.shooterGeneration === refired.shell.shooterGeneration,
      firstShooter: { index: p1, generation: p1Gen },
      firstShell,
      recycledSlot,
      sameSlotReused: Boolean(refired),
      refireCycle,
      refired,
    };
  }, DT);

  // ------------------------------------------------- S1-6 first attacker survives later hits
  // Rule 2 locks the **first** enemy that hit a cannon. A later hit (second
  // shell, laser, death light) must not overwrite that slot — only the
  // "most recent" slot moves.
  out.firstAttacker = await page.evaluate((dt) => {
    const f = window.__hdFixture;
    const spec = {
      name: 's1-first-attacker',
      startMoney: 9999,
      initialUnits: ['cannon', 'cannon', 'cannon'],
      waves: [{ units: [] }],
    };
    f.reset();
    f.seed(3011);
    f.beginLevel(spec, { pauseDirector: true });
    const cannon0 = f.getState().cores.find((c) => c.faction === 'defender').index;
    const pirateA = f.spawnAt('pirate-ship', { x: 1.6, z: -8, holdFire: true });
    const pirateB = f.spawnAt('pirate-ship', { x: -1.6, z: -8, holdFire: true });
    const attrOf = () =>
      f.getAttributionState().cores.find((c) => c.coreIndex === cannon0);
    const hitsOn = () =>
      f.getReport().events.filter(
        (e) => e.type === 'hit' && e.victimIndex === cannon0,
      ).length;
    // Relative to whatever the slot holds at scene start, so this scenario
    // stays independent of S1-7 (round reset). A dirty start is S1-7's job,
    // so clear explicitly rather than depending on beginLevel to do it.
    f.clearAllAttribution();
    const startSerial = attrOf()?.serial ?? 0;

    f.forceFire(pirateA, cannon0);
    let afterA = null;
    for (let i = 0; i < 300; i += 1) {
      f.step(1, dt);
      if (hitsOn() >= 1) {
        afterA = attrOf();
        break;
      }
    }

    f.forceFire(pirateB, cannon0);
    let afterB = null;
    for (let i = 0; i < 300; i += 1) {
      f.step(1, dt);
      if (hitsOn() >= 2) {
        afterB = attrOf();
        break;
      }
    }

    return {
      ok:
        Boolean(afterA) &&
        Boolean(afterB) &&
        afterA.firstAttackerIndex === pirateA &&
        afterA.attackerIndex === pirateA &&
        afterA.serial === startSerial + 1 &&
        // The first-attacker slot must NOT move.
        afterB.firstAttackerIndex === pirateA &&
        afterB.firstAttackerGeneration === afterA.firstAttackerGeneration &&
        afterB.firstSource === 'shell' &&
        // The most-recent slot must have moved.
        afterB.attackerIndex === pirateB &&
        afterB.serial === startSerial + 2 &&
        afterB.unattributed === 0 &&
        afterB.firstResolved?.index === pirateA,
      startSerial,
      pirateA,
      pirateB,
      afterFirstHit: afterA,
      afterSecondHit: afterB,
    };
  }, DT);

  // ------------------------------------------------- S1-7 attribution resets across rounds
  // Defender cannons persist across rounds, so their attribution must not:
  // without the reset in `restoreCannons`, rule 2 could not tell "not hit
  // yet this round" from "hit last round".
  out.roundReset = await page.evaluate((dt) => {
    const f = window.__hdFixture;
    const spec = {
      name: 's1-round-reset',
      startMoney: 9999,
      initialUnits: ['cannon', 'cannon', 'cannon'],
      waves: [{ units: [] }],
    };
    f.reset();
    f.seed(3012);
    f.beginLevel(spec, { pauseDirector: true });
    const cannon0 = f.getState().cores.find((c) => c.faction === 'defender').index;
    const pirate = f.spawnAt('pirate-ship', { x: 1.6, z: -8, holdFire: true });
    const attrOf = () =>
      f.getAttributionState().cores.find((c) => c.coreIndex === cannon0);
    const hitsOn = () =>
      f.getReport().events.filter(
        (e) => e.type === 'hit' && e.victimIndex === cannon0,
      ).length;

    f.forceFire(pirate, cannon0);
    let before = null;
    for (let i = 0; i < 300; i += 1) {
      f.step(1, dt);
      if (hitsOn() >= 1) {
        before = attrOf();
        break;
      }
    }

    // Start the next round — same cannon entities persist.
    f.beginLevel(spec, { pauseDirector: true });
    const after = attrOf();

    return {
      ok:
        Boolean(before) &&
        before.serial >= 1 &&
        before.firstAttackerIndex === pirate &&
        Boolean(after) &&
        after.serial === 0 &&
        after.attackerIndex === -1 &&
        after.attackerGeneration === -1 &&
        after.firstAttackerIndex === -1 &&
        after.firstAttackerGeneration === -1 &&
        after.source === '' &&
        after.firstSource === '' &&
        after.unattributed === 0 &&
        after.firstResolved === null,
      beforeRestart: before,
      afterRestart: after,
    };
  }, DT);

  return out;
});

const checks = [
  ['S1-2 shell attribution', result.shellAttribution.ok],
  ['S1-3 shell kill (single death)', result.shellKill.ok],
  ['S1-2 laser attribution', result.laserAttribution.ok],
  ['S1-3 laser kill (single death)', result.laserKill.ok],
  ['S1-2 death-light attribution (lightning+sweep)', result.deathLightAttribution.ok],
  ['S1-3 death-light kill (single death)', result.deathLightKill.ok],
  ['S1-4 index reuse invalidates old attribution', result.indexReuse.ok],
  ['S1-4 in-flight shell keeps dead shooter generation', result.indexReuseInFlight.ok],
  ['S1-5 pooled shell has no stale shooter field', result.pooledShell.ok],
  ['S1-6 first attacker survives a later hit', result.firstAttacker.ok],
  ['S1-7 attribution resets across rounds', result.roundReset.ok],
];
const allOk = checks.every(([, ok]) => ok);

mkdirSync(OUT_DIR, { recursive: true });
const outFile = path.join(OUT_DIR, 's1-verification.json');
writeFileSync(
  outFile,
  `${JSON.stringify(
    {
      schema: 'harbor-defender/s1-verification@1',
      generatedBy: 'plan/baseline/run-s1-verify.mjs',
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
