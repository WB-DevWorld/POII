import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './security-guard';

// The style sheets keep their order: on every page, the page's own CSS modules come after all of globals.css. A
// module rule often overrides a global one of the same weight (one class each), for example the Reader's
// `@media (min-width: 68.75em) { .toList { display: none } }` over globals.css's `.button { display: inline-flex }`.
// Between two rules of the same weight, the later one wins. The build (Turbopack) merges and orders the app's CSS
// from the whole import graph, so one page that imports a component another way can put the globals.css chunk after
// the modules on every route. That is how #381's first head showed the Reader's "Marks" link on a desktop. Next's
// `cssChunking: 'strict'` would keep import order, but only under webpack. So this test checks the order in the
// browser, against the real build.
//
// Which rules are whose: globals.css is parsed by the same browser, and a rule whose selector is one of its selectors
// is a global rule. A module's classes are renamed by the build to `<prefix>_<name>`, where <name> is a class of its
// *.module.css file; one prefix is one module. The page's own modules are those used inside #main and nowhere else
// on the page. The root layout imports its components (the theme switch among them) before globals.css, so their
// modules may come first, in that import order.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);
const src = join(__dirname, '..', 'src');
const globalsCss = readFileSync(join(src, 'app', 'globals.css'), 'utf8');

const CLASS = /\.(-?[_a-zA-Z][\w-]*)/g;
const classesOf = (css: string) => new Set(Array.from(css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(CLASS), m => m[1]!));

function moduleFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return moduleFiles(path);
    return entry.name.endsWith('.module.css') ? [path] : [];
  });
}

const globalClasses = classesOf(globalsCss);
const moduleClasses = [...new Set(moduleFiles(src).flatMap(file => [...classesOf(readFileSync(file, 'utf8'))]))].filter(name => !globalClasses.has(name));

type PageModule = { prefix: string; first: number; selector: string };
type Order = { rules: number; lastGlobal: number; lastGlobalSelector: string; pageModules: PageModule[] };

/** Where, among all the page's style rules in cascade order, globals.css's last rule and each page module's first rule stand. */
async function cssOrder(page: Page): Promise<Order> {
  return page.evaluate(
    ({ globalsText, moduleNames, globalNames }) => {
      const names = new Set(moduleNames);
      const globals = new Set(globalNames);
      /** The module a renamed class belongs to (its prefix), or undefined for any other class. */
      const prefixOf = (cls: string): string | undefined => {
        if (globals.has(cls)) return undefined;
        for (let at = cls.indexOf('_', 1); at > 0; at = cls.indexOf('_', at + 1)) {
          if (names.has(cls.slice(at + 1))) return cls.slice(0, at);
        }
        return undefined;
      };
      const inMain = new Set<string>();
      const outside = new Set<string>();
      for (const el of Array.from(document.querySelectorAll('[class]'))) {
        for (const cls of Array.from(el.classList)) {
          const prefix = prefixOf(cls);
          if (prefix !== undefined) (el.closest('#main') ? inMain : outside).add(prefix);
        }
      }
      const own = new Set([...inMain].filter(prefix => !outside.has(prefix)));

      const parsed = new CSSStyleSheet();
      parsed.replaceSync(globalsText);
      const styleRules = (list: CSSRuleList): CSSStyleRule[] =>
        Array.from(list).flatMap(rule => {
          if (rule instanceof CSSStyleRule) return [rule, ...styleRules(rule.cssRules)];
          if ('cssRules' in rule) return styleRules((rule as CSSGroupingRule).cssRules);
          return [];
        });
      const globalSelectors = new Set(styleRules(parsed.cssRules).map(rule => rule.selectorText));
      const order: { rules: number; lastGlobal: number; lastGlobalSelector: string; pageModules: { prefix: string; first: number; selector: string }[] } =
        { rules: 0, lastGlobal: -1, lastGlobalSelector: '', pageModules: [] };
      const seen = new Set<string>();
      for (const sheet of Array.from(document.styleSheets)) {
        let list: CSSRuleList;
        try {
          list = sheet.cssRules;
        } catch {
          continue;
        }
        for (const rule of styleRules(list)) {
          const at = order.rules++;
          if (globalSelectors.has(rule.selectorText)) {
            order.lastGlobal = at;
            order.lastGlobalSelector = rule.selectorText;
            continue;
          }
          for (const m of rule.selectorText.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) {
            const prefix = prefixOf(m[1]!);
            if (prefix === undefined || !own.has(prefix) || seen.has(prefix)) continue;
            seen.add(prefix);
            order.pageModules.push({ prefix, first: at, selector: rule.selectorText });
          }
        }
      }
      return order;
    },
    { globalsText: globalsCss, moduleNames: moduleClasses, globalNames: [...globalClasses] },
  );
}

async function post(request: APIRequestContext, path: string, body: unknown) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(201);
  return r.json();
}

test('on every kind of page, the page\'s own CSS modules come after all of globals.css', async ({ page, request }) => {
  expect(moduleClasses.length, 'the app has CSS modules to check').toBeGreaterThan(20);
  const content = [`Order check ${runId}`, '', 'We replace the pump in spring.'].join('\n');
  const source = await post(request, '/v1/sources', { title: `Order check ${runId}`, kind: 'paste', content });
  const needle = 'We replace the pump in spring.';
  const startChar = content.indexOf(needle);
  await post(request, '/v1/records', {
    kind: 'decision', title: `${needle} (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar, endChar: startChar + needle.length }],
  });
  // Home, the Reader (the page #381's first head broke), Ask, Search and a list.
  const pages = ['/', `/sources/${source.id}/read`, '/ask', `/search?q=${runId}`, '/records'];
  for (const path of pages) {
    await page.goto(path);
    const order = await cssOrder(page);
    expect(order.lastGlobal, `${path}: globals.css's rules are found among the page's style sheets`).toBeGreaterThanOrEqual(0);
    expect(order.pageModules.length, `${path}: the page has CSS modules of its own`).toBeGreaterThan(0);
    const early = order.pageModules.filter(m => m.first < order.lastGlobal);
    expect(
      early.map(m => `${m.selector} (rule ${m.first})`),
      `${path}: the page's own modules come after globals.css's last rule (${order.lastGlobalSelector}, rule ${order.lastGlobal} of ${order.rules})`,
    ).toEqual([]);
  }
});
