# AI models and prices

The prices POII uses to estimate, cap and show AI costs (ADR-0018). The code's copy is `PRICES` in `apps/api/src/ai/pricing.ts`; this page and that table change together. USD per million tokens, standard processing, global (no data residency).

**Last checked: 2026-12-03.**

## Sources, read 2026-12-03

- Anthropic pricing: <https://platform.claude.com/docs/en/about-claude/pricing>
- Anthropic models: <https://platform.claude.com/docs/en/about-claude/models/overview>
- Anthropic prompt caching: <https://platform.claude.com/docs/en/build-with-claude/prompt-caching>
- OpenAI pricing: <https://developers.openai.com/api/docs/pricing>
- OpenAI models: <https://developers.openai.com/api/docs/models> and <https://developers.openai.com/api/docs/models/gpt-6.1-sol>
- OpenAI prompt caching: <https://developers.openai.com/api/docs/guides/prompt-caching>
- OpenAI deprecations: <https://developers.openai.com/api/docs/deprecations>

The API section of <https://claude.com/pricing> could not be read; the Anthropic docs page above was used instead.

## Tiers (default, owner to confirm)

| Tier | Task | Anthropic | OpenAI |
| --- | --- | --- | --- |
| small | organising and classifying | `claude-haiku-5-5` | `gpt-6-luna` |
| mid | finding decisions, Ask POII | `claude-sonnet-5-5` | `gpt-6.2-sol` |
| top | only when a person chooses it | `claude-opus-5-5` | `gpt-6.2-astra` |

## Anthropic

| Model | Input | Output | Cache write 5 min | Cache write 1 h | Cache read | Batch in / out | In `pricing.ts` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `claude-fable-5-2` | 8 | 40 | 10 | 16 | 0.20 | 4 / 20 | no |
| `claude-opus-5-5` | 4 | 20 | 5 | 8 | 0.20 | 2 / 10 | yes |
| `claude-sonnet-5-5` | 2 | 10 | 2.50 | 4 | 0.10 | 1 / 5 | yes |
| `claude-haiku-5-5`, prompt up to 100,000 tokens | 0.10 | 0.50 | 0.125 | 0.20 | 0.01 | 0.05 / 0.25 | yes |
| `claude-haiku-5-5`, prompt over 100,000 tokens | 0.50 | 2.50 | 0.625 | 1 | 0.05 | 0.25 / 1.25 | yes |
| `claude-fable-5-1` | 10 | 50 | 12.50 | 20 | 0.25 | 5 / 25 | yes |
| `claude-opus-5` | 5 | 25 | 6.25 | 10 | 0.50 | 2.50 / 12.50 | yes |
| `claude-sonnet-5` | 2 | 10 | 2.50 | 4 | 0.20 | 1 / 5 | yes |
| `claude-haiku-4-5` | 1 | 5 | 1.25 | 2 | 0.10 | 0.50 / 2.50 | yes |

- Haiku 5.5's prompt length counts every input token, cache reads and writes included. The other models have one price up to their context window (1M tokens; Haiku 4.5: 200K).
- Caching: a read renews the lifetime. Nothing shorter than 512 tokens is cached on the 5.5 models, Fable 5.2, Fable 5.1 and Opus 5 (Sonnet 5: 1,024; Haiku 4.5: 4,096).
- Usage reports `input_tokens` (not cached), `cache_creation_input_tokens` (split by lifetime in `cache_creation`) and `cache_read_input_tokens`; the whole input is their sum.
- Not used: US-only inference (1.1×), fast mode, batch.
- From Claude 4.7 on, the tokenizer produces about 30% more tokens for the same text than earlier models.
- Retirement, as Anthropic commits it: Haiku 5.5 not before 2027-10-07, Sonnet 5.5 not before 2027-09-28, Opus 5.5 not before 2027-09-22, Fable 5.2 not before 2027-11-09.

## OpenAI

Prompts up to 272,000 input tokens. Above that, the whole request costs 2× input and 2× the cache prices, and 1.5× output (column "Long").

| Model | Input | Output | Cached input | Cache write 30 min | Cache write 12 h | Batch in / out | Long in / out | In `pricing.ts` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `gpt-6.2-astra` | 8 | 40 | 0.40 | 10 | 20 | 4 / 20 | 16 / 60 | no |
| `gpt-6.2-sol` | 2 | 10 | 0.10 | 2.50 | 5 | 1 / 5 | 4 / 15 | no |
| `gpt-6.1-sol` | 2 | 10 | 0.10 | 2.50 | 5 | 1 / 5 | 4 / 15 | yes |
| `gpt-6.1-terra` | 1 | 5 | 0.05 | 1.25 | 2.50 | 0.50 / 2.50 | 2 / 7.50 | no |
| `gpt-6-astra` | 10 | 50 | 1 | 12.50 | 25 | 5 / 25 | 20 / 75 | yes |
| `gpt-6-sol` | 2 | 10 | 0.20 | 2.50 | 5 | 1 / 5 | 4 / 15 | yes |
| `gpt-6-luna` | 0.10 | 0.50 | 0.01 | 0.125 | 0.25 | 0.05 / 0.25 | 0.20 / 0.75 | yes |
| `gpt-5.6-sol` | 5 | 30 | 0.50 | 6.25 | 12.50 | 2.50 / 15 | 10 / 45 | yes, at 4 / 20 (wrong) |
| `gpt-5.6-terra` | 2 | 12 | 0.20 | 2.50 | 5 | 1 / 6 | 4 / 18 | yes |
| `gpt-5.6-luna` | 0.20 | 1.20 | 0.02 | 0.25 | 0.50 | 0.10 / 0.60 | 0.40 / 1.80 | yes |

- Caching is on by default for GPT-5.6 and later. A cache-write token is billed at the write price instead of the input price, not on top of it. Reads cost 0.05× input on GPT-6.2 Astra, GPT-6.2 Sol, GPT-6.1 Sol and GPT-6.1 Terra, 0.1× on the others. Nothing shorter than 1,024 tokens is cached.
- Usage reports the whole input in `input_tokens`; `input_tokens_details.cached_tokens` and `input_tokens_details.cache_write_tokens` are parts of it (as the guide's cost example computes it).
- A request with `prompt_cache_options.mode` `explicit` and no breakpoint neither reads nor writes the cache.
- Not used: regional processing (+10%), fast, flex, ultrafast, background discounts, batch.
- The GPT-6.x models above have a 1.05M-token context window and 128K output tokens.

## How to re-check

1. Read the source pages above, signed out.
2. Compare every row and rule here.
3. Nothing changed: update "Last checked" only (a routine PR).
4. Something changed: one gated PR (AI spend) changes this page and `apps/api/src/ai/pricing.ts` together, with the new date.
5. A page that cannot be read is named in the PR, and its prices stay as they were. Never guess a price.

## Differences from the code today

Until the price-table PR of ADR-0018 §4 lands:

- `pricing.ts` has no cache prices, no tiers and no version.
- `claude-fable-5-2`, `gpt-6.2-astra`, `gpt-6.2-sol` and `gpt-6.1-terra` are missing, so they cannot be used.
- `gpt-5.6-sol` is priced at 4 / 20 in code; OpenAI's page says 5 / 30.
- The OpenAI client settles every input token at the input price; cache writes, billed at 1.25×, are not counted.
