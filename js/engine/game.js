/**
 * Magic Tiles Studio — Core Gameplay Controller
 *
 * Manages:
 *  - Zero-drift requestAnimationFrame loop locked to AudioConductor DSP time
 *  - Variable-tempo piecewise-linear time<->beat synchronization
 *  - Multi-touch Pointer Events + Desktop keyboard (D/F/J/K) input
 *  - Magic Tiles 3 Rhythm Mode (PERFECT / GREAT / COOL) & Classic PT2 Mode
 *  - Re-touch immunity, forgiving Long-Tile hold tracking, Double-Tile twin pairs
 *  - Smooth 320ms reverse-scroll crimson rollback on miss/fail
 *  - 3-Star + 3-Crown golden progress milestones
 */

const HIT_WINDOWS = {
  perfect: 0.055,  // ±55 ms (mobile-calibrated)
  great: 0.105,    // ±105 ms
  cool: 0.165,     // ±165 ms
  earlyTap: 0.235, // Generous early-tap catch for fast thumbs
  missLate: 0.215  // Late cutoff past judgment line in Rhythm Mode
};

const KEY_TO_LANE = {
  KeyD: 0,
  KeyF: 1,
  KeyJ: 2,
  KeyK: 3,
  KeyA: 0,
  KeyS: 1,
  KeyL: 3
};

export class MagicTilesGame {
  constructor({ canvas, conductor, renderer, onGameOver, onStageClear }) {
    this.canvas = canvas;
    this.conductor = conductor;
    this.renderer = renderer;
    this.onGameOver = onGameOver;
    this.onStageClear = onStageClear;

    this.chart = null;
    this.tiles = [];
    this.mode = 'rhythm'; // 'rhythm' | 'classic'

    this.running = false;
    this.paused = false;
    this.ended = false;
    this.rafId = null;
    this.lastFrameMs = 0;

    // Live gameplay metrics
    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.counts = { perfect: 0, great: 0, cool: 0, miss: 0 };
    this.stars = 0;
    this.crowns = 0;
    this.progress = 0;
    this.currentBeat = 0;
    this.sectionPhase = 0;

    // Multi-touch & re-touch state
    this.activePointers = new Map(); // pointerId -> { lane, tile, lastTickBeat }
    this.activeKeys = new Map();     // keyCode -> { lane, tile, lastTickBeat }
    this.recentLaneHits = new Float64Array(4); // performance.now() timestamp for re-touch immunity

    // Fail / rollback animation state
    this.failState = null;

    this._bindEvents();
  }

  _bindEvents() {
    this._onPointerDown = (e) => {
      if (!this.running || this.paused || this.failState || this.ended) return;
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if capture not supported
      }
      const lane = this.renderer.laneAtX(e.clientX);
      const local = this.renderer.localCoords(e.clientX, e.clientY);
      this._handleLaneDown(e.pointerId, lane, local.x, local.y, false);
    };

    this._onPointerMove = (e) => {
      if (!this.running || this.paused || this.failState || this.ended) return;
      const held = this.activePointers.get(e.pointerId);
      if (!held || !held.tile) return;
      const local = this.renderer.localCoords(e.clientX, e.clientY);
      const tileCenterX = (held.lane + 0.5) * this.renderer.laneWidth;
      // Allow comfortable thumb drift up to 0.85 lane width before dropping a Long Tile
      if (Math.abs(local.x - tileCenterX) > this.renderer.laneWidth * 0.85) {
        this._handleLaneUp(e.pointerId, false);
      }
    };

    this._onPointerUp = (e) => {
      this._handleLaneUp(e.pointerId, false);
    };

    this._onKeyDown = (e) => {
      if (e.repeat || !this.running || this.paused || this.failState || this.ended) return;
      const lane = KEY_TO_LANE[e.code];
      if (lane === undefined) return;
      e.preventDefault();
      const cx = (lane + 0.5) * this.renderer.laneWidth;
      this._handleLaneDown(e.code, lane, cx, this.renderer.hitLineY, true);
    };

    this._onKeyUp = (e) => {
      if (KEY_TO_LANE[e.code] === undefined) return;
      this._handleLaneUp(e.code, true);
    };

    this.canvas.addEventListener('pointerdown', this._onPointerDown, { passive: false });
    this.canvas.addEventListener('pointermove', this._onPointerMove, { passive: true });
    this.canvas.addEventListener('pointerup', this._onPointerUp, { passive: true });
    this.canvas.addEventListener('pointercancel', this._onPointerUp, { passive: true });
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
  }

  destroy() {
    this.stop();
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    this.canvas.removeEventListener('pointermove', this._onPointerMove);
    this.canvas.removeEventListener('pointerup', this._onPointerUp);
    this.canvas.removeEventListener('pointercancel', this._onPointerUp);
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
  }

  /* ==================== SESSION LIFECYCLE ==================== */
  prepare(chart, mode = 'rhythm') {
    this.stop();
    this.chart = chart;
    this.mode = mode === 'classic' ? 'classic' : 'rhythm';

    // Clone chart tiles with fresh runtime state
    this.tiles = (chart.tiles || []).map((t) => ({
      ...t,
      state: 'pending', // 'pending' | 'holding' | 'hit' | 'missed'
      holdProgress: 0,
      tapRelX: 0.5,
      tapRelY: 0.55,
      hitAtMs: 0
    }));

    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.counts = { perfect: 0, great: 0, cool: 0, miss: 0 };
    this.stars = 0;
    this.crowns = 0;
    this.progress = 0;
    this.sectionPhase = 0;
    this.failState = null;
    this.ended = false;
    this.paused = false;

    this.activePointers.clear();
    this.activeKeys.clear();
    this.recentLaneHits.fill(0);

    // Position camera cleanly before first note for the preview backdrop
    const leadIn = this._computeLeadInSec();
    this.currentBeat = this.timeToBeat(-leadIn);
    this.renderer.resize();
    this.renderer.resetVisuals();
    this.renderer.render(this._snapshotState(), 0.016);
  }

  async start() {
    if (!this.chart) return;
    this.ended = false;
    this.paused = false;
    this.failState = null;

    const leadIn = this._computeLeadInSec();

    this.conductor.onEnded = () => {
      if (this.running && !this.failState && !this.ended) {
        this._finishStageClear();
      }
    };

    await this.conductor.start({
      leadInSec: leadIn,
      playbackRate: 1.0
    });

    this.running = true;
    this.lastFrameMs = performance.now();
    this._loop(this.lastFrameMs);
  }

  pause() {
    if (!this.running || this.paused || this.failState || this.ended) return;
    this.paused = true;
    this.conductor.pause();
    this.activePointers.clear();
    this.activeKeys.clear();
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  async resume() {
    if (!this.running || !this.paused || this.ended) return;
    await this.conductor.resume();
    this.paused = false;
    this.lastFrameMs = performance.now();
    this._loop(this.lastFrameMs);
  }

  stop() {
    this.running = false;
    this.paused = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.conductor.onEnded = null;
    this.conductor.stop();
    this.activePointers.clear();
    this.activeKeys.clear();
  }

  _computeLeadInSec() {
    if (!this.chart) return 1.5;
    const firstTileTime = this.tiles.length > 0 ? this.tiles[0].time : 0;
    // Give ~1.65s of smooth glide-in before the very first tile reaches the judgment line
    return Math.max(0.6, Math.min(2.0, 1.65 - Math.min(1.05, firstTileTime)));
  }

  /* ==================== BEAT & SECTION INTERPOLATION ==================== */
  timeToBeat(t) {
    const beats = this.chart ? this.chart.beats : null;
    const bpm = this.chart ? this.chart.bpm : 120;
    const ibi = 60 / Math.max(40, bpm);

    if (!beats || beats.length < 2) return t / ibi;
    if (t <= beats[0]) return (t - beats[0]) / ibi;
    const last = beats.length - 1;
    if (t >= beats[last]) return last + (t - beats[last]) / ibi;

    let lo = 0;
    let hi = last;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (beats[mid] <= t) lo = mid;
      else hi = mid;
    }
    const span = Math.max(1e-6, beats[hi] - beats[lo]);
    return lo + (t - beats[lo]) / span;
  }

  _getSectionPhaseAt(songTime) {
    const sections = this.chart ? this.chart.sections : null;
    if (!sections || sections.length === 0) return 0;
    for (let i = 0; i < sections.length; i++) {
      if (songTime >= sections[i].startTime && songTime < sections[i].endTime) {
        return sections[i].phase ? 1 : 0;
      }
    }
    return sections[sections.length - 1].phase ? 1 : 0;
  }

  /* ==================== MAIN 60/120FPS LOOP ==================== */
  _loop(nowMs) {
    if (!this.running || this.paused) return;
    const dtSec = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;

    if (this.failState) {
      this._updateFailRollback(dtSec);
    } else {
      this._updateGameplay(dtSec);
    }

    this.renderer.render(this._snapshotState(), dtSec);

    if (this.running && !this.paused) {
      this.rafId = requestAnimationFrame((t) => this._loop(t));
    }
  }

  _updateGameplay(dtSec) {
    const songTime = this.conductor.getSongTime();
    const duration = Math.max(1, this.chart.duration || this.conductor.getDuration() || 1);

    this.currentBeat = this.timeToBeat(songTime);
    this.sectionPhase = this._getSectionPhaseAt(songTime);
    this.progress = Math.max(0, Math.min(1, songTime / duration));

    // Update 3-Star & 3-Crown milestones along the golden progress bar
    this._updateMilestones();

    // Update active Long-Tile holds
    this._updateActiveHolds(songTime);

    // Check for bottom-edge missed tiles
    const baseBeats = this.chart.baseBeats || 0.5;
    for (let i = 0; i < this.tiles.length; i++) {
      const tile = this.tiles[i];
      if (tile.state !== 'pending') continue;

      if (this.mode === 'classic') {
        const yTop = this.renderer.beatToY(tile.endBeat, this.currentBeat, baseBeats);
        if (yTop > this.renderer.height + 6) {
          this._triggerFail({ tile, lane: tile.lane, y: this.renderer.height - 60, isWrongTap: false });
          return;
        }
      } else {
        // Rhythm Mode: fail once a pending tile passes past missLate cutoff
        if (songTime - tile.time > HIT_WINDOWS.missLate) {
          this._triggerFail({ tile, lane: tile.lane, y: this.renderer.hitLineY + 70, isWrongTap: false });
          return;
        }
      }

      // Tiles are sorted by start time; stop scanning once well into the future
      if (tile.time > songTime + 0.5) break;
    }

    // Complete cleanly after final tile & audio tail
    if (songTime >= duration - 0.04) {
      this._finishStageClear();
    }
  }

  _updateMilestones() {
    const p = this.progress;
    const acc = this.getAccuracyPercent();

    if (p >= 0.16 && this.stars < 1) this.stars = 1;
    if (p >= 0.33 && this.stars < 2) this.stars = 2;
    if (p >= 0.50 && this.stars < 3) this.stars = 3;

    // 3 Crowns unlock across the second half of the track
    if (this.stars === 3) {
      if (p >= 0.67 && this.crowns < 1 && acc >= 65) this.crowns = 1;
      if (p >= 0.83 && this.crowns < 2 && acc >= 78) this.crowns = 2;
      if (p >= 0.985 && this.crowns < 3 && acc >= 88) this.crowns = 3;
    }
  }

  _updateActiveHolds(songTime) {
    const processMap = (map) => {
      for (const [id, entry] of map.entries()) {
        const tile = entry.tile;
        if (!tile || tile.state !== 'holding') continue;

        const span = Math.max(0.05, tile.endBeat - tile.startBeat);
        const frac = Math.max(0, Math.min(1, (this.currentBeat - tile.startBeat) / span));
        tile.holdProgress = Math.max(tile.holdProgress, frac);

        // Award rhythmic hold ticks while gliding upward with the glowing cyan liquid
        const tickStep = (this.chart.baseBeats || 0.5) * 0.55;
        if (this.currentBeat - entry.lastTickBeat >= tickStep) {
          entry.lastTickBeat = this.currentBeat;
          this.score += 1;
          this.renderer.spawnHitFeedback({
            lane: tile.lane,
            y: this.renderer.hitLineY,
            grade: 'PERFECT',
            combo: this.combo,
            isLongTick: true
          });
        }

        // Auto-complete Long Tile cleanly at >= 92% hold completion
        if (frac >= 0.92 || songTime >= tile.endTime - 0.03) {
          tile.holdProgress = 1.0;
          tile.state = 'hit';
          tile.hitAtMs = performance.now();
          this.recentLaneHits[tile.lane] = tile.hitAtMs;
          this.score += 2;
          this.renderer.triggerScorePop();
          this.renderer.triggerLanePulse(tile.lane, 0.9);
          map.delete(id);
        }
      }
    };

    processMap(this.activePointers);
    processMap(this.activeKeys);
  }

  /* ==================== MULTI-TOUCH & KEYBOARD INPUT ==================== */
  _handleLaneDown(inputId, lane, localX, localY, isKeyboard) {
    const songTime = this.conductor.getSongTime();
    const nowMs = performance.now();
    const baseBeats = this.chart.baseBeats || 0.5;
    const map = isKeyboard ? this.activeKeys : this.activePointers;

    // 1. Find the earliest pending tile in this lane eligible for a tap
    let target = null;
    if (this.mode === 'classic') {
      target = this._findClassicTarget(lane, songTime, baseBeats);
    } else {
      target = this._findRhythmTarget(lane, songTime, localY, baseBeats);
    }

    if (target) {
      const errSec = Math.abs(songTime - target.time);
      let grade = 'COOL';
      let basePts = 1;

      if (this.mode === 'classic') {
        if (errSec <= 0.085) { grade = 'PERFECT'; basePts = 3; }
        else if (errSec <= 0.16) { grade = 'GREAT'; basePts = 2; }
        else { grade = 'COOL'; basePts = 1; }
      } else {
        if (errSec <= HIT_WINDOWS.perfect) { grade = 'PERFECT'; basePts = 3; }
        else if (errSec <= HIT_WINDOWS.great) { grade = 'GREAT'; basePts = 2; }
        else { grade = 'COOL'; basePts = 1; }
      }

      // Compute relative thumb-dot position inside the tile rectangle
      const yBottom = this.renderer.beatToY(target.startBeat, this.currentBeat, baseBeats);
      const yTop = this.renderer.beatToY(target.endBeat, this.currentBeat, baseBeats);
      const th = Math.max(12, yBottom - yTop);
      const laneLeft = lane * this.renderer.laneWidth;

      target.tapRelX = Math.max(0.2, Math.min(0.8, (localX - laneLeft) / this.renderer.laneWidth));
      target.tapRelY = Math.max(0.22, Math.min(0.78, (localY - yTop) / th));

      // Score & combo update
      this.combo += 1;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;

      if (grade === 'PERFECT') this.counts.perfect += 1;
      else if (grade === 'GREAT') this.counts.great += 1;
      else this.counts.cool += 1;

      // Slight combo bonus matching Magic Tiles 3 juicy score ramp
      const comboBonus = Math.min(4, Math.floor(this.combo / 25));
      const doubleBonus = target.type === 'double' ? 1 : 0;
      this.score += basePts + comboBonus + doubleBonus;

      if (target.type === 'long') {
        target.state = 'holding';
        target.holdProgress = 0.08;
        map.set(inputId, { lane, tile: target, lastTickBeat: this.currentBeat });
      } else {
        target.state = 'hit';
        target.hitAtMs = nowMs;
        this.recentLaneHits[lane] = nowMs;
        map.set(inputId, { lane, tile: null, lastTickBeat: this.currentBeat });
      }

      this.renderer.spawnHitFeedback({
        lane,
        y: isKeyboard ? this.renderer.hitLineY : localY,
        grade,
        combo: this.combo,
        isLongTick: false
      });
      return;
    }

    // 2. Re-Touch Immunity: brushing a lane that was JUST cleared (< 190ms) or tapping during intro lead-in never fails
    if (nowMs - this.recentLaneHits[lane] < 190) {
      this.renderer.triggerLanePulse(lane, 0.35);
      return;
    }

    // Also allow re-touching an already-hit tile visibly under the user's finger
    for (let i = 0; i < this.tiles.length; i++) {
      const t = this.tiles[i];
      if (t.lane !== lane || t.state !== 'hit') continue;
      const yBottom = this.renderer.beatToY(t.startBeat, this.currentBeat, baseBeats);
      const yTop = this.renderer.beatToY(t.endBeat, this.currentBeat, baseBeats);
      if (localY >= yTop - 10 && localY <= yBottom + 10) {
        this.renderer.triggerLanePulse(lane, 0.35);
        return;
      }
    }

    // Ignore accidental taps before the first tile enters the active hit zone
    const firstTime = this.tiles.length > 0 ? this.tiles[0].time : 0;
    if (songTime < firstTime - 0.55) {
      this.renderer.triggerLanePulse(lane, 0.3);
      return;
    }

    // 3. Wrong-Lane Empty Tap -> Classic Red Flash Fail!
    this._triggerFail({ tile: null, lane, y: localY, isWrongTap: true });
  }

  _handleLaneUp(inputId, isKeyboard) {
    const map = isKeyboard ? this.activeKeys : this.activePointers;
    const entry = map.get(inputId);
    if (!entry) return;
    map.delete(inputId);

    const tile = entry.tile;
    if (!tile || tile.state !== 'holding') return;

    // Early Long-Tile release: forgiving (does NOT end run), forfeits remaining bonus ticks
    tile.state = 'hit';
    tile.hitAtMs = performance.now();
    this.recentLaneHits[tile.lane] = tile.hitAtMs;

    if (tile.holdProgress < 0.55) {
      // Briefly duck lead vocal/melody presence so releasing early feels acoustically reactive
      this.conductor.triggerMissDuck(0.22);
    }
  }

  _findRhythmTarget(lane, songTime, localY, baseBeats) {
    let best = null;
    let bestDist = Infinity;

    for (let i = 0; i < this.tiles.length; i++) {
      const t = this.tiles[i];
      if (t.state !== 'pending') continue;
      if (t.time > songTime + HIT_WINDOWS.earlyTap + 0.15) break;
      if (t.lane !== lane) continue;

      const delta = t.time - songTime; // positive = early, negative = late
      const withinTime = delta <= HIT_WINDOWS.earlyTap && delta >= -HIT_WINDOWS.missLate;

      // Also check direct visual touch hit inside the black tile rectangle near the lower playfield
      const yBottom = this.renderer.beatToY(t.startBeat, this.currentBeat, baseBeats);
      const yTop = this.renderer.beatToY(t.endBeat, this.currentBeat, baseBeats);
      const visualTouch =
        localY >= yTop - 22 &&
        localY <= yBottom + 28 &&
        yBottom >= this.renderer.hitLineY - this.renderer.unitTileHeight * 1.15;

      if (withinTime || visualTouch) {
        const dist = Math.abs(delta);
        if (dist < bestDist) {
          bestDist = dist;
          best = t;
        }
      }
    }

    return best;
  }

  _findClassicTarget(lane, songTime, baseBeats) {
    // Classic PT2: player must tap the lowest pending row (or simultaneous Double pair) in strict order
    let lowestTime = Infinity;
    for (let i = 0; i < this.tiles.length; i++) {
      const t = this.tiles[i];
      if (t.state === 'pending') {
        lowestTime = t.time;
        break;
      }
    }
    if (!isFinite(lowestTime)) return null;

    // Collect pending tiles belonging to the lowest active row (within 65ms twin tolerance)
    for (let i = 0; i < this.tiles.length; i++) {
      const t = this.tiles[i];
      if (t.state !== 'pending') continue;
      if (t.time - lowestTime > 0.065) break;
      if (t.lane === lane) {
        const yBottom = this.renderer.beatToY(t.startBeat, this.currentBeat, baseBeats);
        if (yBottom > 0) return t;
      }
    }
    return null;
  }

  /* ==================== FAIL ROLLBACK & STAGE CLEAR ==================== */
  _triggerFail({ tile, lane, y, isWrongTap }) {
    if (this.failState || this.ended) return;

    this.counts.miss += 1;
    this.combo = 0;
    this.activePointers.clear();
    this.activeKeys.clear();

    this.conductor.triggerFailCut();

    if (isWrongTap) {
      this.renderer.spawnWrongTileFlash(lane, y);
    } else if (tile) {
      tile.state = 'missed';
    }

    // Smooth reverse-scroll rollback (~0.75 unit beats back) to display missed tile clearly
    const baseBeats = this.chart.baseBeats || 0.5;
    const rollbackBeats = isWrongTap ? 0 : baseBeats * 0.85;

    this.failState = {
      tileId: tile ? tile.id : null,
      isWrongTap,
      elapsed: 0,
      rollbackDur: 0.32,
      totalDur: 0.92,
      startBeat: this.currentBeat,
      targetBeat: this.currentBeat - rollbackBeats
    };
  }

  _updateFailRollback(dtSec) {
    const fs = this.failState;
    fs.elapsed += dtSec;

    if (fs.rollbackDur > 0 && fs.startBeat !== fs.targetBeat) {
      const t = Math.min(1, fs.elapsed / fs.rollbackDur);
      // Cubic ease-out reverse scroll
      const ease = 1 - Math.pow(1 - t, 3);
      this.currentBeat = fs.startBeat + (fs.targetBeat - fs.startBeat) * ease;
    }

    if (fs.elapsed >= fs.totalDur && !this.ended) {
      this.ended = true;
      this.running = false;
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (typeof this.onGameOver === 'function') {
        this.onGameOver(this._buildResult(false));
      }
    }
  }

  _finishStageClear() {
    if (this.ended || this.failState) return;
    this.ended = true;
    this.running = false;
    this.progress = 1.0;

    // Grant final earned milestones cleanly
    this.stars = 3;
    const acc = this.getAccuracyPercent();
    if (acc >= 88) this.crowns = 3;
    else if (acc >= 78) this.crowns = Math.max(this.crowns, 2);
    else if (acc >= 65) this.crowns = Math.max(this.crowns, 1);

    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.conductor.stop();
    this.renderer.render(this._snapshotState(), 0.016);

    if (typeof this.onStageClear === 'function') {
      this.onStageClear(this._buildResult(true));
    }
  }

  getAccuracyPercent() {
    const total = this.counts.perfect + this.counts.great + this.counts.cool + this.counts.miss;
    if (total === 0) return 100;
    const weighted =
      this.counts.perfect * 1.0 +
      this.counts.great * 0.78 +
      this.counts.cool * 0.55;
    return Math.round((weighted / total) * 100);
  }

  _buildResult(cleared) {
    return {
      cleared,
      score: this.score,
      stars: this.stars,
      crowns: this.crowns,
      accuracy: this.getAccuracyPercent(),
      maxCombo: this.maxCombo,
      counts: { ...this.counts },
      chart: this.chart
    };
  }

  _snapshotState() {
    return {
      chart: this.chart,
      tiles: this.tiles,
      currentBeat: this.currentBeat,
      sectionPhase: this.sectionPhase,
      mode: this.mode,
      progress: this.progress,
      stars: this.stars,
      crowns: this.crowns,
      score: this.score,
      failState: this.failState
    };
  }
}
