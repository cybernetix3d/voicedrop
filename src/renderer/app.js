const api = window.voicedrop;

const AUDIO_EXTENSIONS = new Set([
  '.opus', '.ogg', '.oga', '.m4a', '.mp3', '.wav', '.aac',
  '.mp4', '.mpeg', '.mpga', '.webm', '.flac', '.amr', '.3gp', '.wma',
]);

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

const state = {
  activeTab: 'drop',
  settings: {},
  hasApiKey: false,
  maskedApiKey: '',
  people: [],
  history: [],
  colors: [],
  llmModels: [],
  currentResult: null,
  isTranscribing: false,
  pendingFiles: [],
  historyFilterPersonId: 'all',
  historySearch: '',
  selectedColor: '#1F7A5A',
  onboardingStep: 1,
  inOnboarding: false,
};

const $ = (id) => document.getElementById(id);

let toastTimer = null;
function showToast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.remove('is-hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.add('is-hidden');
  }, 2500);
}

function formatDuration(sec) {
  if (typeof sec !== 'number' || Number.isNaN(sec) || sec <= 0) return '';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatRelativeTime(iso) {
  try {
    const d = new Date(iso);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay) {
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function isAudioPath(filePath) {
  if (!filePath) return false;
  const idx = filePath.lastIndexOf('.');
  if (idx < 0) return false;
  return AUDIO_EXTENSIONS.has(filePath.slice(idx).toLowerCase());
}

function getBaseName(filePath) {
  return String(filePath || '').split(/[\\/]/).pop() || filePath;
}

function formatShortFolder(fullPath) {
  if (!fullPath) return 'Downloads\\VoiceDrop';
  const parts = fullPath.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 2) return fullPath;
  return parts.slice(-2).join('\\');
}

/* ==================== TEXT SIZE ==================== */

function applyTextSize(size) {
  const valid = TEXT_SIZES.includes(size) ? size : 'normal';
  document.documentElement.dataset.textSize = valid;

  const labelMap = { normal: 'Aa', large: 'Aa+', xlarge: 'Aa++' };
  const titleMap = {
    normal: 'Text size: Standard (click for Large)',
    large: 'Text size: Large (click for Extra Large)',
    xlarge: 'Text size: Extra Large (click for Standard)',
  };

  $('textSizeLabel').textContent = labelMap[valid];
  $('textSizeBtn').title = titleMap[valid];
  $('textSizeBtn').classList.toggle('is-active', valid !== 'normal');

  document.querySelectorAll('[data-pick-size], [data-settings-size]').forEach((btn) => {
    const val = btn.dataset.pickSize || btn.dataset.settingsSize;
    btn.classList.toggle('is-selected', val === valid);
  });
}

async function setTextSize(size) {
  const valid = TEXT_SIZES.includes(size) ? size : 'normal';
  state.settings.textSize = valid;
  applyTextSize(valid);
  await api.saveSettings({ settings: { textSize: valid } });
}

/* ==================== ONBOARDING ==================== */

function showOnboarding(startStep = 1) {
  state.inOnboarding = true;
  state.onboardingStep = startStep;
  $('onboardingShell').classList.remove('is-hidden');
  $('mainNavBar').classList.add('is-hidden');
  $('mainContentArea').classList.add('is-hidden');
  renderOnboardingStep();
}

async function completeOnboarding() {
  state.inOnboarding = false;
  state.settings.onboardingCompleted = true;
  await api.saveSettings({ settings: { onboardingCompleted: true } });

  $('onboardingShell').classList.add('is-hidden');
  $('mainNavBar').classList.remove('is-hidden');
  $('mainContentArea').classList.remove('is-hidden');

  renderCounts();
  renderIdleFavorites();
  renderPeopleList();
  renderWatchBar();
  renderSettings();

  if (state.pendingFiles.length > 0) {
    const queued = state.pendingFiles.splice(0);
    openSenderDialog(queued);
  }
}

function renderOnboardingStep() {
  const step = state.onboardingStep;
  $('onboardingStepLabel').textContent = `Step ${step} of 3`;

  document.querySelectorAll('.step-dot').forEach((dot) => {
    const num = Number(dot.dataset.stepDot);
    dot.classList.toggle('is-active', num === step);
    dot.classList.toggle('is-done', num < step);
  });

  document.querySelectorAll('.onboarding-step').forEach((el) => {
    el.classList.toggle('is-active', Number(el.dataset.step) === step);
  });

  if (step === 1) {
    $('obKeyConnectedBadge').classList.toggle('is-hidden', !state.hasApiKey);
    $('obKeyError').classList.add('is-hidden');
    $('obStep1NextBtn').textContent = state.hasApiKey ? 'Continue' : 'Connect & continue';
    $('obApiKeyInput').placeholder = state.hasApiKey
      ? `Already connected (${state.maskedApiKey}) — paste to replace`
      : 'Tap Paste or type your key here…';
  } else if (step === 2) {
    renderOnboardingPresets();
    renderOnboardingAddedPeople();
  } else if (step === 3) {
    applyTextSize(state.settings.textSize || 'normal');
  }
}

function renderOnboardingPresets() {
  const container = $('obPresetChips');
  container.innerHTML = '';

  for (const preset of ONBOARDING_PRESETS) {
    const exists = state.people.some((p) => p.name.toLowerCase() === preset.name.toLowerCase());
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `preset-chip${exists ? ' is-picked' : ''}`;

    const dot = document.createElement('span');
    dot.className = 'person-dot';
    dot.style.background = preset.color;

    const lbl = document.createElement('span');
    lbl.textContent = exists ? `${preset.name} ✓` : preset.name;

    btn.append(dot, lbl);
    btn.addEventListener('click', async () => {
      const existing = state.people.find((p) => p.name.toLowerCase() === preset.name.toLowerCase());
      if (existing) {
        state.people = await api.deletePerson(existing.id);
      } else {
        const res = await api.savePerson({
          name: preset.name,
          role: preset.role,
          color: preset.color,
          focus: preset.focus,
          favorite: true,
        });
        state.people = res.people;
      }
      renderOnboardingPresets();
      renderOnboardingAddedPeople();
      renderPeopleList();
      renderIdleFavorites();
      renderCounts();
    });

    container.appendChild(btn);
  }
}

function renderOnboardingAddedPeople() {
  const wrap = $('obAddedPeopleWrap');
  const list = $('obAddedPeopleList');
  list.innerHTML = '';

  if (state.people.length === 0) {
    wrap.classList.add('is-hidden');
    return;
  }

  wrap.classList.remove('is-hidden');
  for (const person of state.people) {
    const chip = document.createElement('span');
    chip.className = 'fav-chip';
    chip.style.cursor = 'default';

    const dot = document.createElement('span');
    dot.className = 'person-dot';
    dot.style.background = person.color || '#1F7A5A';

    const lbl = document.createElement('span');
    lbl.textContent = person.context ? `${person.name} (${person.context})` : person.name;

    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'added-chip-remove';
    rm.setAttribute('aria-label', `Remove ${person.name}`);
    rm.textContent = '×';
    rm.addEventListener('click', async () => {
      state.people = await api.deletePerson(person.id);
      renderOnboardingPresets();
      renderOnboardingAddedPeople();
      renderPeopleList();
      renderIdleFavorites();
      renderCounts();
    });

    chip.append(dot, lbl, rm);
    list.appendChild(chip);
  }
}

/* ==================== NAVIGATION & CORE RENDERS ==================== */

function setActiveTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.view').forEach((el) => el.classList.remove('is-active'));
  const target = $(`view-${tab}`);
  if (target) target.classList.add('is-active');

  document.querySelectorAll('.nav-tab').forEach((btn) => {
    const active = btn.dataset.tab === tab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  $('settingsTabBtn').classList.toggle('is-active', tab === 'settings');

  if (tab === 'settings' && state.llmModels.length === 0) {
    loadLlmModels(false);
  }
}

function renderCounts() {
  $('peopleCount').textContent = state.people.length ? String(state.people.length) : '';
  $('historyCount').textContent = state.history.length ? String(state.history.length) : '';
  $('missingKeyDot').classList.toggle('is-hidden', state.hasApiKey);
  $('apiSetupBanner').classList.toggle('is-hidden', state.hasApiKey);
}

function renderPinButton() {
  const pinned = Boolean(state.settings.alwaysOnTop);
  $('pinBtn').setAttribute('aria-pressed', String(pinned));
  $('pinBtn').title = pinned ? 'Pinned on top (click to unpin)' : 'Keep window on top';
}

function renderWatchBar() {
  const enabled = Boolean(state.settings.watchFolderEnabled);
  const fullPath = state.settings.watchFolderPath || '';
  const shortName = formatShortFolder(fullPath);

  $('watchStatusDot').classList.toggle('is-paused', !enabled);
  $('watchBarLabel').textContent = enabled
    ? `VoiceDrop folder: ${shortName}`
    : `VoiceDrop folder paused (${shortName})`;
  $('watchBarLabel').title = fullPath;
  $('toggleWatchBtn').textContent = enabled ? 'Pause' : 'Resume';
}

function renderIdleFavorites() {
  const favorites = state.people.filter((p) => p.favorite);
  const list = $('idleFavoritesList');
  list.innerHTML = '';

  if (favorites.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'field-hint';
    empty.textContent = 'Add family or friends in the People tab so you can pick them in one click.';
    list.appendChild(empty);
    return;
  }

  for (const person of favorites) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fav-chip';
    btn.title = person.context
      ? `${person.name}: ${person.context}`
      : `Click to add a short note about ${person.name}`;

    const dot = document.createElement('span');
    dot.className = 'person-dot';
    dot.style.background = person.color || '#1F7A5A';

    const name = document.createElement('span');
    name.textContent = person.name;

    btn.append(dot, name);

    if (!person.context) {
      const hint = document.createElement('span');
      hint.className = 'fav-chip-note';
      hint.textContent = '+ add note';
      btn.appendChild(hint);
    }

    btn.addEventListener('click', () => {
      setActiveTab('people');
      openPersonEditor(person);
    });

    list.appendChild(btn);
  }
}

function renderResultPanel() {
  const entry = state.currentResult;
  const panel = $('resultPanel');
  const dropZone = $('dropZone');

  if (!entry || state.isTranscribing) {
    panel.classList.add('is-hidden');
    dropZone.classList.toggle('is-compact', state.isTranscribing);
    return;
  }

  dropZone.classList.add('is-compact');
  panel.classList.remove('is-hidden');

  const pill = $('resultPersonPill');
  if (entry.personName) {
    pill.innerHTML = '';
    const dot = document.createElement('span');
    dot.className = 'person-dot';
    dot.style.background = entry.personColor || '#5E5A52';
    const label = document.createElement('span');
    label.textContent = entry.personRole
      ? `${entry.personName} · ${entry.personRole}`
      : entry.personName;
    pill.append(dot, label);
    pill.classList.remove('is-hidden');
  } else {
    pill.classList.add('is-hidden');
  }

  $('resultFileName').textContent = entry.fileName || '';
  $('resultFileName').title = entry.filePath || entry.fileName || '';

  const langBadge = $('resultLangBadge');
  if (entry.detectedLanguage) {
    langBadge.textContent = entry.detectedLanguage.toUpperCase();
    langBadge.classList.remove('is-hidden');
  } else {
    langBadge.classList.add('is-hidden');
  }

  const durBadge = $('resultDuration');
  const durStr = formatDuration(entry.audioDurationSec);
  if (durStr) {
    durBadge.textContent = durStr;
    durBadge.classList.remove('is-hidden');
  } else {
    durBadge.classList.add('is-hidden');
  }

  const briefSection = $('resultBriefSection');
  const briefFallback = $('resultBriefFallback');
  const hasBrief = Boolean(entry.summary || (entry.actionItems && entry.actionItems.length > 0));

  if (hasBrief) {
    briefSection.classList.remove('is-hidden');
    briefFallback.classList.add('is-hidden');
    $('resultSummaryText').textContent = entry.summary || '';

    const actionList = $('resultActionList');
    actionList.innerHTML = '';
    if (Array.isArray(entry.actionItems) && entry.actionItems.length > 0) {
      for (const item of entry.actionItems) {
        const li = document.createElement('li');
        li.textContent = item;
        actionList.appendChild(li);
      }
      actionList.classList.remove('is-hidden');
    } else {
      actionList.classList.add('is-hidden');
    }
    $('copyAllBtn').classList.remove('is-hidden');
  } else {
    briefSection.classList.add('is-hidden');
    $('copyAllBtn').classList.add('is-hidden');
    if (entry.text && entry.text.length >= 20) {
      briefFallback.classList.remove('is-hidden');
      $('resultBriefFallbackText').textContent = entry.briefError
        ? 'Quick summary could not be created right now.'
        : 'No summary was created for this voice note.';
    } else {
      briefFallback.classList.add('is-hidden');
    }
  }

  $('resultTranscriptText').textContent = entry.text || '(No speech was heard in this recording.)';
  $('showSourceBtn').classList.toggle('is-hidden', !entry.filePath);
}

/* ==================== PEOPLE TAB ==================== */

function renderColorSwatches() {
  const row = $('colorPickerRow');
  row.innerHTML = '';
  for (const hex of state.colors) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'color-swatch';
    btn.style.background = hex;
    btn.setAttribute('aria-label', `Color ${hex}`);
    if (hex.toLowerCase() === state.selectedColor.toLowerCase()) {
      btn.classList.add('is-selected');
    }
    btn.addEventListener('click', () => {
      state.selectedColor = hex;
      renderColorSwatches();
    });
    row.appendChild(btn);
  }
}

function openPersonEditor(person = null) {
  const form = $('personEditorForm');
  form.classList.remove('is-hidden');

  if (person) {
    $('personEditorTitle').textContent = `Edit ${person.name}`;
    $('editPersonId').value = person.id;
    $('editPersonName').value = person.name || '';
    $('editPersonRole').value = person.role || '';
    $('editPersonContext').value = person.context || '';
    $('editPersonKeyterms').value = Array.isArray(person.keyterms) ? person.keyterms.join(', ') : '';
    $('editPersonFocus').value = person.focus || '';
    $('editPersonFavorite').checked = Boolean(person.favorite);
    state.selectedColor = person.color || state.colors[0] || '#1F7A5A';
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
    state.selectedColor = state.colors[state.people.length % state.colors.length] || '#1F7A5A';
    $('deletePersonBtn').classList.add('is-hidden');
  }

  renderColorSwatches();
  $('editPersonName').focus();
}

function closePersonEditor() {
  $('personEditorForm').classList.add('is-hidden');
}

function renderPeopleList() {
  const container = $('peopleList');
  container.innerHTML = '';

  const sorted = [...state.people].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  if (sorted.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No people added yet. Click "Add person" above to save family, friends, or work contacts.';
    container.appendChild(empty);
    return;
  }

  for (const person of sorted) {
    const row = document.createElement('div');
    row.className = 'person-row';

    const main = document.createElement('div');
    main.className = 'person-row-main';

    const dot = document.createElement('span');
    dot.className = 'person-row-dot';
    dot.style.background = person.color || '#1F7A5A';

    const info = document.createElement('div');
    info.className = 'person-row-info';

    const title = document.createElement('div');
    title.className = 'person-row-title';

    const nameEl = document.createElement('span');
    nameEl.className = 'person-row-name';
    nameEl.textContent = person.name;
    title.appendChild(nameEl);

    if (person.role) {
      const roleEl = document.createElement('span');
      roleEl.className = 'person-row-role';
      roleEl.textContent = person.role;
      title.appendChild(roleEl);
    }

    const ctxEl = document.createElement('p');
    ctxEl.className = 'person-row-context';
    if (person.context) {
      ctxEl.textContent = person.context;
    } else {
      ctxEl.classList.add('is-empty');
      ctxEl.textContent = 'No notes yet — click Edit to add helpful details.';
    }

    info.append(title, ctxEl);

    if (Array.isArray(person.keyterms) && person.keyterms.length > 0) {
      const termsEl = document.createElement('div');
      termsEl.className = 'person-row-terms';
      termsEl.textContent = `Names & words: ${person.keyterms.join(', ')}`;
      info.appendChild(termsEl);
    }

    main.append(dot, info);

    const actions = document.createElement('div');
    actions.className = 'person-row-actions';

    const starBtn = document.createElement('button');
    starBtn.type = 'button';
    starBtn.className = `star-btn${person.favorite ? ' is-fav' : ''}`;
    starBtn.title = person.favorite ? 'Remove from favorites' : 'Pin to favorites';
    starBtn.setAttribute('aria-label', starBtn.title);
    starBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="${person.favorite ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
    starBtn.addEventListener('click', async () => {
      const res = await api.savePerson({ ...person, favorite: !person.favorite });
      state.people = res.people;
      renderPeopleList();
      renderIdleFavorites();
      renderCounts();
    });

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-secondary btn-xs';
    editBtn.textContent = 'Edit';
    editBtn.addEventListener('click', () => openPersonEditor(person));

    actions.append(starBtn, editBtn);
    row.append(main, actions);
    container.appendChild(row);
  }
}

/* ==================== HISTORY TAB ==================== */

function renderHistory() {
  const chipsContainer = $('historyFilterChips');
  const listContainer = $('historyList');
  $('clearHistoryBtn').classList.toggle('is-hidden', state.history.length === 0);

  const seenSenders = new Map();
  for (const item of state.history) {
    const key = item.personId || (item.personName ? `name:${item.personName}` : 'untagged');
    if (!seenSenders.has(key)) {
      seenSenders.set(key, {
        key,
        label: item.personName || 'Untagged',
        color: item.personColor || '#5E5A52',
      });
    }
  }

  chipsContainer.innerHTML = '';
  const allChip = document.createElement('button');
  allChip.type = 'button';
  allChip.className = `filter-chip${state.historyFilterPersonId === 'all' ? ' is-active' : ''}`;
  allChip.textContent = 'All';
  allChip.addEventListener('click', () => {
    state.historyFilterPersonId = 'all';
    renderHistory();
  });
  chipsContainer.appendChild(allChip);

  for (const sender of seenSenders.values()) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `filter-chip${state.historyFilterPersonId === sender.key ? ' is-active' : ''}`;
    const dot = document.createElement('span');
    dot.className = 'person-dot';
    dot.style.background = sender.color;
    const lbl = document.createElement('span');
    lbl.textContent = sender.label;
    chip.append(dot, lbl);
    chip.addEventListener('click', () => {
      state.historyFilterPersonId = sender.key;
      renderHistory();
    });
    chipsContainer.appendChild(chip);
  }

  const query = state.historySearch.trim().toLowerCase();
  const filtered = state.history.filter((item) => {
    const itemKey = item.personId || (item.personName ? `name:${item.personName}` : 'untagged');
    if (state.historyFilterPersonId !== 'all' && itemKey !== state.historyFilterPersonId) {
      return false;
    }
    if (!query) return true;
    return [item.personName, item.fileName, item.summary, item.text]
      .filter(Boolean)
      .some((field) => field.toLowerCase().includes(query));
  });

  listContainer.innerHTML = '';

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent =
      state.history.length === 0
        ? 'No saved messages yet. Once you drop a voice note, it will appear here so you can re-read it anytime.'
        : 'No saved messages match your search.';
    listContainer.appendChild(empty);
    return;
  }

  for (const item of filtered) {
    const card = document.createElement('article');
    card.className = 'history-item';

    const head = document.createElement('div');
    head.className = 'history-item-head';

    const meta = document.createElement('div');
    meta.className = 'history-item-meta';

    if (item.personName) {
      const pill = document.createElement('span');
      pill.className = 'person-pill';
      const dot = document.createElement('span');
      dot.className = 'person-dot';
      dot.style.background = item.personColor || '#5E5A52';
      const lbl = document.createElement('span');
      lbl.textContent = item.personName;
      pill.append(dot, lbl);
      meta.appendChild(pill);
    }

    const fileEl = document.createElement('span');
    fileEl.className = 'file-name';
    fileEl.textContent = item.fileName;
    meta.appendChild(fileEl);

    const timeEl = document.createElement('span');
    timeEl.className = 'history-time';
    timeEl.textContent = formatRelativeTime(item.createdAt);

    head.append(meta, timeEl);
    card.appendChild(head);

    if (item.summary) {
      const sumEl = document.createElement('div');
      sumEl.className = 'history-summary';
      sumEl.textContent = item.summary;
      card.appendChild(sumEl);
    }

    const textEl = document.createElement('div');
    textEl.className = 'history-text';
    textEl.textContent =
      item.text && item.text.length > 360 ? `${item.text.slice(0, 360)}…` : item.text || '';
    card.appendChild(textEl);

    const actions = document.createElement('div');
    actions.className = 'history-item-actions';

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn btn-secondary btn-xs';
    openBtn.textContent = 'Read full message';
    openBtn.addEventListener('click', () => {
      state.currentResult = item;
      $('resultCopiedHint').classList.add('is-hidden');
      setActiveTab('drop');
      renderResultPanel();
    });

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-ghost btn-xs';
    copyBtn.textContent = 'Copy text';
    copyBtn.addEventListener('click', async () => {
      await api.copyText(item.text || '');
      showToast('Copied to clipboard');
    });

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn btn-ghost btn-xs';
    saveBtn.textContent = 'Save as file';
    saveBtn.addEventListener('click', async () => {
      const res = await api.saveTxt(item);
      if (res.saved) showToast('Saved text file');
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-danger-ghost btn-xs';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', async () => {
      state.history = await api.deleteHistoryItem(item.id);
      if (state.currentResult?.id === item.id) {
        state.currentResult = null;
        renderResultPanel();
      }
      renderHistory();
      renderCounts();
    });

    actions.append(openBtn, copyBtn, saveBtn, delBtn);
    card.appendChild(actions);
    listContainer.appendChild(card);
  }
}

/* ==================== SETTINGS TAB ==================== */

function renderSettings() {
  const s = state.settings;
  $('settingsApiKey').value = '';
  $('settingsApiKey').placeholder = state.hasApiKey
    ? `Connected (${state.maskedApiKey}) — paste to replace`
    : 'Paste your access key…';
  $('settingsKeyStatus').textContent = state.hasApiKey
    ? 'Saved safely on this computer.'
    : 'No access key saved yet.';
  $('settingsKeyStatus').style.color = '';
  $('settingsRegion').value = s.apiRegion || 'us';
  $('settingsSpeechModel').value = s.speechModel || 'assemblyai-stt-3-7';
  $('settingsEnableBrief').checked = Boolean(s.enableAiBrief);
  $('settingsWatchEnabled').checked = Boolean(s.watchFolderEnabled);
  $('settingsWatchPath').value = s.watchFolderPath || '';
  $('settingsAutoCopy').checked = Boolean(s.autoCopy);
  $('settingsAutoSaveTxt').checked = Boolean(s.autoSaveTxt);
  $('settingsAlwaysOnTop').checked = Boolean(s.alwaysOnTop);
  applyTextSize(s.textSize || 'normal');
  renderLlmModelSelect();
}

function renderLlmModelSelect() {
  const select = $('settingsLlmModel');
  const current = state.settings.llmModel || '';
  select.innerHTML = '';

  const autoOpt = document.createElement('option');
  autoOpt.value = '';
  autoOpt.textContent = 'Auto (fastest available)';
  select.appendChild(autoOpt);

  for (const model of state.llmModels) {
    const opt = document.createElement('option');
    opt.value = model.id;
    opt.textContent = model.provider ? `${model.id} (${model.provider})` : model.id;
    select.appendChild(opt);
  }

  if (current && !state.llmModels.some((m) => m.id === current)) {
    const customOpt = document.createElement('option');
    customOpt.value = current;
    customOpt.textContent = current;
    select.appendChild(customOpt);
  }

  select.value = current;
}

async function loadLlmModels(forceRefresh = false) {
  const region = $('settingsRegion').value || state.settings.apiRegion || 'us';
  const btn = $('refreshModelsBtn');
  btn.disabled = true;
  btn.textContent = 'Loading…';
  try {
    state.llmModels = await api.fetchLlmModels(region, forceRefresh);
    renderLlmModelSelect();
  } finally {
    btn.disabled = false;
    btn.textContent = 'Refresh';
  }
}

/* ==================== SENDER POP-UP DIALOG ==================== */

function getDialogFavorites() {
  return state.people.filter((p) => p.favorite).slice(0, 9);
}

function renderDialogFavorites() {
  const favs = getDialogFavorites();
  const block = $('dialogFavoritesBlock');
  const grid = $('dialogFavoritesGrid');
  grid.innerHTML = '';

  if (favs.length === 0) {
    block.classList.add('is-hidden');
    return;
  }

  block.classList.remove('is-hidden');
  favs.forEach((person, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dialog-fav-btn';
    btn.title = person.context || `Read message from ${person.name}`;

    const left = document.createElement('span');
    left.className = 'dialog-fav-left';

    const dot = document.createElement('span');
    dot.className = 'person-dot';
    dot.style.background = person.color || '#1F7A5A';

    const name = document.createElement('span');
    name.className = 'dialog-fav-name';
    name.textContent = person.name;

    left.append(dot, name);

    const key = document.createElement('span');
    key.className = 'dialog-fav-key';
    key.textContent = String(idx + 1);

    btn.append(left, key);
    btn.addEventListener('click', () => {
      confirmDialogWithPerson(person.id);
    });
    grid.appendChild(btn);
  });
}

function updateDialogNameMatches() {
  const raw = $('dialogNameInput').value.trim();
  const matchesBox = $('dialogMatchesList');
  const newBox = $('dialogNewPersonBox');
  const confirmBtn = $('dialogConfirmBtn');

  matchesBox.innerHTML = '';

  if (!raw) {
    matchesBox.classList.add('is-hidden');
    newBox.classList.add('is-hidden');
    confirmBtn.classList.add('is-hidden');
    return;
  }

  confirmBtn.classList.remove('is-hidden');

  const q = raw.toLowerCase();
  const matches = state.people.filter(
    (p) =>
      p.name.toLowerCase().includes(q) ||
      (p.role && p.role.toLowerCase().includes(q))
  );

  const exact = state.people.find((p) => p.name.toLowerCase() === q);

  if (matches.length > 0) {
    matchesBox.classList.remove('is-hidden');
    for (const person of matches.slice(0, 5)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dialog-match-btn';

      const left = document.createElement('span');
      left.className = 'dialog-fav-left';
      const dot = document.createElement('span');
      dot.className = 'person-dot';
      dot.style.background = person.color || '#1F7A5A';
      const name = document.createElement('span');
      name.className = 'dialog-fav-name';
      name.textContent = person.role ? `${person.name} (${person.role})` : person.name;
      left.append(dot, name);

      const action = document.createElement('span');
      action.className = 'field-hint';
      action.textContent = 'Select';

      btn.append(left, action);
      btn.addEventListener('click', () => confirmDialogWithPerson(person.id));
      matchesBox.appendChild(btn);
    }
  } else {
    matchesBox.classList.add('is-hidden');
  }

  if (exact) {
    newBox.classList.add('is-hidden');
    confirmBtn.textContent = `From ${exact.name}`;
  } else {
    newBox.classList.remove('is-hidden');
    $('dialogNewPersonLabel').textContent = raw;
    confirmBtn.textContent = `From "${raw}"`;
  }
}

function openSenderDialog(filePaths) {
  const validFiles = filePaths.filter(Boolean);
  if (validFiles.length === 0) return;

  if (state.inOnboarding) {
    state.pendingFiles.push(...validFiles);
    showToast('Finish setup and we will read your voice note right away');
    return;
  }

  if (!state.hasApiKey) {
    setActiveTab('drop');
    $('quickApiKeyInput').focus();
    showToast('Paste your access key first');
    return;
  }

  if (state.isTranscribing) {
    showToast('Please wait for the current voice note to finish');
    return;
  }

  state.pendingFiles = validFiles;
  setActiveTab('drop');

  $('dialogFileSummary').textContent =
    validFiles.length === 1
      ? getBaseName(validFiles[0])
      : `${validFiles.length} voice notes (${getBaseName(validFiles[0])} + ${validFiles.length - 1} more)`;

  $('dialogNameInput').value = '';
  $('dialogNewContext').value = '';
  $('dialogSavePersonCheck').checked = true;
  $('dialogSaveFavoriteCheck').checked = true;
  $('dialogBriefCheck').checked = Boolean(state.settings.enableAiBrief);

  renderDialogFavorites();
  updateDialogNameMatches();

  const dialog = $('senderDialog');
  if (!dialog.open) {
    dialog.showModal();
  }
  $('dialogNameInput').focus();
}

function closeSenderDialog() {
  const dialog = $('senderDialog');
  if (dialog.open) dialog.close();
  state.pendingFiles = [];
}

function confirmDialogWithPerson(personId) {
  const files = [...state.pendingFiles];
  const enableAiBrief = $('dialogBriefCheck').checked;
  closeSenderDialog();
  startTranscription({ filePaths: files, personId, enableAiBrief });
}

function confirmDialogFromInput() {
  const files = [...state.pendingFiles];
  const raw = $('dialogNameInput').value.trim();
  const enableAiBrief = $('dialogBriefCheck').checked;

  if (!raw) {
    closeSenderDialog();
    startTranscription({ filePaths: files, personId: null, enableAiBrief });
    return;
  }

  const exact = state.people.find((p) => p.name.toLowerCase() === raw.toLowerCase());
  if (exact) {
    closeSenderDialog();
    startTranscription({ filePaths: files, personId: exact.id, enableAiBrief });
    return;
  }

  const customContext = $('dialogNewContext').value.trim();
  const saveAsPerson = $('dialogSavePersonCheck').checked;
  const favorite = $('dialogSaveFavoriteCheck').checked;
  closeSenderDialog();

  startTranscription({
    filePaths: files,
    customName: raw,
    customContext,
    saveAsPerson,
    favorite,
    enableAiBrief,
  });
}

/* ==================== TRANSCRIPTION RUNNER ==================== */

async function startTranscription(payload) {
  state.isTranscribing = true;
  $('dropErrorBox').classList.add('is-hidden');
  $('resultPanel').classList.add('is-hidden');
  $('dropZone').classList.add('is-compact');

  const progressPanel = $('progressPanel');
  progressPanel.classList.remove('is-hidden');

  const personObj = payload.personId
    ? state.people.find((p) => p.id === payload.personId)
    : payload.customName
      ? { name: payload.customName, color: '#5E5A52' }
      : null;

  const badge = $('progressPersonBadge');
  if (personObj) {
    badge.innerHTML = '';
    const dot = document.createElement('span');
    dot.className = 'person-dot';
    dot.style.background = personObj.color || '#1F7A5A';
    const lbl = document.createElement('span');
    lbl.textContent = personObj.name;
    badge.append(dot, lbl);
    badge.classList.remove('is-hidden');
  } else {
    badge.classList.add('is-hidden');
  }

  $('progressFileName').textContent = getBaseName(payload.filePaths[0]);
  $('progressStepCount').textContent =
    payload.filePaths.length > 1 ? `1 / ${payload.filePaths.length}` : '';
  $('progressMessage').textContent = 'Sending voice note…';

  try {
    const res = await api.transcribeBatch(payload);
    state.people = res.people;
    state.history = res.history;
    state.isTranscribing = false;
    progressPanel.classList.add('is-hidden');

    if (res.entries && res.entries.length > 0) {
      state.currentResult = res.entries[res.entries.length - 1];
      $('resultCopiedHint').classList.toggle('is-hidden', !res.autoCopied);
      if (res.autoCopied) {
        showToast(
          res.entries.length > 1
            ? `${res.entries.length} voice notes ready & copied`
            : 'Ready & copied to clipboard'
        );
      } else {
        showToast('Your message is ready');
      }
    }

    if (res.errors && res.errors.length > 0) {
      $('dropErrorTitle').textContent =
        res.errors.length === 1
          ? `Could not read ${res.errors[0].fileName}`
          : `${res.errors.length} voice notes could not be read`;
      $('dropErrorText').textContent = res.errors.map((e) => e.error).join(' | ');
      $('dropErrorBox').classList.remove('is-hidden');
    }

    renderCounts();
    renderIdleFavorites();
    renderPeopleList();
    renderHistory();
    renderResultPanel();
  } catch (err) {
    state.isTranscribing = false;
    progressPanel.classList.add('is-hidden');
    $('dropErrorTitle').textContent = 'Something went wrong';
    $('dropErrorText').textContent = err.message || 'Please check your internet connection and try again.';
    $('dropErrorBox').classList.remove('is-hidden');
    renderResultPanel();
  }
}

/* ==================== EVENT WIRING ==================== */

function setupEvents() {
  // Titlebar controls
  $('textSizeBtn').addEventListener('click', () => {
    const current = state.settings.textSize || 'normal';
    const next = TEXT_SIZES[(TEXT_SIZES.indexOf(current) + 1) % TEXT_SIZES.length];
    setTextSize(next);
    const names = { normal: 'Standard text', large: 'Large text', xlarge: 'Extra Large text' };
    showToast(names[next]);
  });

  $('helpBtn').addEventListener('click', () => {
    const dlg = $('helpDialog');
    if (!dlg.open) dlg.showModal();
  });
  $('closeHelpBtn').addEventListener('click', () => $('helpDialog').close());
  $('helpDoneBtn').addEventListener('click', () => $('helpDialog').close());
  $('helpOpenFolderBtn').addEventListener('click', () => api.openWatchFolder());
  $('helpReplayOnboardingBtn').addEventListener('click', () => {
    $('helpDialog').close();
    showOnboarding(1);
  });

  $('pinBtn').addEventListener('click', async () => {
    const next = !state.settings.alwaysOnTop;
    state.settings.alwaysOnTop = await api.setAlwaysOnTop(next);
    renderPinButton();
    renderSettings();
  });

  // Onboarding controls
  $('onboardingSkipAllBtn').addEventListener('click', completeOnboarding);

  $('obPasteKeyBtn').addEventListener('click', async () => {
    const text = (await api.readClipboard()).trim();
    if (!text) {
      showToast('Nothing copied on your clipboard yet');
      return;
    }
    $('obApiKeyInput').value = text;
    $('obKeyError').classList.add('is-hidden');
    showToast('Key pasted');
  });

  $('obStep1LaterBtn').addEventListener('click', () => {
    state.onboardingStep = 2;
    renderOnboardingStep();
  });

  $('obStep1NextBtn').addEventListener('click', async () => {
    const typed = $('obApiKeyInput').value.trim();
    const errEl = $('obKeyError');
    errEl.classList.add('is-hidden');

    if (!typed && state.hasApiKey) {
      state.onboardingStep = 2;
      renderOnboardingStep();
      return;
    }

    if (!typed) {
      errEl.textContent = 'Paste your access key first, or click "I\'ll add it later".';
      errEl.classList.remove('is-hidden');
      return;
    }

    const btn = $('obStep1NextBtn');
    btn.disabled = true;
    btn.textContent = 'Checking key…';
    try {
      const check = await api.testApiKey({ apiKey: typed, region: state.settings.apiRegion });
      if (!check.ok) {
        errEl.textContent = check.error;
        errEl.classList.remove('is-hidden');
        return;
      }
      const saved = await api.saveSettings({ apiKey: typed });
      state.settings = saved.settings;
      state.hasApiKey = saved.hasApiKey;
      state.maskedApiKey = saved.maskedApiKey;
      $('obApiKeyInput').value = '';
      showToast('Connected!');
      state.onboardingStep = 2;
      renderOnboardingStep();
    } finally {
      btn.disabled = false;
      btn.textContent = state.hasApiKey ? 'Continue' : 'Connect & continue';
    }
  });

  const handleOnboardingAddPerson = async () => {
    const name = $('obPersonName').value.trim();
    const note = $('obPersonNote').value.trim();
    if (!name) {
      $('obPersonName').focus();
      return;
    }
    const res = await api.savePerson({
      name,
      context: note,
      favorite: true,
    });
    state.people = res.people;
    $('obPersonName').value = '';
    $('obPersonNote').value = '';
    renderOnboardingPresets();
    renderOnboardingAddedPeople();
    renderPeopleList();
    renderIdleFavorites();
    renderCounts();
    showToast(`Added ${name}`);
  };

  $('obAddPersonBtn').addEventListener('click', handleOnboardingAddPerson);
  $('obPersonName').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleOnboardingAddPerson();
    }
  });
  $('obPersonNote').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleOnboardingAddPerson();
    }
  });

  $('obStep2BackBtn').addEventListener('click', () => {
    state.onboardingStep = 1;
    renderOnboardingStep();
  });
  $('obStep2NextBtn').addEventListener('click', () => {
    state.onboardingStep = 3;
    renderOnboardingStep();
  });

  $('obOpenFolderBtn').addEventListener('click', () => api.openWatchFolder());
  $('obStep3BackBtn').addEventListener('click', () => {
    state.onboardingStep = 2;
    renderOnboardingStep();
  });
  $('obFinishBtn').addEventListener('click', completeOnboarding);

  document.querySelectorAll('[data-pick-size], [data-settings-size]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const size = btn.dataset.pickSize || btn.dataset.settingsSize;
      setTextSize(size);
    });
  });

  // Navigation
  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => setActiveTab(btn.dataset.tab));
  });

  $('managePeopleShortcut').addEventListener('click', () => setActiveTab('people'));
  $('replayOnboardingBtn').addEventListener('click', () => showOnboarding(1));

  // Watch folder controls
  const handlePickWatchFolder = async () => {
    const nextSettings = await api.pickWatchFolder();
    if (!nextSettings) return;
    state.settings = nextSettings;
    renderWatchBar();
    renderSettings();
    showToast(`Watching ${formatShortFolder(nextSettings.watchFolderPath)}`);
  };

  $('openWatchFolderBtn').addEventListener('click', () => api.openWatchFolder());
  $('changeWatchFolderBtn').addEventListener('click', handlePickWatchFolder);
  $('settingsPickWatchBtn').addEventListener('click', handlePickWatchFolder);
  $('toggleWatchBtn').addEventListener('click', async () => {
    const next = !state.settings.watchFolderEnabled;
    state.settings = await api.toggleWatchFolder(next);
    renderWatchBar();
    renderSettings();
    showToast(next ? 'VoiceDrop folder active' : 'VoiceDrop folder paused');
  });

  // Quick API Key setup banner
  $('quickPasteKeyBtn').addEventListener('click', async () => {
    const text = (await api.readClipboard()).trim();
    if (!text) {
      showToast('Nothing copied on your clipboard yet');
      return;
    }
    $('quickApiKeyInput').value = text;
    $('quickKeyError').classList.add('is-hidden');
  });

  $('quickSaveKeyBtn').addEventListener('click', async () => {
    const key = $('quickApiKeyInput').value.trim();
    const errEl = $('quickKeyError');
    errEl.classList.add('is-hidden');
    if (!key) {
      errEl.textContent = 'Paste your access key first.';
      errEl.classList.remove('is-hidden');
      return;
    }

    const btn = $('quickSaveKeyBtn');
    btn.disabled = true;
    btn.textContent = 'Checking…';
    try {
      const check = await api.testApiKey({ apiKey: key, region: state.settings.apiRegion });
      if (!check.ok) {
        errEl.textContent = check.error;
        errEl.classList.remove('is-hidden');
        return;
      }
      const saved = await api.saveSettings({ apiKey: key });
      state.settings = saved.settings;
      state.hasApiKey = saved.hasApiKey;
      state.maskedApiKey = saved.maskedApiKey;
      $('quickApiKeyInput').value = '';
      renderCounts();
      renderSettings();
      showToast('Connected!');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Connect';
    }
  });

  // Drop zone click & keyboard
  const triggerFilePick = async () => {
    const paths = await api.pickFiles();
    if (paths && paths.length > 0) {
      openSenderDialog(paths);
    }
  };

  $('browseFilesBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    triggerFilePick();
  });
  $('dropZone').addEventListener('click', triggerFilePick);
  $('dropZone').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      triggerFilePick();
    }
  });

  // Global drag-and-drop
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    if (state.inOnboarding) return;
    dragDepth++;
    $('dragOverlay').classList.remove('is-hidden');
  });
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      $('dragOverlay').classList.add('is-hidden');
    }
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('dragOverlay').classList.add('is-hidden');

    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length === 0) return;

    const resolvedPaths = files
      .map((f) => api.getPathForFile(f))
      .filter(Boolean);

    const audioPaths = resolvedPaths.filter(isAudioPath);
    if (audioPaths.length === 0) {
      showToast('That file does not look like a voice note (.opus, .ogg, .m4a, .mp3)');
      return;
    }

    openSenderDialog(audioPaths);
  });

  // Dismiss error
  $('dismissDropErrorBtn').addEventListener('click', () => {
    $('dropErrorBox').classList.add('is-hidden');
  });

  // Result actions
  let copyFeedbackTimer = null;
  $('copyTranscriptBtn').addEventListener('click', async () => {
    if (!state.currentResult) return;
    await api.copyText(state.currentResult.text || '');
    $('resultCopiedHint').classList.remove('is-hidden');
    $('copyTranscriptLabel').textContent = 'Copied!';
    clearTimeout(copyFeedbackTimer);
    copyFeedbackTimer = setTimeout(() => {
      $('copyTranscriptLabel').textContent = 'Copy text';
    }, 2000);
    showToast('Copied to clipboard');
  });

  $('copyAllBtn').addEventListener('click', async () => {
    const r = state.currentResult;
    if (!r) return;
    const parts = [];
    if (r.summary) parts.push(`Summary:\n${r.summary}`);
    if (Array.isArray(r.actionItems) && r.actionItems.length > 0) {
      parts.push(`Key details:\n${r.actionItems.map((x) => `- ${x}`).join('\n')}`);
    }
    parts.push(`Message:\n${r.text || ''}`);
    await api.copyText(parts.join('\n\n'));
    showToast('Summary + message copied');
  });

  $('saveTxtBtn').addEventListener('click', async () => {
    if (!state.currentResult) return;
    const res = await api.saveTxt(state.currentResult);
    if (res.saved) showToast('Saved text file');
  });

  $('showSourceBtn').addEventListener('click', () => {
    if (state.currentResult?.filePath) {
      api.showInFolder(state.currentResult.filePath);
    }
  });

  const handleRegenBrief = async () => {
    if (!state.currentResult?.id) return;
    const btn = $('regenBriefBtn');
    const tryBtn = $('tryBriefBtn');
    btn.disabled = true;
    tryBtn.disabled = true;
    btn.textContent = 'Updating…';
    tryBtn.textContent = 'Creating…';
    try {
      const res = await api.regenerateBrief(state.currentResult.id);
      if (res.entry) {
        state.currentResult = res.entry;
        state.history = res.history;
        renderResultPanel();
        renderHistory();
        showToast('Summary updated');
      }
    } catch (err) {
      showToast(err.message || 'Could not create summary right now');
    } finally {
      btn.disabled = false;
      tryBtn.disabled = false;
      btn.textContent = 'Refresh';
      tryBtn.textContent = 'Create summary';
    }
  };

  $('regenBriefBtn').addEventListener('click', handleRegenBrief);
  $('tryBriefBtn').addEventListener('click', handleRegenBrief);

  // Sender dialog controls
  $('closeDialogBtn').addEventListener('click', closeSenderDialog);
  $('dialogSkipBtn').addEventListener('click', () => {
    const files = [...state.pendingFiles];
    const enableAiBrief = $('dialogBriefCheck').checked;
    closeSenderDialog();
    startTranscription({ filePaths: files, personId: null, enableAiBrief });
  });
  $('dialogConfirmBtn').addEventListener('click', confirmDialogFromInput);
  $('dialogNameInput').addEventListener('input', updateDialogNameMatches);

  $('senderDialog').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeSenderDialog();
      return;
    }
    const activeEl = document.activeElement;
    const isEmptyNameBox = activeEl === $('dialogNameInput') && $('dialogNameInput').value === '';
    const notTypingElsewhere = activeEl !== $('dialogNewContext') && (activeEl !== $('dialogNameInput') || isEmptyNameBox);

    if (notTypingElsewhere && e.key >= '1' && e.key <= '9' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const idx = Number(e.key) - 1;
      const favs = getDialogFavorites();
      if (favs[idx]) {
        e.preventDefault();
        confirmDialogWithPerson(favs[idx].id);
        return;
      }
    }

    if (e.key === 'Enter' && (activeEl === $('dialogNameInput') || activeEl === $('dialogNewContext'))) {
      e.preventDefault();
      confirmDialogFromInput();
    }
  });

  // People tab events
  $('addPersonBtn').addEventListener('click', () => openPersonEditor(null));
  $('cancelPersonEditBtn').addEventListener('click', closePersonEditor);

  $('personEditorForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      id: $('editPersonId').value || undefined,
      name: $('editPersonName').value.trim(),
      role: $('editPersonRole').value.trim(),
      color: state.selectedColor,
      context: $('editPersonContext').value.trim(),
      keyterms: $('editPersonKeyterms').value,
      focus: $('editPersonFocus').value.trim(),
      favorite: $('editPersonFavorite').checked,
    };
    if (!payload.name) return;

    const res = await api.savePerson(payload);
    state.people = res.people;
    closePersonEditor();
    renderPeopleList();
    renderIdleFavorites();
    renderCounts();
    showToast(`Saved ${res.person.name}`);
  });

  $('deletePersonBtn').addEventListener('click', async () => {
    const id = $('editPersonId').value;
    const name = $('editPersonName').value.trim() || 'this person';
    if (!id) return;
    if (!window.confirm(`Remove ${name} from your People list?`)) return;
    state.people = await api.deletePerson(id);
    closePersonEditor();
    renderPeopleList();
    renderIdleFavorites();
    renderCounts();
    showToast('Person removed');
  });

  // History search & clear
  $('historySearchInput').addEventListener('input', (e) => {
    state.historySearch = e.target.value;
    renderHistory();
  });

  $('clearHistoryBtn').addEventListener('click', async () => {
    if (!window.confirm('Delete all saved past voice notes? This cannot be undone.')) return;
    state.history = await api.clearHistory();
    state.currentResult = null;
    renderHistory();
    renderResultPanel();
    renderCounts();
    showToast('History cleared');
  });

  // Settings form
  $('settingsPasteKeyBtn').addEventListener('click', async () => {
    const text = (await api.readClipboard()).trim();
    if (!text) {
      showToast('Nothing copied on your clipboard yet');
      return;
    }
    $('settingsApiKey').value = text;
    showToast('Key pasted — click Save settings');
  });

  $('testApiKeyBtn').addEventListener('click', async () => {
    const btn = $('testApiKeyBtn');
    const status = $('settingsKeyStatus');
    btn.disabled = true;
    btn.textContent = 'Testing…';
    try {
      const res = await api.testApiKey({
        apiKey: $('settingsApiKey').value.trim(),
        region: $('settingsRegion').value,
      });
      if (res.ok) {
        status.textContent = 'Connected! Your access key works.';
        status.style.color = 'var(--accent)';
      } else {
        status.textContent = res.error;
        status.style.color = 'var(--danger)';
      }
    } finally {
      btn.disabled = false;
      btn.textContent = 'Test';
    }
  });

  $('refreshModelsBtn').addEventListener('click', () => loadLlmModels(true));

  $('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const newKey = $('settingsApiKey').value.trim();
    const payload = {
      settings: {
        apiRegion: $('settingsRegion').value,
        speechModel: $('settingsSpeechModel').value,
        enableAiBrief: $('settingsEnableBrief').checked,
        llmModel: $('settingsLlmModel').value,
        watchFolderEnabled: $('settingsWatchEnabled').checked,
        autoCopy: $('settingsAutoCopy').checked,
        autoSaveTxt: $('settingsAutoSaveTxt').checked,
        alwaysOnTop: $('settingsAlwaysOnTop').checked,
      },
    };
    if (newKey) {
      payload.apiKey = newKey;
    }

    const res = await api.saveSettings(payload);
    state.settings = res.settings;
    state.hasApiKey = res.hasApiKey;
    state.maskedApiKey = res.maskedApiKey;
    renderSettings();
    renderPinButton();
    renderWatchBar();
    renderCounts();

    const notice = $('settingsSavedNotice');
    notice.classList.remove('is-hidden');
    setTimeout(() => notice.classList.add('is-hidden'), 2000);
    showToast('Settings saved');
  });

  // Main process push events
  api.onExternalFiles((files) => {
    if (Array.isArray(files) && files.length > 0) {
      openSenderDialog(files);
    }
  });

  api.onTranscribeProgress((p) => {
    $('progressFileName').textContent = p.fileName || '';
    const friendlyMap = {
      uploading: 'Sending voice note…',
      queued: 'Getting ready to listen…',
      processing: 'Turning speech into text…',
      summarizing: 'Writing quick summary…',
    };
    $('progressMessage').textContent = friendlyMap[p.stage] || p.message || 'Working on your voice note…';
    $('progressStepCount').textContent =
      p.total > 1 ? `${p.index + 1} / ${p.total}` : '';
  });
}

async function init() {
  if (api.platform) {
    document.documentElement.dataset.platform = api.platform;
  }
  const initial = await api.getInitialState();
  state.settings = initial.settings;
  state.hasApiKey = initial.hasApiKey;
  state.maskedApiKey = initial.maskedApiKey;
  state.people = initial.people;
  state.history = initial.history;
  state.colors = initial.colors || ['#1F7A5A'];

  setupEvents();
  applyTextSize(state.settings.textSize || 'normal');
  renderCounts();
  renderPinButton();
  renderWatchBar();
  renderIdleFavorites();
  renderPeopleList();
  renderHistory();
  renderSettings();

  if (!state.settings.onboardingCompleted) {
    if (Array.isArray(initial.pendingFiles) && initial.pendingFiles.length > 0) {
      state.pendingFiles.push(...initial.pendingFiles);
    }
    showOnboarding(1);
    return;
  }

  if (Array.isArray(initial.pendingFiles) && initial.pendingFiles.length > 0) {
    openSenderDialog(initial.pendingFiles);
  }
}

init();
