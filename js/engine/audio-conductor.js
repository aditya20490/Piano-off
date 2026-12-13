/**
 * Magic Tiles Studio — Zero-Drift Web Audio Conductor
 *
 * Drives gameplay strictly from AudioContext.currentTime (hardware DSP clock),
 * supports automatic baseLatency + outputLatency compensation, manual Bluetooth
 * sync offset, negative lead-in countdown, seamless pause/resume, interactive
 * vocal/lead-band ducking on misses, and 1 kHz calibration metronome ticks.
 */

export class AudioConductor {
  constructor() {
    this.ctx = null;
    this.buffer = null;
    this.source = null;

    this.duckFilter = null;
    this.masterGain = null;

    this.isPlaying = false;
    this.isPaused = false;

    this.dspOrigin = 0;         // ctx.currentTime corresponding to rawSongTime = 0
    this.pausedRawTime = 0;     // rawSongTime snapshot when paused
    this.playbackRate = 1.0;

    this.manualOffsetMs = 0;    // -250 .. +250 ms
    this.stemDuckEnabled = true;

    this.onEnded = null;
    this._sourceToken = 0;
  }

  async ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });

      // Peaking EQ centered on lead vocal / melody presence (1.4 kHz) for miss ducking
      this.duckFilter = this.ctx.createBiquadFilter();
      this.duckFilter.type = 'peaking';
      this.duckFilter.frequency.value = 1400;
      this.duckFilter.Q.value = 0.72;
      this.duckFilter.gain.value = 0;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 1.0;

      this.duckFilter.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    return this.ctx;
  }

  getHardwareLatencySec() {
    if (!this.ctx) return 0;
    const base = typeof this.ctx.baseLatency === 'number' && isFinite(this.ctx.baseLatency)
      ? this.ctx.baseLatency
      : 0;
    const output = typeof this.ctx.outputLatency === 'number' && isFinite(this.ctx.outputLatency)
      ? this.ctx.outputLatency
      : 0;
    return Math.max(0, Math.min(0.4, base + output));
  }

  getHardwareLatencyMs() {
    return Math.round(this.getHardwareLatencySec() * 1000);
  }

  setManualOffsetMs(ms) {
    this.manualOffsetMs = Math.max(-250, Math.min(250, Number(ms) || 0));
  }

  setStemDuckEnabled(enabled) {
    this.stemDuckEnabled = Boolean(enabled);
  }

  async decodeAudioBlob(blob) {
    const ctx = await this.ensureContext();
    const arrayBuffer = await blob.arrayBuffer();
    // Copy slice so decodeAudioData never detaches a caller-held buffer
    return await ctx.decodeAudioData(arrayBuffer.slice(0));
  }

  loadBuffer(audioBuffer) {
    this.stop();
    this.buffer = audioBuffer;
  }

  getDuration() {
    return this.buffer ? this.buffer.duration : 0;
  }

  /**
   * Starts playback from `startAtSec` (negative value creates a smooth lead-in
   * before sample 0 begins playing through the hardware audio queue).
   */
  async start({ leadInSec = 1.8, playbackRate = 1.0, startAtSec = null } = {}) {
    if (!this.buffer) throw new Error('No audio buffer loaded in AudioConductor.');
    const ctx = await this.ensureContext();

    this._stopSourceOnly();

    this.playbackRate = Math.max(0.5, Math.min(2.0, playbackRate));
    const initialRawTime = startAtSec !== null ? startAtSec : -Math.max(0, leadInSec);

    // Reset filter and master gain cleanly
    const now = ctx.currentTime;
    this.duckFilter.gain.cancelScheduledValues(now);
    this.duckFilter.gain.setValueAtTime(0, now);
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setValueAtTime(1.0, now);

    this._scheduleBufferFrom(initialRawTime);
    this.isPlaying = true;
    this.isPaused = false;
  }

  _scheduleBufferFrom(rawTimeSec) {
    const ctx = this.ctx;
    const now = ctx.currentTime + 0.025; // Small scheduling cushion avoids glitchy instant start
    const rate = this.playbackRate;

    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.value = rate;
    src.connect(this.duckFilter);

    const token = ++this._sourceToken;
    src.onended = () => {
      if (token !== this._sourceToken) return;
      if (this.isPlaying && !this.isPaused) {
        this.isPlaying = false;
        if (typeof this.onEnded === 'function') this.onEnded();
      }
    };

    if (rawTimeSec < 0) {
      // Negative lead-in: audio starts when rawSongTime hits 0
      const waitWallSec = (-rawTimeSec) / rate;
      this.dspOrigin = now + waitWallSec;
      src.start(this.dspOrigin, 0);
    } else {
      const clampedOffset = Math.min(Math.max(0, rawTimeSec), Math.max(0, this.buffer.duration - 0.02));
      this.dspOrigin = now - clampedOffset / rate;
      src.start(now, clampedOffset);
    }

    this.source = src;
  }

  _stopSourceOnly() {
    this._sourceToken++;
    if (this.source) {
      try {
        this.source.onended = null;
        this.source.stop();
      } catch {
        // Ignore already-stopped AudioBufferSourceNode
      }
      try {
        this.source.disconnect();
      } catch {
        // Ignore
      }
      this.source = null;
    }
  }

  pause() {
    if (!this.isPlaying || this.isPaused) return;
    this.pausedRawTime = this.getRawAudioTime();
    this._stopSourceOnly();
    this.isPaused = true;
  }

  async resume() {
    if (!this.isPlaying || !this.isPaused || !this.buffer) return;
    await this.ensureContext();
    this._scheduleBufferFrom(this.pausedRawTime);
    this.isPaused = false;
  }

  stop() {
    this._stopSourceOnly();
    this.isPlaying = false;
    this.isPaused = false;
    this.pausedRawTime = 0;
  }

  /**
   * Uncompensated hardware audio playback clock (seconds).
   */
  getRawAudioTime() {
    if (!this.isPlaying) return this.pausedRawTime;
    if (this.isPaused || !this.ctx) return this.pausedRawTime;
    return (this.ctx.currentTime - this.dspOrigin) * this.playbackRate;
  }

  /**
   * Latency-compensated song time aligned to what reaches the player's ears.
   * Positive manualOffsetMs shifts audio-visual alignment later (for Bluetooth lag).
   */
  getSongTime() {
    const raw = this.getRawAudioTime();
    const totalOffsetSec = this.getHardwareLatencySec() + (this.manualOffsetMs / 1000);
    return raw - totalOffsetSec;
  }

  /**
   * Briefly ducks center vocal/melody presence when a player misses or drops a Long Tile.
   */
  triggerMissDuck(durationSec = 0.28) {
    if (!this.stemDuckEnabled || !this.ctx || !this.duckFilter || !this.masterGain) return;
    const now = this.ctx.currentTime;

    this.duckFilter.gain.cancelScheduledValues(now);
    this.duckFilter.gain.setValueAtTime(this.duckFilter.gain.value, now);
    this.duckFilter.gain.linearRampToValueAtTime(-13.5, now + 0.025);
    this.duckFilter.gain.linearRampToValueAtTime(0, now + durationSec);

    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
    this.masterGain.gain.linearRampToValueAtTime(0.68, now + 0.025);
    this.masterGain.gain.linearRampToValueAtTime(1.0, now + durationSec);
  }

  /**
   * Smoothly cuts the song and plays a crisp low fail thud on Game Over.
   */
  triggerFailCut() {
    if (!this.ctx) {
      this.stop();
      return;
    }
    const now = this.ctx.currentTime;
    if (this.masterGain) {
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
      this.masterGain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    }

    // Brief dissonant low fail cue (classic Piano Tiles fail impact)
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(138, now);
    osc.frequency.exponentialRampToValueAtTime(76, now + 0.22);

    gain.gain.setValueAtTime(0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.25);

    setTimeout(() => this.stop(), 160);
  }

  /**
   * Synthesizes a precision 1 kHz / 45 ms beep for the Latency Calibration metronome.
   */
  playCalibrationBeep(whenCtxTime) {
    if (!this.ctx) return;
    const t = whenCtxTime ?? this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(1000, t);

    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.32, t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.048);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.055);
  }
}
