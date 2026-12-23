// The page budget check's counting proxy (docs/quality/page-budgets.md, "How it is checked"). Only in the budget run
// (POII_E2E_BUDGET=1, playwright.config.ts): the web server's API_INTERNAL_URL points here, and every call a page's
// server render makes passes through on its way to the API. Each answer is held BUDGET_PROXY_DELAY_MS (60 ms) before
// it is passed on, as a slower network would, so a call that waits for another starts visibly after it ends, however
// fast the local API is (test/budget-rounds.ts). Nothing is kept but each call's method, path, status, size, timing
// and, for an answer of 500 or above, its error code: `/__budget/mark` starts a page, `/__budget/calls` answers its
// calls. Bodies are passed on untouched and never stored.
import http from 'node:http';

const listen = Number(process.env.BUDGET_PROXY_PORT ?? 3002);
const apiPort = Number(process.env.SMOKE_API_PORT ?? 3001);
const delay = Number(process.env.BUDGET_PROXY_DELAY_MS ?? 60);
let calls = [];
const now = () => Number(process.hrtime.bigint() / 1000n) / 1000;

http.createServer((req, res) => {
  if (req.url === '/__budget/mark') { calls = []; res.end('ok'); return; }
  if (req.url === '/__budget/calls') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(calls)); return; }
  if (req.url === '/__budget/ready') { res.end('ok'); return; }
  const start = now();
  const upstream = http.request({ host: '127.0.0.1', port: apiPort, path: req.url, method: req.method, headers: req.headers }, answer => {
    const chunks = [];
    answer.on('data', chunk => chunks.push(chunk));
    answer.on('end', () => setTimeout(() => {
      const body = Buffer.concat(chunks);
      const status = answer.statusCode ?? 502;
      let error = null;
      if (status >= 500) { try { error = JSON.parse(body.toString('utf8')).error ?? null; } catch { error = null; } }
      res.writeHead(status, answer.headers);
      res.end(body);
      calls.push({ method: req.method, path: (req.url ?? '').split('?')[0], status, error, bytes: body.length, start, end: now() });
    }, delay));
  });
  upstream.on('error', () => { res.statusCode = 502; res.end(); calls.push({ method: req.method, path: (req.url ?? '').split('?')[0], status: 502, error: 'proxy', bytes: 0, start, end: now() }); });
  req.pipe(upstream);
}).listen(listen, '127.0.0.1');
