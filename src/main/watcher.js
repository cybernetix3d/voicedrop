const fs = require('fs');
const path = require('path');

class FolderWatcher {
  constructor({ audioExtensions, onFilesDetected }) {
    this.audioExtensions = audioExtensions;
    this.onFilesDetected = onFilesDetected;
    this.watcher = null;
    this.currentDir = null;
    this.seenFiles = new Set();
    this.pendingChecks = new Map();
    this.batchQueue = new Set();
    this.batchTimer = null;
  }

  isSupportedAudio(fileName) {
    if (!fileName) return false;
    const base = path.basename(fileName);
    if (base.startsWith('.') || base.startsWith('~$')) return false;
    const ext = path.extname(base).toLowerCase();
    return this.audioExtensions.has(ext);
  }

  start(dirPath) {
    this.stop();
    if (!dirPath) return { active: false, path: '' };

    try {
      if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
      }
    } catch {
      return { active: false, path: dirPath };
    }

    this.currentDir = dirPath;
    this.seenFiles.clear();

    // Snapshot existing files so previously saved voice notes don't re-trigger on launch
    try {
      const existing = fs.readdirSync(dirPath);
      for (const name of existing) {
        this.seenFiles.add(name.toLowerCase());
      }
    } catch {
      // ignore read errors
    }

    try {
      this.watcher = fs.watch(dirPath, { persistent: false }, (_eventType, fileName) => {
        if (!fileName) return;
        const nameStr = String(fileName);
        if (!this.isSupportedAudio(nameStr)) return;

        const key = nameStr.toLowerCase();
        if (this.seenFiles.has(key) || this.pendingChecks.has(key)) return;

        const fullPath = path.join(dirPath, nameStr);
        this.waitForFileReady(key, fullPath);
      });

      this.watcher.on('error', () => {
        // Ignore transient watch errors if folder is moved/removed
      });

      return { active: true, path: dirPath };
    } catch {
      this.currentDir = null;
      return { active: false, path: dirPath };
    }
  }

  waitForFileReady(key, fullPath, attempt = 0, lastSize = -1) {
    const timer = setTimeout(() => {
      this.pendingChecks.delete(key);

      if (!this.currentDir || !fs.existsSync(fullPath)) {
        return;
      }

      let stat;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        if (attempt < 15) {
          this.waitForFileReady(key, fullPath, attempt + 1, lastSize);
        }
        return;
      }

      if (!stat.isFile()) return;

      // Wait until file is non-empty and size has stabilized across two reads
      if (stat.size > 0 && stat.size === lastSize) {
        this.seenFiles.add(key);
        this.enqueueReadyFile(fullPath);
        return;
      }

      if (attempt < 20) {
        this.waitForFileReady(key, fullPath, attempt + 1, stat.size);
      }
    }, attempt === 0 ? 350 : 350);

    this.pendingChecks.set(key, timer);
  }

  enqueueReadyFile(fullPath) {
    this.batchQueue.add(fullPath);
    if (this.batchTimer) clearTimeout(this.batchTimer);

    this.batchTimer = setTimeout(() => {
      const files = Array.from(this.batchQueue);
      this.batchQueue.clear();
      this.batchTimer = null;
      if (files.length > 0 && typeof this.onFilesDetected === 'function') {
        this.onFilesDetected(files);
      }
    }, 450);
  }

  stop() {
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // ignore
      }
      this.watcher = null;
    }
    for (const timer of this.pendingChecks.values()) {
      clearTimeout(timer);
    }
    this.pendingChecks.clear();
    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    this.batchQueue.clear();
    this.currentDir = null;
  }
}

module.exports = { FolderWatcher };
