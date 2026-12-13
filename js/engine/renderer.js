/**
 * Magic Tiles Studio — Pixel-Accurate Magic Tiles 3 Canvas Renderer
 *
 * Implements:
 *  - 2-Phase Dynamic Background crossfade:
 *      Phase 0 (Intro/Verse/Bridge): Sky-blue -> periwinkle -> lavender-violet + drifting glass diamonds
 *      Phase 1 (Chorus/Drop):        Hot pink -> magenta -> deep violet + floating translucent music notes
 *  - Crisp 4-column dividers & glowing horizontal judgment bar
 *  - Flush zero-gap jet-black Normal & Double tiles, frosted translucent gray hit-state with thumb dot
 *  - Long Tiles with bottom hollow white circle, vertical guide line & rising glowing electric-cyan dome
 *  - Top 3-Star + Flag + 3-Crown golden progress bar, bold popping score counter
 *  - PERFECT (pink->peach->gold gradient + white crystal triangle shards + ×N combo),
 *    GREAT (electric cyan + glints), COOL (aqua-mint + confetti glints)
 *  - Crimson fail-flash rollback & wrong-lane red block
 */

const PHASE0_STOPS = [
  [106, 198, 255], // Top-left sky blue
  [118, 152, 255], // Mid periwinkle
  [184, 108, 255]  // Bottom-right lavender-violet
];

const PHASE1_STOPS = [
  [255, 122, 217], // Top-left bright pink
  [234, 102, 216], // Mid magenta-orchid
  [152, 78, 224]   // Bottom-right vivid purple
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

    this.particlesEnabled = true;

    // Animated visual state
    this.phaseBlend = 0; // 0 = blue/violet, 1 = pink/magenta
    this.bgTime = 0;
    this.scorePop = 0;
    this.hitLineFlash = 0;
    this.laneGlows = new Float32Array(4);

    // Ambient floating shapes
    this.diamonds = [];
    this.musicNotes = [];
    this.sparkles = [];

    // Active gameplay FX pools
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
    // Large geometric translucent glass diamonds drifting slowly in background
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

    // Translucent floating music notes (visible during Phase 1 chorus/drops)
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

    // Subtle tiny bokeh glints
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

  /* ==================== COORDINATE PROJECTION ==================== */
  beatToY(beat, currentBeat, baseBeats) {
    return this.hitLineY - ((beat - currentBeat) / baseBeats) * this.unitTileHeight;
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

  /* ==================== FEEDBACK SPAWNERS ==================== */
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

        // Glass triangle shards exploding around judgment popup & hit point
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

        // Small hit-line burst sparks at thumb lane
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

  /* ==================== MAIN FRAME RENDER ==================== */
  render(state, dtSec) {
    const dt = Math.min(0.05, Math.max(0.001, dtSec || 0.016));
    this.bgTime += dt;

    // Smooth crossfade between Phase 0 (Blue/Violet) and Phase 1 (Pink/Magenta)
    const targetPhase = state.sectionPhase ? 1 : 0;
    this.phaseBlend += (targetPhase - this.phaseBlend) * Math.min(1, dt * 2.2);

    // Decay HUD & lane pulses
    this.scorePop = Math.max(0, this.scorePop - dt * 5.2);
    this.hitLineFlash = Math.max(0, this.hitLineFlash - dt * 3.8);
    for (let i = 0; i < 4; i++) {
      this.laneGlows[i] = Math.max(0, this.laneGlows[i] - dt * 4.5);
    }

    const ctx = this.ctx;

    // 1. Dynamic 2-Phase Diagonal Gradient Backdrop
    this._drawBackground(ctx, dt);

    // 2. Vertical Lane Grid & Active Touch Columns
    this._drawLanes(ctx);

    // 3. Luminous Horizontal Judgment Line
    this._drawJudgmentLine(ctx, state.mode);

    // 4. Tiles (Flush Zero-Gap Normal, Double & Liquid-Fill Long Tiles)
    if (state.chart && state.tiles) {
      this._drawTiles(ctx, state);
    }

    // 5. Wrong-Lane Red Fail Tile (if tapped empty lane)
    if (this.wrongTileFlash) {
      this.wrongTileFlash.age += dt;
      this._drawWrongTileFlash(ctx);
    }

    // 6. Tap Ripples & Glass Shards
    if (this.particlesEnabled) {
      this._updateAndDrawEffects(ctx, dt);
    }

    // 7. Top Magic Tiles 3 HUD (3-Star + Flag + 3-Crown Progress Bar, Score, Judgment Popup)
    this._drawProgressHUD(ctx, state);
    this._drawScoreAndJudgment(ctx, state, dt);
  }

  /* ==================== LAYER 1: 2-PHASE BACKGROUND ==================== */
  _drawBackground(ctx, dt) {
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

    // Soft central diagonal glow ribbon
    const sheen = ctx.createRadialGradient(w * 0.45, h * 0.36, 10, w * 0.45, h * 0.36, w * 0.95);
    sheen.addColorStop(0, `rgba(255,255,255,${0.16 + b * 0.06})`);
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, w, h);

    // Drifting translucent geometric glass diamonds
    ctx.save();
    for (const d of this.diamonds) {
      d.y += d.speedY * dt;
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

    // Floating translucent music notes (fade in during Chorus / Drop phase)
    if (this.particlesEnabled && b > 0.04) {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const n of this.musicNotes) {
        n.y -= n.speedY * dt;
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

    // Subtle bokeh sparkles
    if (this.particlesEnabled) {
      ctx.save();
      for (const s of this.sparkles) {
        s.y += s.speedY * dt;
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

  /* ==================== LAYER 2: LANES & TOUCH BEAMS ==================== */
  _drawLanes(ctx) {
    const w = this.width;
    const h = this.height;
    const lw = this.laneWidth;

    // Subtle bottom hit-zone tint below judgment line
    const botGrad = ctx.createLinearGradient(0, this.hitLineY, 0, h);
    botGrad.addColorStop(0, 'rgba(255,255,255,0.08)');
    botGrad.addColorStop(1, 'rgba(25,14,55,0.12)');
    ctx.fillStyle = botGrad;
    ctx.fillRect(0, this.hitLineY, w, h - this.hitLineY);

    // Per-lane soft vertical touch glow when tapped/held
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

    // Crisp 1px vertical lane dividers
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

  /* ==================== LAYER 3: JUDGMENT LINE ==================== */
  _drawJudgmentLine(ctx, mode) {
    const w = this.width;
    const y = this.hitLineY;
    const alphaBoost = this.hitLineFlash * 0.25;
    const baseAlpha = mode === 'classic' ? 0.35 : 0.85;

    // Soft vertical glow around line
    const glowH = 18 + this.hitLineFlash * 10;
    const g = ctx.createLinearGradient(0, y - glowH, 0, y + glowH);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.5, `rgba(255,255,255,${Math.min(0.62, baseAlpha * 0.42 + alphaBoost)})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, y - glowH, w, glowH * 2);

    // Core crisp horizontal line
    ctx.fillStyle = `rgba(255,255,255,${Math.min(1, baseAlpha + alphaBoost)})`;
    ctx.fillRect(0, y - 1, w, 2);
  }

  /* ==================== LAYER 4: TILES ==================== */
  _drawTiles(ctx, state) {
    const { tiles, currentBeat, chart, failState } = state;
    const baseBeats = chart.baseBeats || 0.5;
    const lw = this.laneWidth;
    const h = this.height;
    const padX = 1;

    for (let i = 0; i < tiles.length; i++) {
      const tile = tiles[i];
      const yBottom = this.beatToY(tile.startBeat, currentBeat, baseBeats);
      const yTop = this.beatToY(tile.endBeat, currentBeat, baseBeats);

      // Cull offscreen tiles quickly
      if (yBottom < -40 || yTop > h + 40) continue;

      const x = tile.lane * lw + padX;
      const tw = lw - padX * 2;
      const th = Math.max(12, yBottom - yTop);

      const isFailedTile = failState && failState.tileId === tile.id;

      if (tile.type === 'long') {
        this._drawLongTile(ctx, tile, x, yTop, tw, th, isFailedTile, failState);
      } else {
        this._drawNormalTile(ctx, tile, x, yTop, tw, th, isFailedTile, failState);
      }
    }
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
      // Frosted translucent slate-gray cleared tile (matching reference frames 00:08 & 00:24)
      ctx.fillStyle = 'rgba(54, 48, 82, 0.40)';
      ctx.fillRect(x, yTop, tw, th);

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, yTop + 0.5, tw - 1, th - 1);

      // Crisp circular thumb-landing dot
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

    // Active Jet-Black Tile (#000000) with crisp subtle top specular line
    ctx.fillStyle = '#000000';
    ctx.fillRect(x, yTop, tw, th);

    // Subtle dark-slate inner highlight along top seam so stacked tiles stay readable
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(x, yTop, tw, 1.5);

    // Double tile subtle side-link indicator dots near center edges for quick 2-thumb readability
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

    // Outer Long-Tile base shell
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

    // Rising glowing electric-cyan liquid dome while holding or completed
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

      // Bright luminous rim on rising liquid cap
      if (tile.state === 'holding') {
        ctx.strokeStyle = 'rgba(215, 252, 255, 0.9)';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }
      ctx.restore();
    }

    // Vertical centered white track line & hollow bottom head ring
    const guideAlpha = tile.state === 'hit' ? 0.35 : 0.92;
    ctx.strokeStyle = `rgba(255, 255, 255, ${guideAlpha})`;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(cx, Math.min(circleY - circleR, yTop + th - 10));
    ctx.lineTo(cx, Math.min(circleY - circleR, lineTopY));
    ctx.stroke();

    // Small top cap dot on guide line
    if (lineTopY < circleY - circleR - 6) {
      ctx.fillStyle = `rgba(255, 255, 255, ${guideAlpha})`;
      ctx.beginPath();
      ctx.arc(cx, lineTopY, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Hollow white circle at bottom head (fills glowingly when actively held)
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

  /* ==================== LAYER 6: RIPPLES & SHARDS ==================== */
  _updateAndDrawEffects(ctx, dt) {
    // Expanding tap ripples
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

    // Exploding glass triangle & diamond shards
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

  /* ==================== LAYER 7: MAGIC TILES 3 HUD ==================== */
  _drawProgressHUD(ctx, state) {
    const w = this.width;
    const barY = Math.max(30, this.height * 0.056);
    const leftX = 24;
    const rightX = w - 64; // Leaves room for top-right pause button
    const barW = Math.max(140, rightX - leftX);
    const progress = Math.max(0, Math.min(1, state.progress || 0));

    // Track line background
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.36)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(leftX, barY);
    ctx.lineTo(rightX, barY);
    ctx.stroke();

    // Glowing golden fill bar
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

      // Luminous comet tip
      const tipGlow = ctx.createRadialGradient(fillX, barY, 1, fillX, barY, 12);
      tipGlow.addColorStop(0, 'rgba(255, 255, 255, 0.98)');
      tipGlow.addColorStop(0.45, 'rgba(255, 214, 70, 0.65)');
      tipGlow.addColorStop(1, 'rgba(255, 214, 70, 0)');
      ctx.fillStyle = tipGlow;
      ctx.beginPath();
      ctx.arc(fillX, barY, 12, 0, Math.PI * 2);
      ctx.fill();
    }

    // 6 Milestone Nodes: 3 Stars (0.16, 0.33, 0.50) + 3 Crowns (0.67, 0.83, 1.0)
    const stars = state.stars || 0;
    const crowns = state.crowns || 0;
    const nodeFracs = [0.16, 0.33, 0.50, 0.67, 0.83, 0.99];

    for (let i = 0; i < 6; i++) {
      const nx = leftX + barW * nodeFracs[i];
      if (i < 3) {
        const earned = stars >= i + 1;
        this._drawStarIcon(ctx, nx, barY, 9.5, earned);
        // Small white pennant flag beneath the 3rd star (classic Magic Tiles 3 landmark)
        if (i === 2) {
          this._drawFlagMarker(ctx, nx, barY + 13);
        }
      } else {
        const earned = crowns >= (i - 2);
        this._drawCrownIcon(ctx, nx, barY, 9.5, earned);
      }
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

    // Bold Centered Score Counter with spring pop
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

    // Animated PERFECT / GREAT / COOL Popup + ×N Combo
    if (this.judgmentPopup) {
      const jp = this.judgmentPopup;
      jp.age += dt;
      if (jp.age >= jp.duration) {
        this.judgmentPopup = null;
        return;
      }

      const t = jp.age / jp.duration;
      // Snappy spring-in (0..0.18), steady hold, clean fade-out (0.72..1.0)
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

      // Crisp white outer stroke + subtle glow
      ctx.shadowColor = 'rgba(255, 255, 255, 0.65)';
      ctx.shadowBlur = 10;
      ctx.lineWidth = 5;
      ctx.strokeStyle = '#ffffff';
      ctx.strokeText(jp.grade, 0, 0);

      // Grade-specific inner gradient fill matching Magic Tiles 3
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

      // Combo badge "× N" slightly below-right (shown when combo >= 2)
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
}

function lerpRgb(a, b, t) {
  const r = Math.round(a[0] + (b[0] - a[0]) * t);
  const g = Math.round(a[1] + (b[1] - a[1]) * t);
  const bl = Math.round(a[2] + (b[2] - a[2]) * t);
  return `rgb(${r}, ${g}, ${bl})`;
}
