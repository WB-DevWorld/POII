# ADR-0028 Search by meaning: a small model on POII's own server, beside the search by words, off by default

Status: proposed · 2026-12-23 · Applies the owner's decision of 2026-12-23 to build the comparison's missing features before launch, under the shared rule of ADR-0027 (each behind its own setting, off by default). Builds on ADR-0008 and ADR-0015 §8 (search by words), ADR-0007 (what may go to AI) and ADR-0025 §8 (a locked-down child process). Gated: contracts, a migration, the backup registry and what "never send to AI" covers. Points marked **default, owner to confirm** are built as written unless the owner changes them.

## Context

- Search finds the words as they were written. A person who asks in other words ("plants harmed by cold") does not find "the seedlings kept dying in January because the heater was too weak".
- Finding by meaning needs every passage turned into a list of numbers (a vector) by a model, and the query too. The question is where that model runs.

| | A small model on POII's own server | A provider's embedding service |
| --- | --- | --- |
| What leaves the server | Nothing | Every passage once, and every query |
| Cost | None per use; about 0.5 GB of memory and background CPU | New spending, under the caps of ADR-0015 §11 |
| Needs from the owner | More memory for the API container | A provider choice, a key, a cap and consent for all stored text |
| Works with AI off | Yes | No |
| Quality | Good for English; weaker than large models; poor in other languages | Usually better, and in many languages |

## Decision

1. **The model runs on POII's server** (`apps/api/src/adapters/local-minilm.embedding.ts`): `all-MiniLM-L6-v2` (Apache-2.0, 384 numbers), run by `onnxruntime-web` (MIT, WebAssembly, so no native add-on is needed on Alpine). No provider adapter is built. The port (`ports/embedding.ts`) would take one; it would need the owner's yes.
2. **Off by default.** `POII_MEANING_SEARCH_ENABLED=true` turns it on; any other value than `true` or `false` stops the start. Off: no file is fetched, nothing is read or kept, and every answer is exactly what it was. The feature has no route of its own to answer 404: it adds an optional part to `GET /v1/search` and `GET /v1/search/page`.
3. **Beside the words, never instead.** `hits` is unchanged with the feature on, off or failing. With `meaning=1` the answer also has `byMeaning`: at most 10 results that the words did not find. Quotation marks, a minus sign or "or" ask for exact words, so nothing is added then. The model has 1.5 seconds to read a query; after that the words' results go out alone.
4. **"Never send to AI" holds here too** (**default, owner to confirm**), although nothing is sent anywhere. A never-send source, and every record derived from one, is not given to the model and has no vector; it is found by its words only, and the page says so. The rule is checked before reading, again in the transaction that stores the vectors, and in every search, so a source marked a moment ago is left out at once and its vectors are removed by the next background step.
5. **No PostgreSQL extension.** A vector is kept twice: its signs as `bit(384)`, with which PostgreSQL picks the 400 nearest, and the numbers in one byte each, with which the API puts those in exact order. The database image, the backup and the restore stay as they are.
6. **Vectors are derived**, so they are not in a backup. After a restore they are read again in the background. Deleting a source deletes its vectors.
7. **Reading runs in the background**: newest first, at most half of the time, one after another, with growing pauses after a failure; a text that fails twice is skipped until it changes. A chat is read after 30 quiet minutes.
8. **The model's process is locked down** like the file reader's: an empty environment, no database, only its own files readable, the lowest priority, and first to end when memory runs out, so the API survives. The model's files (83 MB) are fetched once from a third party's public storage (Chroma's S3 bucket) into the storage directory and used only if their SHA-256 is the pinned one.

## Measured (development machine, not staging)

- **Finding.** 195 passages from 13 of this repository's documents, 10 questions in other words: the right document came first for 5, second for 2 and not in the first three for 3. Of 5 unrelated questions, 4 scored at most 0.18 and one 0.39; results under 0.35 are not shown. This is a small sample: expect some misses and an odd result.
- **Speed at size.** 2,000 sources, 95,154 passages, 248,796 made-up vectors (167 MB), PostgreSQL with 1 CPU and 1 GB: the nearest-vectors query took 109 ms at the median and 191 ms at most in 12 runs. Reading the query and HTTP come on top.
- **Reading.** About 131 ms a passage, with other work running. At half the time, 95,000 passages would take roughly seven hours, once.
- **Memory.** In the API image the model's process held about 330 MB at rest after short texts; between 370 and 500 MB while reading long ones.

## Consequences

- The API container needs `POII_API_MEMORY_LIMIT=1536m` before the feature is switched on.
- English only, in practice. Another language needs another model, so new vectors for everything (the model's name is kept with each vector; old and new are never compared).
- Ask POII, the connector and the MCP tools still search by words only.
- `onnxruntime-web` and its dependencies add about 20 MB to the API image. The model is not in the image.
