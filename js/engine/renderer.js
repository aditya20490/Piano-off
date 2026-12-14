/**
 * Magic Tiles Studio — Pixel-Accurate Magic Tiles 3 Canvas Renderer
 *
 * Includes:
 *  - Constant-velocity song-time projection (zero rubber-band speed wobble)
 *  - 2-Phase Dynamic Background (Blue/Violet Diamonds -> Pink/Magenta Notes)
 *  - 3-Star + Flag + 3-Crown golden progress bar, Endless interlude & Crown speed banners
 *  - Continue / Revive spotlight: dims playfield slightly and highlights the lowest pending
 *    tile with a pulsing glow frame, bouncing chevron arrow, and TAP / HOLD prompt
 */

const PHASE0_STOPS = [
  [106, 198, 255],
  [118, 152, 255],
  [184, 108, 255]
];

const PHASE1_STOPS = [
  [255, 122, 217],
  [234, 102, 216],
  [152, 78, 224]
];

export class MagicTilesRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });

    this.width = 390;
    this.height = 844;
    this.dpr = 1;
    this.laneWidth = this.width / 4;
    this.hitLineY = this.height * 0.75;
    this.unitTileHeight = this.height * 0.235;
    this.hitAnchorOffset = Math.round(this.unitTileHeight * 0.30);

    this.particlesEnabled = true;

    this.phaseBlend = 0;
    this.bgTime = 0;
    this.scorePop = 0;
    this.hitLineFlash = 0;
    this.laneGlows = new Float32Array(4);

    this.diamonds = [];
    this.musicNotes = [];
    this.sparkles = [];

    this.shards = [];
    this.ripples = [];
    this.judgmentPopup = null;
    this.wrongTileFlash = null;

    this.resize();
    this._initAmbientProps();
  }

  setParticlesEnabled(enabled) {
    this.particlesEnabled = Boolean(enabled);
  }

  resize() {
    const parent = this.canvas.parentElement || document.body;
    const rect = parent.getBoundingClientRect();
    this.width = Math.max(280, Math.round(rect.width || window.innerWidth));
    this.height = Math.max(480, Math.round(rect.height || window.innerHeight));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    this.laneWidth = this.width / 4;
    this.hitLineY = Math.round(this.height * 0.75);
    this.unitTileHeight = Math.round(this.height * 0.235);
    this.hitAnchorOffset = Math.round(this.unitTileHeight * 0.30);
  }

  resetVisuals() {
    this.phaseBlend = 0;
    this.scorePop = 0;
    this.hitLineFlash = 0;
    this.laneGlows.fill(0);
    this.shards.length = 0;
    this.ripples.length = 0;
    this.judgmentPopup = null;
    this.wrongTileFlash = null;
  }

  _initAmbientProps() {
    this.diamonds = [];
    for (let i = 0; i < 8; i++) {
      this.diamonds.push({
        x: Math.random(),
        y: Math.random(),
        size: 0.16 + Math.random() * 0.24,
        speedY: 0.012 + Math.random() * 0.018,
        alpha: 0.045 + Math.random() * 0.065,
        strokeOnly: i % 3 === 0
      });
    }

    const glyphs = ['♪', '♫', '♪', '♬'];
    this.musicNotes = [];
    for (let i = 0; i < 10; i++) {
      this.musicNotes.push({
        x: 0.06 + Math.random() * 0.88,
        y: Math.random(),
        size: 28 + Math.random() * 44,
        speedY: 0.032 + Math.random() * 0.035,
        swayPhase: Math.random() * Math.PI * 2,
        swayAmp: 8 + Math.random() * 14,
        rot: (Math.random() - 0.5) * 0.45,
        alpha: 0.12 + Math.random() * 0.14,
        glyph: glyphs[i % glyphs.length]
      });
    }

    this.sparkles = [];
    for (let i = 0; i < 18; i++) {
      this.sparkles.push({
        x: Math.random(),
        y: Math.random(),
        r: 1.5 + Math.random() * 2.5,
        speedY: 0.02 + Math.random() * 0.035,
        phase: Math.random() * Math.PI * 2
      });
    }
  }

  getPxPerSongSec(chart) {
    const bpm = Math.max(40, (chart && chart.bpm) || 120);
    const baseBeats = Math.max(0.125, (chart && chart.baseBeats) || 0.5);
    return ((bpm / 60) / baseBeats) * this.unitTileHeight;
  }

  timeToY(t, songTime, chart) {
    const pxPerSongSec = this.getPxPerSongSec(chart);
    return this.hitLineY + this.hitAnchorOffset - (t - songTime) * pxPerSongSec;
  }

  laneAtX(clientX) {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const lane = Math.floor(x / (rect.width / 4));
    return Math.max(0, Math.min(3, lane));
  }

  localCoords(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: clientX - rect.left,
      y: clientY - rect.top
    };
  }

  triggerScorePop() {
    this.scorePop = 1.0;
  }

  triggerLanePulse(lane, strength = 1.0) {
    if (lane >= 0 && lane < 4) {
      this.laneGlows[lane] = Math.max(this.laneGlows[lane], strength);
    }
  }

  spawnHitFeedback({ lane, y, grade, combo, isLongTick = false }) {
    this.triggerScorePop();
    this.triggerLanePulse(lane, isLongTick ? 0.55 : 1.0);
    this.hitLineFlash = Math.max(this.hitLineFlash, grade === 'PERFECT' ? 1.0 : 0.55);

    const cx = (lane + 0.5) * this.laneWidth;
    const cy = typeof y === 'number' ? y : this.hitLineY;

    if (!isLongTick) {
      this.judgmentPopup = {
        grade,
        combo,
        age: 0,
        duration: 0.62
      };

      if (this.particlesEnabled) {
        this.ripples.push({
          x: cx,
          y: cy,
          r: 8,
          maxR: this.laneWidth * 0.56,
          age: 0,
          duration: 0.34,
          color: grade === 'PERFECT' ? '#ffffff' : grade === 'GREAT' ? '#4de0ff' : '#52ffd5'
        });

        const popupX = this.width * 0.5;
        const popupY = this.height * 0.215;

        const shardCount = grade === 'PERFECT' ? 11 : 6;
        for (let i = 0; i < shardCount; i++) {
          const angle = (Math.PI * 2 * i) / shardCount + (Math.random() - 0.5) * 0.4;
          const speed = 55 + Math.random() * 115;
          this.shards.push({
            x: popupX + (Math.random() - 0.5) * 90,
            y: popupY + (Math.random() - 0.5) * 20,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed - 18,
            size: 5 + Math.random() * 10,
            rot: Math.random() * Math.PI * 2,
            vRot: (Math.random() - 0.5) * 6,
            age: 0,
            duration: 0.42 + Math.random() * 0.24,
            shape: grade === 'PERFECT' ? 'tri' : 'diamond',
            color: grade === 'PERFECT'
              ? (i % 3 === 0 ? 'rgba(255,234,158,0.85)' : 'rgba(255,255,255,0.78)')
              : grade === 'GREAT'
                ? 'rgba(110,235,255,0.82)'
                : 'rgba(115,255,222,0.82)'
          });
        }

        for (let i = 0; i < 6; i++) {
          const angle = -Math.PI * Math.random();
          const speed = 60 + Math.random() * 90;
          this.shards.push({
            x: cx + (Math.random() - 0.5) * (this.laneWidth * 0.55),
            y: cy,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            size: 3 + Math.random() * 4.5,
            rot: Math.random() * Math.PI,
            vRot: (Math.random() - 0.5) * 8,
            age: 0,
            duration: 0.32 + Math.random() * 0.16,
            shape: 'diamond',
            color: 'rgba(255,255,255,0.88)'
          });
        }
      }
    }
  }

  spawnWrongTileFlash(lane, y) {
    this.wrongTileFlash = {
      lane,
      y: Math.max(this.unitTileHeight * 0.5, Math.min(this.height - this.unitTileHeight * 0.5, y)),
      age: 0
    };
  }

  render(state, dtSec) {
    const dt = Math.min(0.05, Math.max(0.001, dtSec || 0.016));
    const ambientRate = state.continueTarget ? 0.35 : (state.playbackRate || 1.0);
    this.bgTime += dt * ambientRate;

    const targetPhase = state.sectionPhase ? 1 : 0;
    this.phaseBlend += (targetPhase - this.phaseBlend) * Math.min(1, dt * 2.2);

    this.scorePop = Math.max(0, this.scorePop - dt * 5.2);
    this.hitLineFlash = Math.max(0, this.hitLineFlash - dt * 3.8);
    for (let i = 0; i < 4; i++) {
      this.laneGlows[i] = Math.max(0, this.laneGlows[i] - dt * 4.5);
    }

    const ctx = this.ctx;

    this._drawBackground(ctx, dt, ambientRate);
    this._drawLanes(ctx);
    this._drawJudgmentLine(ctx, state.mode);

    if (state.chart && state.tiles) {
      this._drawTiles(ctx, state);
    }

    if (this.wrongTileFlash) {
      this.wrongTileFlash.age += dt;
      this._drawWrongTileFlash(ctx);
    }

    if (this.particlesEnabled) {
      this._updateAndDrawEffects(ctx, dt);
    }

    this._drawProgressHUD(ctx, state);
    this._drawScoreAndJudgment(ctx, state, dt);
    this._drawEndlessAndSpeedBanners(ctx, state);

    if (state.continueTarget) {
      this._drawContinuePromptBanner(ctx, state);
    }
  }

  _drawBackground(ctx, dt, speedMult) {
    const w = this.width;
    const h = this.height;
    const b = this.phaseBlend;

    const c0 = lerpRgb(PHASE0_STOPS[0], PHASE1_STOPS[0], b);
    const c1 = lerpRgb(PHASE0_STOPS[1], PHASE1_STOPS[1], b);
    const c2 = lerpRgb(PHASE0_STOPS[2], PHASE1_STOPS[2], b);

    const grad = ctx.createLinearGradient(0, 0, w * 0.85, h);
    grad.addColorStop(0, c0);
    grad.addColorStop(0.52, c1);
    grad.addColorStop(1, c2);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    const sheen = ctx.createRadialGradient(w * 0.45, h * 0.36, 10, w * 0.45, h * 0.36, w * 0.95);
    sheen.addColorStop(0, `rgba(255,255,255,${0.16 + b * 0.06})`);
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    for (const d of this.diamonds) {
      d.y += d.speedY * speedMult * dt;
      if (d.y > 1.25) {
        d.y = -0.25;
        d.x = Math.random();
      }
      const px = d.x * w;
      const py = d.y * h;
      const side = d.size * w;

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(Math.PI / 4);
      if (d.strokeOnly) {
        ctx.strokeStyle = `rgba(255, 255, 255, ${d.alpha * 1.4})`;
        ctx.lineWidth = 2;
        ctx.strokeRect(-side * 0.5, -side * 0.5, side, side);
      } else {
        ctx.fillStyle = `rgba(255, 255, 255, ${d.alpha})`;
        ctx.fillRect(-side * 0.5, -side * 0.5, side, side);
      }
      ctx.restore();
    }
    ctx.restore();

    if (this.particlesEnabled && b > 0.04) {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const n of this.musicNotes) {
        n.y -= n.speedY * speedMult * dt;
        if (n.y < -0.1) {
          n.y = 1.1;
          n.x = 0.06 + Math.random() * 0.88;
        }
        const px = n.x * w + Math.sin(this.bgTime * 1.6 + n.swayPhase) * n.swayAmp;
        const py = n.y * h;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(n.rot + Math.sin(this.bgTime + n.swayPhase) * 0.08);
        ctx.font = `700 ${Math.round(n.size)}px sans-serif`;
        ctx.fillStyle = `rgba(255, 255, 255, ${(n.alpha * b).toFixed(3)})`;
        ctx.fillText(n.glyph, 0, 0);
        ctx.restore();
      }
      ctx.restore();
    }

    if (this.particlesEnabled) {
      ctx.save();
      for (const s of this.sparkles) {
        s.y += s.speedY * speedMult * dt;
        if (s.y > 1.04) {
          s.y = -0.04;
          s.x = Math.random();
        }
        const twinkle = 0.22 + 0.32 * Math.sin(this.bgTime * 3.1 + s.phase);
        ctx.fillStyle = `rgba(255,255,255,${twinkle.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  _drawLanes(ctx) {
    const w = this.width;
    const h = this.height;
    const lw = this.laneWidth;

    const botGrad = ctx.createLinearGradient(0, this.hitLineY, 0, h);
    botGrad.addColorStop(0, 'rgba(255,255,255,0.08)');
    botGrad.addColorStop(1, 'rgba(25,14,55,0.12)');
    ctx.fillStyle = botGrad;
    ctx.fillRect(0, this.hitLineY, w, h - this.hitLineY);

    for (let i = 0; i < 4; i++) {
      const g = this.laneGlows[i];
      if (g > 0.01) {
        const lGrad = ctx.createLinearGradient(0, this.hitLineY - this.unitTileHeight * 1.4, 0, h);
        lGrad.addColorStop(0, 'rgba(255,255,255,0)');
        lGrad.addColorStop(0.65, `rgba(255,255,255,${(g * 0.22).toFixed(3)})`);
        lGrad.addColorStop(1, `rgba(190,242,255,${(g * 0.14).toFixed(3)})`);
        ctx.fillStyle = lGrad;
        ctx.fillRect(i * lw, 0, lw, h);
      }
    }

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < 4; i++) {
      const x = Math.round(i * lw) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    ctx.stroke();
  }

  _drawJudgmentLine(ctx, mode) {
    const w = this.width;
    const y = this.hitLineY;
    const alphaBoost = this.hitLineFlash * 0.25;
    const baseAlpha = mode === 'classic' ? 0.35 : 0.85;

    const glowH = 18 + this.hitLineFlash * 10;
    const g = ctx.createLinearGradient(0, y - glowH, 0, y + glowH);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.5, `rgba(255,255,255,${Math.min(0.62, baseAlpha * 0.42 + alphaBoost)})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, y - glowH, w, glowH * 2);

    ctx.fillStyle = `rgba(255,255,255,${Math.min(1, baseAlpha + alphaBoost)})`;
    ctx.fillRect(0, y - 1, w, 2);
  }

  _drawTiles(ctx, state) {
    const { tiles, songTime, chart, failState, continueTarget } = state;
    const lw = this.laneWidth;
    const h = this.height;
    const padX = 1;
    const targetIds = continueTarget ? continueTarget.tileIds : null;
    const deferredTargets = [];

    for (let i = 0; i < tiles.length; i++) {
      const tile = tiles[i];
      const yBottom = this.timeToY(tile.time, songTime, chart);
      const yTop = this.timeToY(tile.endTime, songTime, chart);

      if (yBottom < -40 || yTop > h + 40) continue;

      const x = tile.lane * lw + padX;
      const tw = lw - padX * 2;
      const th = Math.max(14, yBottom - yTop);

      if (targetIds && targetIds.includes(tile.id)) {
        deferredTargets.push({ tile, x, yTop, tw, th });
        continue;
      }

      const isFailedTile = failState && failState.tileId === tile.id;

      if (tile.type === 'long') {
        this._drawLongTile(ctx, tile, x, yTop, tw, th, isFailedTile, failState);
      } else {
        this._drawNormalTile(ctx, tile, x, yTop, tw, th, isFailedTile, failState);
      }
    }

    // If waiting for Continue tap, subtly dim background tiles and spotlight the lowest target tile(s)
    if (continueTarget && deferredTargets.length > 0) {
      ctx.fillStyle = 'rgba(8, 11, 26, 0.28)';
      ctx.fillRect(0, 0, this.width, this.height);

      for (const item of deferredTargets) {
        if (item.tile.type === 'long') {
          this._drawLongTile(ctx, item.tile, item.x, item.yTop, item.tw, item.th, false, null);
        } else {
          this._drawNormalTile(ctx, item.tile, item.x, item.yTop, item.tw, item.th, false, null);
        }
        this._drawContinueTileHighlight(ctx, item, continueTarget);
      }
    }
  }

  _drawContinueTileHighlight(ctx, { tile, x, yTop, tw, th }, continueTarget) {
    const t = continueTarget.elapsed || 0;
    const pulse = 0.5 + 0.5 * Math.sin(t * 6.0);
    const nudge = continueTarget.nudge || 0;
    const cx = x + tw * 0.5;
    const cy = tile.type === 'long' ? yTop + th - Math.min(th * 0.42, 72) : yTop + th * 0.5;

    ctx.save();

    // Expanding luminous halo pulse behind/around the target tile
    ctx.shadowColor = nudge > 0.1 ? '#ffd847' : '#22e2ff';
    ctx.shadowBlur = 16 + pulse * 14 + nudge * 12;
    ctx.strokeStyle = nudge > 0.1 ? '#ffe36e' : `rgba(82, 236, 255, ${0.78 + pulse * 0.22})`;
    ctx.lineWidth = 3.5 + nudge * 2;
    ctx.strokeRect(x + 1.5, yTop + 1.5, tw - 3, th - 3);

    // Subtle glowing inner sheen
    const sheen = ctx.createLinearGradient(x, yTop, x, yTop + th);
    sheen.addColorStop(0, `rgba(34, 226, 255, ${0.14 + pulse * 0.14})`);
    sheen.addColorStop(1, `rgba(255, 216, 71, ${0.08 + pulse * 0.10})`);
    ctx.shadowBlur = 0;
    ctx.fillStyle = sheen;
    ctx.fillRect(x + 2, yTop + 2, tw - 4, th - 4);

    // Crisp "TAP" / "HOLD" label right inside the tile
    const label = tile.type === 'long' ? 'HOLD' : 'TAP';
    const scale = 1 + pulse * 0.08 + nudge * 0.14;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    ctx.font = `900 ${Math.round(Math.min(24, tw * 0.27))}px "Titillium Web", -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = 'rgba(34, 226, 255, 0.9)';
    ctx.shadowBlur = 10;
    ctx.fillText(label, 0, 0);
    ctx.restore();

    // Bouncing downward pointer chevron right above the target tile
    const bounceY = Math.sin(t * 7.2) * 6;
    const arrowY = Math.max(120, yTop - 20 + bounceY);
    ctx.fillStyle = '#ffe36e';
    ctx.shadowColor = 'rgba(255, 216, 71, 0.85)';
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.moveTo(cx, arrowY + 11);
    ctx.lineTo(cx - 11, arrowY - 3);
    ctx.lineTo(cx + 11, arrowY - 3);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  _drawContinuePromptBanner(ctx, state) {
    const ct = state.continueTarget;
    if (!ct) return;

    const cx = this.width * 0.5;
    const y = Math.max(185, this.height * 0.30);
    const rate = state.playbackRate || 1.0;

    const mainText = ct.isLong
      ? 'HOLD HIGHLIGHTED TILE TO CONTINUE'
      : ct.isDouble
        ? 'TAP HIGHLIGHTED TILES TO CONTINUE'
        : 'TAP HIGHLIGHTED TILE TO CONTINUE';
    const subText = rate > 1.01 ? `RESUMING AT ${rate.toFixed(2)}× SPEED` : 'RESUMING AT NORMAL SPEED';

    ctx.save();
    ctx.font = '900 13px "Titillium Web", -apple-system, sans-serif';
    const boxW = Math.min(this.width - 28, Math.max(230, ctx.measureText(mainText).width + 36));
    const boxH = 54;

    ctx.fillStyle = 'rgba(10, 14, 30, 0.86)';
    this._roundRect(ctx, cx - boxW * 0.5, y - boxH * 0.5, boxW, boxH, 16);
    ctx.fill();
    ctx.strokeStyle = 'rgba(82, 236, 255, 0.72)';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(mainText, cx, y - 9);

    ctx.font = '800 11px "Titillium Web", -apple-system, sans-serif';
    ctx.fillStyle = '#ffe36e';
    ctx.fillText(subText, cx, y + 11);
    ctx.restore();
  }

  _drawNormalTile(ctx, tile, x, yTop, tw, th, isFailedTile, failState) {
    if (isFailedTile) {
      const pulse = 0.55 + 0.45 * Math.sin((failState.elapsed || 0) * 26);
      ctx.fillStyle = `rgba(255, 36, 66, ${0.78 + pulse * 0.22})`;
      ctx.fillRect(x, yTop, tw, th);
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.45 + pulse * 0.5})`;
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 1, yTop + 1, tw - 2, th - 2);
      return;
    }

    if (tile.state === 'hit') {
      ctx.fillStyle = 'rgba(54, 48, 82, 0.40)';
      ctx.fillRect(x, yTop, tw, th);

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, yTop + 0.5, tw - 1, th - 1);

      const dotX = x + tw * (tile.tapRelX ?? 0.5);
      const dotY = yTop + th * (tile.tapRelY ?? 0.55);
      ctx.fillStyle = 'rgba(235, 240, 255, 0.72)';
      ctx.beginPath();
      ctx.arc(dotX, dotY, Math.max(7, tw * 0.105), 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      return;
    }

    ctx.fillStyle = '#000000';
    ctx.fillRect(x, yTop, tw, th);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(x, yTop, tw, 1.5);

    if (tile.type === 'double') {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.fillRect(x + tw * 0.22, yTop + th - 6, tw * 0.56, 2.5);
    }
  }

  _drawLongTile(ctx, tile, x, yTop, tw, th, isFailedTile, failState) {
    const cx = x + tw * 0.5;
    const circleR = Math.min(13, tw * 0.145);
    const circleY = yTop + th - Math.min(th * 0.25, 36);
    const lineTopY = yTop + 18;

    if (isFailedTile) {
      const pulse = 0.55 + 0.45 * Math.sin((failState.elapsed || 0) * 26);
      ctx.fillStyle = `rgba(255, 36, 66, ${0.78 + pulse * 0.22})`;
      ctx.fillRect(x, yTop, tw, th);
      return;
    }

    if (tile.state === 'hit') {
      ctx.fillStyle = 'rgba(54, 48, 82, 0.36)';
      ctx.fillRect(x, yTop, tw, th);
    } else {
      const baseGrad = ctx.createLinearGradient(0, yTop + th, 0, yTop);
      baseGrad.addColorStop(0, '#000000');
      baseGrad.addColorStop(0.72, '#081022');
      baseGrad.addColorStop(1, '#12284a');
      ctx.fillStyle = baseGrad;
      ctx.fillRect(x, yTop, tw, th);
    }

    const fillFrac = Math.max(0, Math.min(1, tile.holdProgress || 0));
    if (fillFrac > 0.01) {
      const fillH = Math.max(24, th * fillFrac);
      const fillTopY = yTop + th - fillH;
      const inset = 3;
      const fw = tw - inset * 2;
      const domeR = Math.min(fw * 0.5, fillH * 0.5, 42);

      const liqGrad = ctx.createLinearGradient(0, yTop + th, 0, fillTopY);
      if (tile.state === 'hit') {
        liqGrad.addColorStop(0, 'rgba(30, 144, 255, 0.38)');
        liqGrad.addColorStop(1, 'rgba(34, 226, 255, 0.46)');
      } else {
        liqGrad.addColorStop(0, '#006eff');
        liqGrad.addColorStop(0.55, '#0db8ff');
        liqGrad.addColorStop(1, '#4ff0ff');
      }

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x + inset, yTop + th);
      ctx.lineTo(x + inset, fillTopY + domeR);
      ctx.quadraticCurveTo(x + inset, fillTopY, x + inset + domeR, fillTopY);
      ctx.lineTo(x + inset + fw - domeR, fillTopY);
      ctx.quadraticCurveTo(x + inset + fw, fillTopY, x + inset + fw, fillTopY + domeR);
      ctx.lineTo(x + inset + fw, yTop + th);
      ctx.closePath();
      ctx.fillStyle = liqGrad;
      ctx.fill();

      if (tile.state === 'holding') {
        ctx.strokeStyle = 'rgba(215, 252, 255, 0.9)';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }
      ctx.restore();
    }

    const guideAlpha = tile.state === 'hit' ? 0.35 : 0.92;
    ctx.strokeStyle = `rgba(255, 255, 255, ${guideAlpha})`;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(cx, Math.min(circleY - circleR, yTop + th - 10));
    ctx.lineTo(cx, Math.min(circleY - circleR, lineTopY));
    ctx.stroke();

    if (lineTopY < circleY - circleR - 6) {
      ctx.fillStyle = `rgba(255, 255, 255, ${guideAlpha})`;
      ctx.beginPath();
      ctx.arc(cx, lineTopY, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.beginPath();
    ctx.arc(cx, circleY, circleR, 0, Math.PI * 2);
    if (tile.state === 'holding') {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
      ctx.fill();
    } else {
      ctx.strokeStyle = `rgba(255, 255, 255, ${guideAlpha})`;
      ctx.lineWidth = 2.8;
      ctx.stroke();
    }
  }

  _drawWrongTileFlash(ctx) {
    const f = this.wrongTileFlash;
    const pulse = 0.55 + 0.45 * Math.sin(f.age * 26);
    const x = f.lane * this.laneWidth + 1;
    const tw = this.laneWidth - 2;
    const th = this.unitTileHeight;
    const yTop = f.y - th * 0.5;

    ctx.fillStyle = `rgba(255, 38, 66, ${0.72 + pulse * 0.24})`;
    ctx.fillRect(x, yTop, tw, th);
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, yTop + 1, tw - 2, th - 2);
  }

  _updateAndDrawEffects(ctx, dt) {
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const r = this.ripples[i];
      r.age += dt;
      if (r.age >= r.duration) {
        this.ripples.splice(i, 1);
        continue;
      }
      const t = r.age / r.duration;
      const radius = r.r + (r.maxR - r.r) * (1 - Math.pow(1 - t, 3));
      const alpha = (1 - t) * 0.55;
      ctx.save();
      ctx.strokeStyle = r.color;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = 3 * (1 - t) + 1;
      ctx.beginPath();
      ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    for (let i = this.shards.length - 1; i >= 0; i--) {
      const p = this.shards[i];
      p.age += dt;
      if (p.age >= p.duration) {
        this.shards.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.94;
      p.vy *= 0.94;
      p.rot += p.vRot * dt;

      const t = p.age / p.duration;
      const alpha = 1 - t * t;
      const sz = p.size * (1 - t * 0.35);

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;

      ctx.beginPath();
      if (p.shape === 'tri') {
        ctx.moveTo(0, -sz);
        ctx.lineTo(sz * 0.85, sz * 0.7);
        ctx.lineTo(-sz * 0.85, sz * 0.7);
      } else {
        ctx.moveTo(0, -sz);
        ctx.lineTo(sz * 0.7, 0);
        ctx.lineTo(0, sz);
        ctx.lineTo(-sz * 0.7, 0);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  _drawProgressHUD(ctx, state) {
    const w = this.width;
    const barY = Math.max(30, this.height * 0.056);
    const leftX = 24;
    const rightX = w - 64;
    const barW = Math.max(140, rightX - leftX);
    const progress = Math.max(0, Math.min(1, state.progress || 0));

    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.36)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(leftX, barY);
    ctx.lineTo(rightX, barY);
    ctx.stroke();

    if (progress > 0.002) {
      const fillX = leftX + barW * progress;
      const fillGrad = ctx.createLinearGradient(leftX, barY, fillX, barY);
      fillGrad.addColorStop(0, '#ffae2b');
      fillGrad.addColorStop(0.7, '#ffe052');
      fillGrad.addColorStop(1, '#ffffff');
      ctx.strokeStyle = fillGrad;
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.moveTo(leftX, barY);
      ctx.lineTo(fillX, barY);
      ctx.stroke();

      const tipGlow = ctx.createRadialGradient(fillX, barY, 1, fillX, barY, 12);
      tipGlow.addColorStop(0, 'rgba(255, 255, 255, 0.98)');
      tipGlow.addColorStop(0.45, 'rgba(255, 214, 70, 0.65)');
      tipGlow.addColorStop(1, 'rgba(255, 214, 70, 0)');
      ctx.fillStyle = tipGlow;
      ctx.beginPath();
      ctx.arc(fillX, barY, 12, 0, Math.PI * 2);
      ctx.fill();
    }

    const stars = state.stars || 0;
    const crowns = state.crowns || 0;
    const nodeFracs = [0.165, 0.33, 0.50, 0.665, 0.83, 0.99];

    for (let i = 0; i < 6; i++) {
      const nx = leftX + barW * nodeFracs[i];
      if (i < 3) {
        const earned = stars >= i + 1;
        this._drawStarIcon(ctx, nx, barY, 9.5, earned);
        if (i === 2) {
          this._drawFlagMarker(ctx, nx, barY + 13);
        }
      } else {
        const earned = crowns >= (i - 2);
        this._drawCrownIcon(ctx, nx, barY, 9.5, earned);
      }
    }

    if ((state.lap || 0) >= 1) {
      const rate = state.playbackRate || 1.15;
      const badgeText = `ENDLESS ${rate.toFixed(2)}×`;
      ctx.font = '800 11px "Titillium Web", -apple-system, sans-serif';
      const tw = ctx.measureText(badgeText).width + 16;
      const bx = leftX;
      const by = barY + 16;

      ctx.fillStyle = 'rgba(12, 14, 28, 0.52)';
      this._roundRect(ctx, bx, by, tw, 20, 10);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 216, 71, 0.65)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#ffe26a';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeText, bx + 8, by + 10.5);
    }

    ctx.restore();
  }

  _drawStarIcon(ctx, cx, cy, r, earned) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const rad = i % 2 === 0 ? r : r * 0.46;
      const angle = (Math.PI / 5) * i - Math.PI / 2;
      const x = Math.cos(angle) * rad;
      const y = Math.sin(angle) * rad;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();

    if (earned) {
      ctx.shadowColor = 'rgba(255, 210, 48, 0.9)';
      ctx.shadowBlur = 10;
      ctx.fillStyle = '#ffd847';
    } else {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    }
    ctx.fill();
    ctx.restore();
  }

  _drawCrownIcon(ctx, cx, cy, r, earned) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.beginPath();
    ctx.moveTo(-r, r * 0.55);
    ctx.lineTo(-r * 1.08, -r * 0.45);
    ctx.lineTo(-r * 0.45, r * 0.05);
    ctx.lineTo(0, -r * 0.72);
    ctx.lineTo(r * 0.45, r * 0.05);
    ctx.lineTo(r * 1.08, -r * 0.45);
    ctx.lineTo(r, r * 0.55);
    ctx.closePath();

    if (earned) {
      ctx.shadowColor = 'rgba(255, 210, 48, 0.92)';
      ctx.shadowBlur = 10;
      ctx.fillStyle = '#ffd847';
    } else {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    }
    ctx.fill();
    ctx.restore();
  }

  _drawFlagMarker(ctx, cx, topY) {
    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.fillStyle = '#ffffff';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(cx, topY);
    ctx.lineTo(cx, topY + 13);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx, topY);
    ctx.lineTo(cx + 9, topY + 3.8);
    ctx.lineTo(cx, topY + 7.5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  _drawScoreAndJudgment(ctx, state, dt) {
    const cx = this.width * 0.5;
    const scoreY = Math.max(96, this.height * 0.145);

    const scale = 1 + this.scorePop * 0.14;
    ctx.save();
    ctx.translate(cx, scoreY);
    ctx.scale(scale, scale);
    ctx.font = `900 ${Math.round(Math.min(54, this.width * 0.125))}px "Titillium Web", -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(30, 15, 70, 0.32)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 3;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(String(state.score || 0), 0, 0);
    ctx.restore();

    if (this.judgmentPopup) {
      const jp = this.judgmentPopup;
      jp.age += dt;
      if (jp.age >= jp.duration) {
        this.judgmentPopup = null;
        return;
      }

      const t = jp.age / jp.duration;
      let popScale = 1.0;
      if (t < 0.14) {
        popScale = 0.65 + (t / 0.14) * 0.48;
      } else if (t < 0.26) {
        popScale = 1.13 - ((t - 0.14) / 0.12) * 0.13;
      }
      const alpha = t > 0.72 ? Math.max(0, 1 - (t - 0.72) / 0.28) : 1;

      const py = scoreY + Math.max(46, this.height * 0.062);
      const fontSize = Math.round(Math.min(36, this.width * 0.088));

      ctx.save();
      ctx.translate(cx, py);
      ctx.scale(popScale, popScale);
      ctx.globalAlpha = alpha;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `900 ${fontSize}px "Titillium Web", -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.lineJoin = 'round';

      ctx.shadowColor = 'rgba(255, 255, 255, 0.65)';
      ctx.shadowBlur = 10;
      ctx.lineWidth = 5;
      ctx.strokeStyle = '#ffffff';
      ctx.strokeText(jp.grade, 0, 0);

      const textGrad = ctx.createLinearGradient(-70, -16, 70, 18);
      if (jp.grade === 'PERFECT') {
        textGrad.addColorStop(0, '#ff5cc8');
        textGrad.addColorStop(0.52, '#ff9f72');
        textGrad.addColorStop(1, '#ffe45e');
      } else if (jp.grade === 'GREAT') {
        textGrad.addColorStop(0, '#1ec8ff');
        textGrad.addColorStop(1, '#6ce6ff');
      } else {
        textGrad.addColorStop(0, '#1de5ff');
        textGrad.addColorStop(1, '#4fffd4');
      }

      ctx.shadowBlur = 0;
      ctx.fillStyle = textGrad;
      ctx.fillText(jp.grade, 0, 0);

      if (jp.combo >= 2) {
        ctx.font = `800 ${Math.round(fontSize * 0.68)}px "Titillium Web", -apple-system, sans-serif`;
        ctx.fillStyle = '#ffffff';
        ctx.shadowColor = 'rgba(20, 10, 50, 0.35)';
        ctx.shadowBlur = 6;
        ctx.fillText(`× ${jp.combo}`, fontSize * 1.75, fontSize * 0.85);
      }

      ctx.restore();
    }
  }

  _drawEndlessAndSpeedBanners(ctx, state) {
    const cx = this.width * 0.5;

    if (state.interlude) {
      const il = state.interlude;
      const frac = Math.max(0, Math.min(1, il.elapsed / Math.max(0.1, il.duration)));
      const remSec = Math.max(1, Math.ceil(il.duration - il.elapsed));

      let alpha = 1;
      if (il.elapsed < 0.35) alpha = il.elapsed / 0.35;
      else if (il.duration - il.elapsed < 0.35) alpha = Math.max(0, (il.duration - il.elapsed) / 0.35);

      const plateH = 132;
      const plateY = this.height * 0.46 - plateH * 0.5;

      ctx.save();
      ctx.globalAlpha = alpha;

      const plateGrad = ctx.createLinearGradient(0, plateY, this.width, plateY);
      plateGrad.addColorStop(0, 'rgba(6, 8, 18, 0.72)');
      plateGrad.addColorStop(0.5, 'rgba(10, 12, 24, 0.92)');
      plateGrad.addColorStop(1, 'rgba(6, 8, 18, 0.72)');
      ctx.fillStyle = plateGrad;
      ctx.fillRect(0, plateY, this.width, plateH);

      const trimGrad = ctx.createLinearGradient(0, 0, this.width, 0);
      trimGrad.addColorStop(0, 'rgba(255, 92, 200, 0.1)');
      trimGrad.addColorStop(0.5, '#ffd847');
      trimGrad.addColorStop(1, 'rgba(34, 226, 255, 0.1)');
      ctx.fillStyle = trimGrad;
      ctx.fillRect(0, plateY, this.width, 2.5);
      ctx.fillRect(0, plateY + plateH - 2.5, this.width, 2.5);

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `900 ${Math.round(Math.min(42, this.width * 0.105))}px "Titillium Web", -apple-system, sans-serif`;
      const titleGrad = ctx.createLinearGradient(cx - 90, plateY + 22, cx + 90, plateY + 62);
      titleGrad.addColorStop(0, '#ffffff');
      titleGrad.addColorStop(0.55, '#ffe36e');
      titleGrad.addColorStop(1, '#ff77d1');
      ctx.fillStyle = titleGrad;
      ctx.fillText(il.title, cx, plateY + 44);

      ctx.font = '800 13px "Titillium Web", -apple-system, sans-serif';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.fillText(il.subtitle, cx, plateY + 78);

      const barW = Math.min(220, this.width * 0.58);
      const barX = cx - barW * 0.5;
      const barY = plateY + 104;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
      this._roundRect(ctx, barX, barY, barW, 6, 3);
      ctx.fill();

      ctx.fillStyle = '#22e2ff';
      this._roundRect(ctx, barX, barY, barW * (1 - frac), 6, 3);
      ctx.fill();

      ctx.font = '800 11px "Titillium Web", -apple-system, sans-serif';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.fillText(`STARTING IN ${remSec}s`, cx, barY + 18);

      ctx.restore();
      return;
    }

    if (state.speedBanner) {
      const sb = state.speedBanner;
      const t = sb.age / sb.duration;
      const alpha = t < 0.15 ? t / 0.15 : t > 0.75 ? Math.max(0, 1 - (t - 0.75) / 0.25) : 1;
      const y = this.height * 0.30 - t * 14;

      ctx.save();
      ctx.globalAlpha = alpha;
      const label = `${sb.title}  ${sb.speedText}`;
      ctx.font = '900 16px "Titillium Web", -apple-system, sans-serif';
      const padW = ctx.measureText(label).width + 30;

      ctx.fillStyle = 'rgba(10, 12, 26, 0.82)';
      this._roundRect(ctx, cx - padW * 0.5, y - 18, padW, 36, 18);
      ctx.fill();
      ctx.strokeStyle = '#ffd847';
      ctx.lineWidth = 1.8;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffe36e';
      ctx.fillText(label, cx, y + 1);
      ctx.restore();
    }
  }

  _roundRect(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w * 0.5, h * 0.5);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }
}

function lerpRgb(a, b, t) {
  const r = Math.round(a[0] + (b[0] - a[0]) * t);
  const g = Math.round(a[1] + (b[1] - a[1]) * t);
  const bl = Math.round(a[2] + (b[2] - a[2]) * t);
  return `rgb(${r}, ${g}, ${bl})`;
}
