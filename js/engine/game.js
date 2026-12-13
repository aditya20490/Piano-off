/**
 * Magic Tiles Studio — Core Gameplay Controller
 *
 * Authentic Magic Tiles 3 Progression:
 *  - Lap 0 (0% -> 50% bar): Full base song at 1.00× speed -> 1★, 2★, 3★ (Flag)
 *  - Endless Interlude:     Configurable breather gap (default 8s) with ENDLESS banner
 *  - Lap 1 (50% -> 100%):   Song loops at 1.15×; crossing Crown 1 boosts live to 1.28×,
 *                           crossing Crown 2 boosts live to 1.42×, finishing grants Crown 3
 *  - Lap 2+ (True Endless): Loops endlessly (+0.12× per lap up to 2.15×) until miss
 */

const ENDLESS_GAP_SEC = 8.0;     // Breather gap after 3rd Star (change to 10 or 15 if preferred)
const LOOP_GAP_SEC = 3.5;        // Short breather between Endless laps after Crown 3

const SPEED_TIERS = {
  base: 1.0,
  endlessStart: 1.15,            // Speed entering Star 3 -> Crown 1
  crown1: 1.28,                  // Speed after passing Crown 1
  crown2: 1.42,                  // Speed after passing Crown 2
  crown3: 1.55,                  // Speed entering Lap 2 after passing Crown 3
  endlessStep: 0.12,             // Additional speed per loop beyond Lap 2
  maxSpeed: 2.15
};

const HIT_WINDOWS = {
  perfect: 0.055,                // ±55 ms real wall-clock time
  great: 0.105,                  // ±105 ms
  cool: 0.165,                   // ±165 ms
  earlyTap: 0.235,
  missLate: 0.215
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
    this.mode = 'rhythm';

    this.running = false;
    this.paused = false;
    this.ended = false;
    this.rafId = null;
    this.lastFrameMs = 0;

    // Progression & Loop state
    this.phase = 'playing';      // 'playing' | 'interlude'
    this.lap = 0;                // 0 = Base Song (3 Stars), 1 = Crown Lap, 2+ = True Endless
    this.playbackRate = 1.0;
    this.interlude = null;
    this.speedBanner = null;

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
    this.activePointers = new Map();
    this.activeKeys = new Map();
    this.recentLaneHits = new Float64Array(4);

    // Fail / rollback animation state
    this.failState = null;

    this._bindEvents();
  }

  _bindEvents() {
    this._onPointerDown = (e) => {
      if (!this.running || this.paused || this.failState || this.ended || this.phase !== 'playing') return;
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if capture unsupported
      }
      const lane = this.renderer.laneAtX(e.clientX);
      const local = this.renderer.localCoords(e.clientX, e.clientY);
      this._handleLaneDown(e.pointerId, lane, local.x, local.y, false);
    };

    this._onPointerMove = (e) => {
      if (!this.running || this.paused || this.failState || this.ended || this.phase !== 'playing') return;
      const held = this.activePointers.get(e.pointerId);
      if (!held || !held.tile) return;
      const local = this.renderer.localCoords(e.clientX, e.clientY);
      const tileCenterX = (held.lane + 0.5) * this.renderer.laneWidth;
      if (Math.abs(local.x - tileCenterX) > this.renderer.laneWidth * 0.85) {
        this._handleLaneUp(e.pointerId, false);
      }
    };

    this._onPointerUp = (e) => {
      this._handleLaneUp(e.pointerId, false);
    };

    this._onKeyDown = (e) => {
      if (e.repeat || !this.running || this.paused || this.failState || this.ended || this.phase !== 'playing') return;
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

    this.lap = 0;
    this.phase = 'playing';
    this.playbackRate = SPEED_TIERS.base;
    this.interlude = null;
    this.speedBanner = null;

    this._buildLapTiles(0);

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

    const leadIn = this._computeLeadInSec();
    this.currentBeat = this.timeToBeat(-leadIn);
    this.renderer.resize();
    this.renderer.resetVisuals();
    this.renderer.render(this._snapshotState(), 0.016);
  }

  _buildLapTiles(lapIndex) {
    const mirror = (lapIndex % 2) === 1;
    this.tiles = (this.chart.tiles || []).map((t) => ({
      ...t,
      lane: mirror ? (3 - t.lane) : t.lane,
      state: 'pending',
      holdProgress: 0,
      tapRelX: 0.5,
      tapRelY: 0.55,
      hitAtMs: 0
    }));
  }

  async start() {
    if (!this.chart) return;
    this.ended = false;
    this.paused = false;
    this.failState = null;
    this.phase = 'playing';
    this.lap = 0;
    this.playbackRate = SPEED_TIERS.base;

    const leadIn = this._computeLeadInSec();

    this.conductor.onEnded = () => {
      if (this.running && !this.failState && !this.ended && this.phase === 'playing') {
        this._enterInterlude();
      }
    };

    await this.conductor.start({
      leadInSec: leadIn,
      playbackRate: this.playbackRate
    });

    this.running = true;
    this.lastFrameMs = performance.now();
    this._loop(this.lastFrameMs);
  }

  pause() {
    if (!this.running || this.paused || this.failState || this.ended) return;
    this.paused = true;
    if (this.phase === 'playing') {
      this.conductor.pause();
    }
    this.activePointers.clear();
    this.activeKeys.clear();
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  async resume() {
    if (!this.running || !this.paused || this.ended) return;
    if (this.phase === 'playing') {
      await this.conductor.resume();
    }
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
    if (this.lap >= 1) return 1; // Keep vibrant pink/magenta theme alive in Endless/Crown mode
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

    if (this.speedBanner) {
      this.speedBanner.age += dtSec;
      if (this.speedBanner.age >= this.speedBanner.duration) {
        this.speedBanner = null;
      }
    }

    if (this.failState) {
      this._updateFailRollback(dtSec);
    } else if (this.phase === 'interlude') {
      this._updateInterlude(dtSec);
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

    this._updateMilestones(songTime, duration);
    this._updateActiveHolds(songTime);

    // Check missed tiles (using wall-clock normalized missLate so high speeds stay fair)
    const baseBeats = this.chart.baseBeats || 0.5;
    const missLateSongSec = HIT_WINDOWS.missLate * this.playbackRate;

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
        if (songTime - tile.time > missLateSongSec) {
          this._triggerFail({ tile, lane: tile.lane, y: this.renderer.hitLineY + 70, isWrongTap: false });
          return;
        }
      }

      if (tile.time > songTime + 0.6 * this.playbackRate) break;
    }

    // End of current lap -> transition smoothly to Endless / next Crown speed lap
    const lastTileEnd = this.tiles.length > 0 ? this.tiles[this.tiles.length - 1].endTime : duration;
    const lapEndTime = Math.max(duration - 0.05, lastTileEnd + 0.35);
    if (songTime >= Math.min(duration - 0.04, lapEndTime)) {
      this._enterInterlude();
    }
  }

  _updateMilestones(songTime, duration) {
    const lapFrac = Math.max(0, Math.min(1, songTime / duration));

    if (this.lap === 0) {
      // Lap 0: 0% -> 50% of top progress bar (3 Stars + Flag) at 1.00× speed
      this.progress = lapFrac * 0.50;
      if (lapFrac >= 0.33 && this.stars < 1) this.stars = 1;
      if (lapFrac >= 0.66 && this.stars < 2) this.stars = 2;
      if (lapFrac >= 0.985 && this.stars < 3) this.stars = 3;
      return;
    }

    if (this.lap === 1) {
      // Lap 1 (Endless Crown Stage): 50% -> 100% of bar; each Crown boosts live speed!
      this.progress = 0.50 + lapFrac * 0.50;

      if (lapFrac >= 0.33 && this.crowns < 1) {
        this.crowns = 1;
        this._applyLiveSpeedBoost(SPEED_TIERS.crown1, 'CROWN 1');
      }
      if (lapFrac >= 0.66 && this.crowns < 2) {
        this.crowns = 2;
        this._applyLiveSpeedBoost(SPEED_TIERS.crown2, 'CROWN 2');
      }
      if (lapFrac >= 0.985 && this.crowns < 3) {
        this.crowns = 3;
      }
      return;
    }

    // Lap 2+: Full bar stays lit at 3 Stars + 3 Crowns in True Endless
    this.progress = 1.0;
    this.stars = 3;
    this.crowns = 3;
  }

  _applyLiveSpeedBoost(targetSpeed, milestoneLabel) {
    if (targetSpeed <= this.playbackRate) return;
    this.playbackRate = targetSpeed;
    this.conductor.setPlaybackRate(targetSpeed);
    this.conductor.playSpeedUpChime(true);
    this.speedBanner = {
      title: `${milestoneLabel} • SPEED UP!`,
      speedText: `${targetSpeed.toFixed(2)}×`,
      age: 0,
      duration: 1.75
    };
  }

  /* ==================== POST-3-STAR & ENDLESS INTERLUDE ==================== */
  _enterInterlude() {
    if (this.phase === 'interlude' || this.failState || this.ended) return;

    this.phase = 'interlude';
    this.conductor.onEnded = null;
    this.conductor.stop();
    this.activePointers.clear();
    this.activeKeys.clear();

    // Auto-complete any remaining long tile right at song tail
    for (const t of this.tiles) {
      if (t.state === 'holding') {
        t.state = 'hit';
        t.holdProgress = 1;
      }
    }

    let nextSpeed;
    let duration;
    let title;
    let subtitle;

    if (this.lap === 0) {
      this.stars = 3;
      this.progress = 0.50;
      this.sectionPhase = 1;
      nextSpeed = SPEED_TIERS.endlessStart;
      duration = ENDLESS_GAP_SEC;
      title = 'ENDLESS';
      subtitle = `3 STARS CLEAR • SPEED UP ${nextSpeed.toFixed(2)}×`;
      this.conductor.playSpeedUpChime(false);
    } else if (this.lap === 1) {
      this.crowns = 3;
      this.progress = 1.0;
      nextSpeed = SPEED_TIERS.crown3;
      duration = LOOP_GAP_SEC;
      title = '3 CROWNS!';
      subtitle = `MAX ENDLESS • ${nextSpeed.toFixed(2)}× SPEED`;
      this.conductor.playSpeedUpChime(true);
    } else {
      nextSpeed = Math.min(
        SPEED_TIERS.maxSpeed,
        Number((this.playbackRate + SPEED_TIERS.endlessStep).toFixed(2))
      );
      duration = LOOP_GAP_SEC;
      title = `ENDLESS LAP ${this.lap + 2}`;
      subtitle = `FASTER! ${nextSpeed.toFixed(2)}× SPEED`;
      this.conductor.playSpeedUpChime(true);
    }

    this.interlude = {
      title,
      subtitle,
      nextSpeed,
      elapsed: 0,
      duration,
      starting: false
    };
  }

  _updateInterlude(dtSec) {
    if (!this.interlude) return;
    this.interlude.elapsed += dtSec;

    // Gently glide cleared tail tiles off the bottom during the first second of the gap
    const bpm = this.chart ? this.chart.bpm : 120;
    this.currentBeat += dtSec * (bpm / 60) * this.playbackRate;

    if (this.interlude.elapsed >= this.interlude.duration && !this.interlude.starting) {
      this.interlude.starting = true;
      const nextSpeed = this.interlude.nextSpeed;
      this._startNextLap(nextSpeed);
    }
  }

  async _startNextLap(nextSpeed) {
    if (!this.running || this.ended || this.failState) return;

    this.lap += 1;
    this.playbackRate = nextSpeed;
    this.interlude = null;
    this._buildLapTiles(this.lap);

    this.activePointers.clear();
    this.activeKeys.clear();
    this.recentLaneHits.fill(0);

    // Jump straight toward the first tile on Endless loops (keeping ~1.3s smooth lead-in)
    const firstTileTime = this.tiles.length > 0 ? this.tiles[0].time : 0;
    const desiredLeadSongSec = 1.35 * this.playbackRate;
    const startAtSec = firstTileTime > desiredLeadSongSec
      ? Math.max(0, firstTileTime - desiredLeadSongSec)
      : -(desiredLeadSongSec - firstTileTime);

    this.currentBeat = this.timeToBeat(startAtSec);
    this.phase = 'playing';

    this.conductor.onEnded = () => {
      if (this.running && !this.failState && !this.ended && this.phase === 'playing') {
        this._enterInterlude();
      }
    };

    await this.conductor.start({
      playbackRate: this.playbackRate,
      startAtSec
    });
  }

  /* ==================== ACTIVE LONG-TILE HOLDS ==================== */
  _updateActiveHolds(songTime) {
    const processMap = (map) => {
      for (const [id, entry] of map.entries()) {
        const tile = entry.tile;
        if (!tile || tile.state !== 'holding') continue;

        const span = Math.max(0.05, tile.endBeat - tile.startBeat);
        const frac = Math.max(0, Math.min(1, (this.currentBeat - tile.startBeat) / span));
        tile.holdProgress = Math.max(tile.holdProgress, frac);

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

        if (frac >= 0.92 || songTime >= tile.endTime - 0.03 * this.playbackRate) {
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

    let target = null;
    if (this.mode === 'classic') {
      target = this._findClassicTarget(lane, songTime, baseBeats);
    } else {
      target = this._findRhythmTarget(lane, songTime, localY, baseBeats);
    }

    if (target) {
      // Convert timing error to wall-clock seconds so accuracy windows stay fair at 1.4x+ speed
      const wallErrSec = Math.abs(songTime - target.time) / this.playbackRate;
      let grade = 'COOL';
      let basePts = 1;

      if (this.mode === 'classic') {
        if (wallErrSec <= 0.085) { grade = 'PERFECT'; basePts = 3; }
        else if (wallErrSec <= 0.16) { grade = 'GREAT'; basePts = 2; }
        else { grade = 'COOL'; basePts = 1; }
      } else {
        if (wallErrSec <= HIT_WINDOWS.perfect) { grade = 'PERFECT'; basePts = 3; }
        else if (wallErrSec <= HIT_WINDOWS.great) { grade = 'GREAT'; basePts = 2; }
        else { grade = 'COOL'; basePts = 1; }
      }

      const yBottom = this.renderer.beatToY(target.startBeat, this.currentBeat, baseBeats);
      const yTop = this.renderer.beatToY(target.endBeat, this.currentBeat, baseBeats);
      const th = Math.max(12, yBottom - yTop);
      const laneLeft = lane * this.renderer.laneWidth;

      target.tapRelX = Math.max(0.2, Math.min(0.8, (localX - laneLeft) / this.renderer.laneWidth));
      target.tapRelY = Math.max(0.22, Math.min(0.78, (localY - yTop) / th));

      this.combo += 1;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;

      if (grade === 'PERFECT') this.counts.perfect += 1;
      else if (grade === 'GREAT') this.counts.great += 1;
      else this.counts.cool += 1;

      const comboBonus = Math.min(4, Math.floor(this.combo / 25));
      const doubleBonus = target.type === 'double' ? 1 : 0;
      const endlessBonus = this.lap >= 1 ? this.lap : 0;
      this.score += basePts + comboBonus + doubleBonus + endlessBonus;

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

    // Re-touch immunity on freshly cleared lane
    if (nowMs - this.recentLaneHits[lane] < 190) {
      this.renderer.triggerLanePulse(lane, 0.35);
      return;
    }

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

    const firstTime = this.tiles.length > 0 ? this.tiles[0].time : 0;
    if (songTime < firstTime - 0.55 * this.playbackRate) {
      this.renderer.triggerLanePulse(lane, 0.3);
      return;
    }

    this._triggerFail({ tile: null, lane, y: localY, isWrongTap: true });
  }

  _handleLaneUp(inputId, isKeyboard) {
    const map = isKeyboard ? this.activeKeys : this.activePointers;
    const entry = map.get(inputId);
    if (!entry) return;
    map.delete(inputId);

    const tile = entry.tile;
    if (!tile || tile.state !== 'holding') return;

    tile.state = 'hit';
    tile.hitAtMs = performance.now();
    this.recentLaneHits[tile.lane] = tile.hitAtMs;

    if (tile.holdProgress < 0.55) {
      this.conductor.triggerMissDuck(0.22);
    }
  }

  _findRhythmTarget(lane, songTime, localY, baseBeats) {
    let best = null;
    let bestDist = Infinity;
    const earlySongSec = HIT_WINDOWS.earlyTap * this.playbackRate;
    const lateSongSec = HIT_WINDOWS.missLate * this.playbackRate;

    for (let i = 0; i < this.tiles.length; i++) {
      const t = this.tiles[i];
      if (t.state !== 'pending') continue;
      if (t.time > songTime + earlySongSec + 0.2 * this.playbackRate) break;
      if (t.lane !== lane) continue;

      const delta = t.time - songTime;
      const withinTime = delta <= earlySongSec && delta >= -lateSongSec;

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
    let lowestTime = Infinity;
    for (let i = 0; i < this.tiles.length; i++) {
      const t = this.tiles[i];
      if (t.state === 'pending') {
        lowestTime = t.time;
        break;
      }
    }
    if (!isFinite(lowestTime)) return null;

    for (let i = 0; i < this.tiles.length; i++) {
      const t = this.tiles[i];
      if (t.state !== 'pending') continue;
      if (t.time - lowestTime > 0.065 * this.playbackRate) break;
      if (t.lane === lane) {
        const yBottom = this.renderer.beatToY(t.startBeat, this.currentBeat, baseBeats);
        if (yBottom > 0) return t;
      }
    }
    return null;
  }

  /* ==================== FAIL ROLLBACK & RESULTS ==================== */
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
      // Once you've passed the 3rd Star (Flag), you cleared the song even if you eventually miss in Endless!
      const result = this._buildResult(this.stars >= 3);
      if (result.cleared && typeof this.onStageClear === 'function') {
        this.onStageClear(result);
      } else if (typeof this.onGameOver === 'function') {
        this.onGameOver(result);
      }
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
      lap: this.lap,
      playbackRate: this.playbackRate,
      interlude: this.interlude,
      speedBanner: this.speedBanner,
      failState: this.failState
    };
  }
}
