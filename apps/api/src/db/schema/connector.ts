// The connector (ADR-0015 §13): POII as an OAuth 2.1 authorisation server for one MCP resource. Changing this file is a
// gated change.
//
// The auth_oauth_* tables are Better Auth's, in the shape @better-auth/oauth-provider 1.7 expects, with POII's names as
// for auth_* (schema/auth.ts): tables prefixed `auth_`, snake_case columns, TypeScript keys equal to Better Auth's field
// names (its Drizzle adapter addresses columns by key). Better Auth owns their rows: registered clients, consents, and
// the SHA-256 (base64url) of every access and refresh token; a token itself is never stored. Like auth_*, they are not
// workspace data and carry no workspace id; their foreign keys to auth_user and auth_session cascade or clear as
// Better Auth expects.
//
// connector_grant is POII's own (ADR-0016 §1: workspace id and creator actor): one row per connection a person allowed,
// naming the assistant actor every call through it is attributed to. A token works only while its grant is active
// (modules/connector). Foreign keys cascade with the workspace and its actors, as for share links, so a restore (which
// replaces the bootstrap workspace) removes every connection and the connectors must be connected again.
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { authSession, authUser } from './auth.js';
import { actor, workspace } from './index.js';

const at = (name: string) => timestamp(name, { withTimezone: true });

export const authOauthClient = pgTable('auth_oauth_client', {
  id: text('id').primaryKey(),
  clientId: text('client_id').notNull().unique('auth_oauth_client_client_id_unique'),
  /** Encrypted with the session secret (Better Auth `storeClientSecret: "encrypted"`); null for a public client. */
  clientSecret: text('client_secret'),
  clientDiscoveryId: text('client_discovery_id'),
  disabled: boolean('disabled').default(false),
  skipConsent: boolean('skip_consent'),
  enableEndSession: boolean('enable_end_session'),
  subjectType: text('subject_type'),
  scopes: text('scopes').array(),
  clientCredentialsScopes: text('client_credentials_scopes').array().default(sql`'{}'::text[]`),
  userId: text('user_id').references(() => authUser.id, { onDelete: 'cascade' }),
  createdAt: at('created_at'),
  updatedAt: at('updated_at'),
  name: text('name'),
  uri: text('uri'),
  icon: text('icon'),
  contacts: text('contacts').array(),
  tos: text('tos'),
  policy: text('policy'),
  softwareId: text('software_id'),
  softwareVersion: text('software_version'),
  softwareStatement: text('software_statement'),
  redirectUris: text('redirect_uris').array().notNull(),
  postLogoutRedirectUris: text('post_logout_redirect_uris').array(),
  backchannelLogoutUri: text('backchannel_logout_uri'),
  backchannelLogoutSessionRequired: boolean('backchannel_logout_session_required'),
  tokenEndpointAuthMethod: text('token_endpoint_auth_method'),
  applicationType: text('application_type'),
  jwks: text('jwks'),
  jwksUri: text('jwks_uri'),
  grantTypes: text('grant_types').array(),
  responseTypes: text('response_types').array(),
  requirePKCE: boolean('require_pkce'),
  dpopBoundAccessTokens: boolean('dpop_bound_access_tokens').default(false),
  referenceId: text('reference_id'),
  metadata: jsonb('metadata'),
}, table => [index('auth_oauth_client_user_id_idx').on(table.userId)]);

/** The protected resources (RFC 8707). POII has one: its MCP endpoint, seeded by Better Auth at start. */
export const authOauthResource = pgTable('auth_oauth_resource', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull().unique('auth_oauth_resource_identifier_unique'),
  name: text('name').notNull(),
  accessTokenTtl: integer('access_token_ttl'),
  refreshTokenTtl: integer('refresh_token_ttl'),
  signingAlgorithm: text('signing_algorithm'),
  signingKeyId: text('signing_key_id'),
  allowedScopes: text('allowed_scopes').array(),
  customClaims: jsonb('custom_claims'),
  dpopBoundAccessTokensRequired: boolean('dpop_bound_access_tokens_required').default(false),
  disabled: boolean('disabled').default(false),
  createdAt: at('created_at'),
  updatedAt: at('updated_at'),
  policyVersion: integer('policy_version').default(1),
  metadata: jsonb('metadata'),
});

export const authOauthClientResource = pgTable('auth_oauth_client_resource', {
  id: text('id').primaryKey(),
  clientId: text('client_id').notNull().references(() => authOauthClient.clientId, { onDelete: 'cascade' }),
  resourceId: text('resource_id').notNull().references(() => authOauthResource.identifier, { onDelete: 'cascade' }),
  metadata: jsonb('metadata'),
  createdAt: at('created_at'),
}, table => [
  uniqueIndex('auth_oauth_client_resource_unique').on(table.clientId, table.resourceId),
  index('auth_oauth_client_resource_resource_idx').on(table.resourceId),
]);

/** Refresh tokens: `token` is the SHA-256 (base64url) of the token without its prefix. */
export const authOauthRefreshToken = pgTable('auth_oauth_refresh_token', {
  id: text('id').primaryKey(),
  token: text('token').notNull().unique('auth_oauth_refresh_token_token_unique'),
  clientId: text('client_id').notNull().references(() => authOauthClient.clientId, { onDelete: 'cascade' }),
  sessionId: text('session_id').references(() => authSession.id, { onDelete: 'set null' }),
  userId: text('user_id').notNull().references(() => authUser.id, { onDelete: 'cascade' }),
  referenceId: text('reference_id'),
  authorizationCodeId: text('authorization_code_id'),
  resources: text('resources').array(),
  requestedUserInfoClaims: text('requested_user_info_claims').array(),
  expiresAt: at('expires_at').notNull(),
  createdAt: at('created_at').notNull(),
  revoked: at('revoked'),
  rotatedAt: at('rotated_at'),
  rotationReplayResponse: text('rotation_replay_response'),
  rotationReplayExpiresAt: at('rotation_replay_expires_at'),
  authTime: at('auth_time'),
  confirmation: jsonb('confirmation'),
  scopes: text('scopes').array().notNull(),
}, table => [
  index('auth_oauth_refresh_token_client_id_idx').on(table.clientId),
  index('auth_oauth_refresh_token_session_id_idx').on(table.sessionId),
  index('auth_oauth_refresh_token_user_id_idx').on(table.userId),
  index('auth_oauth_refresh_token_authorization_code_id_idx').on(table.authorizationCodeId),
]);

/** Opaque access tokens: `token` is the SHA-256 (base64url) of the token without its prefix. */
export const authOauthAccessToken = pgTable('auth_oauth_access_token', {
  id: text('id').primaryKey(),
  token: text('token').notNull().unique('auth_oauth_access_token_token_unique'),
  clientId: text('client_id').notNull().references(() => authOauthClient.clientId, { onDelete: 'cascade' }),
  sessionId: text('session_id').references(() => authSession.id, { onDelete: 'set null' }),
  userId: text('user_id').references(() => authUser.id, { onDelete: 'cascade' }),
  referenceId: text('reference_id'),
  authorizationCodeId: text('authorization_code_id'),
  resources: text('resources').array(),
  requestedUserInfoClaims: text('requested_user_info_claims').array(),
  refreshId: text('refresh_id').references(() => authOauthRefreshToken.id, { onDelete: 'cascade' }),
  expiresAt: at('expires_at').notNull(),
  createdAt: at('created_at').notNull(),
  revoked: at('revoked'),
  confirmation: jsonb('confirmation'),
  scopes: text('scopes').array().notNull(),
}, table => [
  index('auth_oauth_access_token_client_id_idx').on(table.clientId),
  index('auth_oauth_access_token_session_id_idx').on(table.sessionId),
  index('auth_oauth_access_token_user_id_idx').on(table.userId),
  index('auth_oauth_access_token_authorization_code_id_idx').on(table.authorizationCodeId),
  index('auth_oauth_access_token_refresh_id_idx').on(table.refreshId),
]);

export const authOauthConsent = pgTable('auth_oauth_consent', {
  id: text('id').primaryKey(),
  clientId: text('client_id').notNull().references(() => authOauthClient.clientId, { onDelete: 'cascade' }),
  userId: text('user_id').references(() => authUser.id, { onDelete: 'cascade' }),
  referenceId: text('reference_id'),
  resources: text('resources').array(),
  requestedUserInfoClaims: text('requested_user_info_claims').array(),
  scopes: text('scopes').array().notNull(),
  createdAt: at('created_at').notNull(),
  updatedAt: at('updated_at').notNull(),
}, table => [
  index('auth_oauth_consent_client_id_idx').on(table.clientId),
  index('auth_oauth_consent_user_id_idx').on(table.userId),
]);

/** Replay protection for private_key_jwt client assertions (not offered by POII; the table exists for the plugin). */
export const authOauthClientAssertion = pgTable('auth_oauth_client_assertion', {
  id: text('id').primaryKey(),
  expiresAt: at('expires_at').notNull(),
});

/** Better Auth model names of the tables above, handed to the plugin's `schema` option and to the Drizzle adapter. */
export const OAUTH_MODEL_NAMES = {
  oauthClient: 'auth_oauth_client',
  oauthResource: 'auth_oauth_resource',
  oauthClientResource: 'auth_oauth_client_resource',
  oauthRefreshToken: 'auth_oauth_refresh_token',
  oauthAccessToken: 'auth_oauth_access_token',
  oauthConsent: 'auth_oauth_consent',
  oauthClientAssertion: 'auth_oauth_client_assertion',
} as const;

/** The schema object for Better Auth's Drizzle adapter, keyed by model name (added to betterAuthSchema when the connector is on). */
export const oauthAuthSchema = {
  auth_oauth_client: authOauthClient,
  auth_oauth_resource: authOauthResource,
  auth_oauth_client_resource: authOauthClientResource,
  auth_oauth_refresh_token: authOauthRefreshToken,
  auth_oauth_access_token: authOauthAccessToken,
  auth_oauth_consent: authOauthConsent,
  auth_oauth_client_assertion: authOauthClientAssertion,
};

/**
 * One connection a person allowed: a client, acting through the connector, for one sign-in user. Every MCP call through
 * it is attributed to `assistantActorId` (kind ai_assistant, "<client name>, through the connector", model not stated).
 * Scopes are `read` and `propose` only. Revoking sets revoked_at (the row is kept for history), revokes the assistant
 * actor and every token of the client for that user; the next request with any of them answers 401.
 */
export const connectorGrant = pgTable('connector_grant', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
  /** The person who allowed the connection (ADR-0016 §1 creator). Must still hold manage_connectors for it to work. */
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
  /** The ai_assistant actor calls are attributed to; one per grant. */
  assistantActorId: uuid('assistant_actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
  clientId: text('client_id').notNull().references(() => authOauthClient.clientId, { onDelete: 'cascade' }),
  /** The Better Auth user who consented (the person's sign-in user). */
  authUserId: text('auth_user_id').notNull().references(() => authUser.id, { onDelete: 'cascade' }),
  /** The client's name when it was connected, as the person saw it. */
  clientName: text('client_name').notNull(),
  scopes: text('scopes').array().notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
  lastUsedAt: at('last_used_at'),
  revokedAt: at('revoked_at'),
  revokedByActorId: uuid('revoked_by_actor_id').references(() => actor.id, { onDelete: 'set null' }),
}, table => [
  uniqueIndex('connector_grant_assistant_unique').on(table.assistantActorId),
  // At most one active connection per client and sign-in user in a workspace.
  uniqueIndex('connector_grant_active_unique').on(table.workspaceId, table.clientId, table.authUserId).where(sql`${table.revokedAt} IS NULL`),
  index('connector_grant_workspace_idx').on(table.workspaceId, table.createdAt),
  index('connector_grant_client_idx').on(table.clientId),
  index('connector_grant_creator_idx').on(table.createdByActorId),
  check('connector_grant_scopes', sql`${table.scopes} <@ ARRAY['read', 'propose']::text[] AND cardinality(${table.scopes}) > 0`),
]);

export type ConnectorGrantRow = typeof connectorGrant.$inferSelect;
export type AuthOauthClientRow = typeof authOauthClient.$inferSelect;
