/**
 * Magic Tiles Studio — Offline Storage Layer
 * IndexedDB stores:
 *  - songs:  lightweight metadata & personal best scores
 *  - audio:  original local audio Blob for instant offline replay
 *  - charts: mastered 7-stage charts keyed by `${songId}::${difficulty}::${tempoScale}`
 * LocalStorage:
 *  - persistent gameplay & calibration settings
 */

const DB_NAME = 'MagicTilesStudioDB';
const DB_VERSION = 1;
const SETTINGS_KEY = 'mts_settings_v1';

const DEFAULT_SETTINGS = {
  difficulty: 'hard',   // 'normal' | 'hard' | 'expert'
  mode: 'rhythm',       // 'rhythm' | 'classic'
  tempoScale: 1,        // 0.5 | 1 | 2
  manualOffsetMs: 0,    // -250 .. +250
  stemDuck: true,
  particles: true
};

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains('songs')) {
        const store = db.createObjectStore('songs', { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('audio')) {
        db.createObjectStore('audio', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('charts')) {
        const cStore = db.createObjectStore('charts', { keyPath: 'chartKey' });
        cStore.createIndex('songId', 'songId', { unique: false });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });

  return dbPromise;
}

function txPromise(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

/**
 * Deterministic fingerprint for a local File so re-picking the same track
 * instantly reuses its cached audio & mastered beatmaps (works on HTTP & HTTPS).
 */
export async function computeSongFingerprint(file) {
  const CHUNK = 65536;
  const headBlob = file.slice(0, Math.min(CHUNK, file.size));
  const tailStart = Math.max(0, file.size - CHUNK);
  const tailBlob = file.slice(tailStart, file.size);

  const [headBuf, tailBuf] = await Promise.all([
    headBlob.arrayBuffer(),
    tailBlob.arrayBuffer()
  ]);

  const head = new Uint8Array(headBuf);
  const tail = new Uint8Array(tailBuf);

  // Dual 32-bit FNV-1a mix over file size + head + tail bytes
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x9e3779b9 >>> 0;

  const mixByte = (b) => {
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (b + 0x55) & 0xff;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  };

  // Mix file size
  let sz = file.size;
  for (let i = 0; i < 8; i++) {
    mixByte(sz & 0xff);
    sz = Math.floor(sz / 256);
  }
  for (let i = 0; i < head.length; i += 4) mixByte(head[i]);
  for (let i = 0; i < tail.length; i += 4) mixByte(tail[i]);

  return `song_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}_${file.size}`;
}

export function makeChartKey(songId, difficulty, tempoScale) {
  return `${songId}::${difficulty}::${tempoScale}`;
}

export function cleanSongTitle(fileName) {
  return (fileName || 'Untitled Track')
    .replace(/\.[^/.]+$/, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ==================== SETTINGS ==================== */
export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(partial) {
  const next = { ...loadSettings(), ...partial };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // Ignore private-mode storage quota errors
  }
  return next;
}

/* ==================== SONG + AUDIO + CHART CRUD ==================== */
export async function saveSongBundle({ songMeta, audioBlob, chart, difficulty, tempoScale }) {
  const db = await openDB();
  const tx = db.transaction(['songs', 'audio', 'charts'], 'readwrite');
  const now = Date.now();

  const existing = await reqPromise(tx.objectStore('songs').get(songMeta.id));
  const mergedMeta = {
    id: songMeta.id,
    title: songMeta.title,
    fileName: songMeta.fileName || existing?.fileName || '',
    fileSize: songMeta.fileSize || existing?.fileSize || 0,
    duration: songMeta.duration || existing?.duration || 0,
    bpm: songMeta.bpm || existing?.bpm || 120,
    tps: songMeta.tps || existing?.tps || 4.0,
    noteCount: songMeta.noteCount || existing?.noteCount || 0,
    bestScore: existing?.bestScore || 0,
    bestStars: existing?.bestStars || 0,
    bestCrowns: existing?.bestCrowns || 0,
    bestAccuracy: existing?.bestAccuracy || 0,
    bestCombo: existing?.bestCombo || 0,
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };

  tx.objectStore('songs').put(mergedMeta);

  if (audioBlob) {
    tx.objectStore('audio').put({
      id: songMeta.id,
      blob: audioBlob,
      type: audioBlob.type || 'audio/mpeg'
    });
  }

  if (chart) {
    const chartKey = makeChartKey(songMeta.id, difficulty, tempoScale);
    tx.objectStore('charts').put({
      chartKey,
      songId: songMeta.id,
      difficulty,
      tempoScale,
      chart,
      savedAt: now
    });
  }

  await txPromise(tx);
  return mergedMeta;
}

export async function getSongMeta(songId) {
  const db = await openDB();
  const tx = db.transaction('songs', 'readonly');
  return reqPromise(tx.objectStore('songs').get(songId));
}

export async function getSongAudioBlob(songId) {
  const db = await openDB();
  const tx = db.transaction('audio', 'readonly');
  const rec = await reqPromise(tx.objectStore('audio').get(songId));
  return rec ? rec.blob : null;
}

export async function getCachedChart(songId, difficulty, tempoScale) {
  const db = await openDB();
  const tx = db.transaction('charts', 'readonly');
  const key = makeChartKey(songId, difficulty, tempoScale);
  const rec = await reqPromise(tx.objectStore('charts').get(key));
  return rec ? rec.chart : null;
}

export async function listSongs() {
  const db = await openDB();
  const tx = db.transaction('songs', 'readonly');
  const all = await reqPromise(tx.objectStore('songs').getAll());
  return (all || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export async function recordSongResult(songId, { score, stars, crowns, accuracy, maxCombo }) {
  const db = await openDB();
  const tx = db.transaction('songs', 'readwrite');
  const store = tx.objectStore('songs');
  const song = await reqPromise(store.get(songId));
  if (!song) return null;

  song.bestScore = Math.max(song.bestScore || 0, score || 0);
  song.bestStars = Math.max(song.bestStars || 0, stars || 0);
  song.bestCrowns = Math.max(song.bestCrowns || 0, crowns || 0);
  song.bestAccuracy = Math.max(song.bestAccuracy || 0, accuracy || 0);
  song.bestCombo = Math.max(song.bestCombo || 0, maxCombo || 0);
  song.updatedAt = Date.now();

  store.put(song);
  await txPromise(tx);
  return song;
}

export async function deleteSong(songId) {
  const db = await openDB();
  const tx = db.transaction(['songs', 'audio', 'charts'], 'readwrite');
  tx.objectStore('songs').delete(songId);
  tx.objectStore('audio').delete(songId);

  const chartStore = tx.objectStore('charts');
  const idx = chartStore.index('songId');
  const chartKeys = await reqPromise(idx.getAllKeys(songId));
  for (const key of chartKeys) {
    chartStore.delete(key);
  }

  await txPromise(tx);
}
