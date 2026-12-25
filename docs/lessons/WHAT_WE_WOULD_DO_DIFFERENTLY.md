# What we would do differently

If we started again tomorrow. Each entry answers the same five questions. The second answer rests on facts in the [history](PROJECT_HISTORY.md); the third and fourth are our recommendations and expectations. "Now" means before or during launch. Whether and when anything is done is the owner's decision, through [BUILD-BASELINE.md](../../BUILD-BASELINE.md).

| | Change | Area | When |
| --- | --- | --- | --- |
| [D-01](#d-01) | Production first, not last | Planning | Now |
| [D-02](#d-02) | Prototype and one newcomer before building screens | Planning | Now |
| [D-03](#d-03) | A smaller first release | Prioritisation | Now |
| [D-04](#d-04) | A limit on unmerged work | Collaboration | Now |
| [D-05](#d-05) | CI under 15 minutes | Workflow | Later |
| [D-06](#d-06) | The approval rule as a check from the first day | Security | Done |
| [D-07](#d-07) | One approval step, not two | Collaboration | Later |
| [D-08](#d-08) | Settings checked from code to server | Operations | Now and later |
| [D-09](#d-09) | An owner for staging, and an outage drill | Operations | Now |
| [D-10](#d-10) | Real services early | API and integrations | Now |
| [D-11](#d-11) | Budgets for calls and size from the first page | Performance | Now and later |
| [D-12](#d-12) | One combined answer per page | API and integrations | Done |
| [D-13](#d-13) | Smaller files and pages | Code organisation | Later |
| [D-14](#d-14) | One design language from the start | Component design | Later |
| [D-15](#d-15) | Library first for solved problems | Technology | Done |
| [D-16](#d-16) | Tests that do not depend on each other | Testing | Later |
| [D-17](#d-17) | Test failure in the middle, not only before and after | Testing | Now and later |
| [D-18](#d-18) | Documents that say what is true today | Documentation | Now and later |
| [D-19](#d-19) | Work handed over through the repository | Collaboration | Now |
| [D-20](#d-20) | A named calendar for shared servers | Collaboration | Now |

## What we would keep

- **The record model.** Who said it, who approved it, and what replaced it are separate facts. It has held since the first week ([ADR-0005](../adr/0005-record-model-attribution-approval-and-time.md)).
- **AI that is optional, previewed and capped.** Everything works with AI off ([ADR-0007](../adr/0007-ai-execution-port-disclosure-and-caps.md)).
- **Deploying by digest**, with a manifest for each deploy.
- **Jobs in PostgreSQL.** No extra service to run ([ADR-0017](../adr/0017-background-jobs-and-resumable-uploads.md)).
- **Decision records written before the code**, for every large area.
- **Saying what was not tested.** Mocked work is called mocked. This made most of this review possible.

<a id="d-01"></a>

## D-01 · Production first, not last

1. **What would have been better:** An empty but real production deployment in the first weeks, kept up to date like staging.
2. **Why the original was less effective:** Production was left until everything else was ready. Three days before launch it did not exist, and its workflow, merged on 25 November, had never deployed.
3. **The improved approach:** Treat "production serves a page, has a backup and has been restored once" as the first milestone, before features.
4. **What it brings:** First-run problems appear while nobody depends on it. Launch becomes a normal merge.
5. **Now or later:** **Now.** It is the largest risk to the launch. It needs the owner.

Lesson: [L-56](LESSONS_LEARNED.md#l-56)

<a id="d-02"></a>

## D-02 · Prototype and one newcomer before building screens

1. **What would have been better:** Agree on a clickable prototype of the main journey, and watch one person use it.
2. **Why the original was less effective:** The first reading screens were built from sketches in about a week. The prototype came as they were finished, and led to a second build of most pages. The first-use test, with its kit ready since 6 December, has still not been run.
3. **The improved approach:** Prototype, one newcomer, then build. Repeat for each large area.
4. **What it brings:** One build in place of two, and proof that a stranger understands the product.
5. **Now or later:** **Now** for the first-use test. The rest applies to the next large area.

Lesson: [L-40](LESSONS_LEARNED.md#l-40)

<a id="d-03"></a>

## D-03 · A smaller first release

1. **What would have been better:** Launch the core record, reading, search and backups first, and add the rest one at a time.
2. **Why the original was less effective:** Release one was widened on 30 November, again on 6 December, and nine optional features were started on 23 December, three days before launch.
3. **The improved approach:** Fix the scope with a date. New ideas go to a list for the next release. The owner can still change it, seeing what moves out.
4. **What it brings:** Earlier feedback, a shorter merge queue and fewer untested combinations.
5. **Now or later:** **Now:** keep the nine features out of the launch unless the owner says otherwise.

Lesson: [L-55](LESSONS_LEARNED.md#l-55)

<a id="d-04"></a>

## D-04 · A limit on unmerged work

1. **What would have been better:** No more than a handful of open pull requests at a time.
2. **Why the original was less effective:** Thirty were open on 23 December. Each merge takes about 45 minutes and makes some of the others out of date, so several need an update and a fresh approval.
3. **The improved approach:** Finish, approve and merge before starting the next. Put a number on it, such as five.
4. **What it brings:** Fewer conflicts and approvals, and `main` shows the real state of the product.
5. **Now or later:** **Now.** Merge the launch changes, then the rest one by one.

Lesson: [L-55](LESSONS_LEARNED.md#l-55)

<a id="d-05"></a>

## D-05 · CI under 15 minutes

1. **What would have been better:** Split checks into parallel jobs, and run only what a change can affect on ordinary pull requests.
2. **Why the original was less effective:** Everything runs in one job that grew to about 40 minutes. It sets the pace of every merge, and one early failure hides the rest.
3. **The improved approach:** Separate jobs for API tests, browser tests in several parts, sign-in tests and images. Keep the full run on `main`.
4. **What it brings:** Three or four times as many merges a day, and all failures seen at once. This is an estimate from the current times, not a measurement.
5. **Now or later:** **Later**, first thing after launch. Changing the release workflow in the last days adds risk.

Lesson: [L-08](LESSONS_LEARNED.md#l-08)

<a id="d-06"></a>

## D-06 · The approval rule as a check from the first day

1. **What would have been better:** The owner's review required by the system before any gated merge.
2. **Why the original was less effective:** A written rule was bypassed in good faith on the first gated change. The classifier then needed several rounds of repair.
3. **The improved approach:** Set up the bot identity, the required check and the coverage check before the first feature.
4. **What it brings:** No retroactive approvals, and a record that can be trusted from the start.
5. **Now or later:** **Done** ([#35](https://github.com/WB-DevWorld/POII/pull/35), [#29](https://github.com/WB-DevWorld/POII/pull/29)). Other projects should copy it at the start.

Lesson: [L-01](LESSONS_LEARNED.md#l-01)

<a id="d-07"></a>

## D-07 · One approval step, not two

1. **What would have been better:** Only the GitHub review counts, with direct links.
2. **Why the original was less effective:** The owner had to type a phrase in chat and also approve on GitHub. Each alone looked like enough, so work waited and the owner was asked again.
3. **The improved approach:** Keep the review as the approval, and have the agent copy it into the ledger. The owner would need to decide this.
4. **What it brings:** Less waiting, and no doubt about what is approved.
5. **Now or later:** **Later**, as a small change to the release policy.

Lesson: [L-14](LESSONS_LEARNED.md#l-14)

<a id="d-08"></a>

## D-08 · Settings checked from code to server

1. **What would have been better:** One check that compares what the code reads with what the deploy file passes.
2. **Why the original was less effective:** Each setting was added to the deploy file by hand. AccessLobby's six were forgotten, and the check that now covers them is itself a list kept by hand.
3. **The improved approach:** List every setting once, as required or optional. Generate the check, the example file and the health page from that list.
4. **What it brings:** A forgotten setting fails in CI. A wrong optional one switches off one feature.
5. **Now or later:** **Later** for the single list. **Now** for the rule that optional features never stop the start: AccessLobby has it ([#383](https://github.com/WB-DevWorld/POII/pull/383)), and each new feature should show it before it is switched on.

Lesson: [L-16](LESSONS_LEARNED.md#l-16)

<a id="d-09"></a>

## D-09 · An owner for staging, and an outage drill

1. **What would have been better:** A named owner for a red staging, and a written way to publish a repair.
2. **Why the original was less effective:** The API was down for about four days. The log was out of reach, the repair waited for approval, and then the image scan blocked it.
3. **The improved approach:** Stop other merges, name an owner, and practise the path once: alert, reading the log, urgent approval, publishing past an unrelated scan failure.
4. **What it brings:** Hours rather than days. In production, days without the API would mean days without backups.
5. **Now or later:** **Now**, before production exists. At least confirm that the alert reaches a person.

Lesson: [L-19](LESSONS_LEARNED.md#l-19)

<a id="d-10"></a>

## D-10 · Real services early

1. **What would have been better:** One real call for each integration in the week its adapter is written.
2. **Why the original was less effective:** AccessLobby was tested only against a mock from October until 17 December. OpenAI has never been called for real. Two of the new features know only simulated services.
3. **The improved approach:** A staging account and one scripted real call are part of finishing an adapter.
4. **What it brings:** Faults in set-up and contract appear while the code is fresh.
5. **Now or later:** **Now** for OpenAI. For the new features, before each is switched on.

Lesson: [L-37](LESSONS_LEARNED.md#l-37)

<a id="d-11"></a>

## D-11 · Budgets for calls and size from the first page

1. **What would have been better:** A limit on calls and kilobytes per page, checked in CI.
2. **Why the original was less effective:** JavaScript size was checked from 3 December, calls and JSON were not. By 14 December one page could make about 150 calls, and nearly every page had to be changed.
3. **The improved approach:** Agree the limits with the first page. Test each page with few rows and with ten times as many.
4. **What it brings:** No large correction before launch, and pages that stay fast as data grows.
5. **Now or later:** **Done** on 24 December: CI holds the budgets ([#419](https://github.com/WB-DevWorld/POII/pull/419)). **Later:** the test with more data.

Lesson: [L-29](LESSONS_LEARNED.md#l-29)

<a id="d-12"></a>

## D-12 · One combined answer per page

1. **What would have been better:** Design the page's data first, then the endpoint.
2. **Why the original was less effective:** General endpoints were built first and pages put them together, which led to one call per row.
3. **The improved approach:** For each page, write what it shows and offer that in one or two calls, with batched queries.
4. **What it brings:** Fewer round trips, which matters most on a phone.
5. **Now or later:** **Done** for the current pages ([#379](https://github.com/WB-DevWorld/POII/pull/379), [#382](https://github.com/WB-DevWorld/POII/pull/382), [#395](https://github.com/WB-DevWorld/POII/pull/395)). Keep it as a rule for new ones.

Lesson: [L-30](LESSONS_LEARNED.md#l-30)

<a id="d-13"></a>

## D-13 · Smaller files and pages

1. **What would have been better:** Split large files by what they do before they pass a few hundred lines.
2. **Why the original was less effective:** The reading page has 1,585 lines and the AI execution file 1,097. The ledger has 1,307. Large shared files are where parallel branches collide, and the contract file already did in October.
3. **The improved approach:** One file per resource in the contract and in the API document, page sections as components, one file per ledger entry.
4. **What it brings:** Fewer conflicts and easier review.
5. **Now or later:** **Later.** Start with whichever file next causes a conflict.

Lesson: [L-52](LESSONS_LEARNED.md#l-52)

<a id="d-14"></a>

## D-14 · One design language from the start

1. **What would have been better:** Colours, type and shared parts decided before the first page.
2. **Why the original was less effective:** Tokens and shared parts were redone in December for the New look, and page styles depended on the order in which the bundler placed them.
3. **The improved approach:** Tokens, a small set of parts and cascade layers first. Pages use them and add little of their own.
4. **What it brings:** A new look changes tokens and parts, not every page.
5. **Now or later:** **Later** for cascade layers. [#384](https://github.com/WB-DevWorld/POII/pull/384) guards the order today.

Lesson: [L-45](LESSONS_LEARNED.md#l-45)

<a id="d-15"></a>

## D-15 · Library first for solved problems

1. **What would have been better:** Compare libraries before writing sign-in.
2. **Why the original was less effective:** A home-made version was written and then replaced before it was merged.
3. **The improved approach:** A one-page comparison for sign-in, cryptography, payments and uploads.
4. **What it brings:** Less code to own in the places where mistakes cost most.
5. **Now or later:** **Done** here. A rule for the next project.

Lesson: [L-39](LESSONS_LEARNED.md#l-39)

<a id="d-16"></a>

## D-16 · Tests that do not depend on each other

1. **What would have been better:** Every test file with its own workspace and person.
2. **Why the original was less effective:** The whole browser suite shares one person and one database. Limits, page two of a list and leftovers made tests fail by order and by timing.
3. **The improved approach:** Create a workspace per file through the API. This also allows them to run in parallel.
4. **What it brings:** Fewer false alarms and a shorter run.
5. **Now or later:** **Later**, together with splitting CI.

Lesson: [L-48](LESSONS_LEARNED.md#l-48)

<a id="d-17"></a>

## D-17 · Test failure in the middle, not only before and after

1. **What would have been better:** For each action that saves: answer lost, two at once, result since deleted.
2. **Why the original was less effective:** The double save was found by an audit on 23 December, after months of green tests.
3. **The improved approach:** A shared helper that drops the answer after the server has stored it, used by every form.
4. **What it brings:** People can press again without fear.
5. **Now or later:** **Done** on 24 December ([#405](https://github.com/WB-DevWorld/POII/pull/405), [#408](https://github.com/WB-DevWorld/POII/pull/408)), apart from one rare case ([#444](https://github.com/WB-DevWorld/POII/pull/444)). **Later:** the helper for all forms.

Lesson: [L-31](LESSONS_LEARNED.md#l-31)

<a id="d-18"></a>

## D-18 · Documents that say what is true today

1. **What would have been better:** Short current documents, and history kept apart.
2. **Why the original was less effective:** Facts are recorded with great care, but in very long files. Many decision records still say "proposed" for things that have been in use for weeks, and the live facts stopped at 15 December until 24 December.
3. **The improved approach:** One short current page per subject. Update a decision's status in the change that builds it. Let the deploy record write itself.
4. **What it brings:** A newcomer finds the truth in minutes.
5. **Now or later:** **Later** for the restructuring. **Now** for the wrong statuses, as one small change.

Lesson: [L-54](LESSONS_LEARNED.md#l-54)

<a id="d-19"></a>

## D-19 · Work handed over through the repository

1. **What would have been better:** A visible queue with an owner for each item.
2. **Why the original was less effective:** Instructions were written for a person to carry to the builder. One set never arrived and five days went by. Two items were built twice.
3. **The improved approach:** One issue per item, claimed before starting, closed by the pull request that finishes it.
4. **What it brings:** No lost instructions and no double work.
5. **Now or later:** **Now** for the open items after launch.

Lesson: [L-50](LESSONS_LEARNED.md#l-50)

<a id="d-20"></a>

## D-20 · A named calendar for shared servers

1. **What would have been better:** One place where every team announces changes to a shared server.
2. **Why the original was less effective:** That POII shares its deploy server with other teams became important on the evening another team was updating production.
3. **The improved approach:** A shared page with owner, start, expected end and "finished", read before each deploy.
4. **What it brings:** No deploy lands in the middle of someone else's change.
5. **Now or later:** **Now.** Maintenance of that server is proposed for 24 December.

Lesson: [L-23](LESSONS_LEARNED.md#l-23)
