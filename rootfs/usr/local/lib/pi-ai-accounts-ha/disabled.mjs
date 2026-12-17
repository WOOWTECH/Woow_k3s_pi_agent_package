import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

// k3s: what the "AI 帳號" settings tab shows when the deployment has not enabled the
// page (PI_AI_ACCOUNTS_ENABLED is not exactly "true"; see pi-omnigent-ha/launch.mjs).
// The tab is compiled into Pi Web and the settings gateway forwards /ai-accounts here
// either way, so this answers on the same socket with a fixed notice. It imports no
// account store or login code, reads no home directory or credential file, starts no
// process and accepts no input; the account API answers AI_ACCOUNTS_DISABLED.
const staticRoot = '/usr/local/share/pi-ai-accounts-ha';
const page = `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AI 帳號 · Pi Agent</title><link rel="stylesheet" href="/ai-accounts/style.css"></head>
<body><p id="notice" role="status">這個環境沒有開啟「AI 帳號」頁面。開啟後可以保存、切換 Claude Code／Codex 的登入。</p>
<main><header><h1>AI 帳號</h1></header>
<section><p class="hint">需要的話，請管理者設定 PI_AI_ACCOUNTS_ENABLED=true 後重新啟動。</p></section>
</main></body></html>
`;
const security = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; style-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'" };

export function createAccountsServer({ directory = staticRoot } = {}) {
  const server = http.createServer((req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(JSON.stringify(body));
    };
    let pathname;
    try { pathname = new URL(req.url, 'http://localhost').pathname; } catch { return reply(400, { error: { code: 'INVALID_REQUEST' } }); }
    if (pathname === '/api/ai-accounts') return reply(404, { error: { code: 'AI_ACCOUNTS_DISABLED' } });
    if (req.method !== 'GET' && req.method !== 'HEAD') return reply(404, { error: { code: 'NOT_FOUND' } });
    if (pathname === '/ai-accounts' || pathname === '/ai-accounts/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...security });
      return res.end(req.method === 'HEAD' ? undefined : page);
    }
    if (pathname === '/ai-accounts/style.css') {
      let css;
      try { css = fs.readFileSync(path.join(directory, 'style.css'), 'utf8'); }
      catch { return reply(404, { error: { code: 'NOT_FOUND' } }); }
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', ...security });
      return res.end(req.method === 'HEAD' ? undefined : css);
    }
    return reply(404, { error: { code: 'NOT_FOUND' } });
  });
  return { server, close() { server.close(); server.closeAllConnections(); } };
}
