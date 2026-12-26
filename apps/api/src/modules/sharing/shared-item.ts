// What a share link shows (ADR-0016 §6, ADR-0015 §9): the item, read inside the link's workspace only, at the moment
// the link is opened. Never-send material is left out entirely unless the link includes it: a record derived from a
// never-send source (the AI-context definition of "derived": its stored flag, or any live evidence citing a never-send
// source, checked on every read), a never-send source, and their quoted passages. What is left out is counted in
// `withheld`, never shown as a title. The answer holds what the page shows and nothing for workspace navigation: no
// workspace name, no actor ids (people by display name only), no ids of sources, revisions, evidence or projects.
import {
  CONTEXT_PACK_FORMAT, ContextPackResponse,
  type ApprovalView, type EvidenceView, type Locator, type RecordSummary, type SharedApproval, type SharedDecision,
  type SharedEvidence, type SharedItem, type SharedMark, type SharedRecord, type ShareLinkKind,
} from '@poii/contracts';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { neverSendRecordIds, neverSendSourceIds } from '../../ai/disclosure.js';
import { AppError } from '../../common/errors.js';
import { iso } from '../../common/util.js';
import { exportRun, project, record, recordEvidence, recordVersion, actor, source, sourceRevision } from '../../db/schema/index.js';
import type { ExportRunRow, Exec, RecordRow, SourceRow } from '../../db/types.js';
import { readingLayout } from '../../domain/reading-layout.js';
import type { StoragePort } from '../../ports/storage.js';
import { loadApprovals, loadEvidence, toSummaries } from '../records/records.repository.js';
import { revisionPartsOf, revisionsOf } from '../sources/sources.repository.js';
import { placesOf } from '../views/as-of.js';
import { currentDecisionsOf, currentRecordRows, OPEN_QUESTIONS_LIMIT, replacedChain } from '../views/views.service.js';

/** What a link points at, as stored. */
export interface ShareTarget {
  workspaceId: string;
  kind: ShareLinkKind;
  targetId: string | null;
  projectId: string | null;
}

/** The target, loaded; null when it no longer exists (deleted). */
export type LoadedTarget =
  | { kind: 'conversation'; source: SourceRow }
  | { kind: 'story'; record: RecordRow }
  | { kind: 'picture'; projectId: string | null; projectName: string | null }
  | { kind: 'context_pack'; run: ExportRunRow; pack: ContextPackResponse };

/** Why a target is itself never-send (the details of 409 share_never_send), or null. */
export type NeverSendReason =
  | { reason: 'never_send_source'; sourceId: string }
  | { reason: 'derived_record'; recordId: string }
  | { reason: 'pack_touches_never_send'; exportRunId: string; sourceIds: string[]; recordIds: string[] };

export const targetGone = () => new AppError(410, 'share_link_target_gone', 'The shared item was deleted');
export const shareWithheld = () =>
  new AppError(410, 'share_link_withheld', 'The shared item was marked never send since this link was made, and this link does not include never-send material');

/** True for an export run that is a stored context pack (not a backup, not the agent-instructions export). */
export function isContextPack(run: Pick<ExportRunRow, 'kind' | 'manifest'>): boolean {
  return run.kind === 'context_pack' && (run.manifest as { format?: unknown } | null)?.format === CONTEXT_PACK_FORMAT;
}

/**
 * Loads a link's target inside its workspace. Null when it is gone: deleted, or (a context pack) its stored file can no
 * longer be read. `notAPack` is called for an export run that is not a stored context pack.
 */
export async function loadTarget(exec: Exec, storage: StoragePort, target: ShareTarget, notAPack: (run: ExportRunRow) => never): Promise<LoadedTarget | null> {
  const ws = target.workspaceId;
  switch (target.kind) {
    case 'conversation': {
      if (!target.targetId) return null;
      const row = (await exec.select().from(source).where(and(eq(source.id, target.targetId), eq(source.workspaceId, ws))))[0];
      return row ? { kind: 'conversation', source: row } : null;
    }
    case 'story': {
      if (!target.targetId) return null;
      const row = (await exec.select().from(record).where(and(eq(record.id, target.targetId), eq(record.workspaceId, ws))))[0];
      return row ? { kind: 'story', record: row } : null;
    }
    case 'picture': {
      if (!target.projectId) return { kind: 'picture', projectId: null, projectName: null };
      const row = (await exec.select({ name: project.name }).from(project).where(and(eq(project.id, target.projectId), eq(project.workspaceId, ws))))[0];
      return row ? { kind: 'picture', projectId: target.projectId, projectName: row.name } : null;
    }
    case 'context_pack': {
      if (!target.targetId) return null;
      const run = (await exec.select().from(exportRun).where(and(eq(exportRun.id, target.targetId), eq(exportRun.workspaceId, ws))))[0];
      if (!run) return null;
      if (!isContextPack(run)) notAPack(run);
      const bytes = run.storageKey ? await storage.get(run.storageKey) : null;
      if (!bytes) return null;
      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.from(bytes).toString('utf8'));
      } catch {
        return null;
      }
      const pack = ContextPackResponse.safeParse(parsed);
      return pack.success ? { kind: 'context_pack', run, pack: pack.data } : null;
    }
  }
}

/**
 * Whether the target itself is never-send material: a never-send source, a record derived from one, or a context pack
 * touching never-send material (a source it includes, or names by title, is never-send now, or a record it holds is
 * derived now). A picture never is: its never-send records are left out one by one.
 */
export async function neverSendReason(exec: Exec, workspaceId: string, loaded: LoadedTarget): Promise<NeverSendReason | null> {
  switch (loaded.kind) {
    case 'conversation':
      return loaded.source.aiAllowed ? null : { reason: 'never_send_source', sourceId: loaded.source.id };
    case 'story':
      return (await neverSendRecordIds(exec, [loaded.record.id])).size ? { reason: 'derived_record', recordId: loaded.record.id } : null;
    case 'picture':
      return null;
    case 'context_pack': {
      const manifest = loaded.pack.manifest;
      // Included sources, and excluded ones the pack names by title (an archived or filtered source of a person pack).
      const named = [...manifest.included, ...manifest.excluded.filter(s => s.title !== null)].map(s => s.sourceId);
      const sourceIds = [...await neverSendSourceIds(exec, workspaceId, named)].sort();
      const held = ((loaded.pack.json as { records?: Array<{ id?: unknown }> }).records ?? [])
        .map(r => r.id).filter((id): id is string => typeof id === 'string');
      const recordIds = [...await neverSendRecordIds(exec, held)].sort();
      return sourceIds.length || recordIds.length
        ? { reason: 'pack_touches_never_send', exportRunId: loaded.run.id, sourceIds, recordIds }
        : null;
    }
  }
}

// ----- shaping ---------------------------------------------------------------------------------

export function sharedRecord(s: RecordSummary): SharedRecord {
  return {
    kind: s.kind, title: s.title, reviewState: s.reviewState, lifecycleStatus: s.lifecycleStatus,
    statedRole: s.statedRole, statementMode: s.statementMode, statedByDisplayName: s.statedByDisplayName,
    recordedAt: s.recordedAt, effectiveAt: s.effectiveAt, effectiveAtStatus: s.effectiveAtStatus,
    observedAt: s.observedAt, observedAtStatus: s.observedAtStatus,
  };
}

export function sharedApproval(a: ApprovalView): SharedApproval {
  return { approvedByDisplayName: a.approvedByDisplayName, authority: a.authority, approvedAt: a.approvedAt, note: a.note };
}

/**
 * One quoted passage as a guest reads it. ADR-0025 §3, §7: a passage of a file names its place, as its locator does (a
 * deleted source's evidence keeps it, as in context packs); a text source's evidence is unchanged. Callers leave out a
 * never-send source's evidence, and its place with it, unless the link includes never-send material.
 */
export function sharedEvidence(e: EvidenceView): SharedEvidence {
  return {
    sourceTitle: e.available ? e.sourceTitle : null, revisionNo: e.revisionNo, role: e.role, anchorResult: e.anchorResult,
    available: e.available, startLine: e.locator.startLine, endLine: e.locator.endLine,
    ...(e.locator.place ? { place: e.locator.place } : {}),
    excerpt: e.locator.excerpt,
  };
}

/** The stored pack without actor ids (who said and who confirmed stay, by display name). */
export function packWithoutActorIds(pack: ContextPackResponse): ContextPackResponse {
  const json = structuredClone(pack.json) as Record<string, unknown> & { records?: unknown };
  if (Array.isArray(json.records)) {
    for (const r of json.records as Array<{ attribution?: Record<string, unknown>; approvals?: Array<Record<string, unknown>> }>) {
      if (r?.attribution && typeof r.attribution === 'object') delete r.attribution.statedByActorId;
      if (Array.isArray(r?.approvals)) for (const a of r.approvals) if (a && typeof a === 'object') delete a.approvedByActorId;
    }
  }
  return { ...pack, json };
}

async function summariesOf(exec: Exec, workspaceId: string, ids: string[]): Promise<Map<string, RecordSummary>> {
  if (!ids.length) return new Map();
  const rows = await exec.select().from(record).where(and(eq(record.workspaceId, workspaceId), inArray(record.id, ids)));
  return new Map((await toSummaries(exec, rows)).map(s => [s.id, s]));
}

/** Confirmed successors, nearest first (as a record's detail lists them). */
async function confirmedSuccessorIds(exec: Exec, workspaceId: string, id: string): Promise<string[]> {
  const chain: string[] = [];
  const seen = new Set([id]);
  let current = id;
  for (;;) {
    const next = (await exec.select({ id: record.id }).from(record)
      .where(and(eq(record.workspaceId, workspaceId), eq(record.supersedesRecordId, current), eq(record.reviewState, 'confirmed')))
      .orderBy(desc(record.recordedAt), desc(record.id)).limit(1))[0];
    if (!next || seen.has(next.id)) return chain;
    chain.push(next.id);
    seen.add(next.id);
    current = next.id;
  }
}

/** Builds the shared item. `includeNeverSend`: show everything; otherwise never-send material is left out and counted. */
export async function buildSharedItem(
  exec: Exec, workspaceId: string, loaded: LoadedTarget, includeNeverSend: boolean, expiresAt: Date,
): Promise<SharedItem> {
  const withheld = new Set<string>();
  /** Of these record ids, the ones that may be shown; the others are counted as withheld. */
  const shown = async (ids: string[]): Promise<Set<string>> => {
    if (includeNeverSend) return new Set(ids);
    const derived = await neverSendRecordIds(exec, ids);
    for (const id of derived) withheld.add(id);
    return new Set(ids.filter(id => !derived.has(id)));
  };
  const common = () => ({ expiresAt: expiresAt.toISOString(), withheld: withheld.size });

  switch (loaded.kind) {
    case 'conversation': {
      const src = loaded.source;
      const revisions = await revisionsOf(exec, src.id);
      const current = revisions[revisions.length - 1];
      if (!current) throw targetGone();
      const text = (await exec.select({ contentText: sourceRevision.contentText }).from(sourceRevision).where(eq(sourceRevision.id, current.id)))[0]!.contentText;
      const evidence = await exec.select().from(recordEvidence)
        .where(and(eq(recordEvidence.sourceId, src.id), eq(recordEvidence.revisionId, current.id)))
        .orderBy(asc(recordEvidence.createdAt), asc(recordEvidence.id));
      const citing = [...new Set(evidence.map(e => e.recordId))];
      // Confirmed records only: a candidate (AI output among them) is not shown until a person confirms it.
      const confirmed = citing.length
        ? (await exec.select({ id: record.id }).from(record)
          .where(and(eq(record.workspaceId, workspaceId), inArray(record.id, citing), eq(record.reviewState, 'confirmed')))).map(r => r.id)
        : [];
      const visible = await shown(confirmed);
      const ids = confirmed.filter(id => visible.has(id));
      const summaries = await summariesOf(exec, workspaceId, ids);
      const bodies = ids.length
        ? new Map((await exec.select({ id: record.id, body: record.body }).from(record).where(inArray(record.id, ids))).map(r => [r.id, r.body]))
        : new Map<string, string>();
      const approvals = await loadApprovals(exec, ids);
      const marks: Array<SharedMark & { first: number; recordedAt: string }> = [];
      for (const id of ids) {
        const summary = summaries.get(id);
        if (!summary) continue;
        // ADR-0025 §3, §7: a mark's passage in a file names its place, as its locator does; a text source's is unchanged.
        const spans = evidence.filter(e => e.recordId === id).map(e => {
          const locator = e.locator as unknown as Locator;
          return {
            startChar: locator.startChar, endChar: locator.endChar, ...(locator.place ? { place: locator.place } : {}),
            anchorResult: e.anchorResult, role: e.role,
          };
        }).sort((a, b) => a.startChar - b.startChar || a.endChar - b.endChar);
        const latest = (approvals.get(id) ?? []).at(-1);
        marks.push({
          record: { ...sharedRecord(summary), body: bodies.get(id) ?? '' },
          approval: latest ? sharedApproval(latest) : null,
          spans,
          first: spans[0]?.startChar ?? 0,
          recordedAt: summary.recordedAt,
        });
      }
      marks.sort((a, b) => a.first - b.first || a.recordedAt.localeCompare(b.recordedAt));
      // Laid out as the reading view lays it out: a file that is not text (ADR-0025 §4) from its map, so its text is
      // never read as Markdown or as a conversation. The map goes with it, so a guest reads the text under its pages,
      // sheets and slides (ADR-0025 §7: a link shows the text layer with its places). Nothing of the original goes.
      const parts = current.readState === null ? undefined : await revisionPartsOf(exec, workspaceId, current.id);
      return {
        kind: 'conversation',
        ...common(),
        source: { title: src.title, kind: src.kind, mediaType: src.mediaType, createdAt: iso(src.createdAt) },
        revision: { revisionNo: current.revisionNo, createdAt: iso(current.createdAt), contentText: text },
        layout: readingLayout(text, src.origin, parts),
        marks: marks.map(({ first: _first, recordedAt: _recordedAt, ...mark }) => mark),
        ...(parts ? { parts } : {}),
      };
    }

    case 'story': {
      const row = loaded.record;
      const [summary] = await toSummaries(exec, [row]);
      const evidence = (await loadEvidence(exec, [row.id])).get(row.id) ?? [];
      const approvals = (await loadApprovals(exec, [row.id])).get(row.id) ?? [];
      const versions = await exec.select({ v: recordVersion, name: actor.displayName })
        .from(recordVersion).innerJoin(actor, eq(actor.id, recordVersion.changedByActorId))
        .where(eq(recordVersion.recordId, row.id)).orderBy(asc(recordVersion.versionNo));
      const before = (await replacedChain(exec, workspaceId, row, approvals.at(-1)?.antecedentRecordId ?? null)).map(r => r.id);
      const after = row.reviewState === 'confirmed' ? await confirmedSuccessorIds(exec, workspaceId, row.id) : [];
      const visible = await shown([...before, ...after]);
      const related = await summariesOf(exec, workspaceId, [...visible]);
      const pick = (ids: string[]) => ids.filter(id => visible.has(id)).map(id => related.get(id)).filter((s): s is RecordSummary => !!s).map(sharedRecord);
      const conflicts = (row.timeConflicts as Array<{ value: string | null; note?: string }> | null) ?? null;
      return {
        kind: 'story',
        ...common(),
        record: {
          ...sharedRecord(summary!),
          body: row.body,
          timeConflicts: conflicts ? conflicts.map(c => ({ value: c.value ?? null, ...(c.note !== undefined ? { note: c.note } : {}) })) : null,
          rejectedAt: iso(row.rejectedAt),
          rejectionReason: row.rejectionReason,
        },
        evidence: evidence.filter(e => includeNeverSend || e.sourceAiAllowed !== false).map(sharedEvidence),
        approvals: approvals.map(sharedApproval),
        versions: versions.map(({ v, name }) => ({
          versionNo: v.versionNo, changeKind: v.changeKind, changedByDisplayName: name, changedAt: iso(v.changedAt), note: v.note,
        })),
        replaced: pick(before),
        replacedBy: pick(after),
      };
    }

    case 'picture':
      return buildSharedPicture(exec, workspaceId, loaded.projectId, loaded.projectName, includeNeverSend, expiresAt);

    case 'context_pack':
      return { kind: 'context_pack', ...common(), pack: packWithoutActorIds(loaded.pack) };
  }
}

/** The current picture of the workspace, or of one project: the decisions and the confirmed questions still open. */
async function buildSharedPicture(
  exec: Exec, workspaceId: string, projectId: string | null, projectName: string | null, includeNeverSend: boolean, expiresAt: Date,
): Promise<SharedItem> {
  const withheld = new Set<string>();
  const decisions = (await currentDecisionsOf(exec, workspaceId, false, projectId ? { projectId } : {}))
    .filter((d): d is Exclude<typeof d, { contentWithheld: true }> => !('contentWithheld' in d));
  let questions = await currentRecordRows(exec, workspaceId, 'question');
  if (projectId) {
    const places = await placesOf(exec, workspaceId, questions.map(q => q.id));
    questions = questions.filter(q => (places.get(q.id) ?? []).some(p => p.projectId === projectId));
  }
  questions = questions.slice(0, OPEN_QUESTIONS_LIMIT);
  const ids = [...decisions.map(d => d.record.id), ...decisions.flatMap(d => d.replaced.map(r => r.id)), ...questions.map(q => q.id)];
  const derived = includeNeverSend ? new Set<string>() : await neverSendRecordIds(exec, ids);
  const out: SharedDecision[] = [];
  for (const d of decisions) {
    if (derived.has(d.record.id)) {
      withheld.add(d.record.id);
      continue;
    }
    const replaced = d.replaced.filter(r => {
      if (!derived.has(r.id)) return true;
      withheld.add(r.id);
      return false;
    });
    out.push({
      record: sharedRecord(d.record),
      approval: sharedApproval(d.approval),
      replaced: replaced.map(r => ({ title: r.title, approvedAt: r.approvedAt })),
      primaryEvidence: d.primaryEvidence && (includeNeverSend || d.primaryEvidence.sourceAiAllowed !== false) ? sharedEvidence(d.primaryEvidence) : null,
      staleness: d.staleness,
    });
  }
  const open: RecordRow[] = [];
  for (const q of questions) {
    if (derived.has(q.id)) withheld.add(q.id);
    else open.push(q);
  }
  return {
    kind: 'picture',
    expiresAt: expiresAt.toISOString(),
    withheld: withheld.size,
    project: projectId ? { name: projectName ?? '' } : null,
    decisions: out,
    openQuestions: (await toSummaries(exec, open)).map(sharedRecord),
  };
}
