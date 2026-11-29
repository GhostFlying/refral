"""Run one agent-authored experiment queue; never push, approve or merge from this runner."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time

from mini_gpu import gpu_slot
from perf_investigation import classify, matrix, memory_review, rank, read, screen, verify_cts


root = Path(__file__).resolve().parents[1]
suite = read(root / 'benchmarks/browser-baseline-v1.json')


def git(tree, *args):
    return subprocess.check_output(['git', *args], cwd=tree, text=True).strip()


def save(path, value):
    temp = path.with_suffix('.tmp')
    temp.write_text(json.dumps(value, indent=2) + '\n')
    temp.replace(path)


def evidence_identity(config, plan):
    digest = hashlib.sha256()
    for path in [config, Path(plan['noise']), Path(__file__), Path(__file__).with_name('perf_investigation.py'),
                 root / 'tools/browser-baseline-report.mjs', root / 'tools/browser-baseline-metrics.mjs',
                 root / 'benchmarks/browser-baseline-v1.json', root / 'benchmarks/browser-baseline-v1-images.json']:
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def inspect_comparisons(paths, target, noise_file):
    if not 1 <= len(paths) <= 2:
        raise ValueError('Expected one full comparison and optionally its reversed repeat')
    noise = read(noise_file)
    reports = [read(path) for path in paths]
    if (noise['revision'] != noise['referenceRevision'] or noise['binaries'] != noise['referenceBinaries'] or
            noise['suite'] != suite or noise['review'] or any(report['suite'] != suite or
            report['environment'] != noise['environment'] or report['revision'] != reports[0]['revision'] or
            report['referenceRevision'] != reports[0]['referenceRevision'] or
            read(report['noiseComparison']) != noise for report in reports)):
        raise ValueError('Incompatible controls, revisions or noise evidence')
    print(f"# {target}: {classify(reports, target, noise)} (timing/image gates only)")
    print(f"\nControl `{reports[0]['referenceRevision']}`; candidate `{reports[0]['revision']}`. CPU ms/frame; see raw evidence for individual rounds.")
    for path, report in zip(paths, reports):
        print(f'\nEvidence: `{path}`\n\n' + matrix(report) + '\n\nFlags: ' + ('; '.join(report['review']) or 'none'))


def run_candidate(config, deadline, plan, item, state, checkpoint):
    directory = config.parent
    control = Path(plan['control']).resolve(strict=True)
    noise_file = Path(plan['noise']).resolve(strict=True)
    noise = read(noise_file)
    if (noise['suite'] != suite or noise['revision'] != noise['referenceRevision'] or
            noise['binaries'] != noise['referenceBinaries'] or noise['review']):
        raise ValueError('Expected a verified v1 A/A noise control')
    base = git(control, 'rev-parse', 'HEAD')
    if base != plan['base'] or base != git(root, 'rev-parse', 'origin/main'):
        raise ValueError('Refresh origin/main, rebase the experiment and start a new campaign')
    target = item['target']
    name = item['id']
    scene, route = target.split('/')
    if scene not in [*suite['externalDraws'], *suite['three']] or route not in ('js', 'rust'):
        raise ValueError('Select a frozen v1 Refral browser cell')
    candidate = Path(item['tree']).resolve(strict=True)
    if git(candidate, 'rev-parse', 'HEAD') != item['head'] or git(candidate, 'merge-base', base, 'HEAD') != base or item['head'] == base:
        raise ValueError('Expected an independent committed patch based on the supplied control')
    for tree in (candidate, control):
        if git(tree, 'status', '--porcelain') or git(tree, 'rev-parse', '--path-format=absolute', '--git-common-dir') != git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir'):
            raise ValueError('Use clean linked worktrees from this repository')
    changed = git(candidate, 'diff', '--name-only', base, 'HEAD').splitlines()
    if any(not path.startswith(('packages/', 'crates/', 'docs/tasks/', 'tests/core/', 'tests/chrome/')) for path in changed):
        raise ValueError('Benchmark, harness or out-of-scope files changed; require separate review')
    if not all(isinstance(item.get(field), str) and item[field].strip() for field in ('problem', 'change', 'prediction', 'counterexample')):
        raise ValueError('Declare the mechanism and counterexample before timing')
    if not isinstance(item.get('memoryRequired'), bool) or not (item.get('cts') or item.get('ctsNotApplicable')):
        raise ValueError('Declare memory scope and a CTS selector or exclusion reason')
    if name in state['results']:
        return
    env = dict(os.environ, CI='1', REFRAL_TEST='1', REFRAL_BENCHMARK='0', REFRAL_HEADLESS='1')
    def step(key, tree, command, settings=None, comparison=False):
        key = name + '/' + key
        if key in state['steps']:
            return Path(state['steps'][key])
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError('window ended')
        out = directory / key / datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
        revision = git(tree, 'rev-parse', 'HEAD')
        if tree in (control, candidate) and (revision != (base if tree == control else item['head']) or git(tree, 'status', '--porcelain')):
            raise ValueError(f'{key}: measurement worktree changed; start a new campaign')
        out.mkdir(parents=True)
        settings = {key: str(value).replace('{out}', str(out)) for key, value in (settings or {}).items()}
        if 'REFRAL_EXTERNAL_OUTPUT' in settings or 'REFRAL_HEAVY_OUTPUT' in settings:
            settings['REFRAL_BENCHMARK'] = '1'
        args = [arg.replace('{out}', str(out)) for arg in command]
        save(out / 'command.json', {'cwd': str(tree), 'revision': revision, 'argv': args,
             'env': {**{key: env[key] for key in ('CI', 'REFRAL_TEST', 'REFRAL_BENCHMARK', 'REFRAL_HEADLESS')}, **settings}})
        (directory / 'progress.txt').write_text(f'{key}: {out}\n')
        print(key, flush=True)
        if comparison:
            (Path(args[2]) / 'comparison.json').unlink(missing_ok=True)
        with (out / 'log').open('w') as log:
            proc = subprocess.Popen(args, cwd=tree, env={**env, **settings}, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
            try:
                status = proc.wait(timeout=remaining)
            except BaseException:
                if proc.poll() is None:
                    os.killpg(proc.pid, signal.SIGKILL)
                proc.wait()
                raise
        if status and not (comparison and status == 1 and Path(args[2], 'comparison.json').is_file()):
            raise ValueError(f'{key} failed: {out}/log')
        state['steps'][key] = str(out)
        save(checkpoint, state)
        return out

    trees = {'control': control, 'candidate': candidate}
    paths = {role: [] for role in trees}
    for role, tree in trees.items():
        step('build-' + role, tree, ['pnpm', 'rust:build'])
    for index in range(3):
        for role in (trees if index % 2 == 0 else reversed(trees)):
            external = scene in suite['externalDraws']
            if not external:
                step('screen-assets-' + role, trees[role], ['node', '--use-env-proxy', 'tools/deps-three-scenes.mjs'])
            settings = ({'REFRAL_CASES': scene, 'REFRAL_BACKENDS': route, 'REFRAL_EXTERNAL_OUTPUT': '{out}'} if external else
                        {'REFRAL_HEAVY_SCENES': scene, 'REFRAL_HEAVY_OUTPUT': '{out}'})
            settings.update({('REFRAL_' if external else 'REFRAL_HEAVY_') + key: value for key, value in
                             [('ROUNDS', 1), ('WARMUP', suite['warmup']), ('SAMPLES', suite['samples'])]})
            paths[role].append(step(f'screen-{index+1}-{role}', trees[role],
                ['node', 'tools/external-benchmarks.mjs'] if external else ['pnpm', 'bench:three:heavy'], settings))
    verdict = screen(paths, scene, route, suite['externalDraws'].get(scene), suite, noise['rows'][target]['maxObservedDeltaMs'],
                     {'control': base, 'candidate': item['head']})
    reports = []
    memory = 'Not applicable (declared before timing).' if not item['memoryRequired'] else 'Missing paired probes.'
    status = 'rejected: target within noise'
    if verdict['gain']:
        step('check', candidate, ['pnpm', 'check'])
        step('policy', candidate, ['pnpm', 'ci:check'])
        step('wasm', candidate, ['pnpm', 'rust:test:wasm'])
        step('chrome', candidate, ['pnpm', 'test:chrome', '--workers=1'])
        if item.get('cts'):
            cts = step('cts', candidate, ['pnpm', 'conformance:run', '--backend', 'all', '--include', item['cts'], '--output', '{out}/cts'])
            verify_cts(cts / 'cts', item['cts'], item['head'], suite['routes'])
        for attempt in range(2):
            full = {}
            for role in (trees if not attempt else reversed(trees)):
                tree = trees[role]
                prefix = f'full-{attempt+1}-{role}'
                step(prefix + '-assets', tree, ['node', '--use-env-proxy', 'tools/deps-three-scenes.mjs'])
                timing = {key: str(suite[key.lower()]) for key in ('ROUNDS', 'WARMUP', 'SAMPLES')}
                external = step(prefix + '-external', tree, ['node', 'tools/external-benchmarks.mjs'],
                    {**{'REFRAL_' + key: val for key, val in timing.items()}, 'REFRAL_CASES': ','.join(suite['externalDraws']),
                     'REFRAL_BACKENDS': ','.join(suite['routes']), 'REFRAL_EXTERNAL_OUTPUT': '{out}'})
                three = step(prefix + '-three', tree, ['pnpm', 'bench:three:heavy'],
                    {**{'REFRAL_HEAVY_' + key: val for key, val in timing.items()}, 'REFRAL_HEAVY_SCENES': ','.join(suite['three']),
                     'REFRAL_HEAVY_OUTPUT': '{out}'})
                bundle = directory / name / prefix
                bundle.mkdir(exist_ok=True)
                for label, path in [('external', external), ('three', three)]:
                    link = bundle / label
                    if not link.exists():
                        link.symlink_to(path, target_is_directory=True)
                full[role] = bundle
                step(prefix + '-verify', root, ['node', 'tools/browser-baseline-report.mjs', str(bundle)])
            step(f'compare-{attempt+1}', root, ['node', 'tools/browser-baseline-report.mjs', str(full['candidate']), str(full['control']), str(noise_file)], comparison=True)
            report = read(full['candidate'] / 'comparison.json')
            if report['revision'] != item['head'] or report['referenceRevision'] != base:
                raise ValueError('Wrong revision in evidence')
            reports.append(report)
            status = classify(reports, target, noise)
            if not any(any(row['repeat']) for row in report['rows'].values()):
                break
        if item['memoryRequired']:
            probe = directory / item.get('memoryEvidence', 'memory.json')
            if probe.is_file():
                memory = memory_review(read(probe), [base, item['head']], reports[-1]['environment'], suite['three'])
            if status == 'recommended':
                status = 'pending: dense and sparse memory evidence review'
        evidence = item.get('mechanismEvidence') or {}
        if status == 'recommended' and not (evidence.get('observation') and (directory / evidence.get('file', '')).is_file()):
            status = 'pending: mechanism evidence review'
    body = [f'# {name}: {status}', f"{item['problem']} → {item['change']}", f"Prediction: {item['prediction']}. Guard: {item['counterexample']}.",
            f"Evidence: {item.get('mechanismEvidence') or 'pending'}. Control `{base}`; candidate `{item['head']}`. Target `{target}`.",
            f"Memory: {memory}. Original CTS: {item.get('cts') or item['ctsNotApplicable']}.",
            'Target screen (control → candidate, pooled CPU p50 / p95 ms/frame): ' + ' → '.join(str(verdict[role]['cpu']) for role in trees)]
    for report in reports:
        body.extend([matrix(report), 'Flags: ' + ('; '.join(report['review']) or 'none')])
    (directory / name / 'review.md').write_text('\n\n'.join(body) + '\n')
    state['results'][name] = {'status': status, 'screen': verdict, 'reports': [str(directory / name / f'full-{index+1}-candidate/comparison.json') for index in range(len(reports))]}
    save(checkpoint, state)
    (directory / 'progress.txt').write_text(f'{name}: {status}\n')
    print(name, status)


def run_queue(config, minutes):
    deadline = time.monotonic() + minutes * 60
    plan = read(config)
    names = [item['id'] for item in plan['candidates']]
    if not 1 <= len(names) <= 2 or len(set(names)) != len(names) or any(not name.isascii() or not name.isidentifier() for name in names):
        raise ValueError('Expected one or two distinct ASCII identifiers')
    identity = evidence_identity(config, plan)
    checkpoint = config.parent / 'checkpoint.json'
    state = read(checkpoint) if checkpoint.exists() else {'identity': identity, 'steps': {}, 'results': {}}
    if identity != state['identity']:
        raise ValueError('Changed queue or noise file; start a new campaign directory')
    pending = {}
    try:
        for item in plan['candidates']:
            name = item['id']
            try:
                run_candidate(config, deadline, plan, item, state, checkpoint)
            except TimeoutError:
                raise
            except (ValueError, OSError, KeyError, subprocess.CalledProcessError) as error:
                pending[name] = str(error)
                print(f'{name}: blocked: {error}', file=sys.stderr)
    finally:
        results = state['results']
        def ordering(name):
            entry = results.get(name, {})
            screen = entry.get('screen')
            return (name in pending or entry.get('status') != 'recommended',
                    screen['candidate']['cpu'][0] - screen['control']['cpu'][0] if screen else 0)
        lines = ['# Candidate queue (review only)', '']
        for name in sorted(names, key=ordering):
            if name in pending:
                lines.append(f'- {name}: blocked: {pending[name]}')
            elif name in results:
                lines.append(f"- [{name}]({name}/review.md): {results[name]['status']}")
            else:
                lines.append(f'- {name}: incomplete; see progress.txt and the latest attempt log')
        (config.parent / 'review.md').write_text('\n'.join(lines) + '\n')
    if pending:
        raise SystemExit('Queue has blocked candidates; see review.md')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('queue', type=Path, nargs='?')
    parser.add_argument('--rank', type=Path, metavar='SUMMARY', help='rank Refral minus native CPU gaps without acquiring the GPU')
    parser.add_argument('--inspect', type=Path, nargs='+', metavar='COMPARISON', help='render existing verified full comparisons; does not promote a patch')
    parser.add_argument('--target', metavar='SCENE/ROUTE')
    parser.add_argument('--noise', type=Path, metavar='AA_COMPARISON')
    parser.add_argument('--minutes', type=int, default=120, choices=range(1, 121), metavar='1..120')
    args = parser.parse_args()
    if sum(bool(value) for value in [args.queue, args.rank, args.inspect]) != 1:
        parser.error('Supply a queue, --rank SUMMARY, or --inspect COMPARISON [REPEAT]')
    if args.inspect:
        if not args.target or not args.noise:
            parser.error('--inspect requires --target and --noise')
        inspect_comparisons(args.inspect, args.target, args.noise)
        sys.exit(0)
    if args.rank:
        print('Scene/route\tp50 gap\tp95 gap (CPU ms/frame)')
        for key, median, tail in rank(read(args.rank)):
            print(f'{key}\t{median:+.3f}\t{tail:+.3f}')
        sys.exit(0)
    def interrupt(signum, frame):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, interrupt)
    try:
        with gpu_slot(root, wait=False):
            run_queue(args.queue.resolve(strict=True), args.minutes)
    except BlockingIOError:
        sys.exit('Mini GPU busy: skipped, no samples collected')
    except (TimeoutError, subprocess.TimeoutExpired, KeyboardInterrupt):
        sys.exit('Window ended: checkpoint retained; rerun the same queue to resume')
