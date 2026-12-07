// Summarize off-clock sampling receipts. Only the sampled main thread is
// partitioned. Native bin times are estimates from the independently measured
// wall interval, not nested timers or sums of inclusive hit counts.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function increment(counts, key, count) { counts.set(key, (counts.get(key) ?? 0) + count); }
function sorted(counts) { return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))); }
function top(counts, n = 12) { return Object.fromEntries(Object.entries(sorted(counts)).slice(0, n)); }
const sum = values => values.reduce((a, b) => a + b, 0);
const read = path => JSON.parse(readFileSync(path));

export function mainThreadStacks(text) {
  const graph = text.split('\nCall graph:\n')[1]?.split('\n\n')[0];
  assert(graph, 'Missing macOS sample call graph');
  const root = graph.match(/^ +(\d+) Thread_.*com\.apple\.main-thread.*$/m);
  assert(root, 'Missing main thread in macOS sample');
  const main = graph.slice(root.index + root[0].length).split(/^ +\d+ Thread_/m)[0];
  // Counts are inclusive at each level. The remainder after subtracting
  // direct children is the weight for this exact stack stopping here.
  const nodes = [], path = [];
  for (const line of main.split('\n')) {
    const match = line.match(/^([ +!|:\-]*)(\d+) (.+)$/);
    if (!match) continue;
    const [, pad, hits, frame] = match;
    while (path.length && path.at(-1).depth >= pad.length) path.pop();
    const node = { depth: pad.length, frame, hits: Number(hits), childHits: 0 };
    if (path.length) path.at(-1).childHits += node.hits;
    path.push(node);
    nodes.push({ node, stack: path.map(entry => entry.frame) });
  }
  const stacks = nodes.map(({ node, stack }) => ({ count: node.hits - node.childHits, stack }));
  assert(stacks.every(row => row.count >= 0));
  assert.equal(sum(stacks.map(row => row.count)), Number(root[1]), 'Incomplete main-thread stacks');
  return stacks.filter(row => row.count > 0);
}

const finish = /kOp_finish|GL_Finish\b|\(anonymous namespace\)::Finish\b|gl::Context::finish\(|rx::Context(Mtl|Wgpu)::finish\(|refral::Device::Finish\(/;
const host = /refral::(Host::|Device::)|\(in libdawn_(native|proc)\.dylib\)|dawn::native::/;
const rust = /\brf_native_|refral_(core|native)::/;
const angle = /\(in libprobe_angle\.dylib\)/;
const metal = /rx::(ContextMtl|mtl::)|\(in (Metal|AGXMetal[^ )]*)\)/;
const addon = /\(in (refral|angle)\.node\)|Builtin[s]?_?CallApiCallback|Builtin[s]?_?HandleApiCall/;

function hostPhase(path) {
  if (/FlushStream|[Qq]ueueWriteBuffer|QueueBase::APIWriteBuffer/.test(path)) return 'stream-upload';
  if (/FlushEncoded|::Submit\(|[Qq]ueueSubmit|CommandEncoder::Finish/.test(path))
    return 'finish-encoder/submit';
  if (/BindGroup|SetPipeline|::Bind\(|::UniformGroup/.test(path)) return 'pipeline/bind-state';
  if (/::(FragmentRow|VertexRow|Stage|Append|WriteRow|AppendRun)\(|(Stream|Arena)::.*(Alloc|Push)/.test(path))
    return 'uniform/staging-copy';
  if (/::(Emit|Draw|DrawIndexed|DrawArrays|Encode)\(/.test(path)) return 'draw-plan/encoding';
  return 'other-host';
}

export function nativeProfile(text, receipt) {
  const buckets = new Map(), detail = new Map(), leaves = new Map(), examples = {};
  let total = 0;
  for (const { count, stack } of mainThreadStacks(text)) {
    const path = stack.join('\n');
    const leaf = stack.at(-1).split(/ \(in |  \[0x/)[0].trimEnd();
    let bucket, phase;
    if (finish.test(path)) bucket = 'finish';
    else if (host.test(path) && receipt.route === 'rust-dawn') {
      bucket = 'dawn-host';
      phase = hostPhase(path);
    } else if (angle.test(path)) {
      bucket = 'angle-gles';
      phase = host.test(path) ? 'dawn' : metal.test(path) ? 'metal' : 'shared-angle';
    } else if (rust.test(path)) {
      bucket = 'rust';
      phase = /rf_native_uniform|uniform_(update|write|[1-4][fi])/.test(path)
        ? 'uniform-validation/staging' : /rf_native_draw|draw_plan/.test(path) ? 'draw-validation/planning' : 'other-rust';
    } else if (addon.test(path)) bucket = 'v8-addon';
    else if (/uv__io_poll|kevent\b/.test(path)) bucket = 'idle/outside';
    else bucket = 'fixture-js/v8';
    total += count;
    increment(buckets, bucket, count);
    if (phase) increment(detail, bucket + '/' + phase, count);
    if (bucket !== 'finish' && bucket !== 'idle/outside') increment(leaves, leaf, count);
    if (!examples[bucket] || examples[bucket].count < count) examples[bucket] = { count, stack };
  }
  const renderSamples = total - (buckets.get('finish') ?? 0) - (buckets.get('idle/outside') ?? 0);
  assert(renderSamples > 0);
  const renderMeanMs = receipt.renderMs / receipt.frames;
  const estimatedRenderMs = Object.fromEntries(Object.entries(sorted(buckets))
    .filter(([key]) => key !== 'finish' && key !== 'idle/outside')
    .map(([key, count]) => [key, count / renderSamples * renderMeanMs]));
  return { total, renderSamples, renderMeanMs, finishMeanMs: receipt.finishMs / receipt.frames,
    counts: sorted(buckets), detail: sorted(detail), estimatedRenderMs, topLeaves: top(leaves), examples };
}

function v8Profile(profile) {
  const nodes = new Map(profile.nodes.map(node => [node.id, node]));
  const parent = new Map(profile.nodes.flatMap(node => (node.children ?? []).map(child => [child, node.id])));
  const leaves = new Map(), fixtureLeaves = new Map();
  let sampled = 0, render = 0, finish = 0, other = 0;
  for (const id of profile.samples) {
    let phase;
    for (let next = id; next !== undefined; next = parent.get(next)) {
      const { functionName } = nodes.get(next).callFrame;
      if (functionName === 'profileRenderFrame') { phase = 'render'; break; }
      if (functionName === 'profileFinishFrame') { phase = 'finish'; break; }
      if (functionName === 'profileNodeFrames') { phase = 'loop'; break; }
    }
    if (!phase) continue;
    ++sampled;
    if (phase === 'finish') { ++finish; continue; }
    if (phase !== 'render') { ++other; continue; }
    ++render;
    const { functionName, url, lineNumber } = nodes.get(id).callFrame;
    const label = `${functionName || '(anonymous)'} ${url.split('/').at(-1)}:${lineNumber + 1}`;
    increment(leaves, label, 1);
    if (/^(samples|animometer)\//.test(url) || /three\.module|three-frozen/.test(url))
      increment(fixtureLeaves, label, 1);
  }
  assert(sampled, 'Missing warmed profile loop');
  return { sampled, render, finish, other, topLeaves: top(leaves), fixtureLeaves: top(fixtureLeaves) };
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? 'artifacts/node-dawn/task-181/profiles');
  const summaries = [];
  for (const name of ['profile-receipts.json', 'micro-receipts.json']) {
    if (!existsSync(join(root, name))) continue;
    for (const receipt of read(join(root, name))) {
      const { scene, route, policy, kind } = receipt;
      const stem = join(root, scene, `${route}-${policy}`, kind);
      const profile = kind === 'v8' ? v8Profile(read(stem + '.cpuprofile'))
        : nativeProfile(readFileSync(stem + '.sample.txt', 'utf8'), receipt);
      summaries.push({ ...receipt, ...profile });
    }
  }
  assert(summaries.length, 'Missing profile receipts');
  writeFileSync(join(root, 'summary.json'), JSON.stringify(summaries, null, 2) + '\n');
}
