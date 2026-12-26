# Operations guide

How POII is run, watched, saved and repaired. This page says what to do and when; the steps are in the runbooks. State on 2026-12-25, **VERIFIED** in the repository. Of the servers, only staging's public `/health/version` was read for this page.

## Environments

| | Local | Staging | Production |
| --- | --- | --- | --- |
| Exists | Yes | Since 2026-11-24 | **No** |
| Started by | `pnpm dev` | Every merge to `main` | A workflow, switched off, never used |
| Sign-in | None: you are the owner | Password, and AccessLobby | Password; AccessLobby by choice |
| Data | Made up | The owner's test data | — |
| Watched | No | Metrics, errors, uptime | Prepared |

What was last seen on each is in [LIVE-ENVIRONMENT-FACTS.md](../../LIVE-ENVIRONMENT-FACTS.md). Its last entry is from 2026-12-21. Later deploys are in [CURRENT-WORK.md](../../CURRENT-WORK.md) ([KI-14](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-14)).

## Is it healthy?

| Ask | Good answer | Says |
| --- | --- | --- |
| `/health/ready` | 200, `ready` | It runs, reaches its database, and which commit it is |
| `/health/version` | — | Migrations, the last backup, and whether AccessLobby was refused |
| `/health/disk` | 200, `ok` | The disk is less than 75% full |

## Watching

| What | How | Runbook |
| --- | --- | --- |
| Up or down, every minute | An outside service calls `/health` and sends an email | [uptime-and-disk-alert](../runbooks/uptime-and-disk-alert.md) |
| Speed, errors, jobs, backups, AI spending | Prometheus reads `/metrics`; 18 alert rules | [monitoring](../runbooks/monitoring.md), [rules](../../infra/monitoring/README.md) |
| Single errors | GlitchTip, a fixed list of fields and no content | [error-tracking](../runbooks/error-tracking.md) |
| What happened | The containers' output. POII's own events are JSON lines; an error answer carries a request id to look for | The deploy tool's log view |
| Who did what | `audit_event` in the database | — |

Still to be proven: one alert from start to end ([KI-10](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-10)). `compose.dokploy.yaml` sets no limit for container logs; [#440](https://github.com/WB-DevWorld/POII/pull/440) adds one, with a restart setting that survives a Docker crash and safer restore steps.

## Regular work

| When | What |
| --- | --- |
| After each merge | See that staging serves the new commit |
| Every morning | `backup.lastStatus` is `succeeded`, and less than 26 hours old |
| Weekly | Dependabot's pull requests |
| Monthly | A restore drill with a real backup ([steps](../runbooks/backup-and-restore-drill.md)). Read the open [risks](../governance/RISKS.md) |
| Before a release | [The image report](../runbooks/security-checks.md#2-before-a-release-read-the-image-report-release-checklist) |
| Every 90 days | Sign in to the uptime service, or its free account ends |
| Before they expire | Registry credential, tokens, certificates ([L-22](../lessons/LESSONS_LEARNED.md#l-22)) |

## Backup and recovery

- **What:** the whole workspace and the original files, in one compressed file ([format](../backup-format.md)).
- **When:** nightly at 03:15 UTC on staging, to a bucket off the server. 30 are kept.
- **Locked** with a public key. **Only the owner has the private key.** Without it no backup can be opened, so a second safe copy of that key matters more than any server.
- **Targets** ([ADR-0015](../adr/0015-release-one-widened.md)): lose at most 24 hours; run again within 2 hours.

| Disaster | Do | Proven? |
| --- | --- | --- |
| A bad release | [Roll back](../runbooks/rollback-and-restore.md#1-roll-back-the-application-one-step): two image digests | Written. No recorded use. After going back past a migration, do not count a new backup as good until [#441](https://github.com/WB-DevWorld/POII/pull/441) is on both versions ([KI-29](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-29)) |
| Damaged or lost data | [Restore](../runbooks/rollback-and-restore.md#2-restore-the-workspace-from-a-backup), after the owner agrees, then [repeat the deletions](../runbooks/rollback-and-restore.md#do-deletions-and-never-send-marks-again) | Drilled: every CI run with small data; about 3 minutes to save and 44 to restore at full size; once from a real staging backup on 2026-12-12 |
| The server is gone | [Rebuild](../runbooks/rebuild-on-new-server.md) | **Never rehearsed.** Its times are guesses |
| The private backup key is lost | Make a new pair and a new backup at once. Older backups are lost for good | — |

## When something breaks

There is no on-call rota. The owner is the only person who can change servers and settings.

1. **Say who has it.** Stop merging: each merge deploys.
2. **How bad?**

   | Level | Means | Act |
   | --- | --- | --- |
   | 1 | Data exposed, lost or wrong | Now. Tell the owner first |
   | 2 | Nobody can use POII | Now |
   | 3 | One function fails | The same day |
   | 4 | Untidy | An issue |

   (**RECOMMENDED** levels. The owner has not set any.)
3. **Look:** the health addresses, the last good and first bad commit, the log's last line.
4. **Stop the harm.** Roll back before you repair, unless the cause is a setting: then a rollback does not help.
5. **Never** cancel a running migration, or restore the database to undo a release.
6. **Afterwards:** write what was seen in LIVE-ENVIRONMENT-FACTS, the [lesson](../../LESSONS_LEARNED.md), and correct the runbook.

### A secret has leaked

1. Replace it where it was issued. Removing it from Git does not help.
2. By kind: **AI key**, at the provider. **Owner token or share link**, revoke it in POII; it stops at the next request. **`POII_SESSION_SECRET`**, change it; everyone signs in again. **AccessLobby key**, change it; its sessions end. **Database password, bucket key, metrics token**, change both sides. **Bot key**, make a new one on GitHub ([setup](../runbooks/owner-setup.md)). **Private backup key**, make a new pair, and treat every copy of older backups as readable.
3. Look in the audit log for what was done with it.
4. If personal data may have been seen, the owner decides whom to tell. The law may set a short time limit.

### Turning a part off

| Part | Setting |
| --- | --- |
| AI | `POII_AI_ENABLED=false`, or a cap of 0 in POII |
| Connector | `POII_CONNECTOR_ENABLED=false` |
| AccessLobby | Remove all `POII_ACCESSLOBBY_*` values |
| Error reports | Empty `POII_ERROR_TRACKING_DSN` |
| Deploys | GitHub variable `POII_STAGING_ENABLED` |

The first four take effect after a redeploy.

## First production start

Not done. It needs the owner: [production-deploy](../runbooks/production-deploy.md), and the phrase `POII PRODUCTION ACTIVATION APPROVED`. Do it with an empty instance first, then back it up and restore it once, before anyone depends on it ([L-56](../lessons/LESSONS_LEARNED.md#l-56)). The server is shared with other products, so agree on the time.

## Only the owner can

Change server settings; hold the private backup key; approve gated changes; approve a restore; start production; change AI caps. **This is one person.** See [RK-02](../governance/RISKS.md#rk-02).
