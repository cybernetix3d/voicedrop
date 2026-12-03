// Cloudflare Worker with Static Assets — serves the mobile PWA from ./public
// and streams /api/* requests to AssemblyAI without storing user keys or audio.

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

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function streamUpstreamJson(upstream) {
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function handleApi(request, env, pathname) {
  const subPath = pathname.slice('/api/'.length);
  const region = (request.headers.get('x-assemblyai-region') || 'us').toLowerCase();
  const userKey = (request.headers.get('x-assemblyai-key') || '').trim();
  const apiKey = userKey || (env && env.ASSEMBLYAI_API_KEY) || '';
  const { api, llm } = getBaseUrls(region);

  if (subPath === 'config' && request.method === 'GET') {
    return jsonResponse({ hasServerKey: Boolean(env && env.ASSEMBLYAI_API_KEY) });
  }

  if (subPath === 'models' && request.method === 'GET') {
    const upstream = await fetch(`${llm}/v1/models`);
    return streamUpstreamJson(upstream);
  }

  if (!apiKey) {
    return jsonResponse({ error: 'Missing access key.' }, 401);
  }

  if (subPath === 'validate' && request.method === 'GET') {
    const upstream = await fetch(`${api}/v2/transcript?limit=1`, {
      headers: { Authorization: apiKey },
    });
    if (upstream.ok) {
      return jsonResponse({ ok: true });
    }
    if (upstream.status === 401 || upstream.status === 403) {
      return jsonResponse(
        { ok: false, error: 'That key did not work. Double-check you copied the whole key.' },
        401
      );
    }
    return jsonResponse({ ok: false, error: `AssemblyAI returned ${upstream.status}` }, upstream.status);
  }

  if (subPath === 'upload' && request.method === 'POST') {
    const upstream = await fetch(`${api}/v2/upload`, {
      method: 'POST',
      headers: {
        Authorization: apiKey,
        'Content-Type': 'application/octet-stream',
      },
      body: request.body,
    });
    return streamUpstreamJson(upstream);
  }

  if (subPath === 'transcript' && request.method === 'POST') {
    const upstream = await fetch(`${api}/v2/transcript`, {
      method: 'POST',
      headers: {
        Authorization: apiKey,
        'Content-Type': 'application/json',
      },
      body: request.body,
    });
    return streamUpstreamJson(upstream);
  }

  if (subPath.startsWith('transcript/') && request.method === 'GET') {
    const id = subPath.slice('transcript/'.length).replace(/[^a-zA-Z0-9_-]/g, '');
    if (!id) return jsonResponse({ error: 'Invalid transcript id.' }, 400);
    const upstream = await fetch(`${api}/v2/transcript/${id}`, {
      headers: { Authorization: apiKey },
    });
    return streamUpstreamJson(upstream);
  }

  if (subPath === 'brief' && request.method === 'POST') {
    const upstream = await fetch(`${llm}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: apiKey,
        'Content-Type': 'application/json',
      },
      body: request.body,
    });
    return streamUpstreamJson(upstream);
  }

  return jsonResponse({ error: 'Not found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, url.pathname);
      } catch (err) {
        console.error(JSON.stringify({ event: 'api_proxy_error', path: url.pathname, message: err?.message }));
        return jsonResponse({ error: 'Could not reach AssemblyAI right now. Please try again.' }, 502);
      }
    }

    if (env && env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not found', { status: 404 });
  },
};
