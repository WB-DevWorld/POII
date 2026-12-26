# Lessons from the other teams

The owner's other projects write down what they learn too. On 2026-12-25 the owner asked that no team learns alone: read the others, tell them what is new, and take over what helps. This page says where they write, what several teams found separately, and what POII takes from them.

The noticeboard for all teams is [issue 446](https://github.com/WB-DevWorld/POII/issues/446).

## Where they write

| Team | Lessons |
| --- | --- |
| AccessLobby | [lessons](https://github.com/WB-DevWorld/AccessLobby/blob/main/docs/handoff/LESSONS_LEARNED.md) |
| CETECH shop (storefront) | [lessons](https://github.com/WB-DevWorld/Complicated-Storefront/blob/main/LESSONS_LEARNED.md), [what eight teams sent it](https://github.com/WB-DevWorld/Complicated-Storefront/blob/main/docs/lessons/README.md) |
| Delivery Engine | [lessons, on its working branch](https://github.com/WB-DevWorld/cetech-woocommerce-delivery-engine/blob/batch/m3-m8-2026-11/LESSONS_LEARNED.md) |
| DonLoft | [lessons](https://github.com/WB-DevWorld/DonLoft/blob/main/docs/knowledge/LESSONS_LEARNED.md) |
| ERPNext, PIM and Bridge | [lessons](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/main/docs/knowledge/LESSONS_LEARNED.md) |
| Matlao | [lessons](https://github.com/WB-DevWorld/ContentDomains/blob/main/docs/retrospective/LESSONS_LEARNED.md), [lessons between apps](https://github.com/WB-DevWorld/ContentDomains/blob/main/docs/quality/CROSS-APP-LEARNING.md) |
| Medusa | [lessons](https://github.com/WB-DevWorld/CETECH_Medusa/blob/main/docs/knowledge/LESSONS_LEARNED.md) |
| Tool Tracker | [lessons](https://github.com/WB-DevWorld/Tool-Tracker/blob/main/docs/knowledge/LESSONS_LEARNED.md) |

## What several teams learned separately

**Fact**, read in the lists above on 2026-12-25. These lessons were paid for more than once.

| Lesson | Written down by |
| --- | --- |
| A restore brings back what people had deleted or withdrawn | DonLoft 26, AccessLobby 66, POII [L-58](LESSONS_LEARNED.md#l-58) |
| Work stops when it depends on one place | Matlao L-27, Tool Tracker L-035, POII [L-62](LESSONS_LEARNED.md#l-62) |
| Work that is on one computer only does not exist for the others | ERPNext L-53, POII [L-61](LESSONS_LEARNED.md#l-61) |
| A stand-in proves only what you already believe | ERPNext L-11, Tool Tracker L-020, DonLoft 13, Delivery Engine 41, the storefront, POII [L-37](LESSONS_LEARNED.md#l-37) |
| A merge made by the workflow's own token starts nothing | ERPNext L-04, POII [L-06](LESSONS_LEARNED.md#l-06) |
| A check protects nothing until it runs and is required | Matlao L-26, Medusa LL-025, Tool Tracker L-032, POII [L-01](LESSONS_LEARNED.md#l-01) |
| A file that everybody edits is where parallel work collides | ERPNext L-42, DonLoft 20, Delivery Engine 20, Tool Tracker L-074, the storefront, POII [L-52](LESSONS_LEARNED.md#l-52) |

## What POII takes over

**Recommendation.** None of this is planned or decided: it is in [RECOMMENDATIONS.md](RECOMMENDATIONS.md) for the owner to choose from.

| From | What they found | At POII | Taken as |
| --- | --- | --- | --- |
| DonLoft 28 | Journeys had passed in Chromium for days. WebKit, the engine of Safari, found two faults with offline copies and downloads | POII works offline too, and its browser tests run in Chromium only | [R-16](RECOMMENDATIONS.md) |
| DonLoft 27 | Many people at once found a deadlock that size tests had not | POII is measured with much data, not with many people at once | [R-17](RECOMMENDATIONS.md) |
| AccessLobby E and 21 | Losing one part was fine. After everything had been off, nothing became healthy, because two parts waited for each other | A step for the first production set-up | [R-18](RECOMMENDATIONS.md) |
| AccessLobby 69 | All checks were green while a wrong message stood on the screenshot | We compare pictures with the design ([L-41](LESSONS_LEARNED.md#l-41)). New: also open them when every check is green | A habit, no task |
| DonLoft 38, the storefront, AccessLobby, Tool Tracker | A one-time migration job that fails leaves the app off: the old containers are already gone, until the previous version is put back. With Prisma, the old version may then refuse to start as well | Rehearsed, and part of how a release is prepared. POII does not use Prisma | [L-65](LESSONS_LEARNED.md#l-65), [R-19](RECOMMENDATIONS.md) |
| Delivery Engine 74 | Ghana is on UTC, which hides faults with days | No POII test sets another time zone | [R-20](RECOMMENDATIONS.md) |
| DonLoft 50 to 53 ([issue 446](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8101450100)) | A started sign-in was forgotten before the link in AccessLobby's email ran out. A slow new person came back to an error | A started sign-in is to be kept longer than that link works | A change for the owner's review |
| Matlao XL-009 to XL-024 | Sixteen lessons on pages that are easy to use | [Compared one by one](#matlaos-ease-of-use-lessons) | See there |

### Looked at, nothing to change

**Fact**, read in the code on `main` `5f56648` on 2026-12-25.

| From | At POII |
| --- | --- |
| DonLoft 37, output through `tee` | Every check whose output goes through `tee` runs with `pipefail`. The one place without it only writes a list |
| Storefront, a "not found" kept by the CDN | `next.config.ts` sets `no-store` on every address except static files, and a test checks caching. The signed-in "not found" page itself was not tried |
| AccessLobby 71, IPv4 written as IPv6 in Node's block list | POII turns such an address into plain IPv4 before it looks |
| Tool Tracker L-028, a stand-in has no memory and no clock | Signing in right after signing out everywhere, and working past the time limit, are handled in the code. [#449](https://github.com/WB-DevWorld/POII/pull/449) adds tests against a mock. Not yet confirmed with the real AccessLobby on staging |
| Delivery Engine, `set -o pipefail` does not catch a failure inside `<( … )` | Two scripts use the form (read on 2026-12-26). In the migration check a pass also needs the tool's own "nothing to migrate" line. The other only lists files it unpacked a moment before |
| Tool Tracker, ERPNext, DonLoft on `docker buildx history` | No script, workflow or runbook of POII uses it |

### Matlao's ease-of-use lessons

Sent on 2026-12-23 ([issue 396](https://github.com/WB-DevWorld/POII/issues/396)). Compared with POII's rules, tests and records on 2026-12-25. No page was opened for it.

| Lessons | At POII |
| --- | --- |
| XL-013 one name for each thing | Had it: one list feeds every menu, and a test holds the words |
| XL-012 costs are never folded away | Had it for AI: the price stands in the preview, before anything is sent |
| XL-018 agreement belongs to one exact thing | Had it for AI: a preview is bound to its text, model and price, and an old one is refused |
| XL-022 and XL-024 review, and what is not proven | Had it: the owner reviews sensitive changes, and each check says verified, failed, unknown or not applicable |
| XL-009, 010, 011, 015, 017 one job, one decision, no dead ends | The New look aims at this. Not checked page by page |
| XL-014 someone's first day | Open: no newcomer has tried the New look yet ([EA-011](../quality/experience-audit.md)) |
| XL-016 every kind of person, with real amounts | In part: 15 screen sizes, and page weight with a large database. Not every role on every page |
| XL-021 keep the answer of people who said no | A rule for the first change of a default. None has come up in this review |
| XL-019 and XL-020 payments | Do not apply: POII takes no payments |
| XL-023 use judgement | Agreed |

## How this page is kept

At each three-day review:

1. Read what is new in the lists above since the last row below.
2. If a lesson fits POII, check it here first. Then add a row under "What POII takes over", or correct what we do.
3. If a POII lesson could save another team money, data or a day, say so on [issue 446](https://github.com/WB-DevWorld/POII/issues/446) or in that team's repository. Do that on the day it is learned, not at the review.
4. Never write here that POII, or another team, has a weakness that is still open ([L-63](LESSONS_LEARNED.md#l-63)).
5. What another team tells us directly is private until it says that it may be posted. Leave out where a system runs, how it is reached, its backups, plugins and versions ([the rule for all teams](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8103135591)).

| Date | Read | Taken |
| --- | --- | --- |
| 2026-12-25 | The headings of every list above. In full: a part of each list of AccessLobby, DonLoft, ERPNext, Matlao, Tool Tracker and the Delivery Engine | R-16 to R-18 |
| 2026-12-25, evening | The answers of all eight teams on issue 446, and DonLoft 36 to 49 | L-65, KI-32, R-19, R-20. Two topics are being compared separately |
| 2026-12-26 | The Delivery Engine's comment on issue 446 of that morning | Its lesson on `pipefail`, looked at above |
| 2026-12-26, evening | DonLoft's comment on issue 446 about its lessons 50 to 53 | The time limit of a started sign-in. The other three are for the next review |
| 2026-12-26, 21:05 UTC | The rule for all teams, and AccessLobby and Tool Tracker on a migration that fails, on issue 446 | The rule, in this page and in L-63. The migration lesson, in L-65 |
