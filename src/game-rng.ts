/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import type { Entity } from '@iwsdk/core';
import { GameRng } from './components.js';

/**
 * Gameplay RNG — deterministic per-entity streams, fully isolated from the
 * presentation RNG (global `Math.random`).
 *
 * Why this exists: gameplay used to draw from the same global `Math.random`
 * stream as particles/audio. Any extra draw — even a purely visual one — or
 * any change to query iteration order (adding an ECS component shifts it)
 * shifted the entire battle sequence, so "gameplay unchanged" could not be
 * proven and baselines were structurally fragile (S1 review finding).
 *
 * Design:
 * - One independent mulberry32 stream per entity, stored in the `GameRng`
 *   component (state: uint32 kept in an Int32 field, plus the seed-generation
 *   marker). The component rides the entity: disposing the entity drops the
 *   stream with it — no system-side map to leak.
 * - Stream seed = derived from (global root seed, entity.index,
 *   entity.generation). Never index alone: entity indices are reused on the
 *   next spawn (S0-3: old 156/gen2 -> new 156/gen3), so a new entity would
 *   inherit the dead entity's sequence.
 * - Seeding is lazy: when the component's `seedVersion` differs from the
 *   module's current seed version, the stream is re-derived from
 *   (rootSeed, index, generation) on its next draw. Re-seeding the run (the
 *   dev fixture's `seed()`) therefore resets every existing stream on next
 *   use without walking the entity list.
 * - The root seed defaults to a per-page-load random value (`crypto`); the
 *   fixture overrides it for deterministic replays. No `Math.random` is ever
 *   read on this path.
 * - Changing `deriveStreamSeed` or the mulberry32 step invalidates every
 *   recorded baseline.
 */

/** Current gameplay root seed (uint32). */
let rootSeed: number = randomRootSeed();

/** Bumped by every seed change; components lazily re-derive on mismatch. */
let seedVersion: number = 0;

/** True once a test/run has pinned the root seed explicitly. */
let pinned = false;

function randomRootSeed(): number {
  const cryptoObj = globalThis.crypto as
    | { getRandomValues?: (array: Uint32Array) => Uint32Array }
    | undefined;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const buffer = new Uint32Array(1);
    cryptoObj.getRandomValues(buffer);
    return buffer[0] >>> 0;
  }
  // Non-browser fallback (never Math.random): time-derived entropy.
  const now = typeof performance !== 'undefined' ? performance.now() : 0;
  return ((Date.now() ^ Math.floor(now * 1000)) >>> 0) || 1;
}

/**
 * Pin the gameplay root seed (all existing streams re-derive lazily on their
 * next draw). Used by the deterministic dev fixture; production leaves the
 * per-load random root seed alone.
 */
export function setGameplaySeed(seed: number): void {
  rootSeed = seed >>> 0;
  seedVersion += 1;
  pinned = true;
}

/** Draw a fresh random root seed (new run entropy); bumps the version. */
export function randomizeGameplaySeed(): void {
  rootSeed = randomRootSeed();
  seedVersion += 1;
  pinned = false;
}

export function getGameplaySeed(): number {
  return rootSeed;
}

export function isGameplaySeedPinned(): boolean {
  return pinned;
}

export function getGameplaySeedVersion(): number {
  return seedVersion;
}

/**
 * Derive a stream seed from the run root seed and the entity identity.
 * Integer mixing only (no float math), so the value is identical across JS
 * engines and platforms for a given (root, index, generation).
 */
export function deriveStreamSeed(
  root: number,
  index: number,
  generation: number,
): number {
  let h = (root ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ ((index + 0x7f4a7c15) >>> 0), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ ((generation + 0x165667b1) >>> 0), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  h = Math.imul(h, 0x2c1b3c6d) >>> 0;
  h = (h ^ (h >>> 12)) >>> 0;
  return h >>> 0;
}

/** One mulberry32 step: advances state and returns a float in [0, 1). */
function stepState(state: number): { state: number; value: number } {
  let a = (state + 0x6d2b79f5) >>> 0;
  let t = a;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return { state: a, value };
}

/**
 * Draw the next gameplay random value in [0, 1) for `entity`.
 * Lazily (re-)derives the stream when the root seed changed.
 */
export function nextGameRandom(entity: Entity): number {
  let state: number;
  const storedVersion = entity.hasComponent(GameRng)
    ? Number(entity.getValue(GameRng, 'seedVersion'))
    : -1;
  if (storedVersion !== seedVersion) {
    state = deriveStreamSeed(rootSeed, entity.index, entity.generation);
    if (!entity.hasComponent(GameRng)) entity.addComponent(GameRng);
  } else {
    state = Number(entity.getValue(GameRng, 'state')) >>> 0;
  }
  const next = stepState(state);
  entity.setValue(GameRng, 'state', next.state | 0);
  entity.setValue(GameRng, 'seedVersion', seedVersion | 0);
  return next.value;
}

/**
 * Pure preview of the first `count` values of the stream an entity with
 * (index, generation) would draw under the current root seed. Never touches
 * component state — used by the dev fixture to prove that index reuse across
 * generations yields a different stream.
 */
export function previewGameStream(
  index: number,
  generation: number,
  count: number,
): number[] {
  let state = deriveStreamSeed(rootSeed, index, generation);
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const next = stepState(state);
    state = next.state;
    out.push(next.value);
  }
  return out;
}

/**
 * Same pure preview as `previewGameStream`, but also returns the mulberry32
 * state **after** each draw. The state chain is what lets a test prove a live
 * entity's stored `GameRng.state` really came from
 * `deriveStreamSeed(rootSeed, index, generation)` rather than from whatever
 * entity previously occupied the index: a real state must appear somewhere in
 * the derived chain, at an offset consistent with the values drawn.
 */
export function previewGameStreamDetailed(
  index: number,
  generation: number,
  count: number,
): { values: number[]; states: number[] } {
  let state = deriveStreamSeed(rootSeed, index, generation);
  const values: number[] = [];
  const states: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const next = stepState(state);
    state = next.state;
    values.push(next.value);
    states.push(next.state);
  }
  return { values, states };
}
