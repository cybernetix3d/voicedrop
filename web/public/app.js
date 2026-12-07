const STORAGE_KEY = 'voicedrop_web_v1';
const SHARE_CACHE = 'voicedrop-shared-v1';

const PERSON_COLORS = [
  '#1F7A5A', '#B85D43', '#7C639E', '#2F6F8F',
  '#A67B2E', '#9E4F6E', '#4F7A4A', '#52668A',
];

const ONBOARDING_PRESETS = [
  { name: 'Family', role: 'Family', color: '#B85D43', focus: 'Family news, dates, plans, or reminders' },
  { name: 'Kids', role: 'Family', color: '#1F7A5A', focus: 'Schedules, pickups, plans, or requests' },
  { name: 'Friends', role: 'Friends', color: '#7C639E', focus: 'Plans, meetups, recommendations, or updates' },
  { name: 'Wife', role: 'Family', color: '#9E4F6E', focus: 'Errands, schedules, shopping items, or questions' },
  { name: 'Mom', role: 'Family', color: '#A67B2E', focus: 'Family updates, dates, or reminders' },
  { name: 'Work', role: 'Work', color: '#2F6F8F', focus: 'Action items, decisions, deadlines, and names' },
  { name: 'Doctor', role: 'Appointments', color: '#4F7A4A', focus: 'Appointment times, addresses, instructions, or reminders' },
];

const TEXT_SIZES = ['normal', 'large', 'xlarge'];

const $ = (id) => document.getElementById(id);

function detectDevice() {
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'mac';
  return 'desktop';
}

const DEVICE = detectDevice();

function loadPersisted() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // ignore
  }
  return {};
}

function savePersisted() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        apiKey: state.apiKey,
        settings: state.settings,
        people: state.people,
        history: state.history.slice(0, 200),
      })
    );
  } catch {
    // ignore storage quota errors
  }
}

const persisted = loadPersisted();

const state = {
  apiKey: persisted.apiKey || '',
  hasServerKey: false,
  settings: {
    enableAiBrief: true,
    speechModel: 'assemblyai-stt-3-7',
    llmModel: '',
    apiRegion: 'us',
    textSize: 'normal',
    onboardingCompleted: false,
    ...(persisted.settings || {}),
  },
  people: Array.isArray(persisted.people) ? persisted.people : [],
  history: Array.isArray(persisted.history) ? persisted.history : [],
  llmModels: [],
  activeTab: 'drop',
  currentResult: null,
  isTranscribing: false,
  pendingFiles: [],
  historyFilterPersonId: 'all',
  historySearch: '',
  selectedColor: '#1F7A5A',
  onboardingStep: 1,
  inOnboarding: false,
  deferredInstallPrompt: null,
};

function hasUsableKey() {
  return Boolean(state.apiKey || state.hasServerKey);
}

function getMaskedKey() {
  if (!state.apiKey) return state.hasServerKey ? 'Built-in family key' : '';
  if (state.apiKey.length <= 8) return '••••••••';
  return `${state.apiKey.slice(0, 4)}••••${state.apiKey.slice(-4)}`;
}

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('is-hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('is-hidden'), 2600);
}

function formatDuration(sec) {
  if (typeof sec !== 'number' || Number.isNaN(sec) || sec <= 0) return '';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatRelativeTime(iso) {
  try {
    const d = new Date(iso);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) {
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

/* ==================== API CLIENT (VIA /api PROXY) ==================== */

function apiHeaders(extra = {}) {
  const headers = {
    'x-assemblyai-region': state.settings.apiRegion || 'us',
    ...extra,
  };
  if (state.apiKey) {
    headers['x-assemblyai-key'] = state.apiKey;
  }
  return headers;
}

async function validateKey(key) {
  const headers = { 'x-assemblyai-region': state.settings.apiRegion || 'us' };
  if (key) headers['x-assemblyai-key'] = key;
  try {
    const res = await fetch('/api/validate', { headers });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) return { ok: true };
    return {
      ok: false,
      error: data.error || 'That key did not work. Double-check you copied the whole key.',
    };
  } catch {
    return { ok: false, error: 'Could not reach the internet. Check your connection and try again.' };
  }
}

function buildContextParams(person) {
  if (!person) return { prompt: null, keyterms: [] };
  const parts = [];
  const label = person.role ? `${person.name} (${person.role})` : person.name;
  if (label) parts.push(`WhatsApp voice note from ${label}.`);
  if (person.context) parts.push(person.context);
  const prompt = parts.length ? parts.join(' ').slice(0, 1200) : null;

  const rawTerms = [];
  if (person.name && person.name.split(/\s+/).length <= 6) rawTerms.push(person.name);
  if (Array.isArray(person.keyterms)) {
    for (const t of person.keyterms) {
      const c = String(t || '').trim();
      if (c && c.split(/\s+/).length <= 6) rawTerms.push(c);
    }
  }
  const keyterms = rawTerms
    .filter((v, i, arr) => arr.findIndex((x) => x.toLowerCase() === v.toLowerCase()) === i)
    .slice(0, 100);
  return { prompt, keyterms };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function transcribeFile(file, person, onStatus) {
  onStatus('Sending voice note…');
  const uploadRes = await fetch('/api/upload', {
    method: 'POST',
    headers: apiHeaders({ 'Content-Type': 'application/octet-stream' }),
    body: await file.arrayBuffer(),
  });
  if (!uploadRes.ok) {
    if (uploadRes.status === 401 || uploadRes.status === 403) {
      throw new Error('Your access key did not work. Open Settings to check it.');
    }
    throw new Error('Could not send this voice note. Check your internet and try again.');
  }
  const { upload_url } = await uploadRes.json();

  onStatus('Getting ready to listen…');
  const { prompt, keyterms } = buildContextParams(person);
  const primaryModels =
    state.settings.speechModel === 'universal-2'
      ? ['universal-2']
      : [state.settings.speechModel || 'assemblyai-stt-3-7', 'universal-2'];

  const basePayload = {
    audio_url: upload_url,
    speech_models: primaryModels,
    language_detection: true,
  };

  const attempts = [];
  if (prompt && keyterms.length) {
    attempts.push({ ...basePayload, prompt, keyterms_prompt: keyterms });
    attempts.push({ ...basePayload, prompt });
  } else if (prompt) {
    attempts.push({ ...basePayload, prompt });
  } else if (keyterms.length) {
    attempts.push({ ...basePayload, keyterms_prompt: keyterms });
  }
  attempts.push(basePayload);
  if (primaryModels[0] !== 'universal-2') {
    attempts.push({ audio_url: upload_url, speech_models: ['universal-2'], language_detection: true });
  }

  let submitted = null;
  for (const payload of attempts) {
    const res = await fetch('/api/transcript', {
      method: 'POST',
      headers: apiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      submitted = await res.json();
      break;
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error('Your access key did not work. Open Settings to check it.');
    }
    if (res.status !== 400 && res.status !== 422) {
      throw new Error('Could not start reading this voice note.');
    }
  }
  if (!submitted?.id) throw new Error('Could not start reading this voice note.');

  for (let i = 0; i < 240; i++) {
    await sleep(i === 0 ? 900 : 1200);
    const poll = await fetch(`/api/transcript/${submitted.id}`, { headers: apiHeaders() });
    if (!poll.ok) throw new Error('Lost connection while checking your voice note.');
    const data = await poll.json();
    if (data.status === 'completed') {
      return {
        text: (data.text || '').trim(),
        detectedLanguage: data.language_code || null,
        audioDurationSec: typeof data.audio_duration === 'number' ? Math.round(data.audio_duration) : null,
      };
    }
    if (data.status === 'error') {
      throw new Error(data.error || 'Could not understand this audio file.');
    }
    onStatus(data.status === 'processing' ? 'Turning speech into text…' : 'Waiting in line…');
  }
  throw new Error('This took too long. Please try again.');
}

async function fetchLlmModels() {
  try {
    const res = await fetch('/api/models', { headers: apiHeaders() });
    if (!res.ok) return [];
    const json = await res.json();
    const list = Array.isArray(json.data) ? json.data : Array.isArray(json) ? json : [];
    state.llmModels = list
      .map((m) => ({ id: m.id || m.name || '', provider: m.owned_by || m.provider || '' }))
      .filter((m) => m.id);
    return state.llmModels;
  } catch {
    return [];
  }
}

function pickBestModel(models) {
  const prefs = ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.5-flash', 'claude-haiku-5-5', 'gpt-5-mini', 'qwen3.5-4b-32k-fast'];
  for (const p of prefs) {
    const match = models.find((m) => m.id.toLowerCase().includes(p));
    if (match) return match.id;
  }
  const fast = models.find((m) => /hydrogen|flash|mini|haiku|fast/i.test(m.id));
  return fast ? fast.id : (models[0]?.id || 'gemini-4-hydrogen');
}

async function generateBrief(text, person) {
  if (!text || text.length < 20) return { summary: '', actionItems: [] };
  let model = (state.settings.llmModel || '').trim();
  if (!model) {
    const models = state.llmModels.length ? state.llmModels : await fetchLlmModels();
    model = pickBestModel(models);
  }

  const lines = [];
  if (person) {
    lines.push(`Sender: ${person.role ? `${person.name} (${person.role})` : person.name}`);
    if (person.context) lines.push(`Background: ${person.context}`);
    if (person.focus) lines.push(`Highlight: ${person.focus}`);
  } else {
    lines.push('Sender: Unspecified WhatsApp contact');
  }

  const combined = [
    'You summarize WhatsApp voice note transcripts for the recipient. Use sender background accurately and never invent facts. Reply ONLY with JSON: {"summary": "1-2 concise sentences", "action_items": ["..."]}',
    '',
    `${lines.join('\n')}\n\nTranscript:\n"""\n${text}\n"""`,
  ].join('\n');

  const modelsToTry = model === 'qwen3.5-4b-32k-fast' ? [model] : [model, 'qwen3.5-4b-32k-fast'];
  let data = null;

  for (const m of modelsToTry) {
    const res = await fetch('/api/brief', {
      method: 'POST',
      headers: apiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        model: m,
        messages: [{ role: 'user', content: combined }],
        max_tokens: 1000,
      }),
    });
    if (res.ok) {
      data = await res.json();
      break;
    }
    if (res.status !== 400 && res.status !== 422) {
      throw new Error('Summary unavailable');
    }
  }

  if (!data) throw new Error('Summary unavailable');
  const content = data?.choices?.[0]?.message?.content || '';
  try {
    const match = content.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : content);
    return {
      summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
      actionItems: Array.isArray(parsed.action_items) ? parsed.action_items.map(String).filter(Boolean) : [],
    };
  } catch {
    return { summary: content.trim().slice(0, 360), actionItems: [] };
  }
}

/* ==================== DEVICE-SPECIFIC GUIDES ==================== */

function renderDeviceGuide(container) {
  container.innerHTML = '';
  const steps =
    DEVICE === 'android'
      ? [
          {
            title: 'Install VoiceDrop on your Home Screen',
            body: 'Tap the <strong>Install</strong> button at the top (or Chrome menu <strong>⋮ → Install app</strong>). That adds VoiceDrop right into WhatsApp\'s Share menu!',
          },
          {
            title: 'Share straight from WhatsApp',
            body: 'In WhatsApp, press and hold any voice note → tap <strong>Share</strong> → tap <strong>VoiceDrop</strong>. It opens automatically!',
          },
        ]
      : DEVICE === 'ios'
        ? [
            {
              title: 'Add VoiceDrop to your iPhone Home Screen',
              body: 'In Safari, tap the <strong>Share</strong> button (box with arrow) at the bottom → tap <strong>Add to Home Screen</strong>.',
            },
            {
              title: 'Open a WhatsApp voice note',
              body: 'In WhatsApp, press and hold a voice message → tap <strong>Forward</strong> → tap the <strong>Share</strong> icon → <strong>Save to Files</strong>. Then open VoiceDrop and tap <strong>Choose voice note</strong>.',
            },
          ]
        : [
            {
              title: 'Save or drag a WhatsApp voice note',
              body: 'Drag any WhatsApp voice message straight onto this window, or click <strong>Choose voice note</strong> to pick it from your computer.',
            },
            {
              title: 'Tip: Add to your Dock or Home Screen',
              body: 'In Safari click <strong>File → Add to Dock</strong>, or in Chrome click the install icon in the address bar so VoiceDrop sits like a regular app.',
            },
          ];

  steps.forEach((s, idx) => {
    const card = document.createElement('div');
    card.className = 'guide-step-card';
    card.innerHTML = `
      <div class="guide-step-num">${idx + 1}</div>
      <div class="guide-step-body">
        <h3>${s.title}</h3>
        <p>${s.body}</p>
      </div>
    `;
    container.appendChild(card);
  });
}

/* ==================== UI RENDERING ==================== */

function applyTextSize(size) {
  const valid = TEXT_SIZES.includes(size) ? size : 'normal';
  document.documentElement.dataset.textSize = valid;
  const labelMap = { normal: 'Aa', large: 'Aa+', xlarge: 'Aa++' };
  $('textSizeLabel').textContent = labelMap[valid];
  $('textSizeBtn').classList.toggle('is-active', valid !== 'normal');
  document.querySelectorAll('[data-pick-size], [data-settings-size]').forEach((btn) => {
    const val = btn.dataset.pickSize || btn.dataset.settingsSize;
    btn.classList.toggle('is-selected', val === valid);
  });
}

function setTextSize(size) {
  state.settings.textSize = TEXT_SIZES.includes(size) ? size : 'normal';
  applyTextSize(state.settings.textSize);
  savePersisted();
}

function setActiveTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('is-active'));
  $(`view-${tab}`)?.classList.add('is-active');
  document.querySelectorAll('.bottom-tab').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.tab === tab);
  });
  if (tab === 'settings' && state.llmModels.length === 0) {
    fetchLlmModels().then(renderLlmModels);
  }
}

function renderKeyStatus() {
  const ready = hasUsableKey();
  $('missingKeyDot').classList.toggle('is-hidden', ready);
  $('apiSetupBanner').classList.toggle('is-hidden', ready);
}

function renderIdleFavorites() {
  const favs = state.people.filter((p) => p.favorite);
  const list = $('idleFavoritesList');
  list.innerHTML = '';
  if (!favs.length) {
    const span = document.createElement('span');
    span.className = 'field-hint';
    span.textContent = 'Add family or friends in People to pick them in one tap.';
    list.appendChild(span);
    return;
  }
  for (const p of favs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fav-chip';
    btn.innerHTML = `<span class="person-dot" style="background:${p.color || '#1F7A5A'}"></span><span></span>`;
    btn.querySelector('span:last-child').textContent = p.name;
    btn.addEventListener('click', () => {
      setActiveTab('people');
      openPersonEditor(p);
    });
    list.appendChild(btn);
  }
}

function renderResultPanel() {
  const r = state.currentResult;
  const panel = $('resultPanel');
  const dz = $('dropZone');
  if (!r || state.isTranscribing) {
    panel.classList.add('is-hidden');
    dz.classList.toggle('is-compact', state.isTranscribing);
    return;
  }
  dz.classList.add('is-compact');
  panel.classList.remove('is-hidden');

  const pill = $('resultPersonPill');
  if (r.personName) {
    pill.innerHTML = `<span class="person-dot" style="background:${r.personColor || '#5E5A52'}"></span><span></span>`;
    pill.querySelector('span:last-child').textContent = r.personRole ? `${r.personName} · ${r.personRole}` : r.personName;
    pill.classList.remove('is-hidden');
  } else {
    pill.classList.add('is-hidden');
  }

  $('resultFileName').textContent = r.fileName || '';
  const lang = $('resultLangBadge');
  if (r.detectedLanguage) {
    lang.textContent = r.detectedLanguage.toUpperCase();
    lang.classList.remove('is-hidden');
  } else lang.classList.add('is-hidden');

  const dur = $('resultDuration');
  const ds = formatDuration(r.audioDurationSec);
  if (ds) {
    dur.textContent = ds;
    dur.classList.remove('is-hidden');
  } else dur.classList.add('is-hidden');

  const hasBrief = Boolean(r.summary || (r.actionItems && r.actionItems.length));
  $('resultBriefSection').classList.toggle('is-hidden', !hasBrief);
  if (hasBrief) {
    $('resultBriefFallback').classList.add('is-hidden');
    $('resultSummaryText').textContent = r.summary || '';
    const ul = $('resultActionList');
    ul.innerHTML = '';
    if (r.actionItems?.length) {
      for (const item of r.actionItems) {
        const li = document.createElement('li');
        li.textContent = item;
        ul.appendChild(li);
      }
      ul.classList.remove('is-hidden');
    } else ul.classList.add('is-hidden');
  } else if (r.text && r.text.length >= 20) {
    $('resultBriefFallback').classList.remove('is-hidden');
    $('resultBriefFallbackText').textContent = 'No summary created for this voice note.';
  } else {
    $('resultBriefFallback').classList.add('is-hidden');
  }

  $('resultTranscriptText').textContent = r.text || '(No speech heard.)';
  $('shareResultBtn').classList.toggle('is-hidden', typeof navigator.share !== 'function');
}

/* ==================== ONBOARDING ==================== */

function showOnboarding(step = 1) {
  state.inOnboarding = true;
  state.onboardingStep = step;
  $('onboardingShell').classList.remove('is-hidden');
  $('mainContentArea').classList.add('is-hidden');
  $('bottomNav').classList.add('is-hidden');
  renderOnboardingStep();
}

function completeOnboarding() {
  state.inOnboarding = false;
  state.settings.onboardingCompleted = true;
  savePersisted();
  $('onboardingShell').classList.add('is-hidden');
  $('mainContentArea').classList.remove('is-hidden');
  $('bottomNav').classList.remove('is-hidden');
  renderKeyStatus();
  renderIdleFavorites();
  renderPeopleList();
  renderSettings();

  if (state.pendingFiles.length) {
    const queued = state.pendingFiles.splice(0);
    openSenderDialog(queued);
  }
}

function renderOnboardingStep() {
  const step = state.onboardingStep;
  $('onboardingStepLabel').textContent = `Step ${step} of 3`;
  document.querySelectorAll('.step-dot').forEach((d) => {
    const n = Number(d.dataset.stepDot);
    d.classList.toggle('is-active', n === step);
    d.classList.toggle('is-done', n < step);
  });
  document.querySelectorAll('.onboarding-step').forEach((el) => {
    el.classList.toggle('is-active', Number(el.dataset.step) === step);
  });

  if (step === 1) {
    const ready = hasUsableKey();
    $('obKeyConnectedBadge').classList.toggle('is-hidden', !ready);
    $('obKeyConnectedText').textContent = state.hasServerKey && !state.apiKey
      ? 'Ready to go — family key is already connected'
      : 'Access key is already connected';
    $('obKeyInputGroup').classList.toggle('is-hidden', state.hasServerKey && !state.apiKey);
    $('obStep1NextBtn').textContent = ready ? 'Continue' : 'Connect & continue';
  } else if (step === 2) {
    renderOnboardingPresets();
    renderOnboardingAddedPeople();
  } else if (step === 3) {
    renderDeviceGuide($('obDeviceGuide'));
    applyTextSize(state.settings.textSize);
  }
}

function renderOnboardingPresets() {
  const c = $('obPresetChips');
  c.innerHTML = '';
  for (const preset of ONBOARDING_PRESETS) {
    const exists = state.people.some((p) => p.name.toLowerCase() === preset.name.toLowerCase());
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `preset-chip${exists ? ' is-picked' : ''}`;
    btn.innerHTML = `<span class="person-dot" style="background:${preset.color}"></span><span></span>`;
    btn.querySelector('span:last-child').textContent = exists ? `${preset.name} ✓` : preset.name;
    btn.addEventListener('click', () => {
      const idx = state.people.findIndex((p) => p.name.toLowerCase() === preset.name.toLowerCase());
      if (idx >= 0) state.people.splice(idx, 1);
      else state.people.push({ id: crypto.randomUUID(), ...preset, context: '', keyterms: [], favorite: true });
      savePersisted();
      renderOnboardingPresets();
      renderOnboardingAddedPeople();
      renderPeopleList();
      renderIdleFavorites();
    });
    c.appendChild(btn);
  }
}

function renderOnboardingAddedPeople() {
  const wrap = $('obAddedPeopleWrap');
  const list = $('obAddedPeopleList');
  list.innerHTML = '';
  if (!state.people.length) {
    wrap.classList.add('is-hidden');
    return;
  }
  wrap.classList.remove('is-hidden');
  for (const p of state.people) {
    const chip = document.createElement('span');
    chip.className = 'fav-chip';
    chip.innerHTML = `<span class="person-dot" style="background:${p.color || '#1F7A5A'}"></span><span class="lbl"></span><button type="button" class="added-chip-remove" aria-label="Remove">×</button>`;
    chip.querySelector('.lbl').textContent = p.context ? `${p.name} (${p.context})` : p.name;
    chip.querySelector('button').addEventListener('click', () => {
      state.people = state.people.filter((x) => x.id !== p.id);
      savePersisted();
      renderOnboardingPresets();
      renderOnboardingAddedPeople();
      renderPeopleList();
      renderIdleFavorites();
    });
    list.appendChild(chip);
  }
}

/* ==================== PEOPLE, HISTORY, SETTINGS ==================== */

function renderColorSwatches() {
  const row = $('colorPickerRow');
  row.innerHTML = '';
  for (const hex of PERSON_COLORS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `color-swatch${hex === state.selectedColor ? ' is-selected' : ''}`;
    b.style.background = hex;
    b.addEventListener('click', () => {
      state.selectedColor = hex;
      renderColorSwatches();
    });
    row.appendChild(b);
  }
}

function openPersonEditor(person = null) {
  $('personEditorForm').classList.remove('is-hidden');
  if (person) {
    $('personEditorTitle').textContent = `Edit ${person.name}`;
    $('editPersonId').value = person.id;
    $('editPersonName').value = person.name || '';
    $('editPersonRole').value = person.role || '';
    $('editPersonContext').value = person.context || '';
    $('editPersonKeyterms').value = Array.isArray(person.keyterms) ? person.keyterms.join(', ') : '';
    $('editPersonFocus').value = person.focus || '';
    $('editPersonFavorite').checked = Boolean(person.favorite);
    state.selectedColor = person.color || PERSON_COLORS[0];
    $('deletePersonBtn').classList.remove('is-hidden');
  } else {
    $('personEditorTitle').textContent = 'Add person';
    $('editPersonId').value = '';
    $('editPersonName').value = '';
    $('editPersonRole').value = '';
    $('editPersonContext').value = '';
    $('editPersonKeyterms').value = '';
    $('editPersonFocus').value = '';
    $('editPersonFavorite').checked = true;
    state.selectedColor = PERSON_COLORS[state.people.length % PERSON_COLORS.length];
    $('deletePersonBtn').classList.add('is-hidden');
  }
  renderColorSwatches();
  $('editPersonName').focus();
}

function renderPeopleList() {
  const c = $('peopleList');
  c.innerHTML = '';
  const sorted = [...state.people].sort((a, b) => (a.favorite === b.favorite ? a.name.localeCompare(b.name) : a.favorite ? -1 : 1));
  if (!sorted.length) {
    c.innerHTML = '<div class="empty-state">No people added yet. Tap "Add person" above.</div>';
    return;
  }
  for (const p of sorted) {
    const row = document.createElement('div');
    row.className = 'person-row';
    row.innerHTML = `
      <div class="person-row-main">
        <span class="person-row-dot" style="background:${p.color || '#1F7A5A'}"></span>
        <div>
          <div><span class="person-row-name"></span>${p.role ? '<span class="person-row-role"></span>' : ''}</div>
          <p class="person-row-context"></p>
        </div>
      </div>
      <div class="person-row-actions">
        <button type="button" class="star-btn${p.favorite ? ' is-fav' : ''}" aria-label="Toggle favorite">
          <svg viewBox="0 0 24 24" fill="${p.favorite ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.75"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
        </button>
        <button type="button" class="btn btn-secondary btn-xs edit-btn">Edit</button>
      </div>
    `;
    row.querySelector('.person-row-name').textContent = p.name;
    if (p.role) row.querySelector('.person-row-role').textContent = p.role;
    row.querySelector('.person-row-context').textContent = p.context || 'No notes yet — tap Edit to add details.';
    row.querySelector('.star-btn').addEventListener('click', () => {
      p.favorite = !p.favorite;
      savePersisted();
      renderPeopleList();
      renderIdleFavorites();
    });
    row.querySelector('.edit-btn').addEventListener('click', () => openPersonEditor(p));
    c.appendChild(row);
  }
}

function renderHistory() {
  const chips = $('historyFilterChips');
  const list = $('historyList');
  $('clearHistoryBtn').classList.toggle('is-hidden', state.history.length === 0);

  const senders = new Map();
  for (const h of state.history) {
    const key = h.personId || (h.personName ? `name:${h.personName}` : 'untagged');
    if (!senders.has(key)) senders.set(key, { key, label: h.personName || 'Untagged', color: h.personColor || '#5E5A52' });
  }

  chips.innerHTML = '';
  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = `filter-chip${state.historyFilterPersonId === 'all' ? ' is-active' : ''}`;
  allBtn.textContent = 'All';
  allBtn.addEventListener('click', () => {
    state.historyFilterPersonId = 'all';
    renderHistory();
  });
  chips.appendChild(allBtn);

  for (const s of senders.values()) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `filter-chip${state.historyFilterPersonId === s.key ? ' is-active' : ''}`;
    b.innerHTML = `<span class="person-dot" style="background:${s.color}"></span><span></span>`;
    b.querySelector('span:last-child').textContent = s.label;
    b.addEventListener('click', () => {
      state.historyFilterPersonId = s.key;
      renderHistory();
    });
    chips.appendChild(b);
  }

  const q = state.historySearch.trim().toLowerCase();
  const filtered = state.history.filter((h) => {
    const key = h.personId || (h.personName ? `name:${h.personName}` : 'untagged');
    if (state.historyFilterPersonId !== 'all' && key !== state.historyFilterPersonId) return false;
    if (!q) return true;
    return [h.personName, h.fileName, h.summary, h.text].filter(Boolean).some((f) => f.toLowerCase().includes(q));
  });

  list.innerHTML = '';
  if (!filtered.length) {
    list.innerHTML = `<div class="empty-state">${state.history.length ? 'No messages match your search.' : 'No saved messages yet.'}</div>`;
    return;
  }

  for (const item of filtered) {
    const card = document.createElement('article');
    card.className = 'history-item';
    card.innerHTML = `
      <div class="history-item-head">
        <div class="history-item-meta"></div>
        <span class="history-time">${formatRelativeTime(item.createdAt)}</span>
      </div>
      ${item.summary ? '<div class="history-summary"></div>' : ''}
      <div class="history-text"></div>
      <div class="history-item-actions">
        <button type="button" class="btn btn-secondary btn-xs open-btn">Read full</button>
        <button type="button" class="btn btn-ghost btn-xs copy-btn">Copy</button>
        <button type="button" class="btn btn-danger-ghost btn-xs del-btn">Delete</button>
      </div>
    `;
    const meta = card.querySelector('.history-item-meta');
    if (item.personName) {
      const p = document.createElement('span');
      p.className = 'person-pill';
      p.innerHTML = `<span class="person-dot" style="background:${item.personColor || '#5E5A52'}"></span><span></span>`;
      p.querySelector('span:last-child').textContent = item.personName;
      meta.appendChild(p);
    }
    const fn = document.createElement('span');
    fn.className = 'file-name';
    fn.textContent = item.fileName || '';
    meta.appendChild(fn);

    if (item.summary) card.querySelector('.history-summary').textContent = item.summary;
    card.querySelector('.history-text').textContent =
      item.text && item.text.length > 320 ? `${item.text.slice(0, 320)}…` : item.text || '';

    card.querySelector('.open-btn').addEventListener('click', () => {
      state.currentResult = item;
      setActiveTab('drop');
      renderResultPanel();
    });
    card.querySelector('.copy-btn').addEventListener('click', () => copyToClipboard(item.text || ''));
    card.querySelector('.del-btn').addEventListener('click', () => {
      state.history = state.history.filter((x) => x.id !== item.id);
      if (state.currentResult?.id === item.id) {
        state.currentResult = null;
        renderResultPanel();
      }
      savePersisted();
      renderHistory();
    });
    list.appendChild(card);
  }
}

function renderLlmModels() {
  const sel = $('settingsLlmModel');
  const cur = state.settings.llmModel || '';
  sel.innerHTML = '<option value="">Auto (fastest available)</option>';
  for (const m of state.llmModels) {
    const o = document.createElement('option');
    o.value = m.id;
    o.textContent = m.provider ? `${m.id} (${m.provider})` : m.id;
    sel.appendChild(o);
  }
  sel.value = cur;
}

function renderSettings() {
  $('settingsApiKey').value = '';
  $('settingsApiKey').placeholder = hasUsableKey()
    ? `Connected (${getMaskedKey()}) — paste to replace`
    : 'Paste your access key…';
  $('settingsKeyStatus').textContent = hasUsableKey()
    ? 'Ready to transcribe voice notes.'
    : 'No access key saved yet.';
  $('settingsKeyStatus').style.color = '';
  $('settingsRegion').value = state.settings.apiRegion || 'us';
  $('settingsSpeechModel').value = state.settings.speechModel || 'assemblyai-stt-3-7';
  $('settingsEnableBrief').checked = Boolean(state.settings.enableAiBrief);
  applyTextSize(state.settings.textSize);
  renderLlmModels();
}

/* ==================== SENDER DIALOG & TRANSCRIPTION ==================== */

function openSenderDialog(files) {
  if (!files || !files.length) return;
  if (state.inOnboarding) {
    state.pendingFiles.push(...files);
    showToast('Finish setup and we will read your voice note right away');
    return;
  }
  if (!hasUsableKey()) {
    setActiveTab('drop');
    $('quickApiKeyInput').focus();
    showToast('Paste your access key first');
    return;
  }
  state.pendingFiles = files;
  setActiveTab('drop');
  $('dialogFileSummary').textContent =
    files.length === 1 ? files[0].name : `${files.length} voice notes`;
  $('dialogNameInput').value = '';
  $('dialogNewContext').value = '';
  $('dialogBriefCheck').checked = Boolean(state.settings.enableAiBrief);

  const favs = state.people.filter((p) => p.favorite).slice(0, 9);
  const grid = $('dialogFavoritesGrid');
  grid.innerHTML = '';
  $('dialogFavoritesBlock').classList.toggle('is-hidden', favs.length === 0);
  for (const p of favs) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'dialog-fav-btn';
    b.innerHTML = `<span class="person-dot" style="background:${p.color || '#1F7A5A'}"></span><span></span>`;
    b.querySelector('span:last-child').textContent = p.name;
    b.addEventListener('click', () => {
      const f = [...state.pendingFiles];
      const brief = $('dialogBriefCheck').checked;
      closeSenderDialog();
      runBatch(f, p, brief);
    });
    grid.appendChild(b);
  }

  updateDialogMatches();
  const dlg = $('senderDialog');
  if (!dlg.open) dlg.showModal();
}

function closeSenderDialog() {
  const dlg = $('senderDialog');
  if (dlg.open) dlg.close();
  state.pendingFiles = [];
}

function updateDialogMatches() {
  const raw = $('dialogNameInput').value.trim();
  const list = $('dialogMatchesList');
  const newBox = $('dialogNewPersonBox');
  const confirm = $('dialogConfirmBtn');
  list.innerHTML = '';

  if (!raw) {
    list.classList.add('is-hidden');
    newBox.classList.add('is-hidden');
    confirm.classList.add('is-hidden');
    return;
  }
  confirm.classList.remove('is-hidden');

  const q = raw.toLowerCase();
  const matches = state.people.filter((p) => p.name.toLowerCase().includes(q));
  const exact = state.people.find((p) => p.name.toLowerCase() === q);

  if (matches.length) {
    list.classList.remove('is-hidden');
    for (const p of matches.slice(0, 5)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'dialog-match-btn';
      b.innerHTML = `<span style="display:flex;align-items:center;gap:8px"><span class="person-dot" style="background:${p.color}"></span><strong></strong></span><span class="field-hint">Select</span>`;
      b.querySelector('strong').textContent = p.name;
      b.addEventListener('click', () => {
        const f = [...state.pendingFiles];
        const brief = $('dialogBriefCheck').checked;
        closeSenderDialog();
        runBatch(f, p, brief);
      });
      list.appendChild(b);
    }
  } else {
    list.classList.add('is-hidden');
  }

  if (exact) {
    newBox.classList.add('is-hidden');
    confirm.textContent = `From ${exact.name}`;
  } else {
    newBox.classList.remove('is-hidden');
    $('dialogNewPersonLabel').textContent = raw;
    confirm.textContent = `From "${raw}"`;
  }
}

async function runBatch(files, person, wantBrief) {
  state.isTranscribing = true;
  $('dropErrorBox').classList.add('is-hidden');
  $('resultPanel').classList.add('is-hidden');
  $('dropZone').classList.add('is-compact');
  $('progressPanel').classList.remove('is-hidden');

  const badge = $('progressPersonBadge');
  if (person) {
    badge.innerHTML = `<span class="person-dot" style="background:${person.color || '#1F7A5A'}"></span><span></span>`;
    badge.querySelector('span:last-child').textContent = person.name;
    badge.classList.remove('is-hidden');
  } else badge.classList.add('is-hidden');

  try {
    let lastEntry = null;
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      $('progressFileName').textContent = file.name;
      $('progressStepCount').textContent = files.length > 1 ? `${i + 1} / ${files.length}` : '';

      const tr = await transcribeFile(file, person, (msg) => {
        $('progressMessage').textContent = msg;
      });

      let summary = '';
      let actionItems = [];
      if (wantBrief && tr.text) {
        $('progressMessage').textContent = 'Writing quick summary…';
        try {
          const b = await generateBrief(tr.text, person);
          summary = b.summary;
          actionItems = b.actionItems;
        } catch {
          // continue cleanly without summary
        }
      }

      const entry = {
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        fileName: file.name,
        personId: person?.id || null,
        personName: person?.name || '',
        personRole: person?.role || '',
        personColor: person?.color || '#5E5A52',
        text: tr.text,
        summary,
        actionItems,
        detectedLanguage: tr.detectedLanguage,
        audioDurationSec: tr.audioDurationSec,
      };
      state.history.unshift(entry);
      lastEntry = entry;
    }

    savePersisted();
    state.isTranscribing = false;
    $('progressPanel').classList.add('is-hidden');
    state.currentResult = lastEntry;
    renderResultPanel();
    renderHistory();
    showToast('Your message is ready');
  } catch (err) {
    state.isTranscribing = false;
    $('progressPanel').classList.add('is-hidden');
    $('dropErrorText').textContent = err.message || 'Please check your internet and try again.';
    $('dropErrorBox').classList.remove('is-hidden');
    renderResultPanel();
  }
}

async function pasteFromClipboard(inputEl) {
  try {
    const text = (await navigator.clipboard.readText()).trim();
    if (!text) {
      showToast('Nothing copied yet');
      return;
    }
    inputEl.value = text;
    showToast('Key pasted');
  } catch {
    inputEl.focus();
    showToast('Long-press the box and tap Paste');
  }
}

async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast('Copied to clipboard');
  } catch {
    showToast('Select the text to copy');
  }
}

/* ==================== ANDROID SHARE TARGET PICKUP ==================== */

async function checkSharedAudioFromAndroid() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('shared') !== '1') return;
  try {
    const cache = await caches.open(SHARE_CACHE);
    const resp = await cache.match('/shared-audio');
    if (!resp) return;
    const blob = await resp.blob();
    const rawName = resp.headers.get('X-VoiceDrop-Filename');
    const name = rawName ? decodeURIComponent(rawName) : 'whatsapp-voicenote.opus';
    await cache.delete('/shared-audio');
    window.history.replaceState({}, '', '/');
    const file = new File([blob], name, { type: blob.type || 'audio/ogg' });
    openSenderDialog([file]);
  } catch {
    // ignore
  }
}

/* ==================== EVENTS & INIT ==================== */

function setupEvents() {
  // PWA Install button (Android Chrome / Desktop Chrome / Edge)
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    $('installAppBtn').classList.remove('is-hidden');
  });

  $('installAppBtn').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    $('installAppBtn').classList.add('is-hidden');
  });

  $('textSizeBtn').addEventListener('click', () => {
    const next = TEXT_SIZES[(TEXT_SIZES.indexOf(state.settings.textSize) + 1) % TEXT_SIZES.length];
    setTextSize(next);
    showToast({ normal: 'Standard text', large: 'Large text', xlarge: 'Extra Large text' }[next]);
  });

  $('helpBtn').addEventListener('click', () => {
    renderDeviceGuide($('helpDeviceGuide'));
    $('helpDialog').showModal();
  });
  $('closeHelpBtn').addEventListener('click', () => $('helpDialog').close());
  $('helpDoneBtn').addEventListener('click', () => $('helpDialog').close());
  $('helpReplayOnboardingBtn').addEventListener('click', () => {
    $('helpDialog').close();
    showOnboarding(1);
  });

  // Onboarding
  $('onboardingSkipAllBtn').addEventListener('click', completeOnboarding);
  $('obPasteKeyBtn').addEventListener('click', () => pasteFromClipboard($('obApiKeyInput')));
  $('obStep1LaterBtn').addEventListener('click', () => {
    state.onboardingStep = 2;
    renderOnboardingStep();
  });
  $('obStep1NextBtn').addEventListener('click', async () => {
    const typed = $('obApiKeyInput').value.trim();
    const errEl = $('obKeyError');
    errEl.classList.add('is-hidden');
    if (!typed && hasUsableKey()) {
      state.onboardingStep = 2;
      renderOnboardingStep();
      return;
    }
    if (!typed) {
      errEl.textContent = 'Paste your access key first, or tap Later.';
      errEl.classList.remove('is-hidden');
      return;
    }
    const btn = $('obStep1NextBtn');
    btn.disabled = true;
    btn.textContent = 'Checking…';
    try {
      const check = await validateKey(typed);
      if (!check.ok) {
        errEl.textContent = check.error;
        errEl.classList.remove('is-hidden');
        return;
      }
      state.apiKey = typed;
      savePersisted();
      $('obApiKeyInput').value = '';
      showToast('Connected!');
      state.onboardingStep = 2;
      renderOnboardingStep();
    } finally {
      btn.disabled = false;
      btn.textContent = hasUsableKey() ? 'Continue' : 'Connect & continue';
    }
  });

  $('obAddPersonBtn').addEventListener('click', () => {
    const name = $('obPersonName').value.trim();
    const note = $('obPersonNote').value.trim();
    if (!name) return;
    state.people.push({
      id: crypto.randomUUID(),
      name,
      role: '',
      color: PERSON_COLORS[state.people.length % PERSON_COLORS.length],
      context: note,
      keyterms: [],
      focus: '',
      favorite: true,
    });
    savePersisted();
    $('obPersonName').value = '';
    $('obPersonNote').value = '';
    renderOnboardingPresets();
    renderOnboardingAddedPeople();
    renderPeopleList();
    renderIdleFavorites();
    showToast(`Added ${name}`);
  });

  $('obStep2BackBtn').addEventListener('click', () => { state.onboardingStep = 1; renderOnboardingStep(); });
  $('obStep2NextBtn').addEventListener('click', () => { state.onboardingStep = 3; renderOnboardingStep(); });
  $('obStep3BackBtn').addEventListener('click', () => { state.onboardingStep = 2; renderOnboardingStep(); });
  $('obFinishBtn').addEventListener('click', completeOnboarding);

  document.querySelectorAll('[data-pick-size], [data-settings-size]').forEach((b) => {
    b.addEventListener('click', () => setTextSize(b.dataset.pickSize || b.dataset.settingsSize));
  });

  // Tabs
  document.querySelectorAll('.bottom-tab').forEach((b) => {
    b.addEventListener('click', () => setActiveTab(b.dataset.tab));
  });
  $('managePeopleShortcut').addEventListener('click', () => setActiveTab('people'));
  $('replayOnboardingBtn').addEventListener('click', () => showOnboarding(1));

  // File picking & desktop drag-and-drop
  const openPicker = () => $('audioFileInput').click();
  $('browseFilesBtn').addEventListener('click', (e) => { e.stopPropagation(); openPicker(); });
  $('dropZone').addEventListener('click', openPicker);
  $('audioFileInput').addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) openSenderDialog(files);
  });

  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length) openSenderDialog(files);
  });

  // Quick banner
  $('quickPasteKeyBtn').addEventListener('click', () => pasteFromClipboard($('quickApiKeyInput')));
  $('quickSaveKeyBtn').addEventListener('click', async () => {
    const key = $('quickApiKeyInput').value.trim();
    const err = $('quickKeyError');
    err.classList.add('is-hidden');
    if (!key) { err.textContent = 'Paste your access key first.'; err.classList.remove('is-hidden'); return; }
    const check = await validateKey(key);
    if (!check.ok) { err.textContent = check.error; err.classList.remove('is-hidden'); return; }
    state.apiKey = key;
    savePersisted();
    $('quickApiKeyInput').value = '';
    renderKeyStatus();
    renderSettings();
    showToast('Connected!');
  });

  $('dismissDropErrorBtn').addEventListener('click', () => $('dropErrorBox').classList.add('is-hidden'));

  // Result buttons
  $('copyTranscriptBtn').addEventListener('click', async () => {
    if (!state.currentResult) return;
    await copyToClipboard(state.currentResult.text || '');
    $('resultCopiedHint').classList.remove('is-hidden');
    $('copyTranscriptLabel').textContent = 'Copied!';
    setTimeout(() => { $('copyTranscriptLabel').textContent = 'Copy text'; }, 2000);
  });

  $('shareResultBtn').addEventListener('click', async () => {
    const r = state.currentResult;
    if (!r || !navigator.share) return;
    const text = r.summary ? `Summary: ${r.summary}\n\n${r.text}` : r.text;
    try {
      await navigator.share({ title: r.personName ? `Voice note from ${r.personName}` : 'Voice note', text });
    } catch {
      // user canceled share sheet
    }
  });

  $('saveTxtBtn').addEventListener('click', () => {
    const r = state.currentResult;
    if (!r) return;
    const body = [r.summary ? `Summary:\n${r.summary}\n` : '', r.text || ''].filter(Boolean).join('\n');
    const blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(r.fileName || 'voicenote').replace(/\.[^.]+$/, '')}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  const handleRegen = async () => {
    const r = state.currentResult;
    if (!r?.text) return;
    const person = r.personId ? state.people.find((p) => p.id === r.personId) : null;
    try {
      const b = await generateBrief(r.text, person);
      r.summary = b.summary;
      r.actionItems = b.actionItems;
      savePersisted();
      renderResultPanel();
      renderHistory();
      showToast('Summary updated');
    } catch {
      showToast('Could not create summary right now');
    }
  };
  $('regenBriefBtn').addEventListener('click', handleRegen);
  $('tryBriefBtn').addEventListener('click', handleRegen);

  // Dialog
  $('closeDialogBtn').addEventListener('click', closeSenderDialog);
  $('dialogSkipBtn').addEventListener('click', () => {
    const f = [...state.pendingFiles];
    const b = $('dialogBriefCheck').checked;
    closeSenderDialog();
    runBatch(f, null, b);
  });
  $('dialogNameInput').addEventListener('input', updateDialogMatches);
  $('dialogConfirmBtn').addEventListener('click', () => {
    const f = [...state.pendingFiles];
    const b = $('dialogBriefCheck').checked;
    const raw = $('dialogNameInput').value.trim();
    const exact = state.people.find((p) => p.name.toLowerCase() === raw.toLowerCase());
    let person = exact || null;
    if (!person && raw) {
      person = {
        id: crypto.randomUUID(),
        name: raw,
        role: '',
        color: PERSON_COLORS[state.people.length % PERSON_COLORS.length],
        context: $('dialogNewContext').value.trim(),
        keyterms: [],
        focus: '',
        favorite: $('dialogSaveFavoriteCheck').checked,
      };
      if ($('dialogSavePersonCheck').checked) {
        state.people.push(person);
        savePersisted();
        renderPeopleList();
        renderIdleFavorites();
      }
    }
    closeSenderDialog();
    runBatch(f, person, b);
  });

  // People editor
  $('addPersonBtn').addEventListener('click', () => openPersonEditor(null));
  $('cancelPersonEditBtn').addEventListener('click', () => $('personEditorForm').classList.add('is-hidden'));
  $('personEditorForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const id = $('editPersonId').value;
    const payload = {
      id: id || crypto.randomUUID(),
      name: $('editPersonName').value.trim(),
      role: $('editPersonRole').value.trim(),
      color: state.selectedColor,
      context: $('editPersonContext').value.trim(),
      keyterms: $('editPersonKeyterms').value.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean),
      focus: $('editPersonFocus').value.trim(),
      favorite: $('editPersonFavorite').checked,
    };
    if (!payload.name) return;
    const idx = state.people.findIndex((p) => p.id === payload.id);
    if (idx >= 0) state.people[idx] = payload;
    else state.people.push(payload);
    savePersisted();
    $('personEditorForm').classList.add('is-hidden');
    renderPeopleList();
    renderIdleFavorites();
    showToast(`Saved ${payload.name}`);
  });

  $('deletePersonBtn').addEventListener('click', () => {
    const id = $('editPersonId').value;
    if (!id || !window.confirm('Remove this person?')) return;
    state.people = state.people.filter((p) => p.id !== id);
    savePersisted();
    $('personEditorForm').classList.add('is-hidden');
    renderPeopleList();
    renderIdleFavorites();
  });

  // History
  $('historySearchInput').addEventListener('input', (e) => {
    state.historySearch = e.target.value;
    renderHistory();
  });
  $('clearHistoryBtn').addEventListener('click', () => {
    if (!window.confirm('Delete all saved past voice notes?')) return;
    state.history = [];
    state.currentResult = null;
    savePersisted();
    renderHistory();
    renderResultPanel();
  });

  // Settings
  $('settingsPasteKeyBtn').addEventListener('click', () => pasteFromClipboard($('settingsApiKey')));
  $('testApiKeyBtn').addEventListener('click', async () => {
    const key = $('settingsApiKey').value.trim() || state.apiKey;
    const st = $('settingsKeyStatus');
    st.textContent = 'Testing…';
    const check = await validateKey(key);
    st.textContent = check.ok ? 'Connected! Your access key works.' : check.error;
    st.style.color = check.ok ? 'var(--accent)' : 'var(--danger)';
  });
  $('refreshModelsBtn').addEventListener('click', () => fetchLlmModels().then(renderLlmModels));
  $('settingsForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const newKey = $('settingsApiKey').value.trim();
    if (newKey) state.apiKey = newKey;
    state.settings.apiRegion = $('settingsRegion').value;
    state.settings.speechModel = $('settingsSpeechModel').value;
    state.settings.llmModel = $('settingsLlmModel').value;
    state.settings.enableAiBrief = $('settingsEnableBrief').checked;
    savePersisted();
    renderSettings();
    renderKeyStatus();
    $('settingsSavedNotice').classList.remove('is-hidden');
    setTimeout(() => $('settingsSavedNotice').classList.add('is-hidden'), 2000);
    showToast('Settings saved');
  });
}

async function init() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  try {
    const cfg = await fetch('/api/config').then((r) => r.json());
    state.hasServerKey = Boolean(cfg?.hasServerKey);
  } catch {
    state.hasServerKey = false;
  }

  setupEvents();
  applyTextSize(state.settings.textSize);
  renderKeyStatus();
  renderIdleFavorites();
  renderPeopleList();
  renderHistory();
  renderSettings();

  if (!state.settings.onboardingCompleted) {
    showOnboarding(1);
  }

  await checkSharedAudioFromAndroid();
}

init();
