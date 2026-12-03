const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, safeStorage } = require('electron');

const DEFAULT_SETTINGS = {
  autoCopy: true,
  autoSaveTxt: false,
  enableAiBrief: true,
  alwaysOnTop: false,
  speechModel: 'assemblyai-stt-3-7',
  llmModel: '',
  apiRegion: 'us',
  watchFolderEnabled: true,
  watchFolderPath: '',
  textSize: 'normal',
  onboardingCompleted: false,
};

const STARTER_PEOPLE = [
  {
    id: 'starter-wife',
    name: 'Wife',
    role: 'Family',
    color: '#B85D43',
    favorite: true,
    context: '',
    keyterms: [],
    focus: 'Errands, schedules, times, shopping items, or questions to reply to',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'starter-mom',
    name: 'Mom',
    role: 'Family',
    color: '#7C639E',
    favorite: true,
    context: '',
    keyterms: [],
    focus: 'Family news, dates, reminders, or follow-ups',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'starter-work',
    name: 'Work',
    role: 'Work',
    color: '#2F6F8F',
    favorite: true,
    context: '',
    keyterms: [],
    focus: 'Action items, decisions, deadlines, and names mentioned',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
];

function getDataDir() {
  const dir = path.join(app.getPath('userData'), 'data');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function readJson(fileName, fallback) {
  const filePath = path.join(getDataDir(), fileName);
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJson(fileName, data) {
  const filePath = path.join(getDataDir(), fileName);
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function encryptSecret(plainText) {
  if (!plainText) return null;
  if (safeStorage && safeStorage.isEncryptionAvailable()) {
    const encrypted = safeStorage.encryptString(plainText);
    return { mode: 'dpapi', value: encrypted.toString('base64') };
  }
  return { mode: 'plain', value: Buffer.from(plainText, 'utf8').toString('base64') };
}

function decryptSecret(record) {
  if (!record || !record.value) return '';
  try {
    const buf = Buffer.from(record.value, 'base64');
    if (record.mode === 'dpapi' && safeStorage && safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(buf);
    }
    if (record.mode === 'plain') {
      return buf.toString('utf8');
    }
  } catch {
    return '';
  }
  return '';
}

function getConfigRaw() {
  const saved = readJson('config.json', {});
  return {
    settings: { ...DEFAULT_SETTINGS, ...(saved.settings || {}) },
    apiKeyRecord: saved.apiKeyRecord || null,
  };
}

function getSettings() {
  return getConfigRaw().settings;
}

function getApiKey() {
  const envKey = process.env.ASSEMBLYAI_API_KEY;
  const saved = decryptSecret(getConfigRaw().apiKeyRecord);
  return saved || envKey || '';
}

function hasApiKey() {
  return Boolean(getApiKey());
}

function getMaskedApiKey() {
  const key = getApiKey();
  if (!key) return '';
  if (key.length <= 8) return '••••••••';
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

function saveSettings({ settings, apiKey }) {
  const current = getConfigRaw();
  const nextSettings = { ...current.settings, ...(settings || {}) };
  let nextApiKeyRecord = current.apiKeyRecord;

  if (typeof apiKey === 'string') {
    const trimmed = apiKey.trim();
    nextApiKeyRecord = trimmed ? encryptSecret(trimmed) : null;
  }

  writeJson('config.json', {
    settings: nextSettings,
    apiKeyRecord: nextApiKeyRecord,
  });

  return {
    settings: nextSettings,
    hasApiKey: hasApiKey(),
    maskedApiKey: getMaskedApiKey(),
  };
}

function getPeople() {
  const filePath = path.join(getDataDir(), 'people.json');
  if (!fs.existsSync(filePath)) {
    return [];
  }
  const list = readJson('people.json', []);
  return Array.isArray(list) ? list : [];
}

function normalizeKeyterms(input) {
  if (Array.isArray(input)) {
    return input
      .map((item) => String(item).trim())
      .filter(Boolean)
      .filter((v, i, arr) => arr.findIndex((x) => x.toLowerCase() === v.toLowerCase()) === i);
  }
  if (typeof input === 'string') {
    return input
      .split(/[\n,;]+/)
      .map((item) => item.trim())
      .filter(Boolean)
      .filter((v, i, arr) => arr.findIndex((x) => x.toLowerCase() === v.toLowerCase()) === i);
  }
  return [];
}

const PERSON_COLORS = [
  '#1F7A5A',
  '#B85D43',
  '#7C639E',
  '#2F6F8F',
  '#A67B2E',
  '#9E4F6E',
  '#4F7A4A',
  '#52668A',
];

function savePerson(payload) {
  const people = getPeople();
  const now = new Date().toISOString();
  const name = String(payload.name || '').trim();
  if (!name) {
    throw new Error('Name is required.');
  }

  const keyterms = normalizeKeyterms(payload.keyterms);
  const existingIdx = payload.id ? people.findIndex((p) => p.id === payload.id) : -1;

  if (existingIdx >= 0) {
    const updated = {
      ...people[existingIdx],
      name,
      role: String(payload.role || '').trim(),
      color: payload.color || people[existingIdx].color || PERSON_COLORS[0],
      favorite: Boolean(payload.favorite),
      context: String(payload.context || '').trim(),
      keyterms,
      focus: String(payload.focus || '').trim(),
      updatedAt: now,
    };
    people[existingIdx] = updated;
    writeJson('people.json', people);
    return { person: updated, people };
  }

  const created = {
    id: crypto.randomUUID(),
    name,
    role: String(payload.role || '').trim(),
    color: payload.color || PERSON_COLORS[people.length % PERSON_COLORS.length],
    favorite: Boolean(payload.favorite),
    context: String(payload.context || '').trim(),
    keyterms,
    focus: String(payload.focus || '').trim(),
    createdAt: now,
    updatedAt: now,
  };
  people.push(created);
  writeJson('people.json', people);
  return { person: created, people };
}

function deletePerson(id) {
  const people = getPeople().filter((p) => p.id !== id);
  writeJson('people.json', people);
  return people;
}

function getHistory() {
  const list = readJson('history.json', []);
  return Array.isArray(list) ? list : [];
}

function addHistoryItem(item) {
  const history = getHistory();
  const entry = {
    id: item.id || crypto.randomUUID(),
    createdAt: item.createdAt || new Date().toISOString(),
    ...item,
  };
  const next = [entry, ...history].slice(0, 500);
  writeJson('history.json', next);
  return { entry, history: next };
}

function updateHistoryItem(id, patch) {
  const history = getHistory();
  const idx = history.findIndex((h) => h.id === id);
  if (idx < 0) return { entry: null, history };
  const updated = { ...history[idx], ...patch };
  history[idx] = updated;
  writeJson('history.json', history);
  return { entry: updated, history };
}

function deleteHistoryItem(id) {
  const history = getHistory().filter((h) => h.id !== id);
  writeJson('history.json', history);
  return history;
}

function clearHistory() {
  writeJson('history.json', []);
  return [];
}

module.exports = {
  DEFAULT_SETTINGS,
  PERSON_COLORS,
  getDataDir,
  getSettings,
  getApiKey,
  hasApiKey,
  getMaskedApiKey,
  saveSettings,
  getPeople,
  savePerson,
  deletePerson,
  getHistory,
  addHistoryItem,
  updateHistoryItem,
  deleteHistoryItem,
  clearHistory,
};
