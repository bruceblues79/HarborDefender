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
 *
 * Known limit: elics wraps `generation` at 8 bits (`& 0xff`), so after 256
 * reuses of one index a stale pair can alias a fresh occupant. Unreachable
 * within a shell's flight window (seconds), but rule 2 holds a lock for a
 * long time — S2 must re-validate the resolved entity each frame against the
 * live core query rather than trusting the pair once.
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
 *
 * Two slots are written:
 * - `attacker*` / `source` — always, the most recent hit.
 * - `firstAttacker*` / `firstSource` — only while the slot is still empty.
 *   Rule 2 locks the **first** valid attacker, so a later hit (laser after
 *   shell, or a second shell in the same frame) must never overwrite it.
 *
 * A hit without a shooter identity (index < 0) still advances `serial` and
 * increments `unattributed`, but leaves both attacker slots untouched — an
 * unattributed hit must not consume the "first attacker" slot, and the
 * counter makes a missing stamp visible instead of silent.
 */
export function stampDamageAttribution(
  core: Entity,
  attackerIndex: number,
  attackerGeneration: number,
  source: DamagePath,
): void {
  // Defensive backstop only: all five HitCore spawn points pre-add the
  // component (battle-setup.ts, boss-chief-system.ts, level-wave-system.ts ×3).
  // Adding a component mid-damage-loop would reorder queries, which is
  // exactly what entity-order.ts exists to prevent.
  if (!core.hasComponent(DamageAttribution)) {
    core.addComponent(DamageAttribution);
  }
  const serial = Number(core.getValue(DamageAttribution, 'serial')) + 1;
  core.setValue(DamageAttribution, 'serial', serial);

  if (attackerIndex < 0 || attackerGeneration < 0) {
    core.setValue(
      DamageAttribution,
      'unattributed',
      Number(core.getValue(DamageAttribution, 'unattributed')) + 1,
    );
    return;
  }

  if (Number(core.getValue(DamageAttribution, 'firstAttackerIndex')) === -1) {
    core.setValue(DamageAttribution, 'firstAttackerIndex', attackerIndex);
    core.setValue(
      DamageAttribution,
      'firstAttackerGeneration',
      attackerGeneration,
    );
    core.setValue(DamageAttribution, 'firstSource', source);
  }
  core.setValue(DamageAttribution, 'attackerIndex', attackerIndex);
  core.setValue(DamageAttribution, 'attackerGeneration', attackerGeneration);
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

/**
 * Clear every attribution slot back to "never hit since reset".
 *
 * Required at round boundaries: defender cannons persist across rounds
 * (battle-setup.ts `restoreCannons`), so without this a cannon would carry
 * the previous round's first attacker into the new one and rule 2 could not
 * tell "not hit yet this round" from "hit last round".
 */
export function resetDamageAttribution(core: Entity): void {
  if (!core.hasComponent(DamageAttribution)) return;
  core.setValue(DamageAttribution, 'attackerIndex', -1);
  core.setValue(DamageAttribution, 'attackerGeneration', -1);
  core.setValue(DamageAttribution, 'firstAttackerIndex', -1);
  core.setValue(DamageAttribution, 'firstAttackerGeneration', -1);
  core.setValue(DamageAttribution, 'serial', 0);
  core.setValue(DamageAttribution, 'source', '');
  core.setValue(DamageAttribution, 'firstSource', '');
  core.setValue(DamageAttribution, 'unattributed', 0);
}
