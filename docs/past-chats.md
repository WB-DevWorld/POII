# Past chats, brought in by themselves

`scripts/poii-past-chats.mjs` runs on your own computer, finds past AI chats there and adds each one to POII as a source. Decision: [ADR-0029](adr/0029-meetings-and-past-chats.md). HTTP: [api.md](api.md#past-chats-adr-0029). It is off by default on both sides.

| Where the chats are | What you do | What happens by itself |
| --- | --- | --- |
| ChatGPT, Claude (claude.ai) | Ask for your data export in their settings, and save the file in one folder. Neither offers a way for a program to fetch past chats. | The ZIP is read, new and changed chats are sent, nothing twice. |
| Claude Code | Name the projects once. | Finished sessions are read from `~/.claude/projects`. A session used in the last 10 minutes waits for the next run. |

## Setting it up

1. On the server, set `POII_PAST_CHATS_ENABLED=true` for `api` and deploy.
2. The script must reach one path of the API, `POST /v1/past-chats`. Route exactly that path to `api`, as for `/health` ([staging-deploy.md, "The connector"](runbooks/staging-deploy.md#the-connector) shows how a path is added and what changes behind Cloudflare). Never route `/v1` as a whole.
3. In POII, **Tokens**: create a token that may add sources (scope `propose`). It cannot confirm, delete or change what may go to AI.
4. On your computer, with Node 24 and this repository, write `~/.poii/past-chats.env`, readable by you alone:

   ```
   POII_API_URL=https://<your POII host>
   POII_TOKEN=<the token>
   ```

5. Write `~/.poii/past-chats.json`. All paths are full paths:

   ```json
   {
     "enabled": true,
     "envFile": "/home/me/.poii/past-chats.env",
     "exportsFolder": "/home/me/AI exports",
     "claudeCodeProjects": ["/home/me/projects/lantern"],
     "redact": ["LNT-[0-9]{6}"],
     "aiAllowed": false
   }
   ```

6. Try it: `node scripts/poii-past-chats.mjs --dry-run` says how many chats it would send, and sends nothing.
7. Run it from your computer's own scheduler, or leave `node scripts/poii-past-chats.mjs --watch` running: it looks every 15 minutes.

**Import → Past chats** in POII lists what arrived. To stop: revoke the token, set `enabled` to `false`, or switch the setting off on the server.

## What is sent and what is not

- **ChatGPT and Claude exports** are sent whole, as with an import by hand: the text of the chats, without pictures and files. Nothing is withheld from them, so a password you typed into a chat arrives with it.
- **Claude Code sessions** are reduced exactly as the [hook](claude-code-hook.md) does: your typed prompts and the final answers. Tool calls, tool output and file contents never leave your computer, and lines that look like secrets, or match `redact`, are withheld. A project with its own `.poii/capture.json` keeps the limits set there.
- Chats arrive as **never send to AI** unless `aiAllowed` is `true`. Making it stricter later applies to chats as they are sent again; loosening is done in POII.
- A chat deleted in POII is not brought back.
- `~/.poii/past-chats-state.json` remembers what was sent, as ids and hashes. Deleting it is harmless.

## Limits

An export unpacks to at most 500 MB per conversations file, and a ZIP over 4 GB must be unpacked first. A Claude Code session over 100 MB, or over 5,000,000 characters once reduced, is left out. If POII cannot be reached, the run stops and the next one goes on from there.
