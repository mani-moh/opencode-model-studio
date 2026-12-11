import { createServer } from 'node:http';
import { connect, isIP } from 'node:net';
import { lookup } from 'node:dns';
import { Resolver } from 'node:dns/promises';

/** Refuse local services while allowing the synthetic addresses used by TUN DNS. */
export function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) {
    const [a, b] = address.split('.').map(Number);
    return a !== 0 && a !== 10 && a !== 127 && a < 224 &&
      !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) &&
      !(a === 192 && b === 168) && !(a === 100 && b >= 64 && b <= 127);
  }
  // Restrict IPv6 to global unicast; this also rejects mapped IPv4 and zone identifiers.
  return family === 6 && /^[23][0-9a-f]{0,3}:/i.test(address);
}

/** @returns {{ host: string, port: number } | null} */
export function parseTarget(authority) {
  if (typeof authority !== 'string' || authority.length > 260) return null;
  const match = /^(\[[0-9a-f:]+\]|[a-z0-9.-]+):443$/i.exec(authority);
  if (!match) return null;
  const host = match[1].replace(/^\[|\]$/g, '').toLowerCase();
  if (isIP(host)) return isPublicAddress(host) ? { host, port: 443 } : null;
  if (host === 'localhost' || host.endsWith('.localhost') || !host.includes('.') ||
      !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return null;
  return { host, port: 443 };
}

/** A loopback CONNECT relay: TLS is terminated only by Chromium and the remote site. */
export async function startRelay() {
  const sockets = new Set();
  const resolvers = new Set();
  let closing = false;
  let pendingDns = 0;
  let closePromise;
  const server = createServer({ headersTimeout: 10000, requestTimeout: 10000 }, (_req, response) => {
    response.writeHead(405, { Connection: 'close' });
    response.end();
  });
  server.maxConnections = 32;
  server.on('connection', socket => {
    sockets.add(socket);
    socket.setTimeout(120000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('clientError', (_error, socket) => socket.destroy());
  server.on('connect', (request, client, head) => {
    const target = parseTarget(request.url);
    if (!target || closing) {
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    // OS DNS lookup cannot be cancelled; keep disconnected requests within the same cap.
    if (!isIP(target.host) && pendingDns >= 32) {
      client.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      return;
    }
    client.pause();
    let upstream;
    let resolver;
    const deadline = setTimeout(() => {
      client.destroy();
      upstream?.destroy();
      resolver?.cancel();
    }, 10000);
    const clear = () => {
      clearTimeout(deadline);
      resolver?.cancel();
      if (resolver) resolvers.delete(resolver);
      upstream?.destroy();
    };
    client.once('close', clear);
    void (async () => {
      let address = target.host;
      if (!isIP(address)) {
        pendingDns++;
        try {
          try {
            address = await new Promise((resolve, reject) =>
              lookup(target.host, (error, result) => error ? reject(error) : resolve(result)));
          } catch {
            if (client.destroyed || closing) return;
            resolver = new Resolver({ timeout: 2000, tries: 1 });
            resolvers.add(resolver);
            resolver.setServers(['1.1.1.1', '8.8.8.8']);
            try {
              const addresses = await resolver.resolve4(target.host);
              address = addresses[0];
            } finally {
              resolvers.delete(resolver);
            }
          }
        } finally {
          pendingDns--;
        }
      }
      if (client.destroyed || closing) return;
      if (!isPublicAddress(address)) {
        clearTimeout(deadline);
        client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return;
      }
      upstream = connect({ host: address, port: target.port }, () => {
        clearTimeout(deadline);
        if (client.destroyed || closing) { upstream.destroy(); return; }
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
        client.resume();
      });
      sockets.add(upstream);
      upstream.setTimeout(120000, () => upstream.destroy());
      upstream.on('error', () => client.destroy());
      upstream.once('close', () => { sockets.delete(upstream); client.destroy(); });
    })().catch(() => {
      clearTimeout(deadline);
      if (!client.destroyed) client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const address = server.address();
  // Server errors after listen must not become an uncaught main-process exception.
  server.on('error', () => { void close(); });
  function close() {
    if (!closePromise) {
      closing = true;
      closePromise = new Promise(resolve => {
        server.close(() => resolve());
        for (const resolver of resolvers) resolver.cancel();
        resolvers.clear();
        for (const socket of sockets) socket.destroy();
        sockets.clear();
      });
    }
    return closePromise;
  }
  return { host: '127.0.0.1', port: address.port, close };
}
