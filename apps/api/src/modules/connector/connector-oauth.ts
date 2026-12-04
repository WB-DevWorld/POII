// ADR-0015 §13 connector: the OAuth 2.1 authorisation server, as Better Auth's oauth-provider plugin configured for POII.
// Added to the local-signin Better Auth instance only while POII_CONNECTOR_ENABLED=true (adapters/better-auth.identity.ts).
//
// - Authorisation code with PKCE (S256) only; refresh tokens when the client asks for offline_access. No client
//   credentials grant, no implicit flow, no OpenID Connect (no id tokens, no userinfo).
// - Opaque access tokens (disableJwtPlugin): each one is looked up in the database on every MCP request, so revoking a
//   connection, or the token, stops it on the next request. Only their SHA-256 is stored.
// - One protected resource: the MCP endpoint (RFC 8707). Tokens carry it as their audience.
// - Clients are registered by the owner in POII (pre-registered; public with PKCE, or confidential with a secret shown
//   once). Open dynamic registration (RFC 7591) only with POII_CONNECTOR_OPEN_REGISTRATION=true.
// - The browser's sign-in and consent happen on the web app's page (CONNECTOR_WEB_PATH); POII's own endpoint
//   (connector.controller.ts) completes the consent server-side, after checking who may connect.
import { randomBytes } from 'node:crypto';
import { oauthProvider } from '@better-auth/oauth-provider';
import type { ConnectorSettings } from '../../auth/settings.js';
import { OAUTH_MODEL_NAMES } from '../../db/schema/connector.js';

export const CONNECTOR_ACCESS_TOKEN_PREFIX = 'poii_mcp_at_';
export const CONNECTOR_REFRESH_TOKEN_PREFIX = 'poii_mcp_rt_';
export const CONNECTOR_CLIENT_SECRET_PREFIX = 'poii_mcp_cs_';
/** An access token as POII issues it: the prefix, then 32 random bytes in base64url. */
export const CONNECTOR_ACCESS_TOKEN_PATTERN = /^poii_mcp_at_[A-Za-z0-9_-]{43}$/;
/** The web app's page where a person signs in and allows or denies a connector (placeholder until the Design session). */
export const CONNECTOR_WEB_PATH = '/connector/authorize';
/** Scopes the authorisation server accepts. `offline_access` asks for a refresh token; it is not a POII capability. */
export const CONNECTOR_OAUTH_SCOPES = ['read', 'propose', 'offline_access'] as const;
export const OFFLINE_ACCESS = 'offline_access';

/** Better Auth paths (under /v1/auth) reachable over HTTP while the connector is on, besides sign-in's own. */
export function connectorAuthPaths(connector: ConnectorSettings): string[] {
  return ['/oauth2/authorize', '/oauth2/token', '/oauth2/revoke', ...(connector.openRegistration ? ['/oauth2/register'] : [])];
}

/** The only paths where an Authorization header is accepted by Better Auth: `Basic` client authentication, never a bearer. */
export const CLIENT_AUTHENTICATION_PATHS: ReadonlySet<string> = new Set(['/oauth2/token', '/oauth2/revoke']);

const newSecret = () => randomBytes(32).toString('base64url');

export function connectorOAuthPlugin(connector: ConnectorSettings, webBaseUrl: string) {
  const page = `${webBaseUrl.replace(/\/+$/, '')}${CONNECTOR_WEB_PATH}`;
  const scopes = [...CONNECTOR_OAUTH_SCOPES];
  return oauthProvider({
    loginPage: page,
    consentPage: page,
    scopes,
    grantTypes: ['authorization_code', 'refresh_token'],
    // Opaque tokens checked in the database on every request (immediate revocation); no JWKS, no id tokens.
    disableJwtPlugin: true,
    accessTokenExpiresIn: connector.accessTokenSeconds,
    refreshTokenExpiresIn: connector.refreshTokenSeconds,
    resources: [{ identifier: connector.resource, name: 'POII MCP endpoint' }],
    // One resource: every client may ask for it.
    enforcePerClientResources: false,
    allowDynamicClientRegistration: connector.openRegistration,
    allowUnauthenticatedClientRegistration: connector.openRegistration,
    clientRegistrationDefaultScopes: ['read', OFFLINE_ACCESS],
    clientRegistrationAllowedScopes: scopes,
    clientRegistrationDefaultApplicationType: 'infer',
    // Owner-registered public clients (no secret, PKCE) are the default, so discovery names `none` too.
    advertisedMetadata: { token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'] },
    prefix: {
      opaqueAccessToken: CONNECTOR_ACCESS_TOKEN_PREFIX,
      refreshToken: CONNECTOR_REFRESH_TOKEN_PREFIX,
      clientSecret: CONNECTOR_CLIENT_SECRET_PREFIX,
    },
    generateOpaqueAccessToken: newSecret,
    generateRefreshToken: newSecret,
    schema: {
      oauthClient: { modelName: OAUTH_MODEL_NAMES.oauthClient },
      oauthResource: { modelName: OAUTH_MODEL_NAMES.oauthResource },
      oauthClientResource: { modelName: OAUTH_MODEL_NAMES.oauthClientResource },
      oauthRefreshToken: { modelName: OAUTH_MODEL_NAMES.oauthRefreshToken },
      oauthAccessToken: { modelName: OAUTH_MODEL_NAMES.oauthAccessToken },
      oauthConsent: { modelName: OAUTH_MODEL_NAMES.oauthConsent },
      oauthClientAssertion: { modelName: OAUTH_MODEL_NAMES.oauthClientAssertion },
    },
  });
}
