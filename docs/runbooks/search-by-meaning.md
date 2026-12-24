# Search by meaning: switching it on and off

What it is and why it is built this way: [ADR-0028](../adr/0028-search-by-meaning.md). It is off by default. It needs no key and no provider, costs nothing per use and sends no text anywhere.

## Switch it on

1. **Raise the API's memory first**: `POII_API_MEMORY_LIMIT=1536m`. The model takes up to about 0.5 GB inside the API container. With the default 1 GB, the model's process would be ended when memory runs out; search by words would go on.
2. Check that the server has that memory free, and 83 MB of disk for the model in the storage volume, plus about 0.7 KB in the database for each vector.
3. Set `POII_MEANING_SEARCH_ENABLED=true` for the API and redeploy. Staging first. Any value other than `true` or `false` stops the start.
4. The API fetches the model once from `chroma-onnx-models.s3.amazonaws.com` (the server must be able to reach it) and checks its SHA-256. The log then says `meaning.model.started`.
5. It reads what is stored in the background, newest first. Until it is done the search page says that POII is still reading. A large store takes hours; the API stays usable, and one CPU is busy about half of the time.

## Check it

- Search for something in other words than it was written. A group "Close in meaning" appears under the results found by words.
- A source marked "never send to AI" must not appear in that group.
- Time `GET /v1/search/page?q=…&meaning=1` against the 300 ms budget on staging before switching it on in production. It has not been timed there yet.

## When something is wrong

| Log event or page | Meaning | Do |
| --- | --- | --- |
| `meaning.index.failed` with `embedding_start_failed` | The model's process did not start, or ran out of memory while starting | Check the memory limit |
| `meaning.index.failed` with another code | The model's files could not be fetched or checked, or the database failed | Check that the server reaches the address above; it tries again by itself, at most an hour later |
| `meaning.model.stopped` | The model's process ended, most likely for want of memory | It starts again by itself; raise the limit if it repeats |
| "Only words were searched this time" | The model was not ready within 1.5 seconds | Search again; look at the log if it stays |

## Switch it off

Set `POII_MEANING_SEARCH_ENABLED=false` and redeploy. Search is what it was before. What was read stays in `meaning_item` and `meaning_vector` and is used again when the feature is switched on. To remove it while the feature is off: `TRUNCATE meaning_vector, meaning_item;`. Nothing else is lost, because everything there can be read again.

A backup holds none of this, and a restore needs no extra step.
