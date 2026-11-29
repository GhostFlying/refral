"""Policy for the local-only, review-before-merge Mini campaign."""
import hashlib
import json
import math
import re
from pathlib import Path


def read(path):
    return json.loads(Path(path).read_text())


def quantiles(samples):
    if not samples or not all(math.isfinite(value) and value >= 0 for value in samples):
        raise ValueError('Invalid CPU samples')
    ordered = sorted(samples)
    return [ordered[math.ceil(len(ordered) * fraction) - 1] for fraction in (0.5, 0.95)]


def improves(after, before, noise):
    return (before['cpu'][0] - after['cpu'][0] > noise[0] and
            sum(left['cpu'][0] < right['cpu'][0] for left, right in zip(after['rounds'], before['rounds'])) >= 2)


def screen(dirs, scene, route, draws, suite, noise, revisions):
    pairs = {}
    for role, paths in dirs.items():
        if len(paths) != 3 or len({path.resolve() for path in paths}) != 3:
            raise ValueError('Expected three distinct screen rounds')
        frames = []
        rounds = []
        signatures = []
        for path in paths:
            env = read(path / 'environment.json')
            stem = ('round-' if draws is None else '') + f'1-{scene}-{route}'
            raw = read(path / (stem + '.json'))
            if draws is None:
                metric = raw['result']
                samples = [frame['cpuMs'] for frame in metric['frames']]
                work = [[frame[key] for key in ('seconds', 'calls', 'triangles', 'lines', 'points')] for frame in metric['frames']]
                identity = [env[key] for key in ('browser', 'cpu', 'release', 'architecture')]
                clean = env['headless'] and env['trackedDiffSha256'] == hashlib.sha256(b'').hexdigest()
            else:
                metric = raw['measurement']
                samples = metric['cpu']
                work = [metric['auditDraws'], metric.get('auditUniforms')]
                identity = [raw['browser'], env['hardware'], env['os'], env['node'], env['revisions']]
                clean = not env['status'] and raw['status'] == 'pass' and work[0] == draws
            if (not clean or env['revision'] != revisions[role] or
                    [env['rounds'], raw['round'], env['warmup'], env['samples'], raw.get('name', raw.get('scene')), raw['backend'],
                     metric.get('core', metric.get('selectedCore')), len(samples), metric['glError'], raw['errors'],
                     metric.get('errors', metric.get('gpuErrors')), metric['adapter']['isFallbackAdapter']]
                    != [1, 1, suite['warmup'], suite['samples'], scene, route, route, suite['samples'], 0, [], [], False]):
                raise ValueError('Incomplete or mismatched screening run: ' + str(path))
            signatures.append([identity, work, metric['width'], metric['height'], metric['adapter'],
                               {key: val for key, val in env['hashes'].items() if not key.endswith('refral_core.wasm')},
                               hashlib.sha256((path / (stem + '.png')).read_bytes()).hexdigest()])
            rounds.append({'cpu': quantiles(samples)})
            frames.extend(samples)
        pairs[role] = ({'cpu': quantiles(frames), 'rounds': rounds}, signatures)
    baseline, candidate = pairs['control'], pairs['candidate']
    if baseline[1] != candidate[1]:
        raise ValueError('Work, environment or target image differs; inspect before continuing')
    return {'control': baseline[0], 'candidate': candidate[0], 'gain': improves(candidate[0], baseline[0], noise)}


def verify_cts(directory, selector, revision, routes):
    inventories = []
    for route in routes:
        run = read(Path(directory) / route / 'results.json')
        expected = [url for url in run['inventory'] if re.search(selector, url)]
        rows = run['results']
        if (not expected or run['environment']['runtimeRevision'] != revision or run['backend'] != route or
                sorted(expected) != sorted(row['url'] for row in rows) or any(
                    row['status'] != 'pass' or not row['upstreamCompleted'] or row['failed'] or row['skipped'] or row['errors'] for row in rows)):
            raise ValueError('Missing or nonpassing original CTS evidence: ' + route)
        inventories.append(expected)
    if not all(inventory == inventories[0] for inventory in inventories):
        raise ValueError('CTS identities differ between routes')
    return len(inventories[0])


def rank(summary):
    gaps = []
    for key, row in summary['rows'].items():
        scene, route = key.split('/')
        if route != 'native':
            native = summary['rows'][scene + '/native']['cpu']
            gaps.append((key, *(value - ref for value, ref in zip(row['cpu'], native))))
    return sorted(gaps, key=lambda row: -row[1])


def memory_review(probe, revisions, environment, scenes):
    if ([probe['headless'], probe['revision'], probe['browser'], probe['hardware']] !=
            [True, revisions, environment['browser'], environment['cpu']]):
        raise ValueError('Wrong revision, hardware or browser for memory probes')
    rows = {}
    for page in probe['pages']:
        key = (page['stage'], page['kind'], page['scene'], page['round'])
        if (key in rows or page['stage'] not in ('control', 'js') or page['adapter']['isFallbackAdapter'] or
                page['revision'] != revisions[int(page['stage'] == 'js')]):
            raise ValueError('Duplicate or mismatched memory probe')
        rows[key] = page
    lines = []
    for scene in scenes:
        values = []
        for stage in ('control', 'js'):
            retained = rows[stage, 'retained', scene, 1]['retained']
            dense, sparse = retained['denseFrame'], retained['sparse16Frames']
            if not (dense['intact'] and sparse['intact'] and dense['views'] > 0 and sparse['views'] == 32):
                raise ValueError('Incomplete or corrupted retained uniforms')
            peaks = []
            for index in range(1, 4):
                heap = rows[stage, 'live', scene, index]['heap']
                if len(heap) != 26 or heap[0]['label'] != 'warmup-gc' or heap[-1]['label'] != 'finish-gc':
                    raise ValueError('Incomplete sampled peak')
                peaks.append(max(point['backingStorageSize'] for point in heap))
            values.append((dense['backing'], sparse['backing'], peaks))
        lines.append(f'{scene} dense bytes, sparse bytes, three sampled peaks: {values[0]} → {values[1]}')
    return '\n'.join(lines)


def classify(reports, target, noise):
    flags = []
    if any(any('image' in item.lower() for item in report['review']) for report in reports):
        flags.append('inspect image')
    if any(any(row['repeat']) for key, row in reports[-1]['rows'].items() if key.endswith('/native')):
        flags.append('native drift')
    def slow(report):
        return {(key, index) for key, row in report['rows'].items() if not key.endswith('/native')
                for index, repeat in enumerate(row['repeat']) if repeat}
    repeated = slow(reports[0]) & slow(reports[1]) if len(reports) == 2 else set()
    if repeated:
        flags.append('repeated regression: ' + ', '.join(f'{key} p{(50, 95)[index]}' for key, index in sorted(repeated)))
    if slow(reports[-1]) - repeated:
        flags.append('unconfirmed regression')
    if flags:
        return ('tradeoff: ' if repeated else 'pending: ') + '; '.join(flags)
    for report in reports:
        before = read(Path(report['referenceDirectory']) / 'summary.json')['rows'][target]
        if not improves(report['rows'][target], before, noise['rows'][target]['maxObservedDeltaMs']):
            return 'rejected: target gain not reproducible'
    return 'recommended'


def matrix(report):
    before = read(Path(report['referenceDirectory']) / 'summary.json')
    lines = ['| Scene / route | Before p50 / p95 | After p50 / p95 | Δ ms/frame | Δ % |',
             '|---|---:|---:|---:|---:|']
    for key, row in report['rows'].items():
        prior = before['rows'][key]['cpu']
        percent = [100 * delta / value if value else None for delta, value in zip(row['deltaMs'], prior)]
        cells = [' / '.join('n/a' if value is None else f'{value:.3f}' for value in series)
                 for series in (prior, row['cpu'], row['deltaMs'], percent)]
        lines.append('| ' + ' | '.join([key, *cells]) + ' |')
    return '\n'.join(lines)
