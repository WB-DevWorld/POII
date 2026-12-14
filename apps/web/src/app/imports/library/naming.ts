// An upload of the import library named in words (New look, "ChatGPT export of 2 Dec 2026"): which assistant the
// export came from and the day it was brought in, when that is known. The file names stay on the small line under it.
// Pure, so it is unit-tested (test/imports.test.ts).

import { formatDay } from '../../../lib/format';

const PROVIDERS: Record<string, string> = { chatgpt: 'ChatGPT', claude: 'Claude' };

export type NamedUpload = {
  createdAt: string;
  counts: { conversations: number; documents: number };
  projects: ReadonlyArray<{ provider: string }>;
};

/**
 * Which assistant an upload's conversations came from: the provider of its export projects, else of the conversation
 * found first in it (`firstConversation`), else null.
 */
export function uploadProvider(batch: Pick<NamedUpload, 'projects'>, firstConversation?: string | null): string | null {
  return batch.projects[0]?.provider ?? firstConversation ?? null;
}

/**
 * "ChatGPT export of 2 Dec 2026" when the assistant is known; "Export of 2 Dec 2026" for conversations from one that
 * is not; "Files of 2 Dec 2026" for documents only; "Upload of 2 Dec 2026" while nothing is read yet.
 */
export function uploadName(batch: NamedUpload, provider: string | null): string {
  const day = formatDay(batch.createdAt);
  const known = provider ? PROVIDERS[provider] : undefined;
  if (known) return `${known} export of ${day}`;
  if (batch.counts.conversations > 0) return `Export of ${day}`;
  if (batch.counts.documents > 0) return `Files of ${day}`;
  return `Upload of ${day}`;
}
