// The page budget check's counting proxy (docs/quality/page-budgets.md, "How it is checked"). Only in the budget run
// (POII_E2E_BUDGET=1, playwright.config.ts): the web server's API_INTERNAL_URL points here, and every call a page's
// server render makes passes through on its way to the API. Nothing is kept but each call's method, path, status,
// size and timing, from one page to the next: `/__budget/mark` starts a page, `/__budget/calls` answers its calls.
// Bodies are passed on untouched and never stored.
import http from 'node:http';

const listen = Number(process.env.BUDGET_PROXY_PORT ?? 3002);
const apiPort = Number(process.env.SMOKE_API_PORT ?? 3001);
let calls = [];
const now = () => Number(process.hrtime.bigint() / 1000n) / 1000;

http.createServer((req, res) => {
  if (req.url === '/__budget/mark') { calls = []; res.end('ok'); return; }
  if (req.url === '/__budget/calls') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(calls)); return; }
  if (req.url === '/__budget/ready') { res.end('ok'); return; }
  const start = now();
  const upstream = http.request({ host: '127.0.0.1', port: apiPort, path: req.url, method: req.method, headers: req.headers }, answer => {
    let bytes = 0;
    res.writeHead(answer.statusCode ?? 502, answer.headers);
    answer.on('data', chunk => { bytes += chunk.length; res.write(chunk); });
    answer.on('end', () => {
      res.end();
      calls.push({ method: req.method, path: (req.url ?? '').split('?')[0], status: answer.statusCode, bytes, start, end: now() });
    });
  });
  upstream.on('error', () => { res.statusCode = 502; res.end(); });
  req.pipe(upstream);
}).listen(listen, '127.0.0.1');
