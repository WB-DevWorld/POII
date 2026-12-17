// The reading child of file-reading-child.test.ts: the real child host (src/file-reading/child-host.ts) with the test
// extractors of hostile-extractors.ts instead of the production registry.
import { runChild } from '../../src/file-reading/child-host.js';
import { HOSTILE } from './hostile-extractors.js';

await runChild(HOSTILE);
