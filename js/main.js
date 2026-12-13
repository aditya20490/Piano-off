/**
 * Magic Tiles Studio — Application Entry & UI Orchestrator
 *
 * Connects:
 *  - Local File Picker & Offline IndexedDB Library (storage.js)
 *  - 7-Stage Offline Mastering Web Worker (analyzer/worker.js + main-thread fallback)
 *  - Zero-Drift Audio Conductor & Interactive 1 kHz Latency Calibration (audio-conductor.js)
 *  - Pixel-Accurate Magic Tiles 3 Renderer & Gameplay Loop (renderer.js, game.js)
 *  - Offline PWA Service Worker registration (sw.js)
 */

import {
  computeSongFingerprint,
  cleanSongTitle,
  loadSettings,
  saveSettings,
  saveSongBundle,
  getSongAudioBlob,
  getCachedChart,
  listSongs,
  recordSongResult,
  deleteSong
} from './storage.js';
import { AudioConductor } from './engine/audio-conductor.js';
import { MagicTilesRenderer } from './engine/renderer.js';
import { MagicTilesGame } from './engine/game.js';

/* ==================== DOM REFERENCES ==================== */
const screens = {
  home: document.getElementById('screen-home'),
  mastering: document.getElementById('screen-mastering'),
  game: document.getElementById('screen-game')
};

const els = {
  // Home
  btnOpenCalibrate: document.getElementById('btn-open-calibrate'),
  homeOffsetBadge: document.getElementById('home-offset-badge'),
  audioFileInput: document.getElementById('audio-file-input'),
  btnPickSong: document.getElementById('btn-pick-song'),
  diffPills: document.querySelectorAll('.diff-pill'),
  modePills: document.querySelectorAll('.mode-pill'),
  tempoPills: document.querySelectorAll('.tempo-pill'),
  chkStemDuck: document.getElementById('chk-stem-duck'),
  chkParticles: document.getElementById('chk-particles'),
  libraryCount: document.getElementById('library-count'),
  songLibraryList: document.getElementById('song-library-list'),

  // Mastering
  masterSongTitle: document.getElementById('master-song-title'),
  masterProgressFill: document.getElementById('master-progress-fill'),
  masterStageLabel: document.getElementById('master-stage-label'),
  masterProgressPct: document.getElementById('master-progress-pct'),
  masterStagesList: document.getElementById('master-stages-list'),
  btnCancelMaster: document.getElementById('btn-cancel-master'),

  // Game
  gameCanvas: document.getElementById('game-canvas'),
  btnPause: document.getElementById('btn-pause'),
  tapToStartOverlay: document.getElementById('tap-to-start-overlay'),
  startDiffBadge: document.getElementById('start-diff-badge'),
  startSongTitle: document.getElementById('start-song-title'),
  startSongStats: document.getElementById('start-song-stats'),

  // Pause Modal
  modalPause: document.getElementById('modal-pause'),
  btnOffsetMinus: document.getElementById('btn-offset-minus'),
  pauseOffsetVal: document.getElementById('pause-offset-val'),
  btnOffsetPlus: document.getElementById('btn-offset-plus'),
  btnResume: document.getElementById('btn-resume'),
  btnRestartPause: document.getElementById('btn-restart-pause'),
  btnQuitPause: document.getElementById('btn-quit-pause'),

  // Results Modal
  modalResults: document.getElementById('modal-results'),
  resTitle: document.getElementById('res-title'),
  resBadges: document.getElementById('res-badges'),
  resScore: document.getElementById('res-score'),
  resAccuracy: document.getElementById('res-accuracy'),
  resMaxCombo: document.getElementById('res-max-combo'),
  resPerfect: document.getElementById('res-perfect'),
  resGreat: document.getElementById('res-great'),
  resCool: document.getElementById('res-cool'),
  resMiss: document.getElementById('res-miss'),
  resChartMeta: document.getElementById('res-chart-meta'),
  btnRetry: document.getElementById('btn-retry'),
  btnBackHome: document.getElementById('btn-back-home'),

  // Calibration Modal
  modalCalibrate: document.getElementById('modal-calibrate'),
  calHwLatency: document.getElementById('cal-hw-latency'),
  calValue: document.getElementById('cal-value'),
  calSlider: document.getElementById('cal-slider'),
  btnCalStart: document.getElementById('btn-cal-start'),
  btnCalTap: document.getElementById('btn-cal-tap'),
  calTapStatus: document.getElementById('cal-tap-status'),
  btnCalClose: document.getElementById('btn-cal-close')
};

/* ==================== CORE INSTANCES & STATE ==================== */
let settings = loadSettings();
const conductor = new AudioConductor();
const renderer = new MagicTilesRenderer(els.gameCanvas);
const game = new MagicTilesGame({
  canvas: els.gameCanvas,
  conductor,
  renderer,
  onGameOver: (res) => handleSessionFinished(res),
  onStageClear: (res) => handleSessionFinished(res)
});

let activeSession = null; // { songId, title, chart }
let activeWorker = null;
let activeJobId = 0;

// Metronome calibration state
let calRunning = false;
let calTimerId = null;
let calBeepTimes = [];
let calOffsets = [];

/* ==================== INITIALIZATION ==================== */
function init() {
  applySettingsToUI();
  applySettingsToEngines();
  bindUIEvents();
  refreshLibrary();
  registerServiceWorker();

  window.addEventListener('resize', () => renderer.resize());
  window.addEventListener('orientationchange', () => setTimeout(() => renderer.resize(), 180));

  // Auto-pause if user switches apps or locks phone mid-song
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && game.running && !game.paused && !game.failState) {
      openPauseModal();
    }
  });
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Safe to ignore in local file previews
    });
  }
}

function showScreen(name) {
  Object.entries(screens).forEach(([key, el]) => {
    el.classList.toggle('active', key === name);
  });
  if (name === 'game') {
    renderer.resize();
  }
}

function applySettingsToUI() {
  els.diffPills.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.diff === settings.difficulty);
  });
  els.modePills.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === settings.mode);
  });
  els.tempoPills.forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.tempo) === Number(settings.tempoScale));
  });
  els.chkStemDuck.checked = Boolean(settings.stemDuck);
  els.chkParticles.checked = Boolean(settings.particles);

  const offsetText = `${settings.manualOffsetMs > 0 ? '+' : ''}${settings.manualOffsetMs}ms`;
  els.homeOffsetBadge.textContent = offsetText;
  els.pauseOffsetVal.textContent = `${settings.manualOffsetMs > 0 ? '+' : ''}${settings.manualOffsetMs} ms`;
  els.calValue.textContent = `${settings.manualOffsetMs > 0 ? '+' : ''}${settings.manualOffsetMs} ms`;
  els.calSlider.value = String(settings.manualOffsetMs);
}

function applySettingsToEngines() {
  conductor.setManualOffsetMs(settings.manualOffsetMs);
  conductor.setStemDuckEnabled(settings.stemDuck);
  renderer.setParticlesEnabled(settings.particles);
}

/* ==================== UI EVENT BINDINGS ==================== */
function bindUIEvents() {
  // File picker
  els.btnPickSong.addEventListener('click', () => {
    els.audioFileInput.value = '';
    els.audioFileInput.click();
  });

  els.audioFileInput.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    await handlePickedAudioFile(file);
  });

  // Difficulty / Mode / Tempo pills
  els.diffPills.forEach((btn) => {
    btn.addEventListener('click', () => {
      settings = saveSettings({ difficulty: btn.dataset.diff });
      applySettingsToUI();
    });
  });

  els.modePills.forEach((btn) => {
    btn.addEventListener('click', () => {
      settings = saveSettings({ mode: btn.dataset.mode });
      applySettingsToUI();
    });
  });

  els.tempoPills.forEach((btn) => {
    btn.addEventListener('click', () => {
      settings = saveSettings({ tempoScale: Number(btn.dataset.tempo) });
      applySettingsToUI();
    });
  });

  els.chkStemDuck.addEventListener('change', () => {
    settings = saveSettings({ stemDuck: els.chkStemDuck.checked });
    applySettingsToEngines();
  });

  els.chkParticles.addEventListener('change', () => {
    settings = saveSettings({ particles: els.chkParticles.checked });
    applySettingsToEngines();
  });

  // Mastering Cancel
  els.btnCancelMaster.addEventListener('click', () => {
    cancelActiveWorker();
    showScreen('home');
  });

  // Tap-to-Start Curtain (unlocks mobile Web Audio in direct user gesture)
  els.tapToStartOverlay.addEventListener('click', async () => {
    if (!activeSession) return;
    els.tapToStartOverlay.classList.add('hidden');
    await conductor.ensureContext();
    await game.start();
  });

  // Pause & Offset Stepper
  els.btnPause.addEventListener('click', () => {
    if (!game.running || game.failState || game.ended) return;
    openPauseModal();
  });

  els.btnOffsetMinus.addEventListener('click', () => adjustOffset(-10));
  els.btnOffsetPlus.addEventListener('click', () => adjustOffset(10));

  els.btnResume.addEventListener('click', async () => {
    els.modalPause.classList.add('hidden');
    await game.resume();
  });

  els.btnRestartPause.addEventListener('click', () => {
    els.modalPause.classList.add('hidden');
    restartActiveSession();
  });

  els.btnQuitPause.addEventListener('click', () => {
    els.modalPause.classList.add('hidden');
    game.stop();
    showScreen('home');
    refreshLibrary();
  });

  // Results Modal
  els.btnRetry.addEventListener('click', () => {
    els.modalResults.classList.add('hidden');
    restartActiveSession();
  });

  els.btnBackHome.addEventListener('click', () => {
    els.modalResults.classList.add('hidden');
    game.stop();
    showScreen('home');
    refreshLibrary();
  });

  // Calibration Modal
  els.btnOpenCalibrate.addEventListener('click', async () => {
    await conductor.ensureContext();
    els.calHwLatency.textContent = `${conductor.getHardwareLatencyMs()} ms`;
    applySettingsToUI();
    els.modalCalibrate.classList.remove('hidden');
  });

  els.calSlider.addEventListener('input', () => {
    const val = Number(els.calSlider.value);
    settings = saveSettings({ manualOffsetMs: val });
    applySettingsToUI();
    applySettingsToEngines();
  });

  els.btnCalStart.addEventListener('click', () => startCalibrationMetronome());
  els.btnCalTap.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    recordCalibrationTap();
  });

  els.btnCalClose.addEventListener('click', () => {
    stopCalibrationMetronome();
    els.modalCalibrate.classList.add('hidden');
  });
}

function adjustOffset(deltaMs) {
  const next = Math.max(-250, Math.min(250, settings.manualOffsetMs + deltaMs));
  settings = saveSettings({ manualOffsetMs: next });
  applySettingsToUI();
  applySettingsToEngines();
}

function openPauseModal() {
  game.pause();
  applySettingsToUI();
  els.modalPause.classList.remove('hidden');
}

/* ==================== LIBRARY RENDERING ==================== */
async function refreshLibrary() {
  const songs = await listSongs();
  els.libraryCount.textContent = String(songs.length);

  if (songs.length === 0) {
    els.songLibraryList.innerHTML = `
      <div class="empty-library">
        <p>No songs mastered yet.</p>
        <span>Tap <strong>LOAD LOCAL SONG</strong> above to build your first beatmap.</span>
      </div>
    `;
    return;
  }

  els.songLibraryList.innerHTML = '';
  for (const song of songs) {
    const item = document.createElement('div');
    item.className = 'song-item';

    const starsStr = '★'.repeat(song.bestStars || 0) + '☆'.repeat(Math.max(0, 3 - (song.bestStars || 0)));
    const crownsStr = song.bestCrowns ? ' ' + '👑'.repeat(song.bestCrowns) : '';
    const durStr = formatDuration(song.duration || 0);

    item.innerHTML = `
      <div class="song-item-main">
        <h3 class="song-title">${escapeHtml(song.title)}</h3>
        <div class="song-meta">
          <span>${Math.round(song.bpm || 120)} BPM</span>
          <span>•</span>
          <span>${durStr}</span>
          <span>•</span>
          <span>${song.noteCount || 0} tiles</span>
        </div>
        <div class="song-badges">
          <span style="color:#ffd847">${starsStr}${crownsStr}</span>
          ${song.bestScore ? `<span class="song-score-tag">BEST ${song.bestScore}</span>` : ''}
        </div>
      </div>
      <div class="song-actions">
        <button class="btn-play-song">PLAY</button>
        <button class="btn-del-song" title="Delete Song">×</button>
      </div>
    `;

    const playTrigger = () => launchSavedSong(song);
    item.querySelector('.song-item-main').addEventListener('click', playTrigger);
    item.querySelector('.btn-play-song').addEventListener('click', playTrigger);
    item.querySelector('.btn-del-song').addEventListener('click', async (e) => {
      e.stopPropagation();
      await deleteSong(song.id);
      refreshLibrary();
    });

    els.songLibraryList.appendChild(item);
  }
}

/* ==================== SONG LOADING & 7-STAGE MASTERING ==================== */
async function handlePickedAudioFile(file) {
  const title = cleanSongTitle(file.name);
  const songId = await computeSongFingerprint(file);
  const { difficulty, tempoScale } = settings;

  // Check if this exact (song, difficulty, tempoScale) is already mastered in IndexedDB
  const cachedChart = await getCachedChart(songId, difficulty, tempoScale);
  if (cachedChart) {
    await decodeAndLaunch({ songId, title, audioBlob: file, chart: cachedChart });
    return;
  }

  // Otherwise run the full 7-stage offline mastering pipeline
  await runMasteringFlow({
    songId,
    title,
    fileName: file.name,
    fileSize: file.size,
    audioBlob: file,
    difficulty,
    tempoScale
  });
}

async function launchSavedSong(songMeta) {
  const audioBlob = await getSongAudioBlob(songMeta.id);
  if (!audioBlob) {
    alert('Audio file missing from local cache. Please pick the song again.');
    return;
  }

  const { difficulty, tempoScale } = settings;
  const cachedChart = await getCachedChart(songMeta.id, difficulty, tempoScale);
  if (cachedChart) {
    await decodeAndLaunch({
      songId: songMeta.id,
      title: songMeta.title,
      audioBlob,
      chart: cachedChart
    });
    return;
  }

  // Player changed Difficulty or Tempo Grid -> re-master automatically from cached audio Blob
  await runMasteringFlow({
    songId: songMeta.id,
    title: songMeta.title,
    fileName: songMeta.fileName,
    fileSize: songMeta.fileSize,
    audioBlob,
    difficulty,
    tempoScale
  });
}

async function runMasteringFlow({ songId, title, fileName, fileSize, audioBlob, difficulty, tempoScale }) {
  cancelActiveWorker();
  resetMasteringUI(title);
  showScreen('mastering');

  try {
    updateMasteringUI(1, 1, 'Decoding local audio file...');
    const audioBuffer = await conductor.decodeAudioBlob(audioBlob);

    const leftCopy = new Float32Array(audioBuffer.getChannelData(0));
    const rightCopy = audioBuffer.numberOfChannels > 1
      ? new Float32Array(audioBuffer.getChannelData(1))
      : null;

    const chart = await executeMasteringWorker({
      left: leftCopy,
      right: rightCopy,
      sampleRate: audioBuffer.sampleRate,
      difficulty,
      tempoScale
    });

    if (!chart) return; // Cancelled by user

    await saveSongBundle({
      songMeta: {
        id: songId,
        title,
        fileName,
        fileSize,
        duration: audioBuffer.duration,
        bpm: chart.bpm,
        tps: chart.tps,
        noteCount: chart.tiles.length
      },
      audioBlob,
      chart,
      difficulty,
      tempoScale
    });

    refreshLibrary();
    conductor.loadBuffer(audioBuffer);
    enterGameScreen({ songId, title, chart });
  } catch (err) {
    console.error('Mastering failed:', err);
    alert(`Could not process this audio file: ${err && err.message ? err.message : err}`);
    showScreen('home');
  }
}

function executeMasteringWorker({ left, right, sampleRate, difficulty, tempoScale }) {
  return new Promise((resolve, reject) => {
    const jobId = ++activeJobId;

    const runFallbackOnMainThread = async () => {
      try {
        const mod = await import('./analyzer/chart-master.js');
        const chart = mod.masterSongChart({
          left,
          right,
          sampleRate,
          difficulty,
          tempoScale,
          onProgress: (stage, pct, message) => updateMasteringUI(stage, pct, message)
        });
        resolve(chart);
      } catch (fallbackErr) {
        reject(fallbackErr);
      }
    };

    try {
      const worker = new Worker(new URL('./analyzer/worker.js', import.meta.url), { type: 'module' });
      activeWorker = worker;

      worker.onmessage = (event) => {
        const msg = event.data;
        if (!msg || msg.jobId !== jobId) return;

        if (msg.type === 'progress') {
          updateMasteringUI(msg.stage, msg.pct, msg.message);
        } else if (msg.type === 'done') {
          worker.terminate();
          if (activeWorker === worker) activeWorker = null;
          resolve(msg.chart);
        } else if (msg.type === 'error') {
          worker.terminate();
          if (activeWorker === worker) activeWorker = null;
          reject(new Error(msg.error || 'Worker analysis error'));
        }
      };

      worker.onerror = () => {
        worker.terminate();
        if (activeWorker === worker) activeWorker = null;
        runFallbackOnMainThread();
      };

      const transferables = [left.buffer];
      if (right) transferables.push(right.buffer);

      worker.postMessage(
        { type: 'analyze', jobId, left, right, sampleRate, difficulty, tempoScale },
        transferables
      );
    } catch {
      runFallbackOnMainThread();
    }
  });
}

function cancelActiveWorker() {
  activeJobId++;
  if (activeWorker) {
    try {
      activeWorker.terminate();
    } catch {
      // Ignore
    }
    activeWorker = null;
  }
}

function resetMasteringUI(title) {
  els.masterSongTitle.textContent = title;
  els.masterProgressFill.style.width = '0%';
  els.masterProgressPct.textContent = '0%';
  els.masterStageLabel.textContent = 'Preparing audio stream...';
  const items = els.masterStagesList.querySelectorAll('li');
  items.forEach((li) => li.classList.remove('stage-active', 'stage-done'));
}

function updateMasteringUI(stage, pct, message) {
  els.masterProgressFill.style.width = `${pct}%`;
  els.masterProgressPct.textContent = `${pct}%`;
  if (message) els.masterStageLabel.textContent = message;

  const items = els.masterStagesList.querySelectorAll('li');
  items.forEach((li) => {
    const num = Number(li.dataset.stage);
    li.classList.toggle('stage-done', num < stage || pct >= 100);
    li.classList.toggle('stage-active', num === stage && pct < 100);
  });
}

/* ==================== GAME SCREEN & RESULTS ==================== */
async function decodeAndLaunch({ songId, title, audioBlob, chart }) {
  try {
    resetMasteringUI(title);
    showScreen('mastering');
    updateMasteringUI(7, 85, 'Loading cached mastered chart...');
    const audioBuffer = await conductor.decodeAudioBlob(audioBlob);
    conductor.loadBuffer(audioBuffer);
    enterGameScreen({ songId, title, chart });
  } catch (err) {
    console.error('Decode failed:', err);
    alert('Failed to decode audio file.');
    showScreen('home');
  }
}

function enterGameScreen({ songId, title, chart }) {
  activeSession = { songId, title, chart };
  showScreen('game');

  const diffLabel = (chart.difficulty || settings.difficulty).toUpperCase();
  const modeLabel = settings.mode === 'classic' ? 'CLASSIC PT2' : 'MAGIC TILES';
  els.startDiffBadge.textContent = `${diffLabel} • ${modeLabel}`;
  els.startSongTitle.textContent = title;
  els.startSongStats.textContent =
    `${Math.round(chart.bpm)} BPM • ${chart.tps} TPS • ${chart.tiles.length} Tiles`;

  els.modalPause.classList.add('hidden');
  els.modalResults.classList.add('hidden');
  els.tapToStartOverlay.classList.remove('hidden');

  game.prepare(chart, settings.mode);
}

function restartActiveSession() {
  if (!activeSession) return;
  game.prepare(activeSession.chart, settings.mode);
  els.tapToStartOverlay.classList.remove('hidden');
}

async function handleSessionFinished(result) {
  els.resTitle.textContent = result.cleared ? 'STAGE CLEAR!' : 'TRY AGAIN';

  // Render earned Stars & Crowns
  const starsHtml = '★'.repeat(result.stars) + '<span style="opacity:0.25">' + '★'.repeat(3 - result.stars) + '</span>';
  const crownsHtml = result.crowns > 0 ? '&nbsp;' + '👑'.repeat(result.crowns) : '';
  els.resBadges.innerHTML = `<span style="color:#ffd847">${starsHtml}${crownsHtml}</span>`;

  els.resScore.textContent = String(result.score);
  els.resAccuracy.textContent = `${result.accuracy}%`;
  els.resMaxCombo.textContent = String(result.maxCombo);
  els.resPerfect.textContent = String(result.counts.perfect);
  els.resGreat.textContent = String(result.counts.great);
  els.resCool.textContent = String(result.counts.cool);
  els.resMiss.textContent = String(result.counts.miss);

  const qa = result.chart && result.chart.qaReport ? result.chart.qaReport : null;
  if (qa) {
    els.resChartMeta.textContent =
      `${result.chart.bpm} BPM • Avg ${qa.avgTps} TPS (Peak ${qa.peakTps}) • Phase Lock ${qa.globalPhaseOffsetMs >= 0 ? '+' : ''}${qa.globalPhaseOffsetMs}ms`;
  } else {
    els.resChartMeta.textContent = '';
  }

  if (activeSession) {
    await recordSongResult(activeSession.songId, {
      score: result.score,
      stars: result.stars,
      crowns: result.crowns,
      accuracy: result.accuracy,
      maxCombo: result.maxCombo
    });
  }

  els.modalResults.classList.remove('hidden');
}

/* ==================== 1 kHz AUDIO LATENCY CALIBRATION ==================== */
async function startCalibrationMetronome() {
  stopCalibrationMetronome();
  await conductor.ensureContext();
  els.calHwLatency.textContent = `${conductor.getHardwareLatencyMs()} ms`;

  calRunning = true;
  calBeepTimes = [];
  calOffsets = [];

  els.btnCalStart.classList.add('hidden');
  els.btnCalTap.classList.remove('hidden');
  els.calTapStatus.textContent = 'Listen to 2 clicks, then tap on the beep (0 / 8)';

  const ctx = conductor.ctx;
  const intervalSec = 0.6; // 100 BPM crisp metronome
  let nextBeatTime = ctx.currentTime + 0.25;

  const schedule = () => {
    if (!calRunning) return;
    while (nextBeatTime < ctx.currentTime + 0.35) {
      conductor.playCalibrationBeep(nextBeatTime);
      calBeepTimes.push(nextBeatTime);
      if (calBeepTimes.length > 24) calBeepTimes.shift();
      nextBeatTime += intervalSec;
    }
    calTimerId = setTimeout(schedule, 60);
  };
  schedule();
}

function recordCalibrationTap() {
  if (!calRunning || !conductor.ctx || calBeepTimes.length === 0) return;
  const tapCtxTime = conductor.ctx.currentTime;

  // Find nearest scheduled beep timestamp
  let nearestErrSec = Infinity;
  for (const bt of calBeepTimes) {
    const err = tapCtxTime - bt;
    if (Math.abs(err) < Math.abs(nearestErrSec)) {
      nearestErrSec = err;
    }
  }

  // Reject wild accidental taps (> 260ms away)
  if (Math.abs(nearestErrSec) > 0.26) return;

  // Subtract already-compensated hardware latency so manual offset captures remaining delay (e.g. Bluetooth)
  const residualMs = Math.round((nearestErrSec - conductor.getHardwareLatencySec()) * 1000);
  calOffsets.push(residualMs);

  const count = calOffsets.length;
  els.calTapStatus.textContent = `Captured ${count} / 8 beats...`;

  if (count >= 8) {
    // Outlier rejection (±2σ) & median offset calculation
    const mean = calOffsets.reduce((a, b) => a + b, 0) / count;
    const variance = calOffsets.reduce((a, b) => a + (b - mean) ** 2, 0) / count;
    const std = Math.sqrt(variance) || 1;
    const filtered = calOffsets.filter((v) => Math.abs(v - mean) <= std * 2).sort((a, b) => a - b);
    const median = filtered.length > 0 ? filtered[filtered.length >> 1] : Math.round(mean);
    const snapped = Math.max(-250, Math.min(250, Math.round(median / 5) * 5));

    stopCalibrationMetronome();
    settings = saveSettings({ manualOffsetMs: snapped });
    applySettingsToUI();
    applySettingsToEngines();
    els.calTapStatus.textContent = `Calibrated! Applied ${snapped > 0 ? '+' : ''}${snapped} ms offset.`;
  }
}

function stopCalibrationMetronome() {
  calRunning = false;
  if (calTimerId) {
    clearTimeout(calTimerId);
    calTimerId = null;
  }
  els.btnCalTap.classList.add('hidden');
  els.btnCalStart.classList.remove('hidden');
}

/* ==================== HELPERS ==================== */
function formatDuration(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

init();
