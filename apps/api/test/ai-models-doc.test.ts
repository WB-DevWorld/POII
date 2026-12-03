// ADR-0018 §4: docs/ai-models.md mirrors the price table in apps/api/src/ai/pricing.ts for people, and the two change
// together. This test fails when they disagree: a model marked "yes" in the page's "In `pricing.ts`" column must be in
// PRICES with every rate the page lists (input, output, the shortest cache write, cache read, the long-prompt rates and
// threshold), every model in PRICES must be such a row, the tiers must be TIER_DEFAULTS, and the date the prices were
// read must be PRICE_VERSION. No database, no provider.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PRICE_VERSION, PRICES, TIER_DEFAULTS, type ModelPrice } from '../src/ai/pricing.js';
import type { AiProviderName } from '../src/ports/ai-execution.js';

const doc = readFileSync(new URL('../../../docs/ai-models.md', import.meta.url), 'utf8');

/** The text of one `## ` section, up to the next one. */
function section(heading: string): string {
  const start = doc.indexOf(`\n## ${heading}`);
  assert.ok(start >= 0, `docs/ai-models.md has no "## ${heading}" section`);
  const end = doc.indexOf('\n## ', start + 4);
  return doc.slice(start, end < 0 ? undefined : end);
}

/** The first table of a section, as rows of cells keyed by the header's words. */
function table(text: string): Array<Record<string, string>> {
  const lines = text.split('\n').filter(line => line.startsWith('|'));
  assert.ok(lines.length >= 3, 'a table with a header, a separator and rows');
  const cells = (line: string) => line.slice(1, line.lastIndexOf('|')).split('|').map(cell => cell.trim());
  const header = cells(lines[0]!);
  return lines.slice(2).map(line => Object.fromEntries(cells(line).map((cell, i) => [header[i]!, cell])));
}

const usd = (cell: string | undefined): number => {
  assert.ok(cell !== undefined && /^\d+(\.\d+)?$/.test(cell), `a price, not "${cell}"`);
  return Number(cell);
};
const pair = (cell: string | undefined): [number, number] => {
  const [a, b] = (cell ?? '').split('/').map(part => part.trim());
  return [usd(a), usd(b)];
};
const modelOf = (cell: string | undefined): string => {
  const match = /^`([^`]+)`/.exec(cell ?? '');
  assert.ok(match, `a model id in backticks, not "${cell}"`);
  return match[1]!;
};
const inCode = (row: Record<string, string>): boolean => {
  const cell = row['In `pricing.ts`'];
  assert.ok(cell === 'yes' || cell === 'no', `"In \`pricing.ts\`" is yes or no, not "${cell}"`);
  return cell === 'yes';
};

/** Every model the page marks as in the code, with its rates as the page lists them. */
function documented(provider: AiProviderName): Map<string, Omit<ModelPrice, 'readOn' | 'page' | 'retiresOn'>> {
  const out = new Map<string, Omit<ModelPrice, 'readOn' | 'page' | 'retiresOn'>>();
  if (provider === 'anthropic') {
    const text = section('Anthropic');
    for (const row of table(text)) {
      if (!inCode(row)) continue;
      const model = modelOf(row.Model);
      const rates = {
        inputUsdPerMTok: usd(row.Input), outputUsdPerMTok: usd(row.Output),
        cacheWriteUsdPerMTok: usd(row['Cache write 5 min']), cacheReadUsdPerMTok: usd(row['Cache read']),
      };
      // A model priced higher for long prompts has two rows: "prompt up to N tokens" and "prompt over N tokens".
      const over = /prompt over ([\d,]+) tokens/.exec(row.Model ?? '');
      if (over) {
        const base = out.get(model);
        assert.ok(base, `${model}: the "up to" row comes before the "over" row`);
        base.longContext = { overInputTokens: Number(over[1]!.replaceAll(',', '')), ...rates };
      } else {
        out.set(model, { provider, model, ...rates });
      }
    }
  } else {
    const text = section('OpenAI');
    const threshold = /Prompts up to ([\d,]+) input tokens/.exec(text);
    assert.ok(threshold, 'the OpenAI section names its long-prompt threshold');
    assert.match(text, /2× input and 2× the cache prices, and 1\.5× output/, 'the long-prompt rule the code applies');
    for (const row of table(text)) {
      if (!inCode(row)) continue;
      const model = modelOf(row.Model);
      const [longIn, longOut] = pair(row['Long in / out']);
      const cacheWrite = usd(row['Cache write 30 min']);
      const cacheRead = usd(row['Cached input']);
      out.set(model, {
        provider, model, inputUsdPerMTok: usd(row.Input), outputUsdPerMTok: usd(row.Output), cacheWriteUsdPerMTok: cacheWrite, cacheReadUsdPerMTok: cacheRead,
        longContext: {
          overInputTokens: Number(threshold[1]!.replaceAll(',', '')), inputUsdPerMTok: longIn, outputUsdPerMTok: longOut,
          cacheWriteUsdPerMTok: Math.round(cacheWrite * 2000) / 1000, cacheReadUsdPerMTok: Math.round(cacheRead * 2000) / 1000,
        },
      });
    }
  }
  return out;
}

test('docs/ai-models.md lists exactly the models of pricing.ts, at the same prices', () => {
  for (const provider of ['anthropic', 'openai'] as const) {
    const page = documented(provider);
    assert.deepEqual([...page.keys()].sort(), Object.keys(PRICES[provider]).sort(), `${provider}: the models marked "yes" are the models in PRICES`);
    for (const [model, rates] of page) {
      const { readOn: _readOn, page: _page, retiresOn: _retiresOn, ...code } = PRICES[provider][model]!;
      assert.deepEqual(code, rates, `${provider} ${model}: pricing.ts and docs/ai-models.md differ`);
    }
  }
});

test('docs/ai-models.md names the tiers of TIER_DEFAULTS', () => {
  const rows = table(section('Tiers'));
  assert.deepEqual(rows.map(row => row.Tier), ['small', 'mid', 'top']);
  for (const row of rows) {
    const tier = row.Tier as 'small' | 'mid' | 'top';
    assert.equal(modelOf(row.Anthropic), TIER_DEFAULTS.anthropic[tier], `anthropic ${tier}`);
    assert.equal(modelOf(row.OpenAI), TIER_DEFAULTS.openai[tier], `openai ${tier}`);
  }
});

test('the price table\'s version is the date its prices were read, and every row was read then from a listed page', () => {
  const read = /^## Sources, read (\d{4}-\d{2}-\d{2})$/m.exec(doc);
  assert.ok(read, 'docs/ai-models.md says when its sources were read');
  assert.equal(PRICE_VERSION, read[1], 'PRICE_VERSION is the date in "Sources, read"');
  const checked = /\*\*Last checked: (\d{4}-\d{2}-\d{2})\.\*\*/.exec(doc);
  assert.ok(checked && checked[1]! >= PRICE_VERSION, 'Last checked is on or after the date the prices were read');
  for (const price of [...Object.values(PRICES.anthropic), ...Object.values(PRICES.openai)]) {
    assert.ok(price.readOn <= PRICE_VERSION, `${price.model} was read on or before the table's date`);
    assert.ok(doc.includes(`<${price.page}>`), `${price.model}: its page ${price.page} is a listed source`);
  }
});
