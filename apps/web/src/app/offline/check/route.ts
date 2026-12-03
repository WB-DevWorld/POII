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
// 401: nobody is signed in any more; 409: someone else is signed in. Either way the worker drops every copy. A POST,
// so the proxy refuses it from another site; its answer depends on who asks and is never stored.

const NO_STORE = { 'cache-control': 'private, no-store, max-age=0' };

type Read<T> = { ok: true; data: T } | { ok: false; status: number };

async function read<T>(path: string): Promise<Read<T>> {
  try {
    return { ok: true, data: await apiJson<T>(path) };
  } catch (error) {
    return { ok: false, status: error instanceof ApiError ? error.status : 0 };
  }
}

async function statusOf(kept: CheckItem): Promise<CheckStatus> {
  const item = itemFromKey(kept.item)!;
  const id = encodeURIComponent(item.id);
  if (item.kind === 'source') {
    const [source, records] = await Promise.all([read<SourceView>(`/v1/sources/${id}`), read<RecordSummary[]>(`/v1/sources/${id}/records`)]);
    if (!source.ok) return source.status === 404 ? 'gone' : 'unknown';
    if (!records.ok) return records.status === 404 ? 'gone' : 'unknown';
    return checkSource(kept, source.data, records.data);
  }
  const record = await read<RecordDetail>(`/v1/records/${id}`);
  if (!record.ok) return record.status === 404 ? 'gone' : 'unknown';
  return checkRecord(kept, record.data);
}

export async function POST(request: Request) {
  const body = parseCheckRequest(await request.json().catch(() => null));
  if (!body) return NextResponse.json({ error: 'invalid_check' }, { status: 400, headers: NO_STORE });
  const me = await read<MeResponse>('/v1/me');
  if (!me.ok) {
    const signedOut = me.status === 401;
    return NextResponse.json({ error: signedOut ? 'signed_out' : 'unavailable' }, { status: signedOut ? 401 : 503, headers: NO_STORE });
  }
  if (personKey(me.data.workspace.id, me.data.actor.id) !== body.person) {
    return NextResponse.json({ error: 'other_person' }, { status: 409, headers: NO_STORE });
  }
  const results = await Promise.all(body.items.map(async kept => ({ item: kept.item, status: await statusOf(kept) })));
  return NextResponse.json({ results }, { headers: NO_STORE });
}
