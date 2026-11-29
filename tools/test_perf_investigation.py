import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from mini_gpu import gpu_slot
from perf_investigation import classify, improves, memory_review, quantiles, rank, screen, verify_cts


class CampaignTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        spec = importlib.util.spec_from_file_location('campaign', Path(__file__).with_name('perf-investigation.py'))
        self.campaign = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.campaign)

    def write(self, path, value):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value))

    def test_nearest_rank_and_majority(self):
        self.assertEqual(quantiles(range(1, 21)), [10, 19])
        with self.assertRaises(ValueError):
            quantiles([float('nan')])
        before = {'cpu': [10, 11], 'rounds': [{'cpu': [10, 11]}] * 3}
        after = {'cpu': [9, 11], 'rounds': [{'cpu': [9, 11]}] * 2 + [{'cpu': [12, 14]}]}
        self.assertFalse(improves(after, before, [1, 1]))
        self.assertTrue(improves(after, before, [.9, 1]))
        after['rounds'][1] = {'cpu': [12, 14]}
        self.assertFalse(improves(after, before, [.9, 1]))

    def test_verdicts(self):
        target = 'scene/js'
        def report(gain=2, flag=None, image=False):
            def cell(value, repeated):
                return {'cpu': [value] * 2, 'rounds': [{'cpu': [value] * 2}] * 3, 'repeat': [repeated, False]}
            return {'referenceDirectory': str(self.root), 'review': ['Inspect same-route image'] if image else [],
                    'rows': {target: cell(10 - gain, False), 'scene/rust': cell(12, flag == 'rust'), 'scene/native': cell(3, flag == 'native')}}
        self.write(self.root / 'summary.json', report(gain=0))
        noise = {'rows': {target: {'maxObservedDeltaMs': [1, 1]}}}
        for attempts, verdict in [([report()], 'recommended'), ([report(gain=.5)], 'rejected'),
                                  ([report(flag='native')], 'pending: native'), ([report(flag='rust')], 'pending: unconfirmed'),
                                  ([report(flag='rust')] * 2, 'tradeoff'), ([report(image=True), report()], 'pending: inspect')]:
            self.assertTrue(classify(attempts, target, noise).startswith(verdict))
        self.assertEqual(rank(report())[0], ('scene/rust', 9, 9))

    def test_cts_process_exit_is_not_a_pass(self):
        path = self.root / 'js/results.json'
        run = {'backend': 'js', 'inventory': ['u/a', 'other'], 'environment': {'runtimeRevision': 'head'},
               'results': [{'url': 'u/a', 'status': 'pass', 'upstreamCompleted': True, 'errors': [], 'failed': 0, 'skipped': 0}]}
        self.write(path, run)
        self.assertEqual(verify_cts(self.root, '^u/', 'head', ['js']), 1)
        for selector, rev in [('^absent/', 'head'), ('^u/', 'old')]:
            with self.assertRaises(ValueError):
                verify_cts(self.root, selector, rev, ['js'])
        run['results'][0]['failed'] = 1
        self.write(path, run)
        with self.assertRaises(ValueError):
            verify_cts(self.root, '^u/', 'head', ['js'])

    def test_linked_tree_cannot_time_concurrently(self):
        main = self.root / 'main'
        other = self.root / 'other'
        subprocess.run(['git', 'init', '-q', str(main)], check=True)
        tree = subprocess.check_output(['git', '-C', str(main), 'mktree'], input=b'').strip()
        commit = subprocess.check_output(['git', '-C', str(main), '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid',
                                          'commit-tree', tree, '-m', 'fixture']).strip()
        subprocess.run(['git', '-C', str(main), 'worktree', 'add', '-qd', str(other), commit], check=True)
        with gpu_slot(main), self.assertRaises(BlockingIOError):
            with gpu_slot(other, wait=False):
                self.fail('linked worktree obtained the same lock')

    def test_candidate_limits(self):
        queue = self.root / 'queue.json'
        for ids in [[], ['a', 'b', 'c'], ['same', 'same'], ['../escape']]:
            self.write(queue, {'candidates': [{'id': name} for name in ids]})
            with self.assertRaises(ValueError):
                self.campaign.run_queue(queue, 1)

    def test_timeout_keeps_partial_queue_and_does_not_start_another(self):
        queue = self.root / 'queue.json'
        noise = self.root / 'noise.json'
        self.write(noise, {})
        self.write(queue, {'noise': str(noise), 'candidates': [{'id': 'first'}, {'id': 'second'}]})
        with patch.object(self.campaign, 'run_candidate', side_effect=subprocess.TimeoutExpired('command', 60)) as run:
            with self.assertRaises(subprocess.TimeoutExpired):
                self.campaign.run_queue(queue, 1)
            self.assertEqual(run.call_count, 1)
        self.assertIn('second: incomplete', (self.root / 'review.md').read_text())

    def test_no_gain_queue_resumes_without_replaying_steps(self):
        campaign = self.campaign
        control = self.root / 'main'
        candidate = self.root / 'patch'
        git = ['git', '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid']
        def command(*args, cwd=control):
            return subprocess.check_output([*git, *args], cwd=cwd, text=True).strip()
        subprocess.run(['git', 'init', '-q', str(control)], check=True)
        command('commit', '-q', '--allow-empty', '-m', 'fixture')
        base = command('rev-parse', 'HEAD')
        command('update-ref', 'refs/remotes/origin/main', base)
        command('worktree', 'add', '-qd', str(candidate), base)
        self.write(candidate / 'packages/fixture.json', {})
        command('add', 'packages', cwd=candidate)
        command('commit', '-qm', 'fixture change', cwd=candidate)
        head = command('rev-parse', 'HEAD', cwd=candidate)
        queue = self.root / 'campaign/queue.json'
        noise = self.root / 'noise.json'
        target = 'aquarium/js'
        self.write(noise, {'suite': campaign.suite, 'revision': base, 'referenceRevision': base, 'binaries': {},
                           'referenceBinaries': {}, 'review': [], 'rows': {target: {'maxObservedDeltaMs': [1, 1]}}})
        item = dict(id='trial', target=target, tree=str(candidate), head=head, problem='fixture', change='fixture',
                    prediction='fixture', counterexample='fixture', ctsNotApplicable='fixture', memoryRequired=False)
        self.write(queue, dict(control=str(control), base=base, noise=str(noise), candidates=[item]))
        real_root = campaign.root
        for name in ['tools/browser-baseline-report.mjs', 'tools/browser-baseline-metrics.mjs', 'benchmarks/browser-baseline-v1.json',
                     'benchmarks/browser-baseline-v1-images.json']:
            path = control / name
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(real_root / name, path)
        command('config', 'core.excludesFile', str(self.root / 'ignored'))
        (self.root / 'ignored').write_text('/benchmarks/\n/tools/\n')
        binpath = self.root / 'bin'
        binpath.mkdir()
        for name in ['pnpm', 'node']:
            (binpath / name).symlink_to('/usr/bin/true')
        result = dict(gain=False, control={'cpu': [10, 11]}, candidate={'cpu': [10, 11]})
        with patch.object(campaign, 'root', control), patch.dict(os.environ, PATH=str(binpath) + ':' + os.environ['PATH']), patch.object(campaign, 'screen', return_value=result) as probe:
            campaign.run_queue(queue, 1)
            campaign.run_queue(queue, 1)
            self.assertEqual(probe.call_count, 1)
        state = json.loads((queue.parent / 'checkpoint.json').read_text())
        self.assertEqual(len(state['steps']), 8)
        for key, out in state['steps'].items():
            env = json.loads((Path(out) / 'command.json').read_text())['env']
            self.assertEqual(env['REFRAL_BENCHMARK'], '1' if '/screen-' in key else '0')
        self.assertIn('rejected', (queue.parent / 'review.md').read_text())

    def test_screen_requires_matching_work_images_and_build(self):
        scene, route = 'aquarium', 'js'
        revisions = {'control': 'one', 'candidate': 'two'}
        dirs = {role: [] for role in revisions}
        for role in dirs:
            path = self.root / role
            manifest = {'revision': revisions[role], 'status': '', 'rounds': 1, 'warmup': 30, 'samples': 2,
                        'hardware': 'gpu', 'os': 'os', 'node': 'node', 'revisions': {}, 'hashes': {}}
            self.write(path / 'environment.json', manifest)
            raw = {'browser': 'chrome', 'status': 'pass', 'round': 1, 'name': scene, 'backend': route, 'errors': [],
                   'measurement': {'cpu': [4, 4] if role == 'control' else [2, 2], 'errors': [], 'glError': 0,
                                   'width': 1, 'height': 1, 'core': route, 'adapter': {'isFallbackAdapter': False}, 'auditDraws': 8}}
            self.write(path / '1-aquarium-js.json', raw)
            (path / '1-aquarium-js.png').write_bytes(b'image')
            dirs[role] = [path, *(shutil.copytree(path, self.root / f'{role}-{index}') for index in (2, 3))]
        args = (dirs, scene, route, 8, {'warmup': 30, 'samples': 2}, [1, 1], revisions)
        self.assertTrue(screen(*args)['gain'])
        (path / '1-aquarium-js.png').write_bytes(b'other image')
        with self.assertRaises(ValueError):
            screen(*args)
        raw['measurement']['auditDraws'] = 7
        self.write(path / '1-aquarium-js.json', raw)
        with self.assertRaisesRegex(ValueError, 'mismatched'):
            screen(*args)

    def test_memory_gate_requires_sparse_and_live_evidence(self):
        probe = {'headless': True, 'browser': 'chrome', 'hardware': 'mini', 'revision': ['a', 'b'], 'pages': []}
        for stage, rev in zip(['control', 'js'], probe['revision']):
            common = {'scene': 'cubes', 'stage': stage, 'revision': rev, 'adapter': {'isFallbackAdapter': False}}
            view = {'views': 32, 'intact': True, 'backing': 800}
            probe['pages'].append({**common, 'kind': 'retained', 'round': 1, 'retained': {'denseFrame': view, 'sparse16Frames': view}})
            for index in range(1, 4):
                heap = [{'label': label, 'backingStorageSize': 999} for label in ['warmup-gc', *(['sample'] * 24), 'finish-gc']]
                probe['pages'].append({**common, 'kind': 'live', 'round': index, 'heap': heap})
        args = (probe, ['a', 'b'], {'browser': 'chrome', 'cpu': 'mini'}, ['cubes'])
        self.assertIn('800', memory_review(*args))
        probe['pages'][0]['retained']['sparse16Frames']['intact'] = False
        with self.assertRaisesRegex(ValueError, 'corrupted'):
            memory_review(*args)
