import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, realpathSync } from 'node:fs';
import { access, appendFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { once } from 'node:events';
import { parseArgs } from 'node:util';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { JSDOM, ResourceLoader, VirtualConsole } from 'jsdom';
import { installNodeRealm, PlatformUnavailable } from './cts-dom.mjs';
import { prepareNodeContextFactory } from './index.mjs';

const revision = '39443210f7f81db4773eb104facadfb85d05dfa4';
const version = '1.0.4';
const backend = 'node-rust-dawn';
const statuses = ['pass', 'fail', 'platform-unavailable', 'unsupported', 'timeout', 'harness-error'];
const counterNames = ['passed', 'failed', 'skipped', 'skippedFailures', 'assertionTimeouts'];
const counters = view => Object.fromEntries(counterNames.map((key, i) => [key, Atomics.load(view, i)]));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

const platformReasons = [
  [/^conformance\/canvas\/(buffer-(?:offscreen|preserve)-test|to-data-url-after-composite|canvas-test)\.html$|^conformance\/context\/context-attribute-preserve-drawing-buffer\.html$|^conformance\/extensions\/webgl-multi-draw\.html$/, 'browser compositor publication and nonpreserved drawing-buffer discard'],
  [/^conformance\/rendering\/clear-default-framebuffer-with-scissor-test\.html$/, 'CSS clientHeight and compositor layout are unavailable in jsdom'],
  [/^conformance\/context\/context-(?:creation-and-destruction|creation|release-upon-reload)\.html$/, 'browser iframe navigation and context reclamation'],
  [/^conformance\/more\/conformance\/quickCheckAPI-S_V\.html$/, 'legacy argument generator uses HTMLVideoElement texture sources'],
  [/^conformance\/more\/functions\/(?:readPixelsBadArgs|texImage2DHTML|texSubImage2DHTML)\.html$/, 'cross-origin image/canvas taint checks'],
  [/^conformance\/context\/context-lost\.html$/, 'HTMLVideoElement texture input during context loss'],
  [/\/textures\/video\/|\/extensions\/[^/]+-with-video\.html$|\/textures\/misc\/(?:video-rotation|tex-video-using-tex-unit-non-zero|texture-(?:npot-video|video-transparent|corner-case-videos))\.html$/, 'browser HTMLVideoElement frame decoding'],
  [/\/textures\/image_bitmap(?:_[^/]+)?\/|\/textures\/misc\/exif-orientation\.html$/, 'browser ImageBitmap creation and upload'],
  [/\/textures\/svg_image\//, 'SVG image rasterization'],
  [/\/offscreencanvas\//, 'OffscreenCanvas and its worker/transfer/compositor infrastructure'],
  [/\/tex-image-and-sub-image-2d-with-(?:video|video-frame)-/, 'HTMLVideoElement or WebCodecs VideoFrame decoding'],
  [/\/tex-image-and-sub-image-2d-with-image-bitmap-/, 'ImageBitmap decoding or transfer'],
  [/\/tex-image-and-sub-image-2d-with-svg-/, 'SVG image rasterization'],
  [/\/context-lost-restored-with-worker\.html$/, 'dedicated Worker with transferred canvas'],
  [/\/(?:context-lost|webgl-context-lost)-in-worker\.html$/, 'dedicated Worker with transferred canvas'],
];

const mediaTypes = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.xml': 'text/xml', '.json': 'application/json', '.txt': 'text/plain' };
async function serve(root) {
  const rootPath = await realpath(root);
  const server = createServer(async (request, response) => {
    try {
      const name = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      const file = await realpath(resolve(rootPath, '.' + name));
      if (!file.startsWith(rootPath + sep)) throw new Error('Asset is outside the CTS tree.');
      await access(file);
      response.setHeader('Content-Type', mediaTypes[extname(file)] ?? 'application/octet-stream');
      createReadStream(file).on('error', () => response.destroy()).pipe(response);
    } catch {
      response.writeHead(404).end('Not found in the pinned CTS tree');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, rootPath, origin: `http://127.0.0.1:${server.address().port}` };
}

class PinnedResources extends ResourceLoader {
  constructor(origin, platform) { super(); this.origin = origin; this.platform = platform; }
  fetch(url, options) {
    if (new URL(url).origin === this.origin) return super.fetch(url, options);
    this.platform(`external resource/origin ${url}`);
    return null;
  }
}

async function originalInventory(origin) {
  const dom = new JSDOM('', { url: origin + '/', runScripts: 'outside-only' });
  try {
    const response = await fetch(origin + '/js/webgl-test-harness.js');
    assert(response.ok, 'Could not load the pinned upstream inventory harness.');
    dom.window.console.log = () => {};
    dom.window.eval(await response.text());
    const { TestHarness } = dom.window.WebGLTestHarnessModule;
    return await new Promise((fulfill, reject) => {
      const urls = [];
      new TestHarness({}, '00_test_list.txt', (type, _url, msg) => {
        if (type === TestHarness.reportType.ADD_PAGE) urls.push(msg);
        if (type === TestHarness.reportType.READY) fulfill(urls);
        if (type === TestHarness.reportType.FINISHED_ALL_TESTS) reject(new Error(msg));
      }, { version });
    });
  } finally { dom.window.close(); }
}

async function runFile({ origin, rootPath, timeoutMs, url, counting, index }, factory) {
  const started = performance.now();
  const view = new Int32Array(counting);
  const gaps = new Set(), failures = [], logs = [], errors = [], contexts = new Map();
  let platformBlocked = false;
  const platform = feature => {
    gaps.add(feature);
    platformBlocked = true;
    if (timeout && !finishedPath) armTimeout();
  };
  const knownGap = platformReasons.find(([pattern]) => pattern.test(url))?.[1];
  if (knownGap) gaps.add(knownGap);
  function rejection(reason) {
    errors.push({ type: 'unhandled-rejection', name: reason?.name, message: reason?.message ?? String(reason),
      stack: reason?.stack });
  }
  let timeout, finish, dom, completion = 'timeout', finishedPath;
  const done = new Promise(resolveDone => { finish = resolveDone; });
  function armTimeout() {
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      if (platformBlocked) completion = 'platform-blocked';
      finish();
    }, platformBlocked ? Math.min(timeoutMs, 750) : timeoutMs);
  }
  const pageURL = new URL(url, origin + '/');
  pageURL.searchParams.set('webglVersion', '1');
  pageURL.searchParams.set('quiet', '1');
  const virtualConsole = new VirtualConsole();
  for (const type of ['debug', 'log', 'warn', 'info', 'error']) {
    virtualConsole.on(type, (...args) => {
      // Retain upstream console output, including verbose buffered assertions.
      logs.push({ type, message: args.map(value => typeof value === 'string' ? value : String(value)).join(' ') });
    });
  }
  virtualConsole.on('jsdomError', error => {
    errors.push({ type: error.type, name: error.cause?.name ?? error.name, message: error.cause?.message ?? error.message,
      stack: error.cause?.stack ?? error.stack });
  });
  process.on('unhandledRejection', rejection);
  try {
    const html = await fetch(pageURL);
    if (!html.ok) throw new Error(`CTS HTML returned ${html.status}`);
    armTimeout();
    dom = new JSDOM(await html.text(), {
      url: pageURL.href, runScripts: 'dangerously', pretendToBeVisual: true,
      resources: new PinnedResources(origin, platform), virtualConsole,
      beforeParse(window) {
        window.fetch = (input, options) => {
          const url = new URL(input, pageURL);
          if (url.origin !== origin && url.protocol !== 'data:') {
            platform(`fetch outside the pinned asset origin: ${url.origin}`);
            return window.Promise.reject(new PlatformUnavailable('external fetch'));
          }
          return fetch(url, options);
        };
        if (globalThis.gc) window.gc = globalThis.gc;
        // Closure's old dependency loader writes parser-blocking scripts.
        // Use its documented sync import hook because jsdom queues writes
        // made by an external script already on the resource queue.
        if (url.startsWith('deqp/')) {
          window.CLOSURE_BASE_PATH = origin + '/closure-library/closure/goog/';
          window.CLOSURE_IMPORT_SCRIPT = (src, text) => {
            const script = new URL(src, pageURL);
            if (script.origin !== origin) throw new Error('Closure include outside the pinned source origin.');
            const file = realpathSync(resolve(rootPath, '.' + decodeURIComponent(script.pathname)));
            if (!file.startsWith(rootPath + sep)) throw new Error('Closure include outside the pinned source tree.');
            window.eval((text ?? readFileSync(file, 'utf8')) + '\n//# sourceURL=' + script.href);
            return true;
          };
        }
        window.webglTestHarness = {
          reportResults(path, pass, message, skipped) {
            if (path !== pageURL.pathname) throw new Error(`Assertion from unexpected page ${path}`);
            if (skipped) {
              Atomics.add(view, 2, 1);
              if (!pass) Atomics.add(view, 3, 1);
            }
            Atomics.add(view, pass ? 0 : 1, 1);
            if (!pass) failures.push(String(message));
            if (!finishedPath) armTimeout();
          },
          notifyFinished(path) {
            finishedPath = path;
            completion = 'finished';
            // Keep original synchronous post-notification assertions.
            setImmediate(finish);
          },
        };
        installNodeRealm(window, factory, {
          platform,
          observeContext(gl, hooks) {
            if (contexts.has(gl)) return;
            contexts.set(gl, { environment: hooks.environment,
              extensions: gl.getSupportedExtensions(), attributes: gl.getContextAttributes(), hooks,
              diagnosticsBefore: hooks.errors.length });
          },
          async loadImage(imageURL) {
            if (imageURL.protocol !== 'data:' && imageURL.origin !== origin)
              throw new PlatformUnavailable(`cross-origin image loading/tainting: ${imageURL.origin}`);
            const resource = await fetch(imageURL);
            if (!resource.ok) throw new Error(`Image returned ${resource.status}: ${imageURL.pathname}`);
            const type = resource.headers.get('Content-Type') ?? '';
            if (!/^image\/(?:png|jpeg)\b/i.test(type))
              throw new PlatformUnavailable(`image decoding outside the Node PNG/JPEG profile: ${type || imageURL.pathname}`);
            return new Uint8Array(await resource.arrayBuffer());
          },
        });
      },
    });
    await done;
    if (finishedPath && finishedPath !== pageURL.pathname) throw new Error(`Completion from unexpected page ${finishedPath}`);
  } catch (error) {
    completion = 'harness-error';
    errors.push({ name: error.name, message: error.message, stack: error.stack });
  } finally {
    clearTimeout(timeout);
    const legacyLog = dom?.window.document?.getElementById('test-log');
    if (legacyLog) logs.push({ type: 'upstream-test-log', message: legacyLog.textContent });
    dom?.window.close();
    process.off('unhandledRejection', rejection);
  }
  const counts = counters(view);
  const gpuDiagnostics = new Set();
  const used = [...contexts.values()].map(({ hooks, diagnosticsBefore, ...meta }) => {
    const diagnostics = hooks.errors;
    for (const diagnostic of diagnostics.slice(diagnostics.length < diagnosticsBefore ? 0 : diagnosticsBefore))
      gpuDiagnostics.add(diagnostic);
    return meta;
  });
  await Promise.all([...contexts.values()].map(({ hooks }) => hooks.dispose()));
  for (const { message } of errors) {
    if (/\b(?:Worker|OffscreenCanvas|createImageBitmap|VideoFrame|ImageBitmap|createVideoFrame) is not defined\b/.test(message)) platform(message);
    else if (/HTMLMediaElement|SVG.*(?:raster|image)|HTMLIFrameElement/.test(message)) platform(message);
  }
  const unsupported = errors.some(error => error.name === 'NotSupportedError' || /outside the native WebGL1 profile/.test(error.message));
  const status = gaps.size ? 'platform-unavailable' : unsupported ? 'unsupported' :
    completion === 'harness-error' ? completion : completion !== 'finished' ? 'timeout' :
    counts.failed > counts.skippedFailures || errors.length || !counts.passed ? 'fail' : 'pass';
  return { backend, index, url, status, completion, ...counts, contexts: used,
    gaps: [...gaps], errors, failures, logs, gpuDiagnostics: [...gpuDiagnostics], durationMs: performance.now() - started };
}

if (!isMainThread) {
  const factory = await prepareNodeContextFactory({ runPolicy: workerData.runPolicy });
  parentPort.on('message', async work => {
    try { parentPort.postMessage(await runFile({ ...workerData, ...work }, factory)); }
    catch (error) { parentPort.postMessage({ fatal: error.stack }); }
  });
} else {
  const { values } = parseArgs({ options: {
    output: { type: 'string', default: 'artifacts/node-dawn/task-179/cts' },
    include: { type: 'string' }, 'timeout-ms': { type: 'string', default: '5000' },
    'hard-timeout-ms': { type: 'string', default: '60000' }, baseline: { type: 'string' },
    'run-policy': { type: 'string', default: 'auto' },
    'allow-nonpass': { type: 'boolean', default: false },
  } });
  const output = resolve(values.output);
  const runPolicy = values['run-policy'];
  assert(['auto', 'ordinary', 'auto-two-stage', 'two-stage'].includes(runPolicy), 'Invalid --run-policy');
  await mkdir(output, { recursive: true });
  await mkdir(resolve(output, 'logs'), { recursive: true });
  const { sourceRoot, testRoot, revision: installed } = JSON.parse(await readFile('artifacts/conformance/sources.json', 'utf8'));
  assert.equal(installed, revision);
  const timeoutMs = Number(values['timeout-ms']), hardTimeoutMs = Number(values['hard-timeout-ms']);
  assert(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && Number.isSafeInteger(hardTimeoutMs) && hardTimeoutMs >= timeoutMs);
  const sourceFiles = ['artifacts/conformance/sources.json', 'artifacts/node-dawn/refral.node',
    'artifacts/node-dawn/refral-node.mjs', 'artifacts/compiler/compiler.wasm',
    'packages/node/cts-run.mjs', 'packages/node/cts-dom.mjs'];
  const hashes = Object.fromEntries(await Promise.all(sourceFiles.map(async name => [name, digest(await readFile(name))])));
  const { server, origin, rootPath } = await serve(resolve(sourceRoot, testRoot));
  let worker;
  function makeWorker() {
    return new Worker(new URL(import.meta.url), { workerData: { origin, rootPath, timeoutMs, runPolicy }, stdout: true, stderr: true });
  }
  const rows = [];
  const progress = resolve(output, 'results.jsonl');
  await writeFile(progress, '');
  try {
    const inventory = await originalInventory(origin);
    assert.equal(inventory.length, 971);
    assert.equal(new Set(inventory).size, 971);
    const pattern = values.include && new RegExp(values.include);
    assert(!pattern || inventory.some(url => pattern.test(url)), 'No cases match --include.');
    for (const [index, url] of inventory.entries()) {
      if (pattern && !pattern.test(url)) continue;
      const counting = new SharedArrayBuffer(counterNames.length * 4);
      worker ??= makeWorker();
      let result;
      const beforeFile = performance.now();
      const processMessages = [];
      const stream = value => processMessages.push(String(value));
      worker.stdout.on('data', stream);
      worker.stderr.on('data', stream);
      try {
        result = await new Promise((fulfill, reject) => {
          const exit = code => reject(new Error(`Node CTS worker exit ${code}`));
          const stop = setTimeout(() => reject(new Error('hard-timeout')), hardTimeoutMs);
          worker.once('message', value => { clearTimeout(stop); worker.off('exit', exit); fulfill(value); });
          worker.once('error', error => { clearTimeout(stop); reject(error); });
          worker.once('exit', exit);
          worker.postMessage({ counting, index, url });
        });
        if (result.fatal) throw new Error(result.fatal);
      } catch (error) {
        const timedOut = error.message === 'hard-timeout';
        result = { backend, index, url, status: timedOut ? 'timeout' : 'harness-error',
          completion: timedOut ? 'hard-timeout' : 'harness-error', ...counters(new Int32Array(counting)),
          durationMs: performance.now() - beforeFile, gaps: [], failures: [], contexts: [], logs: [],
          errors: [{ message: error.stack }] };
        await worker.terminate();
        worker = null;
      } finally {
        worker?.stdout.off('data', stream);
        worker?.stderr.off('data', stream);
        worker?.removeAllListeners('error');
      }
      const { logs, gpuDiagnostics = [], ...record } = result;
      record.gpuDiagnosticCount = gpuDiagnostics.length;
      record.log = `logs/${String(index).padStart(3, '0')}.json`;
      await writeFile(resolve(output, record.log), JSON.stringify({ index, url, logs, processMessages, gpuDiagnostics,
        errors: result.errors, failures: result.failures }, null, 2) + '\n');
      rows.push(record);
      await appendFile(progress, JSON.stringify(record) + '\n');
      console.log(`${index}\t${record.status}\t${record.passed}/${record.failed}\t${url}`);
    }
    const write = (name, data) => writeFile(resolve(output, name), JSON.stringify(data, null, 2) + '\n');
    const configuration = {
      revision, version, hashes, backend, node: process.version, v8: process.versions.v8,
      platform: process.platform, arch: process.arch, timeoutMs, hardTimeoutMs, runPolicy,
      runtimeRevision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    };
    const totals = Object.fromEntries(statuses.map(status => [status, rows.filter(row => row.status === status).length]));
    const assertions = Object.fromEntries(counterNames.map(key => [key, rows.reduce((sum, row) => sum + row[key], 0)]));
    const summary = { inventory: inventory.length, recorded: rows.length, statuses: totals, assertions };
    if (values.baseline) {
      const runs = await Promise.all(['js', 'rust'].map(async name => {
        const run = JSON.parse(await readFile(resolve(values.baseline, name, 'results.json'), 'utf8'));
        assert.deepEqual(run.inventory, inventory);
        return [name, run];
      }));
      await write('browser-comparison.json', rows.map(row => ({ index: row.index, url: row.url,
        [backend]: { status: row.status, passed: row.passed, failed: row.failed, skipped: row.skipped },
        ...Object.fromEntries(runs.map(([name, run]) => {
          const other = run.results.find(test => test.index === row.index);
          return [name, other && { status: other.status, passed: other.passed, failed: other.failed, skipped: other.skipped }];
        })),
      })));
    }
    await Promise.all([
      write('node-rust-dawn.json', { configuration, inventory, results: rows, summary }),
      write('summary.json', summary),
      write('gaps.json', rows.filter(row => row.status !== 'pass').map(row => ({
        index: row.index, url: row.url, status: row.status, completion: row.completion,
        passed: row.passed, failed: row.failed, skipped: row.skipped, log: row.log,
        reasons: [...row.gaps, ...row.errors.map(error => error.message), ...row.failures],
      }))),
    ]);
    console.log(JSON.stringify(summary));
    if (!values['allow-nonpass'] && totals.pass !== rows.length) process.exitCode = 1;
  } finally {
    await worker?.terminate();
    server.close();
  }
}
