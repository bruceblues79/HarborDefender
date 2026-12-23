/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { createSystem, Object3D, Vector3 } from '@iwsdk/core';
import type { Entity } from '@iwsdk/core';
import {
  BallisticFlight,
  BossTurret,
  ChiefDown,
  Destroyed,
  DieBurst,
  DieBurstTag,
  GamePaused,
  Health,
  HitCore,
  HitFlash,
  HitFlashTag,
  IslewrathChief,
  LevelDirector,
  ShellFaction,
  ShellTag,
  SparkBurst,
  SparkBurstTag,
  SplashFade,
  WakeSource,
  Wallet,
  WreckFire,
  WreckFireTag,
} from './components.js';
import {
  BOSS,
  BOSS_CHIEF,
  COMBAT,
  DAMAGE_MATRIX,
  OCEAN,
  REWARD_TABLE,
  RewardTier,
} from './level-config.js';
import { stampDamageAttribution } from './damage-attribution.js';
import { collectSortedEntities } from './entity-order.js';

/**
 * Squared distance from a point to the segment a->b. Scalar math only, so the
 * per-frame sweep allocates nothing.
 */
function distanceSqToSegment(
  cx: number,
  cy: number,
  cz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const apx = cx - ax;
  const apy = cy - ay;
  const apz = cz - az;
  const lenSq = abx * abx + aby * aby + abz * abz;
  let t = lenSq > 0 ? (apx * abx + apy * aby + apz * abz) / lenSq : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = apx - abx * t;
  const dy = apy - aby * t;
  const dz = apz - abz * t;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Distance-based hit resolution between airborne shells and combatants'
 * hit cores. A shell whose faction differs from a core's is consumed the
 * moment its centre comes within the core radius: flight and faction tags
 * are removed and the mesh hides, returning the shell to the shared pool
 * exactly like a splash-down — but no water ripple is spawned, because the
 * ball struck a solid target. Instead a pooled hit-flash sphere blooms at
 * the struck core's centre — not the contact point, which sits inside the
 * core radius and reads as a dented hull edge rather than a clean hit.
 *
 * The hit also deals damage to the core's Health, read from the
 * attacker->target damage matrix (DAMAGE_MATRIX, keyed by the shell's
 * attacker unit type and the core's unit type; unknown pairs read 0). At
 * zero the unit dies — an attacker sinks (entity disposed, a splash ripple
 * marks the spot on the surface) and a defender cannon is
 * tagged Destroyed (hidden, out of every combat query; LevelWaveSystem
 * reads the tags for defeat).
 *
 * Runs after BallisticSystem so each frame's motion is tested as the segment
 * from last frame's position to this frame's: testing the end point alone let
 * a fast shell cross a defender core's small radius between two frames, which
 * read as a clean miss — no flash, no sparks, no damage.
 */
export class ShellHitSystem extends createSystem({
  shells: { required: [ShellTag, BallisticFlight, ShellFaction] },
  cores: { required: [HitCore, Health], excluded: [Destroyed] },
  freeFlashes: { required: [HitFlashTag], excluded: [HitFlash] },
  freeBursts: { required: [DieBurstTag], excluded: [DieBurst] },
  freeSparks: { required: [SparkBurstTag], excluded: [SparkBurst] },
  freeWreckFires: { required: [WreckFireTag], excluded: [WreckFire] },
  directors: { required: [LevelDirector] },
}) {
  /** hit_core node per core entity index, resolved once on qualify. */
  private readonly coreNodes = new Map<number, Object3D>();
  /** Reusable world position per core; allocated on qualify, never in update. */
  private readonly corePositions = new Map<number, Vector3>();
  /** Shells consumed this frame; resolved after the sweep, not inside it. */
  private readonly hit: Entity[] = [];
  /** Core entity per `hit` entry; its cached position feeds the flash. */
  private readonly hitCores: Entity[] = [];
  /** Peak scale per `hit` entry: defender cores at base size, ships larger. */
  private readonly hitPeakScales: number[] = [];
  /** Damage per `hit` entry, read from the shell's faction. */
  private readonly hitDamages: number[] = [];
  /** Shooter identity per `hit` entry, read from ShellFaction before removal. */
  private readonly hitShooterIndices: number[] = [];
  private readonly hitShooterGenerations: number[] = [];
  /** Flashes handed out this frame; the free-flash query refreshes next frame. */
  private readonly claimedFlashes = new Set<number>();
  /** Bursts handed out this frame; the free-burst query refreshes next frame. */
  private readonly claimedBursts = new Set<number>();
  /** Spark bursts handed out this frame; the free query refreshes next frame. */
  private readonly claimedSparks = new Set<number>();
  /** Wreck fires handed out this frame; the free query refreshes next frame. */
  private readonly claimedWreckFires = new Set<number>();
  /** Zero-health snapshot buffer for the death sweep; reused per frame. */
  private readonly dying: Entity[] = [];
  /** Stable-order buffers (see entity-order.ts). */
  private readonly sortedShells: Entity[] = [];
  private readonly sortedCores: Entity[] = [];
  /** Separate buffer for the death sweep: it must not reuse the hit sweep's. */
  private readonly sortedDying: Entity[] = [];

  init(): void {
    this.queries.cores.subscribe('qualify', (entity) => {
      // Resolve via the component's exact core-node name — unique per seat
      // in multi-seat assets (GLTFLoader de-duplicates same-name nodes).
      // Preference for a DIRECT child stays: deep-first search could bind a
      // whole-ship entity to a nested turret core instead of the hull's.
      const object = entity.object3D;
      const coreName = String(entity.getValue(HitCore, 'nodeName'));
      const node =
        object?.children.find((child) => child.name === coreName) ??
        object?.getObjectByName(coreName);
      if (!node) return;
      this.coreNodes.set(entity.index, node);
      this.corePositions.set(entity.index, new Vector3());
    });
    // A sunk ship (or hidden cannon) leaves the query — drop its cached
    // world position so the maps never pin a disposed object.
    this.queries.cores.subscribe('disqualify', (entity) => {
      this.coreNodes.delete(entity.index);
      this.corePositions.delete(entity.index);
    });
  }

  /** True while the pause-menu tag sits on the director entity. */
  private paused(): boolean {
    for (const director of this.queries.directors.entities) {
      return director.hasComponent(GamePaused);
    }
    return false;
  }

  update(delta: number): void {
    if (this.paused()) return;
    this.hit.length = 0;
    this.hitCores.length = 0;
    this.hitPeakScales.length = 0;
    this.hitDamages.length = 0;
    this.hitShooterIndices.length = 0;
    this.hitShooterGenerations.length = 0;
    this.claimedFlashes.clear();
    this.claimedBursts.clear();
    this.claimedSparks.clear();
    this.claimedWreckFires.clear();

    // Core world positions once per frame (pirate ships yaw after stopping).
    for (const [index, node] of this.coreNodes) {
      node.getWorldPosition(this.corePositions.get(index)!);
    }

    // Stable order: shells resolve in entity.index order, and each shell
    // tests cores in entity.index order (query order shifts when components
    // are added; gameplay must not).
    const coresInOrder = collectSortedEntities(
      this.queries.cores.entities,
      this.sortedCores,
    );
    for (const shell of collectSortedEntities(
      this.queries.shells.entities,
      this.sortedShells,
    )) {
      const shellObject = shell.object3D;
      if (!shellObject) continue;
      const faction = String(shell.getValue(ShellFaction, 'faction'));
      const sx = shellObject.position.x;
      const sy = shellObject.position.y;
      const sz = shellObject.position.z;
      // Start of this frame's motion. Pirate shells fly dragless, so this is
      // exact; a locked defender shell is dragless too since the weapon-layer
      // switch, so the segment is the real path.
      const px = sx - Number(shell.getValue(BallisticFlight, 'vx')) * delta;
      const py = sy - Number(shell.getValue(BallisticFlight, 'vy')) * delta;
      const pz = sz - Number(shell.getValue(BallisticFlight, 'vz')) * delta;
      const struck = this.resolveStruckCore(
        shell,
        coresInOrder,
        faction,
        px,
        py,
        pz,
        sx,
        sy,
        sz,
      );
      if (!struck) continue;
      const core = struck;
      const position = this.corePositions.get(core.index);
      if (!position) continue;
      this.hit.push(shell);
      this.hitCores.push(core);
      // Ship cores bloom larger than harbour-cannon cores; the shared
      // pool geometry is the defender size, so scale is a ratio.
      this.hitPeakScales.push(
        faction === 'attacker' // a pirate shell struck a defender core
          ? 1
          : COMBAT.hitFlashShipRadius / COMBAT.hitFlashRadius,
      );
      // Damage is a matrix lookup, not a faction flat rate: the shell's
      // attacker unit type x the core's unit type (unknown pair -> 0),
      // scaled by the firing gun's own multiplier (boss turret
      // vengeance; the 1 default leaves every other shell untouched).
      let damage =
        DAMAGE_MATRIX[
          `${String(shell.getValue(ShellFaction, 'unitType'))}->${String(core.getValue(HitCore, 'unitType'))}`
        ] ?? 0;
      damage *= Number(shell.getValue(ShellFaction, 'damageMul'));
      this.hitDamages.push(damage);
      // Snapshot the shooter identity now: ShellFaction is removed before
      // the damage loop runs. The pair (index, generation) is what the
      // victim attribution records (bare indices are reused).
      this.hitShooterIndices.push(
        Number(shell.getValue(ShellFaction, 'shooterIndex')),
      );
      this.hitShooterGenerations.push(
        Number(shell.getValue(ShellFaction, 'shooterGeneration')),
      );
    }

    for (let i = 0; i < this.hit.length; i++) {
      const shell = this.hit[i];
      // BallisticSystem may have recycled it this same frame; never double-remove.
      if (!shell.hasComponent(BallisticFlight)) continue;
      shell.removeComponent(BallisticFlight);
      shell.removeComponent(ShellFaction);
      // Always consume the shell mesh. Two shells can strike one core in the
      // same sweep; the first kill drops the core's cached position, and the
      // overkill hit must still hide its ball or it freezes mid-air as a
      // visible orphan no system ever touches again.
      if (shell.object3D) shell.object3D.visible = false;
      const core = this.hitCores[i];
      // No cached position = the core died earlier in this same loop (its
      // disqualify callback cleared the map): skip the flash and the damage,
      // never touch the dead entity again.
      const corePosition = this.corePositions.get(core.index);
      if (!corePosition) continue;
      // Bloom at the struck core's centre: positions were refreshed at the
      // top of this frame, so the map is current for every hit this sweep.
      this.spawnHitFlash(corePosition, this.hitPeakScales[i]);
      this.spawnSparks(
        corePosition,
        COMBAT.hitSparkHitCount,
        COMBAT.hitSparkHitSizeRatio,
        COMBAT.hitSparkHitDuration,
      );
      this.applyDamage(
        core,
        this.hitDamages[i],
        this.hitShooterIndices[i],
        this.hitShooterGenerations[i],
      );
    }

    // Death sweep: any live core whose pool has run dry dies here — whatever
    // wrote the last points (a shell above, the boss laser, the chief death
    // light), the death path stays single-truthed in this system. Runs
    // after the shell resolution so a same-frame shell kill is not doubled.
    // The victims are snapshotted first: kill() disposes entities, which
    // mutates the live query array mid-iteration. The position-cache guard
    // then skips anything already killed this frame (its disqualify ran and
    // cleared the cache).
    this.dying.length = 0;
    for (const core of collectSortedEntities(
      this.queries.cores.entities,
      this.sortedDying,
    )) {
      if (Number(core.getValue(Health, 'current')) <= 0) this.dying.push(core);
    }
    for (const core of this.dying) {
      if (this.corePositions.has(core.index)) this.kill(core);
    }
  }

  /**
   * Which core (if any) this shell consumes this frame.
   *
   * A **bound** shell (`ShellFaction.targetIndex >= 0` — every locked
   * defender shot) tests only its own target and nothing it happens to fly
   * past (Q3): a stray hull must never absorb a guaranteed-hit ball, or
   * "locked means hit" would be a lie whenever a scout crosses the arc. It
   * strikes on geometry, or on the arrival deadline the launch solve stamped
   * into `BallisticFlight.duration` — the same "the lock is the guarantee"
   * rule the boss laser applies to its `lockedCoreIndex`, and the reason a
   * target that changes velocity after launch still takes the hit.
   *
   * A target that died mid-flight resolves to nothing: the shell sails on
   * and splashes down with no damage event (Q3).
   *
   * A **free** shell (every attacker shot) keeps the original behaviour: the
   * first opposing core in entity.index order whose consume radius this
   * frame's motion segment crosses.
   */
  private resolveStruckCore(
    shell: Entity,
    coresInOrder: Entity[],
    faction: string,
    px: number,
    py: number,
    pz: number,
    sx: number,
    sy: number,
    sz: number,
  ): Entity | null {
    const boundIndex = Number(shell.getValue(ShellFaction, 'targetIndex'));
    const boundGeneration = Number(
      shell.getValue(ShellFaction, 'targetGeneration'),
    );
    if (boundIndex >= 0 && boundGeneration >= 0) {
      for (const core of coresInOrder) {
        if (core.index !== boundIndex) continue;
        if (core.generation !== boundGeneration) continue;
        if (String(core.getValue(HitCore, 'faction')) === faction) return null;
        const position = this.corePositions.get(core.index);
        if (!position) return null;
        const radius =
          Number(core.getValue(HitCore, 'radius')) * COMBAT.shellHitRadiusScale;
        if (
          distanceSqToSegment(
            position.x,
            position.y,
            position.z,
            px,
            py,
            pz,
            sx,
            sy,
            sz,
          ) <=
          radius * radius
        ) {
          return core;
        }
        const duration = Number(shell.getValue(BallisticFlight, 'duration'));
        const elapsed = Number(shell.getValue(BallisticFlight, 'elapsed'));
        return duration > 0 && elapsed >= duration ? core : null;
      }
      return null;
    }
    for (const core of coresInOrder) {
      if (String(core.getValue(HitCore, 'faction')) === faction) continue;
      const position = this.corePositions.get(core.index);
      if (!position) continue;
      const radius =
        Number(core.getValue(HitCore, 'radius')) * COMBAT.shellHitRadiusScale;
      // Segment-to-point keeps fast shells from tunnelling through a core.
      if (
        distanceSqToSegment(
          position.x,
          position.y,
          position.z,
          px,
          py,
          pz,
          sx,
          sy,
          sz,
        ) <=
        radius * radius
      ) {
        return core;
      }
    }
    return null;
  }

  /**
   * Charge one hit of damage. The pool is the single truth: reaching zero
   * funnels into `kill`, exactly like any other lethal write (boss laser,
   * chief death light) picked up by the death sweep.
   */
  private applyDamage(
    core: Entity,
    damage: number,
    shooterIndex: number,
    shooterGeneration: number,
  ): void {
    // Attribution is input only: the shooter pair is a plain (index,
    // generation) integer pair, never an entity reference, so it records
    // even when the attacker entity has already been disposed. The Health
    // pool and the kill() ownership stay untouched.
    stampDamageAttribution(core, shooterIndex, shooterGeneration, 'shell');
    const hp = Number(core.getValue(Health, 'current')) - damage;
    core.setValue(Health, 'current', Math.max(0, hp));
    if (hp > 0) return;
    this.kill(core);
  }

  /**
   * Kill a core whose pool is empty. Four paths:
   *
   * - the phase-two pirate chief head (IslewrathChief, task 031) pays the
   *   BossChief bounty, bursts at the citadel top (deck-bounce chunks, no
   *   sink ripple — it dies aboard), disposes, and raises the ChiefDown thin
   *   command: LevelWaveSystem then clears the field and wins the run.
   * - a boss gun turret (BossTurret) pays the flat BOSS_BOUNTY, bursts into
   *   a scaled-down chunk cloud on
   *   the deck (no sink ripple — it dies aboard), and is disposed so the
   *   turret mesh leaves the hull clone. Its ECS children (health bar) tear
   *   down via disqualify. No revival.
   * - any other attacker bursts at the waves, pays, sinks (dispose + ripple).
   * - a defender cannon is tagged Destroyed and hidden.
   */
  private kill(core: Entity): void {
    const at = this.corePositions.get(core.index);
    // One tier read per kill: the spawn site wrote the bounty class onto the
    // core's HitCore; every paying branch below shares this single lookup.
    const reward = String(core.getValue(HitCore, 'reward')) as RewardTier;
    if (core.hasComponent(IslewrathChief)) {
      this.creditKillReward(reward);
      if (at) {
        this.spawnDieBurst(
          at,
          BOSS_CHIEF.burstRatio,
          BOSS_CHIEF.burstFloorY,
          COMBAT.dieBurstFloorBounce,
        );
      }
      core.dispose({ disposeResources: false });
      // Thin command (薄命令): the run is won. The director is the single
      // command bus; LevelWaveSystem consumes ChiefDown next update.
      for (const director of this.queries.directors.entities) {
        director.addComponent(ChiefDown);
        break;
      }
      return;
    }
    if (core.hasComponent(BossTurret)) {
      // Kill bounty: the turret's flat BOSS_BOUNTY, paid into the director's
      // wallet — each turret pays once on death.
      this.creditKillReward(reward);
      if (at) {
        this.spawnDieBurst(
          at,
          BOSS.turretBurstRatio,
          BOSS.turretBurstFloorY,
          COMBAT.dieBurstFloorBounce,
        );
        // A turret is a far bigger kill than a hull hit, so it gets the full
        // explosion treatment on top of the debris: an oversized flash at the
        // core and a wide ember spray that outlives the chunks.
        this.spawnHitFlash(at, COMBAT.hitSparkTurretFlashScale);
        this.spawnSparks(
          at,
          COMBAT.hitSparkDeathCount,
          COMBAT.hitSparkDeathSizeRatio,
          COMBAT.hitSparkDeathDuration,
        );
        // Leave a small flame burning where the turret stood.
        this.spawnWreckFire(at);
      }
      // Keep the shared prototype resources alive: boss parts are prototype
      // clones. dispose() also removes the turret mesh from the hull clone
      // (removeFromParent) and disqualifies it from every query this frame.
      core.dispose({ disposeResources: false });
      return;
    }
    if (String(core.getValue(HitCore, 'faction')) === 'attacker') {
      // Kill bounty: the sunk attacker's reward tier (REWARD_TABLE), paid
      // into the director's wallet — the same pool repairs and builds drain.
      this.creditKillReward(reward);
      if (at) {
        this.spawnDieBurst(
          at,
          COMBAT.dieBurstShipRatio,
          OCEAN.surfaceY - 0.05 - at.y,
          0,
        );
        this.spawnSinkRipple(at.x, at.z);
      }
      // Keep the shared prototype resources alive: ships are prototype
      // clones, and the default resource sweep would free geometry/materials/
      // textures every later spawn clones from.
      core.dispose({ disposeResources: false });
    } else {
      if (at) {
        this.spawnDieBurst(
          at,
          COMBAT.dieBurstCannonRatio,
          -0.085,
          COMBAT.dieBurstFloorBounce,
        );
      }
      core.addComponent(Destroyed);
      if (core.object3D) core.object3D.visible = false;
    }
  }

  /**
   * Pay the dying core's reward-tier bounty into the director's wallet.
   * Runs on the death frame only (never per ship per frame); several kills
   * in one sweep each pay. One flat REWARD_TABLE read per tier — no
   * destruction-order or economy-linked pricing.
   */
  private creditKillReward(tier: RewardTier): void {
    if (tier === RewardTier.None) return;
    const amount = REWARD_TABLE[tier];
    for (const director of this.queries.directors.entities) {
      const money = Number(director.getValue(Wallet, 'money'));
      director.setValue(Wallet, 'money', money + amount);
      return;
    }
  }

  /**
   * Claim a free pooled burst and plant it at the dying unit's core:
   * position, visible, then the `DieBurst` component that both hands
   * animation to DieBurstSystem and (via its synchronous qualify callback)
   * scatters the chunks. Burst behaviour is fully explicit — `sizeRatio`
   * scales the cloud, `floorY` is the rest floor in the pooled mesh's LOCAL
   * space (chunk matrices integrate there, so callers convert once at
   * spawn: the wall top sits slightly below the core so chunks read as
   * resting on the stone, the water line a bit below a sinking hull), and
   * `floorBounce` is the rebound damping. Pool empty: skip silently — a
   * busy battle loses the odd burst, never a hit.
   */
  private spawnDieBurst(
    position: Vector3,
    sizeRatio: number,
    floorY: number,
    floorBounce: number,
  ): void {
    for (const burst of this.queries.freeBursts.entities) {
      if (this.claimedBursts.has(burst.index)) continue;
      // Live guard: another spawn this frame may have claimed it already,
      // since the free-burst query only refreshes next frame.
      if (burst.hasComponent(DieBurst)) continue;
      this.claimedBursts.add(burst.index);
      const object = burst.object3D;
      if (!object) return;
      object.position.copy(position);
      object.visible = true;
      burst.addComponent(DieBurst, {
        duration: COMBAT.dieBurstDuration,
        sizeRatio,
        floorY,
        floorBounce,
      });
      return;
    }
  }

  /**
   * Claim a free pooled flash and land its starting state at the struck
   * core's centre: position, start scale, visible, then the HitFlash tag
   * that hands animation to HitFlashSystem. Pool empty: skip silently — a
   * busy battle loses the odd bloom, never a hit.
   */
  private spawnHitFlash(position: Vector3, peakScale: number): void {
    for (const flash of this.queries.freeFlashes.entities) {
      if (this.claimedFlashes.has(flash.index)) continue;
      // Live guard: another spawn this frame may have claimed it already,
      // since the free-flash query only refreshes next frame.
      if (flash.hasComponent(HitFlash)) continue;
      this.claimedFlashes.add(flash.index);
      const object = flash.object3D;
      if (!object) return;
      object.position.copy(position);
      object.scale.setScalar(COMBAT.hitFlashStartScale * peakScale);
      object.visible = true;
      flash.addComponent(HitFlash, {
        duration: COMBAT.hitFlashDuration,
        peakScale,
      });
      return;
    }
  }

  /**
   * Claim a free pooled spark burst and plant it at the impact point:
   * position, visible, then the `SparkBurst` component that both hands
   * animation to SparkBurstSystem and (via its synchronous qualify callback)
   * scatters the embers. Pool empty: skip silently — a hit never waits on fx.
   */
  private spawnSparks(
    position: Vector3,
    count: number,
    sizeRatio: number,
    duration: number,
  ): void {
    for (const spark of this.queries.freeSparks.entities) {
      if (this.claimedSparks.has(spark.index)) continue;
      if (spark.hasComponent(SparkBurst)) continue;
      this.claimedSparks.add(spark.index);
      const object = spark.object3D;
      if (!object) return;
      object.position.copy(position);
      object.visible = true;
      spark.addComponent(SparkBurst, {
        duration,
        elapsed: 0,
        sizeRatio,
        count,
      });
      return;
    }
  }

  /**
   * Claim a free pooled burning-wreck emitter at the dead turret's position.
   * Unlike the one-shot bursts this one keeps running for its full duration,
   * so it is what actually marks the turret's socket after the debris lands.
   * Pool empty: skip silently.
   */
  private spawnWreckFire(position: Vector3): void {
    for (const emitter of this.queries.freeWreckFires.entities) {
      if (this.claimedWreckFires.has(emitter.index)) continue;
      if (emitter.hasComponent(WreckFire)) continue;
      this.claimedWreckFires.add(emitter.index);
      const object = emitter.object3D;
      if (!object) return;
      object.position.copy(position);
      object.visible = true;
      emitter.addComponent(WreckFire, { sizeRatio: 1 });
      return;
    }
  }

  /**
   * Surface ripple where a ship went down — the same pooled-splash pattern
   * BallisticSystem uses for splash-downs; SplashSystem owns the fade-out.
   * The hull itself is disposed, so the ripple is the sinking's only trace.
   */
  private spawnSinkRipple(x: number, z: number): void {
    const ripple = new Object3D();
    ripple.position.set(x, OCEAN.surfaceY, z);
    this.world
      .createTransformEntity(ripple)
      .addComponent(WakeSource, {
        strength: 1,
        targetStrength: 1,
        radius: COMBAT.splashRadius,
        targetRadius: COMBAT.splashRadius,
        amplitude: COMBAT.splashAmplitude,
        frequency: COMBAT.splashFrequency,
        speed: COMBAT.splashSpeed,
      })
      .addComponent(SplashFade, { duration: COMBAT.splashDuration });
  }
}
