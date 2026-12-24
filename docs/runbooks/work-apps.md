# Work apps: switching them on and connecting each app

For the owner (ADR-0027). POII reads GitHub, Slack, Jira Cloud, Google Drive and a mailbox into sources. It is off until
these steps are done. Never put a key in the repository, an issue or a chat: each goes only into Dokploy or POII's own page.

## 1. Switch the feature on (once per server)

1. On your own computer run `openssl rand -base64 32` and copy the result. Use another value for staging than for production.
2. In Dokploy, open the POII service's environment and set `POII_WORK_APPS_ENABLED=true` and
   `POII_WORK_APPS_ENCRYPTION_KEY=` followed by that result. Redeploy.
3. `GET /health/version` now says `"workApps": "on"`. If it says `refused`, the second value is missing or not complete.
4. Sign in as the owner: **Work apps** is in the menu under your name.

To switch it off, set `POII_WORK_APPS_ENABLED=false` and redeploy. Nothing is read any more; the sources stay.

## 2. Connect an app

Open Work apps, choose the app, fill in the form and press **Check and connect**. POII signs in once and tells you at once
if the key or a place is wrong. Start with one small place and **Read now** before switching on background reading.

| App | What you need | Where to read, on the form |
| --- | --- | --- |
| GitHub | A fine-grained personal access token for the chosen repositories, with Issues: read-only and Pull requests: read-only. An organization may have to approve it. | Repositories as `owner/name` |
| Slack | A Slack app made in your own workspace, installed there. Bot token scopes `channels:history`, `channels:read`, `groups:history`, `groups:read`, `users:read`. The `xoxb-` bot token. Invite the app to each channel. | Channel IDs, such as `C0123456789` |
| Jira Cloud | An API token of an Atlassian account that may browse the projects, and that account's e-mail address. It expires after at most a year. | The site (before `.atlassian.net`) and project keys |
| Google Drive | A Google Cloud project with the Google Drive API on, a service account with a JSON key, and each folder shared with the account's address as Viewer. Some organizations do not allow such keys. | Nothing: it reads what is shared with it |
| Email | An IMAP server on port 993 and an app password. Gmail needs 2-Step Verification for one. Microsoft 365 usually refuses passwords for IMAP. | The server, the user name and folders (in Gmail, labels) |

Give each key only what the table says: POII needs no right to write anywhere.

## 3. When something is wrong

- **Needs attention:** the app refused the key or a place. The page says which. Enter a new key under **Change…**.
- **A key may have leaked:** revoke it in the app itself first, then disconnect it in POII or enter a new one.
- **The server's encryption key was changed or lost:** every connection needs its app's key again. No source is affected.
- **After a restore:** connections are not in a POII backup. Connect the apps again; items already held are recognised.
