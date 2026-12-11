import assert from 'node:assert/strict';
import test from 'node:test';
import net from 'node:net';
import dns from 'node:dns';
import { EventEmitter, once } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';

const loadRelay = () => import('../plugins/hermes-tab/src/relay.mjs');
const connectClient = port => new Promise((resolve, reject) => {
  const socket = net.connect({ host: '127.0.0.1', port }, () => resolve(socket));
  socket.once('error', reject);
});
const readUntil = (socket, marker) => new Promise((resolve, reject) => {
  let text = '';
  const data = chunk => { text += chunk; if (text.includes(marker)) { cleanup(); resolve(text); } };
  const error = err => { cleanup(); reject(err); };
  const timer = setTimeout(() => error(new Error('relay response timed out')), 3000);
  function cleanup() { clearTimeout(timer); socket.off('data', data); socket.off('error', error); }
  socket.on('data', data).once('error', error);
});

test('CONNECT authority validation refuses ambiguous, local, non-TLS and malformed targets', async () => {
  const { parseTarget, isPublicAddress } = await loadRelay();
  for (const target of ['localhost:443', '127.0.0.1:443', '[::1]:443', '[::ffff:127.0.0.1]:443',
    '169.254.169.254:443', '10.0.0.1:443', 'example.com:22', 'example.com:0', 'example.com:no',
    'example.com:443/path', 'user@example.com:443', 'https://example.com', 'example.com:443:80',
    'example.com\r\nX: y', '', 'a..example:443']) {
    assert.equal(parseTarget(target), null, target);
  }
  assert.deepEqual(parseTarget('login.example.com:443'), { host: 'login.example.com', port: 443 });
  assert.equal(isPublicAddress('192.168.0.1'), false);
  assert.equal(isPublicAddress('fc00::1'), false);
  assert.equal(isPublicAddress('fe80::1'), false);
  assert.equal(isPublicAddress('93.184.216.34'), true);
});

test('relay binds only loopback, rejects invalid requests and closes pending sockets', async t => {
  const { startRelay } = await loadRelay();
  const relay = await startRelay();
  t.after(() => relay.close());
  assert.equal(relay.host, '127.0.0.1');
  const client = await connectClient(relay.port);
  t.after(() => client.destroy());
  const response = readUntil(client, '\r\n\r\n');
  client.write('CONNECT localhost:443 HTTP/1.1\r\nHost: localhost:443\r\n\r\n');
  assert.match(await response, /^HTTP\/1\.1 403 /);
  const pending = await connectClient(relay.port);
  const ended = once(pending, 'close');
  await relay.close();
  await ended;
  await relay.close();
  await assert.rejects(connectClient(relay.port), { code: 'ECONNREFUSED' });
});

test('relay forwards CONNECT head and tunnel bytes and closes both sides', async t => {
  // Only the public DNS/TCP boundary is redirected; HTTP parsing and all tunnel sockets are real.
  const originalConnect = net.connect;
  const originalLookup = dns.lookup;
  const echo = net.createServer(socket => socket.pipe(socket));
  echo.listen(0, '127.0.0.1');
  await once(echo, 'listening');
  const upstreamPort = echo.address().port;
  t.after(() => new Promise(resolve => echo.close(resolve)));
  t.mock.method(dns, 'lookup', (host, ...args) => host === 'login.example.com'
    ? args.at(-1)(null, '93.184.216.34', 4) : originalLookup(host, ...args));
  t.mock.method(net, 'connect', (options, listener) => originalConnect(
    options.host === '93.184.216.34' ? { host: '127.0.0.1', port: upstreamPort } : options, listener));
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const { startRelay } = await loadRelay();
  const relay = await startRelay();
  t.after(() => relay.close());
  const client = await connectClient(relay.port);
  t.after(() => client.destroy());
  const response = readUntil(client, 'first-head');
  client.write('CONNECT login.example.com:443 HTTP/1.1\r\nHost: login.example.com:443\r\n\r\nfirst-head');
  assert.match(await response, /^HTTP\/1\.1 200 Connection Established\r\n\r\nfirst-head$/);
  const next = readUntil(client, 'opaque-tls-bytes');
  client.write('opaque-tls-bytes');
  assert.equal(await next, 'opaque-tls-bytes');
  const closed = once(client, 'close');
  await relay.close();
  await closed;
});

test('relay refuses public names that resolve to a private address', async t => {
  const originalLookup = dns.lookup;
  t.mock.method(dns, 'lookup', (host, ...args) => host === 'login.example.com'
    ? args.at(-1)(null, '127.0.0.1', 4) : originalLookup(host, ...args));
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const { startRelay } = await loadRelay();
  const relay = await startRelay();
  t.after(() => relay.close());
  const client = await connectClient(relay.port);
  t.after(() => client.destroy());
  const response = readUntil(client, '\r\n\r\n');
  client.write('CONNECT login.example.com:443 HTTP/1.1\r\nHost: login.example.com:443\r\n\r\n');
  assert.match(await response, /^HTTP\/1\.1 403 /);
});

test('disconnecting clients cannot accumulate unbounded OS DNS work', async t => {
  const originalLookup = dns.lookup;
  const callbacks = [];
  const seen = new EventEmitter();
  t.mock.method(dns, 'lookup', (host, ...args) => {
    if (host !== 'pending.example.com') return originalLookup(host, ...args);
    callbacks.push(args.at(-1));
    seen.emit('lookup');
  });
  syncBuiltinESMExports();
  const { startRelay } = await loadRelay();
  const relay = await startRelay();
  t.after(async () => {
    await relay.close();
    for (const callback of callbacks) callback(null, '93.184.216.34', 4);
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  for (let i = 0; i < 32; i++) {
    const client = await connectClient(relay.port);
    const started = once(seen, 'lookup');
    client.write('CONNECT pending.example.com:443 HTTP/1.1\r\nHost: pending.example.com:443\r\n\r\n');
    await started;
    const closed = once(client, 'close');
    client.resetAndDestroy();
    await closed;
  }
  const refused = await connectClient(relay.port);
  t.after(() => refused.destroy());
  const response = readUntil(refused, '\r\n\r\n');
  refused.write('CONNECT pending.example.com:443 HTTP/1.1\r\nHost: pending.example.com:443\r\n\r\n');
  assert.match(await response, /^HTTP\/1\.1 503 /);
});
