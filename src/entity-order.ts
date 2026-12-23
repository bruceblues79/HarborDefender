/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import type { Entity } from '@iwsdk/core';

/**
 * Stable gameplay iteration order.
 *
 * ECS queries do not guarantee a stable entity order across component
 * add/remove churn: adding one unrelated component can reorder a query
 * (S1 added DamageAttribution and reordered the cannons query, shifting the
 * fire sequence). Every gameplay loop whose order can change an outcome, a
 * pool pick, a floating-point sum or an event order therefore collects the
 * query into a reusable buffer and sorts by entity.index first.
 *
 * Uses a module-level comparator so the hot path does not allocate closures.
 */
export function byEntityIndex(a: Entity, b: Entity): number {
  return a.index - b.index;
}

/** Collect `source` into `buffer`, sort by entity.index, return the buffer. */
export function collectSortedEntities(
  source: Iterable<Entity>,
  buffer: Entity[],
): Entity[] {
  buffer.length = 0;
  for (const entity of source) buffer.push(entity);
  buffer.sort(byEntityIndex);
  return buffer;
}
