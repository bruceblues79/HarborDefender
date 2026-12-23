/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import type { Entity, World } from '@iwsdk/core';
import { DamageAttribution } from './components.js';

/** Which damage path stamped the attribution. */
export type DamagePath = 'shell' | 'laser' | 'death-light';

/**
 * Resolve an attributed attacker identity safely. Entity indices are reused
 * by the pool (S0-3: old 156/gen2 -> new 156/gen3), so a live entity at
 * `index` only counts when its generation still matches — the stale pair
 * resolves to null instead of the new occupant of the slot.
 */
export function resolveAttacker(
  world: World,
  index: number,
  generation: number,
): Entity | null {
  if (index < 0 || generation < 0) return null;
  const entity = world.entityManager.getEntityByIndex(index);
  if (!entity || !entity.active) return null;
  if (entity.generation !== generation) return null;
  return entity;
}

/**
 * Stamp the attacker identity onto a victim core at the exact moment a
 * damage path writes Health. Only input metadata: Health write and death
 * ownership stay where they already are (death sweep in ShellHitSystem).
 * Unattributed writes (index < 0) leave the previous attribution untouched.
 */
export function stampDamageAttribution(
  core: Entity,
  attackerIndex: number,
  attackerGeneration: number,
  source: DamagePath,
): void {
  if (attackerIndex < 0 || attackerGeneration < 0) return;
  if (!core.hasComponent(DamageAttribution)) {
    core.addComponent(DamageAttribution);
  }
  const serial = Number(core.getValue(DamageAttribution, 'serial')) + 1;
  core.setValue(DamageAttribution, 'attackerIndex', attackerIndex);
  core.setValue(DamageAttribution, 'attackerGeneration', attackerGeneration);
  core.setValue(DamageAttribution, 'serial', serial);
  core.setValue(DamageAttribution, 'source', source);
}

/** Convenience overload for callers that hold the attacker entity. */
export function stampDamageAttributionFromEntity(
  core: Entity,
  attacker: Entity,
  source: DamagePath,
): void {
  stampDamageAttribution(core, attacker.index, attacker.generation, source);
}
