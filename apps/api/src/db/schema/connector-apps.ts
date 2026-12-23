// ADR-0027 work apps: the apps POII reads from (GitHub, Slack, Jira, Google Drive, email). Access data, like
// connector.ts: never in a backup. What a connection brings in is ordinary sources (kind `import`), whose origin names it.
import { sql } from 'drizzle-orm';
import type { WorkAppCounts, WorkAppSettings } from '@poii/contracts';
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { actor, workspace } from './index.js';

const at = (name: string) => timestamp(name, { withTimezone: true });

export const connectorApp = pgTable('connector_app', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
  /** Who connected it. Background reading runs as this person, and only while they hold manage_work_apps. */
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
  app: text('app').notNull(),
  name: text('name').notNull(),
  /** Where it reads (contracts WorkAppSettings). Never a secret. */
  settings: jsonb('settings').$type<WorkAppSettings>().notNull(),
  /** Who the app said the key belongs to, when it was connected. Data, not instructions. */
  account: text('account').notNull(),
  /** The key, sealed with POII_WORK_APPS_ENCRYPTION_KEY and bound to this row. */
  sealedSecret: text('sealed_secret').notNull(),
  /** false = never send to AI, for everything it brings in from now on. */
  aiAllowed: boolean('ai_allowed').notNull().default(false),
  background: boolean('background').notNull().default(false),
  everyMinutes: integer('every_minutes').notNull().default(1440),
  readFrom: at('read_from').notNull(),
  /** How far each place (repository, channel, project, folder) was read, as its adapter left it. */
  cursors: jsonb('cursors').$type<Record<string, Record<string, unknown>>>().notNull().default({}),
  totals: jsonb('totals').$type<WorkAppCounts>().notNull(),
  /** The latest job reading it. No foreign key, as jobs are operational (work.ts). */
  jobId: uuid('job_id'),
  problem: jsonb('problem').$type<{ code: string; message: string }>(),
  /** The app refused the key or a place: background reading waits until the connection is changed. */
  needsAttention: boolean('needs_attention').notNull().default(false),
  lastReadAt: at('last_read_at'),
  /** When background reading is due; null while it is off or waits for attention. */
  nextReadAt: at('next_read_at'),
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow(),
}, table => [
  index('connector_app_workspace_idx').on(table.workspaceId, table.createdAt),
  index('connector_app_creator_idx').on(table.createdByActorId),
  index('connector_app_due_idx').on(table.nextReadAt),
  check('connector_app_kind', sql`${table.app} IN ('github', 'slack', 'jira', 'google_drive', 'email')`),
  check('connector_app_interval', sql`${table.everyMinutes} BETWEEN 15 AND 10080`),
]);

export type ConnectorAppRow = typeof connectorApp.$inferSelect;
