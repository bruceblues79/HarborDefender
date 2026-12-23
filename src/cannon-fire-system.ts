/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import {
  createSystem,
  IcosahedronGeometry,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
  Vector3,
} from '@iwsdk/core';
import type { Entity, Object3D } from '@iwsdk/core';
import {
  BallisticFlight,
  CannonFire,
  CannonRecoil,
  Destroyed,
  GameOver,
  GamePaused,
  LevelDirector,
  MuzzleFlash,
  MuzzleFlashTag,
  ShellFaction,
  ShellTag,
  StoneTag,
} from './components.js';
import { COMBAT } from './level-config.js';
import { collectSortedEntities } from './entity-order.js';
import { nextGameRandom } from './game-rng.js';
import { spawnMuzzleFlash } from './muzzle-flash-system.js';

/**
 * Owns the shared projectile pools and the cannons' fire rhythm.
 *
 * Pools: `COMBAT.shellPoolSize` cannonballs and `COMBAT.stonePoolSize`
 * ornithopter stones, all created synchronously at init. All copies share
 * geometry/materials and carry ShellTag; stones additionally carry
 * StoneTag, which routes them to their own free query so a ball-firing gun
 * can never grab a stone and vice versa.
 * A projectile is free exactly while it does not carry BallisticFlight.
 * Firing never allocates — it repositions a free projectile at the muzzle
 * and hands it to BallisticSystem by adding BallisticFlight.
 *
 * The muzzle is the `muzzle` child battle-setup hangs under each cannon's
 * gun_rotate pivot, so the launch direction always follows the current aim.
 */
export class CannonFireSystem extends createSystem({
  cannons: { required: [CannonFire], excluded: [Destroyed] },
  freeShells: {
    required: [ShellTag],
    excluded: [BallisticFlight, StoneTag],
  },
  airborne: { required: [ShellTag, BallisticFlight] },
  freeMuzzleFlashes: { required: [MuzzleFlashTag], excluded: [MuzzleFlash] },
  directors: { required: [LevelDirector] },
}) {
  /** Muzzle object per cannon entity index, resolved once on qualify. */
  private readonly muzzles = new Map<number, Object3D>();
  /** Shells handed out this frame; the free-shell query only refreshes next frame. */
  private readonly claimed = new Set<number>();
  /** Snapshot buffer for bulk recall; allocated once, reused per call. */
  private readonly retiring: Entity[] = [];
  /** Stable-order buffers (see entity-order.ts): cannons and free shells. */
  private readonly sortedCannons: Entity[] = [];
  private readonly sortedShells: Entity[] = [];
  private readonly muzzlePos = new Vector3();
  private readonly muzzleDir = new Vector3();

  init(): void {
    const geometry = new SphereGeometry(COMBAT.shellRadius, 8, 6);
    const material = new MeshStandardMaterial({
      color: COMBAT.shellColor,
      metalness: 1,
      roughness: 0.6,
    });
    for (let i = 0; i < COMBAT.shellPoolSize; i++) {
      const shell = new Mesh(geometry, material);
      shell.castShadow = true;
      shell.visible = false;
      this.world.createTransformEntity(shell).addComponent(ShellTag);
    }
    // Stone pool: plain icosahedron rocks for the ornithopters, no glb wait.
    const stoneGeometry = new IcosahedronGeometry(COMBAT.stoneRadius, 0);
    const stoneMaterial = new MeshStandardMaterial({
      color: COMBAT.stoneColor,
      roughness: 0.9,
      metalness: 0,
    });
    for (let i = 0; i < COMBAT.stonePoolSize; i++) {
      const stone = new Mesh(stoneGeometry, stoneMaterial);
      stone.castShadow = true;
      stone.visible = false;
      this.world
        .createTransformEntity(stone)
        .addComponent(ShellTag)
        .addComponent(StoneTag);
    }
    this.queries.cannons.subscribe('qualify', (entity) => {
      const muzzle = entity.object3D?.getObjectByName('muzzle');
      if (muzzle) this.muzzles.set(entity.index, muzzle);
      // Roll the first cooldown too: the opening volley starts staggered.
      entity.setValue(CannonFire, 'cooldown', this.rollInterval(entity));
    });
  }

  update(delta: number): void {
    // Hold fire until the START gate opens: LevelDirector.phase is the single
    // truth for game flow. Cooldowns were rolled at mount time and tick only
    // once the level begins. GamePaused freezes the rhythm without touching
    // any cooldown value; GameOver holds it for good after the outcome.
    if (this.paused() || this.over() || !this.gameRunning()) return;
    this.claimed.clear();
    for (const entity of collectSortedEntities(
      this.queries.cannons.entities,
      this.sortedCannons,
    )) {
      let cooldown = Number(entity.getValue(CannonFire, 'cooldown')) - delta;
      if (cooldown <= 0) {
        // Pool empty: retry shortly instead of banking negative time, which
        // would burst several shells out the moment one comes back.
        cooldown = this.fire(entity) ? this.rollInterval(entity) : 0.1;
      }
      entity.setValue(CannonFire, 'cooldown', cooldown);
    }
  }

  /** Every cooldown is a fresh roll: the cannon's interval plus a jitter. */
  private rollInterval(cannon: Entity): number {
    return (
      Number(cannon.getValue(CannonFire, 'interval')) +
      COMBAT.fireJitterMin +
      nextGameRandom(cannon) * (COMBAT.fireJitterMax - COMBAT.fireJitterMin)
    );
  }

  /** Launch one free projectile along the muzzle's world -Z. False when none is free. */
  private fire(cannon: Entity): boolean {
    const muzzle = this.muzzles.get(cannon.index);
    if (!muzzle) return false;
    const shell = this.firstFreeShell();
    const shellObject = shell?.object3D;
    if (!shell || !shellObject) return false;

    muzzle.getWorldPosition(this.muzzlePos);
    // Object3D.getWorldDirection returns +Z; the barrel fires down its -Z.
    muzzle.getWorldDirection(this.muzzleDir).negate();
    shellObject.position.copy(this.muzzlePos);
    shellObject.visible = true;
    shell.addComponent(BallisticFlight, {
      vx: this.muzzleDir.x * COMBAT.shellSpeed,
      vy: this.muzzleDir.y * COMBAT.shellSpeed,
      vz: this.muzzleDir.z * COMBAT.shellSpeed,
      drag: COMBAT.shellDrag,
    });
    // City batteries fight for the defender side; ShellHitSystem uses the
    // faction to pick consumable cores and the unit type to pick the damage
    // matrix row.
    shell.addComponent(ShellFaction, {
      faction: 'defender',
      unitType: String(cannon.getValue(CannonFire, 'unitType')),
      shooterIndex: cannon.index,
      shooterGeneration: cannon.generation,
    });
    spawnMuzzleFlash(
      this.queries.freeMuzzleFlashes.entities,
      this.muzzlePos,
      this.muzzleDir.x,
      this.muzzleDir.y,
      this.muzzleDir.z,
    );
    // Recoil: kick the barrel back down its own bore; CannonRecoilSystem
    // springs it home within a tenth of a second.
    cannon.setValue(
      CannonRecoil,
      'velocity',
      Number(cannon.getValue(CannonRecoil, 'velocity')) +
        COMBAT.recoilKickSpeed,
    );
    return true;
  }

  /**
   * First pooled shell that is neither airborne nor already claimed this
   * frame. The live hasComponent check also guards against PirateFireSystem
   * claiming the same shell on this frame, since queries refresh next frame.
   */
  private firstFreeShell(): Entity | undefined {
    for (const shell of collectSortedEntities(
      this.queries.freeShells.entities,
      this.sortedShells,
    )) {
      if (this.claimed.has(shell.index)) continue;
      if (shell.hasComponent(BallisticFlight)) continue;
      this.claimed.add(shell.index);
      return shell;
    }
    return undefined;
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

  /** True once the run has ended (victory or defeat) — the guns fall silent. */
  private over(): boolean {
    for (const director of this.queries.directors.entities) {
      return director.hasComponent(GameOver);
    }
    return false;
  }

  /**
   * Recall every airborne shell to the pool (RESTART / MAIN reset): hide the
   * mesh and drop the flight + faction tags so the shell is free again. The
   * pool itself is never rebuilt.
   */
  recycleAirborneShells(): void {
    this.retiring.length = 0;
    for (const shell of this.queries.airborne.entities) {
      this.retiring.push(shell);
    }
    for (const shell of this.retiring) {
      shell.removeComponent(BallisticFlight);
      shell.removeComponent(ShellFaction);
      if (shell.object3D) shell.object3D.visible = false;
    }
  }
}
