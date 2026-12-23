/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { createSystem, Vector3 } from '@iwsdk/core';
import type { Entity, Object3D } from '@iwsdk/core';
import {
  AimDragging,
  CannonAim,
  CannonFire,
  DamageAttribution,
  Destroyed,
  FireControl,
  GameOver,
  GamePaused,
  HitCore,
  LevelDirector,
} from './components.js';
import { COMBAT } from './level-config.js';
import { readCoreWorldPosition } from './core-node.js';
import { resolveAttacker } from './damage-attribution.js';
import { collectSortedEntities } from './entity-order.js';

const RAD2DEG = 180 / Math.PI;

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

/** Move `current` toward `target` by at most `maxStep`. */
function approach(current: number, target: number, maxStep: number): number {
  const delta = target - current;
  if (Math.abs(delta) <= maxStep) return target;
  return current + Math.sign(delta) * maxStep;
}

/** Drop the weapon aim layer's designation ports (rules layer owns the clear). */
export function clearAimPorts(entity: Entity): void {
  if (!entity.hasComponent(FireControl)) return;
  entity.setValue(FireControl, 'aimHot', false);
  entity.setValue(FireControl, 'aimTargetIndex', -1);
  entity.setValue(FireControl, 'aimTargetGeneration', -1);
}

/**
 * Return a cannon to rule 1: no lock, no pending attacker, nothing consumed.
 *
 * Required at every round boundary. Cannons persist across rounds
 * (`battle-setup.ts` `restoreCannons`), so without this a cannon would enter
 * the new round still holding the previous round's lock — or, worse, still
 * holding the previous round's `seenSerial`, which would make the first hit
 * of the new round look already-consumed and silently disable rule 2.
 */
export function resetFireControl(entity: Entity): void {
  if (!entity.hasComponent(FireControl)) return;
  entity.setValue(FireControl, 'state', 'idle');
  entity.setValue(FireControl, 'lockKind', 'none');
  entity.setValue(FireControl, 'targetIndex', -1);
  entity.setValue(FireControl, 'targetGeneration', -1);
  entity.setValue(FireControl, 'pendingAttackerIndex', -1);
  entity.setValue(FireControl, 'pendingAttackerGeneration', -1);
  entity.setValue(FireControl, 'seenSerial', 0);
  clearAimPorts(entity);
}

/**
 * The defender fire-control **rules layer** (plan §4.2).
 *
 * Weapon agnostic by construction: this system decides *what is locked* and
 * *who may fire*, never how a shell flies or how a hit is decided. The
 * cannon's parabola, its designation test and its guaranteed-hit launch all
 * live in the weapon layer (`trajectory-preview-system.ts`,
 * `cannon-fire-system.ts`, `shell-hit-system.ts`).
 *
 * Three rules, one state machine:
 *
 * - **rule 1** — `idle` never fires. The fire gate in CannonFireSystem reads
 *   `state`, so "cooldown reached zero" no longer means "shoot".
 * - **rule 2** — on a fresh damage serial while `idle`, lock the attacker that
 *   dealt it and keep that lock until the target dies. Later hits never
 *   retarget. After the target dies the cannon is `idle` again and the *next*
 *   hit locks a new one.
 * - **rule 3** — releasing an aim drag while the weapon aim layer reports a
 *   designation takes the lock **unconditionally** (D2: the only way out of a
 *   rule 2 lock on a boss turret) and later hits are ignored until that
 *   target dies.
 *
 * Two ownership rules this system depends on:
 *
 * 1. **Drag beats auto-track.** While `AimDragging` is on the cannon the
 *    rules layer writes nothing to `CannonAim` and changes no state — the
 *    drag owns the barrel (D5) and hits only accumulate into `pending*`
 *    (Q1). CannonAimSystem writes `CannonAim` from drag input only, so the
 *    two writers never overlap and "whoever writes last" is never the rule.
 * 2. **The rules layer clears the aim ports, not the aim layer.** See the
 *    `FireControl` doc comment: the XR release tears the drag tag down at
 *    priority 8 and the aim layer runs at priority 9 in the same frame, so
 *    an aim-layer clear would race the value this system reads at priority 7
 *    on the next frame.
 *
 * Range (D3/D4/D6) is the only admission condition: a lock is refused while
 * the target's core sits outside `FireControl.range`, measured as the 3D
 * distance from the **live muzzle** — the point the shell actually starts
 * from. The barrel pose moves the muzzle by at most the bore length, and
 * auto-tracking rotates the bore *toward* the target, so tracking can only
 * shorten that distance; `plan/verify/11-range-admission.mjs` proves the
 * worst case over every berth and every bore direction stays inside 7.5 m.
 */
export class FireControlSystem extends createSystem({
  cannons: { required: [FireControl, CannonFire], excluded: [Destroyed] },
  cores: { required: [HitCore], excluded: [Destroyed] },
  directors: { required: [LevelDirector] },
}) {
  /** gun_rotate pivot per cannon entity index — the bore's rotation centre. */
  private readonly pivots = new Map<number, Object3D>();
  /** Muzzle per cannon entity index — the range reference and launch point. */
  private readonly muzzles = new Map<number, Object3D>();
  /** Cannons whose previous frame was inside a drag session. */
  private readonly wasDragging = new Set<number>();
  private readonly sortedCannons: Entity[] = [];
  private readonly muzzlePos = new Vector3();
  private readonly pivotPos = new Vector3();
  private readonly corePos = new Vector3();
  private readonly targetPos = new Vector3();

  init(): void {
    this.queries.cannons.subscribe('qualify', (entity) => {
      const object = entity.object3D;
      const pivot = object?.getObjectByName('gun_rotate');
      const muzzle = object?.getObjectByName('muzzle');
      if (pivot) this.pivots.set(entity.index, pivot);
      if (muzzle) this.muzzles.set(entity.index, muzzle);
    });
    // A unit leaving the registry must not leave a drag edge behind: the
    // next occupant of the index would inherit a phantom release.
    this.queries.cannons.subscribe('disqualify', (entity) => {
      this.pivots.delete(entity.index);
      this.muzzles.delete(entity.index);
      this.wasDragging.delete(entity.index);
    });
  }

  update(delta: number): void {
    // Same gates as the fire rhythm: before START the guns are scenery, the
    // pause menu freezes the rules with the simulation, and a finished run
    // holds every lock where it stands.
    if (this.paused() || this.over() || !this.gameRunning()) return;
    for (const cannon of collectSortedEntities(
      this.queries.cannons.entities,
      this.sortedCannons,
    )) {
      this.step(cannon, delta);
    }
  }

  private step(cannon: Entity, delta: number): void {
    const dragging = cannon.hasComponent(AimDragging);
    const wasDragging = this.wasDragging.has(cannon.index);
    if (dragging && !wasDragging) {
      // Drag start: drop the previous gesture's designation and pending
      // attacker so a stale candidate can never decide this gesture's release.
      clearAimPorts(cannon);
      this.setPending(cannon, -1, -1);
    }

    // Rule 2's input. The serial edge is what makes "the first enemy that hit
    // me" mean "the first since my last lock ended" rather than "the first
    // since the round began": the first-attacker slot is written once per
    // reset and never overwritten, so after its target dies it would keep
    // pointing at a corpse.
    if (cannon.hasComponent(DamageAttribution)) {
      const serial = Number(cannon.getValue(DamageAttribution, 'serial'));
      const seen = Number(cannon.getValue(FireControl, 'seenSerial'));
      if (serial > seen) {
        cannon.setValue(FireControl, 'seenSerial', serial);
        const attackerIndex = Number(
          cannon.getValue(DamageAttribution, 'attackerIndex'),
        );
        const attackerGeneration = Number(
          cannon.getValue(DamageAttribution, 'attackerGeneration'),
        );
        if (dragging || wasDragging) {
          // Q1: hits inside a drag session (including the release frame)
          // only accumulate into pending — no state change, no retarget.
          if (
            Number(cannon.getValue(FireControl, 'pendingAttackerIndex')) === -1
          ) {
            const attacker = this.resolveLockable(
              cannon,
              attackerIndex,
              attackerGeneration,
            );
            if (attacker) this.setPending(cannon, attacker.index, attacker.generation);
          }
        } else if (String(cannon.getValue(FireControl, 'state')) === 'idle') {
          const attacker = this.resolveLockable(
            cannon,
            attackerIndex,
            attackerGeneration,
          );
          if (attacker) this.lock(cannon, 'retaliate', attacker);
        }
        // retaliate / manual: a hit changes nothing — rule 2 never retargets
        // mid-lock and rule 3 ignores hits outright.
      }
    }

    if (dragging) {
      this.wasDragging.add(cannon.index);
      // D5: auto attack is suspended for the whole gesture, the lock is
      // frozen, and the barrel belongs to the drag — no tracking write.
      return;
    }

    if (wasDragging) {
      this.wasDragging.delete(cannon.index);
      this.settleRelease(cannon);
    }

    // The lock holds a live entity, never a snapshot: re-resolve the pair
    // against the live core query every frame, and drop the lock the moment
    // the target dies or leaves range.
    this.revalidate(cannon);

    if (String(cannon.getValue(FireControl, 'state')) !== 'idle') {
      this.track(cannon, delta);
    }
  }

  /**
   * Release edge (Q1). A valid designation takes the lock unconditionally;
   * otherwise an `idle` cannon falls back to the pending attacker, and a
   * cannon that already holds a lock keeps it.
   */
  private settleRelease(cannon: Entity): void {
    if (cannon.getValue(FireControl, 'aimHot')) {
      const target = this.resolveLockable(
        cannon,
        Number(cannon.getValue(FireControl, 'aimTargetIndex')),
        Number(cannon.getValue(FireControl, 'aimTargetGeneration')),
      );
      if (target) {
        this.lock(cannon, 'manual', target);
        this.setPending(cannon, -1, -1);
        clearAimPorts(cannon);
        return;
      }
    }
    if (String(cannon.getValue(FireControl, 'state')) === 'idle') {
      const pending = this.resolveLockable(
        cannon,
        Number(cannon.getValue(FireControl, 'pendingAttackerIndex')),
        Number(cannon.getValue(FireControl, 'pendingAttackerGeneration')),
      );
      if (pending) this.lock(cannon, 'retaliate', pending);
    }
    this.setPending(cannon, -1, -1);
    clearAimPorts(cannon);
  }

  /** Drop a lock whose target died, was replaced in its slot, or left range. */
  private revalidate(cannon: Entity): void {
    if (String(cannon.getValue(FireControl, 'state')) === 'idle') return;
    // An airspace lock (D8) has no entity to validate; the weapon layer owns
    // whatever volume it designates.
    if (String(cannon.getValue(FireControl, 'lockKind')) !== 'entity') return;
    const target = this.resolveLockable(
      cannon,
      Number(cannon.getValue(FireControl, 'targetIndex')),
      Number(cannon.getValue(FireControl, 'targetGeneration')),
    );
    if (!target) this.unlock(cannon);
  }

  /**
   * Ease the barrel onto the solved launch direction. Presentation only: the
   * launch is solved from the muzzle to the target, so a barrel that has not
   * arrived yet still fires a shell that hits. The slew keeps the hand-off
   * from reading as a snap.
   */
  private track(cannon: Entity, delta: number): void {
    const pivot = this.pivots.get(cannon.index);
    if (!pivot || !cannon.hasComponent(CannonAim)) return;
    const target = resolveAttacker(
      this.world,
      Number(cannon.getValue(FireControl, 'targetIndex')),
      Number(cannon.getValue(FireControl, 'targetGeneration')),
    );
    if (!target || !readCoreWorldPosition(target, this.targetPos)) return;
    pivot.getWorldPosition(this.pivotPos);
    const dx = this.targetPos.x - this.pivotPos.x;
    const dy = this.targetPos.y - this.pivotPos.y;
    const dz = this.targetPos.z - this.pivotPos.z;
    const horizontal = Math.hypot(dx, dz);
    if (horizontal < 1e-6) return;
    // Same vacuum solve the launch uses, so the barrel points where the
    // shell will actually leave.
    const tau = horizontal / COMBAT.defenderInterceptSpeed;
    const vy = dy / tau + 0.5 * COMBAT.gravity * tau;
    // City-gun convention: the bore points down local -Z, so the root yaw
    // that points it at (dx, dz) is atan2(-dx, -dz).
    const wantYaw = Math.atan2(-dx, -dz) * RAD2DEG;
    const wantPitch = Math.atan2(vy, COMBAT.defenderInterceptSpeed) * RAD2DEG;
    const yawRange = Number(cannon.getValue(CannonAim, 'yawRangeDeg'));
    const stepDeg = COMBAT.autoAimDegPerSec * delta;
    cannon.setValue(
      CannonAim,
      'yawDeg',
      approach(
        Number(cannon.getValue(CannonAim, 'yawDeg')),
        clamp(wantYaw, -yawRange, yawRange),
        stepDeg,
      ),
    );
    cannon.setValue(
      CannonAim,
      'pitchDeg',
      approach(
        Number(cannon.getValue(CannonAim, 'pitchDeg')),
        clamp(
          wantPitch,
          Number(cannon.getValue(CannonAim, 'pitchMinDeg')),
          Number(cannon.getValue(CannonAim, 'pitchMaxDeg')),
        ),
        stepDeg,
      ),
    );
  }

  /**
   * Resolve a `(index, generation)` pair into a target this cannon may lock,
   * or null. Three gates, in order: the pair still names a live entity
   * (indices are reused), that entity is a live attacker hit core, and its
   * core sits inside the cannon's range.
   */
  private resolveLockable(
    cannon: Entity,
    index: number,
    generation: number,
  ): Entity | null {
    if (index < 0 || generation < 0) return null;
    const entity = resolveAttacker(this.world, index, generation);
    if (!entity || !this.isLiveAttackerCore(entity)) return null;
    if (!this.inRange(cannon, entity)) return null;
    return entity;
  }

  /**
   * Whether `entity` is an attacker hit core in the live query. The query's
   * `Destroyed` exclusion and the entity's disposal both show up here, which
   * is what makes a dead target stop being lockable on the very next frame.
   */
  private isLiveAttackerCore(entity: Entity): boolean {
    for (const core of this.queries.cores.entities) {
      if (core.index !== entity.index) continue;
      if (core.generation !== entity.generation) continue;
      return String(core.getValue(HitCore, 'faction')) === 'attacker';
    }
    return false;
  }

  private inRange(cannon: Entity, target: Entity): boolean {
    const muzzle = this.muzzles.get(cannon.index);
    if (!muzzle) return false;
    muzzle.getWorldPosition(this.muzzlePos);
    if (!readCoreWorldPosition(target, this.corePos)) return false;
    return (
      this.muzzlePos.distanceTo(this.corePos) <=
      Number(cannon.getValue(FireControl, 'range'))
    );
  }

  private lock(cannon: Entity, state: string, target: Entity): void {
    cannon.setValue(FireControl, 'state', state);
    cannon.setValue(FireControl, 'lockKind', 'entity');
    cannon.setValue(FireControl, 'targetIndex', target.index);
    cannon.setValue(FireControl, 'targetGeneration', target.generation);
  }

  private unlock(cannon: Entity): void {
    cannon.setValue(FireControl, 'state', 'idle');
    cannon.setValue(FireControl, 'lockKind', 'none');
    cannon.setValue(FireControl, 'targetIndex', -1);
    cannon.setValue(FireControl, 'targetGeneration', -1);
  }

  private setPending(cannon: Entity, index: number, generation: number): void {
    cannon.setValue(FireControl, 'pendingAttackerIndex', index);
    cannon.setValue(FireControl, 'pendingAttackerGeneration', generation);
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

  /** True once the run has ended (victory or defeat) — locks freeze. */
  private over(): boolean {
    for (const director of this.queries.directors.entities) {
      return director.hasComponent(GameOver);
    }
    return false;
  }
}
