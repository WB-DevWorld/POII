// A child that answers badly on purpose, without the child host: it proves that the API side (run-child.ts) holds
// whatever comes out of a child, which a file that took over the child could make it write. The first argument (the
// extractor's name, as run-child passes it) says how it misbehaves.
const how = process.argv[2];
const out = process.stdout;
// child-host.ts's READY: the API sends the file only after it (written here, as this child cannot read src/).
const READY = 'poii-reading-child ready\n';
if (how === 'raw.dies-before-ready') process.exit(1);
if (how === 'raw.own-failure') process.exit(78);
out.write(how === 'raw.not-ready' ? 'hello from a child that is not well\n' : READY);
const answer = (head: Record<string, unknown>, text: string) => {
  out.write(`${JSON.stringify(head)}\n`);
  out.write(text, () => process.exit(0));
};
const valid = {
  v: 1, state: 'not_read', reason: 'damaged', limit: null, mediaType: null, parts: [], leftOut: {},
  stated: { title: null, author: null, created: null, modified: null }, textLength: 0, textBytes: 0,
  textSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
};
for await (const _chunk of process.stdin) {
  // read the input to its end
}
switch (how) {
  case 'raw.flood': {
    // Output with no end and no newline.
    const junk = Buffer.alloc(64 * 1024, 0x61);
    const more = () => {
      while (out.write(junk)) { /* keep writing */ }
      out.once('drain', more);
    };
    more();
    break;
  }
  case 'raw.huge-text':
    answer({ ...valid, state: 'read', reason: null, textLength: 50_000_000, textBytes: 50_000_000 }, '');
    break;
  case 'raw.more-than-declared':
    answer({ ...valid, state: 'read', reason: null, textLength: 3, textBytes: 3 }, 'abcdef');
    break;
  case 'raw.not-json':
    out.write('{"v":1,\n', () => process.exit(0));
    break;
  case 'raw.wrong-hash':
    answer({ ...valid, state: 'read', reason: null, textLength: 3, textBytes: 3, parts: [] }, 'abc');
    break;
  case 'raw.exit-1':
    process.exit(1);
    break;
  case 'raw.linger':
    out.write(`${JSON.stringify(valid)}\n`);
    setInterval(() => undefined, 1_000);
    break;
  case 'raw.valid':
    answer(valid, '');
    break;
  default:
    process.exit(1);
}
