// Better Auth tables for the `local-signin` adapter (ADR-0009). Changing this file is a gated change.
// Shape follows what Better Auth 1.7 expects for the core schema plus the username plugin, with POII's names:
// tables are prefixed `auth_` (Better Auth `modelName`), columns are snake_case in PostgreSQL while the
// TypeScript keys keep Better Auth's field names (the Drizzle adapter addresses columns by key).
// Better Auth owns the rows: password hashes (its scrypt) live in auth_account.password, sessions in
// auth_session. POII only reads auth_user.actor_id to map the signed-in user to its person actor.
// ADR-0016 slice 1: one sign-in user per person. The owner's user has the synthetic owner email; an invited person's
// user gets a synthetic member address. "Exactly one owner" is now workspace_member_one_owner (schema/people.ts).
import { boolean, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { actor } from './index.js';

const at = (name: string) => timestamp(name, { withTimezone: true });

export const authUser = pgTable('auth_user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** Required by Better Auth; POII stores a synthetic, never-used address (see ADR-0009). */
  email: text('email').notNull().unique('auth_user_email_unique'),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
  /** Username plugin: the login, normalized to lower case. */
  username: text('username').unique('auth_user_username_unique'),
  displayUsername: text('display_username'),
  /**
   * The POII person actor this user signs in as. Set null when a restore removes that actor: the owner's user is
   * re-attached to the restored owner on next use; any other user stays without access.
   */
  actorId: uuid('actor_id').references(() => actor.id, { onDelete: 'set null' }),
  /** Two-factor plugin (ADR-0009 Amendment 1): whether a password sign-in also asks for a code. Off unless the person turns it on. */
  twoFactorEnabled: boolean('two_factor_enabled').notNull().default(false),
});

export const authSession = pgTable('auth_session', {
  id: text('id').primaryKey(),
  expiresAt: at('expires_at').notNull(),
  /** The session token Better Auth signs into the cookie. */
  token: text('token').notNull().unique('auth_session_token_unique'),
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().$onUpdate(() => new Date()),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: text('user_id').notNull().references(() => authUser.id, { onDelete: 'cascade' }),
}, table => [index('auth_session_user_id_idx').on(table.userId)]);

export const authAccount = pgTable('auth_account', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: text('user_id').notNull().references(() => authUser.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: at('access_token_expires_at'),
  refreshTokenExpiresAt: at('refresh_token_expires_at'),
  scope: text('scope'),
  /** Better Auth's scrypt hash for the `credential` provider. */
  password: text('password'),
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().$onUpdate(() => new Date()),
}, table => [index('auth_account_user_id_idx').on(table.userId)]);

export const authVerification = pgTable('auth_verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: at('expires_at').notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
}, table => [index('auth_verification_identifier_idx').on(table.identifier)]);

/**
 * Two-factor plugin (ADR-0009 Amendment 1): one row per person who turned the second step on, or started to
 * (`verified` false until one right code). `secret` and `backup_codes` are encrypted by Better Auth with
 * POII_SESSION_SECRET, so rotating that secret makes them unreadable. The counter and the lock are per account.
 */
export const authTwoFactor = pgTable('auth_two_factor', {
  id: text('id').primaryKey(),
  secret: text('secret').notNull(),
  backupCodes: text('backup_codes').notNull(),
  userId: text('user_id').notNull().unique('auth_two_factor_user_unique').references(() => authUser.id, { onDelete: 'cascade' }),
  verified: boolean('verified').notNull().default(false),
  failedVerificationCount: integer('failed_verification_count').notNull().default(0),
  lockedUntil: at('locked_until'),
});

/** The schema object handed to Better Auth's Drizzle adapter, keyed by model name. */
export const betterAuthSchema = {
  auth_user: authUser,
  auth_session: authSession,
  auth_account: authAccount,
  auth_verification: authVerification,
  auth_two_factor: authTwoFactor,
};

export type AuthUserRow = typeof authUser.$inferSelect;

// #17 AccessLobby OIDC (ADR-0012) -------------------------------------------------------------------
// POII-owned tables (not Better Auth models). identity_link is the explicit, auditable mapping the AccessLobby
// consumer contract v0.1 asks for: (issuer, sub, person.id) -> the owner's sign-in user and actor. It is
// written only by the explicit "Connect AccessLobby" flow and removed only by "Disconnect" (password required).

export const identityLink = pgTable('identity_link', {
  id: uuid('id').primaryKey(),
  /** The AccessLobby issuer exactly as configured and as named in the ID token's `iss`. */
  issuer: text('issuer').notNull(),
  /** The ID token's `sub`: the issuer's subject, not the durable person ID. */
  subject: text('subject').notNull(),
  /** AccessLobby's durable person ID from `GET /v1/me` (`person.id`). */
  personId: text('person_id').notNull(),
  authUserId: text('auth_user_id').notNull().references(() => authUser.id, { onDelete: 'cascade' }),
  /** The POII actor at link time; set null when a restore replaces it and refreshed at the next AccessLobby sign-in. */
  actorId: uuid('actor_id').references(() => actor.id, { onDelete: 'set null' }),
  linkedAt: at('linked_at').notNull().defaultNow(),
  lastSignInAt: at('last_sign_in_at'),
}, table => [
  uniqueIndex('identity_link_issuer_subject_unique').on(table.issuer, table.subject),
  uniqueIndex('identity_link_person_unique').on(table.personId),
  uniqueIndex('identity_link_user_unique').on(table.authUserId),
]);

/** POII sessions created by an AccessLobby sign-in: the ID token (for `id_token_hint`) and the issuer session `sid`. */
export const accessLobbySession = pgTable('accesslobby_session', {
  sessionId: text('session_id').primaryKey().references(() => authSession.id, { onDelete: 'cascade' }),
  issuer: text('issuer').notNull(),
  subject: text('subject').notNull(),
  sid: text('sid'),
  idToken: text('id_token').notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
  // ADR-0012 Amendment 1 (migration 0023, expand only). Every *_ciphertext column is AES-256-GCM sealed with
  // POII_ACCESSLOBBY_ENCRYPTION_KEY, bound to the session id and the column name. A row without a receipt
  // predates the amendment: its session ends at its next request.
  /** AccessLobby's durable person ID from the sign-in's `GET /v1/me`. */
  personId: text('person_id'),
  /** The peer-session receipt (a secret capability; never leaves the server). */
  receiptCiphertext: text('receipt_ciphertext'),
  receiptExpiresAt: at('receipt_expires_at'),
  checkAfterSeconds: integer('check_after_seconds'),
  offlineGraceSeconds: integer('offline_grace_seconds'),
  /** Start of the last status check that answered `active: true` (the sign-in counts as one). */
  lastGoodCheckAt: at('last_good_check_at'),
  nextCheckAt: at('next_check_at'),
  /** A request holds the status check until this time: one check at a time per session. */
  checkClaimedUntil: at('check_claimed_until'),
  accessTokenCiphertext: text('access_token_ciphertext'),
  accessTokenExpiresAt: at('access_token_expires_at'),
  /** Server-side renewal (Amendment 1, item 3): the single-use refresh token and its committed one-use claim. */
  refreshTokenCiphertext: text('refresh_token_ciphertext'),
  refreshClaimedAt: at('refresh_claimed_at'),
  /** The original AccessLobby sign-in, and the absolute deadline fixed from it (never moved). */
  signedInAt: at('signed_in_at'),
  deadlineAt: at('deadline_at'),
}, table => [index('accesslobby_session_sid_idx').on(table.issuer, table.sid)]);

export type IdentityLinkRow = typeof identityLink.$inferSelect;
// end #17 AccessLobby OIDC --------------------------------------------------------------------------
