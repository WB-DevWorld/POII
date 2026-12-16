# Registering POII with AccessLobby

POII never registers or changes its own AccessLobby client: that changes another peer. AccessLobby's project registers POII through its first-party registry, staging first, following its own runbook (`docs/runbooks/register-poii.md` in the AccessLobby repository). This page lists the values POII needs registered and what the owner sets on POII afterwards (ADR-0012 and its Amendment 1). The older manual path (`render-client.py`, `kcadm.sh`, `ALLOWED_CLIENT_IDS`) is legacy and is not used for POII.

## 1. The values to register (one client per environment)

| Field | Staging | Production |
| --- | --- | --- |
| Client ID | `poii-staging` | `poii` |
| Name on AccessLobby's sign-in pages | POII | POII |
| Callback URL (exact) | `https://poii-staging.cetechbpa.com/signin/accesslobby/callback` | `https://poii.cetechbpa.com/signin/accesslobby/callback` |
| Sign-out return URL (exact) | `https://poii-staging.cetechbpa.com/signin/accesslobby/signed-out` | `https://poii.cetechbpa.com/signin/accesslobby/signed-out` |
| Back-channel logout URL (POII verifies logout tokens) | `https://poii-staging.cetechbpa.com/signin/accesslobby/backchannel-logout` | `https://poii.cetechbpa.com/signin/accesslobby/backchannel-logout` |
| Visibility / admission | `hidden` / `authenticated_open` (POII's own link check refuses anyone not linked) | same |
| DNS proof (TXT, published by the owner) | `_accesslobby-verify.poii-staging.cetechbpa.com` | `_accesslobby-verify.poii.cetechbpa.com` |
| Client authentication | confidential, `client_secret_basic`, PKCE S256 kept | same, with its own secret |
| AccessLobby issuer | `https://stagingiam.accesslobby.com/realms/accesslobby-first-party` | `https://accounts.accesslobby.com/realms/accesslobby-first-party` |
| AccessLobby API | `https://stagingapi.accesslobby.com` | `https://api.accesslobby.com` |
| AccessLobby web | `https://staging.accesslobby.com` | `https://app.accesslobby.com` |

Production is registered only after AccessLobby production is verified, POII production is live, the staging checks below pass, and the owner says yes. Never reuse the staging client or secret in production.

## 2. What POII asks for and checks

- Authorization Code with PKCE S256, `state` and `nonce`; scope `openid email`. POII reads only the signed `email_verified` (it must be `true`) and never reads, stores, matches or links the address.
- ID token: RS256 from the discovery JWKS; exact `iss`; `aud` and `azp` = the client; `sub`; `nonce`; `sid`; for Connect a fresh `auth_time` (`prompt=login`, `max_age=0`).
- Access token: RS256; `aud` is the string `accesslobby-api` or a list containing it (both forms are accepted); `azp` = the client; the same `sub` and `sid`.
- `GET /v1/me` with `x-accesslobby-session-receipt: 1` (a valid receipt is required), `GET /v1/application-entry`, `POST /v1/peer-sessions/status`, `POST /v1/session/end` or `/v1/peer-sessions/end`, and single-use refresh tokens for server-side renewal (capped at 30 days from the original sign-in).
- Peer guide §15, rules 7 and 8: a reused `sid` with a later `auth_time` is let through; `401 invalid_peer_session` (status) and `401 session_ended` (`/v1/me`) are sign-outs that keep the account, and the next sign-in uses `prompt=login`.

## 3. After AccessLobby has registered the client (owner)

1. Generate the client secret on the POII side first (at least 32 random bytes) and set it as `POII_ACCESSLOBBY_CLIENT_SECRET` in the POII API's Dokploy environment; AccessLobby's IAM administrator then copies the same secret into the client (AccessLobby's `confidential-client-secret.md`). Never put a secret in chat, an issue, a screenshot or Git.
2. Set on the POII **API** service (not in Git): `POII_ACCESSLOBBY_ISSUER`, `POII_ACCESSLOBBY_CLIENT_ID`, `POII_ACCESSLOBBY_API_URL`, `POII_ACCESSLOBBY_WEB_URL`, `POII_ACCESSLOBBY_ENCRYPTION_KEY` (`openssl rand -base64 32`; changing it later ends every AccessLobby session). `POII_IDENTITY_ADAPTER` stays `local-signin`. `WEB_BASE_URL` must be the origin of the registered URLs.
3. Restart the API. Sign in with the POII password, open **Account**, choose **Connect AccessLobby** and sign in at AccessLobby. The Account page then shows the AccessLobby person ID.
4. Run the staging test plan of AccessLobby's integration brief for POII (section 4) and record each result in `CURRENT-WORK.md`: commit, issuer, client ID, time and outcome, without tokens or personal data.

## 4. Limits and rollback

- Back-channel logout cannot reach a local POII from AccessLobby's containers; test it on staging. Delivery is best effort; receipts cover the gap within about 30 seconds of the person's next request.
- Only the owner can link today (ADR-0016 slice 1); members linking is a later decision.
- Rollback: unset `POII_ACCESSLOBBY_ISSUER` and restart the API. The AccessLobby endpoints disappear (404), the link stays, password sign-in is unchanged. Suspending the client is AccessLobby's operation.
