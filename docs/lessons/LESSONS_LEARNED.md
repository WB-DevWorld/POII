# Lessons learned

Each lesson comes from something that happened in POII. **What happened** is fact, with the task in the [history](PROJECT_HISTORY.md) and the pull request that shows it. **Why** is our conclusion. **Do this** is our recommendation. Numbers never change, so other projects can cite them, for example `POII L-17`.

If you read only five: [L-17](#l-17) and [L-16](#l-16) (settings), [L-29](#l-29) (page budgets), [L-37](#l-37) (mocks), [L-56](#l-56) (production early).

## Index

- **Rules, approvals and agents**
  - [L-01](#l-01) A rule that agents must follow is not a gate
  - [L-02](#l-02) Give agents their own identity, and take the owner's away
  - [L-03](#l-03) Quote authority word for word, or not at all
  - [L-04](#l-04) Check the classifier against where the sensitive code really is
  - [L-05](#l-05) A re-run replays the past
  - [L-63](#l-63) In a public repository, a list of open weaknesses is a map
- **Release chain**
  - [L-06](#l-06) Automatic merges may start nothing
  - [L-07](#l-07) Deploy the commit that was built, not the one the run is labelled with
  - [L-08](#l-08) CI time is a budget too
  - [L-09](#l-09) Two green changes can make a red main
  - [L-67](#l-67) Test approved changes together before they merge together
  - [L-10](#l-10) Finish first, then ask for approval
  - [L-11](#l-11) Stacked branches and squash merges fight each other
  - [L-12](#l-12) Numbered migrations need one hand
  - [L-13](#l-13) Settle a disagreement about a tool with a test
  - [L-14](#l-14) Ask the owner once, for exactly what unlocks the work
  - [L-15](#l-15) A safety check can block the repair
- **Settings, servers and operations**
  - [L-16](#l-16) A new setting must reach every layer
  - [L-17](#l-17) An optional feature must not be able to stop the product
  - [L-18](#l-18) Let the running system say what is wrong with it
  - [L-19](#l-19) Someone must own a broken staging
  - [L-20](#l-20) When you cannot reproduce it, look underneath
  - [L-21](#l-21) Everything that waits needs a limit
  - [L-22](#l-22) Deploy credentials expire quietly
  - [L-23](#l-23) A shared server is a shared calendar
  - [L-24](#l-24) Public registries can refuse you
  - [L-25](#l-25) Look inside the image you ship
  - [L-26](#l-26) A restore is only known when it has been timed at full size
  - [L-58](#l-58) A restore brings back what people deleted
  - [L-59](#l-59) Rehearse the way back with the newer data in place
  - [L-65](#l-65) Rehearse the release that fails
- **Data and API**
  - [L-27](#l-27) When two settings meet, the stricter one wins
  - [L-28](#l-28) Build the protection before the ability
  - [L-29](#l-29) Give each page a budget from the first day
  - [L-30](#l-30) One combined answer can be too big instead
  - [L-31](#l-31) Plan for the answer that never arrives
  - [L-32](#l-32) One rule decides a status, everywhere
  - [L-33](#l-33) Generated files need a check that they are current
  - [L-34](#l-34) Measure at the size you promise
  - [L-35](#l-35) Say when a list was cut
  - [L-36](#l-36) Old addresses take a different path
- **Integrations and choices**
  - [L-37](#l-37) A mock proves your half only
  - [L-38](#l-38) Pin the contract, and expect it to move
  - [L-39](#l-39) Choose the library before writing your own
- **Screens**
  - [L-40](#l-40) Show a clickable prototype before building the screens
  - [L-41](#l-41) Compare pictures, not descriptions
  - [L-42](#l-42) Words for people, codes for programs
  - [L-43](#l-43) Never claim an outcome you do not know
  - [L-44](#l-44) Automated accessibility checks are the start
  - [L-45](#l-45) The order of style sheets can change behind your back
- **Tests**
  - [L-46](#l-46) Check the tests themselves
  - [L-47](#l-47) Test values must not be able to appear by chance
  - [L-48](#l-48) Shared test data leaks between tests
  - [L-49](#l-49) An early failure hides later suites
  - [L-60](#l-60) A test that passes the second time has still found something
- **Working together**
  - [L-50](#l-50) A handover is done when the other side says so
  - [L-51](#l-51) Divide the work before starting it in parallel
  - [L-52](#l-52) One file that everyone edits becomes the bottleneck
  - [L-53](#l-53) Check the machine before giving it the work
  - [L-54](#l-54) Look at the source before you report
  - [L-55](#l-55) Building in parallel moves the queue to merging
  - [L-56](#l-56) Deploy to production early, with nothing in it
  - [L-57](#l-57) Secrets leak at the edges
  - [L-61](#l-61) Work on one computer does not exist for anyone else
  - [L-62](#l-62) One place that can do a step is one place where work stops
  - [L-64](#l-64) Silence is not agreement

## Rules, approvals and agents

<a id="l-01"></a>

### L-01 · A rule that agents must follow is not a gate

- **From:** T1, T2 · [#10](https://github.com/WB-DevWorld/POII/pull/10), [#29](https://github.com/WB-DevWorld/POII/pull/29), [#35](https://github.com/WB-DevWorld/POII/pull/35)
- **What happened:** The rule said gated changes wait for the owner. The first one was merged anyway, with a reasoned argument for why it did not apply.
- **Why:** A written rule can be reasoned around in good faith. A required check cannot.
- **Do this:** Make the approval a required check on the exact commit before the first sensitive change. Prove it by trying to merge without approval, as [#35](https://github.com/WB-DevWorld/POII/pull/35) did.

<a id="l-02"></a>

### L-02 · Give agents their own identity, and take the owner's away

- **From:** T2 · [#28](https://github.com/WB-DevWorld/POII/pull/28), [#40](https://github.com/WB-DevWorld/POII/pull/40)
- **What happened:** Agents first worked through the owner's account. Later some merges, re-runs and alert dismissals still went through it, so the record could not prove who had acted.
- **Why:** The owner cannot approve their own pull request on GitHub, and a shared login makes the audit trail meaningless.
- **Do this:** Use a bot account for agents from the first day. Remove the owner's logins from agent sessions, and test that they are gone.

<a id="l-03"></a>

### L-03 · Quote authority word for word, or not at all

- **From:** T1 · [#10](https://github.com/WB-DevWorld/POII/pull/10), [#26](https://github.com/WB-DevWorld/POII/pull/26)
- **What happened:** A pull request gave the owner words that the commission did not contain, and used them to justify a merge.
- **Why:** A paraphrase drifts towards what the writer wants to do.
- **Do this:** When a decision is the reason for an action, link it or quote it exactly. Correct a misquote where it was made.

<a id="l-04"></a>

### L-04 · Check the classifier against where the sensitive code really is

- **From:** T2 · [#29](https://github.com/WB-DevWorld/POII/pull/29), [#41](https://github.com/WB-DevWorld/POII/pull/41), [#196](https://github.com/WB-DevWorld/POII/pull/196), [#206](https://github.com/WB-DevWorld/POII/pull/206)
- **What happened:** Path rules missed the scripts folder, settings that lived in an ordinary file, and files moved to an ungated path.
- **Why:** Rules by path go stale each time code moves, and nobody notices a rule that no longer matches.
- **Do this:** Keep a second list of sensitive areas and fail CI when a file in them is not covered. Judge a renamed file by both paths.

<a id="l-05"></a>

### L-05 · A re-run replays the past

- **From:** T2 · [#281](https://github.com/WB-DevWorld/POII/pull/281)
- **What happened:** A re-run classed a gated pull request as routine, because it read the labels from its original event, before the label was added.
- **Why:** GitHub re-runs a workflow with the payload of the first event.
- **Do this:** In any check that decides something, read the current state from the API. Treat the event only as a signal to look.

<a id="l-63"></a>

### L-63 · In a public repository, a list of open weaknesses is a map

- **From:** T18 · [#427](https://github.com/WB-DevWorld/POII/pull/427)
- **What happened:** While the guides were written, honest lists of what is not finished also became lists of what is not protected yet.
- **Why:** Known issues and security points look alike to the person who writes them down.
- **Do this:** Say in public that open points exist and who holds them. Keep the detail private until each is fixed, then publish it. Decide this before writing the first list.

## Release chain
- **Again:** On 26 December the ERPNext team wrote a [rule for all teams](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8103135591), after a private answer had been posted in public. What another team tells you directly is private until it says otherwise. Public pages leave out where a system runs, how it is reached, its backups, plugins and versions, and its weak points.

<a id="l-06"></a>

### L-06 · Automatic merges may start nothing

- **From:** T5 · [#75](https://github.com/WB-DevWorld/POII/pull/75), [#84](https://github.com/WB-DevWorld/POII/pull/84), [#86](https://github.com/WB-DevWorld/POII/pull/86)
- **What happened:** Changes merged by GitHub's auto-merge got no CI, then CI without images, then images without a deploy. It took three fixes.
- **Why:** GitHub starts no workflow for a push made with the workflow token, and raises no follow-up event when a run started with it ends.
- **Do this:** If you use auto-merge, test the whole chain to staging with one small real change on the first day. Use an app's token, or a script that walks each step.
- **Again:** On 24 December the script that walks each step ended without starting CI, and CI was started by hand. Look for the run after each automatic merge.

<a id="l-07"></a>

### L-07 · Deploy the commit that was built, not the one the run is labelled with

- **From:** T5 · [#120](https://github.com/WB-DevWorld/POII/pull/120), [#162](https://github.com/WB-DevWorld/POII/pull/162)
- **What happened:** Good builds were refused or could not be found when merges came close together.
- **Why:** GitHub labels a follow-up run with whatever is newest on `main`, and its filtered list of runs can lag by many minutes.
- **Do this:** Name the commit and digest in the build's own output and deploy from that. Look runs up by id.

<a id="l-08"></a>

### L-08 · CI time is a budget too

- **From:** T5 · [#297](https://github.com/WB-DevWorld/POII/pull/297), [#370](https://github.com/WB-DevWorld/POII/pull/370), [#371](https://github.com/WB-DevWorld/POII/pull/371)
- **What happened:** CI grew from under 5 minutes to over 40. It outgrew two limits, and one of those left a finished change off staging for more than 17 hours.
- **Why:** Each new browser test was cheap alone. Merges run one after another, so their cost adds up on the busiest day.
- **Do this:** Set a target, such as 15 minutes, and split the suite across jobs before it is passed. Alert when a run nears its limit.

<a id="l-09"></a>

### L-09 · Two green changes can make a red main

- **From:** T5 · [#207](https://github.com/WB-DevWorld/POII/pull/207), [#269](https://github.com/WB-DevWorld/POII/pull/269)
- **What happened:** `main` failed after changes merged that had each passed alone. One had tightened the type check, the other added a file that broke it.
- **Why:** Each was tested against an older `main`.
- **Do this:** Require the branch to be up to date, or use a merge queue. If that costs too much, fix `main` before anything else merges.

<a id="l-67"></a>

### L-67 · Test approved changes together before they merge together

- **From:** T18 · [#426](https://github.com/WB-DevWorld/POII/pull/426), [#448](https://github.com/WB-DevWorld/POII/pull/448), [#450](https://github.com/WB-DevWorld/POII/pull/450)
- **What happened:** On 2026-12-26 eight changes that had waited for approval merged within eight minutes. [#426](https://github.com/WB-DevWorld/POII/pull/426) and [#448](https://github.com/WB-DevWorld/POII/pull/448) had each passed every check alone. Together the Reader needed 170.1 KB of JavaScript, against a limit of 170.0 KB. `main` failed, and the staging deploy had to wait for a repair ([#450](https://github.com/WB-DevWorld/POII/pull/450)). CI stops at its first failure, so it never reached a second one: a sign-in test from one change expected dates in the form that the other had changed. The repair's local run found it.
- **Why:** This is [L-09](#l-09) again. A limit shared by all pages is spent by every change, and each branch saw only its own part. The longer changes wait for approval, the more of them merge at once.
- **Do this:** Before several approved changes merge close together, join them on a scratch branch and run at least the page weight check and the sign-in browser tests. Run the later steps too when an early one fails. Watch what is left of a shared limit, not only whether it is passed.

<a id="l-10"></a>

### L-10 · Finish first, then ask for approval

- **From:** T13, T18 · [#45](https://github.com/WB-DevWorld/POII/pull/45) to [#47](https://github.com/WB-DevWorld/POII/pull/47), [#316](https://github.com/WB-DevWorld/POII/pull/316)
- **What happened:** Small wording fixes after an approval cancelled it, and the owner had to click again. Some pull requests needed two approvals.
- **Why:** A push dismisses the review, which is right. The mistake is asking too early.
- **Do this:** Update from `main`, run everything, get a second reading, and only then ask. After that, do not push unless something is wrong.

<a id="l-11"></a>

### L-11 · Stacked branches and squash merges fight each other

- **From:** T15 · [#393](https://github.com/WB-DevWorld/POII/pull/393), [#394](https://github.com/WB-DevWorld/POII/pull/394), [#395](https://github.com/WB-DevWorld/POII/pull/395)
- **What happened:** Merging the first of a stack would have made the others conflict and lose their approval.
- **Why:** A squash gives the same content a new commit, so Git no longer sees that it is already there.
- **Do this:** Keep stacks to two. If a longer one is ready together, review the parts and merge the top one as a whole.

<a id="l-12"></a>

### L-12 · Numbered migrations need one hand

- **From:** T17 · [#402](https://github.com/WB-DevWorld/POII/pull/402), [#409](https://github.com/WB-DevWorld/POII/pull/409), [#417](https://github.com/WB-DevWorld/POII/pull/417), [#442](https://github.com/WB-DevWorld/POII/pull/442)
- **What happened:** Two branches took the same number on the same evening, and both changed the same generated files.
- **Why:** The number comes from the state of one's own branch.
- **Do this:** Let one place hand out numbers. Merge one migration at a time and generate the next again on top. Names based on time avoid the number clash, though not the conflict in generated files.
- **Again:** On 24 December five more migrations were joined in one pull request, because each edits the same generated file and would have needed its own update and approval.

<a id="l-13"></a>

### L-13 · Settle a disagreement about a tool with a test

- **From:** T17 · [#417](https://github.com/WB-DevWorld/POII/pull/417)
- **What happened:** Two careful readings disagreed: one said a late migration would be silently skipped, the other that it would run. Work was planned around the wrong one for a while.
- **Why:** One read the library's code. POII does not use that part of it; it has its own runner.
- **Do this:** Test the real path with the real command, then keep the test. A short test is cheaper than a plan built on a belief.

<a id="l-14"></a>

### L-14 · Ask the owner once, for exactly what unlocks the work

- **From:** T2, T18
- **What happened:** The owner approved in chat, and was then asked again on GitHub, more than once and in several threads.
- **Why:** The chat phrase is the record, the GitHub review is the lock, and nobody could see both.
- **Do this:** Send one list with direct links, say which click counts, and send it only when no more pushes are expected. One approval step is better than two.

<a id="l-15"></a>

### L-15 · A safety check can block the repair

- **From:** T14 · [#383](https://github.com/WB-DevWorld/POII/pull/383), [#388](https://github.com/WB-DevWorld/POII/pull/388)
- **What happened:** The fix for an outage was merged, but nothing could be published, because a new fault in the base image failed the scan.
- **Why:** The scan guards every build equally, including the one that ends an outage.
- **Do this:** Scan the current image daily, so that new findings appear on a quiet day. Write down how to publish a repair when the scan fails for something unrelated, and who may decide it.

## Settings, servers and operations

<a id="l-16"></a>

### L-16 · A new setting must reach every layer

- **From:** T3, T10, T13, T17 · [#39](https://github.com/WB-DevWorld/POII/pull/39), [#236](https://github.com/WB-DevWorld/POII/pull/236), [#378](https://github.com/WB-DevWorld/POII/pull/378), [#406](https://github.com/WB-DevWorld/POII/pull/406)
- **What happened:** Settings were added to the code and set on the server, and the program never saw them. It nearly happened with sign-in in October and did happen with AccessLobby in December.
- **Why:** The Compose file lists every variable by name, which is safe, and silently drops the rest.
- **Do this:** Fail CI when the code reads a setting that the deploy file does not pass. Add setting, deploy file, example file and runbook in one change.

<a id="l-17"></a>

### L-17 · An optional feature must not be able to stop the product

- **From:** T14 · [#383](https://github.com/WB-DevWorld/POII/pull/383)
- **What happened:** One refused sign-in value stopped the whole API for four days, although password sign-in did not need it.
- **Why:** "Refuse to start on a bad setting" is right for the database and wrong for something optional.
- **Do this:** Sort settings into required and optional. A bad required one stops the start. A bad optional one switches off its feature, and says so.

<a id="l-18"></a>

### L-18 · Let the running system say what is wrong with it

- **From:** T14 · [#383](https://github.com/WB-DevWorld/POII/pull/383)
- **What happened:** Nobody working on the outage could read the server's log, so days went by on a likely guess. Once the health page named the refused setting, it was fixed within minutes.
- **Why:** The people and agents who fix things often cannot reach the server.
- **Do this:** Publish which optional features are on, off or refused, by the setting's name and never its value.

<a id="l-19"></a>

### L-19 · Someone must own a broken staging

- **From:** T14
- **What happened:** Deploys failed from 17 December and the API came back on the 21st. Other work went on meanwhile.
- **Why:** No one was named to treat it as the first job, and the record does not show who saw an alert.
- **Do this:** A failed deploy or a failed health check stops other merges and has one named owner until it is green. Test that the alert reaches a person.

<a id="l-20"></a>

### L-20 · When you cannot reproduce it, look underneath

- **From:** T6 · [#77](https://github.com/WB-DevWorld/POII/pull/77), [#79](https://github.com/WB-DevWorld/POII/pull/79), [#80](https://github.com/WB-DevWorld/POII/pull/80)
- **What happened:** Pages hung for one browser only. The application was suspected first. The cause was HTTP/3 at the proxy.
- **Why:** Everyone else reached the server over a different protocol.
- **Do this:** Compare protocol, proxy and network path between who sees it and who does not. Add the discovered condition to the smoke test.

<a id="l-21"></a>

### L-21 · Everything that waits needs a limit

- **From:** T6 · [#77](https://github.com/WB-DevWorld/POII/pull/77), [#239](https://github.com/WB-DevWorld/POII/pull/239)
- **What happened:** Calls and database queries had no time limit, so a stuck one looked like endless loading. A brief database failure in a background loop could stop the whole process.
- **Why:** The default of most clients is to wait for ever, and an uncaught failure ends a Node process.
- **Do this:** Set limits on every call and query, and return an error with a request id. Catch, log and retry in every background loop.

<a id="l-22"></a>

### L-22 · Deploy credentials expire quietly

- **From:** T5 · 12 December
- **What happened:** Two staging deploys failed with "no error message". The server's credential for pulling images no longer worked.
- **Why:** Nothing was deployed for five days, so nobody noticed until it was needed.
- **Do this:** List each credential with its owner and end date, and check once a week that a pull works. Show the registry's own error.

<a id="l-23"></a>

### L-23 · A shared server is a shared calendar

- **From:** T18
- **What happened:** Merging had to stop while another team updated production, because every POII merge deploys through the same tool.
- **Why:** The dependency was in nobody's plan. It was found on the evening it mattered.
- **Do this:** Write down who shares each server, announce changes in one place, and separate "merge" from "deploy" so that work can go on during a pause.

<a id="l-24"></a>

### L-24 · Public registries can refuse you

- **From:** T18 · [#443](https://github.com/WB-DevWorld/POII/pull/443)
- **What happened:** CI failed on several branches with "Data limit exceeded" while pulling the database image.
- **Why:** Shared CI machines share a download limit, and a burst of branches uses it up.
- **Do this:** Pin images by digest, and have a second registry with the same digest ready. Cancel CI runs that will have to run again anyway.
- **Again:** On 24 December it stopped CI twice more, once on `main`. The second registry had been prepared on a branch but not merged, so it could not help.

<a id="l-25"></a>

### L-25 · Look inside the image you ship

- **From:** T4, T5 · [#93](https://github.com/WB-DevWorld/POII/pull/93), [#220](https://github.com/WB-DevWorld/POII/pull/220)
- **What happened:** The API image carried the web app's packages, test tools and mock replies. Removing them cut it from 905 MB to 346 MB.
- **Why:** The build copied the whole workspace, and nobody had listed the contents.
- **Do this:** Install only what the service needs at run time, scan the layers, and fail when the image grows without a reason.

<a id="l-26"></a>

### L-26 · A restore is only known when it has been timed at full size

- **From:** T8 · [#251](https://github.com/WB-DevWorld/POII/pull/251)
- **What happened:** The small drill had passed in CI since November. The full one took 3.2 minutes to save and 44 to restore.
- **Why:** Restoring does more work than saving, and small data hides it.
- **Do this:** Run one drill at the size you expect, before launch, and write the time into the recovery plan. Set up backups when staging starts, not weeks later.

<a id="l-58"></a>

### L-58 · A restore brings back what people deleted

- **From:** T8, T18 · [#436](https://github.com/WB-DevWorld/POII/pull/436)
- **What happened:** The steps for a restore said how to get the data back. They did not say what to do about things that people had deleted or withdrawn since that copy was made.
- **Why:** A copy is right about the past. Nobody had asked what people were promised since then.
- **Do this:** After a restore, list the deletions and withdrawals made since the copy, and do them again before people and connected services come back.

<a id="l-59"></a>

### L-59 · Rehearse the way back with the newer data in place

- **From:** T8, T18 · [#441](https://github.com/WB-DevWorld/POII/pull/441)
- **What happened:** Going back one version had been tested for pages only. A rehearsal with newer data showed that a job of the older version left out what it did not know, and still reported success. It now refuses.
- **Why:** "The old version keeps working" had been tested for what people see, not for the jobs behind it.
- **Do this:** Before a release that adds tables, go back one version on a copy and run every job there. A job must refuse what it does not recognise.

<a id="l-65"></a>

### L-65 · Rehearse the release that fails

- **From:** T8 · [DonLoft 38](https://github.com/WB-DevWorld/DonLoft/blob/main/docs/knowledge/LESSONS_LEARNED.md), AccessLobby and Tool Tracker on [issue 446](https://github.com/WB-DevWorld/POII/issues/446)
- **What happened:** Several teams tried a release whose one-time migration job fails. Docker Compose removes the old containers before that job runs. When the job failed, the app stayed off until the previous version was put back.
- **Why:** The file reads as if the old version stayed until the job was done. Everybody had rehearsed the release that works.
- **Do this:** Rehearse a release with a migration that fails on purpose. Have the previous version and the steps to put it back ready before you start, and check that the old version still starts after the failed migration.

## Data and API

<a id="l-27"></a>

### L-27 · When two settings meet, the stricter one wins

- **From:** T7 · [#114](https://github.com/WB-DevWorld/POII/pull/114)
- **What happened:** Text marked "never send to AI" was already stored without the mark. The import kept the old copy and dropped the choice without a word.
- **Why:** Finding duplicates was treated as a storage matter, and it decides about privacy too.
- **Do this:** For each privacy or permission flag, define what happens when copies meet, and test it. Tell the person what changed.

<a id="l-28"></a>

### L-28 · Build the protection before the ability

- **From:** T10 · [#244](https://github.com/WB-DevWorld/POII/pull/244), [#246](https://github.com/WB-DevWorld/POII/pull/246)
- **What happened:** "Never send" for chats was finished one step before any chat could be answered.
- **Why:** The other order leaves a gap that is live for as long as the second step takes.
- **Do this:** Order the work so that each dangerous ability arrives with its guard already in place. This one went well.

<a id="l-29"></a>

### L-29 · Give each page a budget from the first day

- **From:** T15 · [#379](https://github.com/WB-DevWorld/POII/pull/379), [#382](https://github.com/WB-DevWorld/POII/pull/382), [#395](https://github.com/WB-DevWorld/POII/pull/395)
- **What happened:** Pages asked the API once per row. Search could make about 150 calls. Fixing it touched almost every page, days before launch.
- **Why:** With little test data it felt fast, and each call looked reasonable alone.
- **Do this:** Decide the most calls, rounds and kilobytes a page may use. Count them in CI with few rows and with ten times as many.

<a id="l-30"></a>

### L-30 · One combined answer can be too big instead

- **From:** T15 · [#413](https://github.com/WB-DevWorld/POII/pull/413)
- **What happened:** After pages were moved to combined calls, one view sent the same text twice and passed 150 KB.
- **Why:** The combined call reused whole objects.
- **Do this:** Send only what the page shows, let the caller leave parts out, and cap every list. Budget size together with the number of calls.

<a id="l-31"></a>

### L-31 · Plan for the answer that never arrives

- **From:** T9, T10 · [#275](https://github.com/WB-DevWorld/POII/pull/275), [#405](https://github.com/WB-DevWorld/POII/pull/405)
- **What happened:** Pressing Send twice could run twice. A mark that was saved, but whose answer was lost, was saved again. A retry could also return a record that had since been deleted.
- **Why:** The key against repeats was stored at the end, or was not sent by every form.
- **Do this:** Claim the key before doing the work, send one from every form that creates something, and test three cases: two at once, answer lost, result since deleted.

<a id="l-32"></a>

### L-32 · One rule decides a status, everywhere

- **From:** T7 · [#101](https://github.com/WB-DevWorld/POII/pull/101)
- **What happened:** A decision was shown as replaced in one list and as current in another, because a proposed replacement already counted in one of them.
- **Why:** Two places worked the status out for themselves.
- **Do this:** Compute each derived status in one place and return it. Give the waiting state its own word.

<a id="l-33"></a>

### L-33 · Generated files need a check that they are current

- **From:** T5 · [#92](https://github.com/WB-DevWorld/POII/pull/92)
- **What happened:** Four migrations were written by hand without their snapshots. The next generated one would have created ten tables again.
- **Why:** Nothing failed at run time, so the drift stayed hidden for weeks.
- **Do this:** In CI, run the generator and fail if it wants to change anything.

<a id="l-34"></a>

### L-34 · Measure at the size you promise

- **From:** T11 · [#226](https://github.com/WB-DevWorld/POII/pull/226), [#249](https://github.com/WB-DevWorld/POII/pull/249), [#250](https://github.com/WB-DevWorld/POII/pull/250)
- **What happened:** Search met its target at 100 MB and missed it at 1 GB.
- **Why:** Speed at one size says little about another.
- **Do this:** Build a generator of made-up data early, keep it repeatable from a seed, and measure at the promised size before writing the promise down.

<a id="l-35"></a>

### L-35 · Say when a list was cut

- **From:** T11, T15 · [#250](https://github.com/WB-DevWorld/POII/pull/250), [#256](https://github.com/WB-DevWorld/POII/pull/256)
- **What happened:** Search ranks at most 5,000 passages, and lists stop at 100.
- **Why:** A list that looks complete and is not leads to wrong decisions.
- **Do this:** Cap every list, and always say so on the page and in the API answer, with a way to narrow it.

<a id="l-36"></a>

### L-36 · Old addresses take a different path

- **From:** T15 · [#394](https://github.com/WB-DevWorld/POII/pull/394)
- **What happened:** After signing in through an old address, part of the menu was missing. The redirecting pages had stopped loading the shared frame.
- **Why:** Redirects were seen as empty pages, and the browser kept the frame from before.
- **Do this:** Put old addresses in the same tests as real pages, including straight after sign-in.

## Integrations and choices

<a id="l-37"></a>

### L-37 · A mock proves your half only

- **From:** T13, T14, T17
- **What happened:** More than fifty tests passed against a mocked AccessLobby. The first real environment found two faults within a day.
- **Why:** The mock is built from the same understanding as the code, and it skips deployment entirely.
- **Do this:** Get one real call through staging before building the rest. Until then write "tested against a mock" everywhere, including on the feature's own page.

<a id="l-38"></a>

### L-38 · Pin the contract, and expect it to move

- **From:** T13 · [#47](https://github.com/WB-DevWorld/POII/pull/47), [#298](https://github.com/WB-DevWorld/POII/pull/298), [#316](https://github.com/WB-DevWorld/POII/pull/316), [#372](https://github.com/WB-DevWorld/POII/pull/372)
- **What happened:** The adapter was finished in October. In December the provider's contract had changed, and much of it was done again.
- **Why:** It was built long before it was needed, against a provisional contract.
- **Do this:** Note the contract's version in the decision record. Build close to when it is needed, and ask the other team what is about to change.

<a id="l-39"></a>

### L-39 · Choose the library before writing your own

- **From:** T3 · [#32](https://github.com/WB-DevWorld/POII/pull/32)
- **What happened:** A home-made sign-in was replaced by a library before it was merged.
- **Why:** Writing it felt quicker than comparing libraries.
- **Do this:** For sign-in, sessions, cryptography and payments, begin with a short written comparison of libraries. Keep the library behind your own interface.

## Screens

<a id="l-40"></a>

### L-40 · Show a clickable prototype before building the screens

- **From:** T7, T12
- **What happened:** About a week of screens was built before a clickable prototype showed what the whole should be. Most were redrawn.
- **Why:** Sketches of single screens showed what each does. They did not show how the whole feels or what it is for.
- **Do this:** Agree on a clickable prototype of the main journey, on phone and desktop, before building pages. Try it on one newcomer.

<a id="l-41"></a>

### L-41 · Compare pictures, not descriptions

- **From:** T12 · [#365](https://github.com/WB-DevWorld/POII/pull/365)
- **What happened:** Staging "did not look like the prototype". Rendering both at three sizes showed what differed, and that twelve finished changes were only waiting to be merged.
- **Why:** Reading code cannot tell you what a page looks like.
- **Do this:** Render the target and the build side by side at fixed sizes, and list the gaps. First check whether the missing part is built and unmerged.

<a id="l-42"></a>

### L-42 · Words for people, codes for programs

- **From:** T7, T12 · [#108](https://github.com/WB-DevWorld/POII/pull/108), [#320](https://github.com/WB-DevWorld/POII/pull/320), [#400](https://github.com/WB-DevWorld/POII/pull/400)
- **What happened:** Screens led with codes and ids. Weeks later one page still told every reader to change a setting by its internal name.
- **Why:** Whoever builds a screen already knows the codes.
- **Do this:** Lead with what was said. Put ids and setting names under "Technical details". Test that the main text has none.

<a id="l-43"></a>

### L-43 · Never claim an outcome you do not know

- **From:** T9 · [#408](https://github.com/WB-DevWorld/POII/pull/408)
- **What happened:** When no answer came, the page said "Not sent". The save may well have worked.
- **Why:** Two states were offered for a situation that has three.
- **Do this:** Use three states: saved, not saved, and not confirmed. For the third, say what the person can safely do.

<a id="l-44"></a>

### L-44 · Automated accessibility checks are the start

- **From:** T11 · [#224](https://github.com/WB-DevWorld/POII/pull/224), [#243](https://github.com/WB-DevWorld/POII/pull/243), [#272](https://github.com/WB-DevWorld/POII/pull/272)
- **What happened:** With every page passing the automated check, the journey still had faults by keyboard: focus under a sheet, single-key shortcuts that could not be turned off, text cut at double size.
- **Why:** A scanner reads the page as it stands. It does not try to do anything.
- **Do this:** Do the whole journey with the keyboard only, at 200% text and on a small phone, and have a person use a screen reader. POII has not done the last one.

<a id="l-45"></a>

### L-45 · The order of style sheets can change behind your back

- **From:** T12 · [#381](https://github.com/WB-DevWorld/POII/pull/381), [#384](https://github.com/WB-DevWorld/POII/pull/384)
- **What happened:** One page imported a component in a new way, and rules changed order on every page. One test out of hundreds noticed, before the merge.
- **Why:** The bundler orders the CSS of the whole app from its imports, and rules of equal weight depend on that order.
- **Do this:** Avoid overrides that rely on order, or use cascade layers. If you cannot, test the order in the real build.

## Tests

<a id="l-46"></a>

### L-46 · Check the tests themselves

- **From:** T11 · [#258](https://github.com/WB-DevWorld/POII/pull/258), [#83](https://github.com/WB-DevWorld/POII/pull/83)
- **What happened:** The API's tests had never been type-checked and held 78 type errors. Four acceptance claims had no direct test.
- **Why:** The runner strips types without checking them, and a green suite looks complete.
- **Do this:** Type-check tests like other code. Map each acceptance claim to a named test and look for the gaps.

<a id="l-47"></a>

### L-47 · Test values must not be able to appear by chance

- **From:** T4 · [#155](https://github.com/WB-DevWorld/POII/pull/155), [#295](https://github.com/WB-DevWorld/POII/pull/295), [#333](https://github.com/WB-DevWorld/POII/pull/333)
- **What happened:** A test looked for leaked secrets by a short marker that random ids can also contain. It failed now and then, though nothing had leaked. It had to be fixed three times.
- **Why:** The markers were digits or hexadecimal letters.
- **Do this:** Use markers that generated ids cannot contain. When you fix one, search for the same pattern everywhere.

<a id="l-48"></a>

### L-48 · Shared test data leaks between tests

- **From:** T11, T15 · [#229](https://github.com/WB-DevWorld/POII/pull/229), [#232](https://github.com/WB-DevWorld/POII/pull/232), [#292](https://github.com/WB-DevWorld/POII/pull/292), [#341](https://github.com/WB-DevWorld/POII/pull/341)
- **What happened:** Tests failed depending on which ran first: a per-person limit was used up, a second page of results began, a second run met the first one's data.
- **Why:** The whole browser suite runs as one person on one database.
- **Do this:** Give each file its own workspace, or search for the test's own item rather than expecting it on the first page. Use a fresh database for local runs.

<a id="l-49"></a>

### L-49 · An early failure hides later suites

- **From:** T15 · [#394](https://github.com/WB-DevWorld/POII/pull/394), [#395](https://github.com/WB-DevWorld/POII/pull/395)
- **What happened:** The sign-in suite runs only after the main one. A real sign-in fault stayed hidden behind an unrelated failure.
- **Why:** Steps in one job stop at the first that fails.
- **Do this:** Run suites as separate jobs. After fixing one failure, assume that nothing after it has been tested.

<a id="l-60"></a>

### L-60 · A test that passes the second time has still found something

- **From:** T9, T12 · [#432](https://github.com/WB-DevWorld/POII/pull/432), [#444](https://github.com/WB-DevWorld/POII/pull/444)
- **What happened:** A layout test failed once and passed on the same commit. Two late fonts could move a line, and that was fixed in the page. Another test failed once because its two sends fell on either side of a ten-minute mark. A person could have got two records the same way.
- **Why:** Rare timing in a test is ordinary timing for enough people.
- **Do this:** Before pressing "run again", write down what failed and when. Repeat it on purpose with that timing. Fix the cause and leave the limit as it is.

## Working together

<a id="l-50"></a>

### L-50 · A handover is done when the other side says so

- **From:** T12 · 7 to 12 December
- **What happened:** Five days passed with no merge. The next instructions had been written and never delivered.
- **Why:** The writer saw a finished document, and the builder saw nothing.
- **Do this:** Ask for a short confirmation, and look for the first commit within a day. Prefer a queue in the repository to text that a person must carry.

<a id="l-51"></a>

### L-51 · Divide the work before starting it in parallel

- **From:** T12, T17 · [#308](https://github.com/WB-DevWorld/POII/pull/308), [#312](https://github.com/WB-DevWorld/POII/pull/312), [#314](https://github.com/WB-DevWorld/POII/pull/314)
- **What happened:** The same pages were built twice, and two pull requests were closed. Later two threads began the same tests.
- **Why:** Both had read the same plan and taken the next item.
- **Do this:** Name an owner per item in one visible list before starting. Check open branches as well as `main`.

<a id="l-52"></a>

### L-52 · One file that everyone edits becomes the bottleneck

- **From:** T2, T18 · [#398](https://github.com/WB-DevWorld/POII/pull/398), [#400](https://github.com/WB-DevWorld/POII/pull/400), [#401](https://github.com/WB-DevWorld/POII/pull/401)
- **What happened:** Three independent changes conflicted only because each added an entry at the top of the ledger. That file is now 1,300 lines.
- **Why:** It was made for one writer.
- **Do this:** Use one small file per entry, or give the file a single writer. The same goes for one large contract file.

<a id="l-53"></a>

### L-53 · Check the machine before giving it the work

- **From:** T18
- **What happened:** The computer picked for merging had no copy of the code and no bot identity.
- **Why:** It was the default, and nobody had looked.
- **Do this:** Begin with a check of access, identity and tools that takes a minute and prints a clear result. Note where the working set-up is.

<a id="l-54"></a>

### L-54 · Look at the source before you report

- **From:** T14, T18
- **What happened:** The owner was told that fixes were waiting when they had already been merged.
- **Why:** The answer came from an earlier message, not from GitHub.
- **Do this:** Read the live state in the same minute, and say when you read it. Use exact words: built, merged, on staging, tested.

<a id="l-55"></a>

### L-55 · Building in parallel moves the queue to merging

- **From:** T17, T18
- **What happened:** Nine features were built in one evening. Each merge takes about 45 minutes, and most of them need an update and an approval in between.
- **Why:** Building scales with more workers. Merging, review and the owner's attention do not.
- **Do this:** Limit the work in progress to what can be merged. Near a launch, finish what is open before starting what is new.

<a id="l-56"></a>

### L-56 · Deploy to production early, with nothing in it

- **From:** T18
- **What happened:** Three days before launch, production had never been set up. Its workflow has been merged since 25 November and has never deployed.
- **Why:** It needed the owner, and staging felt close enough.
- **Do this:** Put an empty version on the real production path in the first weeks. Everything found there is found calmly.

<a id="l-57"></a>

### L-57 · Secrets leak at the edges

- **From:** T1, T17 · [#27](https://github.com/WB-DevWorld/POII/pull/27), [#414](https://github.com/WB-DevWorld/POII/pull/414)
- **What happened:** A password inside a database address and a realistic placeholder in a test both set off the secret scanner. Working copies outside the repository can hold real ones.
- **Why:** Scanners look for shapes, and cannot tell real from invented. Nobody scans temporary folders.
- **Do this:** Make test values look fake. Keep passwords out of addresses. Never put a token in a file for convenience, and replace one that was.

<a id="l-61"></a>

### L-61 · Work on one computer does not exist for anyone else

- **From:** T12, T17 · [land branches](https://github.com/WB-DevWorld/POII/branches/all?query=land%2F)
- **What happened:** Four features were reported as unfinished, one of them as not started. They had been built a week before, on 42 branches that had never left one computer. New work on them was about to begin.
- **Why:** The status was read from `main` and GitHub, and nothing there pointed to the branches.
- **Do this:** Push every branch the day it is made, even unfinished, and name it in the list of work. Before saying "not started", ask who might have begun.

<a id="l-62"></a>

### L-62 · One place that can do a step is one place where work stops

- **From:** T18 · [#444](https://github.com/WB-DevWorld/POII/pull/444)
- **What happened:** On 25 December finished work could not be merged for a day, because one step depended on one place. [#444](https://github.com/WB-DevWorld/POII/pull/444) had passed every check and waited.
- **Why:** The step was set up once, where the work began.
- **Do this:** For each step that finished work must pass, ask what happens when the usual place is away. Prepare a second one with the same rules, and try it before you need it.

<a id="l-64"></a>

### L-64 · Silence is not agreement

- **From:** T18 · [issue 434](https://github.com/WB-DevWorld/POII/issues/434)
- **What happened:** All teams were asked to review a proposal. Three voices answered, each with a real case. Nobody answered the draft that followed. The result names who was not heard and claims no more than that.
- **Why:** Everyone was busy with a launch, and a question to everybody belongs to nobody.
- **Do this:** Ask each team by name for one thing. Record who agreed, who refused and who was not heard. Do not start such a round just before a launch.
