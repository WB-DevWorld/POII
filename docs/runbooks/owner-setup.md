# Owner setup tasks

Only the owner can do these. Each step is short and exact. Keys go into the local `.env` (gitignored) and into GitHub or Dokploy secrets; never paste a key into chat, an issue or a PR.

## 1. Local machine (once)

1. **pnpm.** A stale `pnpm.exe` shim in the nvm shim folder shadows the real pnpm. Either delete `%LOCALAPPDATA%\Author Software\nvm\.nodejs\pnpm.exe`, or move `%APPDATA%\npm` above the nvm folders in the user PATH. Then open a new terminal and run `pnpm --version` (expect 11.19.0).
2. **Node.** Node 25 is first on PATH; CI and images use Node 24 LTS. Optional: run `nvm use 24.21.0` in the terminal you build in. Node 25 works for local development.
3. Everything else is present: Git, Docker Desktop with WSL2, GitHub CLI signed in as the organization owner.

## 2. Bot identity for agent PRs

Done on 10 Oct 2026. The GitHub App `wbdevworld-poii-agent` (App ID 5258365) is installed on `WB-DevWorld/POII` only (installation 169805354). Agents commit and open pull requests as `wbdevworld-poii-agent[bot]`, so the owner is never the author of what the owner approves.

- **Where the key lives.** The App's private key is a PEM file outside the repository on the owner's machine. Its path, the App ID and the installation ID are in the local `.env` as `POII_AGENT_PRIVATE_KEY_PATH`, `POII_AGENT_APP_ID` and `POII_AGENT_INSTALLATION_ID` (see `.env.example`). Never paste the key into chat, an issue or a PR.
- **GitHub secrets.** Repository secrets `POII_AGENT_APP_ID` and `POII_AGENT_APP_PRIVATE_KEY` and the repository variable `POII_AGENT_INSTALLATION_ID` exist for workflows that need to act as the bot.
- **How agents use it.** `scripts/agent-token.mjs` turns the key into a one-hour installation token. `GH_TOKEN=$(node scripts/agent-token.mjs) gh pr create ...` opens a PR as the bot; the repo-local git credential helper (see the script header) pushes as the bot. The checkout's git identity is `wbdevworld-poii-agent[bot] <340397344+wbdevworld-poii-agent[bot]@users.noreply.github.com>`.
- **Permissions the App needs.** Contents read/write, Pull requests read/write, Issues read/write, Workflows read/write, Metadata read. Without Workflows the bot cannot push a change to `.github/workflows/`. When a permission is added to the App, accept it on the installation (Organization settings → Third-party access → GitHub Apps → the App → review the pending request).
- **Gates that depend on it.** The `Protect main` ruleset requires code-owner review and the `production-gated` environment has prevent-self-review on, so the owner's approval is a real second identity. Rotating the key: generate a new one in the App settings, replace the PEM file and the `POII_AGENT_APP_PRIVATE_KEY` secret, delete the old key.

## 3. Anthropic Console

1. Claim the Max plan's monthly API credits in the Console billing page.
2. Create a key named `poii-staging`, set a monthly spend limit of USD 20, scope it to a `POII` workspace if workspaces are available.
3. Put it in local `.env` as `ANTHROPIC_API_KEY` and in the Dokploy staging environment as the same name.

## 4. OpenAI

1. Create a project `POII`, set a monthly budget of USD 20 with a hard limit.
2. Create a project key `poii-staging`.
3. Put it in local `.env` as `OPENAI_API_KEY` and in the Dokploy staging environment.

## 5. Dokploy on the existing Hetzner capacity

1. Create project `POII` with environments `staging` and `production`.
2. Create a Compose service per environment from `compose.dokploy.yaml` (Isolated Deployment off), pointing at this repository.
3. Create an API token scoped to the POII project; store it as the GitHub environment secret `DOKPLOY_TOKEN` for `staging` and the Dokploy URL as `DOKPLOY_URL`.
4. Add GHCR pull credentials in Dokploy (a read-only PAT with `read:packages`) so the images can be pulled.
5. Domains: `poii-staging.<your domain>` and `poii.<your domain>` on the same server, HTTPS via Dokploy's Domains tab. Tell the agent the exact hostnames.

## 6. Backup target

Backups are encrypted with age before they leave the server (ADR-0015 §8): the server holds only your public key; you keep the private key offline. The full steps, in plain words, are in `backup-and-restore-drill.md` §7:

1. Make an age key pair on your own computer (`age-keygen`, or `pnpm --filter @poii/api backup:age keygen`) and keep the private key offline (a password manager and a paper copy).
2. Create a Backblaze B2 bucket in the EU region with versioning (B2's default) and a 30-day lifecycle rule, and an application key that can write but not delete (`listBuckets,listFiles,writeFiles`).
3. Set `POII_BACKUP_TARGET=s3`, the `POII_BACKUP_S3_*` values (endpoint, region, bucket, prefix, key ID, application key) and `POII_BACKUP_AGE_RECIPIENTS` (your public key) as Dokploy environment variables, and add the schedule.
4. Run the first real drill with your private key given at that moment, on your own computer. The restore drill runs against staging before production activation.

## 7. GitHub repository settings (one-time, done by the agent on your account)

The agent sets: squash-only merges, delete branch on merge, auto-merge allowed, secret-scanning push protection, Dependabot alerts, the `main` ruleset requiring the CI checks, and the `production-gated` environment with you as required reviewer. Review them under Settings → Rules and Settings → Environments.

## 8. AccessLobby client registration (M3)

The agent prepares the exact client request (callback, logout and backchannel URLs, PKCE, audience). You approve it in AccessLobby; the agent never changes AccessLobby.

The request is `accesslobby-client-registration.md` in this folder (ADR-0012): client ids, exact redirect, post-logout and back-channel URLs on the web origin, PKCE S256, audience mapper, scope, expected claims, and paste-ready inputs for AccessLobby's own tooling. After it is applied, set `POII_ACCESSLOBBY_ISSUER`, `POII_ACCESSLOBBY_CLIENT_ID` and `POII_ACCESSLOBBY_API_URL` (see `.env.example`).

## 9. A forgotten password

**Someone else in your workspace** forgot theirs: make them a password reset link and pass it on yourself (docs/api.md, "Changing and resetting a password"). It works once, for one hour, and signs them out everywhere.

**You, the owner**, forgot yours: use the server. POII sends no email, and `POII_OWNER_BOOTSTRAP_PASSWORD` does nothing once your sign-in exists. Whoever can do this already controls the server. Work in the server's own shell, not in a Dokploy schedule: a schedule keeps the output, and the output holds the link.

1. Find the API container: `docker ps --format '{{.Names}}'`.
2. Make a one-time link:

   ```bash
   docker exec <api container> node dist/password-reset-cli.js
   ```

   It prints a link on POII's own address. Open it in your browser within an hour and choose the new password. A new link ends the one before it.
3. Or set the password at once, without a link. It is read from standard input; never write it in the command itself, where the shell history and the process list keep it:

   ```bash
   read -rs NEW_PASSWORD && printf '%s' "$NEW_PASSWORD" | docker exec -i <api container> node dist/password-reset-cli.js --password-stdin; unset NEW_PASSWORD
   ```

4. Sign in with your login (`POII_OWNER_LOGIN`, `owner` unless it was set otherwise) and the new password.

Both end every session of yours and are in the audit log as made on the server. Owner tokens and connected assistants keep working: if someone else may have known the old password, revoke them on Tokens and Assistants too. On your own computer the command is `pnpm --filter @poii/api password:reset`, with the API's environment. "This POII has no owner with a password yet" means the API never started with `POII_OWNER_BOOTSTRAP_PASSWORD`.
