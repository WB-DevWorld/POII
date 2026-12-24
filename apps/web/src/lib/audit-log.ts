// The audit log page (ADR-0016 §4): its filters, its links and its words. Pure helpers (test/audit-log.test.ts).
import type { AuditArea } from '@poii/contracts';

/** An action's code in words. Those that read badly on their own have their own words; the rest are the code's words. */
const ACTION_WORDS: Record<string, string> = {
  'auth.signed_in': 'Signed in',
  'auth.signed_out_all': 'Signed out everywhere',
  'auth.signed_out_all_apps': 'Signed out of all connected apps',
  'auth.password_changed': 'Password changed',
  'audit.exported': 'Audit log exported',
  'export.agent_instructions': 'Agent instructions exported',
  'export.context_pack': 'Context pack exported',
  'identity.accesslobby_backchannel_logout': 'Signed out by AccessLobby',
  'identity.accesslobby_link_refused': 'Connecting AccessLobby refused',
  'identity.accesslobby_linked': 'AccessLobby connected',
  'identity.accesslobby_other_person_signed_out': 'Signed out because someone else signed in here',
  'identity.accesslobby_session_ended': 'AccessLobby sign-in ended',
  'identity.accesslobby_session_renewed': 'AccessLobby sign-in renewed',
  'identity.accesslobby_signin_refused': 'AccessLobby sign-in refused',
  'identity.accesslobby_unlinked': 'AccessLobby unlinked',
  'identity.credential_reattached': 'Sign-in attached to the owner again',
  'identity.owner_password_bootstrapped': 'Owner password set up',
  'member.role_set': 'Role set',
  'member.sessions_ended': 'Signed out everywhere by an admin or the owner',
  'workspace.backup': 'Backup made',
};

export function actionWords(action: string): string {
  const words = ACTION_WORDS[action] ?? action.replace(/[._]/g, ' ').replace(/\bai\b/g, 'AI');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export type AuditPlace = { area?: AuditArea; from?: string; to?: string; actorId?: string; cursor?: string };

const AREAS: readonly AuditArea[] = ['access', 'ai', 'out', 'content'];
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** A calendar day that exists (`2026-12-23`), or undefined. */
function dayOf(value: string | undefined): string | undefined {
  if (!value || !/^\d{4}-\d\d-\d\d$/.test(value)) return undefined;
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(value) ? value : undefined;
}

/** What the address asks for; anything that is not a valid filter is left out. */
export function parseAuditPlace(params: Record<string, string | string[] | undefined>): AuditPlace {
  const one = (name: string) => {
    const value = params[name];
    return typeof value === 'string' && value ? value : undefined;
  };
  const area = AREAS.find(a => a === one('area'));
  const from = dayOf(one('from'));
  const to = dayOf(one('to'));
  const actorId = one('actorId');
  const cursor = one('cursor');
  return {
    ...(area ? { area } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}),
    ...(actorId && ID.test(actorId) ? { actorId } : {}), ...(cursor && cursor.length <= 200 ? { cursor } : {}),
  };
}

const query = (values: Record<string, string | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value) search.set(key, value);
  const text = search.toString();
  return text ? `?${text}` : '';
};

/** The filters as the API takes them: whole days in UTC, the last day included. */
function apiFilters({ area, from, to, actorId }: AuditPlace): Record<string, string | undefined> {
  return {
    area, actorId,
    from: from && `${from}T00:00:00Z`,
    to: to && new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000).toISOString(),
  };
}

export const auditApiPath = (place: AuditPlace): string => `/v1/audit${query({ ...apiFilters(place), cursor: place.cursor })}`;
export const auditExportApiPath = (place: AuditPlace, format: 'csv' | 'jsonl'): string => `/v1/audit/export${query({ ...apiFilters(place), format })}`;
export const auditHref = (place: AuditPlace): string => `/settings/audit${query(place)}`;
export const auditExportHref = ({ cursor: _page, ...filters }: AuditPlace, format: 'csv' | 'jsonl'): string =>
  `/settings/audit/export${query({ ...filters, format })}`;
