// ADR-0015 targets, search speed (p95 ≤ 500 ms with 2,000 sources and 1 GB of text): the made-up content of a
// synthetic workspace, deterministic from a seed. Pure: no database, no clock, no randomness but the seeded one.
//
// Nothing here is real. The words are ordinary English words, inflections of them and invented ones; there are no
// person names, no e-mail addresses and no conversations of anyone. Every source gets:
// - a size from a log-normal spread (many short sources, a few very long ones), scaled so the current revisions add
//   up to the requested total;
// - mostly imported conversations, rendered exactly as the conversation importer stores them
//   (domain/conversation-import/render.ts), the rest pasted or uploaded Markdown documents;
// - words drawn from one Zipf–Mandelbrot distribution over function words (PostgreSQL's English stop words), common
//   content words, their inflections and an invented long tail, so a common word is in about one passage in ten;
// - two of TOPICS, whose words come up often in that source and nowhere else ("repeated vocabulary across sources");
// - fixed phrases, code blocks with fixed identifiers, numbers;
// - one invented code name of its own (in exactly one source) and, for some, a code name shared with about 1% of the
//   sources, so a search speed run knows words that match one source, a few, many or none;
// - for some, a second revision (a re-import with more messages), and records citing a span of the current text.
// About one source in ten is never-send.
//
// The same voice writes the conversations of a synthetic chat archive (syntheticConversation, for the "Big import"
// target and ops/synthetic-archive.ts), from seeds of their own, so the sources above do not change.
import { attributeBlocks, renderConversation, type ParsedConversation } from '../domain/conversation-import/index.js';

/** Version of what this file generates. A change to the text, the sizes or the choices is a new version. */
export const SYNTHETIC_TEXT_VERSION = 1;

/** A uniform number in [0, 1). */
export type Rng = () => number;

/** cyrb128: four 32-bit seeds from a string. */
function seedParts(text: string): [number, number, number, number] {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return [(h1 ^ h2 ^ h3 ^ h4) >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0];
}

/** sfc32 seeded from a string: the same seed always gives the same sequence. */
export function seededRng(seed: string): Rng {
  let [a, b, c, d] = seedParts(seed);
  const next = () => {
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    const t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    const out = (t + d) | 0;
    c = (c + out) | 0;
    return (out >>> 0) / 4294967296;
  };
  for (let i = 0; i < 12; i++) next();
  return next;
}

const pick = <T>(rand: Rng, items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
const between = (rand: Rng, min: number, max: number): number => min + Math.floor(rand() * (max - min + 1));

/** A standard normal number (Box–Muller). */
function gaussian(rand: Rng): number {
  const u = 1 - rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/** A log-normal length with the given median, kept within [min, max]. */
function logNormal(rand: Rng, median: number, sigma: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, median * Math.exp(sigma * gaussian(rand)))));
}

/** Walker's alias method: draws index i with probability weights[i] / sum, in constant time. */
export function aliasSampler(weights: ArrayLike<number>): (rand: Rng) => number {
  const n = weights.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += weights[i]!;
  const scaled = Float64Array.from({ length: n }, (_, i) => (weights[i]! * n) / sum);
  const prob = new Float64Array(n);
  const alias = new Int32Array(n);
  const small: number[] = [];
  const large: number[] = [];
  for (let i = 0; i < n; i++) (scaled[i]! < 1 ? small : large).push(i);
  while (small.length && large.length) {
    const s = small.pop()!;
    const l = large.pop()!;
    prob[s] = scaled[s]!;
    alias[s] = l;
    scaled[l] = scaled[l]! + scaled[s]! - 1;
    (scaled[l]! < 1 ? small : large).push(l);
  }
  for (const i of [...large, ...small]) prob[i] = 1;
  return rand => {
    const i = Math.floor(rand() * n);
    return rand() < prob[i]! ? i : alias[i]!;
  };
}

// ----- vocabulary ------------------------------------------------------------------------------------------------

/** PostgreSQL's English stop words, more or less: to_tsvector drops them, as it drops them from real text. */
const FUNCTION_WORDS = (
  'the of and to a in is it that for you was on are with as be this have not but at they by from or had what all were we '
  + 'when there can an your which their if do will each about how up out them then she some so these would other into has '
  + 'more her him could no than been its who now my did down only may after just where most through much me too any same '
  + 'also our here why such off again very both few own once while until because before above below between during under '
  + 'further those am being having does doing against over i he his they them yours itself ours should nor whom'
).split(' ');

/** Ordinary English content words, roughly most common first: the head of the content distribution. */
const CONTENT_WORDS = (
  'time need work make plan change price order week month today tomorrow cost team project design date list version question '
  + 'answer idea issue problem option choice decision reason result test check update review draft note file page step part '
  + 'item number total amount invoice payment account contract agreement meeting call message schedule deadline launch '
  + 'release delivery shipping stock warehouse store shop market sale offer quote estimate discount tax fee rate supplier '
  + 'customer client order room house kitchen garden window door floor wall roof table chair light water power heat paint '
  + 'colour size weight length height width level layer frame box bag bottle glass paper card label sign map road street '
  + 'city town village field river lake hill forest tree flower seed soil stone sand wood metal steel iron copper plastic '
  + 'cloth wool cotton leather bread cake soup salad fruit apple lemon orange coffee tea milk sugar salt butter cheese egg '
  + 'rice flour oven pan pot knife spoon plate cup bowl recipe dinner lunch breakfast meal guest party event trip travel '
  + 'train bus car bike boat plane ticket station airport hotel booking night morning evening afternoon hour minute '
  + 'second year season spring summer autumn winter weather rain snow wind storm sun cloud temperature degree morning start '
  + 'finish end begin open close keep move turn bring carry send receive buy sell pay spend save lose win build fix break '
  + 'repair replace clean wash cook bake grow plant pick cut join split share count measure compare choose decide agree '
  + 'ask tell explain describe show watch read write print sign copy paste search sort filter group link track report '
  + 'record store load save export import upload download install remove delete add create edit rename archive restore '
  + 'backup server database query index cache network screen phone laptop printer cable battery charger keyboard mouse '
  + 'monitor camera speaker button switch setting option feature module service system process task job queue worker '
  + 'thread memory disk folder label tag filter rule policy access role permission owner member user guest admin '
  + 'support help guide manual tutorial lesson course class school student teacher exam grade score chart graph table '
  + 'column row cell value field form input output error warning failure success attempt retry limit range scale budget '
  + 'forecast target goal milestone phase stage round batch sample model pattern template example case scenario risk '
  + 'benefit cost profit margin revenue expense loan rent lease deposit refund receipt bill balance credit debit transfer '
  + 'bank branch office desk shelf cabinet drawer closet garage shed fence gate path yard porch balcony stairs ceiling '
  + 'tile brick cement glue screw nail bolt hinge handle lock key latch chain rope wire pipe valve pump tank filter hose '
  + 'ladder hammer saw drill brush roller bucket sponge towel blanket pillow curtain carpet rug lamp candle mirror clock '
  + 'calendar diary notebook pencil marker envelope parcel package courier postage address route distance mile kilometre '
  + 'litre gram kilo pound dozen pair half quarter third double single extra spare main small large long short wide narrow '
  + 'heavy light quick slow early late fresh old new young simple complex clear vague exact rough final current previous '
  + 'next last first second better worse best worst cheap expensive free busy quiet loud warm cold dry wet soft hard safe '
  + 'risky ready stable broken clean dirty empty full public private local remote manual automatic weekly daily monthly '
  + 'yearly careful useful helpful possible likely unlikely certain unclear available missing pending confirmed rejected '
  + 'approved urgent minor major basic advanced standard custom default optional required visible hidden shared personal '
  + 'common rare normal strange happy sorry glad worried curious honest fair firm flexible strict loose tight steady '
  + 'think know feel want like try use find give take look come go see say get put set run hold stand sit walk drive fly '
  + 'swim climb jump fall rise grow drop raise lower push pull lift press fill pour mix stir boil fry roast grill slice '
  + 'chop peel melt freeze thaw dry soak rinse wipe polish sand drill glue nail screw bend fold roll wrap tie pack unpack '
  + 'ship deliver return exchange cancel confirm reject approve propose suggest recommend prefer remember forget notice '
  + 'expect hope wish worry wonder guess assume prove doubt trust allow prevent avoid reduce increase double halve round '
  + 'answer reply mention discuss argue settle solve handle manage lead follow plan prepare arrange organise collect gather'
).split(' ');

/** Inflections, so the stemmer folds several forms of one word together, as it does in real text. */
const INFLECTIONS = ['s', 'ed', 'ing', 'er'];

const PSEUDO_CONSONANTS = 'bdfgklmnprstv';
const PSEUDO_VOWELS = 'aeiou';
const PSEUDO_ENDINGS = ['', 'n', 'r', 's', 'l', 't'];
const PSEUDO_WORD_COUNT = 12_000;

/** The i-th invented word: two consonant-vowel syllables and an ending. Never contains q, x, y or z. */
export function pseudoWord(i: number): string {
  const syllable = (n: number) => PSEUDO_CONSONANTS[n % 13]! + PSEUDO_VOWELS[Math.floor(n / 13) % 5]!;
  const ending = PSEUDO_ENDINGS[i % PSEUDO_ENDINGS.length]!;
  const rest = Math.floor(i / PSEUDO_ENDINGS.length);
  return syllable(rest % 65) + syllable(Math.floor(rest / 65)) + ending;
}

function inflect(word: string, suffix: string): string {
  if (suffix === 's') return /(s|x|ch|sh)$/.test(word) ? `${word}es` : /[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : `${word}s`;
  const base = word.endsWith('e') ? word.slice(0, -1) : /[^aeiou]y$/.test(word) && suffix !== 'ing' ? `${word.slice(0, -1)}i` : word;
  return base + suffix;
}

/** Every word of the general distribution, most common first. */
const VOCABULARY: readonly string[] = (() => {
  const content = [...new Set(CONTENT_WORDS)];
  const inflected = content.flatMap(w => INFLECTIONS.map(s => inflect(w, s)));
  const pseudo = Array.from({ length: PSEUDO_WORD_COUNT }, (_, i) => pseudoWord(i));
  return [...new Set([...FUNCTION_WORDS, ...content, ...inflected, ...pseudo])];
})();

/** Zipf–Mandelbrot: the word of rank r (from 1) has weight 1 / (r + 2.7). */
const drawWordIndex = aliasSampler(VOCABULARY.map((_, i) => 1 / (i + 1 + 2.7)));
const drawWord = (rand: Rng): string => VOCABULARY[drawWordIndex(rand)]!;

/** The most common content words (no stop words): the "common word" searches of a speed run. */
export const COMMON_WORDS: readonly string[] = [...new Set(CONTENT_WORDS)].slice(0, 40);

/** Each source is about two of these; a topic's words are frequent in its sources and absent elsewhere. */
export const TOPICS: ReadonlyArray<{ name: string; words: readonly string[] }> = [
  ['kitchen renovation', 'countertop grout backsplash cabinetry plumber faucet tiling worktop extractor splashback hob sink drainer'],
  ['vegetable garden', 'compost seedlings mulch trellis courgette raised beds watering slugs greenhouse cloche allotment'],
  ['bakery', 'sourdough starter proofing croissant laminating baguette crumb levain scoring rye brioche'],
  ['bicycle touring', 'panniers derailleur cassette saddle sprocket puncture campsite gradient headwind cleats'],
  ['sailing', 'mainsail jib tiller mooring anchorage halyard spinnaker regatta keel buoy dinghy'],
  ['beekeeping', 'hive brood queen swarm honeycomb smoker propolis nectar apiary varroa beeswax'],
  ['astronomy', 'telescope nebula eyepiece galaxy eclipse meteor constellation tripod observatory comet aperture'],
  ['pottery', 'kiln glaze wheel stoneware porcelain slip bisque throwing earthenware trimming firing'],
  ['photography', 'aperture shutter tripod exposure lens portrait landscape histogram bokeh viewfinder darkroom'],
  ['chess club', 'opening gambit endgame rook bishop checkmate tournament castling stalemate pawn knight'],
  ['hiking', 'trailhead switchback summit backpack waterproof gaiters ridge cairn blisters compass waymarked'],
  ['aquarium', 'filtration substrate cichlids aquascape nitrate heater driftwood shrimp gravel algae'],
  ['woodworking', 'dovetail chisel lathe tenon mortise plane veneer joinery workbench sawdust clamp'],
  ['home brewing', 'hops malt fermenter yeast wort mash sparging airlock bottling lager stout'],
  ['knitting', 'yarn stitches cardigan needles purl skein cable gauge mohair pattern scarf'],
  ['birdwatching', 'binoculars warbler heron migration plumage hide wader songbird nesting kestrel'],
  ['orchard', 'pruning grafting rootstock blossom cider pears plums windfall orchardist harvest'],
  ['choir', 'soprano alto tenor baritone rehearsal harmony conductor anthem hymn rehearsals'],
  ['robotics', 'servo actuator sensor microcontroller firmware chassis gearbox lidar odometry gripper'],
  ['cheese making', 'rennet curds whey brine rind cheddar culture pressing maturing mould'],
  ['bookbinding', 'signatures endpapers spine awl linen bookcloth folio kettle stitch'],
  ['stargazing camp', 'campfire tent lantern hammock sleeping bag thermos kindling firewood'],
  ['music studio', 'microphone mixer reverb headphones amplifier synthesizer metronome tracking mastering'],
  ['language lessons', 'vocabulary grammar pronunciation conjugation flashcards fluency accent dialect phrasebook'],
].map(([name, words]) => ({ name: name!, words: words!.split(' ') }));

/** Fixed phrases planted in sentences; a phrase search should find them in order. */
export const PHRASES: readonly string[] = [
  'delivery date', 'price increase', 'final decision', 'open question', 'next steps', 'launch window', 'quality check',
  'cost estimate', 'safety margin', 'weekly review', 'spare parts', 'test results', 'first draft', 'time zone',
  'payment terms', 'back order', 'floor plan', 'error message', 'rough estimate', 'shipping cost', 'storage space',
  'power supply', 'late fee', 'trial run',
];
const drawPhrase = aliasSampler(PHRASES.map((_, i) => 1 / (i + 2)));

/** Made-up function names used in code blocks; a speed run searches for some. */
export const CODE_IDENTIFIERS: readonly string[] = [
  'computeShippingWindow', 'parseInvoiceLines', 'loadSupplierPrices', 'renderOrderSummary', 'validateBookingDates',
  'mergeStockCounts', 'formatDeliveryNote', 'fetchWeatherReadings', 'scheduleOvenBatches', 'splitPaymentTerms',
  'normaliseTileSizes', 'estimatePaintLitres', 'groupReceiptsByMonth', 'roundToNearestPack', 'checkWarehouseLevels',
  'buildCuttingList', 'summariseTestRuns', 'retryFailedUploads', 'trackParcelRoute', 'convertTemperatureUnits',
  'countSeedlingTrays', 'pickCheapestQuote', 'flagLateInvoices', 'exportShoppingList', 'readSensorLog',
];
const drawIdentifier = aliasSampler(CODE_IDENTIFIERS.map((_, i) => 1 / (i + 2)));

/** Letters only (a, b, … z, ba, bb …), at least two, so the text-search parser reads a code name as one word. */
function letters(n: number): string {
  let out = '';
  let k = n + 26;
  while (k > 0) {
    out = String.fromCharCode(97 + (k % 26)) + out;
    k = Math.floor(k / 26);
  }
  return out;
}

/** The code name of source `index`: in that source only. Contains q and x, which no other word here does. */
export const ownCodeName = (index: number): string => `zo${letters(index)}quex`;
/** How many shared code names a workspace of `sources` sources has. */
export const sharedCodeNameCount = (sources: number): number => Math.max(3, Math.round(sources / 100));
/** A code name shared by about 1% of the sources (30% of sources carry one of sharedCodeNameCount). */
export const sharedCodeName = (k: number): string => `vy${letters(k)}zand`;

const capitalise = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

// ----- text ------------------------------------------------------------------------------------------------------

interface Voice {
  rand: Rng;
  topicWords: readonly string[];
  /** Planted in a sentence, each with its own chance per sentence. */
  plants: Array<{ word: string; chance: number }>;
}

function sentence(v: Voice): string {
  const { rand } = v;
  const length = logNormal(rand, 12, 0.45, 4, 40);
  const words: string[] = [];
  for (let i = 0; i < length; i++) {
    const r = rand();
    let word: string;
    if (r < 0.1) word = pick(rand, v.topicWords);
    else if (r < 0.115) word = rand() < 0.5 ? String(between(rand, 2, 99)) : `${between(rand, 1, 9)},${String(between(rand, 0, 999)).padStart(3, '0')}`;
    else word = drawWord(rand);
    if (rand() < 0.07 && i < length - 1) word += ',';
    words.push(word);
  }
  if (rand() < 0.02) words.splice(between(rand, 0, words.length), 0, PHRASES[drawPhrase(rand)]!);
  for (const plant of v.plants) {
    if (rand() < plant.chance) words.splice(between(rand, 0, words.length), 0, capitalise(plant.word));
  }
  const end = rand();
  return `${capitalise(words.join(' ').replace(/,$/, ''))}${end < 0.85 ? '.' : end < 0.95 ? '?' : '!'}`;
}

function paragraph(v: Voice, sentences: number): string {
  const out: string[] = [];
  for (let i = 0; i < sentences; i++) out.push(sentence(v));
  return out.join(' ');
}

function camel(words: string[]): string {
  return words.map((w, i) => (i ? capitalise(w) : w)).join('');
}

/** A fenced code block of made-up code: TypeScript, Python, SQL or shell. */
function codeBlock(v: Voice): string {
  const { rand } = v;
  const name = CODE_IDENTIFIERS[drawIdentifier(rand)]!;
  const field = () => camel([drawWord(rand).replace(/\W/g, '') || 'item', pick(rand, v.topicWords).replace(/\W/g, '')]);
  const lines = between(rand, 3, 14);
  const language = pick(rand, ['ts', 'ts', 'python', 'sql', 'bash']);
  const body: string[] = [];
  if (language === 'ts') {
    body.push(`export function ${name}(${field()}: number[], options = { strict: true }) {`);
    for (let i = 0; i < lines; i++) {
      body.push(pick(rand, [
        `  const ${field()} = ${field()}.map(value => value * ${between(rand, 2, 12)});`,
        `  if (!${field()}) return null;`,
        `  // ${sentence(v)}`,
        `  for (const entry of ${field()}) total += entry.${field()};`,
        `  await ${CODE_IDENTIFIERS[drawIdentifier(rand)]!}(${field()});`,
      ]));
    }
    body.push('}');
  } else if (language === 'python') {
    body.push(`def ${name}(${field()}, limit=${between(rand, 5, 500)}):`);
    for (let i = 0; i < lines; i++) {
      body.push(pick(rand, [
        `    ${field()} = [row for row in ${field()} if row > ${between(rand, 0, 50)}]`,
        `    # ${sentence(v)}`,
        `    return sum(${field()}) / max(len(${field()}), 1)`,
      ]));
    }
  } else if (language === 'sql') {
    body.push(`-- ${name}`);
    body.push(`SELECT ${field()}, count(*) AS total FROM ${field()}`);
    body.push(`WHERE ${field()} > ${between(rand, 1, 900)} GROUP BY ${field()} ORDER BY total DESC LIMIT ${between(rand, 5, 50)};`);
  } else {
    body.push(`# ${name}`);
    for (let i = 0; i < Math.min(lines, 5); i++) body.push(`${pick(rand, ['ls', 'grep -c', 'wc -l', 'sort -u'])} ./${field()}.txt`);
  }
  return `\`\`\`${language}\n${body.join('\n')}\n\`\`\``;
}

function bulletList(v: Voice): string {
  const items = between(v.rand, 3, 7);
  const out: string[] = [];
  for (let i = 0; i < items; i++) out.push(`- ${sentence(v)}`);
  return out.join('\n');
}

/** A message of about `chars` characters: paragraphs, now and then (`code`, per block) a code block or a list. */
function longText(v: Voice, chars: number, code: number): string {
  const blocks: string[] = [];
  let length = 0;
  while (length < chars || !blocks.length) {
    const r = v.rand();
    const block = r < code ? codeBlock(v) : r < code + 0.05 ? bulletList(v) : paragraph(v, between(v.rand, 2, 6));
    blocks.push(block);
    length += block.length + 2;
  }
  return blocks.join('\n\n');
}

/** A content word: no stop word, at least three letters. */
function contentWord(rand: Rng): string {
  for (;;) {
    const word = drawWord(rand);
    if (word.length >= 3 && !FUNCTION_WORDS.includes(word)) return word;
  }
}

function title(v: Voice, topic: string): string {
  const words = Array.from({ length: between(v.rand, 1, 4) }, () => contentWord(v.rand));
  return capitalise([...words, pick(v.rand, ['for the', 'and', 'about', 'with']), topic].join(' '));
}

/** A UUID (version 4 or 7) from the seeded generator; version 7 starts with `msecs`. */
export function seededUuid(rand: Rng, version: 4 | 7, msecs = 0): string {
  const b = new Uint8Array(16);
  for (let i = 0; i < 16; i++) b[i] = Math.floor(rand() * 256);
  if (version === 7) {
    let t = msecs;
    for (let i = 5; i >= 0; i--) {
      b[i] = t % 256;
      t = Math.floor(t / 256);
    }
  }
  b[6] = (version << 4) | (b[6]! & 0x0f);
  b[8] = 0x80 | (b[8]! & 0x3f);
  const hex = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// ----- sources ---------------------------------------------------------------------------------------------------

/** Workspace-wide parameters, the same for every source. */
export interface SyntheticPlan {
  seed: string;
  sources: number;
  /** Characters of every source's current revision, in source order. */
  sizes: number[];
}

/**
 * Sizes of `sources` current revisions adding up to about `totalChars`: log-normal (σ 1.1), each at least 1,500
 * characters and at most 20 times the mean or 8 million characters, whichever is less.
 */
export function planSizes(seed: string, sources: number, totalChars: number): number[] {
  if (!Number.isInteger(sources) || sources < 1) throw new Error('sources must be a whole number of at least 1');
  const rand = seededRng(`${seed}:sizes`);
  const weights = Array.from({ length: sources }, () => Math.exp(1.1 * gaussian(rand)));
  const min = 1_500;
  const max = Math.max(min, Math.min(8_000_000, (totalChars / sources) * 20));
  // Scale the weights to the total; a size that falls outside [min, max] is pinned to the bound and the rest rescaled.
  const pinned = new Map<number, number>();
  let scale = 0;
  for (let round = 0; round < 50; round++) {
    let pinnedSum = 0;
    for (const size of pinned.values()) pinnedSum += size;
    let freeWeight = 0;
    weights.forEach((w, i) => { if (!pinned.has(i)) freeWeight += w; });
    if (!freeWeight) break;
    scale = Math.max(0, totalChars - pinnedSum) / freeWeight;
    let changed = false;
    weights.forEach((w, i) => {
      if (pinned.has(i)) return;
      if (w * scale < min) pinned.set(i, min);
      else if (w * scale > max) pinned.set(i, max);
      else return;
      changed = true;
    });
    if (!changed) break;
  }
  return weights.map((w, i) => Math.round(pinned.get(i) ?? Math.min(max, Math.max(min, w * scale))));
}

export interface SyntheticRevision {
  text: string;
  /** As a re-import notes it; null for the first revision. */
  note: string | null;
}

/** Invented names a synthetic record may carry as written in its source. */
const WRITTEN_NAMES = ['Mira', 'Tobin', 'Site office', 'Ilse P.'];

export interface SyntheticRecord {
  id: string;
  kind: 'fact' | 'requirement' | 'decision' | 'question';
  title: string;
  body: string;
  reviewState: 'candidate' | 'confirmed' | 'rejected';
  statedRole: 'assistant' | 'unknown';
  /** The name as written in the source, on every third record whose role is unknown; null on the others. Invented. */
  statedName: string | null;
  /** A span of the current revision's text that the record cites. */
  span: { startChar: number; endChar: number };
}

export interface SyntheticSource {
  index: number;
  id: string;
  title: string;
  kind: 'import' | 'paste' | 'upload';
  mediaType: string;
  origin: Record<string, unknown>;
  originKey: string | null;
  aiAllowed: boolean;
  topics: string[];
  /** Oldest first; the last one is current. Each has a deterministic id. */
  revisions: Array<SyntheticRevision & { id: string }>;
  records: SyntheticRecord[];
}

/** The ai_assistant actors that imported messages are attributed to, as the importer records them in `origin`. */
export interface AssistantActors { chatgpt: string; claude: string }

const ASSISTANT_NAME = { chatgpt: 'ChatGPT (imported)', claude: 'Claude (imported)' } as const;

function conversationMessages(v: Voice, chars: number, startMs: number): ParsedConversation['messages'] {
  const messages: ParsedConversation['messages'] = [];
  let length = 0;
  let at = startMs;
  for (let index = 1; length < chars || messages.length < 2; index++) {
    const role = index % 2 === 1 ? 'user' : 'assistant';
    const text = role === 'user'
      ? (v.rand() < 0.08 ? longText(v, logNormal(v.rand, 2_500, 0.6, 400, 20_000), 0.04) : paragraph(v, between(v.rand, 1, 4)))
      : longText(v, logNormal(v.rand, 1_400, 0.7, 120, 16_000), 0.03);
    at += between(v.rand, 5, 300) * 1000;
    messages.push({ index, messageId: seededUuid(v.rand, 4), role, createdAt: new Date(at).toISOString(), text });
    // What the importer adds around a message: its header line, "> " before every line, blank lines.
    length += text.length + 2 * (text.split('\n').length) + 80;
  }
  return messages;
}

function spanIn(rand: Rng, text: string, quoted: boolean): { startChar: number; endChar: number } {
  for (let attempt = 0; attempt < 20; attempt++) {
    const at = text.indexOf(quoted ? '\n> ' : '\n', Math.floor(rand() * text.length));
    if (at === -1) continue;
    const start = at + (quoted ? 3 : 1);
    const lineEnd = text.indexOf('\n', start);
    const end = Math.min(lineEnd === -1 ? text.length : lineEnd, start + between(rand, 40, 300));
    if (end - start >= 10 && !/^[#`>]/.test(text.slice(start, start + 1))) return { startChar: start, endChar: end };
  }
  return { startChar: 0, endChar: Math.min(text.length, 40) };
}

/**
 * Source `index` of a plan: its texts, origin, never-send setting, revisions and records. Deterministic: the same
 * seed, index and size always give the same source (and the same ids), whatever order sources are made in.
 */
/** What source `index` of a plan starts from: two topics, its code names and the voice its text is written in. */
function voiceOf(plan: SyntheticPlan, index: number, rand: Rng) {
  const size = plan.sizes[index]!;
  const topicA = Math.floor(rand() * TOPICS.length);
  const topicB = (topicA + 1 + Math.floor(rand() * (TOPICS.length - 1))) % TOPICS.length;
  const topics = [TOPICS[topicA]!, TOPICS[topicB]!];
  const shared = rand() < 0.3 ? sharedCodeName(Math.floor(rand() * sharedCodeNameCount(plan.sources))) : null;
  const own = ownCodeName(index);
  // About three sentences per source carry its code name, whatever its size; a shared one about twice.
  const sentences = Math.max(20, size / 90);
  const v: Voice = {
    rand,
    topicWords: topics.flatMap(t => t.words.flatMap(w => w.split(' '))),
    plants: [{ word: own, chance: 3 / sentences }, ...(shared ? [{ word: shared, chance: 2 / sentences }] : [])],
  };
  return { size, topics, shared, own, v };
}

export function syntheticSource(plan: SyntheticPlan, index: number, actors: AssistantActors): SyntheticSource {
  const rand = seededRng(`${plan.seed}:source:${index}`);
  const { size, topics, shared, own, v } = voiceOf(plan, index, rand);
  const createdMs = Date.UTC(2025, 0, 1) + Math.floor(rand() * 600 * 86_400_000);
  const id = seededUuid(rand, 7, createdMs);
  const aiAllowed = rand() >= 0.1;
  const subject = title(v, topics[0]!.name);
  const head = `${capitalise(own)}${shared ? ` and ${capitalise(shared)}` : ''}: ${subject}.`;
  const revisionIds = [seededUuid(rand, 7, createdMs + 1), seededUuid(rand, 7, createdMs + 2)];
  let source: Omit<SyntheticSource, 'records'>;

  if (rand() < 0.85) {
    const provider = rand() < 0.6 ? 'chatgpt' : 'claude';
    const conversationId = seededUuid(rand, 4);
    const messages = conversationMessages(v, size, createdMs);
    // The first message names the project, so the code name is always there at least once.
    messages[0] = { ...messages[0]!, text: `${head} ${messages[0]!.text}` };
    const conversation = (count: number): ParsedConversation => ({
      provider, id: conversationId, originKey: `${provider}:${conversationId}`, title: subject,
      createdAt: messages[0]!.createdAt, updatedAt: messages[count - 1]!.createdAt, linearisation: 'current_node',
      messages: messages.slice(0, count), skippedMessageCount: 0, otherBranchMessageCount: 0,
    });
    // One conversation in twelve was imported twice: the first time with fewer messages.
    const reimported = messages.length >= 6 && rand() < 1 / 12;
    const firstCount = reimported ? Math.max(2, Math.floor(messages.length * (0.8 + rand() * 0.15))) : messages.length;
    const first = renderConversation(conversation(firstCount));
    const revisions: SyntheticSource['revisions'] = [{ id: revisionIds[0]!, text: first.content, note: null }];
    if (reimported) {
      const label = provider === 'chatgpt' ? 'ChatGPT' : 'Claude.ai';
      revisions.push({ id: revisionIds[1]!, text: renderConversation(conversation(messages.length)).content, note: `Re-imported from a ${label} export` });
    }
    const attributed = attributeBlocks(first.blocks, actors[provider], new Map(messages.map(m => [m.index, m.messageId])));
    const origin: Record<string, unknown> = {
      provider, conversationId, importedFrom: `${provider}-export`, format: 'poii.conversation-import', formatVersion: 1,
      conversationTitle: subject, conversationCreatedAt: messages[0]!.createdAt, conversationUpdatedAt: messages[firstCount - 1]!.createdAt,
      firstMessageAt: messages[0]!.createdAt, lastMessageAt: messages[firstCount - 1]!.createdAt, linearisation: 'current_node',
      skippedMessageCount: 0, otherBranchMessageCount: 0,
      attribution: {
        assistant: { actorKind: 'ai_assistant', actorName: ASSISTANT_NAME[provider], actorId: actors[provider] },
        user: { statedRole: 'unknown', note: 'The export user is the owner only where the owner says so on a record.' },
      },
      messages: attributed.map(m => ({
        index: m.index, role: m.exportRole, timestamp: m.createdAt, startChar: m.startChar, endChar: m.endChar, messageId: m.messageId,
      })),
      synthetic: true,
    };
    source = {
      index, id, title: `${provider === 'chatgpt' ? 'ChatGPT' : 'Claude'} · ${subject}`.slice(0, 500), kind: 'import',
      mediaType: 'text/markdown', origin, originKey: `${provider}:${conversationId}`, aiAllowed, topics: topics.map(t => t.name), revisions,
    };
  } else {
    const sections: string[] = [`# ${subject}`, head];
    let length = sections.join('\n\n').length;
    while (length < size) {
      const section = `## ${title(v, pick(rand, topics).name)}\n\n${longText(v, logNormal(rand, 2_500, 0.6, 300, 30_000), 0.15)}`;
      sections.push(section);
      length += section.length + 2;
    }
    const upload = rand() < 0.4;
    source = {
      index, id, title: subject, kind: upload ? 'upload' : 'paste', mediaType: 'text/markdown',
      origin: upload ? { fileName: `notes-${index}.md`, synthetic: true } : { synthetic: true }, originKey: null, aiAllowed,
      topics: topics.map(t => t.name), revisions: [{ id: revisionIds[0]!, text: `${sections.join('\n\n')}\n`, note: null }],
    };
  }

  const current = source.revisions[source.revisions.length - 1]!.text;
  const records: SyntheticRecord[] = [];
  const recordCount = between(rand, 0, 6);
  for (let i = 0; i < recordCount; i++) {
    const state = rand();
    const words = sentence({ ...v, plants: [{ word: own, chance: 0.2 }] }).replace(/[.?!]$/, '');
    const made: Omit<SyntheticRecord, 'statedName'> = {
      id: seededUuid(rand, 7, createdMs + 10 + i),
      kind: pick(rand, ['fact', 'requirement', 'decision', 'decision', 'question'] as const),
      title: words.slice(0, 200),
      body: paragraph(v, between(rand, 0, 2)),
      reviewState: state < 0.55 ? 'candidate' : state < 0.95 ? 'confirmed' : 'rejected',
      statedRole: source.kind === 'import' && rand() < 0.6 ? 'assistant' : 'unknown',
      span: spanIn(rand, current, source.kind === 'import'),
    };
    // Chosen from the indexes, not from the generator, so every other choice and text of a seed stays as it was.
    const n = index + i;
    records.push({ ...made, statedName: made.statedRole === 'unknown' && n % 3 === 0 ? WRITTEN_NAMES[(n / 3) % WRITTEN_NAMES.length]! : null });
  }
  return { ...source, records };
}

// ----- conversations for a synthetic chat archive ----------------------------------------------------------------

/** A reply the app kept on another branch: the first answer to a question that was asked again. */
export interface SyntheticBranch {
  /** Index (from 1) of the current reply it is an alternative to; both answer the message before it. */
  replaces: number;
  messageId: string;
  text: string;
}

/**
 * Conversation `index` of a synthetic chat archive (ADR-0015 target "Big import", ops/synthetic-archive.ts): written in
 * the same voice as syntheticSource, about `plan.sizes[index]` characters as the importer renders it, with the same code
 * names. The provider changes only the ids and labels, never the text. One conversation in ten also has an older reply
 * on another branch, as a regenerated answer leaves in a ChatGPT export. Deterministic from `<seed>:archive:<index>`.
 */
export function syntheticConversation(
  plan: SyntheticPlan, index: number, provider: 'chatgpt' | 'claude',
): { conversation: ParsedConversation; topics: string[]; branch: SyntheticBranch | null } {
  const rand = seededRng(`${plan.seed}:archive:${index}`);
  const { size, topics, shared, own, v } = voiceOf(plan, index, rand);
  const createdMs = Date.UTC(2025, 0, 1) + Math.floor(rand() * 600 * 86_400_000);
  const id = seededUuid(rand, 4);
  const subject = title(v, topics[0]!.name);
  const messages = conversationMessages(v, size, createdMs);
  messages[0] = { ...messages[0]!, text: `${capitalise(own)}${shared ? ` and ${capitalise(shared)}` : ''}: ${subject}. ${messages[0]!.text}` };
  const replies = messages.filter(m => m.role === 'assistant');
  const branch = replies.length >= 2 && rand() < 0.1
    ? { replaces: replies[Math.floor(rand() * replies.length)]!.index, messageId: seededUuid(rand, 4), text: paragraph(v, between(rand, 2, 5)) }
    : null;
  return {
    conversation: {
      provider, id, originKey: `${provider}:${id}`, title: subject, createdAt: messages[0]!.createdAt, updatedAt: messages[messages.length - 1]!.createdAt,
      linearisation: provider === 'chatgpt' ? 'current_node' : 'array_order', messages, skippedMessageCount: 0, otherBranchMessageCount: branch ? 1 : 0,
    },
    topics: topics.map(t => t.name),
    branch,
  };
}
