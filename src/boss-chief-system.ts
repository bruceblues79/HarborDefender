/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { createSystem } from '@iwsdk/core';
import type {
  Entity,
  Mesh,
  MeshStandardMaterial,
  Object3D,
} from '@iwsdk/core';
import {
  ChiefDeathLight,
  ChiefMount,
  ChiefPending,
  ChiefRise,
  DamageAttribution,
  GameOver,
  GamePaused,
  GameRng,
  Health,
  HitCore,
  IslewrathChief,
  LevelDirector,
  SpawnFade,
  UnitTag,
  BossTurret,
} from './components.js';
import {
  BOSS_CHIEF,
  RewardTier,
  SPAWN_FADE_DURATION,
} from './level-config.js';

/** Injected by battle-setup once the loading panel has baked the head. */
let injectedChiefPrototype: Object3D | null = null;

/**
 * Adopt the runtime-built pirate chief head (battle-setup bakes it during
 * loading, same as every other previously solidified unit GLB).
 */
export function setChiefPrototype(prototype: Object3D): void {
  injectedChiefPrototype = prototype;
}

/**
 * Phase-two chief head (海盗头领) — task 031. Once every boss turret is gone
 * (the BossTurret query runs empty while the hull still floats) the pirate
 * warlord's head rises at the laser citadel: a Health + HitCore child entity
 * every defender shell can hit (matrix rows chip 2% per strike). The head's
 * own attack — the chief death light (lightning beats + the wall sweep) — is
 * NOT here: ChiefDeathLightSystem owns it, attached when the rise completes.
 *
 * Responsibilities stay small (TESS):
 * - the phase-two trigger, the 0.5 s beat, and the one-shot head mount
 *   (construction);
 * - the emerge rise animation (ChiefRise, pause-frozen scalar integration):
 *   the head starts sunk INSIDE the citadel drum and rises just proud of the
 *   rim — visually connected to the ship, never floating free.
 *
 * Death is NOT here: ShellHitSystem's kill() owns it (bounty, burst,
 * dispose, ChiefDown command).
 */
export class BossChiefSystem extends createSystem({
  bosses: { required: [UnitTag] },
  bossTurrets: { required: [BossTurret] },
  chiefs: { required: [IslewrathChief] },
  pending: { required: [UnitTag, ChiefPending] },
  rising: { required: [IslewrathChief, ChiefRise] },
  directors: { required: [LevelDirector] },
}) {
  update(delta: number): void {
    if (this.paused() || this.over() || !this.gameRunning()) return;
    this.tickPending(delta);
    this.tickRise(delta);
    this.tryMountChief();
  }

  /**
   * The 0.5 s beat between the last turret dying and the rise starting —
   * a ChiefPending timer on the boss hull. At zero the head mounts.
   */
  private tickPending(delta: number): void {
    for (const boss of this.queries.pending.entities) {
      const timer = Number(boss.getValue(ChiefPending, 'timer')) - delta;
      if (timer > 0) {
        boss.setValue(ChiefPending, 'timer', timer);
        continue;
      }
      boss.removeComponent(ChiefPending);
      this.mountChief(
        boss,
        Number(boss.getValue(ChiefMount, 'x')),
        Number(boss.getValue(ChiefMount, 'y')),
        Number(boss.getValue(ChiefMount, 'z')),
      );
    }
  }

  /**
   * Phase-two trigger: the boss hull is still on the water, every BossTurret
   * part entity is gone, and no chief exists yet. Runs after the rise tick
   * so a freshly mounted head never doubles.
   */
  private tryMountChief(): void {
    if (injectedChiefPrototype === null) return;
    if (this.queries.chiefs.entities.size > 0) return;
    if (this.queries.bossTurrets.entities.size > 0) return;
    for (const boss of this.queries.bosses.entities) {
      if (String(boss.getValue(UnitTag, 'unitType')) !== 'boss_islewrath') {
        continue;
      }
      if (!boss.object3D) return;
      if (!boss.hasComponent(ChiefMount)) {
        // Assembly never captured the seat (missing pivot node) — surface it
        // loudly instead of silently never entering phase two.
        console.error('BossChiefSystem: boss hull carries no ChiefMount seat');
        return;
      }
      if (boss.hasComponent(ChiefPending)) return;
      // The 0.5 s beat first; tickPending mounts the head when it elapses.
      boss.addComponent(ChiefPending, { timer: BOSS_CHIEF.riseDelay });
      return;
    }
  }

  /**
   * Construction, not behaviour: clone the head prototype, fade it in, seat
   * it SUNK into the citadel drum (mount seat minus riseSink), and hand it
   * its Health pool (bar pinned to the baked `hp_blood` crown mount) and hit
   * core (defender shells resolve against it through the shared
   * ShellHitSystem). No attack clock yet — ChiefDeathLight only attaches
   * when the rise completes, so the first beat fires after the emerge.
   *
   * The seat comes from the ChiefMount component, captured while the boss
   * turrets were assembled. It CANNOT be re-derived at phase-two time: the
   * laser turret's death strips its whole subtree (the `gun_rotate_laser`
   * pivot included) from the hull clone, so a lookup here finds nothing.
   * The seat is hull-local (parent chain summed EXCLUDING the hull root —
   * root.position is a world coordinate), which is exactly the space a
   * child parented under the hull needs.
   */
  private mountChief(boss: Entity, mountX: number, mountY: number, mountZ: number): void {
    const prototype = injectedChiefPrototype;
    if (!prototype) return;
    const head = prototype.clone(true);

    const hpBlood = head.getObjectByName('hp_blood');
    const barY = hpBlood ? hpBlood.position.y : BOSS_CHIEF.riseY;

    // Same spawn-time material state as every unit: per-clone transparent
    // clones, SpawnFadeSystem solidifies them.
    this.prepareFadeMaterials(head);

    const entity = this.world.createTransformEntity(head, boss);
    // Entity-owned gameplay RNG stream (death-light victim / sweep direction).
    entity.addComponent(GameRng);
    entity.addComponent(IslewrathChief);
    entity.addComponent(Health, {
      current: BOSS_CHIEF.health,
      max: BOSS_CHIEF.health,
      barY,
    });
    entity.addComponent(HitCore, {
      radius: BOSS_CHIEF.coreRadius,
      faction: 'attacker',
      unitType: 'islewrath-chief',
      nodeName: 'hit_core',
      // The chief pays its own BossChief bounty tier — a flat figure shared
      // with the five turrets, independent of the stock economy.
      reward: RewardTier.BossChief,
    });
    entity.addComponent(DamageAttribution);
    // Emerge: start sunk into the drum, integrate up to just proud of the
    // rim over riseSec. baseY snapshots the seat so the rise tick stays a
    // pure scalar integrate with no parent lookup.
    head.position.set(mountX, mountY - BOSS_CHIEF.riseSink, mountZ);
    entity.addComponent(ChiefRise, {
      elapsed: 0,
      duration: BOSS_CHIEF.riseSec,
      baseY: mountY,
    });
    entity.addComponent(SpawnFade, { duration: SPAWN_FADE_DURATION });
  }

  /**
   * Pause-frozen scalar rise: y eases from seat-riseSink (sunk inside the
   * drum) to seat+riseY (just proud of the rim). On completion the death
   * light attaches at beatTimer 0 — the first lightning fires on the next
   * tick, and ChiefDeathLightSystem owns everything after.
   */
  private tickRise(delta: number): void {
    for (const chief of this.queries.rising.entities) {
      const object = chief.object3D;
      if (!object) continue;
      const elapsed = Number(chief.getValue(ChiefRise, 'elapsed')) + delta;
      const duration = Number(chief.getValue(ChiefRise, 'duration'));
      const t = Math.min(1, elapsed / duration);
      // Smoothstep ease — the emerge decelerates into its rest pose instead
      // of stopping dead.
      const eased = t * t * (3 - 2 * t);
      const baseY = Number(chief.getValue(ChiefRise, 'baseY'));
      object.position.y =
        baseY - BOSS_CHIEF.riseSink + (BOSS_CHIEF.riseSink + BOSS_CHIEF.riseY) * eased;
      if (elapsed >= duration) {
        chief.removeComponent(ChiefRise);
        chief.addComponent(ChiefDeathLight, { timer: 0, beatCount: 0 });
      } else {
        chief.setValue(ChiefRise, 'elapsed', elapsed);
      }
    }
  }

  /**
   * Spawn-time material state for the head clone — per-clone material clones
   * starting fully transparent, IBL re-linked from the prototype materials
   * (clone() drops the reference), shadows off until SpawnFade solidifies.
   * Mirrors LevelWaveSystem.prepareSpawnMaterials (kept local: that one is
   * tuned for unit hulls and lives beside the spawn pipeline).
   */
  private prepareFadeMaterials(object: Object3D): void {
    object.traverse((child) => {
      const mesh = child as Mesh;
      if (!mesh.isMesh) return;
      const original = mesh.material;
      const solid = Array.isArray(original)
        ? original.map((material) => material.clone())
        : original.clone();
      const materials = Array.isArray(solid) ? solid : [solid];
      const sources = Array.isArray(original) ? original : [original];
      for (let i = 0; i < materials.length; i++) {
        const material = materials[i];
        material.transparent = true;
        material.opacity = 0;
        material.depthWrite = true;
        const srcStd = sources[i] as MeshStandardMaterial;
        const matStd = material as MeshStandardMaterial;
        if (!matStd.envMap && srcStd.envMap) {
          matStd.envMap = srcStd.envMap;
        }
      }
      mesh.material = solid;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
    });
  }

  /** True once the START hand-off has moved the director past waiting-start. */
  private gameRunning(): boolean {
    for (const director of this.queries.directors.entities) {
      return (
        String(director.getValue(LevelDirector, 'phase')) !== 'waiting-start'
      );
    }
    return false;
  }

  /** True while the pause-menu tag sits on the director entity. */
  private paused(): boolean {
    for (const director of this.queries.directors.entities) {
      return director.hasComponent(GamePaused);
    }
    return false;
  }

  /** True once the run has ended (victory or defeat) — the chief freezes. */
  private over(): boolean {
    for (const director of this.queries.directors.entities) {
      return director.hasComponent(GameOver);
    }
    return false;
  }
}
