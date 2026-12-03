const http = require('http');
const fs = require('fs');
const path = require('path');

// Local zero-dependency server for testing or running the Mobile/Web PWA on your Wi-Fi.
// Usage: npm run web   (optional env: PORT=3456, ASSEMBLYAI_API_KEY=...)

const PORT = Number(process.env.PORT || 3456);
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

function getBaseUrls(region) {
  if (region === 'eu') {
    return {
      api: 'https://api.eu.assemblyai.com',
      llm: 'https://llm-gateway.eu.assemblyai.com',
    };
  }
  return {
    api: 'https://api.assemblyai.com',
    llm: 'https://llm-gateway.assemblyai.com',
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const payload = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

async function handleApi(req, res, pathname) {
  const subPath = pathname.slice('/api/'.length);
  const region = String(req.headers['x-assemblyai-region'] || 'us').toLowerCase();
  const userKey = String(req.headers['x-assemblyai-key'] || '').trim();
  const apiKey = userKey || process.env.ASSEMBLYAI_API_KEY || '';
  const { api, llm } = getBaseUrls(region);

  try {
    if (subPath === 'config' && req.method === 'GET') {
      return sendJson(res, 200, { hasServerKey: Boolean(process.env.ASSEMBLYAI_API_KEY) });
    }

    if (subPath === 'models' && req.method === 'GET') {
      const upstream = await fetch(`${llm}/v1/models`);
      const text = await upstream.text();
      res.writeHead(upstream.status, { 'Content-Type': 'application/json' });
      return res.end(text);
    }

    if (!apiKey) {
      return sendJson(res, 401, { error: 'Missing access key.' });
    }

    if (subPath === 'validate' && req.method === 'GET') {
      const upstream = await fetch(`${api}/v2/transcript?limit=1`, {
        headers: { Authorization: apiKey },
      });
      if (upstream.ok) return sendJson(res, 200, { ok: true });
      if (upstream.status === 401 || upstream.status === 403) {
        return sendJson(res, 401, {
          ok: false,
          error: 'That key did not work. Double-check you copied the whole key.',
        });
      }
      return sendJson(res, upstream.status, { ok: false, error: `AssemblyAI returned ${upstream.status}` });
    }

    if (subPath === 'upload' && req.method === 'POST') {
      const buf = await readBody(req);
      const upstream = await fetch(`${api}/v2/upload`, {
        method: 'POST',
        headers: {
          Authorization: apiKey,
          'Content-Type': 'application/octet-stream',
        },
        body: buf,
      });
      const text = await upstream.text();
      res.writeHead(upstream.status, { 'Content-Type': 'application/json' });
      return res.end(text);
    }

    if (subPath === 'transcript' && req.method === 'POST') {
      const buf = await readBody(req);
      const upstream = await fetch(`${api}/v2/transcript`, {
        method: 'POST',
        headers: {
          Authorization: apiKey,
          'Content-Type': 'application/json',
        },
        body: buf.toString('utf8'),
      });
      const text = await upstream.text();
      res.writeHead(upstream.status, { 'Content-Type': 'application/json' });
      return res.end(text);
    }

    if (subPath.startsWith('transcript/') && req.method === 'GET') {
      const id = subPath.slice('transcript/'.length).replace(/[^a-zA-Z0-9_-]/g, '');
      const upstream = await fetch(`${api}/v2/transcript/${id}`, {
        headers: { Authorization: apiKey },
      });
      const text = await upstream.text();
      res.writeHead(upstream.status, { 'Content-Type': 'application/json' });
      return res.end(text);
    }

    if (subPath === 'brief' && req.method === 'POST') {
      const buf = await readBody(req);
      const upstream = await fetch(`${llm}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: apiKey,
          'Content-Type': 'application/json',
        },
        body: buf.toString('utf8'),
      });
      const text = await upstream.text();
      res.writeHead(upstream.status, { 'Content-Type': 'application/json' });
      return res.end(text);
    }

    return sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    return sendJson(res, 502, { error: err.message || 'Could not reach AssemblyAI' });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = decodeURIComponent(url.pathname);

  if (pathname.startsWith('/api/')) {
    return handleApi(req, res, pathname);
  }

  let filePath = path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname);
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`VoiceDrop Mobile/Web running at http://localhost:${PORT}`);
});
