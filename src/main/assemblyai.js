const fs = require('fs');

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

let cachedModelsByRegion = {};
let preferredFallbackModel = null;

async function parseErrorResponse(res) {
  let detail = '';
  try {
    const body = await res.json();
    const base = body.error || body.message || body.detail || '';
    const metaErrors = Array.isArray(body?.metadata?.errors)
      ? body.metadata.errors.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('; ')
      : body?.metadata
        ? JSON.stringify(body.metadata)
        : '';
    if (base && metaErrors) {
      detail = `${base} (${metaErrors})`;
    } else {
      detail = base || metaErrors || JSON.stringify(body);
    }
  } catch {
    try {
      detail = await res.text();
    } catch {
      detail = '';
    }
  }
  return detail || `HTTP ${res.status}`;
}

async function validateApiKey(apiKey, region = 'us') {
  if (!apiKey || !apiKey.trim()) {
    return { ok: false, error: 'Please paste your access key first.' };
  }
  const { api } = getBaseUrls(region);
  try {
    const res = await fetch(`${api}/v2/transcript?limit=1`, {
      method: 'GET',
      headers: { Authorization: apiKey.trim() },
    });
    if (res.ok) {
      return { ok: true };
    }
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        error: 'That key did not work. Make sure you copied the whole key with no extra spaces.',
      };
    }
    const detail = await parseErrorResponse(res);
    return { ok: false, error: `Could not connect right now (${res.status}): ${detail}` };
  } catch {
    return {
      ok: false,
      error: 'Could not reach the internet. Check your Wi-Fi connection and try again.',
    };
  }
}

async function uploadAudio(filePath, apiKey, region = 'us') {
  const { api } = getBaseUrls(region);
  const audioBuffer = await fs.promises.readFile(filePath);
  if (!audioBuffer || audioBuffer.length === 0) {
    throw new Error('This voice note file appears to be empty.');
  }

  let res;
  try {
    res = await fetch(`${api}/v2/upload`, {
      method: 'POST',
      headers: {
        Authorization: apiKey,
        'Content-Type': 'application/octet-stream',
      },
      body: audioBuffer,
    });
  } catch {
    throw new Error('No internet connection right now. Check your Wi-Fi and try again.');
  }

  if (!res.ok) {
    const detail = await parseErrorResponse(res);
    if (res.status === 401 || res.status === 403) {
      throw new Error('Your access key did not work. Open Settings to check or re-paste it.');
    }
    throw new Error(`Could not upload this voice note (${res.status}): ${detail}`);
  }

  const data = await res.json();
  if (!data.upload_url) {
    throw new Error('Upload succeeded but no file link was returned. Please try again.');
  }
  return data.upload_url;
}

function buildContextParams(person) {
  if (!person) return { prompt: null, keyterms: [] };

  const parts = [];
  const label = person.role
    ? `${person.name} (${person.role})`
    : person.name;

  if (label) {
    parts.push(`WhatsApp voice note from ${label}.`);
  }
  if (person.context && person.context.trim()) {
    parts.push(person.context.trim());
  }

  const prompt = parts.length > 0 ? parts.join(' ').slice(0, 1200) : null;

  const rawTerms = [];
  if (person.name && person.name.trim()) {
    const words = person.name.trim().split(/\s+/);
    if (words.length <= 6) rawTerms.push(person.name.trim());
  }
  if (Array.isArray(person.keyterms)) {
    for (const term of person.keyterms) {
      const cleaned = String(term || '').trim();
      if (cleaned && cleaned.split(/\s+/).length <= 6) {
        rawTerms.push(cleaned);
      }
    }
  }

  const keyterms = rawTerms
    .filter((v, i, arr) => arr.findIndex((x) => x.toLowerCase() === v.toLowerCase()) === i)
    .slice(0, 100);

  return { prompt, keyterms };
}

async function submitTranscript(api, apiKey, payload) {
  const res = await fetch(`${api}/v2/transcript`, {
    method: 'POST',
    headers: {
      Authorization: apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (res.ok) {
    return { ok: true, data: await res.json() };
  }

  const detail = await parseErrorResponse(res);
  return { ok: false, status: res.status, detail };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function transcribeAudio({
  filePath,
  apiKey,
  region = 'us',
  speechModel = 'assemblyai-stt-3-7',
  person = null,
  onStatus = () => {},
}) {
  if (!apiKey) {
    throw new Error('Add your AssemblyAI API key in Settings before transcribing.');
  }

  const { api } = getBaseUrls(region);

  onStatus('uploading', 'Uploading voice note to AssemblyAI…');
  const uploadUrl = await uploadAudio(filePath, apiKey, region);

  onStatus('queued', 'Submitting to AssemblyAI…');
  const { prompt, keyterms } = buildContextParams(person);

  const primaryModels =
    speechModel === 'universal-2'
      ? ['universal-2']
      : [speechModel || 'assemblyai-stt-3-7', 'universal-2'];

  const attempts = [];
  const basePayload = {
    audio_url: uploadUrl,
    speech_models: primaryModels,
    language_detection: true,
  };

  if (prompt && keyterms.length > 0) {
    attempts.push({ ...basePayload, prompt, keyterms_prompt: keyterms });
    attempts.push({ ...basePayload, prompt });
    attempts.push({ ...basePayload, keyterms_prompt: keyterms });
  } else if (prompt) {
    attempts.push({ ...basePayload, prompt });
  } else if (keyterms.length > 0) {
    attempts.push({ ...basePayload, keyterms_prompt: keyterms });
  }
  attempts.push({ ...basePayload });
  if (primaryModels[0] !== 'universal-2') {
    attempts.push({
      audio_url: uploadUrl,
      speech_models: ['universal-2'],
      language_detection: true,
    });
  }

  let submitted = null;
  let lastErr = null;

  for (const payload of attempts) {
    const result = await submitTranscript(api, apiKey, payload);
    if (result.ok) {
      submitted = result.data;
      break;
    }
    if (result.status === 401 || result.status === 403) {
      throw new Error('AssemblyAI rejected your API key. Update it in Settings.');
    }
    lastErr = `AssemblyAI returned ${result.status}: ${result.detail}`;
    if (result.status !== 400 && result.status !== 422) {
      throw new Error(lastErr);
    }
  }

  if (!submitted || !submitted.id) {
    throw new Error(lastErr || 'Could not start transcription.');
  }

  const transcriptId = submitted.id;
  const maxPolls = 300; // ~6 minutes at 1.2s interval
  for (let i = 0; i < maxPolls; i++) {
    await sleep(i === 0 ? 900 : 1200);
    const pollRes = await fetch(`${api}/v2/transcript/${transcriptId}`, {
      method: 'GET',
      headers: { Authorization: apiKey },
    });

    if (!pollRes.ok) {
      const detail = await parseErrorResponse(pollRes);
      throw new Error(`Status check failed (${pollRes.status}): ${detail}`);
    }

    const data = await pollRes.json();
    if (data.status === 'completed') {
      return {
        id: data.id,
        text: (data.text || '').trim(),
        detectedLanguage: data.language_code || null,
        audioDurationSec: typeof data.audio_duration === 'number' ? Math.round(data.audio_duration) : null,
        speechModelUsed: data.speech_model_used || primaryModels[0],
      };
    }

    if (data.status === 'error') {
      throw new Error(data.error || 'AssemblyAI could not transcribe this audio file.');
    }

    if (data.status === 'processing') {
      onStatus('processing', 'Transcribing voice note…');
    } else {
      onStatus('queued', 'Waiting in AssemblyAI queue…');
    }
  }

  throw new Error('Transcription timed out. Please try again.');
}

async function fetchLlmModels(region = 'us', forceRefresh = false) {
  if (!forceRefresh && cachedModelsByRegion[region]) {
    return cachedModelsByRegion[region];
  }
  const { llm } = getBaseUrls(region);
  try {
    const res = await fetch(`${llm}/v1/models`, { method: 'GET' });
    if (!res.ok) return [];
    const json = await res.json();
    const rawList = Array.isArray(json.data) ? json.data : Array.isArray(json) ? json : [];
    const models = rawList
      .map((m) => ({
        id: m.id || m.name || '',
        name: m.name || m.id || '',
        provider: m.owned_by || m.provider || '',
      }))
      .filter((m) => m.id);
    cachedModelsByRegion[region] = models;
    return models;
  } catch {
    return [];
  }
}

function pickBestFastLlmModel(models) {
  if (!Array.isArray(models) || models.length === 0) {
    return 'gemini-4-hydrogen';
  }
  const preferences = [
    'gemini-4-hydrogen',
    'gemini-3.8-flash',
    'gemini-3.7-flash',
    'gemini-3.5-flash',
    'claude-haiku-5-5',
    'claude-haiku-4-5',
    'gpt-5-mini',
    'qwen3.5-4b-32k-fast',
  ];

  for (const pref of preferences) {
    const exact = models.find((m) => m.id.toLowerCase() === pref);
    if (exact) return exact.id;
    const partial = models.find((m) => m.id.toLowerCase().includes(pref));
    if (partial) return partial.id;
  }

  const fastMatch = models.find((m) => /hydrogen|flash|mini|haiku|fast/i.test(m.id));
  return fastMatch ? fastMatch.id : models[0].id;
}

function extractJsonObject(raw) {
  if (!raw) return null;
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function generateBrief({ text, person, apiKey, region = 'us', llmModel = '' }) {
  if (!text || text.trim().length < 20) {
    return { summary: '', actionItems: [], modelUsed: null };
  }

  const { llm } = getBaseUrls(region);
  let selectedModel = (llmModel || '').trim();
  const isAuto = !selectedModel;
  if (!selectedModel) {
    if (preferredFallbackModel) {
      selectedModel = preferredFallbackModel;
    } else {
      const models = await fetchLlmModels(region);
      selectedModel = pickBestFastLlmModel(models);
    }
  }

  const personLines = [];
  if (person) {
    const who = person.role ? `${person.name} (${person.role})` : person.name;
    personLines.push(`Sender: ${who}`);
    if (person.context) personLines.push(`Background about ${person.name}: ${person.context}`);
    if (person.focus) personLines.push(`Pay special attention to: ${person.focus}`);
  } else {
    personLines.push('Sender: Unspecified WhatsApp contact');
  }

  const systemPrompt = [
    'You summarize WhatsApp voice note transcripts for the recipient.',
    'Use the provided background about the sender to interpret names, relationships, and context accurately, but NEVER invent facts that are not stated in the transcript.',
    'Keep the summary crisp, natural, and direct (1-2 sentences).',
    'Extract concrete action items, errands, dates/times, or questions needing a reply into an array of short strings. If there are none, return an empty array.',
    'Respond ONLY with valid JSON in this exact shape: {"summary": "...", "action_items": ["..."]}',
  ].join(' ');

  const userPrompt = `${personLines.join('\n')}\n\nTranscript:\n"""\n${text}\n"""`;

  const combinedPrompt = `${systemPrompt}\n\n${userPrompt}`;

  const attemptPayloads = [
    {
      model: selectedModel,
      messages: [{ role: 'user', content: combinedPrompt }],
      max_tokens: 1000,
    },
  ];
  if (selectedModel !== 'qwen3.5-4b-32k-fast') {
    attemptPayloads.push({
      model: 'qwen3.5-4b-32k-fast',
      messages: [{ role: 'user', content: combinedPrompt }],
      max_tokens: 1000,
    });
  }

  let data = null;
  let lastErr = '';
  for (const body of attemptPayloads) {
    const res = await fetch(`${llm}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (res.ok) {
      data = await res.json();
      if (isAuto && body.model !== selectedModel) {
        preferredFallbackModel = body.model;
      }
      selectedModel = body.model;
      break;
    }

    const detail = await parseErrorResponse(res);
    lastErr = `Summary model (${body.model}) failed: ${detail}`;
    if (res.status === 401 || res.status === 403) {
      throw new Error('Your access key did not work. Open Settings to check it.');
    }
    if (res.status !== 400 && res.status !== 422) {
      throw new Error(lastErr);
    }
  }

  if (!data) {
    throw new Error(lastErr || 'Could not generate summary right now.');
  }
  const content = data?.choices?.[0]?.message?.content || '';
  const parsed = extractJsonObject(content);

  if (parsed && typeof parsed === 'object') {
    const summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
    const actionItems = Array.isArray(parsed.action_items)
      ? parsed.action_items.map((x) => String(x).trim()).filter(Boolean)
      : [];
    return { summary, actionItems, modelUsed: selectedModel };
  }

  return {
    summary: content.trim().slice(0, 400),
    actionItems: [],
    modelUsed: selectedModel,
  };
}

module.exports = {
  validateApiKey,
  transcribeAudio,
  fetchLlmModels,
  generateBrief,
};
