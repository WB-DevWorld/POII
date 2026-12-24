"""Tests for storage_report.py, run by storage-report.test.mjs (or: python3 infra/scripts/storage_report_test.py).

The classes are named after the eight conditions the owner set on 2026-12-24 before any clean-up may be built. Decisions
runs on made-up inventories. RealDocker builds tiny images and runs a writing app on the local Docker: only with
POII_STORAGE_DOCKER_TEST=1 or on CI. It removes only images, containers and volumes it made itself, by exact name or id.
"""
import copy
import datetime as dt
import fcntl
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.dont_write_bytecode = True
import storage_report as report  # noqa: E402

NOW = report.now().replace(microsecond=0)


def ago(hours):
    return (NOW - dt.timedelta(hours=hours)).isoformat()


def image(number, hours, repository='registry.example.test/shop/api', **extra):
    return {'id': f'sha256:{number:064x}', 'createdAt': ago(hours), 'bytes': 300_000_000, 'uniqueBytes': 90_000_000,
            'tags': [f'{repository}:v{number}'], 'digests': [], 'project': None, **extra}


def container(name, used, state='running', project='shop', volumes=(), **extra):
    return {'id': name, 'name': name, 'image': used['id'], 'state': state, 'project': project, 'service': name,
            'volumes': list(volumes), 'logDriver': 'json-file', 'logLimited': False, 'logBytes': 0, **extra}


def inventory(images, containers=(), volumes=(), hours=0, cache=0):
    return {'schema': 1, 'server': report.server_id(), 'takenAt': ago(hours),
            'disk': {'bytes': 100, 'freeBytes': 50, 'files': 100, 'freeFiles': 50},
            'images': copy.deepcopy(list(images)), 'containers': list(containers),
            'volumes': [{'name': name, 'createdAt': ago(9000), 'bytes': 5, 'project': None} for name in volumes],
            'buildCache': {'records': 3, 'bytes': cache, 'inUse': 0}}


POLICY = {'schema': 1, 'environment': 'staging', 'projects': [
    {'name': 'shop', 'owner': 'shop team', 'repositories': ['registry.example.test/shop/api'], 'keepReleases': 2, 'pullable': True}]}


class Base(unittest.TestCase):
    def setUp(self):
        self.images = [image(number, 100 + 100 * number) for number in range(1, 21)]  # 1 is the newest

    def of(self, items, thing):
        return next(item for item in items if item['id'] == (thing if isinstance(thing, str) else thing['id']))

    def decide(self, images=None, containers=(), policy=POLICY, volumes=(), earlier=True, **extra):
        images = self.images if images is None else images
        previous = inventory(images, hours=48) if earlier is True else earlier
        return report.decide(inventory(images, containers, volumes, **extra), policy, previous or None)

    def chosen(self, items):
        return [item['id'] for item in items if item['decision'] == report.CANDIDATE]


class C0_WhatItChooses(Base):
    def test_only_the_oldest_unused_releases_within_the_run_limit(self):
        self.assertEqual(self.chosen(self.decide()), [entry['id'] for entry in self.images[16:]])  # 20% of 20

    def test_without_a_policy_nothing_is_ever_chosen(self):
        self.assertEqual(self.chosen(self.decide(policy=None)), [])


class C1_RunningApps(Base):
    def test_an_image_in_use_is_protected_in_every_container_state(self):
        for state in ('running', 'paused', 'restarting', 'created', 'exited', 'dead'):
            with self.subTest(state):
                old = self.images[-1]
                entry = self.of(self.decide(containers=[container('api', old, state)]), old)
                self.assertEqual(entry['decision'], report.PROTECT)

    def test_a_finished_job_of_a_running_app_is_protected(self):
        # POII's own shape: `migrate` and `storage-init` finish at every release and hold the current image.
        items = self.decide(containers=[container('api', self.images[0]), container('migrate', self.images[0], 'exited')])
        self.assertEqual(self.of(items, 'migrate')['decision'], report.PROTECT)

    def test_no_container_is_ever_chosen(self):
        items = self.decide(containers=[container('left-over', self.images[-1], 'exited', project=None)])
        self.assertEqual(self.of(items, 'left-over')['decision'], report.REVIEW)


class C2_ActiveData(Base):
    def test_a_volume_is_never_chosen_attached_or_not(self):
        items = self.decide(containers=[container('db', self.images[0], volumes=['data'])], volumes=['data', 'old_database'])
        self.assertEqual(self.of(items, 'data')['decision'], report.PROTECT)
        self.assertEqual(self.of(items, 'old_database')['decision'], report.REVIEW)

    def test_a_policy_cannot_ask_for_volumes(self):
        for setting in ('volumes', 'cleanVolumes', 'paths'):
            with self.assertRaises(report.Refused):
                report.check_policy({**POLICY, setting: True})


class C3_BuildsAndReleases(Base):
    def test_the_newest_releases_are_kept(self):
        items = self.decide()
        self.assertEqual([self.of(items, entry)['decision'] for entry in self.images[:3]], [report.KEEP, report.KEEP, report.WAIT])

    def test_keeping_fewer_than_two_releases_is_refused(self):
        for keep in (0, 1, True, None, '3'):
            with self.assertRaises(report.Refused):
                report.check_policy({**POLICY, 'projects': [{**POLICY['projects'][0], 'keepReleases': keep}]})

    def test_a_new_build_waits_even_when_newer_ones_exist(self):
        images = [image(number, number) for number in range(1, 21)]
        self.assertEqual(self.chosen(self.decide(images)), [])

    def test_an_image_waits_until_it_was_seen_unused_a_day_earlier(self):
        # A rollback downloads an old image minutes before it starts it: old by date, new to this server.
        for earlier in (False, inventory([], hours=48), inventory(self.images, hours=2),
                        inventory(self.images, [container('api', entry) for entry in self.images], hours=48)):
            self.assertEqual(self.chosen(self.decide(earlier=earlier)), [])

    def test_a_pinned_release_is_protected_by_id_tag_or_digest(self):
        old = self.images[-1]
        old['digests'] = ['registry.example.test/shop/api@sha256:' + 'ab' * 32]
        for pin in (old['id'], ':v20', 'sha256:' + 'ab' * 32):
            self.assertEqual(self.of(self.decide(policy={**POLICY, 'pinned': [pin]}), old)['decision'], report.PROTECT)

    def test_an_image_that_exists_only_here_is_left_to_a_person(self):
        # Docker's containerd store gives local builds a digest too, so a digest proves nothing about a registry.
        policy = {**POLICY, 'projects': [{**POLICY['projects'][0], 'pullable': False}]}
        items = self.decide(policy=policy)
        self.assertEqual(self.chosen(items), [])
        self.assertEqual(self.of(items, self.images[-1])['decision'], report.REVIEW)


class C4_SharedCaches(Base):
    def test_the_cache_is_one_shared_line_and_only_a_cap_can_be_proposed(self):
        for cap, size, decision in ((None, 9e9, report.KEEP), (10_000_000_000, 9e9, report.KEEP), (4_000_000_000, 9e9, report.REVIEW),
                                    (0, 9e9, report.KEEP), (1, 9e9, report.KEEP)):  # a cap that would empty it is ignored
            lines = [item for item in self.decide(policy={**POLICY, 'buildCacheMaxBytes': cap}, cache=size) if item['kind'] == 'build-cache']
            self.assertEqual([item['decision'] for item in lines], [decision])


class C5_UserData(Base):
    def test_the_tool_can_run_only_docker_commands_that_read(self):
        for command in (('volume', 'rm', 'x'), ('volume', 'prune'), ('image', 'rm', 'x'), ('rm', 'x'), ('system', 'prune'), ('builder', 'prune'),
                        ('buildx', 'prune'), ('exec', 'x', 'sh'), ('cp', 'x', 'y'), ('run', 'x'), ('stop', 'x'), ('image',), ()):
            with self.subTest(command), mock.patch.object(report.subprocess, 'run') as run, self.assertRaises(report.Refused):
                report.docker_read(*command)
            run.assert_not_called()

    def test_the_source_has_no_other_way_to_run_or_delete(self):
        source = Path(report.__file__).read_text(encoding='utf-8')
        self.assertEqual(len(re.findall(r'subprocess\.(?!TimeoutExpired)\w+\(', source)), 1)
        self.assertEqual(re.findall(r'os\.(?:remove|rmdir|system|popen|exec\w*|truncate)|shutil|rmtree', source), [])
        self.assertEqual(source.count('os.unlink('), 1)  # its own temporary file, in save()


class C6_Ownership(Base):
    def test_an_unknown_owner_means_protected(self):
        other = image(50, 9000, 'registry.example.test/other/api')
        nameless = image(51, 9000, tags=[])
        lookalike = image(52, 9000, 'registry.example.test/shop/api-old')
        items = self.decide(self.images + [other, nameless, lookalike])
        self.assertEqual({self.of(items, entry)['decision'] for entry in (other, nameless, lookalike)}, {report.PROTECT})

    def test_an_image_two_projects_use_is_protected(self):
        policy = {**POLICY, 'projects': POLICY['projects'] + [{**POLICY['projects'][0], 'name': 'other', 'repositories': ['b.test/x']}]}
        self.images[-1]['tags'].append('b.test/x:1')
        self.assertEqual(self.of(self.decide(policy=policy), self.images[-1])['decision'], report.PROTECT)

    def test_a_policy_cannot_loosen_the_limits_or_name_a_wildcard(self):
        shop = POLICY['projects'][0]
        for change in ({'minAgeHours': 1}, {'maxShare': 0.9}, {'maxShare': True}, {'minUnusedHours': 0}, {'environment': 'live'}, {'schema': 2},
                       {'projects': [{**shop, 'repositories': ['registry.example.test/*']}]}, {'projects': [shop, shop]}, {'projects': [{**shop, 'owner': ''}]}):
            with self.subTest(change), self.assertRaises(report.Refused):
                report.check_policy({**POLICY, **change})

    def test_an_earlier_inventory_of_another_server_is_refused(self):
        with self.assertRaises(report.Refused):
            self.decide(earlier={**inventory(self.images, hours=48), 'server': 'another'})


class Verifying(Base):
    def setUp(self):
        super().setUp()
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        for name in (signal.SIGTERM, signal.SIGINT):
            self.addCleanup(signal.signal, name, signal.getsignal(name))
        self.lock, self.audit = os.path.join(folder.name, 'deploy.lock'), os.path.join(folder.name, 'audit.jsonl')
        Path(self.lock).touch()
        self.policy = {**POLICY, 'releaseLocks': [self.lock]}
        self.previous = inventory(self.images, hours=48)
        self.plan = report.make_plan(inventory(self.images), self.policy, self.previous)

    def verify(self, take=None, **changes):
        return report.verify({**self.plan, **changes}, self.policy, self.previous, self.audit, take or (lambda: inventory(self.images)))


class C7_Races(Verifying):
    def test_an_app_that_starts_after_the_plan_is_safe(self):
        started = self.images[-1]
        results, _ = self.verify(lambda: inventory(self.images, [container('api', started)]))
        self.assertEqual({entry['id']: entry['allowed'] for entry in results}[started['id']], False)

    def test_everything_is_read_again_for_every_item(self):
        reads = []

        def take():  # From the second read on, an app uses the oldest images.
            reads.append(1)
            return inventory(self.images, [container(f'app-{n}', entry) for n, entry in enumerate(self.images)] if len(reads) > 1 else [])
        results, _ = self.verify(take)
        self.assertEqual(len(reads), len(results))
        self.assertEqual([entry['allowed'] for entry in results], [True] + [False] * (len(results) - 1))

    def test_an_image_that_is_gone_is_not_an_error(self):
        results, _ = self.verify(lambda: inventory(self.images[:16]))
        self.assertFalse(any(entry['allowed'] for entry in results))

    def test_a_running_release_or_a_second_run_stops_it(self):
        with open(self.lock, encoding='utf-8') as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            with self.assertRaisesRegex(report.Refused, 'is running'):
                self.verify()
        self.verify()

    def test_a_release_cannot_start_during_the_check(self):
        def take():
            with open(self.lock, encoding='utf-8') as handle, self.assertRaises(BlockingIOError):
                fcntl.flock(handle, fcntl.LOCK_SH | fcntl.LOCK_NB)  # not even a shared one, so two checks cannot overlap
            return inventory(self.images)
        self.verify(take)

    def test_a_missing_lock_or_a_link_in_its_place_stops_it(self):
        os.rename(self.lock, self.lock + '.real')
        with self.assertRaises(report.Refused):
            self.verify()
        os.symlink(self.lock + '.real', self.lock)
        with self.assertRaises(report.Refused):
            self.verify()

    def test_a_plan_for_another_server_policy_or_day_is_refused(self):
        for change in ({'server': 'another'}, {'policy': 'another'}, {'madeAt': ago(25)}, {'madeAt': ago(-2)}, {'schema': 2}):
            with self.subTest(change), self.assertRaises(report.Refused):
                self.verify(**change)

    def test_an_edited_plan_cannot_add_a_running_image(self):
        running = self.images[0]
        items = [{'kind': 'image', 'id': running['id'], 'decision': report.CANDIDATE}, {'kind': 'volume', 'id': 'data', 'decision': report.CANDIDATE}]
        results, _ = self.verify(lambda: inventory(self.images, [container('api', running)], ['data']), items=items)
        self.assertEqual([entry['allowed'] for entry in results], [False, False])


class C8_Oversight(Verifying):
    def test_every_check_is_in_a_log_that_shows_changes(self):
        results, _ = self.verify()
        self.verify()
        lines = Path(self.audit).read_text(encoding='utf-8').splitlines()
        self.assertEqual(len(lines), 2 * (len(results) + 2))
        self.assertEqual(os.stat(self.audit).st_mode & 0o777, 0o600)
        report.audit_check(self.audit)
        for changed in (lines[:2] + lines[3:], [lines[0], lines[1].replace('true', 'false')] + lines[2:], lines[1:], ['x'] + lines):
            Path(self.audit).write_text('\n'.join(changed) + '\n', encoding='utf-8')
            with self.assertRaises(report.Refused):
                report.audit_check(self.audit)
            with self.assertRaises(report.Refused):  # and nothing is added to a log that was changed
                self.verify()

    def test_it_stops_between_two_items_and_says_so(self):
        def take():
            os.kill(os.getpid(), signal.SIGTERM)
            return inventory(self.images)
        results, interrupted = self.verify(take)
        self.assertEqual((len(results), interrupted), (1, True))
        self.assertIn('verify.interrupted', Path(self.audit).read_text(encoding='utf-8').splitlines()[-1])
        self.assertEqual(self.verify()[1], False)  # the locks were let go, and the next run is whole

    def test_the_metrics_name_no_project(self):
        current = inventory(self.images)
        text = report.metrics_text(current, report.make_plan(current, self.policy, self.previous))
        self.assertIn('storage_report_bytes{kind="image",decision="candidate"} 360000000', text)
        self.assertNotIn('shop', text)


APP = r'''
#include <stdio.h>
#include <unistd.h>
int main(void) { for (long n = 1;; n++) { FILE *f = fopen("/data/counter", "w"); if (!f) return 1; fprintf(f, "%ld\n", n); fclose(f); usleep(20000); } }
'''


def docker(*args, check=True):
    return subprocess.run(['docker', *args], capture_output=True, text=True, check=check, timeout=60)


wanted = os.environ.get('POII_STORAGE_DOCKER_TEST') == '1' or os.environ.get('CI') == 'true'
able = bool(shutil.which('docker') and shutil.which('cc')) and docker('info', check=False).returncode == 0


@unittest.skipUnless(wanted and able, 'needs POII_STORAGE_DOCKER_TEST=1 (or CI), Docker and a C compiler')
class RealDocker(unittest.TestCase):
    """The plan carried out by the test itself, with `docker image rm <id>` and never --force, beside a writing app."""

    @classmethod
    def setUpClass(cls):
        cls.name = f'poii-storage-test-{os.getpid()}'
        cls.folder = tempfile.mkdtemp()
        cls.addClassCleanup(shutil.rmtree, cls.folder)
        cls.addClassCleanup(cls.clean)
        source = Path(cls.folder, 'app.c')
        source.write_text(APP, encoding='utf-8')
        subprocess.run(['cc', '-static', '-o', str(Path(cls.folder, 'app')), str(source)], check=True)
        cls.ids = []
        for number in range(1, 13):  # 12 releases, oldest first
            root = Path(cls.folder, f'root-{number}')
            (root / 'data').mkdir(parents=True)
            shutil.copy(Path(cls.folder, 'app'), root / 'app')
            (root / 'release').write_text(f'{number} {cls.name}', encoding='utf-8')
            subprocess.run(['tar', '-C', str(root), '-cf', f'{root}.tar', '.'], check=True)
            docker('import', '--change', 'CMD ["/app"]', f'{root}.tar', f'{cls.name}:v{number}')
            cls.ids.append(docker('image', 'inspect', '--format', '{{.Id}}', f'{cls.name}:v{number}').stdout.strip())
        cls.app(f'{cls.name}-api', 1)    # the oldest release still runs: age alone would choose it
        docker('run', '--name', f'{cls.name}-job', '--label', f'{report.PROJECT_LABEL}={cls.name}', '--entrypoint', '/no-such-file',
               cls.ids[1], check=False)     # a finished job of the same app holds the second oldest
        docker('volume', 'create', f'{cls.name}-unused')

    @classmethod
    def app(cls, name, release):
        return docker('run', '--detach', '--name', name, '--label', f'{report.PROJECT_LABEL}={cls.name}',
                      '--volume', f'{cls.name}-data:/data', cls.ids[release - 1], check=False)

    @classmethod
    def clean(cls):
        for name in ('api', 'job', 'late'):
            docker('rm', '--force', f'{cls.name}-{name}', check=False)
        for number in range(1, 13):
            docker('image', 'rm', f'{cls.name}:v{number}', check=False)
        for name in ('data', 'unused'):
            docker('volume', 'rm', f'{cls.name}-{name}', check=False)

    def counter(self):
        target = Path(self.folder, 'counter')
        for _ in range(50):  # the file is empty for a moment at each write
            docker('cp', f'{self.name}-api:/data/counter', str(target))
            if target.read_text(encoding='utf-8').strip():
                return int(target.read_text(encoding='utf-8'))
        raise AssertionError('the app wrote nothing')

    def mine(self, taken):
        """Only this test's own images, dated four days back and one day apart, as a server's would be."""
        taken['images'] = [entry for entry in taken['images'] if entry['id'] in self.ids]
        for entry in taken['images']:
            entry['createdAt'] = ago(100 + 24 * (12 - self.ids.index(entry['id'])))
        return taken

    def test_a_plan_carried_out_beside_a_running_app(self):
        lock = Path(self.folder, 'deploy.lock')
        lock.touch()
        for name in (signal.SIGTERM, signal.SIGINT):
            self.addCleanup(signal.signal, name, signal.getsignal(name))
        policy = {'schema': 1, 'environment': 'staging', 'releaseLocks': [str(lock)], 'projects': [
            {'name': 'test', 'owner': 'this test', 'repositories': [self.name], 'keepReleases': 3, 'pullable': True}]}
        before = self.mine(report.scan())
        previous = {**before, 'takenAt': ago(48), 'containers': []}
        started = docker('inspect', '--format', '{{.State.StartedAt}} {{.RestartCount}}', f'{self.name}-api').stdout
        volumes = set(docker('volume', 'ls', '--quiet').stdout.split())
        first = self.counter()

        plan = report.make_plan(before, policy, previous)
        chosen = [item['id'] for item in plan['items'] if item['decision'] == report.CANDIDATE]
        self.assertEqual(set(chosen), set(self.ids[2:4]))  # not 1 and 2, which are in use; at most 20% of 12
        self.assertEqual(self.app(f'{self.name}-late', 3).returncode, 0)  # an old release is started after the plan
        results, _ = report.verify(plan, policy, previous, None, lambda: self.mine(report.scan(sizes=False)))
        self.assertEqual({entry['id']: entry['allowed'] for entry in results}, {self.ids[2]: False, self.ids[3]: True})
        for entry in results:
            if entry['allowed']:
                docker('image', 'rm', entry['id'])

        left = set(docker('image', 'ls', '--all', '--quiet', '--no-trunc').stdout.split())
        self.assertEqual([number for number, entry in enumerate(self.ids, 1) if entry not in left], [4])
        self.assertEqual(docker('inspect', '--format', '{{.State.StartedAt}} {{.RestartCount}}', f'{self.name}-api').stdout, started)
        self.assertGreater(self.counter(), first)  # still writing to its volume
        self.assertEqual(set(docker('volume', 'ls', '--quiet').stdout.split()), volumes)
        docker('rm', '--force', f'{self.name}-late')
        self.assertEqual(self.app(f'{self.name}-late', 11).returncode, 0)  # the rollback release still starts
        docker('rm', '--force', f'{self.name}-late')

    def test_starting_an_app_while_its_image_is_removed(self):
        """The gap verify cannot close: Docker itself must refuse one of the two, every time."""
        outcomes = {'app won': 0, 'removal won': 0}
        for turn in range(40):
            tag = f'{self.name}:race'
            docker('import', '--change', 'CMD ["/app"]', '--change', f'LABEL turn={turn}', f'{self.folder}/root-12.tar', tag)
            target = docker('image', 'inspect', '--format', '{{.Id}}', tag).stdout.strip()
            done = {}
            race = [threading.Thread(target=lambda: done.update(rm=docker('image', 'rm', target, check=False).returncode)),
                    threading.Thread(target=lambda: done.update(run=docker('run', '--detach', '--pull', 'never', '--name', f'{self.name}-late', target, check=False).returncode))]
            for thread in race if turn % 2 else reversed(race):
                thread.start()
                time.sleep(0.004 * (turn % 5))
            for thread in race:
                thread.join()
            if done['run'] == 0:
                time.sleep(0.05)
                self.assertEqual(docker('inspect', '--format', '{{.State.Running}}', f'{self.name}-late').stdout.strip(), 'true', f'turn {turn}: {done}')
                outcomes['app won'] += 1
            else:
                self.assertEqual(done['rm'], 0, f'turn {turn}: neither worked')
                outcomes['removal won'] += 1
            docker('rm', '--force', f'{self.name}-late', check=False)
            docker('image', 'rm', tag, check=False)
            docker('image', 'rm', target, check=False)
        print(f'starting an app while its image is removed: {json.dumps(outcomes)}', file=sys.stderr)


if __name__ == '__main__':
    unittest.main()
