# Magic Tiles Studio — Offline Audio-to-Tiles Rhythm Engine

Zero-dependency, 100% offline **Magic Tiles 3 / Piano Tiles** game engine built with pure HTML5 Canvas 2D, Web Audio API, Web Workers, ES6 Modules, and IndexedDB. It takes any local audio file (`.mp3`, `.flac`, `.wav`, `.m4a`, `.ogg`, `.aac`, `.opus`), analyzes it offline on-device, and generates a synchronized 4-lane beatmap with constant-velocity scrolling, 3-Star → Endless → 3-Crown speed progression, and a freeze-on-tile Continue/Revive flow.

This document is written as an **AI- & integration-ready architectural spec** so you can embed the game as a mini-game inside a host app (such as an offline music player like **Music Plus**) without scanning every source file.

---

## 1. Repository File Map

| File | Role | Key Exports / Entry Points |
| :--- | :--- | :--- |
| `index.html` | Standalone UI shell (Home, 7-Stage Mastering screen, Game canvas, Pause / Results / Calibration modals) | Loads `./css/styles.css` and `./js/main.js` |
| `css/styles.css` | Mobile-first portrait UI styling (`max-width: 540px`, safe-area insets, zero-scroll game surface) | Styling for `#app`, `.screen`, `.modal`, `.btn-continue` |
| `js/main.js` | Standalone app orchestrator (file picker, library UI, worker runner, modals, 1 kHz metronome calibration) | Self-initializing (`init()`). Replace or bypass this when embedding headless |
| `js/storage.js` | Offline IndexedDB (`MagicTilesStudioDB`) + LocalStorage (`mts_settings_v1`) persistence | `computeSongFingerprint`, `makeChartKey`, `saveSongBundle`, `getCachedChart`, `getSongAudioBlob`, `listSongs`, `recordSongResult`, `deleteSong`, `loadSettings`, `saveSettings` |
| `js/analyzer/dsp-core.js` | Pure-JS DSP primitives: downsampling (22,050 Hz), Radix-2 FFT, 96-band log STFT, Mid-Side center isolation, HPSS median filtering, SuperFlux onsets, 12-bin chroma, FFT-YIN pitch tracker | `TARGET_SR`, `prepareAudioStreams`, `extractSpectralFeatures`, `extractPitchContour` |
| `js/analyzer/chart-master.js` | **7-Stage Offline Mastering Engine** (BPM/phase lock → sections/motifs → vocal/rap/melody/drum salience → zero-gap geometry → Viterbi 4-lane choreography → QA/anti-stack repair) | `masterSongChart({ left, right, sampleRate, difficulty, tempoScale, onProgress })` |
| `js/analyzer/worker.js` | ES Module Web Worker wrapper for `masterSongChart()` | Accepts `{ type: 'analyze', jobId, left, right, sampleRate, difficulty, tempoScale }`; posts `progress` / `done` / `error` |
| `js/engine/audio-conductor.js` | Zero-drift hardware DSP clock (`AudioContext.currentTime`) with anchored live `playbackRate` ramps, auto hardware latency compensation, manual sync offset, fail thud, and speed-up chimes | `class AudioConductor` |
| `js/engine/renderer.js` | 60/120fps Canvas 2D Magic Tiles 3 renderer (2-phase gradient + glass diamonds / chorus music notes, constant-velocity projection, Normal/Double/Long tiles, HUD, Endless banners, Continue spotlight) | `class MagicTilesRenderer` |
| `js/engine/game.js` | Core gameplay loop, multi-touch + keyboard (`D/F/J/K`) input, scoring, 3-Star → Endless → 3-Crown progression, runtime anti-stack sanitizer, fail rollback, Continue/Revive state machine | `class MagicTilesGame` |
| `manifest.json` / `icon.svg` / `sw.js` | Standalone PWA install & offline cache (`magic-tiles-studio-v6`). **Not needed when bundled inside a native APK/WebView** | — |

---

## 2. How to Embed Into a Host App (e.g., Music Plus)

You can integrate this engine in two ways depending on how the host app is built.

### Option A: Headless / Direct Module Integration (Recommended for Music Plus)
Reuse **only** the 4 core engine modules (`js/analyzer/*`, `js/engine/*`, and optionally `js/storage.js`) inside your existing WebView/HTML UI so the user never sees the standalone Home screen or file picker.

```js
import { AudioConductor } from './js/engine/audio-conductor.js';
import { MagicTilesRenderer } from './js/engine/renderer.js';
import { MagicTilesGame } from './js/engine/game.js';
import { masterSongChart } from './js/analyzer/chart-master.js'; // or run via js/analyzer/worker.js

// 1. Setup once (canvas must live inside a sized container with touch-action: none)
const conductor = new AudioConductor();
const renderer = new MagicTilesRenderer(canvasElement);
const game = new MagicTilesGame({
  canvas: canvasElement,
  conductor,
  renderer,
  onGameOver: (result) => showHostResultsModal(result),
  onStageClear: (result) => showHostResultsModal(result)
});

// 2. Feed an audio Blob / File / ArrayBuffer from the host player's currently playing track
async function launchTrackInMiniGame(audioBlob, { songId, difficulty = 'hard', tempoScale = 1, mode = 'rhythm' }) {
  // MUST be called inside or after a user tap gesture on mobile WebView
  const audioBuffer = await conductor.decodeAudioBlob(audioBlob);

  // Check your host DB/IndexedDB cache first using key `${songId}::${difficulty}::${tempoScale}`
  let chart = await loadChartFromHostCache(songId, difficulty, tempoScale);
  if (!chart) {
    const left = new Float32Array(audioBuffer.getChannelData(0));
    const right = audioBuffer.numberOfChannels > 1
      ? new Float32Array(audioBuffer.getChannelData(1))
      : null;

    // Prefer running in Worker(new URL('./js/analyzer/worker.js', import.meta.url), { type: 'module' })
    // Fall back to direct masterSongChart() if WebView restricts module workers
    chart = masterSongChart({
      left,
      right,
      sampleRate: audioBuffer.sampleRate,
      difficulty,
      tempoScale,
      onProgress: (stage, pct, msg) => updateHostLoadingBar(stage, pct, msg)
    });
    await saveChartToHostCache(songId, difficulty, tempoScale, chart);
  }

  conductor.loadBuffer(audioBuffer);
  renderer.resize();
  game.prepare(chart, mode);
  await game.start();
}

// 3. Continue / Revive button handler
async function onHostContinueClick() {
  await conductor.ensureContext();
  game.prepareContinue(); // Freezes on lowest unhit tile; resumes automatically when tapped
}

// 4. Cleanup when closing the mini-game view (prevents memory leaks & dangling listeners)
function closeMiniGame() {
  game.destroy();
}
```

### Option B: Embedded View / Iframe Bridge
Keep all files in a subfolder (e.g., `assets/piano-tiles/`), open `index.html` inside a WebView or `<iframe>`, and pass track data from the host app via `window.postMessage` or a global Android `@JavascriptInterface` hook that calls into `main.js`'s `runMasteringFlow()` / `decodeAndLaunch()`.

### Critical Integration Notes for Android WebView / Music Players
1. **Do NOT duplicate audio files in IndexedDB:** `js/storage.js` stores full audio `Blob`s in the `audio` store because the standalone web app cannot re-read local files across reloads. When embedded in a music player that already has file paths/URIs on disk, **cache only the lightweight `chart` JSON (~30–120 KB)** and pass `audioBlob` directly from the host player.
2. **Pause the host app's audio player** before calling `game.start()` or `game.prepareContinue()`, and resume/release audio focus on `game.stop()` / `game.destroy()`.
3. **WebView Module Worker & ES Module Origin:** Serve assets via `WebViewAssetLoader` (`https://appassets.androidplatform.net/...`) or local HTTP rather than `file://`, because `file://` blocks ES module imports and `new Worker(..., { type: 'module' })`. (`main.js` already includes a main-thread fallback if worker construction fails.)
4. **Skip `sw.js` inside APKs:** Service Workers are unnecessary for bundled local APK assets and can cache stale versions during development.
5. **User Gesture Audio Unlock:** Mobile browsers/WebViews start `AudioContext` suspended. Always call `await conductor.ensureContext()` inside a real `click`/`pointerdown` handler before `game.start()` or `game.prepareContinue()`.
6. **Container CSS Requirements:** The canvas parent must have explicit width/height and `touch-action: none; user-select: none; overflow: hidden;` so mobile multi-touch does not trigger page scrolling or zoom. Call `renderer.resize()` whenever the container opens or rotates.

---

## 3. Core Module API Reference

### `masterSongChart(options)` (`js/analyzer/chart-master.js`)
* **Input:** `{ left: Float32Array, right: Float32Array | null, sampleRate: number, difficulty?: 'normal'|'hard'|'expert', tempoScale?: 0.5|1|2, onProgress?: (stage: 1..7, pct: 0..100, message: string) => void }`
* **Output (`Chart` object, `version: 4`):**
```json
{
  "version": 4,
  "duration": 241.32,
  "bpm": 127.02,
  "rawBpm": 127.0,
  "baseBeats": 0.5,
  "tps": 4.23,
  "difficulty": "hard",
  "tempoScale": 1,
  "firstBeatTime": 0.142,
  "beats": [0.142, 0.614],
  "downbeats": [0.142, 2.031],
  "sections": [
    { "id": 0, "label": "verse", "startTime": 0.14, "endTime": 15.2, "startBeat": 0, "endBeat": 32, "energy": 0.42, "phase": 0, "motifGroup": 0 }
  ],
  "starCheckpoints": [79.6, 159.2, 231.6],
  "tiles": [
    {
      "id": 1,
      "lane": 2,
      "type": "normal",
      "groupId": null,
      "time": 0.614,
      "endTime": 0.850,
      "duration": 0.236,
      "startBeat": 1.0,
      "endBeat": 1.5,
      "lengthUnits": 1.0,
      "source": "vocal",
      "midi": 64,
      "sectionPhase": 0,
      "attachedPrev": false
    }
  ],
  "qaReport": {
    "globalPhaseOffsetMs": 0,
    "repairedCollisions": 0,
    "repairedSameLane": 0,
    "repairedDoubles": 0,
    "repairedMonotony": 0,
    "avgTps": 3.1,
    "peakTps": 5.5,
    "totalNotes": 747,
    "longNotes": 84,
    "doublePairs": 22,
    "globalRapScore": 0.31
  }
}
```
* **Tile `type` values:** `'normal'` | `'long'` | `'double'` (paired tiles share a numeric `groupId`, strictly in lanes `0 & 2` or `1 & 3`).
* **Section `phase` values:** `0` = Blue/Violet gradient + drifting glass diamonds (Intro/Verse/Bridge); `1` = Pink/Magenta gradient + floating musical notes (Chorus/Drop, and all Endless laps).

### `AudioConductor` (`js/engine/audio-conductor.js`)
* `ensureContext()` — Creates/resumes `AudioContext` (`latencyHint: 'interactive'`).
* `decodeAudioBlob(blob)` → `Promise<AudioBuffer>`
* `loadBuffer(audioBuffer)` — Loads decoded track.
* `start({ leadInSec, playbackRate, startAtSec })` — Starts playback cleanly (negative `startAtSec` / `leadInSec` gives pre-song glide-in).
* `setPlaybackRate(newRate)` — Live mid-song speed boost with **zero clock jump** (uses anchored `(anchorCtxTime, anchorSongTime)` clock).
* `getSongTime()` — Latency-compensated playback time in buffer seconds (`raw - (hwLatency + manualOffset) * playbackRate`).
* `setManualOffsetMs(ms)` — Clamped `-250..+250` ms (for Bluetooth earbuds).
* `pause()`, `resume()`, `stop()`, `triggerFailCut()`, `playSpeedUpChime(high)`, `playCalibrationBeep(whenCtxTime)`.
* Callback: `conductor.onEnded = () => {}`.

### `MagicTilesGame` (`js/engine/game.js`)
* Constructor: `new MagicTilesGame({ canvas, conductor, renderer, onGameOver, onStageClear })`
* Lifecycle: `prepare(chart, mode)`, `start()`, `pause()`, `resume()`, `stop()`, `destroy()`.
* Continue/Revive: `canContinue()` → `boolean`, `prepareContinue()` → `boolean`.
* Result payload passed to `onGameOver` / `onStageClear`:
  `{ cleared, canContinue, playbackRate, lap, score, stars, crowns, accuracy, maxCombo, counts: { perfect, great, cool, miss }, chart }`

### `MagicTilesRenderer` (`js/engine/renderer.js`)
* Constructor: `new MagicTilesRenderer(canvas)`
* Methods: `resize()`, `resetVisuals()`, `setParticlesEnabled(bool)`, `render(state, dtSec)`.
* Projection: `timeToY(t, songTime, chart)` uses strictly constant `pxPerSongSec = ((bpm / 60) / baseBeats) * unitTileHeight`.

---

## 4. Core Gameplay Invariants (Do Not Break When Refactoring)

These behaviors were explicitly tuned and bug-fixed to match real **Magic Tiles 3** feel:

1. **Strictly Constant Scroll Velocity:** Tiles MUST be projected from `songTime` via `renderer.timeToY()` (constant `px/sec` per speed tier) — never from variable-interval beat interpolation, which causes visible mid-song slowdowns/speedups.
2. **Tap Any Visible Black Tile Anywhere:** In `game.js` (`_findRhythmTarget` / `_findClassicTarget`), tapping directly on *any* visible pending black tile from top to bottom of the screen MUST register as a hit (graded `PERFECT` near the white line, `GREAT` nearby, `COOL` far above/below). Only tapping empty background or letting an unhit tile fully exit the bottom edge of the screen triggers a fail.
3. **Zero Same-Lane Tile Stacking:** Two tiles in the same lane must NEVER fuse with zero vertical gap (otherwise players mistake them for one Long Tile). Enforced in **both** `chart-master.js` (Viterbi + Stage 7 QA) and `game.js` (`_sanitizeSameLaneStacks()`, minimum gap `max(0.12s, unitSec * 0.45)`).
4. **Authentic Star → Endless → Crown Loop (`game.js`):**
   * **Lap 0 (`1.00×`):** Full song covers `0% → 50%` of the top progress bar, awarding **3 Stars** at the Flag (`100%` of Lap 0). Reaching 3 Stars marks `cleared = true`.
   * **Post-3-Star Interlude:** `ENDLESS_GAP_SEC = 8.0` seconds with the dark `"ENDLESS"` countdown banner.
   * **Lap 1 (Crown Stage):** Starts at `1.15×`, covers `50% → 100%` of the bar. Crossing **Crown 1** boosts live to `1.28×`; crossing **Crown 2** boosts live to `1.42×`; finishing awards **Crown 3**.
   * **Lap 2+ (True Endless):** `LOOP_GAP_SEC = 3.5`s gap, starts at `1.55×`, then `+0.12×` per lap up to `2.15×` until miss. Odd laps mirror lanes (`3 - lane`).
   * **Wall-Clock Hit Windows:** Timing errors are divided by `playbackRate` so `1.42×+` speeds stay fair.
5. **Continue / Revive Freeze-Until-Tap (`prepareContinue()`):** Resets the missed tile, keeps score/stars/crowns/lap/`playbackRate`, freezes the board with the lowest pending tile parked on the judgment line highlighted (`TAP` / `HOLD` + bouncing chevron), ignores stray taps outside that tile, and instantly restarts audio + scrolling at the exact same speed the moment the highlighted tile is tapped.
6. **No Volume Ducking on Miss:** Audio plays cleanly at full volume during gameplay (only cuts with the fail thud on Game Over).
7. **Re-Touch Immunity:** Brushing a lane within `200 ms` of clearing a tile—or tapping an already-hit frosted tile—never triggers a wrong-lane fail.

---

## 5. Quick Tuning Constants

| Constant | File | Default | Purpose |
| :--- | :--- | :--- | :--- |
| `ENDLESS_GAP_SEC` | `js/engine/game.js` | `8.0` | Breather gap (seconds) after 3rd Star before Endless starts |
| `LOOP_GAP_SEC` | `js/engine/game.js` | `3.5` | Breather gap between Endless loops after Crown 3 |
| `SPEED_TIERS` | `js/engine/game.js` | `1.0 → 1.15 → 1.28 → 1.42 → 1.55 (+0.12)` | Playback & scroll speed multipliers per milestone |
| `HIT_WINDOWS` | `js/engine/game.js` | `perfect: 0.070s`, `great: 0.145s` | Wall-clock timing grades around the judgment line |
| `DIFFICULTY_PRESETS` | `js/analyzer/chart-master.js` | `normal`, `hard`, `expert` | Note density, double-tile ratio, min inter-onset spacing, Long-Tile thresholds |
| `CACHE_NAME` | `sw.js` | `'magic-tiles-studio-v6'` | Bump version when deploying standalone web updates |
