import type { ImportBatchView, ImportItemList } from '@poii/contracts';
import { apiTry } from '@/lib/api';
import { uploadName, uploadProvider } from './naming';

/**
 * An upload's name in words (naming.ts), the same on the library, the upload and each of its items. When its export has
 * no projects to tell the assistant by, the first conversation in it does: one small request, only for such an upload.
 */
export async function nameOfUpload(batch: ImportBatchView): Promise<string> {
  let first: string | null = null;
  if (!batch.projects.length && batch.counts.conversations > 0) {
    const found = await apiTry<ImportItemList>(`/v1/import-batches/${batch.id}/items?kind=conversation&offset=0&limit=1`);
    first = found.ok ? (found.data.items[0]?.provider ?? null) : null;
  }
  return uploadName(batch, uploadProvider(batch, first));
}
