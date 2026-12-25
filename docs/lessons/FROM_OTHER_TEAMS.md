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
| Work stops when it depends on one computer | Matlao L-27, Tool Tracker L-035, POII [L-62](LESSONS_LEARNED.md#l-62) |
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
| AccessLobby E and 21 | Losing one part was fine. After everything had been off, nothing became healthy, because two parts waited for each other | No runbook asks for it, and we found no record of a try | [R-18](RECOMMENDATIONS.md) |
| AccessLobby 69 | All checks were green while a wrong message stood on the screenshot | We compare pictures with the design ([L-41](LESSONS_LEARNED.md#l-41)). New: also open them when every check is green | A habit, no task |
| Matlao XL-009 to XL-024 | Sixteen lessons on pages that are easy to use, sent to POII on 2026-12-23 ([issue 396](https://github.com/WB-DevWorld/POII/issues/396)) | Nobody has compared them with POII's pages yet | To do at the next review |

## How this page is kept

At each three-day review:

1. Read what is new in the lists above since the last row below.
2. If a lesson fits POII, check it here first. Then add a row under "What POII takes over", or correct what we do.
3. If a POII lesson could save another team money, data or a day, say so on [issue 446](https://github.com/WB-DevWorld/POII/issues/446) or in that team's repository. Do that on the day it is learned, not at the review.
4. Never write here that POII, or another team, has a weakness that is still open ([L-63](LESSONS_LEARNED.md#l-63)).

| Date | Read | Taken |
| --- | --- | --- |
| 2026-12-25 | The headings of every list above. In full: a part of each list of AccessLobby, DonLoft, ERPNext, Matlao, Tool Tracker and the Delivery Engine | R-16 to R-18 |
