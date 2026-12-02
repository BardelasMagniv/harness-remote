import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { api, boardCookie, companyPrefix, paperclipAgents, paperclipSelftest, paperclipSummary, readBody } from './paperclip-data.mjs';
import { createPaperclipHomeRpc } from './paperclip-home-rpc.mjs';
import { createCompanyVisibility, meetingPeriod } from './company-visibility.mjs';

const loopback = '127.0.0.1';
const allowedLogin = 'kfir.bp@gmail.com';
const tailnetAddresses = new BlockList();
tailnetAddresses.addSubnet('100.64.0.0', 10, 'ipv4');
tailnetAddresses.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');
const publicHost = 'ax42.tail833b45.ts.net';
const appOrigins = new Set(['http://localhost', 'lkchats://app']);
const paperclipHome = createPaperclipHomeRpc({ appOrigins, boardCookie });
const companyVisibility = createCompanyVisibility(api);
const paperclipInbox = `/${companyPrefix}/decisions`; // the Inbox tab in this Paperclip release; /inbox redirects to Tasks
const frameAncestors = `frame-ancestors ${[...appOrigins].join(' ')}`;
const embedAssets = new Map(await Promise.all([
  ['embed.css', 'text/css'], ['embed.js', 'text/javascript'],
].map(async ([name, type]) => [`/lk/${name}`, { type, body: await readFile(new URL(name, import.meta.url)) }])));
const embedTags = '<link rel="stylesheet" href="/lk/embed.css"><script src="/lk/embed.js"></script>';
const decompressors = new Map([['gzip', createGunzip], ['br', createBrotliDecompress], ['deflate', createInflate]]);
const hopByHop = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

function endToEnd(headers) {
  const clean = { ...headers };
  for (const name of hopByHop) delete clean[name];
  for (const name of (headers.connection || '').split(',')) delete clean[name.trim().toLowerCase()];
  return clean;
}

function isEmbeddedNavigation(headers) {
  if (headers['sec-fetch-mode'] !== 'navigate') return false;
  const dest = headers['sec-fetch-dest'];
  if (dest === 'iframe') return true;
  // Android WebView and Electron can report an empty destination for the
  // Company's navigation. Android's parent sends its local referer; Electron's
  // lkchats://app parent sends none (custom schemes never leak a referer).
  // Framing itself stays limited by the frame-ancestors policy.
  const referer = headers.referer;
  return dest === 'empty' && (referer === 'http://localhost/' || referer === undefined);
}

function allowedPeer(req) {
  if (req.headers['tailscale-user-login'] !== allowedLogin) return false;
  // Tailscale Serve replaces X-Forwarded-For with the connection's source;
  // the root-only loopback firewall prevents direct callers supplying it.
  // Serve also identifies its own host as the node owner. That identity must
  // never authorize a process on this machine to use the board credential.
  const source = req.headers['x-forwarded-for'];
  const version = typeof source === 'string' && !source.includes('%') ? isIP(source) : 0;
  if (!version) return false;
  const family = version === 4 ? 'ipv4' : 'ipv6';
  if (!tailnetAddresses.check(source, family)) return false;
  const localAddresses = new BlockList();
  for (const addresses of Object.values(networkInterfaces())) {
    for (const { address, family } of addresses ?? []) {
      localAddresses.addAddress(address, family === 'IPv4' ? 'ipv4' : 'ipv6');
    }
  }
  return !localAddresses.check(source, family);
}

function allowed(req, upstream, upgrade, path) {
  // Check the browser's real origin before replacing it. The iframe's own
  // subrequests are same-origin; cross-site navigations may only read a page.
  const { origin, referer, 'sec-fetch-site': site } = req.headers;
  if (origin !== undefined && origin !== upstream.publicOrigin) return false;
  // Browsers always send a non-script-writable Origin for WebSocket
  // handshakes; Chromium does not send Sec-Fetch-Site on them.
  if (upgrade) return origin === upstream.publicOrigin;
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    // Cross-origin iframe document loads are intentional, not cross-origin API reads.
    if (site && site !== 'none' && site !== 'same-origin') {
      return !isApi(path) && req.headers['sec-fetch-mode'] === 'navigate' &&
        (req.headers['sec-fetch-dest'] === 'document' || isEmbeddedNavigation(req.headers));
    }
    return true;
  }
  if (origin === undefined && site === undefined && referer === undefined && !isApi(path)) return true;
  if (origin !== upstream.publicOrigin || site !== 'same-origin') return false;
  if (referer !== undefined) {
    try { if (new URL(referer).origin !== upstream.publicOrigin) return false; }
    catch { return false; }
  }
  return true;
}

function requestPath(raw) {
  if (!raw?.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
  const rawPath = raw.split('?', 1)[0];
  if (/%(?:25|2f|5c)/i.test(rawPath)) return null;
  try {
    const path = decodeURIComponent(rawPath);
    if (path.includes('//') || /(?:^|\/)\.{1,2}(?:\/|$)|[;?#\\]/.test(path)) return null;
    return path.toLowerCase().replace(/\/$/, '') || '/';
  } catch { return null; }
}

const isApi = path => path === '/api' || path.startsWith('/api/');
const isAuth = path => path === '/api/auth' || path.startsWith('/api/auth/');
const sessionPath = '/api/auth/get-session';

function requestHeaders(req, upstream, cookie, upgrade, session) {
  const headers = endToEnd(req.headers);
  for (const name of Object.keys(headers)) {
    if (name.startsWith('tailscale-') || name.startsWith('x-forwarded-') || name === 'forwarded') delete headers[name];
  }
  // In authenticated mode Better Auth verifies the canonical, public origin.
  // Standup and local-trusted Paperclip instead expect their loopback origin.
  headers.host = cookie ? upstream.publicAuthority : upstream.authority;
  headers['x-forwarded-host'] = upstream.publicAuthority;
  headers['x-forwarded-proto'] = 'https';
  if (!cookie && req.headers.origin !== undefined) headers.origin = upstream.origin;
  if (!cookie && req.headers.referer !== undefined) headers.referer = `${upstream.origin}/`;
  if (!upstream.paperclip || cookie) {
    delete headers.cookie;
    delete headers.authorization;
  }
  if (cookie) {
    headers.cookie = cookie.value;
  }
  if (session) headers['accept-encoding'] = 'identity';
  if (upstream.paperclip && (req.headers['sec-fetch-mode'] === 'navigate' || headers.accept?.includes('text/html'))) {
    delete headers['if-none-match'];
    delete headers['if-modified-since'];
  }
  if (upgrade) {
    headers.connection = 'Upgrade';
    headers.upgrade = 'websocket';
  }
  return headers;
}

function responseHeaders(response, cookie) {
  const headers = endToEnd(response.headers);
  delete headers['x-frame-options'];
  const upstreamCsp = response.headers['content-security-policy'];
  // Replace only the framing rule, keeping the rest of every policy enforced.
  headers['content-security-policy'] = upstreamCsp
    ? upstreamCsp.split(',').map(policy => [...policy.split(';').map(rule => rule.trim()).filter(rule => rule && !/^frame-ancestors(?:\s|$)/i.test(rule)), frameAncestors].join('; ')).join(', ')
    : frameAncestors;
  if (cookie && headers['set-cookie']) {
    const cookies = headers['set-cookie'].filter(line => line.split('=', 1)[0].trim() !== cookie.name);
    if (cookies.length) headers['set-cookie'] = cookies;
    else delete headers['set-cookie'];
  }
  return headers;
}

function sendHttpError(res, code) {
  if (!res.headersSent) res.writeHead(code).end();
  else res.destroy();
}

function sendSocketError(socket, code) {
  socket.end(`HTTP/1.1 ${code} ${http.STATUS_CODES[code]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

function json(res, status, data, extraHeaders = {}) {
  res.writeHead(status, { ...extraHeaders, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(data));
}

async function serveLk(req, res, path, upstream) {
  const home = upstream.paperclip && paperclipHome(req, res, path);
  if (home) return await home;
  const origin = req.headers.origin;
  const appSummary = upstream.paperclip && path === '/lk/summary' && appOrigins.has(origin);
  const cors = appSummary ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {};
  const meetingRead = !upstream.paperclip && (path === '/lk/weekly' || path === '/lk/meeting');
  if (!appSummary && !allowed(req, upstream, false, meetingRead ? '/api/meeting' : path)) return sendHttpError(res, 403);
  if (req.method === 'OPTIONS' && appSummary && req.headers['access-control-request-method'] === 'GET') {
    return res.writeHead(204, { ...cors, 'access-control-allow-methods': 'GET', 'cache-control': 'no-store' }).end();
  }
  if (req.method !== 'GET') return sendHttpError(res, appSummary && req.method !== 'OPTIONS' && req.method !== 'HEAD' ? 403 : 405);
  if (meetingRead) {
    const threaded = path === '/lk/meeting';
    const range = threaded ? null : /^\/lk\/weekly\?since=(\d{1,15})&until=(\d{1,15})$/.exec(req.url);
    const since = Number(range?.[1]), until = Number(range?.[2]);
    if (threaded ? req.url !== '/lk/meeting' : !meetingPeriod(since, until)) return json(res, 400, { error: 'invalid_request' });
    try {
      const cookie = await boardCookie();
      if (!cookie) throw new Error('Paperclip board credential unavailable');
      return json(res, 200, await (threaded ? companyVisibility.meeting(cookie) : companyVisibility.weekly(cookie, since, until)));
    } catch { return json(res, 502, { error: 'Company meeting evidence unavailable' }); }
  }
  const asset = upstream.paperclip && embedAssets.get(path);
  if (asset) {
    return res.writeHead(200, { 'content-type': `${asset.type}; charset=utf-8`, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }).end(asset.body);
  }
  const operation = upstream.paperclip
    ? path === '/lk/summary' ? paperclipSummary : path === '/lk/selftest' ? paperclipSelftest : null
    : path === '/lk/agents' ? paperclipAgents : null;
  if (!operation) return sendHttpError(res, 404);
  try { json(res, 200, await operation(await boardCookie()), cors); }
  catch { json(res, 502, { error: 'Paperclip data unavailable' }, cors); }
}

async function sendEmbeddedHtml(req, response, res, headers) {
  try {
    const encoding = headers['content-encoding'];
    const decompress = encoding && encoding !== 'identity' && decompressors.get(encoding);
    if (encoding && encoding !== 'identity' && !decompress) return sendHttpError(res, 502);
    const body = req.method === 'HEAD' ? '' : await readBody(decompress ? response.pipe(decompress()) : response);
    const head = /<head(?:\s[^>]*)?>/i.exec(body);
    const offset = head ? head.index + head[0].length : 0;
    delete headers['content-length'];
    delete headers['content-encoding'];
    delete headers.etag;
    delete headers['last-modified'];
    headers['cache-control'] = 'no-store';
    res.writeHead(response.statusCode, headers).end(req.method === 'HEAD' ? undefined : body.slice(0, offset) + embedTags + body.slice(offset));
  } catch { sendHttpError(res, 502); }
}

function dial(req, upstream, cookie, upgrade, session = false) {
  const proxy = http.request({ hostname: loopback, port: upstream.port, path: req.url, method: req.method, headers: requestHeaders(req, upstream, cookie, upgrade, session) });
  proxy.setTimeout(30_000, () => proxy.destroy());
  return proxy;
}

async function sendSession(response, res, headers) {
  try {
    const parts = [];
    let bytes = 0;
    for await (const part of response) {
      bytes += part.length;
      if (bytes > 64 * 1024) throw new Error('Unexpected session response size');
      parts.push(part);
    }
    if (response.statusCode !== 200 || headers['content-encoding']) return sendHttpError(res, 502);
    const body = JSON.parse(Buffer.concat(parts, bytes).toString('utf8'));
    const { session, user } = body || {};
    const safe = session && user ? {
      session: { id: session.id, userId: session.userId },
      user: { id: user.id, email: user.email, name: user.name, image: user.image },
      // The bundled UI treats a missing (as opposed to null) front-end DSN
      // as an invalid session. Keep the public field, never the auth token.
      sentryDsn: typeof body.sentryDsn === 'string' ? body.sentryDsn : null,
      sentryEnvironment: typeof body.sentryEnvironment === 'string' ? body.sentryEnvironment : null,
    } : null;
    delete headers['content-length'];
    delete headers.etag;
    headers['content-type'] = 'application/json';
    headers['cache-control'] = 'no-store';
    res.writeHead(200, headers).end(JSON.stringify(safe));
  } catch { sendHttpError(res, 502); }
}

function createGate(publicPort, port, paperclip = false) {
  const authority = `${loopback}:${port}`;
  const publicAuthority = `${publicHost}:${publicPort}`;
  const upstream = { port, paperclip, authority, publicAuthority, origin: `http://${authority}`, publicOrigin: `https://${publicAuthority}` };
  const server = http.createServer(async (req, res) => {
    if (!allowedPeer(req)) return sendHttpError(res, 403);
    const path = requestPath(req.url);
    if (path?.startsWith('/lk/')) return void serveLk(req, res, path, upstream);
    if (!allowed(req, upstream, false, path || '/api')) return sendHttpError(res, 403);
    if (!path) return sendHttpError(res, 400);
    let cookie;
    try { cookie = paperclip ? await boardCookie() : null; }
    catch { return sendHttpError(res, 502); }
    if (res.destroyed) return;
    if (cookie && req.method === 'GET' && req.url === '/' && isEmbeddedNavigation(req.headers)) {
      // Keep the standalone root unchanged; Paperclip resolves the company Inbox.
      return res.writeHead(302, { location: paperclipInbox, 'cache-control': 'no-store' }).end();
    }
    const session = cookie && path === sessionPath && req.method === 'GET';
    // The browser can identify the board user, not sign out or revoke the
    // shared session supplied by the gate.
    if (cookie && isAuth(path) && !session) return sendHttpError(res, 403);
    let proxy;
    try { proxy = dial(req, upstream, cookie, false, session); }
    catch { return sendHttpError(res, 400); }
    proxy.on('error', () => sendHttpError(res, 502));
    res.on('close', () => { if (!res.writableFinished) proxy.destroy(); });
    req.on('error', () => proxy.destroy());
    proxy.on('response', response => {
      proxy.setTimeout(0);
      response.on('error', () => res.destroy());
      const headers = responseHeaders(response, cookie);
      if (session) return void sendSession(response, res, headers);
      if (paperclip && /^text\/html(?:;|$)/i.test(headers['content-type'] || '')) {
        return void sendEmbeddedHtml(req, response, res, headers);
      }
      res.writeHead(response.statusCode, headers);
      response.pipe(res);
    });
    req.pipe(proxy);
  });

  server.on('upgrade', async (req, client, head) => {
    client.on('error', () => client.destroy());
    if (!allowedPeer(req)) return sendSocketError(client, 403);
    const path = requestPath(req.url);
    if (!allowed(req, upstream, true, path || '/api')) return sendSocketError(client, 403);
    if (!path || req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket') return sendSocketError(client, 400);
    let cookie;
    try { cookie = paperclip ? await boardCookie() : null; }
    catch { return sendSocketError(client, 502); }
    if (client.destroyed) return;
    if (cookie && isAuth(path)) return sendSocketError(client, 403);
    let proxy;
    try { proxy = dial(req, upstream, cookie, true); }
    catch { return sendSocketError(client, 400); }
    client.once('close', () => proxy.destroy());
    proxy.on('error', () => sendSocketError(client, 502));
    proxy.on('response', response => {
      response.resume();
      sendSocketError(client, response.statusCode);
    });
    proxy.on('upgrade', (response, socket, initial) => {
      if (response.statusCode !== 101 || response.headers.upgrade?.toLowerCase() !== 'websocket') {
        socket.destroy();
        return sendSocketError(client, 502);
      }
      socket.setTimeout(0);
      socket.on('error', () => client.destroy());
      socket.on('close', () => client.destroy());
      client.on('close', () => socket.destroy());
      const headers = { ...responseHeaders(response, cookie), connection: 'Upgrade', upgrade: 'websocket' };
      let reply = 'HTTP/1.1 101 Switching Protocols\r\n';
      for (const [name, value] of Object.entries(headers)) {
        for (const line of Array.isArray(value) ? value : [value]) reply += `${name}: ${line}\r\n`;
      }
      client.write(reply + '\r\n');
      if (initial.length) client.write(initial);
      if (head.length) socket.write(head);
      socket.pipe(client).pipe(socket);
    });
    proxy.end();
  });
  server.listen(publicPort, loopback);
}

createGate(8443, 4747);
createGate(8445, 3100, true);
