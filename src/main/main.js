const fs = require('fs');
const path = require('path');
const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  clipboard,
  shell,
  Notification,
} = require('electron');

const store = require('./store');
const assemblyai = require('./assemblyai');
const { FolderWatcher } = require('./watcher');

const AUDIO_EXTENSIONS = new Set([
  '.opus',
  '.ogg',
  '.oga',
  '.m4a',
  '.mp3',
  '.wav',
  '.aac',
  '.mp4',
  '.mpeg',
  '.mpga',
  '.webm',
  '.flac',
  '.amr',
  '.3gp',
  '.wma',
]);

let mainWindow = null;
let pendingExternalFiles = [];
let folderWatcher = null;

function getEffectiveWatchFolder(settings = store.getSettings()) {
  if (settings.watchFolderPath && settings.watchFolderPath.trim()) {
    return settings.watchFolderPath.trim();
  }
  return path.join(app.getPath('downloads'), 'VoiceDrop');
}

function bringWindowAndDeliverFiles(files) {
  if (!Array.isArray(files) || files.length === 0) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('files:external', files);
  } else {
    pendingExternalFiles.push(...files);
  }
}

function syncFolderWatcher() {
  if (!folderWatcher) {
    folderWatcher = new FolderWatcher({
      audioExtensions: AUDIO_EXTENSIONS,
      onFilesDetected: (files) => bringWindowAndDeliverFiles(files),
    });
  }
  const settings = store.getSettings();
  const dir = getEffectiveWatchFolder(settings);
  if (settings.watchFolderEnabled) {
    return folderWatcher.start(dir);
  }
  folderWatcher.stop();
  return { active: false, path: dir };
}

function extractAudioFilesFromArgv(argv) {
  if (!Array.isArray(argv)) return [];
  const results = [];
  for (const arg of argv.slice(1)) {
    if (!arg || arg.startsWith('-')) continue;
    try {
      const resolved = path.resolve(arg);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        const ext = path.extname(resolved).toLowerCase();
        if (AUDIO_EXTENSIONS.has(ext)) {
          results.push(resolved);
        }
      }
    } catch {
      // ignore invalid path arguments
    }
  }
  return results;
}

function formatTxtOutput(entry) {
  const lines = [];
  const headerParts = [entry.personName ? `From: ${entry.personName}` : 'Voice Note'];
  if (entry.personRole) headerParts[0] += ` (${entry.personRole})`;
  headerParts.push(new Date(entry.createdAt).toLocaleString());
  lines.push(headerParts.join(' — '));
  lines.push(`File: ${entry.fileName}`);
  lines.push('');

  if (entry.summary) {
    lines.push('SUMMARY');
    lines.push(entry.summary);
    lines.push('');
  }

  if (Array.isArray(entry.actionItems) && entry.actionItems.length > 0) {
    lines.push('KEY DETAILS / ACTION ITEMS');
    for (const item of entry.actionItems) {
      lines.push(`- ${item}`);
    }
    lines.push('');
  }

  lines.push('TRANSCRIPT');
  lines.push(entry.text || '');
  return lines.join('\r\n');
}

function createWindow() {
  const settings = store.getSettings();
  const isMac = process.platform === 'darwin';
  const iconPath = path.join(__dirname, '..', '..', 'assets', isMac ? 'icon.png' : 'icon.ico');

  const windowOptions = {
    width: 560,
    height: 780,
    minWidth: 440,
    minHeight: 580,
    backgroundColor: '#F7F6F2',
    alwaysOnTop: Boolean(settings.alwaysOnTop),
    title: 'VoiceDrop',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  };

  if (isMac) {
    windowOptions.titleBarStyle = 'hiddenInset';
    windowOptions.trafficLightPosition = { x: 14, y: 12 };
  } else {
    windowOptions.titleBarStyle = 'hidden';
    windowOptions.titleBarOverlay = {
      color: '#F7F6F2',
      symbolColor: '#1A1917',
      height: 40,
    };
  }

  mainWindow = new BrowserWindow(windowOptions);

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  if (process.argv.includes('--dev')) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  pendingExternalFiles = extractAudioFilesFromArgv(process.argv);

  app.on('second-instance', (_event, commandLine) => {
    const incoming = extractAudioFilesFromArgv(commandLine);
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      if (incoming.length > 0) {
        mainWindow.webContents.send('files:external', incoming);
      }
    } else if (incoming.length > 0) {
      pendingExternalFiles.push(...incoming);
    }
  });

  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    if (!filePath) return;
    const ext = path.extname(filePath).toLowerCase();
    if (AUDIO_EXTENSIONS.has(ext)) {
      bringWindowAndDeliverFiles([filePath]);
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else if (mainWindow) {
      mainWindow.show();
    }
  });

  app.whenReady().then(() => {
    createWindow();
    syncFolderWatcher();
  });

  app.on('before-quit', () => {
    if (folderWatcher) folderWatcher.stop();
  });

  app.on('window-all-closed', () => {
    if (folderWatcher) folderWatcher.stop();
    if (process.platform !== 'darwin') app.quit();
  });
}

ipcMain.handle('app:getInitialState', () => {
  const files = pendingExternalFiles.splice(0);
  const settings = store.getSettings();
  return {
    settings: {
      ...settings,
      watchFolderPath: getEffectiveWatchFolder(settings),
    },
    hasApiKey: store.hasApiKey(),
    maskedApiKey: store.getMaskedApiKey(),
    people: store.getPeople(),
    history: store.getHistory(),
    pendingFiles: files,
    colors: store.PERSON_COLORS,
    dataDir: store.getDataDir(),
  };
});

ipcMain.handle('settings:save', (_event, payload) => {
  const result = store.saveSettings(payload || {});
  if (mainWindow && typeof result.settings.alwaysOnTop === 'boolean') {
    mainWindow.setAlwaysOnTop(result.settings.alwaysOnTop);
  }
  syncFolderWatcher();
  return {
    ...result,
    settings: {
      ...result.settings,
      watchFolderPath: getEffectiveWatchFolder(result.settings),
    },
  };
});

ipcMain.handle('watch:pickFolder', async () => {
  const current = getEffectiveWatchFolder();
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose folder to watch for WhatsApp voice notes',
    defaultPath: fs.existsSync(current) ? current : app.getPath('downloads'),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
    return null;
  }
  const chosen = res.filePaths[0];
  const saved = store.saveSettings({
    settings: { watchFolderPath: chosen, watchFolderEnabled: true },
  });
  syncFolderWatcher();
  return {
    ...saved.settings,
    watchFolderPath: getEffectiveWatchFolder(saved.settings),
  };
});

ipcMain.handle('watch:openFolder', async () => {
  const dir = getEffectiveWatchFolder();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  await shell.openPath(dir);
  return dir;
});

ipcMain.handle('watch:toggle', (_event, enabled) => {
  const saved = store.saveSettings({
    settings: { watchFolderEnabled: Boolean(enabled) },
  });
  syncFolderWatcher();
  return {
    ...saved.settings,
    watchFolderPath: getEffectiveWatchFolder(saved.settings),
  };
});

ipcMain.handle('settings:testKey', async (_event, payload) => {
  const key = (payload?.apiKey || '').trim() || store.getApiKey();
  const region = payload?.region || store.getSettings().apiRegion || 'us';
  return assemblyai.validateApiKey(key, region);
});

ipcMain.handle('settings:fetchLlmModels', async (_event, payload) => {
  const region = payload?.region || store.getSettings().apiRegion || 'us';
  return assemblyai.fetchLlmModels(region, Boolean(payload?.forceRefresh));
});

ipcMain.handle('window:setAlwaysOnTop', (_event, flag) => {
  const enabled = Boolean(flag);
  if (mainWindow) {
    mainWindow.setAlwaysOnTop(enabled);
  }
  store.saveSettings({ settings: { alwaysOnTop: enabled } });
  return enabled;
});

ipcMain.handle('people:save', (_event, person) => {
  return store.savePerson(person);
});

ipcMain.handle('people:delete', (_event, id) => {
  return store.deletePerson(id);
});

ipcMain.handle('files:pick', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Select WhatsApp voice notes',
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: 'Audio & Voice Notes',
        extensions: ['opus', 'ogg', 'oga', 'm4a', 'mp3', 'wav', 'aac', 'mp4', 'webm', 'flac', 'amr', '3gp'],
      },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  return res.canceled ? [] : res.filePaths;
});

ipcMain.handle('files:transcribeBatch', async (_event, payload) => {
  const {
    filePaths = [],
    personId = null,
    customName = '',
    customRole = '',
    customContext = '',
    customKeyterms = '',
    saveAsPerson = false,
    favorite = false,
    enableAiBrief,
  } = payload || {};

  const apiKey = store.getApiKey();
  if (!apiKey) {
    throw new Error('Add your AssemblyAI API key in Settings first.');
  }

  const settings = store.getSettings();
  let people = store.getPeople();
  let person = null;

  if (personId) {
    person = people.find((p) => p.id === personId) || null;
  } else if (customName && customName.trim()) {
    if (saveAsPerson) {
      const saved = store.savePerson({
        name: customName.trim(),
        role: customRole.trim(),
        context: customContext.trim(),
        keyterms: customKeyterms,
        favorite: Boolean(favorite),
      });
      person = saved.person;
      people = saved.people;
    } else {
      person = {
        id: null,
        name: customName.trim(),
        role: customRole.trim(),
        color: '#5E5A52',
        context: customContext.trim(),
        keyterms: customKeyterms
          ? String(customKeyterms)
              .split(/[\n,;]+/)
              .map((s) => s.trim())
              .filter(Boolean)
          : [],
        focus: '',
      };
    }
  }

  const shouldGenerateBrief =
    typeof enableAiBrief === 'boolean' ? enableAiBrief : Boolean(settings.enableAiBrief);

  const createdEntries = [];
  const errors = [];

  for (let i = 0; i < filePaths.length; i++) {
    const filePath = filePaths[i];
    const fileName = path.basename(filePath);

    const sendProgress = (stage, message) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('transcribe:progress', {
          index: i,
          total: filePaths.length,
          fileName,
          stage,
          message,
        });
      }
    };

    try {
      const transcript = await assemblyai.transcribeAudio({
        filePath,
        apiKey,
        region: settings.apiRegion,
        speechModel: settings.speechModel,
        person,
        onStatus: sendProgress,
      });

      let summary = '';
      let actionItems = [];
      let briefError = null;
      let llmModelUsed = null;

      if (shouldGenerateBrief && transcript.text) {
        sendProgress('summarizing', 'Extracting summary & key details…');
        try {
          const brief = await assemblyai.generateBrief({
            text: transcript.text,
            person,
            apiKey,
            region: settings.apiRegion,
            llmModel: settings.llmModel,
          });
          summary = brief.summary;
          actionItems = brief.actionItems;
          llmModelUsed = brief.modelUsed;
        } catch (err) {
          briefError = err.message;
        }
      }

      const entryData = {
        fileName,
        filePath,
        personId: person?.id || null,
        personName: person?.name || '',
        personRole: person?.role || '',
        personColor: person?.color || '#5E5A52',
        text: transcript.text,
        summary,
        actionItems,
        briefError,
        detectedLanguage: transcript.detectedLanguage,
        audioDurationSec: transcript.audioDurationSec,
        speechModelUsed: transcript.speechModelUsed,
        llmModelUsed,
        savedTxtPath: null,
      };

      if (settings.autoSaveTxt) {
        try {
          const dir = path.dirname(filePath);
          const base = path.basename(filePath, path.extname(filePath));
          const txtPath = path.join(dir, `${base}.txt`);
          fs.writeFileSync(txtPath, formatTxtOutput({ ...entryData, createdAt: new Date().toISOString() }), 'utf8');
          entryData.savedTxtPath = txtPath;
        } catch {
          // ignore auto-save permission issues
        }
      }

      const { entry } = store.addHistoryItem(entryData);
      createdEntries.push(entry);
    } catch (err) {
      errors.push({ fileName, error: err.message });
    }
  }

  if (settings.autoCopy && createdEntries.length > 0) {
    const combinedText =
      createdEntries.length === 1
        ? createdEntries[0].text
        : createdEntries
            .map((e) => `[${e.fileName}]\n${e.text}`)
            .join('\n\n');
    clipboard.writeText(combinedText);
  }

  if (createdEntries.length > 0 && Notification.isSupported() && mainWindow && !mainWindow.isFocused()) {
    const first = createdEntries[0];
    new Notification({
      title: first.personName ? `Transcribed note from ${first.personName}` : 'Voice note transcribed',
      body: (first.summary || first.text || '').slice(0, 140),
    }).show();
  }

  return {
    entries: createdEntries,
    errors,
    people: store.getPeople(),
    history: store.getHistory(),
    autoCopied: Boolean(settings.autoCopy && createdEntries.length > 0),
  };
});

ipcMain.handle('history:regenerateBrief', async (_event, id) => {
  const history = store.getHistory();
  const entry = history.find((h) => h.id === id);
  if (!entry) throw new Error('Transcript not found.');

  const apiKey = store.getApiKey();
  if (!apiKey) throw new Error('Add your AssemblyAI API key in Settings first.');

  const settings = store.getSettings();
  const people = store.getPeople();
  const person = entry.personId ? people.find((p) => p.id === entry.personId) : null;

  const brief = await assemblyai.generateBrief({
    text: entry.text,
    person: person || (entry.personName ? { name: entry.personName, role: entry.personRole } : null),
    apiKey,
    region: settings.apiRegion,
    llmModel: settings.llmModel,
  });

  return store.updateHistoryItem(id, {
    summary: brief.summary,
    actionItems: brief.actionItems,
    llmModelUsed: brief.modelUsed,
    briefError: null,
  });
});

ipcMain.handle('files:saveTxt', async (_event, entry) => {
  const defaultBase = entry.fileName
    ? path.basename(entry.fileName, path.extname(entry.fileName))
    : 'voicenote';
  const defaultDir = entry.filePath && fs.existsSync(path.dirname(entry.filePath))
    ? path.dirname(entry.filePath)
    : app.getPath('desktop');

  const res = await dialog.showSaveDialog(mainWindow, {
    title: 'Save transcript as text',
    defaultPath: path.join(defaultDir, `${defaultBase}.txt`),
    filters: [{ name: 'Text File', extensions: ['txt'] }],
  });

  if (res.canceled || !res.filePath) return { saved: false };
  fs.writeFileSync(res.filePath, formatTxtOutput(entry), 'utf8');
  return { saved: true, filePath: res.filePath };
});

ipcMain.handle('history:delete', (_event, id) => {
  return store.deleteHistoryItem(id);
});

ipcMain.handle('history:clear', () => {
  return store.clearHistory();
});

ipcMain.handle('clipboard:write', (_event, text) => {
  clipboard.writeText(String(text || ''));
  return true;
});

ipcMain.handle('clipboard:read', () => {
  return clipboard.readText() || '';
});

ipcMain.handle('shell:showInFolder', (_event, filePath) => {
  if (filePath && fs.existsSync(filePath)) {
    shell.showItemInFolder(filePath);
    return true;
  }
  return false;
});
