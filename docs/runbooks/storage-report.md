# Storage report: what fills a server's disk

`infra/scripts/storage_report.py` lists the images, containers, volumes and build cache on a Docker server, and says what a clean-up would choose and why. **It cannot delete anything.** It is stage 1 of the storage plan the owner asked for on 2026-12-24: read-only discovery and dry-run reports first.

**Status (2026-12-24): tested on a local Docker with made-up apps. Never run on a server. No remover exists, and none may be added before the owner approves it.**

## Run it on a server

It needs Python 3.9 or later and permission to use Docker; as root it can also measure logs. Copy the one file over and run it from any folder:

```bash
sudo python3 storage_report.py plan
```

Without a policy it protects or lists everything and chooses nothing. The output names every project on the server, and saved inventories do too: never put them in this repository, which is public.

## Try the rules

1. Copy `infra/scripts/storage-policy.example.json`, name the server's real projects and owners, and keep the copy private.
2. Save an inventory: `sudo python3 storage_report.py scan --out day1.json`.
3. At least a day later: `sudo python3 storage_report.py plan --policy policy.json --previous day1.json --out plan.json`.
4. `sudo python3 storage_report.py verify --policy policy.json --plan plan.json --previous day1.json --audit audit.jsonl` takes the release locks, reads everything again before each item, and says what would still be allowed. It writes one line per item to a log; `audit-check audit.jsonl` shows whether that log was changed.

## The rules

The first that fits wins.

| Thing | Decision |
| --- | --- |
| An image any container uses, running or stopped | Protected |
| An image the policy pins | Protected |
| An image with no known owner, or with two | Protected |
| The newest releases of a project (`keepReleases`, at least 2) | Kept |
| An image built in the last `minAgeHours` (at least 24), or not seen unused at least `minUnusedHours` earlier | Waits |
| An image not marked `pullable` by its project | Its owner decides |
| Any older image | Candidate, oldest first, at most `maxShare` (20%) of all images in one run |
| A stopped container | Protected when its app runs (POII's `migrate` and `storage-init`); otherwise its owner decides |
| A volume | Never a candidate. No setting changes that |
| The build cache | One line. Over its cap it is reported; Docker itself would drop the least recently used records |

A policy outside the built-in limits, with an unknown setting, with a wildcard repository or without an owner is refused.

## What it cannot see

- **A release Dokploy starts has no lock file.** Release scripts that do take one go in `releaseLocks`. For the others the age and seen-twice rules protect a new release, and Docker refuses to remove an image a container uses.
- **Between the last check and a removal an app can still start.** In the tests Docker always let only one of the two win. An app that loses does not start and must download its image again, so a remover needs a lock Dokploy releases respect, or a time when none run.
- **A digest does not prove an image is in a registry:** Docker's containerd store gives local builds one too. Only the policy's `pullable` says so.
- **Folders.** A running container can mount a file from an old release's folder, so old folders are not judged at all.
- **Swarm services scaled to zero** have no container; pin their image.

## Tests

`node --test infra/scripts/storage-report.test.mjs`. On CI, or with `POII_STORAGE_DOCKER_TEST=1`, it also builds twelve tiny images, runs an app that writes to a volume, carries out a plan beside it and then checks the app, its data, every volume and the rollback release. It removes only what it made.
