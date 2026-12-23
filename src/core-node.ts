/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { Vector3 } from '@iwsdk/core';
import type { Entity, Object3D } from '@iwsdk/core';
import { HitCore } from './components.js';

/**
 * Resolve the hit-core node of a combatant.
 *
 * Preference for a DIRECT child stays: a deep-first search could bind a
 * whole-ship entity to a nested turret core instead of the hull's. GLTFLoader
 * de-duplicates same-name nodes with numeric suffixes, so multi-seat assets
 * carry unique names and the exact find resolves.
 *
 * Shared by every consumer that needs a core's world position — the fire
 * control rules layer, the locked-shell launch solve and the hit sweep —
 * so "which node is the core" has exactly one answer.
 */
export function findCoreNode(entity: Entity): Object3D | null {
  const object = entity.object3D;
  if (!object) return null;
  const coreName = String(entity.getValue(HitCore, 'nodeName'));
  return (
    object.children.find((child) => child.name === coreName) ??
    object.getObjectByName(coreName) ??
    null
  );
}

/** World position of `entity`'s hit core; false when it has no resolvable node. */
export function readCoreWorldPosition(
  entity: Entity,
  out: Vector3,
): boolean {
  const node = findCoreNode(entity);
  if (!node) return false;
  node.getWorldPosition(out);
  return true;
}

/**
 * Finite-difference velocity of live hit cores.
 *
 * Why not read `ShipMovement`: the velocity a shell must lead is the velocity
 * of the **core node**, and a core does not always ride the entity that owns
 * the movement component. Boss turrets and the laser are child entities of
 * the hull — they carry no `ShipMovement` of their own, yet their cores
 * travel with the hull while it sails in. Reading the component would need a
 * carrier lookup per part type; sampling the node handles hull children,
 * blocked ships, yawing hulls and anything added later with no special cases.
 *
 * Records are keyed by entity index and guarded by generation, so a reused
 * index never inherits the previous occupant's motion. Sampling allocates
 * nothing after the first sighting of an index.
 */
export class CoreMotionTracker {
  private readonly records = new Map<
    number,
    {
      generation: number;
      x: number;
      y: number;
      z: number;
      primed: boolean;
      vx: number;
      vy: number;
      vz: number;
    }
  >();

  /**
   * Feed this frame's core position and read its velocity into `out`.
   * `dt` <= 0 (or a first sighting) yields zero velocity rather than a
   * garbage spike. Call exactly once per core per frame — a second call in
   * the same frame would divide the same displacement twice.
   */
  sample(
    entity: Entity,
    x: number,
    y: number,
    z: number,
    dt: number,
    out: Vector3,
  ): void {
    let record = this.records.get(entity.index);
    if (!record || record.generation !== entity.generation) {
      record = {
        generation: entity.generation,
        x,
        y,
        z,
        primed: false,
        vx: 0,
        vy: 0,
        vz: 0,
      };
      this.records.set(entity.index, record);
    }
    if (!record.primed || dt <= 0) {
      record.vx = 0;
      record.vy = 0;
      record.vz = 0;
    } else {
      record.vx = (x - record.x) / dt;
      record.vy = (y - record.y) / dt;
      record.vz = (z - record.z) / dt;
    }
    record.x = x;
    record.y = y;
    record.z = z;
    record.primed = true;
    out.set(record.vx, record.vy, record.vz);
  }

  /**
   * Last sampled velocity of `entity`; false when it has never been sampled
   * or its slot now holds a different generation. Read-only — safe to call
   * any number of times per frame.
   */
  read(entity: Entity, out: Vector3): boolean {
    const record = this.records.get(entity.index);
    if (!record || record.generation !== entity.generation) return false;
    out.set(record.vx, record.vy, record.vz);
    return true;
  }

  /** Forget an index (its core left the live query). */
  forget(index: number): void {
    this.records.delete(index);
  }

  /** Drop every record (round reset / re-entry). */
  clear(): void {
    this.records.clear();
  }
}
