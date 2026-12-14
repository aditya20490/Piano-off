/**
 * Magic Tiles Studio — Core Gameplay Controller
 *
 * Authentic Magic Tiles 3 Mechanics:
 *  - Strictly constant scroll speed within each speed tier
 *  - Tap ANY visible black tile anywhere on screen — never fail for tapping above the line
 *  - Runtime same-lane anti-stack sanitizer guarantees two tiles NEVER fuse in the same lane
 *  - Full Star -> Endless Gap -> Crown live speed-up progression
 *  - Continue / Revive flow: freezes on lowest pending tile with TAP/HOLD prompt, then
 *    instantly resumes audio & scrolling at the exact same speed when tapped
 */

const ENDLESS_GAP_SEC = 8.0;     // Breather gap after 3rd Star
const LOOP_GAP_SEC = 3.5;        // Short breather between Endless laps after Crown 3

const SPEED_TIERS = {
  base: 1.0,
  endlessStart: 1.15,            // Star 3 -> Crown 1
  crown1: 1.28,                  // Crown 1 -> Crown 2
  crown2: 1.42,                  // Crown 2 -> Crown 3
  crown3: 1.55,                  // Lap 2 after Crown 3
  endlessStep: 0.12,             // Additional speed per loop beyond Lap 2
  maxSpeed: 2.15
};

const HIT_WINDOWS = {
  perfect: 0.070,                // ±70 ms wall-clock around judgment line
  great: 0.145,                  // ±145 ms wall-clock
  lineCatchEarly: 0.235,
  lineCatchLate: 0.235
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

    this.displaySongTime = 0;

    this.phase = 'playing';      // 'playing' | 'interlude' | 'waitingContinue'
    this.lap = 0;
    this.playbackRate = 1.0;
    this.interlude = null;
    this.speedBanner = null;
    this.continueTarget = null;

    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.counts = { perfect: 0, great: 0, cool: 0, miss: 0 };
    this.stars = 0;
    this.crowns = 0;
    this.progress = 0;
    this.sectionPhase = 0;

    this.activePointers = new Map();
    this.activeKeys = new Map();
    this.recentLaneHits = new Float64Array(4);

    this.failState = null;

    this._bindEvents();
  }

  _bindEvents() {
    this._onPointerDown = (e) => {
      if (!this.running || this.paused || this.failState || this.ended) return;
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;

      if (this.phase === 'waitingContinue') {
        e.preventDefault();
        try {
          this.canvas.setPointerCapture(e.pointerId);
        } catch {
          // Ignore if capture unsupported
        }
        const lane = this.renderer.laneAtX(e.clientX);
        const local = this.renderer.localCoords(e.clientX, e.clientY);
        this._handleContinueInput(e.pointerId, lane, local.x, local.y, false);
        return;
      }

      if (this.phase !== 'playing') return;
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
      if (Math.abs(local.x - tileCenterX) > this.renderer.laneWidth * 0.92) {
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

      if (this.phase === 'waitingContinue') {
        e.preventDefault();
        const cx = (lane + 0.5) * this.renderer.laneWidth;
        this._handleContinueInput(e.code, lane, cx, this.renderer.hitLineY, true);
        return;
      }

      if (this.phase !== 'playing') return;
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
    this.continueTarget = null;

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
    this.displaySongTime = -leadIn;
    this.renderer.resize();
    this.renderer.resetVisuals();
    this.renderer.render(this._snapshotState(), 0.016);
  }

  _buildLapTiles(lapIndex) {
    const mirror = (lapIndex % 2) === 1;
    const rawTiles = (this.chart.tiles || []).map((t) => ({
      ...t,
      lane: mirror ? (3 - t.lane) : t.lane,
      state: 'pending',
      holdProgress: 0,
      holdStartSongTime: t.time,
      tapRelX: 0.5,
      tapRelY: 0.55,
      hitAtMs: 0
    }));
    this.tiles = this._sanitizeSameLaneStacks(rawTiles);
  }

  _sanitizeSameLaneStacks(tiles) {
    if (!tiles || tiles.length < 2) return tiles;
    tiles.sort((a, b) => (a.time - b.time) || (a.lane - b.lane));

    const bpm = Math.max(40, (this.chart && this.chart.bpm) || 120);
    const baseBeats = Math.max(0.125, (this.chart && this.chart.baseBeats) || 0.5);
    const unitSec = (60 / bpm) * baseBeats;
    const minGapSec = Math.max(0.12, unitSec * 0.45);

    const rows = [];
    let i = 0;
    while (i < tiles.length) {
      const cur = tiles[i];
      if (cur.groupId !== null && i + 1 < tiles.length && tiles[i + 1].groupId === cur.groupId) {
        const pair = [cur, tiles[i + 1]].sort((a, b) => a.lane - b.lane);
        rows.push(pair);
        i += 2;
      } else {
        rows.push([cur]);
        i += 1;
      }
    }

    const lastInLane = [null, null, null, null];
    let prevRowLanes = [];
    const clearance = (lane, tSec) => {
      const prev = lastInLane[lane];
      return prev ? (tSec - prev.endTime) : Infinity;
    };

    for (const row of rows) {
      if (row.length === 2) {
        const [t0, t1] = row;
        const curPair = (t0.lane === 0 || t1.lane === 0) ? [0, 2] : [1, 3];
        const altPair = curPair[0] === 0 ? [1, 3] : [0, 2];

        const curMin = Math.min(clearance(curPair[0], t0.time), clearance(curPair[1], t1.time));
        const altMin = Math.min(clearance(altPair[0], t0.time), clearance(altPair[1], t1.time));

        if (curMin < minGapSec && altMin > curMin) {
          t0.lane = altPair[0];
          t1.lane = altPair[1];
        }

        for (const tk of row) {
          const prev = lastInLane[tk.lane];
          if (prev && tk.time - prev.endTime < minGapSec) {
            const maxEnd = Math.max(prev.time + 0.06, tk.time - minGapSec);
            if (prev.endTime > maxEnd) {
              prev.endTime = Number(maxEnd.toFixed(4));
              prev.duration = Number(Math.max(0.06, prev.endTime - prev.time).toFixed(4));
            }
          }
          lastInLane[tk.lane] = tk;
        }
        prevRowLanes = [t0.lane, t1.lane];
      } else {
        const t = row[0];
        const curClr = clearance(t.lane, t.time);
        const immediateSame = prevRowLanes.includes(t.lane) && curClr < minGapSec * 1.5;

        if (curClr < minGapSec || immediateSame) {
          const prevRef = prevRowLanes.length > 0 ? prevRowLanes[0] : 1;
          const order = prevRef < 2 ? [2, 3, 1, 0] : [1, 0, 2, 3];
          let bestLane = t.lane;
          let bestScore = -Infinity;

          for (const lane of order) {
            if (lane === t.lane) continue;
            const c = clearance(lane, t.time);
            const score =
              (c >= minGapSec ? 100 : 0) +
              (!prevRowLanes.includes(lane) ? 20 : 0) +
              (((lane < 2) !== (prevRef < 2)) ? 4 : 0) +
              Math.min(2.0, c);
            if (score > bestScore) {
              bestScore = score;
              bestLane = lane;
            }
          }
          t.lane = bestLane;
        }

        const prev = lastInLane[t.lane];
        if (prev && t.time - prev.endTime < minGapSec) {
          const maxEnd = Math.max(prev.time + 0.06, t.time - minGapSec);
          if (prev.endTime > maxEnd) {
            prev.endTime = Number(maxEnd.toFixed(4));
            prev.duration = Number(Math.max(0.06, prev.endTime - prev.time).toFixed(4));
          }
        }

        lastInLane[t.lane] = t;
        prevRowLanes = [t.lane];
      }
    }

    return tiles;
  }

  async start() {
    if (!this.chart) return;
    this.ended = false;
    this.paused = false;
    this.failState = null;
    this.continueTarget = null;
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

    this.displaySongTime = this.conductor.getSongTime();
    this.running = true;
    this.lastFrameMs = performance.now();
    this._loop(this.lastFrameMs);
  }

  /* ==================== CONTINUE / REVIVE FLOW ==================== */
  canContinue() {
    if (!this.chart || !this.tiles || this.tiles.length === 0) return false;
    return this.tiles.some(
      (t) => t.state === 'missed' || t.state === 'pending' || (t.state === 'holding' && t.holdProgress < 0.5)
    );
  }

  /**
   * Freezes the playfield right on the lowest unhit tile and highlights it.
   * Audio and scroll stay paused until the player explicitly taps that tile.
   */
  prepareContinue() {
    if (!this.canContinue()) return false;

    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.conductor.onEnded = null;
    this.conductor.stop();

    this.failState = null;
    this.interlude = null;
    this.speedBanner = null;
    this.ended = false;
    this.paused = false;
    this.activePointers.clear();
    this.activeKeys.clear();
    this.recentLaneHits.fill(0);
    this.renderer.wrongTileFlash = null;

    // Restore any missed or interrupted hold tiles cleanly
    for (const t of this.tiles) {
      if (t.state === 'missed') {
        t.state = 'pending';
        t.holdProgress = 0;
      } else if (t.state === 'holding') {
        if (t.holdProgress >= 0.5) {
          t.state = 'hit';
          t.holdProgress = 1;
        } else {
          t.state = 'pending';
          t.holdProgress = 0;
        }
      }
    }

    // Locate the lowest (earliest) pending tile
    const primary = this.tiles.find((t) => t.state === 'pending');
    if (!primary) return false;

    const targetTiles = [primary];
    if (primary.groupId !== null) {
      for (const t of this.tiles) {
        if (t.id !== primary.id && t.groupId === primary.groupId && t.state === 'pending') {
          targetTiles.push(t);
        }
      }
    }

    // Park the lowest pending tile right on the judgment line
    this.displaySongTime = primary.time;
    this.sectionPhase = this._getSectionPhaseAt(this.displaySongTime);
    const duration = Math.max(1, this.chart.duration || this.conductor.getDuration() || 1);
    this._updateMilestones(this.displaySongTime, duration, true);

    this.phase = 'waitingContinue';
    this.continueTarget = {
      primaryTile: primary,
      tiles: targetTiles,
      tileIds: targetTiles.map((t) => t.id),
      isLong: primary.type === 'long',
      isDouble: targetTiles.length > 1,
      elapsed: 0,
      nudge: 0
    };

    this.running = true;
    this.lastFrameMs = performance.now();
    this._loop(this.lastFrameMs);
    return true;
  }

  _handleContinueInput(inputId, lane, localX, localY, isKeyboard) {
    if (!this.continueTarget) return;

    const songTime = this.displaySongTime;
    let matched = null;

    for (const t of this.continueTarget.tiles) {
      if (t.lane !== lane) continue;
      if (isKeyboard) {
        matched = t;
        break;
      }
      const yBottom = this.renderer.timeToY(t.time, songTime, this.chart);
      const yTop = this.renderer.timeToY(t.endTime, songTime, this.chart);
      if (localY >= yTop - 65 && localY <= yBottom + 75) {
        matched = t;
        break;
      }
    }

    // Tapping outside the highlighted tile never fails — gently pulse the target tile to guide the thumb
    if (!matched) {
      this.continueTarget.nudge = 1.0;
      this.renderer.triggerLanePulse(this.continueTarget.primaryTile.lane, 0.75);
      return;
    }

    const resumeTile = this.continueTarget.primaryTile;
    const nowMs = performance.now();
    const map = isKeyboard ? this.activeKeys : this.activePointers;

    // Exit frozen Continue state and register this tap cleanly as PERFECT
    this.continueTarget = null;
    this.phase = 'playing';

    const yBottom = this.renderer.timeToY(matched.time, songTime, this.chart);
    const yTop = this.renderer.timeToY(matched.endTime, songTime, this.chart);
    const th = Math.max(14, yBottom - yTop);
    const laneLeft = lane * this.renderer.laneWidth;

    matched.tapRelX = Math.max(0.2, Math.min(0.8, (localX - laneLeft) / this.renderer.laneWidth));
    matched.tapRelY = Math.max(0.22, Math.min(0.78, (localY - yTop) / th));

    this.combo += 1;
    if (this.combo > this.maxCombo) this.maxCombo = this.combo;
    this.counts.perfect += 1;

    const comboBonus = Math.min(4, Math.floor(this.combo / 25));
    const doubleBonus = matched.type === 'double' ? 1 : 0;
    const endlessBonus = this.lap >= 1 ? this.lap : 0;
    this.score += 3 + comboBonus + doubleBonus + endlessBonus;

    if (matched.type === 'long') {
      matched.state = 'holding';
      matched.holdProgress = 0.08;
      matched.holdStartSongTime = resumeTile.time;
      map.set(inputId, { lane, tile: matched, lastTickSongTime: resumeTile.time });
    } else {
      matched.state = 'hit';
      matched.hitAtMs = nowMs;
      this.recentLaneHits[lane] = nowMs;
      map.set(inputId, { lane, tile: null, lastTickSongTime: resumeTile.time });
    }

    this.renderer.spawnHitFeedback({
      lane,
      y: isKeyboard ? this.renderer.hitLineY : localY,
      grade: 'PERFECT',
      combo: this.combo,
      isLongTick: false
    });

    // Launch audio immediately at the exact same speed & latency-compensated position
    const totalOffsetSec = this.conductor.getHardwareLatencySec() + (this.conductor.manualOffsetMs / 1000);
    const startAtSec = resumeTile.time + totalOffsetSec * this.playbackRate;

    this.conductor.onEnded = () => {
      if (this.running && !this.failState && !this.ended && this.phase === 'playing') {
        this._enterInterlude();
      }
    };

    this.conductor.start({
      playbackRate: this.playbackRate,
      startAtSec
    });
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
      this.displaySongTime = this.conductor.getSongTime();
    }
    this.paused = false;
    this.lastFrameMs = performance.now();
    this._loop(this.lastFrameMs);
  }

  stop() {
    this.running = false;
    this.paused = false;
    this.continueTarget = null;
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

  _getSectionPhaseAt(songTime) {
    if (this.lap >= 1) return 1;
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
    } else if (this.phase === 'waitingContinue') {
      if (this.continueTarget) {
        this.continueTarget.elapsed += dtSec;
        this.continueTarget.nudge = Math.max(0, this.continueTarget.nudge - dtSec * 4.2);
      }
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
    const predicted = this.displaySongTime + dtSec * this.playbackRate;

    if (this.conductor.isPlaying) {
      const hwSongTime = this.conductor.getSongTime();
      const drift = hwSongTime - predicted;
      const maxSmoothDrift = 0.065 * this.playbackRate;
      if (Math.abs(drift) > maxSmoothDrift) {
        this.displaySongTime = hwSongTime;
      } else {
        this.displaySongTime = predicted + drift * 0.25;
      }
    } else {
      this.displaySongTime = predicted;
    }

    const songTime = this.displaySongTime;
    const duration = Math.max(1, this.chart.duration || this.conductor.getDuration() || 1);

    this.sectionPhase = this._getSectionPhaseAt(songTime);
    this._updateMilestones(songTime, duration, false);
    this._updateActiveHolds(songTime);

    const screenH = this.renderer.height;
    const unitH = this.renderer.unitTileHeight;

    for (let i = 0; i < this.tiles.length; i++) {
      const tile = this.tiles[i];
      if (tile.state !== 'pending') continue;

      const yBottom = this.renderer.timeToY(tile.time, songTime, this.chart);
      if (yBottom < screenH - 8) break;

      const yTop = this.renderer.timeToY(tile.endTime, songTime, this.chart);
      const missEdgeY = tile.type === 'long'
        ? Math.max(yTop, yBottom - unitH * 1.15)
        : yTop;

      if (missEdgeY > screenH + 4) {
        this._triggerFail({ tile, lane: tile.lane, y: screenH - 60, isWrongTap: false });
        return;
      }
    }

    const lastTileEnd = this.tiles.length > 0 ? this.tiles[this.tiles.length - 1].endTime : duration;
    const lapEndTime = Math.max(duration - 0.05, lastTileEnd + 0.35);
    const checkTime = this.conductor.isPlaying ? this.conductor.getSongTime() : songTime;
    if (checkTime >= Math.min(duration - 0.04, lapEndTime)) {
      this._enterInterlude();
    }
  }

  _updateMilestones(songTime, duration, silent = false) {
    const lapFrac = Math.max(0, Math.min(1, songTime / duration));

    if (this.lap === 0) {
      this.progress = lapFrac * 0.50;
      if (lapFrac >= 0.33 && this.stars < 1) this.stars = 1;
      if (lapFrac >= 0.66 && this.stars < 2) this.stars = 2;
      if (lapFrac >= 0.985 && this.stars < 3) this.stars = 3;
      return;
    }

    if (this.lap === 1) {
      this.progress = 0.50 + lapFrac * 0.50;

      if (!silent && lapFrac >= 0.33 && this.crowns < 1) {
        this.crowns = 1;
        this._applyLiveSpeedBoost(SPEED_TIERS.crown1, 'CROWN 1');
      }
      if (!silent && lapFrac >= 0.66 && this.crowns < 2) {
        this.crowns = 2;
        this._applyLiveSpeedBoost(SPEED_TIERS.crown2, 'CROWN 2');
      }
      if (!silent && lapFrac >= 0.985 && this.crowns < 3) {
        this.crowns = 3;
      }
      return;
    }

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

    this.displaySongTime += dtSec * this.playbackRate;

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

    const firstTileTime = this.tiles.length > 0 ? this.tiles[0].time : 0;
    const desiredLeadSongSec = 1.35 * this.playbackRate;
    const startAtSec = firstTileTime > desiredLeadSongSec
      ? Math.max(0, firstTileTime - desiredLeadSongSec)
      : -(desiredLeadSongSec - firstTileTime);

    this.displaySongTime = startAtSec;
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
    this.displaySongTime = this.conductor.getSongTime();
  }

  /* ==================== ACTIVE LONG-TILE HOLDS ==================== */
  _updateActiveHolds(songTime) {
    const unitSec = (60 / Math.max(40, this.chart.bpm || 120)) * (this.chart.baseBeats || 0.5);
    const tickStepSec = Math.max(0.08, unitSec * 0.55);

    const processMap = (map) => {
      for (const [id, entry] of map.entries()) {
        const tile = entry.tile;
        if (!tile || tile.state !== 'holding') continue;

        const holdDur = Math.max(0.08, tile.endTime - tile.time);
        const startRef = tile.holdStartSongTime ?? tile.time;
        const frac = Math.max(0.08, Math.min(1, (songTime - startRef) / holdDur));
        tile.holdProgress = Math.max(tile.holdProgress, frac);

        if (songTime - entry.lastTickSongTime >= tickStepSec) {
          entry.lastTickSongTime = songTime;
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
    const songTime = this.displaySongTime;
    const nowMs = performance.now();
    const map = isKeyboard ? this.activeKeys : this.activePointers;

    let target = null;
    if (this.mode === 'classic') {
      target = this._findClassicTarget(lane, songTime, localY);
    } else {
      target = this._findRhythmTarget(lane, songTime, localY);
    }

    if (target) {
      const wallErrSec = Math.abs(songTime - target.time) / this.playbackRate;
      let grade = 'COOL';
      let basePts = 1;

      if (this.mode === 'classic') {
        if (wallErrSec <= 0.10) { grade = 'PERFECT'; basePts = 3; }
        else if (wallErrSec <= 0.19) { grade = 'GREAT'; basePts = 2; }
        else { grade = 'COOL'; basePts = 1; }
      } else {
        if (wallErrSec <= HIT_WINDOWS.perfect) { grade = 'PERFECT'; basePts = 3; }
        else if (wallErrSec <= HIT_WINDOWS.great) { grade = 'GREAT'; basePts = 2; }
        else { grade = 'COOL'; basePts = 1; }
      }

      const yBottom = this.renderer.timeToY(target.time, songTime, this.chart);
      const yTop = this.renderer.timeToY(target.endTime, songTime, this.chart);
      const th = Math.max(14, yBottom - yTop);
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
        target.holdStartSongTime = Math.min(songTime, target.time);
        map.set(inputId, { lane, tile: target, lastTickSongTime: songTime });
      } else {
        target.state = 'hit';
        target.hitAtMs = nowMs;
        this.recentLaneHits[lane] = nowMs;
        map.set(inputId, { lane, tile: null, lastTickSongTime: songTime });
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

    if (nowMs - this.recentLaneHits[lane] < 200) {
      this.renderer.triggerLanePulse(lane, 0.35);
      return;
    }

    for (let i = 0; i < this.tiles.length; i++) {
      const t = this.tiles[i];
      if (t.lane !== lane || t.state !== 'hit') continue;
      const yBottom = this.renderer.timeToY(t.time, songTime, this.chart);
      const yTop = this.renderer.timeToY(t.endTime, songTime, this.chart);
      if (localY >= yTop - 16 && localY <= yBottom + 16) {
        this.renderer.triggerLanePulse(lane, 0.35);
        return;
      }
    }

    const firstTime = this.tiles.length > 0 ? this.tiles[0].time : 0;
    const firstYBottom = this.renderer.timeToY(firstTime, songTime, this.chart);
    if (firstYBottom < 40) {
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

  _findRhythmTarget(lane, songTime, localY) {
    let directHit = null;
    let directHitYBottom = -Infinity;

    let timingHit = null;
    let timingHitDist = Infinity;

    const earlySongSec = HIT_WINDOWS.lineCatchEarly * this.playbackRate;
    const lateSongSec = HIT_WINDOWS.lineCatchLate * this.playbackRate;

    for (let i = 0; i < this.tiles.length; i++) {
      const t = this.tiles[i];
      if (t.state !== 'pending') continue;

      const yBottom = this.renderer.timeToY(t.time, songTime, this.chart);
      if (yBottom < -24) break;
      if (t.lane !== lane) continue;

      const yTop = this.renderer.timeToY(t.endTime, songTime, this.chart);
      if (yTop > this.renderer.height + 32) continue;

      if (localY >= yTop - 30 && localY <= yBottom + 36) {
        if (yBottom > directHitYBottom) {
          directHitYBottom = yBottom;
          directHit = t;
        }
      }

      const delta = t.time - songTime;
      if (delta <= earlySongSec && delta >= -lateSongSec) {
        const dist = Math.abs(delta);
        if (dist < timingHitDist) {
          timingHitDist = dist;
          timingHit = t;
        }
      }
    }

    return directHit || timingHit;
  }

  _findClassicTarget(lane, songTime, localY) {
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
        const yBottom = this.renderer.timeToY(t.time, songTime, this.chart);
        if (yBottom > 0) return t;
      }
    }

    for (let i = 0; i < this.tiles.length; i++) {
      const t = this.tiles[i];
      if (t.state !== 'pending') continue;
      const yBottom = this.renderer.timeToY(t.time, songTime, this.chart);
      if (yBottom < -24) break;
      if (t.lane !== lane) continue;
      const yTop = this.renderer.timeToY(t.endTime, songTime, this.chart);
      if (localY >= yTop - 24 && localY <= yBottom + 30) return t;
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
    const unitSec = (60 / Math.max(40, this.chart.bpm || 120)) * baseBeats;
    const rollbackSec = isWrongTap ? 0 : unitSec * 0.9;

    this.failState = {
      tileId: tile ? tile.id : null,
      isWrongTap,
      elapsed: 0,
      rollbackDur: 0.32,
      totalDur: 0.92,
      startSongTime: this.displaySongTime,
      targetSongTime: this.displaySongTime - rollbackSec
    };
  }

  _updateFailRollback(dtSec) {
    const fs = this.failState;
    fs.elapsed += dtSec;

    if (fs.rollbackDur > 0 && fs.startSongTime !== fs.targetSongTime) {
      const t = Math.min(1, fs.elapsed / fs.rollbackDur);
      const ease = 1 - Math.pow(1 - t, 3);
      this.displaySongTime = fs.startSongTime + (fs.targetSongTime - fs.startSongTime) * ease;
    }

    if (fs.elapsed >= fs.totalDur && !this.ended) {
      this.ended = true;
      this.running = false;
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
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
      canContinue: this.canContinue(),
      playbackRate: this.playbackRate,
      lap: this.lap,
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
      songTime: this.displaySongTime,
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
      continueTarget: this.continueTarget,
      failState: this.failState
    };
  }
}
