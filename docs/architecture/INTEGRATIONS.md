# Integrations

What POII connects to. Each one is optional: POII works with all of them off. "Tried for real" means against the real service, not a mock. Evidence is in the [compatibility matrix](../compatibility-matrix.md). State on 2026-12-25.

## On `main`

| System | For | Direction | Switched on by | Tried for real? |
| --- | --- | --- | --- | --- |
| Anthropic API | Finding decisions, Ask POII, organising | Out: the previewed text | `POII_AI_ENABLED`, `ANTHROPIC_API_KEY` | Yes, on staging, 2026-11-25 |
| OpenAI API | The same | Out | `POII_AI_ENABLED`, `OPENAI_API_KEY` | **No.** Mocked and recorded replies only |
| AccessLobby | Sign-in, on top of the password | Both, OpenID Connect | `POII_ACCESSLOBBY_*` | Partly, on staging, since 2026-12-21 ([KI-03](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-03)) |
| Claude and ChatGPT through the connector | Reading POII, proposing | In, MCP over HTTPS with OAuth | `POII_CONNECTOR_ENABLED` | **No** |
| Claude Code through `apps/mcp` | Reading POII, proposing | In, MCP on the same computer | A token | Read tools yes. Propose tools no |
| Claude Code hook | Saving a session as a source | In | Installed by the person ([guide](../claude-code-hook.md)) | **No** live session |
| ChatGPT and Claude export files | Import | In, as a file | Always there | With made-up files that follow the format |
| S3-compatible bucket | Encrypted backups | Out | `POII_BACKUP_TARGET=s3` | Yes, from staging, since 2026-12-12 |
| Prometheus | Metrics | Read by the monitoring agent | `POII_METRICS_TOKEN` | Yes, staging, since 2026-12-02 |
| GlitchTip | Error reports | Out | `POII_ERROR_TRACKING_DSN` | Yes, staging, since 2026-12-03 |
| Uptime service | Watches `/health` | Reads | Set up at the service | Staging, reported by the owner |
| MindMesh | Choosing AI models | — | — | Contract only. No code |

## Delivery

| System | For |
| --- | --- |
| GitHub | Code, reviews, checks, records |
| GHCR | Container images, by digest |
| Public ECR mirror | Base images. It has refused downloads at times ([KI-22](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-22)) |
| Dokploy and Traefik | Deploys, certificates, routing. Shared with other products, so releases must not overlap ([L-23](../lessons/LESSONS_LEARNED.md#l-23)) |

## On branches, not part of the product

Slack, GitHub, Jira, Google Drive and email as sources, meeting transcription, past chats, search by meaning, votes, team administration and audit export are open draft pull requests, joined later by saving chats from Claude Code, Claude and ChatGPT as they happen ([#426](https://github.com/WB-DevWorld/POII/pull/426), [#442](https://github.com/WB-DevWorld/POII/pull/442)) ([#402](https://github.com/WB-DevWorld/POII/pull/402) to [#418](https://github.com/WB-DevWorld/POII/pull/418)). Each is meant to be off until switched on. None has been tried against its real service ([KI-09](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-09)).

## Adding one

1. Write an ADR if it adds a provider, a place data goes, or a way in. These are gated.
2. Put it behind a port, with an `off` state that needs no settings.
3. A wrong setting of an optional system must switch off that system only ([L-17](../lessons/LESSONS_LEARNED.md#l-17)).
4. Apply never-send to everything that leaves.
5. Give every call a time limit ([L-21](../lessons/LESSONS_LEARNED.md#l-21)).
6. Try it once for real before building on it ([L-37](../lessons/LESSONS_LEARNED.md#l-37)), and add a row to the compatibility matrix.
