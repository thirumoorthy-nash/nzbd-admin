import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

async function withProxy(t, tls, check) {
  const dir = await mkdtemp(path.join(tmpdir(), 'admin-proxy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'index.html'), '<h1>Fixture</h1>');
  const api = http.createServer((request, response) => response.end(JSON.stringify(request.headers)));
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  t.after(() => api.close());
  const proxy = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
    env: { ...process.env, ADMIN_TLS_PROXY: tls ? '1' : '0', HOST: '127.0.0.1',
      PORT: '0', API_HOST: '127.0.0.1', API_PORT: String(api.address().port), DIST_DIR: dir },
  });
  t.after(async () => {
    if (proxy.exitCode === null) {
      proxy.kill('SIGTERM');
      await once(proxy, 'exit');
    }
  });
  const [status] = await once(proxy.stdout, 'data');
  const base = status.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(base);
  await check(base);
}

test('default connection overwrites browser forwarding headers', async (t) => {
  await withProxy(t, false, async (base) => {
    const response = await fetch(base + '/api/admin/health', { headers: {
      'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https', forwarded: 'for=203.0.113.9',
    } });
    const headers = await response.json();
    assert.equal(headers['x-forwarded-for'], '127.0.0.1');
    assert.equal(headers['x-forwarded-proto'], 'http');
    assert.equal(headers.forwarded, undefined);
    assert.equal(response.headers.get('strict-transport-security'), null);
  });
});

test('TLS proxy accepts one valid HTTPS hop and rejects missing or ambiguous client identity', async (t) => {
  await withProxy(t, true, async (base) => {
    const api = base + '/api/admin/health';
    for (const client of ['', '203.0.113.99, 127.0.0.1', 'not-an-ip']) {
      assert.equal((await fetch(api, { headers: { 'x-forwarded-proto': 'https', 'x-forwarded-for': client } })).status, 403);
    }
    assert.equal((await fetch(api)).status, 403);
    const valid = await fetch(api, { headers: { 'x-forwarded-proto': 'https', 'x-forwarded-for': '2001:db8::12' } });
    assert.equal(valid.status, 200);
    assert.equal((await valid.json())['x-forwarded-for'], '2001:db8::12');
    assert.match(valid.headers.get('strict-transport-security'), /max-age/);
    assert.equal((await fetch(base + '/')).status, 200); // PM2's loopback health probe
  });
});
