// =============================================================================
// NZBD Admin frontend server (run by PM2, replaces nginx for this app).
//
//   /                -> static SPA build (dist/), index.html fallback
//   /api/admin/*     -> admin FastAPI backend on 127.0.0.1:API_PORT
//   /api/*           -> 404 (nothing else on the backend is exposed)
//
// Only Node built-ins, so production needs no extra packages.
//
// Env:
//   ADMIN_TLS_PROXY=1  accept proxied HTTPS API traffic from a local TLS proxy
//   HOST       bind address (default: 0.0.0.0)
//   PORT       listen port (default: 8080)
//   API_HOST   backend host (default: 127.0.0.1)
//   API_PORT   backend port (default: 8090)
//   API_BASE_URL  API prefix stripped before routing (default: /v1)
//   DIST_DIR   build directory (default: ./dist next to this file)
// =============================================================================
import http from 'node:http';
import fs from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const TLS_PROXY = process.env.ADMIN_TLS_PROXY === '1';
const HOST = TLS_PROXY ? '127.0.0.1' : process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 8080);
const API_HOST = process.env.API_HOST || '127.0.0.1';
const API_PORT = Number(process.env.API_PORT || 8090);
// Prefix the SPA is built with (VITE_API_BASE_URL); stripped before routing
const API_BASE_URL = (process.env.API_BASE_URL ?? '/v1').replace(/\/+$/, '');
const DIST_DIR = path.resolve(
  process.env.DIST_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist'),
);
const INDEX_FILE = path.join(DIST_DIR, 'index.html');

// Edge burst protection. The API enforces shared MongoDB sign-in budgets.
const API_LIMIT = { windowMs: 1_000, max: 30 };
const MAX_BODY_BYTES = 1024 * 1024;
const PROXY_TIMEOUT_MS = 60_000;

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=()',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
    "font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.map']);

// Hop-by-hop headers must not be forwarded by a proxy
const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
]);

const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });

// ── Rate limiting (fixed window, per client IP) ─────────────
const buckets = new Map();

function rateLimited(key, { windowMs, max }) {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  bucket.count += 1;
  return bucket.count > max;
}

setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) if (now >= bucket.resetAt) buckets.delete(key);
}, 60_000).unref();

// ── Helpers ─────────────────────────────────────────────────
function peerIp(req) {
  return (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

function trustedHttps(req) {
  return TLS_PROXY && peerIp(req) === '127.0.0.1'
    && req.headers['x-forwarded-proto'] === 'https'
    && typeof req.headers['x-forwarded-for'] === 'string'
    && isIP(req.headers['x-forwarded-for']) !== 0;
}

function clientIp(req) {
  return trustedHttps(req) ? req.headers['x-forwarded-for'] : peerIp(req);
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function log(req, status, started) {
  const ms = Date.now() - started;
  console.log(`${clientIp(req)} ${req.method} ${(req.url || '/').split('?')[0]} ${status} ${ms}ms`);
}

// ── API proxy ───────────────────────────────────────────────
function proxyApi(req, res, started) {
  if (TLS_PROXY && !trustedHttps(req)) {
    sendJson(res, 403, { detail: 'HTTPS proxy required' });
    return log(req, 403, started);
  }
  const ip = clientIp(req);
  if (rateLimited(ip, API_LIMIT)) {
    sendJson(res, 429, { detail: 'Too many requests' });
    return log(req, 429, started);
  }

  const declared = Number(req.headers['content-length'] || 0);
  if (declared > MAX_BODY_BYTES) {
    sendJson(res, 413, { detail: 'Request body too large' });
    return log(req, 413, started);
  }

  const headers = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (!HOP_BY_HOP.has(name) && name !== 'forwarded' && !name.startsWith('x-forwarded-')) headers[name] = value;
  }
  // Pass only the connection's identity or the verified local proxy's single-hop identity.
  headers['x-forwarded-for'] = ip;
  headers['x-real-ip'] = ip;
  headers['x-forwarded-proto'] = trustedHttps(req) ? 'https' : 'http';
  headers['x-forwarded-host'] = req.headers.host || '';

  const upstream = http.request(
    { host: API_HOST, port: API_PORT, method: req.method, path: req.url, headers, agent },
    (upRes) => {
      const outHeaders = { ...SECURITY_HEADERS };
      for (const [name, value] of Object.entries(upRes.headers)) {
        if (!HOP_BY_HOP.has(name.toLowerCase())) outHeaders[name] = value;
      }
      res.writeHead(upRes.statusCode || 502, outHeaders);
      upRes.pipe(res);
      upRes.on('end', () => log(req, upRes.statusCode, started));
    },
  );

  upstream.setTimeout(PROXY_TIMEOUT_MS, () => upstream.destroy(new Error('upstream timeout')));
  upstream.on('error', (err) => {
    console.error(`proxy error: ${err.message}`);
    if (!res.headersSent) sendJson(res, 503, { detail: 'Admin server temporarily unavailable' });
    else res.destroy();
    log(req, 503, started);
  });

  let received = 0;
  req.on('data', (chunk) => {
    received += chunk.length;
    if (received > MAX_BODY_BYTES) {
      upstream.destroy();
      if (!res.headersSent) sendJson(res, 413, { detail: 'Request body too large' });
      req.destroy();
    }
  });
  req.pipe(upstream);
}

// ── Static files ────────────────────────────────────────────
function resolveStatic(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  // Dotfiles are never served (same as nginx `location ~ /\.`)
  if (decoded.split('/').some((part) => part.startsWith('.'))) return null;
  const filePath = path.join(DIST_DIR, decoded);
  if (filePath !== DIST_DIR && !filePath.startsWith(DIST_DIR + path.sep)) return null;
  return filePath;
}

function serveFile(req, res, filePath, started) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      sendJson(res, 500, { detail: 'Frontend build missing' });
      return log(req, 500, started);
    }

    const ext = path.extname(filePath).toLowerCase();
    // Vite hashes files under /assets/, so they can be cached forever
    const immutable = filePath.startsWith(path.join(DIST_DIR, 'assets') + path.sep);
    const headers = {
      ...SECURITY_HEADERS,
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'Last-Modified': stat.mtime.toUTCString(),
      Vary: 'Accept-Encoding',
    };

    if (!immutable && req.headers['if-modified-since'] === headers['Last-Modified']) {
      res.writeHead(304, headers);
      res.end();
      return log(req, 304, started);
    }

    const gzip =
      COMPRESSIBLE.has(ext) && stat.size >= 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    if (gzip) headers['Content-Encoding'] = 'gzip';
    else headers['Content-Length'] = stat.size;

    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return log(req, 200, started);
    }
    const stream = fs.createReadStream(filePath);
    (gzip ? stream.pipe(zlib.createGzip()) : stream).pipe(res);
    res.on('finish', () => log(req, 200, started));
  });
}

function serveStatic(req, res, started) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { ...SECURITY_HEADERS, Allow: 'GET, HEAD' });
    res.end();
    return log(req, 405, started);
  }

  const urlPath = req.url.split('?')[0];
  const filePath = resolveStatic(urlPath);
  if (!filePath) {
    res.writeHead(404, SECURITY_HEADERS);
    res.end();
    return log(req, 404, started);
  }

  fs.stat(filePath, (err, stat) => {
    if (!err && stat.isFile()) return serveFile(req, res, filePath, started);
    // Missing hashed assets are real 404s; everything else is an SPA route
    if (urlPath.startsWith('/assets/')) {
      res.writeHead(404, SECURITY_HEADERS);
      res.end();
      return log(req, 404, started);
    }
    serveFile(req, res, INDEX_FILE, started);
  });
}

// ── Server ──────────────────────────────────────────────────
if (!fs.existsSync(INDEX_FILE)) {
  console.error(`No frontend build at ${DIST_DIR}. Run: npm run build`);
  process.exit(1);
}

const server = http.createServer((req, res) => {
  const started = Date.now();
  if (trustedHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  if (API_BASE_URL && req.url?.startsWith(`${API_BASE_URL}/api/`)) {
    req.url = req.url.slice(API_BASE_URL.length);
  }
  const urlPath = (req.url || '/').split('?')[0];

  if (urlPath === '/api/admin' || urlPath.startsWith('/api/admin/')) return proxyApi(req, res, started);
  if (urlPath === '/api' || urlPath.startsWith('/api/')) {
    sendJson(res, 404, { detail: 'Not Found' });
    return log(req, 404, started);
  }
  serveStatic(req, res, started);
});

server.headersTimeout = 30_000;
server.requestTimeout = 90_000;

server.listen(PORT, HOST, () => {
  console.log(`NZBD Admin frontend on http://${HOST}:${server.address().port} (api -> ${API_HOST}:${API_PORT}, dist ${DIST_DIR})`);
});

function shutdown(signal) {
  console.log(`${signal} received, closing server`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
