import { readFile } from 'node:fs/promises';

const matrix = JSON.parse(await readFile('docs/support.json', 'utf8'));
const states = new Set(['unimplemented', 'implemented-unverified', 'differential-verified', 'cts-verified']);
const identities = new Set();
const routes = ['js', 'rust', 'node-rust-dawn'];
if (matrix.version !== 2 || matrix.defaultCore !== 'js' || routes.some(route => !matrix.cores?.[route])) {
  throw new Error('The support matrix requires the version 2 per-core schema.');
}
for (const entry of matrix.entries) {
  if (identities.has(entry.id)) throw new Error(`Duplicate support identity ${entry.id}`);
  identities.add(entry.id);
  if (!entry.api) throw new Error(`Missing API ${entry.id}`);
  for (const core of Object.keys(matrix.cores)) {
    const result = entry.cores?.[core];
    if (!result || !states.has(result.status)) throw new Error(`Invalid support state ${entry.id}/${core}`);
    if (!result.coverage || !result.unsupportedBehavior || !Array.isArray(result.tests) || !Array.isArray(result.evidence)) {
      throw new Error(`Incomplete support entry ${entry.id}/${core}`);
    }
    if (core === 'node-rust-dawn' && (!Array.isArray(result.limits) || !result.limits.length)) {
      throw new Error(`Missing native limits for ${entry.id}`);
    }
    if (['differential-verified', 'cts-verified'].includes(result.status) &&
        (!result.tests.length || !result.evidence.length)) {
      throw new Error(`Verified entry requires tests ${entry.id}/${core}`);
    }
  }
}
const nodeCts = matrix.nodeNativeConformance;
if (nodeCts && (nodeCts.backend !== 'node-rust-dawn' || nodeCts.recordedFiles > nodeCts.inventoryFiles ||
    Object.values(nodeCts.results).reduce((total, count) => total + count, 0) !== nodeCts.recordedFiles)) {
  throw new Error('The native conformance receipt counts must reconcile.');
}
console.log(`Validated ${matrix.entries.length} support entries for ${Object.keys(matrix.cores).join(' and ')}.`);
