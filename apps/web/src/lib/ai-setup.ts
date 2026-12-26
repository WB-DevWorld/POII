// What a page that asks with AI needs before it can offer to, in one call read beside the page's own data (GET
// /v1/ai/setup; owner's page budget: two rounds): the AI status, the person's approvals and, for "Look in", the
// projects and folders. Each part is null while AI is off, or for someone who may not use it.
import type { AiConsentsResponse, AiSetupResponse, AiStatusResponse, FolderListResponse } from '@poii/contracts';
import { apiTry, query, type Result } from './api';

type Part<T> = Result<T> | null;

export async function aiSetup(include?: 'folders'): Promise<{ status: Part<AiStatusResponse>; consents: Part<AiConsentsResponse>; folders: Part<FolderListResponse> }> {
  const r = await apiTry<AiSetupResponse>(`/v1/ai/setup${query({ include })}`);
  if (!r.ok) return { status: r, consents: r, folders: r };
  const part = <T>(data: T | null): Part<T> => (data === null ? null : { ok: true, data });
  return { status: part(r.data.status), consents: part(r.data.consents), folders: part(r.data.folders) };
}
