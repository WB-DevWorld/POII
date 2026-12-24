// ADR-0025 §8: the reading child's entry, which run-child.ts starts once per file. See child-host.ts.
import { runChild } from './child-host.js';
import { EXTRACTORS } from './registry.js';

await runChild(EXTRACTORS);
