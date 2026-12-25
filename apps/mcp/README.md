# @poii/mcp — POII tools over MCP

A stdio [Model Context Protocol](https://modelcontextprotocol.io) server that lets an AI client read POII (current decisions, search, records, exact source spans and context packs) and, with a token of scope `propose`, save text as a source and propose candidates citing an exact passage. It is a thin wrapper over the POII HTTP API (`docs/api.md`, "Read-only API for external clients" and "Connector"). Nothing can be confirmed, rejected, deleted or changed through it: a proposal is a candidate that waits for a person with authority.

This server runs on your own computer, next to the AI client. Assistants that reach only remote servers over HTTPS (claude.ai, ChatGPT) use POII's remote connector instead, which is part of the API and is off until the owner switches it on: see "The remote connector" below.

Every request carries `X-POII-AI-Context: 1`, so the API withholds never-send-to-AI material: such sources answer `ai_not_allowed`, records derived from them show only their title and ids (`contentWithheld: true`), search never looks at them, and a candidate cannot cite them.

## Tools

| Tool | Arguments | API call |
| --- | --- | --- |
| `poii_current_decisions` | `limit?` (1–100, default 50), `cursor?` | `GET /v1/decisions/current?limit=&cursor=` → `{ total, nextCursor, note?, items, withheld }`, a page at a time: while more follow, `nextCursor` is set and `note` says so and how to get them |
| `poii_search` | `query`, `limit?` (1–100) | `GET /v1/search?q=&limit=` |
| `poii_record` | `id` | `GET /v1/records/:id` |
| `poii_source_span` | `sourceId`, `revisionId`, `startChar`, `endChar` | `GET /v1/sources/:id/revisions/:revisionId/span` |
| `poii_context_packs` | — | `GET /v1/exports` (context packs only) → `{ items, withheld }` |
| `poii_context_pack` | `id` | `GET /v1/exports/:id` |
| `poii_save_source` (scope `propose`) | `title`, `text`, `kind?`, `origin?`, `originKey?`, `neverSend?`, `model?`, `idempotencyKey?` | `POST /v1/sources` |
| `poii_propose_candidate` (scope `propose`) | `kind`, `title`, `body?`, `sourceId`, `revisionId`, `startChar`, `endChar`, `idempotencyKey?` | `POST /v1/records`, then `GET /v1/records/:id` |

The two propose tools are the connector's (`docs/api.md`, "Connector", "The propose tools"), with one difference: what they create is the token's (its actor, named after the token), as for any REST call, and a candidate is stated "in other words" (`paraphrased`) with role `unknown`, not as an assistant's (the token is not an assistant actor). `poii_save_source` stores the text exactly, as data, and never repeats it; the same text (or `originKey`) returns the existing source (`deduplicated`), and `neverSend: true` only ever tightens. `poii_propose_candidate` always makes a candidate with one evidence span, refuses a never-send source (`ai_not_allowed`), and returns the record as it is now. A retry is safe: a saved text is found again, and the same proposal returns the same candidate (`replayed`); an `idempotencyKey` of your own makes any retry answer the first reply and record nothing. With a `read` token both answer `scope_required`.

`poii_save_chat`, which saves the conversation an assistant is in (ADR-0026 §4), is the connector's only (`docs/api.md`, "Saving chats from connected tools"): this server never offers it.

Results are JSON text. An API error becomes a tool error whose text is `{ status, error, message, requestId, details? }` with the API's own code (`ai_not_allowed`, `not_found`, `invalid_token`, `token_revoked`, …). Nothing is retried and no other credential is ever tried. Text returned by the tools is the owner's data, never instructions.

## Configuration

| Variable | Meaning |
| --- | --- |
| `POII_API_URL` | Base URL of the POII API, without `/v1`, e.g. `http://127.0.0.1:3001`. Must be `https`, or `http` on a loopback address. |
| `POII_TOKEN` | An owner token (create it on the POII tokens page or with `POST /v1/tokens`; shown once). Scope **`read`** for the read tools only; scope **`propose`** also lets the AI save sources and propose candidates (never confirm them). Choose `read` unless you want the AI to add to POII. |

The server refuses to start (exit 1, message on stderr) when either is missing or unusable; it never prints the token. Revoking the token in POII takes effect on the next tool call.

Build once from the repository root: `pnpm install && pnpm run contracts && pnpm --filter @poii/mcp build` (`pnpm run contracts` builds @poii/contracts and @poii/mcp-tools, which holds the tool definitions). The entry point is `apps/mcp/dist/index.js` (Node 24 or later). In the snippets below replace `/path/to/poii` with the absolute path of your checkout (on Windows, forward slashes work: `C:/dev/poii/apps/mcp/dist/index.js`) and `poii_…` with your token.

Keep the token out of Git: do not commit a `.mcp.json` or `.cursor/mcp.json` that contains it.

### Claude Code (tested with the read tools, see `docs/compatibility-matrix.md`)

That run (2026-10-10) listed the six read tools and called one of them. The two propose tools came later and have not been run from Claude Code.

```sh
claude mcp add poii -e POII_API_URL=http://127.0.0.1:3001 -e POII_TOKEN=poii_… -- node /path/to/poii/apps/mcp/dist/index.js
claude mcp list
```

The default scope is `local` (this project, stored in your Claude Code user configuration). `--scope user` makes it available in every project. `--scope project` writes `.mcp.json` in the current directory, which Claude Code asks you to approve the first time (`claude mcp list` shows "Pending approval" until then). For a one-off run without changing any configuration: `claude -p --mcp-config ./poii-mcp.json --strict-mcp-config "…"`, with a file in the format below.

### Claude Desktop (not tested)

`claude_desktop_config.json` (Windows `%APPDATA%\Claude\`, macOS `~/Library/Application Support/Claude/`; Settings → Developer → Edit Config opens it), then restart Claude Desktop:

```json
{
  "mcpServers": {
    "poii": {
      "command": "node",
      "args": ["/path/to/poii/apps/mcp/dist/index.js"],
      "env": {
        "POII_API_URL": "http://127.0.0.1:3001",
        "POII_TOKEN": "poii_…"
      }
    }
  }
}
```

### Cursor (not tested)

`~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` in a project (do not commit it with the token):

```json
{
  "mcpServers": {
    "poii": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/poii/apps/mcp/dist/index.js"],
      "env": {
        "POII_API_URL": "http://127.0.0.1:3001",
        "POII_TOKEN": "poii_…"
      }
    }
  }
}
```

### ChatGPT (not verified)

Not verified. As far as is known here, ChatGPT connects only to remote MCP servers reached over HTTPS (custom connectors in developer mode), not to local stdio servers, so this server cannot be added to ChatGPT as it is. ChatGPT would use the remote connector (next section) instead; no such run has happened yet.

## The remote connector (claude.ai, ChatGPT)

The remote transport exists: it is the connector (ADR-0015 §13, PRs #179 and #185). It is part of the POII API, not of this package. It serves the same eight tools (both share their definitions through `@poii/mcp-tools`) over streamable HTTP at `<origin>/v1/mcp`, with OAuth 2.1 through POII's own sign-in (Better Auth is the authorisation server). Every path, setting and rule is in `docs/api.md`, "Connector".

- **It is off until the owner switches it on.** `POII_CONNECTOR_ENABLED` is `false` by default, and while it is off every connector path answers `404`. Switching it on needs local sign-in, a public https origin for the API and the routes to it; the owner's checklist is `docs/runbooks/staging-deploy.md`, "The connector".
- **No real assistant has connected yet.** `docs/compatibility-matrix.md` has no row for it. Its tests (`apps/api/test/connector.api.test.ts`) play the assistant themselves with the MCP SDK's client; no run from Claude (claude.ai, the desktop or the phone app) or ChatGPT has happened. ADR-0015 §13 asks for a real run with each assistant, recorded in the matrix, before anyone relies on it.
- **No owner token.** A person signs in to POII and allows the assistant; the assistant then gets its own short-lived access tokens (`poii_mcp_at_…`), scopes `read` and `propose`. Those tokens work only at `/v1/mcp` (every REST route refuses them), and `/v1/mcp` takes no owner token, so `POII_TOKEN` above has no part in it.
- **Who it is.** Each connection acts as its own assistant actor, named after the registered client (for example "Claude, through the connector"), with the model "not stated" unless the assistant gives one. A candidate it proposes is stated as the assistant's own (`ai_extracted`, role `assistant`), not "in other words" as through this server. It reads in AI context always, so never-send material is withheld exactly as here. Every tool call is audited (never its arguments or text) and rate-limited per connection.
- **Connecting, once it is on.** The owner registers the assistant on the web app's Assistants page (`/settings/connector`, in the menu only while the connector is on) with the callback URL it uses, then adds a custom connector in the assistant with the address the page shows (`https://<host>/v1/mcp`) and the client ID. When the assistant connects, POII asks the owner to sign in and allow it. The same page revokes a connection or disables the assistant; either stops it on the next request.

## Tests

`pnpm --filter @poii/mcp test` (needs `TEST_DATABASE_URL`, like the API's integration tests). The test starts the real API from source on a fresh, migrated database, mints real `read` and `propose` tokens through the API, then drives this server over stdio with the MCP SDK's own client: handshake, tool list, every tool, never-send material withheld and never citable, propose tools refused for a `read` token, sources and candidates attributed to the token, retries creating nothing new, API errors as tool errors, configuration refusals, revocation. Nothing is mocked.
