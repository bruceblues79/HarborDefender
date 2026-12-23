/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import {
  BoxGeometry,
  createSystem,
  DynamicDrawUsage,
  InstancedMesh,
  MeshBasicMaterial,
  Object3D,
  Vector3,
} from '@iwsdk/core';
import type { Entity } from '@iwsdk/core';
import {
  AimDragging,
  CannonAim,
  Destroyed,
  FireControl,
  GameOver,
  GamePaused,
  Health,
  HitCore,
  LevelDirector,
  TrajectoryPreview,
} from './components.js';
import {
  COMBAT,
  OCEAN,
  OCEAN_FAR_Z,
  TRAJECTORY_PREVIEW,
} from './level-config.js';
import { solveIntercept } from './shell-launch.js';

/** March-sample ceiling: the longest flight (~0.8 s at 0.02 s) stays far under it. */
const MAX_SAMPLES = 160;

const RAD2DEG = 180 / Math.PI;

/** An attacker hit core the guide can designate. Built once on qualify. */
interface GuideTarget {
  readonly index: number;
  readonly generation: number;
  readonly node: Object3D;
  /** World position of the core node, refreshed in place every frame. */
  readonly position: Vector3;
}

/**
 * Aim-drag guide and **designation test** for the cannon weapon layer
 * (plan §4.3).
 *
 * What changed with the weapon-layer switch: the barrel no longer decides
 * where the shell flies. A locked shot is a vacuum intercept solved from the
 * muzzle to the target, so the old test — "march the real arc and see whether
 * a sample touches a core" — was answering a question the game no longer
 * asks, and answering it wrong at the edges: the drag-loaded arc only reached
 * 6.52 m at the bombardier's height while the lock range is 7.5 m, so a
 * target could sit inside the range sphere, be legally lockable, and still
 * show a guide that never turned green.
 *
 * The new test is what the rules layer actually needs (D6: range is the only
 * admission condition, plus the two things that make a designation
 * deliberate):
 *
 * 1. the core is inside `FireControl.range` — 3D distance from the muzzle;
 * 2. the launch it would need is inside the gun's envelope — traverse within
 *    ±`yawRangeDeg`, elevation within `[pitchMinDeg, pitchMaxDeg]`;
 * 3. the barrel is roughly pointing at it — the angle between the muzzle's
 *    bore and the **launch direction this target requires** (not the straight
 *    line of sight: the shot is lobbed, so an aimed barrel is necessarily
 *    elevated above the sight line) is within `COMBAT.aimLockToleranceDeg`.
 *
 * Among the cores that pass, the one the barrel points at most closely wins
 * (ties broken by entity index, so the pick is deterministic).
 *
 * The guide itself is now **presentation**: with a designation it traces the
 * exact vacuum arc the shot will fly to that target; without one it traces
 * the arc the barrel is pointing along, clipped at the range sphere, so the
 * dots always reach as far as the lock can reach. The tint flips on the same
 * `hot` signal the rules layer consumes, and holds for
 * `TRAJECTORY_PREVIEW.hitHoldSec` after the last valid frame so the colour
 * does not strobe while the barrel sweeps across a hull edge — the held
 * candidate is what gets published, so green always means "release locks".
 */
export class TrajectoryPreviewSystem extends createSystem({
  guides: { required: [TrajectoryPreview] },
  guns: { required: [CannonAim], excluded: [Destroyed] },
  // CannonAimSystem stamps AimDragging at its drag-session anchors, so the
  // guide tracks the whole gesture — pointer sliding off the mount mid-drag
  // (browser) or a wandering ray (XR) never drops it, same as the drag.
  aiming: { required: [CannonAim, AimDragging], excluded: [Destroyed] },
  cores: { required: [HitCore, Health], excluded: [Destroyed] },
  directors: { required: [LevelDirector] },
}) {
  /** Muzzle object per gun entity index, resolved once on qualify. */
  private readonly muzzles = new Map<number, Object3D>();
  /** gun_rotate pivot per gun entity index — the bore's rotation centre. */
  private readonly pivots = new Map<number, Object3D>();
  /**
   * Attacker cores this gun could designate, rebuilt on qualify/disqualify
   * only — update() walks this flat array so no Map iteration allocates per
   * frame.
   */
  private readonly targets: GuideTarget[] = [];
  /** Dot-row guide. */
  private mesh: InstancedMesh | null = null;
  /** Shared material: the hit tint is one uniform write per state flip. */
  private material: MeshBasicMaterial | null = null;
  /** True while the guide's last frame designated a target (or the hold runs). */
  private hot = false;
  /** Hold left after the last designating frame — anti-flicker, in seconds. */
  private hotHold = 0;
  /** Candidate published during the hold, so green always means lockable. */
  private heldIndex = -1;
  private heldGeneration = -1;
  /** Scratch transform for composing instance matrices; never allocated. */
  private readonly dummy = new Object3D();
  private readonly muzzlePos = new Vector3();
  private readonly muzzleDir = new Vector3();
  private readonly pivotPos = new Vector3();
  private readonly aimDir = new Vector3();
  private readonly intercept = { vx: 0, vy: 0, vz: 0 };
  /** Preallocated closed-form march buffers: xyz per sample plus the
   * cumulative arc length at each sample, bridging the two passes. */
  private readonly pathPoints = new Float32Array(MAX_SAMPLES * 3);
  private readonly pathLens = new Float32Array(MAX_SAMPLES);

  init(): void {
    const geometry = new BoxGeometry(
      TRAJECTORY_PREVIEW.dotSize,
      TRAJECTORY_PREVIEW.dotSize,
      TRAJECTORY_PREVIEW.dotSize,
    );
    const material = new MeshBasicMaterial({
      color: TRAJECTORY_PREVIEW.color,
      toneMapped: false,
    });
    const mesh = new InstancedMesh(geometry, material, TRAJECTORY_PREVIEW.maxDots);
    // Instance matrices move every frame; skip per-instance culling, whose
    // bounds would otherwise lag the rewritten matrices.
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.count = 0;
    mesh.visible = false;
    this.mesh = mesh;
    this.material = material;
    this.world.createTransformEntity(mesh).addComponent(TrajectoryPreview);

    this.queries.guns.subscribe('qualify', (entity) => {
      const object = entity.object3D;
      const muzzle = object?.getObjectByName('muzzle');
      if (muzzle) this.muzzles.set(entity.index, muzzle);
      const pivot = object?.getObjectByName('gun_rotate');
      if (pivot) this.pivots.set(entity.index, pivot);
    });

    // Targets of a defender shot: attacker cores, resolved exactly like
    // ShellHitSystem (direct child first, nodeName from the component) so the
    // guide's notion of a target matches what the flight will hit.
    this.queries.cores.subscribe('qualify', (entity) => {
      if (String(entity.getValue(HitCore, 'faction')) !== 'attacker') return;
      const object = entity.object3D;
      const coreName = String(entity.getValue(HitCore, 'nodeName'));
      const node =
        object?.children.find((child) => child.name === coreName) ??
        object?.getObjectByName(coreName);
      if (!node) return;
      this.targets.push({
        index: entity.index,
        generation: entity.generation,
        node,
        position: new Vector3(),
      });
    });
    // A sunk ship leaves the query — drop its slot so no disposed node is read.
    this.queries.cores.subscribe('disqualify', (entity) => {
      for (let i = 0; i < this.targets.length; i++) {
        if (this.targets[i].index === entity.index) {
          this.targets.splice(i, 1);
          return;
        }
      }
    });
  }

  update(delta: number): void {
    if (this.paused() || this.over()) {
      this.hide();
      return;
    }
    // Two guns pressed at once (two XR hands): the first query entry wins —
    // one guide, deterministically.
    let dragged: Entity | undefined;
    for (const entity of this.queries.aiming.entities) {
      dragged = entity;
      break;
    }
    const muzzle = dragged ? this.muzzles.get(dragged.index) : undefined;
    if (!dragged || !muzzle || !this.mesh) {
      this.hide();
      return;
    }

    muzzle.getWorldPosition(this.muzzlePos);
    // Object3D.getWorldDirection returns +Z; the barrel fires down its -Z
    // (same convention as CannonFireSystem's launch solve).
    muzzle.getWorldDirection(this.muzzleDir).negate();
    for (let c = 0; c < this.targets.length; c++) {
      // Ships yaw after stopping, so the core moves with them frame to frame.
      this.targets[c].node.getWorldPosition(this.targets[c].position);
    }

    const candidate = this.pickCandidate(dragged);

    // Anti-flicker hold: a designation refreshes the window and the guide
    // keeps the tint — and keeps publishing the same candidate — until it has
    // gone undesignated for the whole window. The tint flips once, on the
    // edge — no lerp, no per-frame colour write.
    if (candidate) {
      this.hotHold = TRAJECTORY_PREVIEW.hitHoldSec;
      this.heldIndex = candidate.index;
      this.heldGeneration = candidate.generation;
    } else if (this.hotHold > 0) {
      this.hotHold -= delta;
      if (this.hotHold <= 0 || !this.isStillLockable(dragged, this.heldIndex, this.heldGeneration)) {
        this.hotHold = 0;
        this.heldIndex = -1;
        this.heldGeneration = -1;
      }
    }
    const hot = this.hotHold > 0 && this.heldIndex >= 0;
    if (hot !== this.hot) {
      this.hot = hot;
      this.material?.color.setHex(
        hot ? TRAJECTORY_PREVIEW.hitColor : TRAJECTORY_PREVIEW.color,
      );
    }
    this.publish(dragged, hot);

    const samples = this.march(dragged, hot);
    this.resample(samples);
  }

  /**
   * The core this drag currently designates, or null. See the class doc for
   * the three gates; the winner is the smallest pointing deviation, ties
   * broken by entity index so the pick never depends on query order.
   */
  private pickCandidate(gun: Entity): GuideTarget | null {
    if (!gun.hasComponent(FireControl) || !gun.hasComponent(CannonAim)) {
      return null;
    }
    const range = Number(gun.getValue(FireControl, 'range'));
    const yawRange = Number(gun.getValue(CannonAim, 'yawRangeDeg'));
    const pitchMin = Number(gun.getValue(CannonAim, 'pitchMinDeg'));
    const pitchMax = Number(gun.getValue(CannonAim, 'pitchMaxDeg'));
    const pivot = this.pivots.get(gun.index);
    if (!pivot) return null;
    pivot.getWorldPosition(this.pivotPos);
    const tolerance = COMBAT.aimLockToleranceDeg;
    let best: GuideTarget | null = null;
    let bestDeviation = Number.POSITIVE_INFINITY;
    for (let c = 0; c < this.targets.length; c++) {
      const target = this.targets[c];
      const dx = target.position.x - this.muzzlePos.x;
      const dy = target.position.y - this.muzzlePos.y;
      const dz = target.position.z - this.muzzlePos.z;
      const distance = Math.hypot(dx, dy, dz);
      // Gate 1 — range is the only admission condition (D6).
      if (distance > range || distance < 1e-6) continue;
      // Gate 2 — the launch this target needs must be inside the envelope.
      const horizontal = Math.hypot(dx, dz);
      if (horizontal < 1e-6) continue;
      const yawDeg =
        Math.atan2(
          -(target.position.x - this.pivotPos.x),
          -(target.position.z - this.pivotPos.z),
        ) * RAD2DEG;
      if (Math.abs(yawDeg) > yawRange) continue;
      const tau = horizontal / COMBAT.defenderInterceptSpeed;
      const vy = dy / tau + 0.5 * COMBAT.gravity * tau;
      const pitchDeg = Math.atan2(vy, COMBAT.defenderInterceptSpeed) * RAD2DEG;
      if (pitchDeg < pitchMin || pitchDeg > pitchMax) continue;
      // Gate 3 — the barrel must be roughly pointing along the launch this
      // target needs. Deliberately **not** the straight line of sight: the
      // shot is a lob, so the bore has to be elevated well above the sight
      // line (a ~6.9 m shot at this horizontal speed needs ~28 deg of
      // elevation while the core sits almost level with the muzzle). A
      // sight-line test therefore rejects every real target — measured 28.6 deg
      // of "deviation" on a perfectly aimed barrel, against an 8 deg
      // tolerance. The required launch direction is the one Gate 2 already
      // solved: horizontal component `defenderInterceptSpeed` along the
      // target's bearing, vertical component `vy`.
      const speed = COMBAT.defenderInterceptSpeed;
      this.aimDir
        .set((speed * dx) / horizontal, vy, (speed * dz) / horizontal)
        .normalize();
      const dot = this.aimDir.dot(this.muzzleDir);
      const deviation = Math.acos(Math.max(-1, Math.min(1, dot))) * RAD2DEG;
      if (deviation > tolerance) continue;
      if (
        deviation < bestDeviation - 1e-9 ||
        (Math.abs(deviation - bestDeviation) <= 1e-9 &&
          best !== null &&
          target.index < best.index)
      ) {
        best = target;
        bestDeviation = deviation;
      }
    }
    return best;
  }

  /** A held candidate stays published only while it is still a legal lock. */
  private isStillLockable(
    gun: Entity,
    index: number,
    generation: number,
  ): boolean {
    if (index < 0 || generation < 0 || !gun.hasComponent(FireControl)) {
      return false;
    }
    const range = Number(gun.getValue(FireControl, 'range'));
    for (let c = 0; c < this.targets.length; c++) {
      const target = this.targets[c];
      if (target.index !== index || target.generation !== generation) continue;
      return this.muzzlePos.distanceTo(target.position) <= range;
    }
    return false;
  }

  /**
   * Hand the designation to the rules layer. Written only while a drag is
   * live: the rules layer reads these ports on the release edge, one frame
   * after the gesture ended, and clears them itself once consumed.
   */
  private publish(gun: Entity, hot: boolean): void {
    if (!gun.hasComponent(FireControl)) return;
    gun.setValue(FireControl, 'aimHot', hot);
    gun.setValue(
      FireControl,
      'aimTargetIndex',
      hot ? this.heldIndex : -1,
    );
    gun.setValue(
      FireControl,
      'aimTargetGeneration',
      hot ? this.heldGeneration : -1,
    );
  }

  /**
   * March the arc into the preallocated buffers and return the sample count.
   *
   * With a designation the arc is the **exact** vacuum flight the shot will
   * fly: same solver, same horizontal speed, same gravity, ending on the
   * target. Without one it is the arc the barrel is pointing along at the
   * same horizontal speed, clipped where it leaves the range sphere — the
   * dots therefore always reach as far as a lock could reach, which is what
   * removes the old "inside the range circle but the line never changes
   * colour" gap.
   */
  private march(gun: Entity, hot: boolean): number {
    const g = COMBAT.gravity;
    const dt = TRAJECTORY_PREVIEW.sampleStep;
    const splashY = OCEAN.surfaceY - COMBAT.splashMargin;
    let vx: number;
    let vy: number;
    let vz: number;
    let duration = 0;
    let clipRange = false;

    const designated = hot ? this.findHeld() : null;
    if (designated) {
      const tau = solveIntercept(
        this.muzzlePos,
        designated.position.x,
        designated.position.y,
        designated.position.z,
        COMBAT.defenderInterceptSpeed,
        g,
        this.intercept,
      );
      if (tau >= 0) {
        vx = this.intercept.vx;
        vy = this.intercept.vy;
        vz = this.intercept.vz;
        duration = tau;
      } else {
        return 0;
      }
    } else {
      const horizontal = Math.hypot(this.muzzleDir.x, this.muzzleDir.z);
      if (horizontal < 1e-6) return 0;
      const speed = COMBAT.defenderInterceptSpeed;
      vx = (this.muzzleDir.x / horizontal) * speed;
      vz = (this.muzzleDir.z / horizontal) * speed;
      vy = speed * (this.muzzleDir.y / horizontal);
      clipRange = gun.hasComponent(FireControl);
    }

    const range = gun.hasComponent(FireControl)
      ? Number(gun.getValue(FireControl, 'range'))
      : Number.POSITIVE_INFINITY;
    this.pathPoints[0] = this.muzzlePos.x;
    this.pathPoints[1] = this.muzzlePos.y;
    this.pathPoints[2] = this.muzzlePos.z;
    this.pathLens[0] = 0;
    let samples = 1;
    for (let i = 1; i < MAX_SAMPLES; i++) {
      let t = i * dt;
      let last = false;
      if (duration > 0 && t >= duration) {
        t = duration;
        last = true;
      }
      const px = this.muzzlePos.x + vx * t;
      const py = this.muzzlePos.y + vy * t - 0.5 * g * t * t;
      const pz = this.muzzlePos.z + vz * t;
      if (py <= splashY) break;
      if (pz <= OCEAN_FAR_Z) break;
      if (
        clipRange &&
        Math.hypot(
          px - this.muzzlePos.x,
          py - this.muzzlePos.y,
          pz - this.muzzlePos.z,
        ) >= range
      ) {
        break;
      }
      const o = samples * 3;
      const p = (samples - 1) * 3;
      this.pathLens[samples] =
        this.pathLens[samples - 1] +
        Math.hypot(
          px - this.pathPoints[p],
          py - this.pathPoints[p + 1],
          pz - this.pathPoints[p + 2],
        );
      this.pathPoints[o] = px;
      this.pathPoints[o + 1] = py;
      this.pathPoints[o + 2] = pz;
      samples++;
      if (last) break;
    }
    return samples;
  }

  private findHeld(): GuideTarget | null {
    for (let c = 0; c < this.targets.length; c++) {
      const target = this.targets[c];
      if (target.index !== this.heldIndex) continue;
      if (target.generation !== this.heldGeneration) continue;
      return target;
    }
    return null;
  }

  /**
   * Resample the arc uniformly — one dot every stepDistance metres of path
   * length, linearly interpolated between march samples — so gaps never
   * bunch. The size taper rides along: dotScaleNear at the muzzle growing
   * linearly to full size at the far end. Scale-only, no alpha.
   */
  private resample(samples: number): void {
    if (!this.mesh) return;
    let count = Math.min(
      TRAJECTORY_PREVIEW.maxDots,
      Math.floor(this.pathLens[samples - 1] / TRAJECTORY_PREVIEW.stepDistance),
    );
    if (count > 0 && samples > 1) {
      const near = TRAJECTORY_PREVIEW.dotScaleNear;
      const last = Math.max(1, count - 1);
      let seg = 1;
      for (let i = 0; i < count; i++) {
        const target = (i + 1) * TRAJECTORY_PREVIEW.stepDistance;
        while (seg < samples - 1 && this.pathLens[seg] < target) seg++;
        const s0 = this.pathLens[seg - 1];
        const s1 = this.pathLens[seg];
        const f = s1 > s0 ? (target - s0) / (s1 - s0) : 0;
        const a = (seg - 1) * 3;
        const b = seg * 3;
        const s = near + (1 - near) * (i / last);
        this.dummy.position.set(
          this.pathPoints[a] + (this.pathPoints[b] - this.pathPoints[a]) * f,
          this.pathPoints[a + 1] +
            (this.pathPoints[b + 1] - this.pathPoints[a + 1]) * f,
          this.pathPoints[a + 2] +
            (this.pathPoints[b + 2] - this.pathPoints[a + 2]) * f,
        );
        this.dummy.scale.setScalar(s);
        this.dummy.updateMatrix();
        this.mesh.setMatrixAt(i, this.dummy.matrix);
      }
    }
    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.visible = count > 0;
  }

  /** Drop the guide when no gun is being dragged (or while paused / over). */
  private hide(): void {
    if (this.mesh?.visible) this.mesh.visible = false;
    // Reset the tint with the guide, so the next drag never starts green.
    // The FireControl ports are deliberately left alone: the rules layer
    // reads them on the release edge, one frame after this runs.
    if (this.hot) {
      this.hot = false;
      this.hotHold = 0;
      this.heldIndex = -1;
      this.heldGeneration = -1;
      this.material?.color.setHex(TRAJECTORY_PREVIEW.color);
    }
  }

  /** True while the pause-menu tag sits on the director entity. */
  private paused(): boolean {
    for (const director of this.queries.directors.entities) {
      return director.hasComponent(GamePaused);
    }
    return false;
  }

  /** True once the run has ended — the guide goes down with the guns. */
  private over(): boolean {
    for (const director of this.queries.directors.entities) {
      return director.hasComponent(GameOver);
    }
    return false;
  }
}
