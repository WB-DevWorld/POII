import { NextResponse } from 'next/server';
import type { MeResponse, RecordDetail, RecordSummary, SourceView } from '@poii/contracts';
import { ApiError, apiJson } from '@/lib/api';
import { personKey } from '@/lib/offline-person';
import { checkRecord, checkSource, itemFromKey, parseCheckRequest, type CheckItem, type CheckStatus } from '@/lib/offline-store';

// The check behind offline reading (ADR-0015 §10): whenever POII loads, and after a deletion or a change on this
// device, the service worker sends what it keeps (item, digest, the records or sources each copy shows) and gets one
// status per item: `gone` (deleted: the copy goes), `withheld` (never-send now, or something it shows may no longer
// be on a device: the copy goes, and a new one is made if allowed), `changed` (a new copy is made), `same`, or
// `unknown` (the API could not say: the copy stays). It reads with the person's session and changes nothing.
//
// The pages ask it too, about the items of typed drafts kept on the device (lib/offline-drafts-device.ts checkDrafts):
// item ids only, with no digest, never what was typed. A draft goes when its item is `gone` or `withheld`.
//
// 401: nobody is signed in any more, or they may no longer read; 409: someone else is signed in. Either way the worker
// drops every copy. A POST, so the proxy refuses it from another site; its answer depends on who asks and is never
// stored.

const NO_STORE = { 'cache-control': 'private, no-store, max-age=0' };

type Read<T> = { ok: true; data: T } | { ok: false; status: number };

async function read<T>(path: string): Promise<Read<T>> {
  try {
    return { ok: true, data: await apiJson<T>(path) };
  } catch (error) {
    return { ok: false, status: error instanceof ApiError ? error.status : 0 };
  }
}

/** Deleted (404), or this person may no longer read it (403): either way the copy goes. Anything else says nothing. */
const failed = (status: number): CheckStatus => (status === 404 || status === 403 ? 'gone' : 'unknown');

async function statusOf(kept: CheckItem): Promise<CheckStatus> {
  const item = itemFromKey(kept.item)!;
  const id = encodeURIComponent(item.id);
  if (item.kind === 'source') {
    const [source, records] = await Promise.all([read<SourceView>(`/v1/sources/${id}`), read<RecordSummary[]>(`/v1/sources/${id}/records`)]);
    if (!source.ok) return failed(source.status);
    if (!records.ok) return failed(records.status);
    return checkSource(kept, source.data, records.data);
  }
  const record = await read<RecordDetail>(`/v1/records/${id}`);
  if (!record.ok) return failed(record.status);
  return checkRecord(kept, record.data);
}

export async function POST(request: Request) {
  const body = parseCheckRequest(await request.json().catch(() => null));
  if (!body) return NextResponse.json({ error: 'invalid_check' }, { status: 400, headers: NO_STORE });
  const me = await read<MeResponse>('/v1/me');
  if (!me.ok) {
    // 403: signed in, but no longer allowed to read here. The worker drops every copy, as when nobody is signed in.
    const signedOut = me.status === 401 || me.status === 403;
    return NextResponse.json({ error: signedOut ? 'signed_out' : 'unavailable' }, { status: signedOut ? 401 : 503, headers: NO_STORE });
  }
  if (personKey(me.data.workspace.id, me.data.actor.id) !== body.person) {
    return NextResponse.json({ error: 'other_person' }, { status: 409, headers: NO_STORE });
  }
  const results = await Promise.all(body.items.map(async kept => ({ item: kept.item, status: await statusOf(kept) })));
  return NextResponse.json({ results }, { headers: NO_STORE });
}
