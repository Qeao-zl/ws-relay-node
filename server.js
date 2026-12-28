'use strict';

const http = require('http');
const net = require('net');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const UUID = (process.env.UUID || '4907443b-cead-413d-adfd-d5b32e6021fa').toLowerCase();
const NODE_US_HOST = process.env.NODE_US_HOST || 'us.example.com';
const NODE_SG_HOST = process.env.NODE_SG_HOST || 'sg.example.com';

function uuidToBytes(uuid) {
  const hex = uuid.replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new Error('invalid UUID: ' + uuid);
  return Buffer.from(hex, 'hex');
}

const UUID_BYTES = uuidToBytes(UUID);

function vlessLink(host, remark) {
  const params = new URLSearchParams({
    encryption: 'none',
    security: 'tls',
    type: 'ws',
    host: host,
    path: '/ws',
    sni: host,
  });
  return `vless://${UUID}@${host}:443?${params.toString()}#${encodeURIComponent(remark)}`;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ok');
    return;
  }
  if (url.pathname === '/clash' ||
      (url.pathname === '/sub' && /clash|mihomo/i.test(req.headers['user-agent'] || ''))) {
    const proxy = (name, host) => [
      `  - name: "${name}"`,
      '    type: vless',
      `    server: ${host}`,
      '    port: 443',
      `    uuid: ${UUID}`,
      '    udp: false',
      '    tls: true',
      `    servername: ${host}`,
      '    network: ws',
      '    ws-opts:',
      '      path: /ws',
      '      headers:',
      `        Host: ${host}`,
    ].join('\n');
    const yaml = [
      'mixed-port: 7890',
      'allow-lan: false',
      'mode: rule',
      'log-level: info',
      'proxies:',
      proxy('美国加利福尼亚机房', NODE_US_HOST),
      proxy('新加坡机房', NODE_SG_HOST),
      'proxy-groups:',
      '  - name: 节点选择',
      '    type: select',
      '    proxies:',
      '      - 美国加利福尼亚机房',
      '      - 新加坡机房',
      '      - DIRECT',
      'rules:',
      '  - GEOIP,CN,DIRECT',
      '  - MATCH,节点选择',
      '',
    ].join('\n');
    res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8' });
    res.end(yaml);
    return;
  }
  if (url.pathname === '/sub') {
    const links = [
      vlessLink(NODE_US_HOST, '美国加利福尼亚机房'),
      vlessLink(NODE_SG_HOST, '新加坡机房'),
    ].join('\n');
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(Buffer.from(links, 'utf8').toString('base64'));
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
});

// Parse a VLESS request header from the first chunk(s).
// Returns { version, host, port, headerLen } or throws.
// Layout: version(1) uuid(16) addonsLen(1) addons(N) command(1)
//         port(2, BE) addrType(1) address(variable)
function parseVlessHeader(buf) {
  if (buf.length < 1 + 16 + 1) throw new Error('header too short');
  const version = buf[0];
  const uuid = buf.subarray(1, 17);
  if (!uuid.equals(UUID_BYTES)) throw new Error('uuid mismatch');
  const addonsLen = buf[17];
  let offset = 18 + addonsLen;
  if (buf.length < offset + 1 + 2 + 1) throw new Error('header too short');
  const command = buf[offset];
  offset += 1;
  if (command !== 1) throw new Error('unsupported command: ' + command); // 1 = TCP
  const port = buf.readUInt16BE(offset);
  offset += 2;
  const addrType = buf[offset];
  offset += 1;
  let host;
  if (addrType === 1) {
    // IPv4
    if (buf.length < offset + 4) throw new Error('header too short');
    host = Array.from(buf.subarray(offset, offset + 4)).join('.');
    offset += 4;
  } else if (addrType === 2) {
    // Domain
    if (buf.length < offset + 1) throw new Error('header too short');
    const len = buf[offset];
    offset += 1;
    if (buf.length < offset + len) throw new Error('header too short');
    host = buf.subarray(offset, offset + len).toString('utf8');
    offset += len;
  } else if (addrType === 3) {
    // IPv6
    if (buf.length < offset + 16) throw new Error('header too short');
    const parts = [];
    for (let i = 0; i < 16; i += 2) {
      parts.push(buf.readUInt16BE(offset + i).toString(16));
    }
    host = parts.join(':');
    offset += 16;
  } else {
    throw new Error('unsupported address type: ' + addrType);
  }
  return { version, host, port, headerLen: offset };
}

wss.on('connection', (ws) => {
  let tcp = null;
  let headerBuf = Buffer.alloc(0);
  let established = false;

  const cleanup = () => {
    if (tcp) {
      tcp.destroy();
      tcp = null;
    }
    if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) {
      ws.close();
    }
  };

  ws.on('message', (data, isBinary) => {
    const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (established) {
      if (tcp && !tcp.destroyed) tcp.write(chunk);
      return;
    }
    headerBuf = Buffer.concat([headerBuf, chunk]);
    let parsed;
    try {
      parsed = parseVlessHeader(headerBuf);
    } catch (err) {
      // Header may simply be incomplete if it arrived split across frames;
      // only give up once we clearly have enough bytes or a hard mismatch.
      if (err.message === 'header too short' && headerBuf.length < 512) return;
      cleanup();
      return;
    }
    established = true;
    const rest = headerBuf.subarray(parsed.headerLen);
    headerBuf = Buffer.alloc(0);

    tcp = net.connect(parsed.port, parsed.host, () => {
      // VLESS response header: version + addons length 0
      if (ws.readyState === ws.OPEN) {
        ws.send(Buffer.from([parsed.version, 0]));
      }
      if (rest.length > 0) tcp.write(rest);
    });
    tcp.on('data', (d) => {
      if (ws.readyState === ws.OPEN) ws.send(d);
    });
    tcp.on('error', cleanup);
    tcp.on('close', cleanup);
  });

  ws.on('close', () => {
    if (tcp) tcp.destroy();
  });
  ws.on('error', cleanup);
});

server.listen(PORT, () => {
  console.log(`listening on ${PORT}`);
});
