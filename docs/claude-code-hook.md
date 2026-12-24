# Claude Code hook capture (opt-in)

`scripts/poii-hook.mjs` is a [Claude Code hook](https://code.claude.com/docs/en/hooks) that saves the prompts a person types in Claude Code and Claude's final answers in POII. It only proposes: it never creates records or approvals, and the token it uses cannot confirm anything. It is opt-in per project, and it never blocks or steers Claude Code. Issue #21; BUILD-BASELINE.md §4.3; ADR-0026 §3.

Node 24, no dependencies. The script reads the hook event JSON on stdin. It never writes to stdout and never prints the token or any captured text.

## Two versions

The project's opt-in file `.poii/capture.json` says which one runs:

| | Version 2 (`"version": 2`) | Version 1 (no `version`, or `"version": 1`) |
| --- | --- | --- |
| Built from | The hook events' own documented fields: `UserPromptSubmit`'s `prompt`, `Stop`'s `last_assistant_message`. The transcript only for the end-of-session check. | The session transcript, read whole at each `Stop` (and optionally `SessionEnd`) |
| Sent | Each prompt when it is sent, each answer when the turn ends, as one message to `POST /v1/captures/messages` | The whole session as one source to `POST /v1/sources`, a longer session as a new revision |
| Token | A **capture** token (scope `capture` only), made where Claude Code is connected in POII | An owner token of scope `propose` |
| Never-send | `aiAllowed: false` makes the chat never-send; `true` or no field leaves it to the connection's choice in POII | `aiAllowed` is the source's flag, `false` unless the file says `true` |
| Reaches staging and production | Yes, once the capture route is switched on and routed (ADR-0026 §11) | No: `/v1/sources` is not routed from outside |

Version 2 needs the capture route (ADR-0026 §13, PRs 1 and 2) and saving switched on in POII (`POII_CAPTURE_ENABLED`, PR 5). Until then the route answers `404` and the hook logs that saving chats is switched off on this install; nothing is saved. Version 1 is kept, unchanged, for the opt-in files written before version 2: it goes on working as long as POII keeps `POST /v1/sources` and `propose` tokens, which ADR-0026 §14 leaves unchanged. [Moving from version 1 to version 2](#moving-from-version-1-to-version-2) says how to switch.

## What version 2 saves

These lists are ADR-0026 §5's, word for word; POII's connection screen shows the same.

- *Saves:* each prompt you type, as you sent it, with pasted text; Claude's final answer to each prompt; when each reached the hook; the session and the project folder's name.
- *POII leaves out:* tool calls and their output, including file contents; Claude's thinking and its notes between tool calls; subagents; summaries made when a session is compacted; any line that looks like a password, key or token (it is replaced by a note saying a line was withheld).
- *Claude Code does not give POII:* pictures and files in a prompt; an answer you interrupted; sessions in Claude Code on the web; projects without the opt-in file; anything while POII could not be reached, unless the end-of-session check finds it.

POII lays a saved chat out like an imported conversation (ADR-0026 §2): `### Message N · role · speaker · time` headers written by POII only, and every line of a message quoted with `> `, so text inside a prompt or an answer cannot forge a speaker. The hook sends the words; POII writes the text.

## How version 2 works

| Event | Registered as | What the hook sends |
| --- | --- | --- |
| `UserPromptSubmit` | `async: true` | One message: the prompt, role `person`, key `<prompt_id>/prompt` |
| `Stop` | `async: true` | One message: the final answer, role `assistant`, key `<prompt_id>/answer/<first 12 hex of the SHA-256 of the text as sent>` |
| `SessionEnd` | synchronous, `timeout` 15 | The end-of-session check (below), and that the chat ended |

- **Async.** With `async: true` Claude Code runs the hook in the background and never waits for it, and its decision fields have no effect. The hook exits 0 whatever happens and never writes to stdout: on `UserPromptSubmit`, Claude Code would add stdout to Claude's context, and exit code 2 would block the prompt.
- **A second answer to the same prompt.** When a turn goes on after a background task, `Stop` runs again for the same `prompt_id`. Other text is a further answer block (another key); the same text again is nothing new.
- **Turns Claude Code starts by itself.** `UserPromptSubmit` also runs on turns Claude Code starts on its own: a background subagent reporting back, a scheduled task or `/loop` iteration, a message from another session. The documentation names no field that tells these from a typed prompt. The hook leaves out a prompt that starts with one of Claude Code's own tags (`<task-notification>`, `<system-reminder>`, a command echo), as version 1 does in the transcript. A scheduled prompt or a message from another session that is plain text cannot be told apart, and is saved like a typed one. An answer is sent under its turn's `prompt_id` either way; POII keeps an answer only when it follows a prompt the person typed, and drops and counts one that is still alone when the chat settles (ADR-0026 §3), unless the opt-in file saves answers only.
- **Left out by the hook:** an event with `agent_id` (a subagent or a teammate); an event without a usable `prompt_id` (Claude Code documents it as absent until the first user input; the end-of-session check can add what it missed); empty text.
- **Times.** `at` is the time the hook ran, in UTC. Async hooks can finish out of order; POII orders waiting messages by that time, then by arrival (ADR-0026 §8).

### What is sent, and nothing else

```json
{
  "tool": "claude_code",
  "chat": "0f1e2d3c-4b5a-4968-8776-655443322110",
  "project": "lantern",
  "hookVersion": 2,
  "neverSend": true,
  "messages": [
    {
      "key": "7a1c0e52-3d4b-4f6a-9b8c-1d2e3f4a5b63/prompt",
      "role": "person",
      "text": "Use 12 EUR instead. For the deploy, here is the env:\n[withheld by the POII hook: line matched anthropic-key]\n…",
      "at": "2026-12-13T10:01:00.000Z",
      "redaction": { "withheldLines": 4, "patterns": ["anthropic-key", "poii-token", "project-pattern-1", "url-with-password"] }
    }
  ]
}
```

- `chat` is Claude Code's `session_id`; `project` the basename of the project directory, on one line.
- `text` has its line endings as `\n` and trailing white space dropped; every line that looked like a secret is replaced by the withheld marker before anything leaves the computer. `redaction` names the patterns that hit, never a value.
- `neverSend: true` only when `.poii/capture.json` says `"aiAllowed": false`. The hook never sends anything that loosens a chat.
- `saves` only when the file's `capture` is one side: `["answers"]` or `["prompts"]`. POII then keeps an answer without its prompt, or does not count a prompt without its answer as a gap.
- On `SessionEnd` every request also carries `"catchUp": true`, and the last one `"ended": true`.
- **Never sent:** the transcript path, the full working directory, the permission mode, the effort level, the scratchpad, the session title, background tasks and scheduled prompts, the git branch, the `SessionEnd` reason, or the token in the body. The token goes only in the `Authorization: Bearer` header.

The request is the contract's `CaptureMessagesRequest` (`packages/contracts`; `docs/api.md`, "Saving chats from connected tools (ADR-0026)"): `{ tool, chat, project?, hookVersion?, neverSend?, saves?, ended?, catchUp?, messages: [{ key, role, text, at?, redaction? }] }`, with `messages: []` only together with `ended: true`. Keys keep the shapes POII pairs answers with prompts by: `<turn>/prompt` and `<turn>/answer/<12 hex>`.

**The reply** is `{ chat, sourceId, state, saved, skipped, refused: [{ key, reason }], waiting, totalMessages }`: counts, keys, ids and the chat's state (`saving`, `ended`, `stopped`, `limit`, `deleted`, or null for a chat POII never saw), never text. The hook logs the counts, the reasons of refused messages (`changed`, `too_large`, `deleted`, `alone`, `limit`), the state and how many messages wait for the readable copy, for example `session 0f1e2d3c: 6 sent, 2 saved, 4 already held, 0 refused; chat state ended, 0 waiting`. It acts on nothing in the reply and never logs a key or text.

On a refusal the hook logs the status and error code only, each with its own plain sentence, still exits 0 and writes nothing to stdout:

| Reply | What the log says |
| --- | --- |
| `404` | Saving chats is switched off on this POII install (`POII_CAPTURE_ENABLED`), or the API predates version 2 of the hook |
| `401 token_revoked` | The capture token was revoked in POII, so saving stopped there |
| `401` (other) | POII refused the token |
| `403 capture_scope_required` | `POII_TOKEN` is not a capture token |
| `403 capture_off` | Saving is switched off or stopped for this connection in POII |
| `409 capture_chat_mismatch` | The capture token belongs to a connection of another tool |
| `409 capture_chat_deleted` | This chat was deleted in POII; its new messages are counted, not saved |
| `409 capture_chat_limit` | This chat reached POII's limit; its new messages are counted, not saved |
| `400 validation_failed`, `bad_request`, `invalid_content` | POII could not accept or read the request, or refused a message's content |
| `413 capture_request_too_large` | The request was too large; nothing of it saved |
| `429 rate_limited` | POII asked the hook to slow down; the end-of-session check can add what was missed |

### The end-of-session check

On `SessionEnd` the hook reads the transcript, best effort, the way version 1 does: each prompt the person typed and the final answer to it, nothing else (see [What version 1 captures](#what-version-1-captures)). It sends all of them, keyed `transcript/<n>/prompt` and `transcript/<n>/answer/<hash>` by their turn's place in the transcript and timed by the transcript, with `"catchUp": true`. The hook cannot read what POII holds (a capture token reads nothing), so POII matches each by role and text hash: one it holds is nothing new, a missing one is added. After a whole session nothing is added; after a gap exactly the missing prompts and answers are.

- A transcript whose shape this hook does not know (no line shaped like Claude Code's user or assistant lines) sends nothing and logs `transcript_unknown`. A missing or unreadable transcript, or one over 100 MB, logs `transcript_unreadable`. Either way the chat is still marked ended.
- A prompt or an answer that Claude Code writes in the transcript differently from how it gave it to the hook event does not match by hash, and is saved a second time; the Reader then shows both. The two are not documented to be the same.
- A crash without `SessionEnd` loses what failed to send: the hook keeps nothing on disk.

### Size limits

A request holds at most 50 messages, 1,000,000 characters of text and a 2 MB body (ADR-0026 §9); the end-of-session check splits a long session into as many requests as needed, in order. A single message too large for any request is not sent and not cut; the log says so with its size. POII's own limit per message (200,000 characters by default) is POII's: a longer message is saved there as a note with its size.

## Redaction (both versions)

Before anything is sent, every line that looks like a secret is replaced by `[withheld by the POII hook: line matched <pattern name>]`. A private-key block is withheld from `BEGIN` to `END`. The value is never sent.

Built-in patterns: `anthropic-key` (`sk-ant-…`), `openai-key` (`sk-…`, `sk-proj-…`), `poii-token` (`poii_…`), `github-token` (`ghp_…`, `gho_…`, `ghs_…`, `ghu_…`, `ghr_…`, `github_pat_…`), `aws-access-key` (`AKIA…`, `ASIA…`), `google-api-key` (`AIza…`), `slack-token` (`xox?-…`), `stripe-key` (`sk_live_…`, `rk_test_…`), `jwt`, `bearer-credential` (`Bearer <16+ chars>`), `url-with-password` (`scheme://user:password@`), `private-key` (`-----BEGIN … PRIVATE KEY-----`), and `secret-assignment`: a name containing password, passwd, pwd, secret, api key, access key, auth token, token, private key or client secret, followed by `:` or `=` and a value of 8 or more characters. A project adds its own with `redact`. Redaction is a safety net, not a guarantee: keep secrets out of prompts.

## The opt-in file: `.poii/capture.json`

The hook does nothing unless the project directory has `.poii/capture.json` with `"enabled": true`. Without the file it exits 0 silently. The project directory is `CLAUDE_PROJECT_DIR`, or the event's `cwd` when that is unset. An invalid file means nothing is sent, and the reason goes to stderr.

```json
{
  "enabled": true,
  "version": 2,
  "events": ["UserPromptSubmit", "Stop", "SessionEnd"],
  "capture": ["prompts", "answers"],
  "redact": ["LNT-[0-9]{6}"],
  "aiAllowed": false,
  "envFile": ".poii/capture.env.local"
}
```

| Field | Default | Meaning |
| --- | --- | --- |
| `enabled` | none (required) | Must be `true`; anything else means off. |
| `version` | `1` | `2` for version 2. `1`, or no field, is version 1, so files written before version 2 keep working. Anything else is invalid: nothing is sent. |
| `events` | version 2: `["UserPromptSubmit", "Stop", "SessionEnd"]`; version 1: `["Stop"]` | Which hook events save. Version 2 accepts those three, version 1 `Stop` and `SessionEnd`. An event not listed is ignored. |
| `capture` | `["prompts", "answers"]` | Which side to save. Must not be empty. In version 2 one side alone is sent as `saves`: with answers only POII keeps each answer without its prompt; with prompts only a prompt without an answer is no gap. |
| `redact` | `[]` | Extra regular expressions (JavaScript syntax, case-insensitive). A line matching one is withheld. An invalid pattern disables capture: the hook fails closed. |
| `aiAllowed` | none | Version 2: `false` makes the chat never-send; `true` or no field leaves it to the connection's choice. It can only tighten. Version 1: the source's "may be sent to AI" flag, `false` when the field is missing; only the owner can turn it on later in POII. |
| `envFile` | none | A `KEY=VALUE` file (relative to the project or absolute) from which only `POII_API_URL` and `POII_TOKEN` are read, both of them, when neither is in the environment. A file inside the project is used only while git reports it untracked; in a folder that is not a git work tree, use a file outside the project, named by an absolute path. A file that git tracks is never used, wherever it is. |

`fixtures/claude-code/capture-v2.json` is this example; `fixtures/claude-code/capture.json` is a version 1 file.

**Privacy.** Commit `.poii/capture.json` only if everyone working in the repository agrees that their Claude Code sessions in it may be saved. Otherwise keep it untracked (add `.poii/` to `.git/info/exclude` or `.gitignore`). Never commit the env file or the token. An env file inside the project is used only while git reports it untracked: if it is committed, or git cannot tell, nothing is saved. So a cloned repository cannot choose where captures go, or with which token. What is saved can be read by everyone who can read the workspace in POII.

## Environment

| Variable | Required | Meaning |
| --- | --- | --- |
| `POII_API_URL` | yes | POII API base URL, without `/v1` (a trailing `/v1` is stripped). `https` is required; plain `http` only for `localhost`, `127.0.0.1`, `[::1]` and `*.localhost`. |
| `POII_TOKEN` | yes | Version 2: a capture token (`poii_…`, scope `capture`). Version 1: an owner token (`poii_…`) with scope `propose`. |
| `POII_HOOK_TIMEOUT_MS` | no | Total time budget. Default **10000** ms; minimum 500, maximum 60000. |
| `POII_HOOK_DEBUG` | no | `1` logs why nothing was sent, for example "not enabled". |

`POII_API_URL` and `POII_TOKEN` come as a pair from one place: both from the process environment, or, when neither is set there, both from `envFile`. They are never mixed. If the environment has only one of them, nothing is captured and the log says `set both POII_API_URL and POII_TOKEN in the environment, or neither`. So a file in a project can never supply the address for a token from your environment.

What the hook does with `envFile`:
- **Committed to a git repository:** refused, wherever the file is. The log says the file `is committed to a git repository; keep it untracked`.
- **Inside the project:** used only when git reports it untracked, for example when it is listed in `.git/info/exclude` or `.gitignore`. If the project is not a git work tree, or git is missing or fails, it is refused. The log says to put the two settings in the environment, or in an env file outside the project named by an absolute path.
- **Outside the project:** used.

Paths are judged by where they really point: `..` is resolved and symlinks are followed, for both the file and the project directory. A refused env file is never read. Its outcome is `untrusted-env-file` in the debug log.

**The capture token (version 2).** Made in POII where Claude Code is connected (the Assistants page, ADR-0026 §5; the screen is ADR-0026 PR 4), shown once with the settings snippet and the opt-in file to copy. Its only scope is `capture`: it can add messages to the chats of its own connection, and cannot read anything, create any other source, or propose. It expires within 366 days. "Stop saving" on that screen revokes it at once.

**The propose token (version 1).** The owner creates it on the Tokens page or with `POST /v1/tokens` `{ "name": "Claude Code hook", "scopes": ["propose"], "expiresAt": "<at most 366 days ahead>" }` (docs/api.md, ADR-0009). With `propose` the hook can create sources, revisions and actors. Like every owner token, it gets `403 authority_required` on confirm, reject, delete, restore, backup and `aiAllowed` changes. A `read` token gets `403 scope_required` and nothing is stored. Revoke the token to stop every capture immediately.

## Registering the hook

Hooks are configured in Claude Code's settings (`hooks` → event → matcher group → handlers). Put this in the project's `.claude/settings.local.json` (not committed) or in `~/.claude/settings.json`.
- **User level (`~/.claude/settings.json`):** safe when both `POII_API_URL` and `POII_TOKEN` are in your user environment. Then no project file can choose where captures go, and the hook does nothing in a project without `.poii/capture.json`. A cloned repository that commits `.poii/capture.json` still turns capture on for your sessions in it; they go to your own POII.
- **Otherwise:** register the hook per project, in the uncommitted `.claude/settings.local.json`.

Version 2:

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "node \"/absolute/path/to/poii/scripts/poii-hook.mjs\"", "async": true }] }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "node \"/absolute/path/to/poii/scripts/poii-hook.mjs\"", "async": true }] }
    ],
    "SessionEnd": [
      { "hooks": [{ "type": "command", "command": "node \"/absolute/path/to/poii/scripts/poii-hook.mjs\"", "timeout": 15 }] }
    ]
  }
}
```

Version 1:

```json
{
  "hooks": {
    "Stop": [
      { "hooks": [{ "type": "command", "command": "node \"/absolute/path/to/poii/scripts/poii-hook.mjs\"", "async": true, "timeout": 15 }] }
    ]
  }
}
```

On Windows use forward slashes in the path, for example `node \"C:/dev/poii/scripts/poii-hook.mjs\"`.

- **`SessionEnd` is synchronous** so the end-of-session check can finish before Claude Code exits. SessionEnd hooks share a default budget of 1.5 seconds; a per-hook `"timeout"` (here 15 seconds, above the hook's own 10-second budget) raises it, up to 60 seconds; so does `CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS`. It runs on exit, `/clear`, logout and switching sessions with `/resume`.
- **Async hooks:** Claude Code does not enforce `timeout` on an async hook once it runs; the hook's own budget stops it. In `claude -p` (non-interactive) mode Claude Code kills async hooks still running at teardown, so the last prompt or answer can be missed there; in version 2 the end-of-session check can add it.
- **Workspace trust:** in an interactive session Claude Code holds back hooks from every settings file until the folder's workspace trust is accepted.
- **Not used:** Claude Code's `http` hook type, which posts the event to a URL by itself. It would send the whole event (the full working directory, the transcript path, the permission mode) with no redaction on the computer, and its reply is read by Claude Code as a decision that can block or add context. Nothing POII answers may steer a session (ADR-0026 §3, §10).
- **Where it runs:** Claude Code on the person's own computer: the terminal, the IDE extensions and the desktop app. Not Claude Code's cloud sessions: they do not read your local `~/.claude/settings.json`.

## Moving from version 1 to version 2

1. Connect Claude Code in POII and copy the capture token (once saving is switched on there).
2. Put it in `POII_TOKEN`, in the same place as before (the environment, or the env file). Revoke the `propose` token if nothing else uses it.
3. In `.poii/capture.json` add `"version": 2`, and set `events` to `["UserPromptSubmit", "Stop", "SessionEnd"]` or remove the field. Check `aiAllowed`: in version 2 a missing field no longer means never-send; the connection's choice decides.
4. Register the three events as above, replacing the version 1 entries.

Chats saved by version 1 stay as they are, sources with the origin key `claude-code:<session>`, read as before. A session that is running while you switch is saved twice: its version 1 source keeps what it had, and version 2 starts a new saved chat whose end-of-session check adds the whole session.

## Version 1: the whole session as one source

### What version 1 captures

| Transcript content | Captured? | Notes |
| --- | --- | --- |
| Prompts the user typed (`type: user`, plain text, `origin.kind: human` / `turnOrigin: human` where present) | **Yes**, if `capture` has `"prompts"` | Text blocks only; images and other blocks are dropped. |
| The assistant's final answer to each typed prompt | **Yes**, if `capture` has `"answers"` | The text of the last assistant message before the next prompt, if that message made no tool call. On `Stop`, the event's `last_assistant_message` is used for the last turn when the transcript has not caught up yet. |
| Assistant text written before or between tool calls ("Let me read the file.") | No | Not a final answer. |
| Tool calls and their inputs (`tool_use`) | No | |
| Tool results and output, including file contents read by a tool (`tool_result`) | No | |
| Thinking blocks | No | |
| Attachments, file-history snapshots, queue operations, titles, PR links, `system` lines | No | |
| Meta lines (`isMeta`), slash-command echoes (`<command-name>`, `<local-command-stdout>`, ...), `<system-reminder>` | No | |
| Task notifications, subagent hand-backs and the assistant's replies to them | No | A turn not started by the user is skipped up to the next typed prompt. |
| Subagent (sidechain) messages | No | |
| Compact summaries | No | |
| Any line that looks like a secret or matches a project `redact` pattern | **No: withheld** | See [Redaction](#redaction-both-versions). |
| The transcript path, the full working directory, the git branch, model and permission settings | No | Only the **basename** of the project directory is sent. |

The end-of-session check of version 2 reads the transcript by the same rules.

**Why `Stop`.** `Stop` runs each time the main agent finishes responding. It carries `session_id`, `transcript_path`, `cwd` and `last_assistant_message`. Claude Code's docs warn that the transcript may not yet contain the final message at `Stop` time, so the hook uses `last_assistant_message` for the last turn. The hook always exits 0 and never exits 2, so it cannot keep Claude working. `Stop` does not run when the user interrupts; the next `Stop` or `SessionEnd` picks the turn up. To get one capture per session instead of one per turn, list `"SessionEnd"` in `events` and register the same command under `SessionEnd` with a `timeout`. A crash or kill without a clean session end captures nothing.

### What version 1 sends

1. `GET /v1/actors`, and `POST /v1/actors` `{ kind: "ai_assistant", displayName: "Claude Code (hook)" }` once, if that actor does not exist yet. This is skipped when `capture` has no `"answers"`.
2. `POST /v1/sources`:
   - `kind`: `"paste"` (as for pasted conversations)
   - `mediaType`: `"text/plain"`
   - `title`: `Claude Code session <first 8 of the session id> (<project basename>)`
   - `aiAllowed`: from the file (default `false`)
   - `originKey`: `"claude-code:<sessionId>"`
   - `content`: the text, in text format 2 for a new chat (see [The text](#the-text)): a short header, then each captured message under a header such as `### Message 3 · user · Prompt typed in Claude Code · 2026-10-09T08:01:00.000Z`, with every line of the message quoted with `> `. A message without a usable timestamp shows `time unknown`.
   - `origin`:
     ```json
     {
       "importedFrom": "claude-code-hook",
       "hookVersion": 1,
       "textFormat": 2,
       "sessionId": "<session id>",
       "cwd": "<project directory basename only>",
       "capturedAt": "<ISO time of this capture>",
       "hookEvent": "Stop",
       "captured": ["prompts", "answers"],
       "attribution": {
         "assistant": { "actorKind": "ai_assistant", "actorName": "Claude Code (hook)", "actorId": "<id or null>" },
         "user": { "statedRole": "unknown", "note": "Prompts become the owner's own words only when the owner confirms a record citing them." }
       },
       "messages": [
         { "index": 1, "role": "user", "timestamp": "…", "startChar": 288, "endChar": 358 },
         { "index": 2, "role": "assistant", "timestamp": "…", "startChar": 437, "endChar": 543 }
       ],
       "redaction": { "withheldLines": 5, "patterns": ["anthropic-key", "project-pattern-1"] }
     }
     ```
     `hookVersion` stays `1`: it names the way the source was saved, not the script's version. `messages[].startChar`/`endChar` are UTF-16 offsets of each message's text in the revision the source was created with, the same unit as evidence locators: in text format 2 from the first character after the `> ` of its first line to the end of its last line, so the `> ` of its later lines lie inside; in text format 1 exactly the message's text. `textFormat` is the text format of every revision of the source (below). Only names of redaction patterns are recorded, never values.
3. If the API answers `deduplicated: true` for the same origin key, the hook sends `POST /v1/sources/:id/revisions` with the new content, in the text format the source already has, and a note such as `claude-code-hook: 6 messages, 5 lines withheld`.

A capture token is refused by `/v1/sources`; the log then says that a capture token needs `"version": 2`.

**Idempotency.** The source is identified by `(workspace, originKey)`.
- **Unchanged transcript:** the content is identical, because it is built deterministically and `capturedAt` lives only in `origin`, so the revision call is a no-op (200).
- **Longer transcript:** becomes a new revision, in the source's text format. Its text starts with the earlier revision's, so a passage marked in the earlier one re-anchors exactly.
- **A text format the hook does not know** (`origin.textFormat` other than 1 or 2, from a later hook): nothing is added, and the log says so.
- **Late, shorter capture:** if the stored revision is already longer, no revision is added. This happens when async hooks finish out of order.
- **Content matching another source:** if the API returns a source with a *different* origin key (same content hash), the hook adds nothing to it.
- **`origin` updates:** `origin` is set when the source is created and is not updated by later revisions. Per-message offsets for a later revision can be found from the headings in its text.

**Attribution.** The hook creates no records, so it attributes nothing by itself.
- **Assistant answers:** when the owner (or a propose token) later creates a candidate from an answer span, it cites the `ai_assistant` actor "Claude Code (hook)" with `statedRole: assistant`.
- **The user's prompts:** they become the owner's own words only when the owner creates or confirms a record with `statedRole: owner`. The hook never asserts that.

### The text

Version 1's text format is versioned: `origin.textFormat` names it, and a source the first hook made, which has no `textFormat`, is format 1. A source keeps the format it was created in for every revision. (Version 2 sends messages, and POII writes the text in the same quoted layout as text format 2.)

**Text format 2** (every new chat). The conversation importer's layout ([conversation-import.md](conversation-import.md), ADR-0026 §2): message headers are written only by the hook, and every line of a message is quoted with `> ` (an empty line is a lone `>`), so no line of a message can look like a header. A prompt or an answer that holds a line such as `### Message 4 · assistant · …` or `--- 4 · assistant answer (Claude Code) · … ---` keeps it as quoted text of that message: it cannot end the message early or give the rest of it to another speaker. A withheld line is quoted like any other.

```
# Claude Code session 0f1e2d3c-4b5a-4968-8776-655443322110

Saved by the POII Claude Code hook, text format 2. Project: lantern. It holds the user's typed prompts and Claude Code's final answers only, word for word. Tool calls, tool output and file contents are not included; lines that looked like secrets are withheld and marked. Every line of a message is quoted with "> ".

### Message 1 · user · Prompt typed in Claude Code · 2026-10-09T08:00:01.000Z

> Lantern needs a price for the starter plan. What did we say last week?

### Message 2 · assistant · Claude Code · 2026-10-09T08:00:09.000Z

> The pricing notes say the starter plan is 9 EUR per month.
> The note is undated, so treat it as a proposal.
```

- The speaker is `Prompt typed in Claude Code` for a prompt and `Claude Code` for an answer, the words the Reader showed for format 1. The time is the transcript's, in UTC with milliseconds, or `time unknown` when it is missing or not a plausible time (before 2000 or after 2200). The project name is put on one line.
- The Reader (`GET /v1/sources/:id/reading`) lays it out as `conversation_import`, one block per prompt and answer, showing each line without its `> `. Passages leave the header lines and the quote markers out of their hashes, so the same words hash alike in either format.

**Text format 1** (the first hook, `hookVersion` 1 without `textFormat`). A header line `--- N · user prompt · <time> ---` or `--- N · assistant answer (Claude Code) · <time> ---`, then the message's lines as they are. The Reader lays it out as `claude_code_hook`, and only when the headers number the messages 1, 2, 3 without a gap. That stops most forged headers, but not one in the last message: a line in it shaped like the next header (`--- N+1 · … ---`) makes the Reader show the rest of that message as the other speaker's. That is why format 2 exists. No live Claude Code session has used format 1 ([compatibility-matrix.md](compatibility-matrix.md)).

**Chats saved in format 1 stay as they are.** Their revisions are read exactly as before. A chat the first hook began goes on in format 1 to its end, written byte for byte as the first hook wrote it, so its earlier text never changes and every passage marked in it re-anchors exactly; it keeps the weakness above for its later messages too. Every chat that begins after the update is in format 2.

## Timeout and failure behaviour

Every request carries the remaining time budget (`POII_HOOK_TIMEOUT_MS`, default 10 s) as its abort signal. A last-resort guard stops the process 0.5 s after the budget. Every failure is logged to stderr with the prefix `[poii-hook]`, and the exit code is always 0; Claude never sees stderr from a hook that exits 0. Failures include an unreachable or slow API, a refused token, an invalid file, an env file that is refused (see Environment), a missing transcript, a transcript over 100 MB, a message or a version 1 text too large to send, and in version 2 a `429` from POII's rate limit (nothing is retried; the end-of-session check can add what was missed). Asking git about an env file has its own limit of 5 s, within the budget. A capture failure never interrupts the session. In version 1, set the settings `timeout` (in seconds) above the hook's own budget, for example 15 for the default 10 s.

## Removing it

1. Delete the hook entries from the Claude Code settings file.
2. Delete `.poii/capture.json`, or set `"enabled": false`. Either alone stops capture for that project.
3. Revoke the token: in version 2 "Stop saving" where Claude Code is connected in POII; in version 1 on the Tokens page, or `DELETE /v1/tokens/:id`. Capture stops everywhere at once.
4. Optionally, the owner deletes saved chats in POII (`DELETE /v1/sources/:id`, owner only). Version 1's are found by `originKey` prefix `claude-code:` or `origin.importedFrom = claude-code-hook`.

## Claude Code facts this rests on

Read on 2026-12-13 from <https://code.claude.com/docs/en/hooks>:

- Every hook input has `session_id`, `prompt_id` ("Absent until the first user input"), `transcript_path`, `cwd` and `hook_event_name`; most have `permission_mode`; some have `scratchpad_dir` and `effort`; `agent_id` and `agent_type` say when a hook fires in a subagent or a teammate. The transcript "is written asynchronously and may lag the in-memory conversation"; the page does not describe its format.
- `UserPromptSubmit` gets `prompt`, with pasted text that collapsed to a placeholder expanded in place (between `<pasted_content id="…">` lines in sessions that mark pasted text), and `session_title` when the session has one. It also runs on turns Claude Code starts on its own (a scheduled task or `/loop` iteration, a background subagent reporting back, a message from another session); the page names no field that tells them apart. Plain stdout on exit 0 is added to Claude's context; exit 2 blocks the prompt.
- `Stop` gets `last_assistant_message`, `stop_hook_active`, `background_tasks` and `session_crons`; the page advises `last_assistant_message` because the transcript may not include the final message at `Stop` time. `Stop` does not run after a user interrupt; the `Interrupt` event carries `source`, `reason` and `via`, no text.
- `SessionEnd` gets `reason` (`clear`, `resume`, `logout`, `prompt_input_exit`, `other`). Its hooks share a 1.5-second budget, raised to the highest per-hook `timeout` up to 60 seconds, or set by `CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS`.
- `async: true` runs a command hook in the background; its decision fields have no effect, its `timeout` is not enforced once it runs, and in `-p` mode it is killed at teardown.
- Hook types are `command`, `http`, `mcp_tool`, `prompt` and `agent`; an `http` hook posts the event's JSON to a URL and its reply is read as the hook's output.
- In an interactive session, hooks from every settings file wait until the folder's workspace trust is accepted. Hooks run in the terminal, the IDE extensions, the desktop app and cloud sessions; cloud sessions do not read the local `~/.claude/settings.json`.

Not found on the page, and not relied on: whether `prompt_id` changes on a turn Claude Code starts by itself; whether a resumed session keeps its `session_id` (if not, a resumed session is a new saved chat).

## Tests

`infra/scripts/poii-hook.test.mjs` runs in CI's release-policy step and with `pnpm policy:check`. It uses fictional transcripts and hook inputs from `fixtures/claude-code/` (`session.jsonl`, `session-next-turn.jsonl`, `hook-events.json`); secret-like values are generated at run time.
- **Version 2, unit:** the opt-in file, message keys and roles (pinned to `<turn>/prompt` and `<turn>/answer/<12 hex>` within the contract's key pattern), redaction before the key is made, the end-of-session check's reading of the transcript, and the request limits.
- **Version 2, mocked capture route:** an in-process **MOCKED** stub plays `POST /v1/captures/messages` as ADR-0026 §8, §9 and §11 describe it, and refuses any field the hook may not send. It checks that each prompt and answer arrives word for word from the event fields with its key; that nothing else of a hook input reaches it (the transcript path, the full directory, the permission mode, the effort level, the session title, background tasks, scheduled prompts); that secrets stay on the computer; that a forged speaker and an instruction inside a message are sent as that message's text and change nothing; that the end-of-session check adds nothing after a whole session and exactly the missing messages after a gap; never-send; `saves` for one side; a key saved before with other text refused as `changed`; every refusal code logged with its own sentence and nothing of the reply's text; and that the hook exits 0 with nothing on stdout.
- **Version 2, real capture route:** runs when `POII_HOOK_TEST_API_URL` points at an API with the `local-owner` adapter and `POII_CAPTURE_ENABLED=true`, and `POII_HOOK_TEST_CAPTURE_ROUTE=1`. The test connects Claude Code as the owner (`POST /v1/captures/connections`, which shows the capture token once), saves the fixture session word for word, checks the end-of-session check after a gap, answers only, the forged speakers, what the token can reach, that a `propose` token cannot save, and that "Stop saving" stops the hook at once. Nothing is mocked there.
- **Version 1, mocked suite:** the API is a **MOCKED** in-process stub. The env file cases build temporary git repositories, so they need `git`. The file-symlink case is skipped where file symlinks need extra rights (Windows without Developer Mode); Linux CI runs it.
- **Version 1, real-API suite:** runs against a real API when `POII_HOOK_TEST_API_URL` points at one with the `local-owner` adapter. The test mints its own `propose` token. CI runs it in every run of its `verify` job, in its own step, "Claude Code hook against the built API", against the API image the job has just built, started on a fresh database; the step fails if the suite runs no test. CI does not switch saving chats on there, so version 2's real-route suite is run by hand.
- **The text formats:** the unit cases check format 2's quoting (a forged header stays quoted text), format 1 written byte for byte, and that a chat begun in format 1 goes on in it. How the Reader lays both out, the forged header included, is tested in `apps/api/test/reading-layout.unit.test.ts`; their passages in `passages.unit.test.ts` and `passages.api.test.ts`.
