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
  AimDragging,
  BallisticFlight,
  CannonFire,
  CannonRecoil,
  Destroyed,
  FireControl,
  GameOver,
  GamePaused,
  HitCore,
  LevelDirector,
  MuzzleFlash,
  MuzzleFlashTag,
  ShellFaction,
  ShellTag,
  StoneTag,
} from './components.js';
import { COMBAT } from './level-config.js';
import { CoreMotionTracker, readCoreWorldPosition } from './core-node.js';
import { resolveAttacker } from './damage-attribution.js';
import { collectSortedEntities } from './entity-order.js';
import { nextGameRandom } from './game-rng.js';
import { spawnMuzzleFlash } from './muzzle-flash-system.js';
import { solveIntercept } from './shell-launch.js';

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
 * **Fire permission is no longer the cooldown.** A cannon fires only while
 * the rules layer (`FireControlSystem`) holds a lock for it and no aim drag
 * owns the barrel; the cooldown merely paces the shots a lock permits. An
 * idle cannon's cooldown rests at zero, so the moment a lock lands the
 * first shot leaves at once — "retaliate" has no wind-up.
 *
 * **A locked shot is solved, not aimed** (D6). The launch velocity comes
 * from the shared vacuum intercept solver against the target's live core
 * position **plus lead**, and the shell is bound to that target so nothing
 * it flies past can absorb it. The barrel pose is presentation: it is
 * slewed onto the same solve by the rules layer, but the shot does not wait
 * for it and does not depend on it.
 */
export class CannonFireSystem extends createSystem({
  cannons: { required: [CannonFire], excluded: [Destroyed] },
  cores: { required: [HitCore], excluded: [Destroyed] },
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
  /** Core velocities for the launch lead; sampled once per frame. */
  private readonly motion = new CoreMotionTracker();
  private readonly muzzlePos = new Vector3();
  private readonly corePos = new Vector3();
  private readonly targetPos = new Vector3();
  private readonly targetVel = new Vector3();
  private readonly velocity = new Vector3();
  /** Velocity scratch for the shared intercept solver. */
  private readonly intercept = { vx: 0, vy: 0, vz: 0 };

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
      // Roll the first cooldown too: a battery that locks at the same instant
      // still drifts out of lockstep from its first volley.
      entity.setValue(CannonFire, 'cooldown', this.rollInterval(entity));
    });
    // A core leaving the query (sunk, disposed) must not keep a motion record
    // that the next occupant of its index would inherit.
    this.queries.cores.subscribe('disqualify', (entity) => {
      this.motion.forget(entity.index);
    });
  }

  update(delta: number): void {
    // Hold fire until the START gate opens: LevelDirector.phase is the single
    // truth for game flow. Cooldowns were rolled at mount time and tick only
    // once the level begins. GamePaused freezes the rhythm without touching
    // any cooldown value; GameOver holds it for good after the outcome.
    if (this.paused() || this.over() || !this.gameRunning()) return;
    this.claimed.clear();
    this.sampleTargetMotion(delta);
    for (const entity of collectSortedEntities(
      this.queries.cannons.entities,
      this.sortedCannons,
    )) {
      // The cooldown is a pacing clock, not a permission: it runs down to
      // zero and waits there, so a lock that lands on a rested cannon fires
      // immediately instead of inheriting up to a full interval of delay.
      let cooldown = Number(entity.getValue(CannonFire, 'cooldown')) - delta;
      if (cooldown < 0) cooldown = 0;
      if (cooldown <= 0 && this.mayFire(entity)) {
        // Pool empty: retry shortly instead of banking negative time, which
        // would burst several shells out the moment one comes back.
        cooldown = this.fire(entity) ? this.rollInterval(entity) : 0.1;
      }
      entity.setValue(CannonFire, 'cooldown', cooldown);
    }
  }

  /**
   * Rule 1 lives here: a cannon with no lock never fires, whatever its
   * cooldown says. A drag suspends auto attack for the whole gesture (D5)
   * and an airspace lock is not something a cannon can shoot (D8).
   */
  private mayFire(cannon: Entity): boolean {
    if (!cannon.hasComponent(FireControl)) return false;
    if (cannon.hasComponent(AimDragging)) return false;
    if (String(cannon.getValue(FireControl, 'state')) === 'idle') return false;
    return String(cannon.getValue(FireControl, 'lockKind')) === 'entity';
  }

  /** Refresh the per-core velocity the launch lead reads. */
  private sampleTargetMotion(delta: number): void {
    for (const core of this.queries.cores.entities) {
      if (String(core.getValue(HitCore, 'faction')) !== 'attacker') continue;
      if (!readCoreWorldPosition(core, this.corePos)) continue;
      this.motion.sample(
        core,
        this.corePos.x,
        this.corePos.y,
        this.corePos.z,
        delta,
        this.velocity,
      );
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

  /**
   * Launch one **lock-bound** projectile on the solved intercept to the
   * locked target's core, leading its motion. False when no shell is free,
   * the target is gone, or the geometry is degenerate.
   */
  private fire(cannon: Entity): boolean {
    const muzzle = this.muzzles.get(cannon.index);
    if (!muzzle || !cannon.hasComponent(FireControl)) return false;
    const targetIndex = Number(cannon.getValue(FireControl, 'targetIndex'));
    const targetGeneration = Number(
      cannon.getValue(FireControl, 'targetGeneration'),
    );
    const target = resolveAttacker(this.world, targetIndex, targetGeneration);
    if (!target || !readCoreWorldPosition(target, this.corePos)) return false;

    muzzle.getWorldPosition(this.muzzlePos);
    // Lead: the core keeps moving while the shell flies, and the flight time
    // depends on where it will be. Three fixed-point passes converge far
    // below the smallest hit radius (target speed 0.4 m/s against a 10 m/s
    // shell: the second-order term is ~1 mm).
    if (!this.motion.read(target, this.targetVel)) this.targetVel.set(0, 0, 0);
    this.targetPos.copy(this.corePos);
    let tau = -1;
    for (let pass = 0; pass < 3; pass += 1) {
      tau = solveIntercept(
        this.muzzlePos,
        this.targetPos.x,
        this.targetPos.y,
        this.targetPos.z,
        COMBAT.defenderInterceptSpeed,
        COMBAT.gravity,
        this.intercept,
      );
      if (tau < 0) return false;
      this.targetPos.set(
        this.corePos.x + this.targetVel.x * tau,
        this.corePos.y + this.targetVel.y * tau,
        this.corePos.z + this.targetVel.z * tau,
      );
    }
    tau = solveIntercept(
      this.muzzlePos,
      this.targetPos.x,
      this.targetPos.y,
      this.targetPos.z,
      COMBAT.defenderInterceptSpeed,
      COMBAT.gravity,
      this.intercept,
    );
    if (tau < 0) return false;

    const shell = this.firstFreeShell();
    const shellObject = shell?.object3D;
    if (!shell || !shellObject) return false;

    shellObject.position.copy(this.muzzlePos);
    shellObject.visible = true;
    // drag 0: a locked shot is a vacuum intercept, so the solver's flight
    // time is exact and `duration` is a real arrival deadline.
    shell.addComponent(BallisticFlight, {
      vx: this.intercept.vx,
      vy: this.intercept.vy,
      vz: this.intercept.vz,
      drag: 0,
      elapsed: 0,
      duration: tau,
    });
    // City batteries fight for the defender side; ShellHitSystem uses the
    // faction to pick consumable cores, the unit type to pick the damage
    // matrix row, the shooter pair for victim attribution, and the target
    // pair to bind the hit to the lock.
    shell.addComponent(ShellFaction, {
      faction: 'defender',
      unitType: String(cannon.getValue(CannonFire, 'unitType')),
      shooterIndex: cannon.index,
      shooterGeneration: cannon.generation,
      targetIndex,
      targetGeneration,
    });
    spawnMuzzleFlash(
      this.queries.freeMuzzleFlashes.entities,
      this.muzzlePos,
      this.intercept.vx,
      this.intercept.vy,
      this.intercept.vz,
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
    this.motion.clear();
  }
}
