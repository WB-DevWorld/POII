#!/usr/bin/env python3
"""Reports what uses a Docker server's disk and what a clean-up would choose. It cannot delete anything.

Usage (runbook: docs/runbooks/storage-report.md):
  storage_report.py scan   [--out inventory.json]
  storage_report.py plan   --policy policy.json [--inventory FILE] [--previous FILE] [--out plan.json] [--metrics FILE]
  storage_report.py verify --policy policy.json --plan plan.json --previous FILE [--audit audit.jsonl]
  storage_report.py audit-check audit.jsonl

`scan` reads Docker and the disk. `plan` gives every image, container, volume and the build cache a decision and a
reason; without a policy nothing is ever a candidate. `verify` takes the release locks, reads everything again and
says which candidates would still be allowed: the check a remover must pass right before each removal.

Every Docker call goes through docker_read(), which refuses any command that is not on READ_COMMANDS. There is no
remover here. Python 3.9 or later, standard library only. Tests: infra/scripts/storage-report.test.mjs.
"""
import argparse
import contextlib
import datetime as dt
import fcntl
import hashlib
import json
import os
import re
import signal
import subprocess
import sys
import tempfile

SCHEMA = 1
# The only Docker commands this file can run. All of them read.
READ_COMMANDS = (
    ('ps',), ('inspect',), ('image', 'ls'), ('image', 'inspect'), ('volume', 'ls'), ('volume', 'inspect'), ('system', 'df'),
)
PROJECT_LABEL = 'com.docker.compose.project'
SERVICE_LABEL = 'com.docker.compose.service'
UNITS = {'B': 1, 'KB': 1e3, 'MB': 1e6, 'GB': 1e9, 'TB': 1e12}
# Decisions. Only `candidate` may ever be handed to a remover.
PROTECT, KEEP, WAIT, REVIEW, CANDIDATE = 'protect', 'keep', 'wait', 'review', 'candidate'


class Refused(Exception):
    """The run stops: going on would not be safe."""


def now():
    return dt.datetime.now(dt.timezone.utc)


def parse_time(text):
    """Docker's ISO times carry nanoseconds, which Python 3.9 cannot read."""
    match = re.match(r'(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?(Z|[+-]\d\d:\d\d)$', text or '')
    if not match:
        return None
    return dt.datetime.fromisoformat(match.group(1) + match.group(2).replace('Z', '+00:00'))


def parse_size(text):
    match = re.match(r'([\d.]+)\s*([kKMGT]?B)', text or '')
    return round(float(match.group(1)) * UNITS[match.group(2).upper()]) if match else 0


def docker_read(*args):
    if not any(args[:len(command)] == command for command in READ_COMMANDS):
        raise Refused(f'not a read-only Docker command: docker {" ".join(args)}')
    done = subprocess.run(['docker', *args], capture_output=True, text=True, timeout=300)
    if done.returncode != 0:
        raise Refused(f'docker {" ".join(args[:2])} failed: {done.stderr.strip()[:300]}')
    return done.stdout


def inspect(kind, ids):
    """One inspect per id: a container or image that disappears while we look is left out, not an error."""
    found = []
    for item in ids:
        try:
            command = ('inspect', '--type', 'container', item) if kind == 'container' else (kind, 'inspect', item)
            found += json.loads(docker_read(*command))
        except Refused as error:
            if 'no such' not in str(error).lower():
                raise
    return found


def server_id():
    """Ties a plan to one server without printing which one."""
    try:
        with open('/etc/machine-id', encoding='ascii') as file:
            name = file.read().strip()
    except OSError:
        name = ''
    if not name:
        raise Refused('/etc/machine-id is missing or empty, so a plan could not be tied to this server')
    return hashlib.sha256(f'poii-storage:{name}'.encode()).hexdigest()[:16]


def log_bytes(path):
    """The size of a container's log and its rotated files; None when they cannot be read (not root)."""
    if not path:
        return None
    folder, base = os.path.split(path)
    try:
        return sum(entry.stat(follow_symlinks=False).st_size for entry in os.scandir(folder) if entry.name.startswith(base))
    except OSError:
        return None


def scan(sizes=True):
    """What is on this server now. Without `sizes` it skips the slow measuring, for the checks right before a removal."""
    if os.environ.get('DOCKER_HOST', 'unix://').split('://')[0] != 'unix':
        raise Refused('DOCKER_HOST points at another machine; run this on the server itself')
    # Images first, containers last: an app that starts during the scan is then still seen as using its image.
    images = inspect('image', sorted(set(docker_read('image', 'ls', '--all', '--quiet', '--no-trunc').split())))
    volumes = inspect('volume', docker_read('volume', 'ls', '--quiet').split())
    usage = json.loads(docker_read('system', 'df', '--verbose', '--format', 'json')) if sizes else {}
    containers = inspect('container', docker_read('ps', '--all', '--quiet', '--no-trunc').split())

    unique = {row['ID']: parse_size(row.get('UniqueSize')) for row in usage.get('Images') or []}
    volume_sizes = {row['Name']: parse_size(row.get('Size')) for row in usage.get('Volumes') or []}
    cache = usage.get('BuildCache') or []
    disk = os.statvfs(os.environ.get('POII_STORAGE_DISK', '/'))
    return {
        'schema': SCHEMA, 'server': server_id(), 'takenAt': now().isoformat(timespec='seconds'),
        'disk': {
            'bytes': disk.f_blocks * disk.f_frsize, 'freeBytes': disk.f_bavail * disk.f_frsize,
            'files': disk.f_files, 'freeFiles': disk.f_favail,
        },
        'images': [{
            'id': image['Id'], 'createdAt': image.get('Created'), 'bytes': image.get('Size') or 0,
            'uniqueBytes': unique.get(image['Id'], 0), 'tags': image.get('RepoTags') or [],
            'digests': image.get('RepoDigests') or [],
            'project': ((image.get('Config') or {}).get('Labels') or {}).get(PROJECT_LABEL),
        } for image in images],
        'containers': [{
            'id': container['Id'], 'name': container['Name'].lstrip('/'), 'image': container['Image'],
            'state': container['State']['Status'], 'project': (container['Config'].get('Labels') or {}).get(PROJECT_LABEL),
            'service': (container['Config'].get('Labels') or {}).get(SERVICE_LABEL),
            'volumes': [mount['Name'] for mount in container.get('Mounts') or [] if mount.get('Type') == 'volume'],
            'logDriver': container['HostConfig']['LogConfig'].get('Type'),
            'logLimited': 'max-size' in (container['HostConfig']['LogConfig'].get('Config') or {})
                          or container['HostConfig']['LogConfig'].get('Type') not in ('json-file',),
            'logBytes': log_bytes(container.get('LogPath')) if sizes else None,
        } for container in containers],
        'volumes': [{
            'name': volume['Name'], 'createdAt': volume.get('CreatedAt'), 'bytes': volume_sizes.get(volume['Name'], 0),
            'project': (volume.get('Labels') or {}).get(PROJECT_LABEL),
        } for volume in volumes],
        'buildCache': {
            'records': len(cache), 'bytes': sum(parse_size(row.get('Size')) for row in cache if str(row.get('Shared')) != 'true'),
            'inUse': sum(1 for row in cache if str(row.get('InUse')) == 'true'),
        },
    }


# --- policy -----------------------------------------------------------------------------------------------------------

LIMITS = {  # setting: (default, least, most). A policy outside these is refused, so no project can loosen them.
    'minAgeHours': (72, 24, 24 * 365), 'minUnusedHours': (24, 24, 24 * 90),
    'maxShare': (0.2, 0.0, 0.2), 'planMaxAgeHours': (24, 1, 24),
}


def check_policy(policy):
    unknown = set(policy) - set(LIMITS) - {'schema', 'environment', 'projects', 'pinned', 'releaseLocks', 'buildCacheMaxBytes'}
    if policy.get('schema') != SCHEMA or unknown:
        raise Refused(f'the policy is not schema {SCHEMA} or has unknown settings: {sorted(unknown)}')
    if policy.get('environment') not in ('development', 'staging', 'production'):
        raise Refused('the policy must name its environment: development, staging or production')
    settings = {}
    for name, (default, least, most) in LIMITS.items():
        value = policy.get(name, default)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not least <= value <= most:
            raise Refused(f'{name} must be between {least} and {most}, got {value!r}')
        settings[name] = value
    seen = {}
    for project in policy.get('projects', []):
        keep = project.get('keepReleases')
        if not project.get('owner') or not project.get('name') or not project.get('repositories'):
            raise Refused('every project needs a name, an owner and its repositories')
        if isinstance(keep, bool) or not isinstance(keep, int) or keep < 2:
            raise Refused(f'{project["name"]}: keepReleases must be at least 2 (the running release and the one before it)')
        for repository in project['repositories']:
            if '*' in repository or repository in seen:
                raise Refused(f'{repository}: a repository is named exactly and belongs to one project')
            seen[repository] = project
    return settings, seen


def policy_hash(policy):
    return hashlib.sha256(json.dumps(policy, sort_keys=True).encode()).hexdigest()


def repository_of(reference):
    """`host:5000/team/app:tag` and `host/team/app@sha256:…` without the tag or digest."""
    name = reference.split('@')[0]
    head, _, last = name.rpartition('/')
    return f'{head}/{last.split(":")[0]}' if head else last.split(':')[0]


# --- decisions --------------------------------------------------------------------------------------------------------

def decide(inventory, policy, previous=None):
    """Every item once, with a decision and a reason. The first rule that fits wins, and every early rule protects."""
    if inventory.get('schema') != SCHEMA:
        raise Refused('the inventory was made by another version')
    settings, owners = check_policy(policy) if policy else check_policy({'schema': SCHEMA, 'environment': 'production'})
    policy = policy or {}
    taken = parse_time(inventory['takenAt'])
    if previous and previous.get('server') != inventory['server']:
        raise Refused('the earlier inventory is from another server')
    earlier_age = (taken - parse_time(previous['takenAt'])).total_seconds() / 3600 if previous else None
    unused_before = set()
    if previous and earlier_age >= settings['minUnusedHours']:
        used_then = {container['image'] for container in previous['containers']}
        unused_before = {image['id'] for image in previous['images']} - used_then

    items = []

    def add(kind, item, name, size, owner, decision, reason):
        items.append({'kind': kind, 'id': item, 'name': name, 'bytes': size, 'owner': owner, 'decision': decision, 'reason': reason})

    live = {container['project'] for container in inventory['containers']
            if container['project'] and container['state'] not in ('exited', 'dead', 'created')}
    users = {}
    for container in inventory['containers']:
        users.setdefault(container['image'], []).append(container['name'])
        if container['state'] not in ('exited', 'dead', 'created'):
            decision, reason = PROTECT, container['state']
        elif container['project'] in live:
            decision, reason = PROTECT, f'finished job of a running app ({container["project"]})'
        else:
            decision, reason = REVIEW, f'stopped ({container["state"]}); its owner decides'
        add('container', container['id'], container['name'], container['logBytes'] or 0, container['project'], decision, reason)

    # The newest N images of each repository are its kept releases.
    releases = {}
    for image in inventory['images']:
        for repository in {repository_of(reference) for reference in image['tags'] + image['digests']}:
            releases.setdefault(repository, []).append(image)
    kept = {}
    for repository, images in releases.items():
        if repository in owners:
            images.sort(key=lambda image: (image['createdAt'] or '', image['id']), reverse=True)
            for image in images[:owners[repository]['keepReleases']]:
                kept[image['id']] = repository
    pinned = policy.get('pinned', [])

    candidates = []
    for image in inventory['images']:
        names = image['tags'] or image['digests']
        name = names[0] if names else '(no name)'
        repositories = {repository_of(reference) for reference in image['tags'] + image['digests']}
        projects = {owners[repository]['name']: owners[repository] for repository in repositories if repository in owners}
        owner = next(iter(projects.values()))['owner'] if len(projects) == 1 else None
        created = parse_time(image['createdAt'])
        if image['id'] in users:
            decision, reason = PROTECT, f'used by {", ".join(sorted(users[image["id"]])[:3])}'
        elif any(pin and (pin == image['id'] or any(pin in reference for reference in image['tags'] + image['digests'])) for pin in pinned):
            decision, reason = PROTECT, 'pinned by the policy'
        elif not repositories <= set(owners) or len(projects) != 1:
            decision, reason = PROTECT, 'owner unknown' if len(projects) < 2 else 'shared by several projects'
        elif image['id'] in kept:
            decision, reason = KEEP, f'one of the newest releases of {kept[image["id"]]}'
        elif created is None or (taken - created).total_seconds() < settings['minAgeHours'] * 3600:
            decision, reason = WAIT, f'built less than {settings["minAgeHours"]} hours ago, or at an unknown time'
        elif image['id'] not in unused_before:
            decision, reason = WAIT, f'not yet seen unused at least {settings["minUnusedHours"]} hours apart'
        elif next(iter(projects.values())).get('pullable') is not True:
            decision, reason = REVIEW, 'not known to be in a registry, so it could not be downloaded again'
        else:
            decision, reason = CANDIDATE, 'an older release that nothing uses, and it can be downloaded again'
        add('image', image['id'], name, image['uniqueBytes'], owner, decision, reason)
        if decision == CANDIDATE:
            candidates.append((image['createdAt'], items[-1]))
    # At most maxShare of all images in one run, oldest first. The rest waits for the next run.
    allowed = int(len(inventory['images']) * settings['maxShare'])
    for _, item in sorted(candidates, key=lambda pair: (pair[0], pair[1]['id']))[allowed:]:
        item.update(decision=WAIT, reason=f'over the limit of {allowed} images for one run')

    mounted = {}
    for container in inventory['containers']:
        for volume in container['volumes']:
            mounted.setdefault(volume, []).append(container['name'])
    for volume in inventory['volumes']:  # There is no policy setting that changes this, on purpose.
        used = mounted.get(volume['name'])
        add('volume', volume['name'], volume['name'], volume['bytes'], volume['project'], PROTECT if used else REVIEW,
            f'used by {", ".join(sorted(used)[:3])}' if used else 'no container uses it, which does not mean it is unneeded; its owner decides')

    cache, cap = inventory['buildCache'], policy.get('buildCacheMaxBytes')
    over = max(0, cache['bytes'] - cap) if isinstance(cap, int) and not isinstance(cap, bool) and cap >= 2e9 else 0
    # One line for the whole cache: Docker itself picks the least recently used records when a cap is applied.
    add('build-cache', 'build-cache', f'{cache["records"]} records, shared by every team', cache['bytes'], None,
        REVIEW if over else KEEP, f'{over} bytes over the cap; Docker removes the least recently used first' if over else 'within its cap, or no cap set')
    return items


def make_plan(inventory, policy, previous=None):
    return {
        'schema': SCHEMA, 'server': inventory['server'], 'madeAt': inventory['takenAt'],
        'policy': policy_hash(policy) if policy else None, 'environment': (policy or {}).get('environment'),
        'dryRun': True, 'items': decide(inventory, policy, previous),
    }


# --- verify: the check a remover must pass --------------------------------------------------------------------------------

@contextlib.contextmanager
def locks(paths):
    """The teams' own release locks (flock), all held for the whole check. A missing or busy lock stops the run."""
    held = []
    try:
        for path in sorted(set(paths)):
            try:
                handle = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
            except OSError as error:
                raise Refused(f'release lock {path} cannot be opened ({error.strerror}), so a release could not be seen') from error
            held.append(handle)
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as error:
                raise Refused(f'a release or another clean-up is running ({path})') from error
        yield
    finally:
        for handle in held:
            os.close(handle)


class Audit:
    """One JSON line per event, each carrying the hash of the line before it, so a changed or removed line shows."""

    def __init__(self, path):
        self.path = path
        self.last = audit_check(path) if path and os.path.exists(path) else '0' * 64

    def write(self, event, **details):
        if not self.path:
            return
        line = json.dumps({'at': now().isoformat(timespec='seconds'), 'event': event, **details, 'previous': self.last}, sort_keys=True)
        handle = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
        try:
            os.write(handle, (line + '\n').encode())
            os.fsync(handle)
        finally:
            os.close(handle)
        self.last = hashlib.sha256(line.encode()).hexdigest()


def audit_check(path):
    last = '0' * 64
    with open(path, encoding='utf-8') as file:
        for number, line in enumerate(file, 1):
            try:
                previous = json.loads(line)['previous']
            except (ValueError, KeyError, TypeError):
                previous = None
            if previous != last:
                raise Refused(f'the audit log was changed at or before line {number}')
            last = hashlib.sha256(line.rstrip('\n').encode()).hexdigest()
    return last


def verify(plan, policy, previous, audit_path, take=lambda: scan(sizes=False)):
    """Reads everything again before each item and says whether it would still be allowed. Removes nothing."""
    settings, _ = check_policy(policy)
    if plan.get('schema') != SCHEMA or plan.get('policy') != policy_hash(policy):
        raise Refused('the plan was made with another policy or version; make a new plan')
    if plan.get('server') != server_id():
        raise Refused('the plan was made for another server')
    age = (now() - parse_time(plan['madeAt'])).total_seconds() / 3600
    if not 0 <= age <= settings['planMaxAgeHours']:
        raise Refused(f'the plan is not from the last {settings["planMaxAgeHours"]} hours; make a new plan')
    if not policy.get('releaseLocks'):
        raise Refused('the policy names no releaseLocks, so a running release could not be seen')
    stop = []
    for name in (signal.SIGTERM, signal.SIGINT):
        signal.signal(name, lambda *_: stop.append(True))
    audit = Audit(audit_path)
    results = []
    with locks(policy['releaseLocks']):
        wanted = [item for item in plan['items'] if item['decision'] == CANDIDATE]
        audit.write('verify.started', plan=hashlib.sha256(json.dumps(plan, sort_keys=True).encode()).hexdigest(), items=len(wanted))
        for item in wanted:
            if stop:
                audit.write('verify.interrupted', checked=len(results), left=len(wanted) - len(results))
                return results, True
            current = {(entry['kind'], entry['id']): entry for entry in decide(take(), policy, previous)}.get((item['kind'], item['id']))
            allowed = bool(current) and current['decision'] == CANDIDATE
            reason = current['reason'] if current else 'it no longer exists'
            results.append({'kind': item['kind'], 'id': item['id'], 'allowed': allowed, 'reason': reason})
            audit.write('item.checked', kind=item['kind'], id=item['id'], allowed=allowed, reason=reason)
        audit.write('verify.finished', checked=len(results), allowed=sum(result['allowed'] for result in results))
    return results, False


# --- output -----------------------------------------------------------------------------------------------------------

def save(path, text):
    """Whole file or nothing, readable by its owner only: an inventory lists every project on the server."""
    handle, temporary = tempfile.mkstemp(dir=os.path.dirname(os.path.abspath(path)))
    try:
        with os.fdopen(handle, 'w', encoding='utf-8') as file:
            file.write(text)
        os.replace(temporary, path)
    except BaseException:
        os.unlink(temporary)
        raise


def human(size):
    return f'{size / 1e9:.2f} GB' if size >= 1e8 else f'{size / 1e6:.1f} MB'


def text_report(inventory, plan):
    disk, lines = inventory['disk'], []
    lines.append(f'Storage report, {inventory["takenAt"]} (read-only: nothing was changed)')
    lines.append(f'Disk: {human(disk["freeBytes"])} free of {human(disk["bytes"])}; '
                 f'{100 * disk["freeFiles"] // max(1, disk["files"])}% of the file count free')
    totals = {}
    for item in plan['items']:
        entry = totals.setdefault((item['kind'], item['decision']), [0, 0])
        entry[0] += 1
        entry[1] += item['bytes']
    lines += ['', f'{"Kind":<12} {"Decision":<10} {"Items":>6} {"Size":>12}']
    lines += [f'{kind:<12} {decision:<10} {count:>6} {human(size):>12}' for (kind, decision), (count, size) in sorted(totals.items())]
    lines += ['', 'Image sizes count only what no other image shares. Container sizes are their logs.']
    unlimited = [container for container in inventory['containers'] if not container['logLimited']]
    lines.append(f'Containers whose log has no size limit: {len(unlimited)} of {len(inventory["containers"])}')
    if any(container['logBytes'] is None for container in inventory['containers']):
        lines.append('Some log sizes could not be read; run as root to see them.')
    for decision, title in ((CANDIDATE, 'A clean-up would choose'), (REVIEW, 'For an owner to decide')):
        chosen = sorted((item for item in plan['items'] if item['decision'] == decision), key=lambda item: -item['bytes'])
        lines += ['', f'{title}: {len(chosen)}']
        lines += [f'  {human(item["bytes"]):>12}  {item["kind"]:<11} {item["name"][:70]}  ({item["owner"] or "no owner"}: {item["reason"]})' for item in chosen[:25]]
    return '\n'.join(lines) + '\n'


def metrics_text(inventory, plan):
    """For node-exporter's textfile collector. No project or image names, only kinds and decisions."""
    totals = {}
    for item in plan['items']:
        key = (item['kind'], item['decision'])
        totals[key] = totals.get(key, 0) + item['bytes']
    lines = ['# TYPE storage_report_bytes gauge']
    lines += [f'storage_report_bytes{{kind="{kind}",decision="{decision}"}} {size}' for (kind, decision), size in sorted(totals.items())]
    lines += ['# TYPE storage_report_last_success_timestamp_seconds gauge',
              f'storage_report_last_success_timestamp_seconds {int(parse_time(inventory["takenAt"]).timestamp())}']
    return '\n'.join(lines) + '\n'


def load(path):
    with open(path, encoding='utf-8') as file:
        return json.load(file)


def main(argv):
    parser = argparse.ArgumentParser(description='Reports what uses a Docker server\'s disk. Cannot delete anything.')
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('scan').add_argument('--out')
    planner = commands.add_parser('plan')
    for option in ('--policy', '--inventory', '--previous', '--out', '--metrics'):
        planner.add_argument(option)
    checker = commands.add_parser('verify')
    for option in ('--policy', '--plan', '--previous'):
        checker.add_argument(option, required=True)
    checker.add_argument('--audit')
    commands.add_parser('audit-check').add_argument('file')
    options = parser.parse_args(argv)
    try:
        if options.command == 'scan':
            text = json.dumps(scan(), indent=1) + '\n'
            save(options.out, text) if options.out else sys.stdout.write(text)
        elif options.command == 'plan':
            inventory = load(options.inventory) if options.inventory else scan()
            plan = make_plan(inventory, load(options.policy) if options.policy else None, load(options.previous) if options.previous else None)
            if options.out:
                save(options.out, json.dumps(plan, indent=1) + '\n')
            if options.metrics:
                save(options.metrics, metrics_text(inventory, plan))
            sys.stdout.write(text_report(inventory, plan))
        elif options.command == 'verify':
            results, interrupted = verify(load(options.plan), load(options.policy), load(options.previous), options.audit)
            sys.stdout.write(json.dumps({'interrupted': interrupted, 'results': results}, indent=1) + '\n')
            return 130 if interrupted else 0
        else:
            audit_check(options.file)
            print('The audit log is complete and unchanged.')
    except (Refused, OSError, ValueError, KeyError, subprocess.TimeoutExpired) as error:
        print(f'Refused: {error}', file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
