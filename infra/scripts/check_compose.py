"""Checks the rendered Dokploy Compose configuration for the invariants the release policy relies on.

Usage: check_compose.py <rendered.json> [<api Dockerfile> <web Dockerfile>]
The JSON is `docker compose -f compose.dokploy.yaml config --format json` (see .github/workflows/ci.yml). The
Dockerfiles default to the repository's; app services without a Compose user take theirs from the image (ADR-0015 §8,
Security). Tests: infra/scripts/check-compose.test.mjs.
"""
import json
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit

REPO = Path(__file__).resolve().parents[2]
ALIASES = {'db': 'poii-db-internal', 'api': 'poii-api-internal'}
# The PostgreSQL image: a 17.x tag of the Docker official image from the ECR mirror, pinned by its index digest.
DB_IMAGE = re.compile(r'^public\.ecr\.aws/docker/library/postgres:17(\.\d+)?(-[a-z]+)?@sha256:[0-9a-f]{64}$')
STORAGE = '/data/storage'
ORIGIN_PULL_LABEL = re.compile(r'^traefik\.http\.routers\.[A-Za-z0-9_-]+\.tls\.options$')
# The inert label of each origin-pull slot left unset (docs/runbooks/cloudflare.md, step 15): web has one HTTPS router;
# api has /health and up to seven connector paths (docs/runbooks/staging-deploy.md, "The connector"), so eight slots,
# each with a different inert label.
API_ORIGIN_PULL_SLOTS = 8
INERT_LABELS = {
    'web': {'poii.origin-pull'},
    'api': {'poii.origin-pull'} | {f'poii.origin-pull.api-{slot}' for slot in range(2, API_ORIGIN_PULL_SLOTS + 1)},
}
APP_UID = '1000'
MAX_LOG_MB = 100
ERROR_TRACKING_KEYS = ('POII_ERROR_TRACKING_DSN', 'POII_ERROR_TRACKING_ENVIRONMENT')
# ADR-0015 §13 connector: the settings the API reads (apps/api/src/auth/settings.ts), each passed to the API alone.
ACCESSLOBBY_KEYS = ('POII_ACCESSLOBBY_ISSUER', 'POII_ACCESSLOBBY_CLIENT_ID', 'POII_ACCESSLOBBY_API_URL', 'POII_ACCESSLOBBY_WEB_URL',
                    'POII_ACCESSLOBBY_CLIENT_SECRET', 'POII_ACCESSLOBBY_ENCRYPTION_KEY')
# ADR-0027: features beyond release one, each off by default and on the API only.
FEATURE_FLAGS = ('POII_REVIEWS_ENABLED', 'POII_VOTES_ENABLED', 'POII_RELATED_RECORDS_ENABLED', 'POII_AUDIT_LOG_ENABLED', 'POII_TEAM_ADMIN_ENABLED',
                 'POII_TEAM_SIGNIN_ENABLED', 'POII_MEETINGS_ENABLED', 'POII_PAST_CHATS_ENABLED', 'POII_MEANING_SEARCH_ENABLED',
                 'POII_WORK_APPS_ENABLED')
FEATURE_EMPTY = ('POII_AI_TRANSCRIPTION_MODEL', 'POII_AI_TRANSCRIPTION_MAX_MINUTES', 'POII_WORK_APPS_ENCRYPTION_KEY')
CONNECTOR_KEYS = ('POII_CONNECTOR_ENABLED', 'POII_CONNECTOR_OPEN_REGISTRATION', 'POII_CONNECTOR_ACCESS_TOKEN_MINUTES',
                  'POII_CONNECTOR_REFRESH_TOKEN_DAYS', 'POII_CONNECTOR_RATE_LIMIT_PER_MINUTE')

errors = []


def check(condition, message):
    if not condition:
        errors.append(message)
    return condition


def final_stage_user(dockerfile):
    """The USER in force at the end of a Dockerfile's last stage, or None when that stage never sets one (root)."""
    user = None
    for raw in Path(dockerfile).read_text(encoding='utf-8').splitlines():
        line = raw.strip()
        if re.match(r'(?i)^FROM\s', line):
            user = None
        match = re.match(r'(?i)^USER\s+(\S+)', line)
        if match:
            user = match.group(1)
    return user


def is_root(user):
    return str(user).split(':')[0].strip() in ('', 'root', '0')


def host_of(url):
    return urlsplit(str(url)).hostname


def volume_specs(service):
    specs = []
    for volume in service.get('volumes') or []:
        if isinstance(volume, dict):
            specs.append(f"{volume.get('source')}:{volume.get('target')}")
        else:
            specs.append(':'.join(str(volume).split(':')[:2]))
    return specs


def main(argv):
    config = json.load(open(argv[1], encoding='utf-8'))
    dockerfiles = {
        'api': Path(argv[2]) if len(argv) > 2 else REPO / 'apps/api/Dockerfile',
        'web': Path(argv[3]) if len(argv) > 3 else REPO / 'apps/web/Dockerfile',
    }
    services = config['services']
    expected_networks = {
        'db': {'backend'},
        'storage-init': set(),
        'migrate': {'backend'},
        'api': {'backend'},
        'web': {'backend'},
    }

    # Networks and ports.
    check(set(config.get('networks', {})) == {'backend'}, 'Only the internal backend network belongs in source Compose')
    check(all(network.get('internal') for network in config.get('networks', {}).values()), 'Backend network must be internal')
    if not check(set(services) == set(expected_networks), f'Unexpected services: {sorted(services)}'):
        return
    for name, service in services.items():
        check(not service.get('ports'), f'{name} publishes a host port')
        check(set(service.get('networks') or {}) == expected_networks[name], f'{name} has an unexpected network')

    # Images: the app images and PostgreSQL by digest.
    for name in ('storage-init', 'migrate', 'api'):
        check(services[name]['image'].startswith('ghcr.io/example/api@sha256:'), f'{name} must run the pinned API digest')
    check(services['web']['image'].startswith('ghcr.io/example/web@sha256:'), 'web must run the pinned web digest')
    check(bool(DB_IMAGE.match(services['db']['image'])),
          'db must run public.ecr.aws/docker/library/postgres:17.x pinned by digest (tag@sha256:<64 hex>)')

    # Users: the app services run as a normal user, set in Compose or in the image; only storage-init runs as root.
    image_users = {name: final_stage_user(path) for name, path in dockerfiles.items()}
    for name, image in (('migrate', 'api'), ('api', 'api'), ('web', 'web')):
        user = services[name].get('user')
        if user is not None:
            check(not is_root(user), f'{name} must not run as root (user: {user})')
        else:
            check(image_users[image] is not None and not is_root(image_users[image]),
                  f'{name} has no Compose user, and {dockerfiles[image]} does not end with a non-root USER')
    init = services['storage-init']
    check(is_root(init.get('user', '')), 'storage-init must run as root to re-own the storage volume')
    check(init.get('network_mode') == 'none', 'storage-init must have no network')
    check(init.get('restart') == 'no', 'storage-init runs once per deploy (restart: "no")')
    check(f'poii_storage:{STORAGE}' in volume_specs(init), f'storage-init must mount poii_storage at {STORAGE}')
    entrypoint = ' '.join(init.get('entrypoint') or [])
    check(entrypoint.startswith(f'find {STORAGE} ') and f'chown -h {APP_UID}:{APP_UID}' in entrypoint and not init.get('command'),
          f'storage-init must only re-own {STORAGE} to {APP_UID}:{APP_UID}')
    check(set(init.get('cap_drop') or []) == {'ALL'} and set(init.get('cap_add') or []) <= {'CHOWN', 'DAC_OVERRIDE'},
          'storage-init keeps only the CHOWN and DAC_OVERRIDE capabilities')
    check(f'poii_storage:{STORAGE}' in volume_specs(services['api']), f'api must mount poii_storage at {STORAGE}')
    check(str(services['api']['environment'].get('POII_STORAGE_LOCAL_DIR')) == STORAGE, f'api must store originals in {STORAGE}')
    depends = services['api'].get('depends_on') or {}
    for job in ('storage-init', 'migrate'):
        check((depends.get(job) or {}).get('condition') == 'service_completed_successfully',
              f'api must wait for {job} to complete successfully')

    # Limits: every service has a memory and a CPU limit; PostgreSQL gets more shared memory than the 64 MB default.
    for name, service in services.items():
        check(int(service.get('mem_limit') or 0) > 0, f'{name} has no memory limit (mem_limit)')
        check(float(service.get('cpus') or 0) > 0, f'{name} has no CPU limit (cpus)')
    check(int(services['db'].get('shm_size') or 0) > 64 * 1024 * 1024, 'db needs shm_size above the 64 MB default')

    # Restart: the long-running services come back after a crash of Docker itself, which unless-stopped does not do; the
    # jobs run once per deploy.
    for name, policy in {'db': 'always', 'api': 'always', 'web': 'always', 'storage-init': 'no', 'migrate': 'no'}.items():
        check(services[name].get('restart') == policy, f'{name} must have restart: {policy}')

    # Logs: every service writes to Docker's own files and has a size limit; without one they grow until the disk is full.
    for name, service in services.items():
        logging = service.get('logging') or {}
        options = logging.get('options') or {}
        check(logging.get('driver') == 'json-file', f'{name} must log with the json-file driver, which docker logs and Dokploy read')
        size = re.fullmatch(r'([1-9]\d*)m', str(options.get('max-size') or ''))
        files = re.fullmatch(r'[1-9]\d*', str(options.get('max-file') or ''))
        if check(size and files, f'{name} has no log limit (logging options max-size in megabytes, like 20m, and max-file)'):
            check(int(size.group(1)) * int(files.group(0)) <= MAX_LOG_MB, f'{name} may keep more than {MAX_LOG_MB} MB of logs')

    # Names: unique aliases on the private network; internal URLs use them, never the plain service names.
    for name, alias in ALIASES.items():
        networks = services[name].get('networks') or {}
        check(alias in ((networks.get('backend') or {}).get('aliases') or []), f'{name} must have the alias {alias} on backend')
    for name in ('migrate', 'api'):
        check(host_of(services[name]['environment']['DATABASE_URL']) == ALIASES['db'], f'{name} DATABASE_URL must use {ALIASES["db"]}')
    check(host_of(services['api']['environment']['POII_API_BASE_URL']) == ALIASES['api'], f'POII_API_BASE_URL must use {ALIASES["api"]}')
    check(host_of(services['web']['environment']['API_INTERNAL_URL']) == ALIASES['api'], f'API_INTERNAL_URL must use {ALIASES["api"]}')

    # Web and AI defaults.
    web_env = services['web']['environment']
    check(web_env['HOSTNAME'] == '0.0.0.0', 'Web must bind every container interface')
    check(str(web_env['PORT']) == '3000', 'Web must listen on the routed container port')
    check(str(services['api']['environment']['POII_AI_ENABLED']).lower() == 'false',
          'AI stays off until providers and caps are configured per environment')

    # Search at size (ADR-0015 §8): the rank limit is the API's own setting, empty by default so the API keeps 5,000.
    check(str(services['api']['environment'].get('POII_SEARCH_RANK_LIMIT', 'missing') or '') == '',
          'api must receive POII_SEARCH_RANK_LIMIT, empty by default (the API keeps 5,000)')
    for name in ('db', 'storage-init', 'migrate', 'web'):
        check('POII_SEARCH_RANK_LIMIT' not in (services[name].get('environment') or {}), f'{name} must not receive POII_SEARCH_RANK_LIMIT')

    # Monitoring (ADR-0015 §8): GET /metrics stays off until an environment sets its token, and only the API holds it.
    check(str(services['api']['environment'].get('POII_METRICS_TOKEN') or '') == '',
          'POII_METRICS_TOKEN must have no default: GET /metrics stays off until an environment sets it')
    for name in ('db', 'storage-init', 'migrate', 'web'):
        check('POII_METRICS_TOKEN' not in (services[name].get('environment') or {}), f'{name} must not receive POII_METRICS_TOKEN')

    # Error tracking (ADR-0015 §8, docs/runbooks/error-tracking.md): off until an environment sets the DSN, and only the
    # API and the web app receive it (the other services never report errors).
    for name in ('api', 'web'):
        environment = services[name].get('environment') or {}
        for key in ERROR_TRACKING_KEYS:
            if check(key in environment, f'{name} must receive {key} (empty by default)'):
                check(str(environment.get(key) or '') == '',
                      f'{key} must have no default on {name}: error tracking stays off until an environment sets it')
    for name in ('db', 'storage-init', 'migrate'):
        for key in ERROR_TRACKING_KEYS:
            check(key not in (services[name].get('environment') or {}), f'{name} must not receive {key}')

    # Connector (ADR-0015 §13, docs/runbooks/staging-deploy.md "The connector"): off, with registration closed, until an
    # environment switches it on, and only the API receives its settings.
    api_env = services['api'].get('environment') or {}
    for key in CONNECTOR_KEYS:
        check(key in api_env, f'api must receive {key}')
    check(str(api_env.get('POII_CONNECTOR_ENABLED', '')).lower() == 'false',
          'POII_CONNECTOR_ENABLED must default to false: the connector stays off until an environment switches it on')
    check(str(api_env.get('POII_CONNECTOR_OPEN_REGISTRATION', '')).lower() == 'false',
          'POII_CONNECTOR_OPEN_REGISTRATION must default to false: open client registration is a per-environment choice')
    for name in ('db', 'storage-init', 'migrate', 'web'):
        for key in (services[name].get('environment') or {}):
            check(not str(key).startswith('POII_CONNECTOR_'), f'{name} must not receive {key}')

    # ADR-0027 features: every switch reaches the API, defaulting to false (release one is accepted with all of them off);
    # transcription stays off; the work-apps key and the transcription details have no default; no other service
    # receives any of them.
    for key in FEATURE_FLAGS:
        if check(key in api_env, f'api must receive {key}'):
            check(str(api_env.get(key)).lower() == 'false', f'{key} must default to false: the feature stays off until an environment switches it on')
    if check('POII_AI_TRANSCRIPTION_PROVIDER' in api_env, 'api must receive POII_AI_TRANSCRIPTION_PROVIDER'):
        check(str(api_env.get('POII_AI_TRANSCRIPTION_PROVIDER')) == 'off', 'POII_AI_TRANSCRIPTION_PROVIDER must default to off')
    for key in FEATURE_EMPTY:
        if check(key in api_env, f'api must receive {key} (empty by default)'):
            check(str(api_env.get(key) or '') == '', f'{key} must have no default')
    for name in ('db', 'storage-init', 'migrate', 'web'):
        for key in (services[name].get('environment') or {}):
            check(key not in FEATURE_FLAGS + FEATURE_EMPTY + ('POII_AI_TRANSCRIPTION_PROVIDER',), f'{name} must not receive {key}')

    # AccessLobby sign-in (ADR-0012): the API receives every setting, empty by default (off until an environment sets the
    # issuer), and no other service receives any of them (the encryption key and client secret stay on the API).
    for key in ACCESSLOBBY_KEYS:
        if check(key in api_env, f'api must receive {key} (empty by default)'):
            check(str(api_env.get(key) or '') == '', f'{key} must have no default: AccessLobby stays off until an environment sets it')
    for name in ('db', 'storage-init', 'migrate', 'web'):
        for key in (services[name].get('environment') or {}):
            check(not str(key).startswith('POII_ACCESSLOBBY_'), f'{name} must not receive {key}')

    # Saving chats from connected tools (ADR-0026, docs/runbooks/staging-deploy.md): off until an environment switches it
    # on, its limits the API's own unless set, and only the API receives its settings.
    if check('POII_CAPTURE_ENABLED' in api_env, 'api must receive POII_CAPTURE_ENABLED'):
        check(str(api_env.get('POII_CAPTURE_ENABLED')).lower() == 'false',
              'POII_CAPTURE_ENABLED must default to false: saving chats stays off until an environment switches it on')
    for key in ('POII_CAPTURE_MAX_MESSAGE_CHARS', 'POII_CAPTURE_MAX_CHAT_CHARS', 'POII_CAPTURE_RATE_LIMIT_PER_MINUTE'):
        if check(key in api_env, f'api must receive {key} (empty by default)'):
            check(str(api_env.get(key) or '') == '', f'{key} must have no default: the API holds it')
    for name in ('db', 'storage-init', 'migrate', 'web'):
        for key in (services[name].get('environment') or {}):
            check(not str(key).startswith('POII_CAPTURE_'), f'{name} must not receive {key}')

    # Cloudflare proxy (docs/runbooks/cloudflare.md): the client-address header is off by default, and the only labels
    # in source Compose are the slots that attach the origin-pull TLS option, one router each, inert by default.
    check(str(services['api']['environment'].get('POII_CLIENT_IP_HEADER', '')) == '',
          'POII_CLIENT_IP_HEADER stays empty by default (set it per environment once the host is behind Cloudflare)')
    for name, service in services.items():
        for key, value in (service.get('labels') or {}).items():
            inert = key in INERT_LABELS.get(name, ()) and value == 'off'
            origin_pull = bool(ORIGIN_PULL_LABEL.match(key)) and value == 'poii-origin-pull@file'
            check(name in ('api', 'web') and (inert or origin_pull),
                  f'{name} has an unexpected label {key}; only the origin-pull TLS option label belongs in source Compose')


if __name__ == '__main__':
    try:
        main(sys.argv)
    except (KeyError, TypeError, ValueError, AttributeError, OSError) as error:
        errors.append(f'Malformed configuration: {type(error).__name__}: {error}')
    if errors:
        for message in errors:
            print(f'Compose check failed: {message}', file=sys.stderr)
        sys.exit(1)
    print('Compose: internal network only, no host ports, digest-pinned images (PostgreSQL too), app containers as a '
          'normal user, memory, CPU and log limits on every service, a restart after a Docker crash, unique internal names, AI, the connector and the Cloudflare '
          'settings off by default, metrics token only on the API, error tracking off by default and only on the API and the web app, AccessLobby sign-in off by default and only on the API, the ADR-0027 features off by default and only on the API')
