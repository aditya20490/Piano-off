/**
 * Magic Tiles Studio — Zero-Drift Web Audio Conductor
 *
 * Uses an anchored DSP clock (anchorCtxTime, anchorSongTime) so live
 * mid-song playbackRate ramps (Endless Mode / Crown speed-ups) stay
 * sample-accurate with zero visual-audio drift.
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

    this.anchorCtxTime = 0;     // ctx.currentTime at anchorSongTime
    this.anchorSongTime = 0;    // buffer time (sec) at anchorCtxTime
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
    return await ctx.decodeAudioData(arrayBuffer.slice(0));
  }

  loadBuffer(audioBuffer) {
    this.stop();
    this.buffer = audioBuffer;
  }

  getDuration() {
    return this.buffer ? this.buffer.duration : 0;
  }

  async start({ leadInSec = 1.8, playbackRate = 1.0, startAtSec = null } = {}) {
    if (!this.buffer) throw new Error('No audio buffer loaded in AudioConductor.');
    const ctx = await this.ensureContext();

    this._stopSourceOnly();

    this.playbackRate = Math.max(0.5, Math.min(2.2, Number(playbackRate) || 1.0));
    const initialRawTime = startAtSec !== null ? startAtSec : -Math.max(0, leadInSec);

    const now = ctx.currentTime;
    this.duckFilter.gain.cancelScheduledValues(now);
    this.duckFilter.gain.setValueAtTime(0, now);
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setValueAtTime(1.0, now);

    this._scheduleBufferFrom(initialRawTime);
    this.isPlaying = true;
    this.isPaused = false;
  }

  /**
   * Seamlessly shifts playback speed mid-song (e.g., crossing Crown 1 / Crown 2)
   * without introducing any clock jump or audio-visual desync.
   */
  setPlaybackRate(newRate) {
    const clamped = Math.max(0.5, Math.min(2.2, Number(newRate) || 1.0));
    if (!this.ctx || !this.source || !this.isPlaying || this.isPaused) {
      this.playbackRate = clamped;
      return;
    }

    const now = this.ctx.currentTime;
    const currentPos = this.anchorSongTime + (now - this.anchorCtxTime) * this.playbackRate;
    this.anchorCtxTime = now;
    this.anchorSongTime = currentPos;
    this.playbackRate = clamped;

    this.source.playbackRate.cancelScheduledValues(now);
    this.source.playbackRate.setValueAtTime(clamped, now);
  }

  _scheduleBufferFrom(rawTimeSec) {
    const ctx = this.ctx;
    const now = ctx.currentTime + 0.025;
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
      const waitWallSec = (-rawTimeSec) / rate;
      this.anchorCtxTime = now + waitWallSec;
      this.anchorSongTime = 0;
      src.start(this.anchorCtxTime, 0);
    } else {
      const clampedOffset = Math.min(Math.max(0, rawTimeSec), Math.max(0, this.buffer.duration - 0.02));
      this.anchorCtxTime = now;
      this.anchorSongTime = clampedOffset;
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
        // Ignore already-stopped source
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

  getRawAudioTime() {
    if (!this.isPlaying || this.isPaused || !this.ctx) return this.pausedRawTime;
    return this.anchorSongTime + (this.ctx.currentTime - this.anchorCtxTime) * this.playbackRate;
  }

  getSongTime() {
    const raw = this.getRawAudioTime();
    const totalOffsetSec = this.getHardwareLatencySec() + (this.manualOffsetMs / 1000);
    // Scale wall-clock output latency by playbackRate so sync holds at 1.15x–2.0x speed
    return raw - totalOffsetSec * this.playbackRate;
  }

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
   * Bright rising arpeggio chime played on 3-Star clear & Crown speed-up milestones.
   */
  playSpeedUpChime(high = false) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const notes = high ? [659.25, 880, 1174.66] : [523.25, 659.25, 783.99];

    notes.forEach((freq, idx) => {
      const t = now + idx * 0.065;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);

      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(0.16, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + 0.26);
    });
  }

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
