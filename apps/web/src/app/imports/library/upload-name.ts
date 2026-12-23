import type { ImportBatchView } from '@poii/contracts';
import { uploadName, uploadProvider } from './naming';

/**
 * An upload's name in words (naming.ts), the same on the library, the upload and each of its items. When its export has
 * no projects to tell the assistant by, the first conversation in it does (`firstProvider`, sent with the batch, so
 * the library asks nothing per upload).
 */
export function nameOfUpload(batch: ImportBatchView): string {
  return uploadName(batch, uploadProvider(batch, batch.firstProvider ?? null));
}
