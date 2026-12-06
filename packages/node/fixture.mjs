import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';

export const scenes = ['animometer', 'animometer-attrib-256'];
export const revision = '86355610e801bceb0b4f4da465c29699690b5b6f';
export const width = 800, height = 600;
export const base = resolve('artifacts/external-benchmarks/sources/animometer');
export const file = 'Animometer/tests/3d/webgl.html';
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export function source(scene) {
  assert(scenes.includes(scene), `Unknown scene ${scene}`);
  const git = (...args) => execFileSync('git', args, { cwd: base, encoding: 'utf8' }).trim();
  assert.equal(git('rev-parse', 'HEAD'), revision);
  assert.equal(git('status', '--porcelain'), '');
  const original = readFileSync(resolve(base, file), 'utf8');
  const attrib = scene === 'animometer-attrib-256';
  assert(original.includes('b.tune(20000)'));
  return {
    html: attrib ? original.replace('b.tune(20000)', 'b.tune(256)') : original,
    query: attrib ? '?use_attributes=1' : '',
    draws: attrib ? 256 : 20_000,
    setters: attrib ? 1 : 120_000,
  };
}
export function sourceAsset(path) {
  const asset = resolve(base, path);
  assert(asset.startsWith(base + sep), `Invalid Animometer asset ${path}`);
  return readFileSync(asset);
}
