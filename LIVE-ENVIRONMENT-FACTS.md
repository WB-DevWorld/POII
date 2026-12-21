# Live environment facts

Observed deployments only, by digest, with the time of observation. CI success is recorded in `CURRENT-WORK.md`, not here. Nothing in this file is a secret: hostnames, addresses, digests, run ids, models, list prices and caps only. Keys, tokens, Dokploy ids and backup credentials never belong here.

## 2026-12-21

### What staging serves

- `https://poii-staging.cetechbpa.com` has served source `a57ee52d00a043dfdcf6f737e7f6042fb2d2b013` (#376) since 2026-12-21 18:14 UTC. It was deployed by [run 50866677377](https://github.com/WB-DevWorld/POII/actions/runs/50866677377), started by publish run 50866089837. The manifest is `infra/releases/staging-20261221T181452Z-a57ee52d00a0.json`:
  - API `ghcr.io/wb-devworld/poii-api@sha256:b9b1595fa77e8d5cc29f9b691ac27b6a7a59079a2783f3bc4ca16d16ea9993a4`;
  - web `ghcr.io/wb-devworld/poii-web@sha256:525d1b0be66a8704f58e12178fac0a576613419d5eec70277e5177504f6e1d51`.

  These are the digests publish run 50866089837 pushed and scanned for `a57ee52`.
- In that run, `/health/ready` reported `ready` with that SHA at 18:15:04 UTC, and the smoke passed: `/health/live` and `/health/ready` 200 with the SHA, the web root and an unknown route 307 to `/signin`, the sign-in page 200, no HTTP/3 offer. The core-journey browser smoke was skipped, as before (no sign-in method approved for staging).
- Read from GitHub only, at 18:44 UTC on 2026-12-21: no newer `Deploy staging` run had started. `29568b0` (#381, merged 18:15 UTC) was in its push CI run (50866998478). The staging host was not asked directly, so `/health/version` (migrations, `node`, the last backup), `/health/disk` and the sign-in page's headers are not observed here.

### Release manifests recorded

- The 12 successful staging deploys after `760fee1`, from 2026-12-16 15:29 UTC (run 49833163563, `a930cb9`, #316) to 2026-12-21 18:14 UTC (run 50866677377, `a57ee52`, #376), are recorded, copied unchanged from each run's manifest artifact `poii-staging-manifest-<sha>-1`. Each `observedReadyVersion` equals its `sourceSha`. In each, the two digests are the ones the run's publish run pushed and scanned, and the run's Dokploy step changed the digests from the ones the run before it had set.
- In the same period 20 `Deploy staging` runs ran: 12 succeeded, 4 failed, 4 were skipped and none was cancelled.
- **No deploy became ready from 2026-12-17 15:54 UTC, when the first of four failed runs changed the digests, to 2026-12-21 16:05 UTC.** Each of the four pointed Dokploy at new digests, then waited 600 seconds for `/health/ready` and got no HTTP answer (`HTTP 000`). None wrote a manifest:
  - 50094158863, `1667c55` (#379), 2026-12-17 15:53 UTC, started by publish run 50093338730 (labelled `6a7d443`);
  - 50102833411, `6a7d443` (#378), 2026-12-17 16:35 UTC;
  - 50148635110, `aff4193` (#380), 2026-12-17 20:19 UTC, started by the catch-up;
  - 50193409991, `33be74f` (#384), 2026-12-18 00:33 UTC, started by the catch-up.

  `e46ec37` (#383, merged 2026-12-21 13:50 UTC) made a wrong AccessLobby setting turn AccessLobby off instead of keeping the API from starting. The next deploy, `b86e754` (#388, which includes it), became ready at 16:05:35 UTC. Only GitHub was read: no server setting is recorded here.
- The 4 skipped runs deployed nothing. Each followed a skipped publish run:
  - 49821672955 (2026-12-16 14:36 UTC), after publish run 49821655555. The CI run it followed was not found in GitHub's run listing.
  - 49841380175 (2026-12-16 16:05 UTC), after publish run 49841361565. It followed push CI run 49837378044 for `0cac506` (#371), cancelled in the queue.
  - 50073914427 (2026-12-17 14:18 UTC), after publish run 50073901465. It followed push CI run 50068066843 for `90afaea` (#373), cancelled in the queue.
  - 50822705862 (2026-12-21 14:30 UTC), after publish run 50822694642. It followed push CI run 50815254699 for `e46ec37` (#383), which failed at "Scan the built images for known vulnerabilities" (the busybox fault #388 fixed).
- Merges that never deployed on their own, by what their runs show:
  - `8cc5a76` (#355): its CI run 49801859246, started by the catch-up, passed at 14:00 UTC, after `main` had moved on, and no publish run built it.
  - `ce57acd` (#360): no CI run of its own.
  - `d97c24c` (#363): CI run 49808362680 was cancelled.
  - These three reached staging with `a930cb9` (#316, 15:29 UTC).
  - `0cac506` (#371): its push CI run was cancelled (above). It reached staging with `acaafc4` (#352, 16:48 UTC).
  - `eb737ad` (#369): CI run 50061884698 passed at 14:20 UTC, and no publish run built it.
  - `8dbdf92` (#377): no CI run of its own.
  - `90afaea` (#373): its push CI run was cancelled (above). The catch-up (run 50073834481) started CI run 50073881751 and publish run 50082881447, which built it. At 15:04 UTC the catch-up found that `main` had moved on ("nothing is deployed for this one").
  - `e46ec37` (#383): its push CI failed (above).
  - These, and the four whose deploys failed, first reached staging ready with `b86e754` (#388, 2026-12-21 16:05 UTC).
- Two of the 12 runs deployed a commit earlier than the label of the publish run that started them: 49844740896 (labelled `acaafc4`, built `7715b41`) and 50067796615 (labelled `eb737ad`, built `8ef3c51`). So did the failed run 50094158863 (labelled `6a7d443`, built `1667c55`). Each manifest names the commit that was built and deployed.
- Nothing was merged to `main` between 2026-12-18 00:00 UTC (`33be74f`) and 2026-12-21 13:50 UTC (`e46ec37`).
- **The `previous` field.** All 12 name `staging-20261213T174131Z-892a8f4e68f2.json`, for the same reason as on 2026-12-16: the 22 manifests of #357 were not merged when they ran. The files are kept as the workflow wrote them. For a one-step rollback, use the manifest just before by time.
- `Deploy production` ran 10 times in the period and deployed nothing: each run found production deploys switched off. It was skipped 6 times. No production deployment exists.
- With these 12, `infra/releases/` holds a manifest for every `Deploy staging` run that succeeded and wrote one, through `staging-20261221T181452Z-a57ee52d00a0.json`: each of the 12 successful runs after run 49807547185 has exactly one manifest artifact, none expired, and each is in this folder. The 8 runs that failed or were skipped have no artifact.

## 2026-12-16

### What staging serves

- `https://poii-staging.cetechbpa.com` has served source `760fee177249e3348994be5e7cd11a4d90522c6b` (#362) since 2026-12-16 13:28 UTC. It was deployed by [run 49807547185](https://github.com/WB-DevWorld/POII/actions/runs/49807547185), started by publish run 49806933260 (labelled `ce57acd`, the head of `main` when it started; it built `760fee1`). The manifest is `infra/releases/staging-20261216T132819Z-760fee177249.json`:
  - API `ghcr.io/wb-devworld/poii-api@sha256:38874f2b6cedc4a60061e96e7767078f49613efbee0a4bf66e96b41e21c140fc`;
  - web `ghcr.io/wb-devworld/poii-web@sha256:a3e32a1c91901972251aad75ca2cefed95e8f66687b717a9d2ac8d9ccb9aade0`.

  These are the digests publish run 49806933260 pushed and scanned for `760fee1`.
- In that run, `/health/ready` reported `ready` with that SHA at 13:28:30 UTC, and the smoke passed: `/health/live` and `/health/ready` 200 with the SHA, the web root and an unknown route 307 to `/signin`, the sign-in page 200, no HTTP/3 offer. The core-journey browser smoke was skipped, as before (no sign-in method approved for staging).
- Read from GitHub only, at 13:29 UTC on 2026-12-16: no newer `Deploy staging` run had started. `8cc5a76` (#355) was in a CI run the catch-up had started (49801859246), and `ce57acd` (#360), the head of `main`, had no CI run yet; both were merged by auto-merge. The staging host was not asked directly, so `/health/version` (migrations, `node`, the last backup), `/health/disk` and the sign-in page's headers were not observed.

### Release manifests recorded

- The 7 successful staging deploys after `7e51662`, from 2026-12-15 09:28 UTC (run 49507823674, `0f37eec`, #347) to 2026-12-16 13:28 UTC (run 49807547185, `760fee1`, #362), are recorded, copied unchanged from each run's manifest artifact `poii-staging-manifest-<sha>-1`. Each `observedReadyVersion` equals its `sourceSha`. In each, the two digests are the ones the run's publish run pushed and scanned, and the ones its own log shows when the manifest was written. Each run's log shows it replacing the digests the run before it deployed, so no other deploy came between them.
- In the same period 4 `Deploy staging` runs were skipped and none failed or was cancelled: 49501879311, 49504012594, 49509272499 and 49794421106. The publish run that started each was itself skipped, because the CI run it followed had been cancelled while it waited behind another CI run on `main`, when a later merge's run took its place. Nothing was deployed by them.
- Four main commits were never deployed on their own: `2412658` (#349, CI run 49501572401), `d5f93fb` (#350, CI run 49501862449), `7654fac` (#356, CI run 49509018797) and `587922d` (#359, CI run 49793971328). Each push CI run was cancelled in the queue that way before any job started, and no publish run built them. Staging got the first two with `811dac6` (#351, 09:55 UTC), `7654fac` with `12e9300` (#346, 10:33 UTC) and `587922d` with `760fee1` (#362, 13:28 UTC).
- **`5428c0d` (#365) reached staging 17 hours 39 minutes after it passed CI.** It was merged by auto-merge at 2026-12-15 14:31 UTC with the workflow token, so no push CI run started. The catch-up (run 49563808611) started CI run 49564024675 at 14:32 UTC. That run passed at 15:04 UTC, after 33 minutes, but the catch-up waits 30: it stopped at 15:02 UTC ("did not finish within 30 minutes. The chain stops here.") and failed. The next scheduled catch-up, run 49755526887 at 2026-12-16 08:39 UTC, found the passed run and no images, and started publish run 49755554055 and deploy run 49756136846 (both `workflow_dispatch`, actor `github-actions[bot]`); staging got `5428c0d` at 08:44 UTC. The catch-up is scheduled every six hours (`17 */6 * * *`), but GitHub started it only at 2026-12-15 14:02 UTC and 2026-12-16 08:39 UTC, none between. Until then staging served `9dc889f` (#348), from 2026-12-15 11:11 UTC.
- Four of the 7 runs deployed a commit earlier than the label of the publish run that started them (the head of `main` when that publish run started): 49507823674 (labelled `811dac6`, built `0f37eec`), 49512760759 (labelled `12e9300`, built `811dac6`), 49799710386 (labelled `760fee1`, built `164a136`) and 49807547185 (labelled `ce57acd`, built `760fee1`). Each manifest names the commit that was built and deployed.
- Nothing was merged to `main` between 2026-12-15 14:31 UTC (`5428c0d`) and 2026-12-16 12:12 UTC (`164a136`).
- **The `previous` field.** All 7 name `staging-20261213T174131Z-892a8f4e68f2.json`: the workflow takes the newest manifest recorded in the repository at deploy time, and the 22 manifests from `0e2be96` to `7e51662` (#357) were not merged yet. The files are kept as the workflow wrote them. For a one-step rollback, use the manifest just before by time.
- `Deploy production` ran after each of the six staging deploys started by a publish run and deployed nothing: its gate found production deploys switched off, and its deploy job was skipped. After the dispatched one, the catch-up ended with "Production deploys are switched off." No production deployment exists.
- With these 7, `infra/releases/` holds a manifest for every `Deploy staging` run that succeeded and wrote one, through `staging-20261216T132819Z-760fee177249.json`: each of the 7 successful runs after run 49501202411 has exactly one manifest artifact, none expired, and each is in this folder.

## 2026-12-15

### What staging serves

- `https://poii-staging.cetechbpa.com` has served source `7e51662a1d94cf46fabcab182c8781c3af422035` (#345) since 2026-12-15 08:50 UTC. It was deployed by [run 49501202411](https://github.com/WB-DevWorld/POII/actions/runs/49501202411), started by publish run 49500684013 (labelled `0f37eec`, the head of `main` when it started; it built `7e51662`). The manifest is `infra/releases/staging-20261215T085020Z-7e51662a1d94.json`:
  - API `ghcr.io/wb-devworld/poii-api@sha256:efdeebd09795b60a8e20710ae9914270504334b84b688036075b25a782bc4723`;
  - web `ghcr.io/wb-devworld/poii-web@sha256:f19d3d68b3341fcb8c06fd5d7ab692f7729d5037007ed4bca0210b6216f72d99`.

  These are the digests publish run 49500684013 pushed and scanned for `7e51662`.
- In that run, `/health/ready` reported `ready` with that SHA at 08:50:31 UTC, and the smoke passed: `/health/live` and `/health/ready` 200 with the SHA, the web root and an unknown route 307 to `/signin`, the sign-in page 200, no HTTP/3 offer. The core-journey browser smoke was skipped, as before (no sign-in method approved for staging).
- Read from GitHub only, at 08:53 UTC on 2026-12-15: no newer `Deploy staging` run had succeeded; `0f37eec` (#347) was still in CI and `2412658` (#349) waited behind it. The staging host was not asked directly this time, so `/health/version` (migrations, `node`, the last backup), `/health/disk` and the sign-in page's headers were not observed.

### Release manifests recorded

- The 22 successful staging deploys after `892a8f4`, from 2026-12-13 18:20 UTC (run 49146020242, `0e2be96`, #292) to 2026-12-15 08:50 UTC (run 49501202411, `7e51662`, #345), are recorded, copied unchanged from each run's manifest artifact `poii-staging-manifest-<sha>-1`. Each `observedReadyVersion` equals its `sourceSha`. In each, the two digests are the ones the run's publish run pushed and scanned, and the ones its own log shows when the manifest was written.
- In the same period 17 `Deploy staging` runs were skipped and none failed or was cancelled: 49142785007, 49147426884, 49148520884, 49148642102, 49149809218, 49151962013, 49153257648, 49164235789, 49165758355, 49168639480, 49176603316, 49176612393, 49176748094, 49176871337, 49176998165, 49177289110 and 49390984701. The publish run that started each was itself skipped, because the CI run it followed had been cancelled while it waited behind another CI run on `main`, when a later merge's run took its place, or, for 49149809218, had failed (`fd13246`, #300). Nothing was deployed by them.
- Eighteen main commits were never deployed on their own; staging got each with a later deploy: `7370719` (#294), `53d86ae` (#293), `ae10826` (#305), `a13b6aa` (#306), `5e3375c` (#307), `fd13246` (#300), `0f2aeea` (#298), `c66214a` (#278), `34fd035` (#328), `98a6c20` (#329), `c6e24cf` (#323), `89a7e55` (#301), `1590118` (#302), `457e86f` (#333), `8e6cd93` (#334), `1608640` (#335), `bdf7fb6` (#336) and `782e5b9` (#330). No CI run on `main` exists for `53d86ae`. For `c6e24cf`, a CI run started by `workflow_dispatch` passed at 22:26 UTC, but no publish run built it.
- Thirteen of the 22 runs deployed a commit earlier than the label of the publish run that started them (the head of `main` when that publish run started); each manifest names the commit that was built and deployed.
- Nothing was merged to `main` between 2026-12-14 01:03 UTC (`f216a67`) and 18:59 UTC (`a246686`), so no deploy ran between 02:06 and 19:30 UTC. Nor between 2026-12-14 22:46 UTC (`635bac6`) and 2026-12-15 08:18 UTC (`7e51662`), so none ran between 23:27 and 08:50 UTC.
- **The `previous` field.** The first of these manifests (`0e2be96`, 18:20 UTC) names `staging-20261206T125236Z-0e8c3db93b73.json`; the other 21 name `staging-20261213T174131Z-892a8f4e68f2.json`. The workflow takes the newest manifest recorded in the repository at deploy time, and #307, which recorded `892a8f4`, merged at 18:42 UTC. The files are kept as the workflow wrote them. For a one-step rollback, use the manifest just before by time.
- With these 22, `infra/releases/` holds a manifest for every `Deploy staging` run that succeeded and wrote one, through `staging-20261215T085020Z-7e51662a1d94.json`: each of the 22 successful runs after run 49141936388 has exactly one manifest artifact, none expired, and each is in this folder.

## 2026-12-13

### What staging serves

- `https://poii-staging.cetechbpa.com` has served source `892a8f4e68f2f7db4bd047f653e8a8157c9b0322` (#296) since 2026-12-13 17:41 UTC. It was deployed by [run 49141936388](https://github.com/WB-DevWorld/POII/actions/runs/49141936388), started by publish run 49141610097. The manifest is `infra/releases/staging-20261213T174131Z-892a8f4e68f2.json`.
- `/health/version` reports:
  - migrations `0022_approver_ai` applied and latest;
  - `node` `v24.24.0` (it was `v24.23.0` on 2026-12-06; #288 moved the API image to Node 24.24.0);
  - `backup`: last run 2026-12-13 03:15:01 UTC, target `s3`, status `succeeded`. On 2026-12-06 it was `null`.

  Observed at 17:48 UTC.
- `/health/live` answers 200 `ok` with the same SHA, and `/health/disk` answers 200 `{"status":"ok"}` (17:48 UTC).
- The sign-in page sends `Cache-Control: private, no-store, max-age=0` and no `Alt-Svc` header (curl, 17:48 UTC), with the same security headers as on 2026-12-06.
- Not observed: the monitoring server, and anything behind sign-in.

### Release manifests recorded

- The 38 successful staging deploys after `0e8c3db`, from 2026-12-06 13:54 UTC (run 47657647860, `9c56930`) to 2026-12-13 17:41 UTC (run 49141936388, `892a8f4`), are recorded, copied unchanged from each run's manifest artifact `poii-staging-manifest-<sha>-1`. Each `observedReadyVersion` equals its `sourceSha`.
- In the same period three `Deploy staging` runs were skipped: 47652059573 (`56c6d8d`), 49108891481 (`21d4703`) and 49134827943 (`892a8f4`). The publish run that started each was itself skipped, and nothing was deployed by them. `21d4703` and `892a8f4` were deployed by a later run.
- Two runs failed, and neither wrote a manifest: 49009329265 and 49010910492, both started by `workflow_dispatch` for `20cb9c0` (#290) on 2026-12-12, the first by `github-actions[bot]` after publish run 49008970884 was started the same way, the second as a retry. Both stopped at the step that points Dokploy at the new digests and deploys, with "Dokploy deployment error: no error message". Dokploy's deployment log showed GHCR refusing to serve the new API image: Dokploy's GHCR pull credential no longer worked. After it was replaced, run 49013333102 deployed `20cb9c0` at 19:00 UTC.
- Run 47691126985, started for `977005c`, deployed `552c467` (#257), the commit of an earlier push; the manifest names the commit that was deployed. Run 47696770277 deployed `977005c` (#279) at 20:18 UTC, after publish run 47696454050 was started by `workflow_dispatch`.
- Two main commits were never deployed on their own; staging got them with a later deploy: `56c6d8d` (#258) and `41722eb` (#272). No publish run exists for `41722eb`.
- Nothing was merged to `main` between 2026-12-07 10:53 UTC (`673a5d3`) and 2026-12-12 17:24 UTC (`41722eb`), so no deploy ran between 2026-12-07 11:25 and 2026-12-12 18:20 UTC.
- **The `previous` field.** The first ten of these manifests (to 2026-12-06 17:55 UTC) name `staging-20261204T113100Z-136edc8f0d2d.json`; the other 28 name `staging-20261206T125236Z-0e8c3db93b73.json`. The workflow takes the newest manifest recorded in the repository at deploy time, and #267, which recorded `0e8c3db`, merged at 17:56 UTC. The files are kept as the workflow wrote them. For a one-step rollback, use the manifest just before by time.
- **Four older deploys of 2026-11-26** had been left out of every earlier record, although the sections 2026-12-06 and 2026-12-02 below say `infra/releases/` holds a manifest for every successful staging deploy. They are recorded now, copied unchanged the same way: `41cd4b1` (#97, run 45808262384, 11:12 UTC), `add8831` (#98, run 45811608130, 11:33 UTC), `de8f721` (#99, run 45833637269, 13:54 UTC) and `9f8f7ec` (#100, run 45851621953, 15:42 UTC). All four name `staging-20261126T104356Z-4ea8020a9720.json` as `previous`.
- With these 42, `infra/releases/` holds a manifest for every `Deploy staging` run that succeeded and wrote one, through `staging-20261213T174131Z-892a8f4e68f2.json`: each of the 190 successful runs up to run 49141936388 was compared with this folder. The 19 successful runs without a manifest artifact are the 15 of 2026-10-10 and 2026-10-12 and the 4 of 2026-11-24 before the first manifest at 18:07 UTC; none of them wrote one.

### Backups on staging, and the first restore drill

- **The first staging backup** ran by hand on 2026-12-12 at 19:43:05 UTC (`/health/version`: `lastStatus` `succeeded`, `lastTarget` `s3`, observed 21:18 UTC that day). **The schedule ran by itself** on 2026-12-13 at 03:15:01 UTC (`lastRunAt` `2026-12-13T03:15:01.798Z`, `succeeded`, `s3`; observed 12:20 and 17:48 UTC).
- **The restore drill passed** on 2026-12-12, about 20:32 to 20:45 UTC (`docs/runbooks/rollback-and-restore.md` §3, `backup-and-restore-drill.md` §6). Observed by the agent that guided it, except where it says "reported by the owner":
  - **Where:** the owner's own computer only, from a fresh clone at `15427288433c6a3e50518a8789d3836c91db5728` (what staging served then), with a throwaway PostgreSQL 17 container migrated through `0022` (23 migrations), local-owner sign-in and AI off. No server and no Dokploy setting was touched.
  - **What was restored:** `staging/poii-backup-01a20dc2-eec8-7582-8fda-4c203681f717-2026-12-12T19-43-05-477Z.ndjson.gz.age`, the object `latest.json` pointed to: 968,270 bytes encrypted, its SHA-256 matching the pointer; 967,846 bytes decrypted. The owner downloaded and decrypted it (reported by the owner; the agent never saw the age key).
  - **How:** `node dist/ops/drill.js verify`, given a copy of the pointer with its encryption field set to null and the decrypted file's length and hash.
  - **Duration:** the restore job 4.4 s; the whole verify 7 s.
  - **Counts** (pointer = restore job = read back from the database): actors 8, sources 12, revisions 12, tombstones 1, source arrivals 13, records 30, versions 48, evidence 30, approvals 7, audit events 105. The file on its own: 288 lines, 12 originals, content SHA-256 matching the pointer. `/health/ready` answered `ready`.
  - **After the restore:** the context-pack export answered 201 for both destinations (`person`, `ai`) with 3 sources and 7 records; Current decisions showed the 2 restored decisions with their replaced predecessors, approvals and "Passage unchanged" evidence.
  - **Playwright smoke** (`apps/web/test/smoke.spec.ts`): 2 passed, 1 failed ("manual journey": "Use current selection" not visible within 5 s). The same test failed the same way on an empty control database at the same build on that computer, and CI run 49017288172 passed at that commit, so it is a local timing failure, not a restore failure. Not investigated further.
  - **Afterwards:** the drill container and its volume were removed; the folder with the decrypted copies was deleted (reported by the owner, its absence checked by the agent). No decrypted copy remains.
- If a PR changes the backup format (`docs/backup-format.md`) before launch day, the drill is run again (launch prompt, A4).

## 2026-12-06

### What staging serves

- `https://poii-staging.cetechbpa.com` has served source `0e8c3db93b73cacba5c924e1ed9c1c840c61d217` (#251) since 2026-12-06 12:52 UTC. It was deployed by [run 47651638694](https://github.com/WB-DevWorld/POII/actions/runs/47651638694), started by publish run 47651352599. The manifest is `infra/releases/staging-20261206T125236Z-0e8c3db93b73.json`.
- `/health/version` reports:
  - migrations `0022_approver_ai` applied and latest;
  - `node` `v24.23.0` (it was `v24.22.3` on 2026-12-02);
  - `backup` `null`: no scheduled backup has run on staging.

  Observed at 12:54 UTC.
- `/health/disk` answers 200 `{"status":"ok"}` (12:19 and 12:54 UTC).
- The sign-in page sends `Cache-Control: private, no-store, max-age=0` and no `Alt-Svc` header (curl, 12:20 and 12:54 UTC). It also sends `Content-Security-Policy` with a per-request nonce, `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Resource-Policy: same-origin`.
- Earlier the same day:
  - at 12:19 UTC `/health/version` reported `600d314` (#239), deployed at 11:55 UTC by run 47646322372, with the same migrations, `node` and `backup`;
  - `98a043d` (#240) at 12:22 UTC (run 47648833945, publish run 47648515537).
- Not observed: the monitoring server, and anything behind sign-in.

### Release manifests recorded

- The 49 successful staging deploys after `136edc8`, from 2026-12-04 12:18 UTC (run 47332833004, `bc023cc`) to 2026-12-06 12:52 UTC (run 47651638694, `0e8c3db`), are recorded, copied unchanged from each run's manifest artifact `poii-staging-manifest-<sha>-1`. `infra/releases/` now holds a manifest for every successful staging deploy through `staging-20261206T125236Z-0e8c3db93b73.json`. Each `observedReadyVersion` equals its `sourceSha`.
- In the same period four `Deploy staging` runs were skipped, and none failed or was cancelled: 47328852460 (`bc023cc`), 47344072503 (`4d046fd`), 47371236891 (`67ec6ae`) and 47455666959 (`416fa83`). The publish run that started each was itself skipped, and nothing was deployed by them. `bc023cc` and `67ec6ae` were deployed by a later run.
- Run 47359373969, started for `3cd4b93`, deployed `7bd0ec0` (#203), the commit of an earlier push; the manifest names the commit that was deployed. Run 47366305337 deployed `3cd4b93` (#205) at 15:35 UTC.
- Four runs were started by `workflow_dispatch` from `github-actions[bot]`, each after a publish run started the same way: 47414085656 (`e4dedc7`), 47450007403 (`fbabf25`), 47461762867 (`e1f11e4`) and 47508815545 (`f7110b0`). Each deployed the head of `main` at the time it was started.
- Four main commits were never deployed on their own; staging got them with a later deploy: `4d046fd` (#202), `10ddc04` (#220), `416fa83` (#208) and `07d34f4` (#230).
- **The `previous` field.** The first six of these manifests (to 2026-12-04 15:35 UTC) name `staging-20261202T200721Z-6bcb6959865f.json`; the other 43 name `staging-20261204T113100Z-136edc8f0d2d.json`. The workflow takes the newest manifest recorded in the repository at deploy time, and #201, which recorded `136edc8`, merged at 15:35 UTC. The files are kept as the workflow wrote them. For a one-step rollback, use the manifest just before by time.

## 2026-12-02

### What staging serves

- `https://poii-staging.cetechbpa.com` has served source `6bcb6959865f3c9b7339bb0ce83b940912a9c06b` (#162) since 2026-12-02 20:07 UTC. It was deployed by [run 46959561153](https://github.com/WB-DevWorld/POII/actions/runs/46959561153), started by publish run 46959161987. The manifest is `infra/releases/staging-20261202T200721Z-6bcb6959865f.json`.
- `/health/version` reports:
  - migrations `0012_recognition` applied and latest;
  - `node` `v24.22.3`;
  - `backup` `null`: no scheduled backup has run on staging.

  Observed at 20:26 UTC.
- `/health/disk` answers 200 `{"status":"ok"}` (20:20 and 20:26 UTC).
- The sign-in page sends `Cache-Control: private, no-store, max-age=0` and no `Alt-Svc` header (curl, 20:26 UTC).
- Earlier the same evening:
  - `f3b495c` at 19:21 UTC (run 46950505316), and again at 19:24 (run 46951230977), after a delayed push event published it a second time;
  - `29f2e3b` at 19:37 UTC (run 46953788131).
- The 36 successful deploys since 2026-11-27 17:01 UTC now have their manifests under `infra/releases/`. Each `observedReadyVersion` equals its `sourceSha`.
- The 32 successful staging deploys after that, from 2026-12-02 20:48 UTC (run 46967295591, `e54970e`) to 2026-12-04 11:31 UTC (run 47325759626, `136edc8`), are recorded too, copied unchanged from each run's manifest artifact. `infra/releases/` now holds a manifest for every successful staging deploy through `staging-20261204T113100Z-136edc8f0d2d.json`. Each `observedReadyVersion` equals its `sourceSha`. Four runs (46970584051, 46994308054, 47007972392, 47086780857) deployed the commit of an earlier push than the one that triggered them; the manifest names the commit that was deployed. The `previous` field of the first of these manifests names `staging-20261127T170100Z-a31eec5de857.json` and that of the other 31 names `staging-20261202T200721Z-6bcb6959865f.json`, for the same reason as above. For a one-step rollback, use the manifest just before by time.
- **The `previous` field.** Every manifest from 2026-11-27 18:17 to 2026-12-02 20:07 UTC names `staging-20261127T170100Z-a31eec5de857.json` as `previous`. The workflow takes the newest manifest recorded in the repository at deploy time, and none was recorded in between. The files are kept as the workflow wrote them. For a one-step rollback, use the manifest just before by time.

### Monitoring of staging

- A monitoring server at another provider scrapes POII staging through the agent on the app server. Observed at 20:27 UTC:
  - `up` is 1 for job `poii-api`;
  - `poii_build_info` reports version `6bcb6959865f3c9b7339bb0ce83b940912a9c06b`;
  - two alerts fire: `PoiiBackupMissing` (no scheduled backup on staging yet) and the always-on `Watchdog`.
- There are no PostgreSQL metrics yet: the agent's database profile is not switched on, and Prometheus has no `postgres` job (20:24 UTC).
- Not observed: anything behind the owner's sign-in.

## 2026-12-01

### Step 0 of ADR-0015 on staging

- `https://poii-staging.cetechbpa.com` serves source `91dca6d477af94ac07e9fada38254543c40a891c` (#117) since 2026-12-01 00:31 UTC, deployed by [run 46545768470](https://github.com/WB-DevWorld/POII/actions/runs/46545768470) from publish run 46545416457. Earlier the same night: `8f6d2b9` (#116) at 00:15 UTC by run 46543562447, and `bf0b2b4` (#118) at 00:22 UTC by run 46544630265.
- `/health/version` reports migrations `0006_source_arrivals` applied and latest (observed 00:16 and 09:11 UTC).
- `/health/disk` answers 200 `{"status":"ok"}` (observed 00:22 and 09:11 UTC). It is public through the existing `/health` route.
- The sign-in page sends `Content-Security-Policy` with a per-request nonce, `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin` and `Permissions-Policy` (curl, 00:16 UTC).
- The staging smoke of run 46545768470 passed: live, ready, web root to `/signin`, unknown route, no `Alt-Svc` naming h3. The core-journey Playwright smoke stays skipped (no approved staging credential).
- The gate refused two deploys whose publish run was labelled with a newer head of `main` than the commit it built: run 46542050050 (`00dc782`, built `a6680ae`) and run 46542834459 (`8f6d2b9`, built `00dc782`). Nothing was deployed by them.
- Not observed: the PostgreSQL version inside the `db` container, the containers' user and limits, and the arrivals backfill in the data.

## 2026-11-25

### What staging serves

`https://poii-staging.cetechbpa.com` serves source `651c1eba6d2e96b1340db18bd59e5a7b16a1d2a8` (PR #59) since 2026-11-24 18:25 UTC. No production deployment exists.

| Slot | Value |
| --- | --- |
| Staging deploy: date and time (UTC) | 2026-11-24 18:25:56 (`deployedAt` in the manifest) |
| Staging deploy: `Deploy staging` run link and attempt | [run 45459328981](https://github.com/WB-DevWorld/POII/actions/runs/45459328981), attempt 1, started by [publish run 45458952082](https://github.com/WB-DevWorld/POII/actions/runs/45458952082) |
| Staging deploy: source SHA and both digests actually deployed | `651c1eba6d2e96b1340db18bd59e5a7b16a1d2a8`; API `ghcr.io/wb-devworld/poii-api@sha256:b14452a84cb4c3c80cd0e5ff0b9ff933fc145e25479c8e84af7c2b3b5549f60b`; web `ghcr.io/wb-devworld/poii-web@sha256:9ad7c03e36445c294593fc2ea823d7aed1b951b0156fe582545ff23297d885ef` |
| Staging deploy: `version` reported by `GET /health/ready` on the staging host | `651c1eba6d2e96b1340db18bd59e5a7b16a1d2a8`, `status: ready`, `aiEnabled: true` (the workflow's wait step; the bot again on 2026-11-25 at 13:15 UTC) |
| Staging deploy: release manifest file name under `infra/releases/` | `staging-20261124T182556Z-651c1eba6d2e.json` (`previous`: `staging-20261124T180747Z-656f2faaa551.json`) |
| Staging deploy: `GET /health/version` → `migrations.applied` / `migrations.latest` | `0005_accesslobby_identity_link` / `0005_accesslobby_identity_link` (2026-11-25 13:15 UTC); `node` `v24.22.3`, `builtAt` `null` |
| Backup: first scheduled run on staging (`GET /health/version` → `backup.lastRunAt`, `lastTarget`, `lastStatus`) | pending. `backup` is `null` on 2026-11-25 at 13:15 UTC; no backup target is configured yet |
| Restore drill: date, source backup object key, duration, outcome (`docs/runbooks/backup-and-restore-drill.md` §6) | pending |
| First real call, Anthropic `claude-opus-5-5`: date, `outcome`, candidates, input / output tokens, cost USD, `remainingUsd` after | 2026-11-25, see "First real AI call" below: 5 candidates, 1,494 input / 2,822 output tokens, USD 0.0624, USD 19.94 remaining of 20.00. The `outcome` field was not read by name |
| First real call, OpenAI `gpt-6.1-sol`: date, `outcome`, candidates, input / output tokens, cost USD, `remainingUsd` after | pending. The owner reports that the OpenAI account still has no API credit |
| Compatibility matrix rows completed (`docs/compatibility-matrix.md`, "Waiting for staging") | the web sign-in row and the Anthropic row moved to "Tested" today; the OpenAI row is still pending |

### First signed-in session on staging

The owner's own browser session on the staging host, 2026-11-25 at about 10:23 UTC, Chrome 157.0.8103.80 (64-bit), reported by the owner step by step. The source text was `fixtures/decision-chain.md`, copied from a rendered Markdown view (1,456 characters, so without the Markdown markers). The owner had already reported a working sign-in on 2026-11-24 at about 19:30 UTC.

| Step | Result |
| --- | --- |
| Sign in as the owner on `/signin` | worked |
| Add a source by pasting text | worked |
| Mark a passage and create one candidate by hand | worked |
| Confirm the candidate | worked |
| Search for a word from the passage | worked: the hit was listed |
| Open the evidence from the search hit (source page at the exact passage) | **kept loading and never finished** at about 10:23 UTC. Loaded on a retry later the same day |
| Open Current decisions (`/decisions`) | **never loaded** at about 10:23 UTC. Loaded on a retry later the same day |

Not exercised on staging in this session: superseding a record, the other views, export, backup and restore, owner tokens.

### The two pages that kept loading

- No deploy ran between the failing attempt and the retry; staging served `651c1eba6d2e96b1340db18bd59e5a7b16a1d2a8` throughout. The last `Deploy staging` run before the session ended on 2026-11-24 at 18:26 UTC.
- The same journey on a local copy of `651c1eba6d2e96b1340db18bd59e5a7b16a1d2a8` with the same pasted text did not show it: the API alone answered every call in 20 to 170 ms; the web app under `next start` and under the standalone `server.js` rendered both pages in 40 to 60 ms; a Chromium browser clicked from the search hit to the evidence page and opened Current decisions in 120 to 270 ms with no console error.
- The cause was not known when this was written. It was found later the same day: see "The cause of the pages that kept loading: HTTP/3" below. Nothing was read from the staging containers' logs.
- What the reading of the code did show: the web app's calls to the API and the API's database pool had no time limit, so one stuck call shows as a page that loads for minutes and leaves no trace. PR #77 adds limits and a request id to follow (open when this was written).
- `compose.dokploy.yaml` asks for Isolated Deployment to stay off in Dokploy, so the service names `api`, `web` and `db` are resolved on a network shared with other Compose services on that server. Whether that played a part is not known; it has not been examined.

### First real AI call

The first provider call from a POII instance: the owner on staging, 2026-11-25 shortly after 10:23 UTC, through "AI-assisted extraction" on the source above. Values as shown by the web interface (owner's screenshots); `GET /v1/ai/usage` was not called directly.

| Item | Value |
| --- | --- |
| Provider and model | Anthropic, `claude-opus-5-5` |
| Caps before | Anthropic: spent USD 0.00, reserved USD 0.00, remaining USD 20.00 of 20.00. OpenAI: the same |
| Preview | characters 0 to 1,456 of the source; prompt 2,697 characters, SHA-256 `b2f89393b2882b3f97adbc7a0f1ddab2c65e080dff37961600c378b8de62e894`; estimate USD 0.1652 (about 1,300 input and at most 8,000 output tokens); preview valid until 10:44 UTC |
| Result | 5 candidates: 2 decisions, 2 facts, 1 requirement. All `candidate` and `ai_extracted`; nothing confirmed |
| Usage reported by the provider | 1,494 input and 2,822 output tokens |
| Cost | USD 0.0624. At list price: 1,494 × 4 / 1,000,000 + 2,822 × 20 / 1,000,000 = USD 0.062416 |
| Caps after | Anthropic: spent USD 0.0624, remaining USD 19.94 of 20.00 |
| Reopening the used preview | answers `preview_used`; nothing is sent twice |

Not observed: the execution's `outcome` field by name, and the audit event. The OpenAI provider was not tried.

### Later on 2026-11-25: a new build on staging

- PR #77 (time limits) merged as `d5555cdbdf71847ffe9b7def508f7c8c41f5ab99` at 13:22:54 UTC and PR #78 (this record) as `460ff8f00378d4e283384234ba87687a84b4b722` at 13:23:14 UTC.
- Staging serves `460ff8f00378d4e283384234ba87687a84b4b722` since 13:32:11 UTC: [Deploy staging run 45624443704](https://github.com/WB-DevWorld/POII/actions/runs/45624443704), attempt 1, started by [publish run 45624100048](https://github.com/WB-DevWorld/POII/actions/runs/45624100048). API `ghcr.io/wb-devworld/poii-api@sha256:79171a45ff44bf1351adf5d875358b6d38fc3fb50c5f034c5cc3711060c3b0d9`; web `ghcr.io/wb-devworld/poii-web@sha256:f07cef039f5ecf45978ce768154a7cee9b45653be351ba59f0b5e58cb9a32b13`. Manifest `staging-20261125T133211Z-460ff8f00378.json` (`previous`: `staging-20261124T182556Z-651c1eba6d2e.json`). `GET /health/ready` reported that SHA with `status: ready` at 13:32 and again at 15:19 UTC.
- No images were deployed for `d5555cd` alone. [Deploy staging run 45623915197](https://github.com/WB-DevWorld/POII/actions/runs/45623915197) stopped in its `gate` job, as designed: the two merges landed 20 seconds apart, so the publish run started for the first commit was reported for the second, and the gate refuses that mismatch ("main moved on between CI and publish"). The next chain deployed normally.

### The cause of the pages that kept loading: HTTP/3

Found on 2026-11-25 between 13:36 and 15:30 UTC. It was not POII.

- On the new build the owner saw the same hang again. With the time limits in place a stuck call inside POII would have ended in an `api_timeout` notice after 20 seconds, so the request was not stuck there.
- Watched in the owner's own Chrome, in the signed-in staging session, with the owner's agreement: that browser loaded staging over HTTP/3 (`nextHopProtocol` `h3`). Search and the source page loaded in 0.25 to 0.5 s. Opening a record from a search hit never left the search page, and from that moment every request from that browser to the staging host got no answer for more than a minute, including `/icon.svg`, `/health/ready` and `/signin`. After about 75 seconds the connection recovered by itself. A second run stalled the same way; in two of three tries the stall began on the record page (46 KB of HTML, plus a 112 KB script file).
- In the same minute, from the same machine but outside the browser, over TCP: `/signin` 200, `/decisions` 307 and `/health/ready` 200 in 0.5 to 0.7 s. The server was answering; the browser's HTTP/3 connection was dead.
- That explains the sequence of the first session: the page opened from the search hit stalls, Current decisions "never loads" because the whole connection is dead, and a later retry works.
- Why HTTP/3 was in use: Dokploy's Traefik enables HTTP/3 on its HTTPS entry point by default, so every response carried `Alt-Svc: h3=":443"; ma=2592000`.
- Why HTTP/3 stalled is not established. From other programs on that machine a QUIC connection to UDP 443 of the server never completed (idle timeout), with or without the stall, so the browser's HTTP/3 probably did not reach the server directly; HTTPS-scanning security software on that machine may sit in between. This was not examined further.
- **Change on the server, by the owner, at about 15:15 UTC:** the `http3` block was removed from the HTTPS entry point in Traefik's `traefik.yml` and Traefik was reloaded. This is a setting of the Dokploy server, not of this repository, and it applies to every application behind that Traefik.
- Observed afterwards: from 15:19 UTC responses carry no `Alt-Svc` header. In the owner's Chrome the page and every live request use `h2`; 18 requests in a row (12 for the large record pages, 6 for Current decisions) answered in 200 to 430 ms with no stall; 14 pages (home, sources, records, Current decisions, search, export, backup, tokens, account, import, add a source, the source page with and without the cited span, AI-assisted extraction) each loaded completely in 215 to 464 ms.
- One leftover in that browser: a script file of the record page stayed pending when requested through the browser's cache, held by a request left over from a stall, while the same file fetched past the cache came back in 0.2 s. Fetching it once with the cache bypassed cleared it. Restarting the browser clears any other such leftover.
- The two earlier guesses are settled as follows. The missing time limits were real and are fixed by PR #77, but they were not the cause. The shared Dokploy network (Isolated Deployment off) is not needed to explain anything seen; it has still not been examined.

### Later deploys on 2026-11-25

Staging serves `4c6e7964f86ab07be721fa9d0cd3ad4f3d745a08` since 17:11 UTC. Each row is a `Deploy staging` run whose smoke passed and whose manifest is under `infra/releases/`.

| Source | Deployed (UTC) | Deploy staging run | Digests | Manifest |
| --- | --- | --- | --- | --- |
| `3f3e68feaca52b0edfc34fb6c0960ac63aa01868` (PR #79, merged by the owner) | 2026-11-25 15:39:11 | [45647426749](https://github.com/WB-DevWorld/POII/actions/runs/45647426749), after publish run [45647139727](https://github.com/WB-DevWorld/POII/actions/runs/45647139727) | API `ghcr.io/wb-devworld/poii-api@sha256:9752fa0940768e4bbe1ca5342c03442290928dc3a474caa5890c31896978e51f`; web `ghcr.io/wb-devworld/poii-web@sha256:9039929d77e53234f0cd2bb07d560baacc4b00256c77e516415a63c94603e752` | `staging-20261125T153911Z-3f3e68feaca5.json` |
| `d0edd198ee1cf92a55cf90816b70c05963b09c52` (PR #81, merged by auto-merge) | 2026-11-25 16:47:32 | [45657579093](https://github.com/WB-DevWorld/POII/actions/runs/45657579093), after publish run [45657165730](https://github.com/WB-DevWorld/POII/actions/runs/45657165730) | API `ghcr.io/wb-devworld/poii-api@sha256:ba00eaa598c8293ef25e09d96aa8aea48d3f397afd91c426a8dd384785b74fe6`; web `ghcr.io/wb-devworld/poii-web@sha256:f1a7340fe26cbdcd262b7de2ba202f8cb6ed704f2cf67f9ee080e5c520a2db08` | `staging-20261125T164732Z-d0edd198ee1c.json` |
| `4c6e7964f86ab07be721fa9d0cd3ad4f3d745a08` (PR #85, the last of five merged by the owner within two minutes) | 2026-11-25 17:11:38 | [45661960922](https://github.com/WB-DevWorld/POII/actions/runs/45661960922), after publish run [45661614158](https://github.com/WB-DevWorld/POII/actions/runs/45661614158) | API `ghcr.io/wb-devworld/poii-api@sha256:46d5b23db752cfa0bd872ca4464e9713bfec0c1e3b0bc4cd2b0304409dbc14fc`; web `ghcr.io/wb-devworld/poii-web@sha256:433f11c02d036738707cf618abb99348537f0e2c2cb4c20371b08f8a8c3af24c` | `staging-20261125T171138Z-4c6e7964f86a.json` |

- From the deploy of `4c6e796` on, the smoke also checks that the host offers no HTTP/3 (#80): "no HTTP/3 offer (no Alt-Svc header naming h3)" passed in that run.
- `Deploy production` (#85) started after that staging deploy, said that production deploys are switched off, and deployed nothing: [run 45662164615](https://github.com/WB-DevWorld/POII/actions/runs/45662164615). It does start as the link after CI, publish and `Deploy staging`.
- [Deploy staging run 45661277560](https://github.com/WB-DevWorld/POII/actions/runs/45661277560) stopped in its `gate` job, as designed: five merges landed within two minutes, the publish run of the first was reported for the last, and the gate refuses that mismatch. The next chain deployed.
- Not observed: the sign-in fix of #82 on staging itself. It needs a person to sign out and in.

### What happened after the first auto-merge

#81 was the first pull request to merge by auto-merge since `main-ci-catchup.yml` exists (16:21 UTC, `d0edd198ee1cf92a55cf90816b70c05963b09c52`).

- Nothing started CI on `main`. The pull request's `classify` check had failed on a GitHub outage, was re-run, and finished eleven minutes after CI; the catch-up listened only for CI finishing. The bot dispatched the catch-up by hand at 16:29 UTC, and it started CI. #84 added the second trigger.
- That CI run passed at 16:33 UTC and nothing followed it: no publish, no deploy. GitHub raises no `workflow_run` event when a run started with the workflow token finishes. The two catch-up runs at 16:32 and 16:33 UTC came from the CI runs of two open pull requests.
- The same CI workflow dispatched by the bot app at 16:40 UTC was followed by the publish and the deploy in the table above; staging served `d0edd19` at 16:47 UTC.
- GitHub reported a partial outage from about 15:54 to 16:35 UTC. During it, checks failed on GitHub's own errors (the labels call of `classify`, the upload of a CodeQL result) and re-runs were refused for a while.

### Night of 2026-11-25: the second auto-merge, and the build staging serves

- #87 (dependency advisories) merged by auto-merge at 20:48:21 UTC as `4fb311f9407b7f14425c4ad55316b50b9b5562b1`. [Catch-up run 45698383888](https://github.com/WB-DevWorld/POII/actions/runs/45698383888) was already waiting for that merge, saw it, and started CI on `main` at 20:49 UTC ([CI run 45698593245](https://github.com/WB-DevWorld/POII/actions/runs/45698593245), passed). So the catch-up does start CI within about a minute of an auto-merge, which #81 had not shown. No images followed that run, as expected: the change that walks the rest of the path (#86) was not on `main` yet.
- The owner merged #86 at 20:54 UTC (`5b5d87f`) and #88 at 20:55 UTC (`a56f6841c871d8812a044289e74019eac7fbcd1b`).
- Staging serves `a56f6841c871d8812a044289e74019eac7fbcd1b` since 21:04 UTC: [Deploy staging run 45700853774](https://github.com/WB-DevWorld/POII/actions/runs/45700853774) after [publish run 45700556335](https://github.com/WB-DevWorld/POII/actions/runs/45700556335). API `ghcr.io/wb-devworld/poii-api@sha256:a2284f23aa0f6adf364da4191eef9e169897d3c964b9d03ca1ee384cb26736f1`; web `ghcr.io/wb-devworld/poii-web@sha256:ebf0b8fbfb931007cdfe133bb053d3fe4b7dd07ee6b94043c2c9bf28bb880666`. Manifest `staging-20261125T210447Z-a56f6841c871.json`. [Deploy staging run 45700232135](https://github.com/WB-DevWorld/POII/actions/runs/45700232135) before it stopped in its `gate` job, as designed (two merges a minute apart).
- The new catch-up script ran on GitHub for the first time in [run 45699476435](https://github.com/WB-DevWorld/POII/actions/runs/45699476435): checked out from `main`, and ended with "PR #88 is not auto-merging", which was correct. Its chain (CI, publish, deploy after an auto-merge) had not run for real at that point; it did at 21:11 UTC, see the next subsection.
- `pnpm audit` on `main` reports no known vulnerabilities since `4fb311f`.

### The first automatic chain after an auto-merge

#89, a routine documentation change, merged by auto-merge at 21:11:47 UTC on 2026-11-25 as `28c57955e1106b5a68c29677c8cf16ea104fa114`. Nobody started anything after that.

| Step | Run | Started (UTC) | Result |
| --- | --- | --- | --- |
| Catch-up sees the merge and finds no CI run for the head of `main` | [45702017969](https://github.com/WB-DevWorld/POII/actions/runs/45702017969) | 21:11:29, waiting for the merge | "PR #89 was merged by auto-merge." |
| CI on `main` | [45702233455](https://github.com/WB-DevWorld/POII/actions/runs/45702233455) | 21:12:48 | success |
| Publish immutable images | [45702960733](https://github.com/WB-DevWorld/POII/actions/runs/45702960733) | 21:17:25 | success |
| Deploy staging | [45703310651](https://github.com/WB-DevWorld/POII/actions/runs/45703310651) | 21:19:41 | success, smoke passed |

- Staging served `28c57955e1106b5a68c29677c8cf16ea104fa114` at 21:21 UTC (`deployedAt` 21:20:51), about nine minutes after the merge. API `ghcr.io/wb-devworld/poii-api@sha256:bd3d23bb46a7565480f431ab2ea0887b9901c71532b886029df10a0ee08a6679`; web `ghcr.io/wb-devworld/poii-web@sha256:e57430cf24f6289d29dacaa26b7edceea1d425be0a2f08cc30c3193fb86e1811`.
- Each of the three runs was started by the catch-up with the workflow token (`workflow_dispatch`, actor `github-actions[bot]`). The catch-up ended with "Production deploys are switched off. The chain ends here."
- This is what #81 and #87 had not shown: after an auto-merge the commit gets CI, images and a staging deploy by itself (#86).
- Manifest `staging-20261125T212051Z-28c57955e110.json`. Its `previous` names `staging-20261125T171138Z-4c6e7964f86a.json`, not the manifest of `a56f684` deployed in between: the staging deploy takes `previous` from the newest manifest in the repository at that moment, so a deploy whose manifest is not recorded yet is skipped in that chain. The files under `infra/releases/` sorted by name give the true order.

### The second automatic chain

#90, which recorded the first one, merged by auto-merge at 21:27:29 UTC as `4ba24f41ccc4f5870c389670316a669b2e73978c`. The catch-up walked the path again by itself: [CI run 45704669624](https://github.com/WB-DevWorld/POII/actions/runs/45704669624) started 21:28:30, [publish run 45705327576](https://github.com/WB-DevWorld/POII/actions/runs/45705327576) started 21:32:46, [Deploy staging run 45705612420](https://github.com/WB-DevWorld/POII/actions/runs/45705612420) started 21:34:40. Staging serves that commit since 21:35 UTC. API `ghcr.io/wb-devworld/poii-api@sha256:ebd377ec561a85a56c0a61e5e14844cfb7549a4a57404071d7ce967de4067f51`; web `ghcr.io/wb-devworld/poii-web@sha256:8de900658cb6d101d1c8c36d3bd4190067cb367630419e0b2e244bc6464c5ec6`. Manifest `staging-20261125T213540Z-4ba24f41ccc4.json`.

## 2026-11-24

### First staging deployment

Staging runs. `https://poii-staging.cetechbpa.com` serves source `656f2faaa551c8101ed51949ad37ff6631227d98` (PR #76) since 18:07 UTC. No production deployment exists.

| Slot | Value |
| --- | --- |
| Staging deploy: date and time (UTC) | 2026-11-24 18:07:47 (`deployedAt` in the manifest) |
| Staging deploy: `Deploy staging` run link and attempt | [run 45455991242](https://github.com/WB-DevWorld/POII/actions/runs/45455991242), attempt 1, started by [publish run 45455590292](https://github.com/WB-DevWorld/POII/actions/runs/45455590292) |
| Staging deploy: source SHA and both digests actually deployed | `656f2faaa551c8101ed51949ad37ff6631227d98`; API `ghcr.io/wb-devworld/poii-api@sha256:2ce693e1a4222dcd94c9af5f98a6a668659e91922769b4858a15448836a7e9fd`; web `ghcr.io/wb-devworld/poii-web@sha256:d36aa57eb2aaeeed29e0ccfd05fff2efbc78d63b1ec398a667b0c28f874f6c0d` |
| Staging deploy: `version` reported by `GET /health/ready` on the staging host | `656f2faaa551c8101ed51949ad37ff6631227d98`, `status: ready`, `aiEnabled: true` (the workflow's wait step, and the bot at 18:09 UTC) |
| Staging deploy: release manifest file name under `infra/releases/` | `staging-20261124T180747Z-656f2faaa551.json` (first manifest, `previous: null`) |
| Staging deploy: `GET /health/version` → `migrations.applied` / `migrations.latest` | `0005_accesslobby_identity_link` / `0005_accesslobby_identity_link` (18:09 UTC); `node` `v24.22.3`, `builtAt` `null` |
| Backup: first scheduled run on staging (`GET /health/version` → `backup.lastRunAt`, `lastTarget`, `lastStatus`) | pending. `backup` is `null` at 18:09 UTC; no backup target is configured yet |
| Restore drill: date, source backup object key, duration, outcome (`docs/runbooks/backup-and-restore-drill.md` §6) | pending |
| First real call, Anthropic `claude-opus-5-5`: date, `outcome`, candidates, input / output tokens, cost USD, `remainingUsd` after | pending |
| First real call, OpenAI `gpt-6.1-sol`: date, `outcome`, candidates, input / output tokens, cost USD, `remainingUsd` after | pending |
| Compatibility matrix rows completed (`docs/compatibility-matrix.md`, "Waiting for staging") | the staging HTTP API row is completed; the web sign-in row and both provider rows are still pending |

The rows marked `pending` here are carried forward, filled or still `pending`, in the table under 2026-11-25 above.

### What was observed on the way there

- DNS at about 17:50 UTC through 1.1.1.1 and 8.8.8.8: `poii-staging.cetechbpa.com` and `poii.cetechbpa.com` are A records to `49.13.152.39`, no AAAA.
- The `staging` environment now has the deployment-branch rule the runbook asks for (`custom_branch_policies: true`, one policy `branch:main`). Its secrets and variables are not readable by the bot; the dry run below proved they are present.
- At about 17:50 UTC, before any workflow deploy, `GET /health/ready` on the staging host already answered `version` `f71113d9096b941cf4eef85a15da6623e964dad2`: the owner had started the Compose service from the Dokploy interface with the images of 2026-10-12. The workflow deploys below replaced it within the hour.
- Dry run: [run 45453269972](https://github.com/WB-DevWorld/POII/actions/runs/45453269972), success. Dokploy was only read ("the token, compose id and response shapes are valid").
- The repository variable `POII_STAGING_ENABLED` was then set to `true`. From here every successful publish run on `main` deploys to staging.
- First workflow deploy: [run 45453522584](https://github.com/WB-DevWorld/POII/actions/runs/45453522584) for `e4cfa470dfb67b0a5df6c8c488a1e0638ed8a8ce`. Dokploy deployed it and `/health/ready` reported it, but the smoke step failed (web root and unknown route answer 307 to `/signin` under local sign-in; the script expected 200 and 404), so that run wrote no manifest. PR #76 corrected the script.
- Second workflow deploy: run 45455991242 above, after PR #76 merged. All smoke checks passed; the Playwright core-journey smoke was skipped with its printed reason.
- Signed out, at 18:09 UTC: `/` answers 307 to `/signin`; `/signin` answers 200; an unknown path and `/v1/sources` answer 307 to `/signin?next=…`; `/health/live` answers 200. HTTPS carries a publicly trusted certificate (the smoke step's `curl` on the GitHub runner verified it).
- Not observed yet: a person signing in on staging, a backup run, a restore drill, any AI call from a POII instance.

### Images published today

| Source commit | Publish run | Note |
| --- | --- | --- |
| `a30333353372eed81bb8426ec4ecc44043b17d8a` (PR #74, dependency security updates) | [45437755990](https://github.com/WB-DevWorld/POII/actions/runs/45437755990) | first images with Next.js 16.4.5 |
| `efe2e0453d85214a33a3db9808da4c3d8f6522fb` (PR #72) | none | merged by auto-merge, so no CI and no publish run started; PR #75 added `main-ci-catchup.yml` for this case |
| `1f2043f6525a99455a90927417546d6d80d50ec7` (PR #75) | [45450340065](https://github.com/WB-DevWorld/POII/actions/runs/45450340065) | |
| `e4cfa470dfb67b0a5df6c8c488a1e0638ed8a8ce` (PR #73) | [45451024925](https://github.com/WB-DevWorld/POII/actions/runs/45451024925), attempt 2 | attempt 1 failed with `429 Too Many Requests` from `public.ecr.aws` while pulling the Node base image |
| `656f2faaa551c8101ed51949ad37ff6631227d98` (PR #76) | [45455590292](https://github.com/WB-DevWorld/POII/actions/runs/45455590292) | deployed, see above |

### AI providers

- Configuration is unchanged from the 2026-10-26 table below. No POII instance has called a provider yet.
- The owner replaced the Anthropic key with one that belongs to a workspace. Outside POII, the bot sent one single-token request to `POST https://api.anthropic.com/v1/messages` with it from the owner's machine at about 14:00 UTC: HTTP 200, usage 10 input and 1 output tokens. The key value is recorded nowhere.
- The owner reports that the OpenAI account still has no API credit.

## 2026-10-26

### Still no deployment

- No staging or production deployment exists. Nothing has been deployed to Dokploy, no backup has run against the S3 target, no live AI provider call has been made from any POII instance, and no AccessLobby client registration exists.
- `Deploy staging` has run three times, each after a publish run on 2026-10-12, and each time stopped in its gate job as a no-op because the repository variable `POII_STAGING_ENABLED` is not `true`: [38228254241](https://github.com/WB-DevWorld/POII/actions/runs/38228254241), [38229804301](https://github.com/WB-DevWorld/POII/actions/runs/38229804301), [38230444000](https://github.com/WB-DevWorld/POII/actions/runs/38230444000) (job `gate` success, job `deploy` skipped). No Dokploy request was made.
- The GitHub environments `staging` and `production-gated` exist. On 2026-10-26 the bot could read that `staging` has a deployment-branch rule of the kind "protected branches only" (`protected_branches: true`, `custom_branch_policies: false`); `docs/runbooks/staging-deploy.md` asks for "Selected branches and tags" with exactly `main`, which is a different setting. The environment's secrets and variables are not readable by the bot and are not confirmed.

### Targets (planned, not yet observed live)

| Item | Value | Observed on 2026-10-26 |
| --- | --- | --- |
| Staging URL | `https://poii-staging.cetechbpa.com` | DNS-only A record `49.13.152.39`, no AAAA (checked through 1.1.1.1 and 8.8.8.8). The host answers HTTP with 404 and HTTPS with an untrusted default certificate: Traefik is up, no POII domain is configured on it yet. |
| Staging host | Hetzner, Nuremberg, `49.13.152.39` (reverse name `static.39.152.13.49.clients.your-server.de`); Dokploy will run `compose.dokploy.yaml` there | Dokploy project, Compose service and domains not yet created by the owner (`docs/runbooks/owner-setup.md` §5). |
| Production URL | `https://poii.cetechbpa.com`, reserved; unused until the first production activation (`POII PRODUCTION ACTIVATION APPROVED`) | DNS-only A record `49.13.152.39`, no AAAA, same host as staging; same HTTP 404 and untrusted default certificate. Resolvers that cached the records from before the owner's switch to DNS-only may still show Cloudflare addresses for a while. |
| API from outside | only `/health/live`, `/health/ready` and `/health/version` on the staging host (ADR-0010 routes the `/health` prefix to the API); the rest of the API stays internal | not reachable yet |

### Release candidate for the first staging deploy

Newest published immutable images, read on 2026-10-26 from the `release.txt` inside the publish run's artifact `poii-release-f71113d9096b941cf4eef85a15da6623e964dad2` ([run 38230228578](https://github.com/WB-DevWorld/POII/actions/runs/38230228578), 2026-10-12 09:29 UTC, job `images` success):

| | |
| --- | --- |
| Source commit | `f71113d9096b941cf4eef85a15da6623e964dad2` (`docs: ledger records the #47 merge (#52)`) |
| API image | `ghcr.io/wb-devworld/poii-api@sha256:152d7ac3bf77f20ca3472d9f49f0c9325aeea3976e07f71b55c3614bbddccefb` |
| Web image | `ghcr.io/wb-devworld/poii-web@sha256:216e555bec9cb4bb53cc920276b7f06fb315b696a07c950662367b1d280a3ebb` |
| CI on that commit | `verify` success, [run 38229829580](https://github.com/WB-DevWorld/POII/actions/runs/38229829580) |

`main` has moved one commit further, to `7dff76389bf93cadae88b7c02c566b6636c46632` (PR #53, merged 2026-10-13 13:23 UTC). No `CI` and no `Publish immutable images` run exists for that commit (only scheduled CodeQL and Dependabot runs), so it has no images and cannot be deployed by digest. Either the publish workflow is run for it by hand or the first deploy uses `f71113d` above. The packages stay private on GHCR; Dokploy needs the pull credentials from the owner setup list.

### AI providers (configuration, not calls)

Defaults in `apps/api/src/ai/settings.ts` and list prices in `apps/api/src/ai/pricing.ts` (prices read from the provider pages on 2026-10-10). Caps are enforced inside POII per provider per calendar month (UTC), on top of the providers' own limits.

| Provider | Model | List price, USD per MTok (in / out) | Monthly cap | Endpoint |
| --- | --- | --- | --- | --- |
| Anthropic | `claude-opus-5-5` | 4 / 20 | USD 20 | `POST https://api.anthropic.com/v1/messages`, HTTPS JSON |
| OpenAI | `gpt-6.1-sol` | 2 / 10 (2x / 1.5x above 272,000 input tokens) | USD 30 (raised from 20 by the owner on 2026-11-27) | `POST https://api.openai.com/v1/responses`, HTTPS JSON |

- Owner's local instance, 2026-10-26: `GET /health/ready` on loopback answered `{ "status": "ready", "version": "dev", "aiEnabled": true }`; the instance runs the `local-signin` adapter (`GET /v1/ai/status` without a session is `401 unauthenticated`). The integrating session reports both providers as configured with keys on that instance; the bot did not see the status body and no key value is recorded anywhere.
- No provider has been called yet from any POII instance. Every provider response in the test suite is a hand-written MOCKED file (`apps/api/test/recorded/`).

The slots this section left open are filled, or still marked `pending`, under 2026-11-24 above.

## 2026-10-10

- No staging or production deployment exists. No Dokploy project, backup target or AccessLobby client registration exists for POII yet.
- Immutable images were published for every merge to `main` observed today: [run 38017613639](https://github.com/WB-DevWorld/POII/actions/runs/38017613639) for `74af208e24edbb5cdca5ae5d62e2e7f888365b2e` (PR #26), [run 38018859427](https://github.com/WB-DevWorld/POII/actions/runs/38018859427) for `ee295683f54912d76c0d68f7f1168a603840e727` (PR #27), [run 38019515122](https://github.com/WB-DevWorld/POII/actions/runs/38019515122) for `5b4459292b91fc87edeb90386bd7d7723ad7225c` (PR #29). Tags `ghcr.io/wb-devworld/poii-api:sha-<sha>` and `poii-web:sha-<sha>`; digests in each run summary. No publish run exists for `96119b1` (PR #28). The packages stay private on GHCR.
- The GitHub App `wbdevworld-poii-agent` is installed on this repository (installation 169805354); agent commits and PRs are authored by it from today.

## 2026-10-09

- No staging or production deployment exists.
- First immutable images were published by [publish run 37996328909](https://github.com/WB-DevWorld/POII/actions/runs/37996328909) for source `df73e83eaabb3739e5d5d366ec6f33fd4cfebe02` (PR #10 merge): `ghcr.io/wb-devworld/poii-api:sha-df73e83…` and `ghcr.io/wb-devworld/poii-web:sha-df73e83…`. The digests are in that run's summary. The packages are private on GHCR (organization default); reading them needs `read:packages`, so the agent could not inspect the manifests from this machine. Dokploy will need the GHCR pull credentials from the owner setup list.
- `WB-DevWorld/POII` is public. It was empty (no branches) until the M0 seed commit on 2026-10-09.
- No backup target, Dokploy project or AccessLobby client registration exists for POII yet.
