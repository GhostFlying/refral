import { expect, it, vi } from 'vitest';
import { GL } from '@refral/core-api';
import type { AttributeSnapshot, DrawOperation } from '@refral/core-api';
import { GeometryCache, VertexPrefixPlanner } from './geometry-cache';
import type { VertexPrefix } from './geometry-cache';

function stream(size: number): GPUBuffer { return { size } as GPUBuffer; }

const cacheBytes = 32 * 1024 * 1024;
const maxBufferBytes = 256 * 1024 * 1024;
const entryLimit = 512;
const floatTypes = [GL.FLOAT, GL.FLOAT_VEC2, GL.FLOAT_VEC3, GL.FLOAT_VEC4];

function attribute(bufferVersion: string, components: number, available: number,
  layout: Partial<AttributeSnapshot> = {}): AttributeSnapshot {
  return {
    location: 0, shaderType: floatTypes[components - 1]!, size: components, type: GL.FLOAT,
    normalized: false, stride: 0, offset: 0, constant: [],
    // No large allocation is needed to test the planner's byte accounting.
    data: { byteLength: available * components * 4 } as Uint8Array, bufferVersion, ...layout,
  };
}

function arrayDraw(attributes: AttributeSnapshot[], first: number, vertexCount: number) {
  return { attributes, first, vertexCount, mode: GL.TRIANGLES as DrawOperation['mode'], indices: null };
}

function contiguousPlan(planner: VertexPrefixPlanner, attributes: AttributeSnapshot[], requested: number) {
  expect(planner.plan(arrayDraw(attributes, 0, requested - 3))).toBeUndefined();
  return planner.plan(arrayDraw(attributes, requested - 3, requested));
}

function expectAdmitted(prefixes: (VertexPrefix | undefined)[], byteLimit: number, entries: number, sizes: number[]) {
  const retain = vi.fn();
  const cache = new GeometryCache(byteLimit, entries, retain, vi.fn());
  const lookup = (prefix: VertexPrefix, buffer?: GPUBuffer) => {
    const { attribute: a, vertices, components } = prefix;
    if (buffer) cache.use(a.bufferVersion!, buffer, a.type, vertices, components, a.size, a.stride, a.offset, a.normalized);
    else return cache.get(a.bufferVersion!, a.type, vertices, components, a.size, a.stride, a.offset, a.normalized);
  };
  cache.beginDraw();
  for (const prefix of prefixes) {
    if (prefix && !lookup(prefix)) lookup(prefix, stream(prefix.vertices * prefix.components * 4));
  }
  expect(cache.endDraw()).toBe(true);
  expect(retain.mock.calls.map(([buffer]) => buffer.size)).toEqual(sizes);
  cache.beginDraw();
  for (const prefix of prefixes) {
    if (prefix) expect(lookup(prefix)?.size).toBe(prefix.vertices * prefix.components * 4);
  }
  expect(cache.endDraw()).toBe(true);
}

it('admits the exact 33,554,424-byte vec3 stream without growing past 32 MiB', () => {
  const requested = 2_796_202;
  const planner = new VertexPrefixPlanner(cacheBytes, entryLimit, maxBufferBytes);
  const prefixes = contiguousPlan(planner, [attribute('a', 3, 2_801_664)], requested)!;
  expect(prefixes[0]?.vertices).toBe(requested);
  expectAdmitted(prefixes, cacheBytes, entryLimit, [33_554_424]);
});

it('shares the remaining 32 MiB budget among distinct streams and charges duplicates once', () => {
  const requested = 1_198_371;
  const vec4 = attribute('a', 4, requested + 1);
  const vec3 = attribute('a', 3, requested + 100); // Same version, different packed layout.
  const planner = new VertexPrefixPlanner(cacheBytes, 2, maxBufferBytes);
  const prefixes = contiguousPlan(planner, [vec4, vec3, { ...vec3, location: 7 }], requested)!;
  expect(prefixes.map(prefix => prefix?.vertices)).toEqual([requested + 1, requested + 2, requested + 2]);
  expect(prefixes[1]).toBe(prefixes[2]);
  expectAdmitted(prefixes, cacheBytes, 2, [19_173_952, 14_380_476]);
});

it('does not split duplicate keys when only one ordinal is eligible to grow', () => {
  const planner = new VertexPrefixPlanner(1024, 1, maxBufferBytes);
  const input = attribute('a', 3, 32);
  planner.plan(arrayDraw([input, { ...input, bufferVersion: 'old' }], 0, 6));
  const prefixes = planner.plan(arrayDraw([input, { ...input, location: 1 }], 6, 9))!;
  expect(prefixes.map(prefix => prefix?.vertices)).toEqual([9, 9]);
  expect(prefixes[0]).toBe(prefixes[1]);
  expectAdmitted(prefixes, 1024, 1, [108]);
});

it('keeps the requested lengths when the exact working set exceeds the byte or entry limit', () => {
  const planner = new VertexPrefixPlanner(cacheBytes, entryLimit, maxBufferBytes);
  const requested = 2_097_153;
  const inputs = [attribute('a', 3, requested + 100), attribute('b', 1, requested + 100)];
  expect(contiguousPlan(planner, inputs, requested)).toBeUndefined();
  expect(contiguousPlan(new VertexPrefixPlanner(cacheBytes, 1, maxBufferBytes), inputs, 9)).toBeUndefined();
});

it('bounds eligible growth by the bucket, last complete source vertex and device packed size', () => {
  const strided = attribute('a', 3, 0, {
    type: GL.BYTE, size: 2, normalized: true, stride: 4, offset: 1, data: new Uint8Array(39),
  });
  const full = attribute('b', 3, 32);
  const plan = (input: AttributeSnapshot, maxBytes: number) =>
    contiguousPlan(new VertexPrefixPlanner(cacheBytes, entryLimit, maxBytes), [input], 9)?.[0]?.vertices;
  expect(plan(full, maxBufferBytes)).toBe(16);
  expect(plan(strided, 132)).toBe(10);
  expect(plan(full, 132)).toBe(11);
  expect(plan(full, 96)).toBe(9);
});

it('does not speculate on sparse ranges, first-zero draws, unkeyed attributes or changed versions', () => {
  const planner = new VertexPrefixPlanner(cacheBytes, entryLimit, maxBufferBytes);
  const stable = attribute('a', 3, 64);
  const changed = attribute('b', 3, 64);
  expect(planner.plan(arrayDraw([stable, changed], 0, 3))).toBeUndefined();
  expect(planner.plan(arrayDraw([stable, changed], 9, 12))).toBeUndefined();
  const constant = { ...stable, bufferVersion: undefined, data: null };
  const next = [stable, { ...changed, bufferVersion: 'new' }, constant];
  expect(planner.plan(arrayDraw(next, 12, 15))?.map(prefix => prefix?.vertices)).toEqual([16, 15, undefined]);
  expect(planner.plan(arrayDraw(next, 0, 3))).toBeUndefined();
  planner.clear();
  expect(planner.plan(arrayDraw(next, 3, 6))).toBeUndefined();
});

it('breaks array contiguity across indexed and point draws', () => {
  const planner = new VertexPrefixPlanner(cacheBytes, entryLimit, maxBufferBytes);
  const attrs = [attribute('a', 3, 32)];
  for (const nonArray of [
    { ...arrayDraw(attrs, 6, 9), indices: { data: new Uint8Array([6, 7, 8]), type: GL.UNSIGNED_BYTE, offset: 0 } },
    { ...arrayDraw(attrs, 6, 9), mode: GL.POINTS as DrawOperation['mode'] },
  ]) {
    planner.plan(arrayDraw(attrs, 0, 6));
    expect(planner.plan(nonArray)).toBeUndefined();
    expect(planner.plan(arrayDraw(attrs, 6, 9))).toBeUndefined();
    expect(planner.plan(arrayDraw(attrs, 9, 12))?.[0]?.vertices).toBe(16);
  }
});

it('keeps the current draw streams when a new stream requires eviction', () => {
  const retain = vi.fn();
  const retire = vi.fn();
  const cache = new GeometryCache(16, 4, retain, retire);
  const position = stream(4), normal = stream(4), old = stream(8), color = stream(8);
  cache.beginDraw();
  cache.use('position', position);
  cache.use('normal', normal);
  cache.use('old', old);
  expect(cache.endDraw()).toBe(true);

  cache.beginDraw();
  expect(cache.get('position')).toBe(position);
  cache.use('color', color);
  expect(cache.get('color')).toBe(color);
  expect(cache.get('normal')).toBe(normal);
  expect(cache.endDraw()).toBe(true);

  expect(retire.mock.calls).toEqual([[old]]);
  expect(retain.mock.calls).toEqual([[position], [normal], [old], [color]]);
  cache.beginDraw();
  for (const [key, buffer] of [['position', position], ['normal', normal], ['color', color]] as const)
    expect(cache.get(key)).toBe(buffer);
  expect(cache.endDraw()).toBe(true);
});

it('skips new admission for a draw exceeding either budget', () => {
  const retain = vi.fn();
  const retire = vi.fn();
  const cache = new GeometryCache(16, 2, retain, retire);
  const small = stream(4);
  cache.beginDraw();
  cache.use('small', small);
  expect(cache.endDraw()).toBe(true);

  for (const lengths of [[8, 12], [4, 4, 4]]) {
    cache.beginDraw();
    lengths.forEach((length, index) => cache.use(String(index), stream(length)));
    expect(cache.endDraw()).toBe(false);
  }
  cache.beginDraw();
  expect(cache.get('small')).toBe(small);
  expect(cache.get('0')).toBeUndefined();
  expect(retain.mock.calls).toEqual([[small]]);
  expect(retire).not.toHaveBeenCalled();
});

it('reacquires an ordered covering set with duplicate slots and moves it to the end of the same LRU', () => {
  const retain = vi.fn(), retire = vi.fn();
  const cache = new GeometryCache(24, 3, retain, retire);
  const a = stream(8), b = stream(8), old = stream(8);
  cache.beginDraw();
  cache.use('a:8', a); cache.use('b:7', b); cache.use('old', old);
  expect(cache.endDraw()).toBe(true);

  cache.beginDraw();
  expect(cache.getCovering([a, b, a])).toBe(true);
  expect(cache.endDraw()).toBe(true);
  expect(retain).toHaveBeenCalledTimes(3);

  cache.beginDraw();
  cache.use('new', stream(8));
  expect(cache.endDraw()).toBe(true);
  expect(retire.mock.calls).toEqual([[old]]);
});

it('misses a partially evicted covering set atomically without refreshing surviving entries', () => {
  const retire = vi.fn();
  const cache = new GeometryCache(24, 3, vi.fn(), retire);
  const a = stream(8), b = stream(8), other = stream(8);
  cache.beginDraw();
  cache.use('b', b); cache.use('a', a); cache.use('other', other);
  expect(cache.endDraw()).toBe(true);

  cache.beginDraw();
  cache.use('new', stream(8));
  expect(cache.endDraw()).toBe(true);
  expect(retire.mock.calls).toEqual([[b]]);

  cache.beginDraw();
  expect(cache.getCovering([a, a, b])).toBe(false);
  cache.use('next', stream(8));
  expect(cache.endDraw()).toBe(true);
  expect(retire.mock.calls).toEqual([[b], [a]]);
  cache.clear();
  expect(cache.getCovering([other])).toBe(false);
});
