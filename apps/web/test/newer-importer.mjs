// NEWER CONVERSATION IMPORTER, for browser tests only. Loaded into a test API with `node --import <this file>
// dist/main.js` (clean-install.ts, `preload`), never by the product. That API then runs the next version of the
// conversation importer (apps/api/src/modules/sources/text-makers.ts) while what it imports is still made by the
// version the code names, as after a change of the importer (ADR-0023 §8): the Reader offers a new readable copy.
//
// The next version reads the same raw export a little differently, as in apps/api/test/revision-from-original.api.test.ts:
// a longer sentence under the title (everything after it moves) and a question it leaves out (a mark on it is lost).
// The module is the one the API itself loads (the same file), so only the object it asks changes.
import { createHash } from 'node:crypto';
import { textMakers } from '../../api/dist/modules/sources/text-makers.js';

/** Words in the next version's text that the code's version never writes. */
export const NEWER_WORDS = 'read again by a newer importer';

const current = textMakers.current.bind(textMakers);

textMakers.current = name => {
  const maker = current(name);
  if (!maker) return null;
  return {
    ...maker,
    version: maker.version + 1,
    make(bytes) {
      const made = maker.make(bytes);
      if (!made.ok) return made;
      const content = made.content
        .replace('Imported conversation. Provider:', `Imported conversation, ${NEWER_WORDS}. Provider:`)
        .replace('> What about 03:00 UTC instead?', '> [a question this importer leaves out]');
      return { ...made, content, contentSha256: createHash('sha256').update(content, 'utf8').digest('hex') };
    },
  };
};
