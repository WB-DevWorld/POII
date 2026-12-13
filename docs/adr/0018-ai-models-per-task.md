# ADR-0018 AI models per task: tiers, prices, prompt caching and reused results

Status: proposed (design only) · 2026-12-03 · Applies ADR-0015 §11 ("Models per task"), step 6 of its order, and extends ADR-0007. Gated: AI spend. It also decides information-policy questions (what providers cache, what POII keeps and deletes) and designs two tables, so the data-model class is touched on paper; nothing is built here. Step 7 (AI "find decisions" in the reading view, AI organising suggestions, the result cache, then Ask POII) builds on it. Points marked **default, owner to confirm** are built as written unless the owner changes them. Prices were read from the providers' official pages on 2026-12-03; the living table and its sources are in [docs/ai-models.md](../ai-models.md).

## Context

- **One AI task exists today:** finding candidate records (decisions, requirements, facts, questions) in a span of one source, through `POST /v1/ai/preview` and `POST /v1/ai/execute`; the reading view's "Find decisions with AI" uses it. Each provider has one model, from the settings `POII_AI_ANTHROPIC_MODEL` (default `claude-opus-5-5`) and `POII_AI_OPENAI_MODEL` (default `gpt-6.1-sol`) in `apps/api/src/config.ts`.
- **One price table:** `PRICES` in `apps/api/src/ai/pricing.ts`, input and output USD per million tokens and, where a provider charges more for long prompts, a second set of rates above a threshold. It has no cache prices and no version; its comment says the pages were read on 2026-10-10. A model without a price cannot be used, because the cap needs one (`apps/api/src/ai/factory.ts`).
- **What reads it:** the preview's estimate, the reservation against the monthly and daily caps, the settlement from the provider's reported usage (`apps/api/src/ai/execution.ts`, `caps.ts`) and the list price in `GET /v1/ai/status`. The ledger is `ai_usage`: one row per call with the reserved and the actual cost in micro-USD, input and output tokens, model and outcome; it stores no prompt text and survives source deletion.
- **Caching today:** the Anthropic client asks for no caching and counts any cache tokens as ordinary input at the base price. The OpenAI client reads only `input_tokens` and `output_tokens`.
- **Measured:** the first real call (staging, 2026-11-25, `docs/compatibility-matrix.md`) used Opus 5.5: 1,494 input and 2,822 output tokens, USD 0.0624. No OpenAI call has run yet.
- **MindMesh** (ADR-0011) prices each route in its quote and leaves prompt caching out of contract v1.

What changed at the providers since 2026-10-10:

- Anthropic lists Claude Fable 5.2 (USD 8 in / 40 out) above Opus 5.5, Sonnet 5.5 and Haiku 5.5. It recommends Opus 5.5 for most work and Haiku 5.5 for "classification, extraction, and routing".
- OpenAI's models page now features GPT-6.2 Astra (8 / 40), GPT-6.2 Sol (2 / 10), GPT-6.1 Terra (1 / 5) and GPT-6 Luna (0.10 / 0.50). GPT-6.1 Sol is still priced and not deprecated.
- OpenAI caches by default on GPT-5.6 and later and now charges cache writes: 1.25× the input price for the default 30-minute lifetime. Its guide shows a first request of 12,000 tokens billed entirely as cache writes. POII's OpenAI client would count such tokens at the plain input price, a quarter below what OpenAI bills for them. Not yet seen on a real call.
- `pricing.ts` lists `gpt-5.6-sol` at 4 / 20; OpenAI's page says 5 / 30.

## Decision

### 1. Three tiers, chosen by task

| Tier (code) | On screen (ADR-0014 label) | Used for |
| --- | --- | --- |
| `small` | Quick | organising and classifying |
| `mid` | Standard | finding decisions; Ask POII answers |
| `top` | Most capable | only when a person chooses it (§3) |

The labels are a **default, owner to confirm**; they live in `apps/web/src/lib/labels.ts` like every other label.

| Task | State | Tier |
| --- | --- | --- |
| Organising and classifying: suggest folders, projects, tags, topics and mentions for new passages (ADR-0015 §6) | step 7 | small |
| Finding decisions: candidates in a span (`extractCandidates`, built) | built, on one model per provider | mid |
| Ask POII answers (ADR-0015 §12) | step 7 | mid; top when chosen |
| Recognition level 6, same meaning (ADR-0015 §6) | after release one | small (named, not designed) |
| Connector (ADR-0015 §13) | step 8 | none: the connected assistant's own model answers and POII spends nothing |

The task decides the tier; the settings decide the model for each provider and tier. Finding decisions therefore moves from Opus 5.5, today's default, to the mid tier (**default, owner to confirm**, as ADR-0015 §11 names a mid model for it). The caps (ADR-0015 §11) do not change.

### 2. Models and prices per provider

USD per million tokens, standard processing, global (no data residency), read on 2026-12-03. "Cache write" is the price of writing a prefix to the provider's cache for its shortest lifetime (Anthropic 5 minutes, OpenAI 30 minutes); "cache read" is the price of reading it back.

**Anthropic**

| Tier | Model | Input | Output | Cache write | Cache read |
| --- | --- | --- | --- | --- | --- |
| small | `claude-haiku-5-5` | 0.10 | 0.50 | 0.125 | 0.01 |
| mid | `claude-sonnet-5-5` | 2 | 10 | 2.50 | 0.10 |
| top | `claude-opus-5-5` | 4 | 20 | 5 | 0.20 |

Haiku 5.5 prompts over 100,000 tokens (cache reads and writes included) cost 0.50 / 2.50, cache write 0.625, cache read 0.05. The other two have one price up to their 1M-token context.

**OpenAI**

| Tier | Model | Input | Output | Cache write | Cache read |
| --- | --- | --- | --- | --- | --- |
| small | `gpt-6-luna` | 0.10 | 0.50 | 0.125 | 0.01 |
| mid | `gpt-6.2-sol` | 2 | 10 | 2.50 | 0.10 |
| top | `gpt-6.2-astra` | 8 | 40 | 10 | 0.40 |

Above 272,000 input tokens the whole request costs 2× input (and 2× the cache rates) and 1.5× output.

- **Alternatives the owner may pick instead, all priced in the table:** Anthropic top `claude-fable-5-2` (8 / 40), which Anthropic describes as for "demanding reasoning and long-horizon agentic work", which POII does not do; OpenAI mid `gpt-6.1-sol` (today's default, same price as GPT-6.2 Sol) or `gpt-6.1-terra` (1 / 5, half the price). **Defaults, owner to confirm:** Haiku 5.5, Sonnet 5.5 and Opus 5.5; GPT-6 Luna, GPT-6.2 Sol and GPT-6.2 Astra.
- **The tiers are not equal across providers:** OpenAI's top model costs twice Anthropic's. Each provider's spend counts only against its own caps.
- **Limits:** every model above has a context window of 1M tokens (OpenAI: 1.05M) and writes up to 128K output tokens. POII's own limits (`POII_AI_MAX_INPUT_CHARS` 100,000 characters, `POII_AI_MAX_OUTPUT_TOKENS` 8,000) stay far below them.
- **What the measured call would have cost** (1,494 in, 2,822 out): Haiku 5.5 or GPT-6 Luna USD 0.0016; Sonnet 5.5 or GPT-6.2 Sol USD 0.0312; Opus 5.5 USD 0.0624; GPT-6.2 Astra or Fable 5.2 USD 0.1248. Each provider counts tokens differently, so this compares prices, not providers.
- **Settings:** one model per provider and tier: `POII_AI_ANTHROPIC_MODEL_SMALL`, `POII_AI_ANTHROPIC_MODEL` (mid; the existing setting keeps its name and meaning for finding decisions) and `POII_AI_ANTHROPIC_MODEL_TOP`, and the same three for OpenAI. If an install sets `POII_AI_ANTHROPIC_MODEL` explicitly, finding decisions keeps that model. A tier whose model has no price is unavailable, with a plain message; POII never moves a task to another model by itself.
- **Standard processing only.** The clients never ask for batch, flex, fast, priority or ultrafast processing, data residency (both providers add 10%), or a server-side fallback to another model, so the table's prices are the ones billed. Batch, at half price on both providers, stays a later option for large organising runs; it would need its own preview and reservation design.

### 3. When the top model is used

- **Only when a person chooses it:** for one task run, in its preview; for a chat, when starting it or switching it. The preview and the chat name the model, its tier and its price against the default ("about twice the cost").
- **Never silently:** never as a fallback after a refusal, a malformed or truncated answer, an overload or an error; never picked by POII from the length or difficulty of the text; never substituted by MindMesh (ADR-0011: one route, no substitution).
- **"When it matters" is a person's call.** POII may offer the top model as a button when the default fell short: the answer was malformed or truncated, it found nothing, the person rejected all of it, or the person says an Ask POII answer did not help (**default, owner to confirm**). The button prepares a new preview; nothing is sent by the offer.
- **Consent (ADR-0015 §11):** an approval given once per chat, or a standing approval, names its tier. Switching to the top tier asks again.
- **Who:** whoever may spend (`ai_execute`; the owner today). An approver whom the owner allows AI (ADR-0016) uses the small and mid tiers unless the owner also allows the top tier (**default, owner to confirm**).
- The owner may make the top model a task's default through that task's setting; the preview still names it.

### 4. The price table in code

- **One place.** `apps/api/src/ai/pricing.ts` stays the only price table and the only code that turns tokens into money. The preview's estimate, the cap reservation, the settlement, the cost on every reply, the day's and month's remaining balance and `GET /v1/ai/status` all use it; the web shows what the API returns.
- **Per model:** provider, model id, input, output, cache write for the lifetime POII uses, cache read, the long-prompt threshold with its rates (Haiku 5.5 above 100,000 tokens; OpenAI above 272,000), the retirement date where the provider gives one, the date read and the page. Batch and the longer cache lifetimes are left out until used. **Per provider:** the model for each tier by default.
- **Versioned.** The table carries a version, the date it was read (for example `2026-12-03`). Each preview and each ledger row records the version it was priced with. A preview priced with an older version is refused as `preview_stale`, as a changed model is today. A ledger row keeps the cost it was settled at: a price change never rewrites the past.
- **Mirrored for people** in `docs/ai-models.md`, changed in the same PR; a unit test fails when the two disagree, as `apps/web/test/labels.test.ts` does for labels (**default, owner to confirm**).
- **Settlement with cache tokens.** Cost in micro-USD, rounded up = uncached input × input price + cache-write tokens × write price + cache-read tokens × read price + output × output price, at the long-prompt rates when the request's whole input (cached tokens included) is above the threshold. Anthropic reports the three input parts separately (`input_tokens`, `cache_creation_input_tokens` with its split by lifetime, `cache_read_input_tokens`). OpenAI reports the whole input in `input_tokens`, of which `input_tokens_details.cached_tokens` were read and `input_tokens_details.cache_write_tokens` were written. When a response does not split its input, all of it is settled at the write price. **Builder's resolution (ADR-0007):** "reconciled from the provider's reported usage" now means each part at its own price; counting cache tokens as plain input stays only in the MindMesh contract v1, which has no caching.
- **Reservation:** as today, the upper bound: the estimated input at the write price when the request may write to a cache (the base price otherwise), plus the whole output limit.
- **The ledger** (`ai_usage`) gains cache-read and cache-write tokens, the price version, the task and the tier, so that the cost per 100 conversations organised (ADR-0015 targets) can be reported.

**When a provider changes a price**

1. Prices are re-checked from the official pages at least monthly (**default, owner to confirm**), before any tier changes model, and when a provider announces a change or its usage page disagrees with POII's ledger.
2. A check that finds nothing new only updates "Last checked" in `docs/ai-models.md` (routine). A changed price or model is one gated PR (AI spend) that changes `pricing.ts` and `docs/ai-models.md` together, with the date read. A page that cannot be read is said so in the PR; nobody guesses a price.
3. A price cut makes POII overcount until the table changes: caps stop early and nothing is overspent. A price rise makes POII undercount until then; the limit the owner sets in each provider's console is the backstop (ADR-0007: POII's caps come on top of provider-side limits), and the owner compares POII's month with the provider's usage page.
4. A model that leaves the table, or is past its retirement date, cannot be used; its tier is unavailable until the owner picks another model.
5. Cost figures on screen say "prices as of" the table's date.

### 5. Prompt caching for chats

- **Only Ask POII caches.** One-shot tasks (finding decisions, organising) rarely send the same beginning twice within minutes, and a write costs more than plain input. On Anthropic they send no `cache_control`, as today. On OpenAI, which caches GPT-5.6 and later by default, they set `prompt_cache_options.mode` to `explicit` and mark no breakpoint; OpenAI's guide says such a request "does not use prompt caching or create cache writes". The first real OpenAI call checks this: its `cache_write_tokens` must be 0. (**default, owner to confirm**)
- **What is cached** is the part of a chat's request that stays the same from turn to turn: POII's fixed Ask POII instructions (versioned), the answer format, the material the person approved for the chat, and the earlier turns. The new message comes last. POII never edits or reorders earlier parts of a chat's request, so each turn reads what the previous one wrote. Anthropic: automatic caching (one top-level `cache_control`), 5-minute lifetime, renewed by every read. OpenAI: implicit mode, at least 30 minutes, renewed by every read. The longer lifetimes (Anthropic 1 hour at 2× input, OpenAI 12 hours at 2.5×) are not used (**default, owner to confirm**). Below the minimum length (512 tokens on Anthropic's 5.5 models, 1,024 on OpenAI's GPT-5.6 and later) nothing is cached and nothing extra is charged.
- **What the provider keeps:** Anthropic holds the cached prefix's internal representation in memory for its lifetime and keeps caches apart per organisation and per workspace. OpenAI keeps an encrypted internal representation, not the text, possibly longer than the lifetime but at most 24 hours, and keeps caches apart per organisation. POII cannot clear either; an entry lapses on its own.
- **Never-send.** Never-send material is never sent, so it is never cached. Every turn passes disclosure again for everything it sends, the history included. When something a chat already sent becomes never-send (a source, a record derived from one, or an earlier answer that cited it), the next turn leaves it out and says so in the chat. The prefix then no longer matches, so that turn pays a fresh write. The provider's cached copy of what was sent while it was still allowed lapses on its own. A chat whose own saved source is marked never-send cannot send another turn.
- **The preview binding stays.** Caching changes what a turn costs, not what it sends: the preview's text and hash cover the whole request, history included, in every consent mode.
- **Cost on every reply** comes from the split in §4 and says how much was read from the cache. The estimate before sending assumes no cache read.
- Routing a chat through MindMesh needs a contract v2, because v1 has no caching (ADR-0011).

### 6. Reused results (design; step 7 builds it)

- **What:** when organising or finding decisions is asked for on exactly the same text, with the same model and the same instructions, POII offers the stored result instead of calling the provider again. Ask POII answers are not reused: they depend on the whole chat and on records that change.
- **Key:** the sha256 of the task, the provider, the model id, the settings that change the answer (output limit, effort or reasoning level), the instructions' version and hash, and the sha256 of the exact text sent (the passage or span, and any "already recorded" context, in order). For finding decisions the prompt's sha256 (`promptSha256`, already stored) covers the instructions and the text together. The bytes must match exactly, with no normalisation, because returned offsets must fit the text. A new instructions version or another model never matches an old entry.
- **Where:** a table `ai_result` in the workspace (workspace, who caused it, key, task, provider, model, price version, the cost when made, the result as returned, made and last used), and `ai_result_input`, which links each entry to the source revisions, passages and records whose text went into it. Only complete answers are kept, not truncated, malformed or refused ones. Entries never cross workspaces; within one they serve everyone allowed to use AI there (**default, owner to confirm**).
- **Use:** the preview runs disclosure first, then looks up the key. A hit is said plainly ("Already done on 3 December with Claude Haiku 5.5; using it again costs nothing") next to "Run again", which calls the provider at the usual price and replaces the entry. Using a hit runs disclosure again, re-anchors every quote against the current text and creates candidates or suggestions as usual. They stay candidates, attributed to the AI actor of the provider and model that answered, with the date it answered. Rejected suggestions do not come back (ADR-0015 §6). A reuse spends nothing and adds no row to `ai_usage`; the audit log records it.
- **Never-send:** a never-send source or record never looks up, never stores and never receives a reused result. When a source, passage or record becomes never-send, every entry whose input included it is deleted in the same transaction. The strictest setting wins (ADR-0015 §6).
- **Deletion:** an entry derived from a source, revision or record that is deleted goes in the same transaction, through the links in `ai_result_input`. Candidates already made from it follow the usual rules for evidence that became unavailable (ADR-0005).
- **Expiry:** a daily job removes entries 90 days after they were made (**default, owner to confirm**).
- **Backups:** entries are not backed up, so a restore can never bring back a result derived from something deleted since; a restored workspace starts with no stored results (**default, owner to confirm**).

## Where this changes earlier decisions

| Earlier text | Change | Gated |
| --- | --- | --- |
| ADR-0007 and `config.ts`: one model per provider | One model per provider and tier; the task picks the tier | Yes: AI spend |
| `config.ts`: finding decisions on `claude-opus-5-5` by default | `claude-sonnet-5-5` (mid); Opus 5.5 becomes the top tier | Yes: AI spend |
| `config.ts`: OpenAI default `gpt-6.1-sol` | `gpt-6.2-sol` (mid), same price | Yes: AI spend |
| `pricing.ts`: input and output rates only, no version | Cache rates, tiers, retirement dates, a version and the date read | Yes: AI spend |
| Anthropic client: prompt caching not used | Still not used for one-shot tasks; used for Ask POII | Yes: AI spend |
| OpenAI client: no cache setting | One-shot requests opt out of caching; chats use the default | Yes: AI spend |
| ADR-0011: no prompt caching in contract v1 | Unchanged; chats through MindMesh need v2 | — |

## Consequences

Nothing is built by this ADR. Later changes, by file:

- `apps/api/src/ai/pricing.ts` (step 6): the structure of §4; add `claude-fable-5-2`, `gpt-6.2-astra`, `gpt-6.2-sol` and `gpt-6.1-terra`; correct `gpt-5.6-sol` to 5 / 30; settle cache tokens at their own prices. Re-check `estimateInputTokens` (one token per three UTF-8 bytes, plus 400): Anthropic says its tokenizer from Claude 4.7 on produces about 30% more tokens for the same text.
- `apps/api/src/adapters/openai.ai-execution.ts` (step 6, before the first real OpenAI call): read `cached_tokens` and `cache_write_tokens`; opt one-shot requests out of caching.
- `apps/api/src/adapters/anthropic.ai-execution.ts`: settle `cache_creation_input_tokens` and `cache_read_input_tokens` at their own prices; `cache_control` for chats only (step 7).
- `apps/api/src/config.ts`, `apps/api/src/ai/factory.ts`, `apps/api/src/ai/execution.ts`: settings per tier, one registration per provider and tier, the preview naming its task and tier and recording the price version.
- `apps/api/src/db/schema/ai.ts` and a migration (gated: data model): `ai_usage` and `ai_preview` gain the price version, task and tier, and `ai_usage` the cache tokens (step 6); `ai_result` and `ai_result_input` (step 7).
- `apps/api/src/modules/sources/sources.service.ts` and `recomputeRecordAiAllowed` in `apps/api/src/modules/records/records.repository.ts`: delete stored results on deletion and on never-send (step 7, gated: information policy).
- `packages/contracts/src/api.ts` and `docs/api.md` (gated contract): `AiPreviewRequest` gains the task and an optional tier; the status lists models and prices per tier with their date; the cost on every reply shows cache reads; the preview shows a reusable result.
- `apps/web`: the tier labels, the model choice in previews and chats, "prices as of".
- `docs/compatibility-matrix.md`: a row for each model only after its first real run. Sonnet 5.5, Haiku 5.5, GPT-6.2 Sol, GPT-6.2 Astra and GPT-6 Luna have none yet; the first run of the mid tier should check that answers fit in 8,000 output tokens at the model's default effort. For an Ask POII turn on Anthropic, that is the `medium` effort it sends since 2026-12-06 (ADR-0020 §6).
- `apps/api/src/ai/caps.ts` keeps its rules; it settles whatever `pricing.ts` computes.
- This PR's files sit in routine paths (`docs/**`), so the PR is labelled `risk:gated` by hand.
