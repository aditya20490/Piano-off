/**
 * Magic Tiles Studio — Offline DSP Core (Pure ES6, Zero Dependencies)
 * Implements:
 *  - Anti-aliased downsampling to 22,050 Hz (Mono + Stereo Mid/Side)
 *  - Radix-2 Cooley-Tukey FFT / IFFT
 *  - 96-band Log-Frequency STFT with Mid-Side Center Isolation (vocals/kick/snare)
 *  - HPSS (Harmonic-Percussive Source Separation) via separable median filtering
 *  - Multi-band SuperFlux onset envelopes (kick, snare, vocal, melody, percussive, total)
 *  - 12-bin Chroma & band energies for macro structure segmentation
 *  - FFT-accelerated YIN pitch tracker (86 Hz – 1,100 Hz) + Singing vs. Rap classifier
 */

export const TARGET_SR = 22050;
export const FFT_SIZE = 1024;
export const HOP_SIZE = 256;
export const LOG_BINS = 96;

/* ==================== RADIX-2 FFT ==================== */
export class Radix2FFT {
  constructor(size) {
    if ((size & (size - 1)) !== 0) {
      throw new Error(`FFT size must be a power of 2, got ${size}`);
    }
    this.size = size;
    this.bits = Math.round(Math.log2(size));
    this.bitRev = new Uint32Array(size);
    this.cosTable = new Float32Array(size >> 1);
    this.sinTable = new Float32Array(size >> 1);

    for (let i = 0; i < size; i++) {
      let x = i;
      let y = 0;
      for (let b = 0; b < this.bits; b++) {
        y = (y << 1) | (x & 1);
        x >>= 1;
      }
      this.bitRev[i] = y;
    }

    const half = size >> 1;
    for (let i = 0; i < half; i++) {
      const angle = (-2 * Math.PI * i) / size;
      this.cosTable[i] = Math.cos(angle);
      this.sinTable[i] = Math.sin(angle);
    }
  }

  transform(real, imag, inverse = false) {
    const n = this.size;
    const rev = this.bitRev;

    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        const tr = real[i];
        real[i] = real[j];
        real[j] = tr;
        const ti = imag[i];
        imag[i] = imag[j];
        imag[j] = ti;
      }
    }

    const cosT = this.cosTable;
    const sinT = this.sinTable;

    for (let len = 2; len <= n; len <<= 1) {
      const halfLen = len >> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        for (let j = 0; j < halfLen; j++) {
          const idx = j * step;
          const wr = cosT[idx];
          const wi = inverse ? -sinT[idx] : sinT[idx];
          const k = i + j;
          const l = k + halfLen;
          const tr = wr * real[l] - wi * imag[l];
          const ti = wr * imag[l] + wi * real[l];
          real[l] = real[k] - tr;
          imag[l] = imag[k] - ti;
          real[k] += tr;
          imag[k] += ti;
        }
      }
    }

    if (inverse) {
      const invN = 1 / n;
      for (let i = 0; i < n; i++) {
        real[i] *= invN;
        imag[i] *= invN;
      }
    }
  }
}

export function createHannWindow(size) {
  const win = new Float32Array(size);
  const denom = size - 1;
  for (let i = 0; i < size; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
  }
  return win;
}

/* ==================== RESAMPLING & MID-SIDE ==================== */
function resampleChannel(input, srcSR, dstSR) {
  if (srcSR === dstSR) return new Float32Array(input);
  const ratio = srcSR / dstSR;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(outLen);

  if (ratio >= 1.5) {
    // Box-averaged anti-aliasing downsample
    for (let i = 0; i < outLen; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
      let sum = 0;
      for (let j = start; j < end; j++) sum += input[j];
      out[i] = sum / (end - start);
    }
  } else {
    // Linear interpolation
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const i0 = Math.floor(pos);
      const i1 = Math.min(input.length - 1, i0 + 1);
      const frac = pos - i0;
      out[i] = input[i0] * (1 - frac) + input[i1] * frac;
    }
  }
  return out;
}

export function prepareAudioStreams(left, right, srcSR, targetSR = TARGET_SR) {
  const dsL = resampleChannel(left, srcSR, targetSR);
  let hasStereo = false;
  let mid = dsL;
  let side = null;

  if (right && right.length === left.length) {
    const dsR = resampleChannel(right, srcSR, targetSR);
    const len = Math.min(dsL.length, dsR.length);
    mid = new Float32Array(len);
    side = new Float32Array(len);
    let sideEnergy = 0;
    let midEnergy = 0;

    for (let i = 0; i < len; i++) {
      const m = 0.5 * (dsL[i] + dsR[i]);
      const s = 0.5 * (dsL[i] - dsR[i]);
      mid[i] = m;
      side[i] = s;
      midEnergy += m * m;
      sideEnergy += s * s;
    }
    // Only treat as true stereo if Side channel has meaningful energy
    if (sideEnergy > midEnergy * 0.002) {
      hasStereo = true;
    } else {
      side = null;
    }
  }

  // Peak-normalize mid (and scale side identically) for consistent DSP thresholds
  let peak = 1e-6;
  for (let i = 0; i < mid.length; i++) {
    const a = Math.abs(mid[i]);
    if (a > peak) peak = a;
  }
  const gain = 0.95 / peak;
  for (let i = 0; i < mid.length; i++) mid[i] *= gain;
  if (side) {
    for (let i = 0; i < side.length; i++) side[i] *= gain;
  }

  return {
    mono: mid,
    mid,
    side,
    hasStereo,
    sampleRate: targetSR,
    duration: mid.length / targetSR
  };
}

/* ==================== LOG-FREQUENCY & CHROMA FILTERBANKS ==================== */
function buildLogFilterbank(fftSize, sampleRate, numBands = LOG_BINS, fMin = 45, fMax = 10500) {
  const nyquist = sampleRate * 0.5;
  const maxFreq = Math.min(fMax, nyquist * 0.98);
  const numBins = (fftSize >> 1) + 1;
  const binHz = sampleRate / fftSize;

  const edges = new Float32Array(numBands + 2);
  const logMin = Math.log(fMin);
  const logMax = Math.log(maxFreq);
  for (let i = 0; i < numBands + 2; i++) {
    edges[i] = Math.exp(logMin + ((logMax - logMin) * i) / (numBands + 1));
  }

  const bands = new Array(numBands);
  const centers = new Float32Array(numBands);

  for (let b = 0; b < numBands; b++) {
    const fL = edges[b];
    const fC = edges[b + 1];
    const fR = edges[b + 2];
    centers[b] = fC;

    const kStart = Math.max(1, Math.floor(fL / binHz));
    const kEnd = Math.min(numBins - 1, Math.ceil(fR / binHz));
    const indices = [];
    const weights = [];

    for (let k = kStart; k <= kEnd; k++) {
      const f = k * binHz;
      let w = 0;
      if (f >= fL && f <= fC) {
        w = (f - fL) / Math.max(1e-6, fC - fL);
      } else if (f > fC && f <= fR) {
        w = (fR - f) / Math.max(1e-6, fR - fC);
      }
      if (w > 0.001) {
        indices.push(k);
        weights.push(w);
      }
    }

    // Fallback single nearest bin for very low frequencies
    if (indices.length === 0) {
      const nearest = Math.min(numBins - 1, Math.max(1, Math.round(fC / binHz)));
      indices.push(nearest);
      weights.push(1.0);
    }

    // Normalize band weights
    let wSum = 0;
    for (let i = 0; i < weights.length; i++) wSum += weights[i];
    const invSum = 1 / Math.max(1e-6, wSum);
    for (let i = 0; i < weights.length; i++) weights[i] *= invSum;

    bands[b] = {
      indices: Uint16Array.from(indices),
      weights: Float32Array.from(weights),
      centerHz: fC
    };
  }

  // Map each log band to a pitch class (0..11) for chroma extraction
  const bandChroma = new Int8Array(numBands);
  for (let b = 0; b < numBands; b++) {
    const f = centers[b];
    if (f >= 75 && f <= 4200) {
      const midi = Math.round(69 + 12 * Math.log2(f / 440));
      bandChroma[b] = ((midi % 12) + 12) % 12;
    } else {
      bandChroma[b] = -1;
    }
  }

  return { bands, centers, bandChroma };
}

/* ==================== FAST SMALL-WINDOW MEDIAN ==================== */
function fastMedian(buf, len) {
  // Insertion sort is optimal for small kernels (len <= 25)
  for (let i = 1; i < len; i++) {
    const v = buf[i];
    let j = i - 1;
    while (j >= 0 && buf[j] > v) {
      buf[j + 1] = buf[j];
      j--;
    }
    buf[j + 1] = v;
  }
  return buf[len >> 1];
}

/* ==================== STAGE 1: STFT + MID-SIDE + HPSS + ENVELOPES ==================== */
export function extractSpectralFeatures(streams, onProgress) {
  const { mono, mid, side, hasStereo, sampleRate } = streams;
  const fft = new Radix2FFT(FFT_SIZE);
  const win = createHannWindow(FFT_SIZE);
  const { bands, centers, bandChroma } = buildLogFilterbank(FFT_SIZE, sampleRate, LOG_BINS);

  const numFrames = Math.max(1, Math.floor((mono.length - FFT_SIZE) / HOP_SIZE) + 1);
  const fps = sampleRate / HOP_SIZE;

  const logTotal = new Float32Array(numFrames * LOG_BINS);
  const logCenter = new Float32Array(numFrames * LOG_BINS);
  const chroma = new Float32Array(numFrames * 12);
  const rms = new Float32Array(numFrames);
  const spectralFlatness = new Float32Array(numFrames);
  const spectralCentroid = new Float32Array(numFrames);

  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const midMag = new Float32Array((FFT_SIZE >> 1) + 1);
  const sideMag = hasStereo ? new Float32Array((FFT_SIZE >> 1) + 1) : null;
  const halfBins = (FFT_SIZE >> 1) + 1;

  // 1A. STFT + Mid-Side Center Isolation
  for (let f = 0; f < numFrames; f++) {
    const start = f * HOP_SIZE;
    let sqSum = 0;

    for (let i = 0; i < FFT_SIZE; i++) {
      const s = mid[start + i] || 0;
      sqSum += s * s;
      re[i] = s * win[i];
      im[i] = 0;
    }
    rms[f] = Math.sqrt(sqSum / FFT_SIZE);

    fft.transform(re, im, false);
    for (let k = 0; k < halfBins; k++) {
      midMag[k] = Math.hypot(re[k], im[k]);
    }

    if (hasStereo) {
      for (let i = 0; i < FFT_SIZE; i++) {
        re[i] = (side[start + i] || 0) * win[i];
        im[i] = 0;
      }
      fft.transform(re, im, false);
      for (let k = 0; k < halfBins; k++) {
        sideMag[k] = Math.hypot(re[k], im[k]);
      }
    }

    const frameOff = f * LOG_BINS;
    const chromaOff = f * 12;
    let geoLogSum = 0;
    let arithSum = 0;
    let centroidNum = 0;
    let centroidDen = 0;

    for (let b = 0; b < LOG_BINS; b++) {
      const { indices, weights, centerHz } = bands[b];
      let eTotal = 0;
      let eCenter = 0;

      for (let j = 0; j < indices.length; j++) {
        const k = indices[j];
        const w = weights[j];
        const mVal = midMag[k];
        if (hasStereo) {
          const sVal = sideMag[k];
          eTotal += w * Math.hypot(mVal, sVal);
          // Wiener-like stereo center extraction (suppresses wide panned instruments)
          const cVal = Math.max(0, mVal - 0.85 * sVal);
          eCenter += w * cVal;
        } else {
          eTotal += w * mVal;
          eCenter += w * mVal;
        }
      }

      logTotal[frameOff + b] = eTotal;
      logCenter[frameOff + b] = eCenter;

      if (centerHz >= 180 && centerHz <= 5000) {
        geoLogSum += Math.log(eTotal + 1e-6);
        arithSum += eTotal + 1e-6;
        centroidNum += centerHz * eTotal;
        centroidDen += eTotal;
      }

      const pc = bandChroma[b];
      if (pc >= 0) {
        chroma[chromaOff + pc] += eTotal;
      }
    }

    // Normalize chroma vector per frame
    let cNorm = 0;
    for (let c = 0; c < 12; c++) {
      const v = chroma[chromaOff + c];
      cNorm += v * v;
    }
    if (cNorm > 1e-8) {
      const inv = 1 / Math.sqrt(cNorm);
      for (let c = 0; c < 12; c++) chroma[chromaOff + c] *= inv;
    }

    const vocalBandCount = 52;
    const geoMean = Math.exp(geoLogSum / vocalBandCount);
    const arithMean = arithSum / vocalBandCount;
    spectralFlatness[f] = Math.min(1, geoMean / Math.max(1e-6, arithMean));
    spectralCentroid[f] = centroidDen > 1e-6 ? centroidNum / centroidDen : 0;

    if (onProgress && (f & 1023) === 0) {
      onProgress(1, 4 + Math.round((f / numFrames) * 8), 'Computing stereo STFT & center isolation...');
    }
  }

  // 1B. HPSS (Harmonic-Percussive Source Separation) on 96-band spectrogram
  if (onProgress) onProgress(1, 13, 'Running Harmonic-Percussive Separation (HPSS)...');

  const harmSpec = new Float32Array(numFrames * LOG_BINS);
  const percSpec = new Float32Array(numFrames * LOG_BINS);

  const timeRad = 7;  // 15 frames ≈ 174 ms horizontal median -> Harmonic
  const freqRad = 5;  // 11 log bins vertical median -> Percussive
  const tScratch = new Float32Array(timeRad * 2 + 1);
  const fScratch = new Float32Array(freqRad * 2 + 1);

  // Horizontal median (Harmonic estimate)
  for (let b = 0; b < LOG_BINS; b++) {
    for (let f = 0; f < numFrames; f++) {
      const f0 = Math.max(0, f - timeRad);
      const f1 = Math.min(numFrames - 1, f + timeRad);
      let cnt = 0;
      for (let k = f0; k <= f1; k++) {
        tScratch[cnt++] = logTotal[k * LOG_BINS + b];
      }
      harmSpec[f * LOG_BINS + b] = fastMedian(tScratch, cnt);
    }
  }

  // Vertical median (Percussive estimate) + Wiener soft masking
  for (let f = 0; f < numFrames; f++) {
    const off = f * LOG_BINS;
    for (let b = 0; b < LOG_BINS; b++) {
      const b0 = Math.max(0, b - freqRad);
      const b1 = Math.min(LOG_BINS - 1, b + freqRad);
      let cnt = 0;
      for (let k = b0; k <= b1; k++) {
        fScratch[cnt++] = logTotal[off + k];
      }
      const pMed = fastMedian(fScratch, cnt);
      const hMed = harmSpec[off + b];
      const h2 = hMed * hMed;
      const p2 = pMed * pMed;
      const denom = h2 + p2 + 1e-10;
      const raw = logTotal[off + b];

      harmSpec[off + b] = raw * (h2 / denom);
      percSpec[off + b] = raw * (p2 / denom);
    }
  }

  // 1C. Band-specific SuperFlux Onset Envelopes & Energies
  if (onProgress) onProgress(1, 18, 'Extracting vocal, melody & percussion onset envelopes...');

  // Locate band boundaries by Hz
  let bKickEnd = 0;
  let bSnareStart = 0;
  let bVocalStart = 0;
  let bVocalEnd = LOG_BINS - 1;
  let bMelodyStart = 0;
  let bMelodyEnd = LOG_BINS - 1;

  for (let b = 0; b < LOG_BINS; b++) {
    const hz = centers[b];
    if (hz <= 165) bKickEnd = b;
    if (hz < 190) bSnareStart = b;
    if (hz < 240) bVocalStart = b;
    if (hz <= 3800) bVocalEnd = b;
    if (hz < 150) bMelodyStart = b;
    if (hz <= 4800) bMelodyEnd = b;
  }

  const kickFlux = new Float32Array(numFrames);
  const snareFlux = new Float32Array(numFrames);
  const percFlux = new Float32Array(numFrames);
  const vocalFlux = new Float32Array(numFrames);
  const melodyFlux = new Float32Array(numFrames);
  const totalFlux = new Float32Array(numFrames);

  const bassEnergy = new Float32Array(numFrames);
  const vocalEnergy = new Float32Array(numFrames);
  const harmonicEnergy = new Float32Array(numFrames);
  const percEnergy = new Float32Array(numFrames);

  // Log-compression constant for perceptual loudness (SuperFlux standard)
  const GAMMA = 10.0;
  const lag = 2; // 2-frame (~23ms) SuperFlux lag suppresses vibrato false positives

  for (let f = 0; f < numFrames; f++) {
    const off = f * LOG_BINS;
    const prevOff = Math.max(0, f - lag) * LOG_BINS;

    let kF = 0;
    let sF = 0;
    let pF = 0;
    let vF = 0;
    let mF = 0;
    let bE = 0;
    let vE = 0;
    let hE = 0;
    let pE = 0;

    for (let b = 0; b < LOG_BINS; b++) {
      const hCur = harmSpec[off + b];
      const pCur = percSpec[off + b];
      const cCur = logCenter[off + b];

      hE += hCur;
      pE += pCur;
      if (b <= bKickEnd) bE += logTotal[off + b];
      if (b >= bVocalStart && b <= bVocalEnd) vE += cCur;

      if (f >= lag) {
        // Max filter across +/- 1 frequency bin in previous frame (SuperFlux vibrato immunity)
        const bPrev0 = Math.max(0, b - 1);
        const bPrev1 = Math.min(LOG_BINS - 1, b + 1);

        let pPrevMax = 0;
        let hPrevMax = 0;
        let cPrevMax = 0;
        for (let nb = bPrev0; nb <= bPrev1; nb++) {
          const pv = percSpec[prevOff + nb];
          if (pv > pPrevMax) pPrevMax = pv;
          const hv = harmSpec[prevOff + nb];
          if (hv > hPrevMax) hPrevMax = hv;
          const cv = logCenter[prevOff + nb];
          if (cv > cPrevMax) cPrevMax = cv;
        }

        const dp = Math.log1p(GAMMA * pCur) - Math.log1p(GAMMA * pPrevMax);
        const dh = Math.log1p(GAMMA * hCur) - Math.log1p(GAMMA * hPrevMax);
        const dc = Math.log1p(GAMMA * cCur) - Math.log1p(GAMMA * cPrevMax);

        if (dp > 0) {
          pF += dp;
          if (b <= bKickEnd) kF += dp;
          if (b >= bSnareStart && b <= bMelodyEnd) sF += dp;
        }
        if (dh > 0 && b >= bMelodyStart && b <= bMelodyEnd) {
          mF += dh;
        }
        if (dc > 0 && b >= bVocalStart && b <= bVocalEnd) {
          vF += dc;
        }
      }
    }

    kickFlux[f] = kF;
    snareFlux[f] = sF;
    percFlux[f] = pF;
    vocalFlux[f] = vF;
    melodyFlux[f] = mF;
    totalFlux[f] = pF * 0.58 + mF * 0.27 + vF * 0.15;

    bassEnergy[f] = bE;
    vocalEnergy[f] = vE;
    harmonicEnergy[f] = hE;
    percEnergy[f] = pE;
  }

  return {
    numFrames,
    fps,
    hopSize: HOP_SIZE,
    sampleRate,
    duration: streams.duration,
    rms: normalizeEnvelope(rms),
    chroma,
    spectralFlatness,
    spectralCentroid,
    kickFlux: normalizeEnvelope(kickFlux),
    snareFlux: normalizeEnvelope(snareFlux),
    percFlux: normalizeEnvelope(percFlux),
    vocalFlux: normalizeEnvelope(vocalFlux),
    melodyFlux: normalizeEnvelope(melodyFlux),
    totalFlux: normalizeEnvelope(totalFlux),
    bassEnergy: normalizeEnvelope(bassEnergy),
    vocalEnergy: normalizeEnvelope(vocalEnergy),
    harmonicEnergy: normalizeEnvelope(harmonicEnergy),
    percEnergy: normalizeEnvelope(percEnergy)
  };
}

/* ==================== FFT-ACCELERATED YIN PITCH TRACKER ==================== */
export function extractPitchContour(streams, features, onProgress) {
  const { mono, mid, side, hasStereo, sampleRate } = streams;
  const { numFrames, vocalEnergy, spectralFlatness, rms } = features;

  // Build center-emphasized mono signal for cleaner vocal/lead pitch tracking
  const pitchSig = new Float32Array(mono.length);
  if (hasStereo && side) {
    // High-pass slightly (removes muddy sub-bass) & attenuate wide stereo side
    let prevX = 0;
    let prevY = 0;
    for (let i = 0; i < mono.length; i++) {
      const raw = mid[i];
      const hp = raw - prevX + 0.96 * prevY;
      prevX = raw;
      prevY = hp;
      pitchSig[i] = hp;
    }
  } else {
    let prevX = 0;
    let prevY = 0;
    for (let i = 0; i < mono.length; i++) {
      const raw = mono[i];
      const hp = raw - prevX + 0.96 * prevY;
      prevX = raw;
      prevY = hp;
      pitchSig[i] = hp;
    }
  }

  const W = 512;
  const HALF_W = 256;
  const YIN_FFT_N = 1024;
  const TAU_MIN = Math.max(16, Math.floor(sampleRate / 1100)); // ~1100 Hz
  const TAU_MAX = Math.min(HALF_W - 1, Math.floor(sampleRate / 86)); // ~86 Hz
  const YIN_THRESH = 0.16;

  const fft = new Radix2FFT(YIN_FFT_N);
  const aRe = new Float32Array(YIN_FFT_N);
  const aIm = new Float32Array(YIN_FFT_N);
  const bRe = new Float32Array(YIN_FFT_N);
  const bIm = new Float32Array(YIN_FFT_N);
  const prefixSq = new Float32Array(W + 1);
  const diff = new Float32Array(HALF_W);
  const cmndf = new Float32Array(HALF_W);

  const f0Midi = new Float32Array(numFrames);
  const pitchConf = new Float32Array(numFrames);
  const voiced = new Uint8Array(numFrames);

  const stride = 2; // Every 23.2 ms, interpolated across odd frames
  for (let f = 0; f < numFrames; f += stride) {
    const start = f * HOP_SIZE;
    if (start + W >= pitchSig.length || rms[f] < 0.03) {
      f0Midi[f] = 0;
      pitchConf[f] = 0;
      voiced[f] = 0;
      continue;
    }

    prefixSq[0] = 0;
    aRe.fill(0);
    aIm.fill(0);
    bRe.fill(0);
    bIm.fill(0);

    for (let i = 0; i < W; i++) {
      const v = pitchSig[start + i];
      prefixSq[i + 1] = prefixSq[i] + v * v;
      bRe[i] = v;
      if (i < HALF_W) aRe[i] = v;
    }

    const e0 = prefixSq[HALF_W];
    if (e0 < 1e-6) continue;

    fft.transform(aRe, aIm, false);
    fft.transform(bRe, bIm, false);

    // Cross-correlation: IFFT(conj(A) * B)
    for (let k = 0; k < YIN_FFT_N; k++) {
      const ar = aRe[k];
      const ai = aIm[k];
      const br = bRe[k];
      const bi = bIm[k];
      aRe[k] = ar * br + ai * bi;
      aIm[k] = ar * bi - ai * br;
    }
    fft.transform(aRe, aIm, true);

    let runningSum = 0;
    cmndf[0] = 1;
    for (let tau = 1; tau <= TAU_MAX; tau++) {
      const eTau = prefixSq[tau + HALF_W] - prefixSq[tau];
      const d = Math.max(0, e0 + eTau - 2 * aRe[tau]);
      diff[tau] = d;
      runningSum += d;
      cmndf[tau] = runningSum > 1e-9 ? (d * tau) / runningSum : 1;
    }

    // First dip below YIN threshold (or global minimum if decent confidence)
    let bestTau = -1;
    for (let tau = TAU_MIN; tau <= TAU_MAX - 1; tau++) {
      if (cmndf[tau] < YIN_THRESH) {
        while (tau + 1 <= TAU_MAX - 1 && cmndf[tau + 1] < cmndf[tau]) {
          tau++;
        }
        bestTau = tau;
        break;
      }
    }

    if (bestTau === -1) {
      let minVal = 1;
      for (let tau = TAU_MIN; tau <= TAU_MAX - 1; tau++) {
        if (cmndf[tau] < minVal) {
          minVal = cmndf[tau];
          bestTau = tau;
        }
      }
      if (minVal > 0.34) bestTau = -1;
    }

    if (bestTau > TAU_MIN && bestTau < TAU_MAX - 1) {
      // Parabolic interpolation around bestTau
      const s0 = cmndf[bestTau - 1];
      const s1 = cmndf[bestTau];
      const s2 = cmndf[bestTau + 1];
      const denom = 2 * (s0 - 2 * s1 + s2);
      const shift = Math.abs(denom) > 1e-7 ? (s0 - s2) / denom : 0;
      const refinedTau = bestTau + Math.max(-0.5, Math.min(0.5, shift));
      const freq = sampleRate / Math.max(1, refinedTau);
      const midi = 69 + 12 * Math.log2(freq / 440);
      const conf = Math.max(0, Math.min(1, 1 - s1));

      f0Midi[f] = midi;
      pitchConf[f] = conf;
      voiced[f] = conf >= 0.62 ? 1 : 0;
    }

    if (onProgress && (f & 1023) === 0) {
      onProgress(4, 48 + Math.round((f / numFrames) * 10), 'Tracking vocal & melodic pitch contours (YIN)...');
    }
  }

  // Fill odd frames from neighbors & median-smooth voiced pitch to remove octave spikes
  for (let f = 1; f < numFrames - 1; f += 2) {
    if (voiced[f - 1] && voiced[f + 1] && Math.abs(f0Midi[f - 1] - f0Midi[f + 1]) < 4) {
      f0Midi[f] = 0.5 * (f0Midi[f - 1] + f0Midi[f + 1]);
      pitchConf[f] = 0.5 * (pitchConf[f - 1] + pitchConf[f + 1]);
      voiced[f] = 1;
    } else if (voiced[f - 1]) {
      f0Midi[f] = f0Midi[f - 1];
      pitchConf[f] = pitchConf[f - 1];
      voiced[f] = 1;
    }
  }

  const smoothedMidi = medianFilterVoiced(f0Midi, voiced, 3);

  // Classify rap/spoken-word likelihood per frame (high center vocal energy + higher flatness + lower melodic voicing)
  const rapLikelihood = new Float32Array(numFrames);
  let rapSum = 0;
  let activeVocalFrames = 0;

  for (let f = 0; f < numFrames; f++) {
    if (vocalEnergy[f] > 0.24) {
      activeVocalFrames++;
      const unvoicedFactor = 1 - pitchConf[f];
      const score = Math.max(0, Math.min(1, unvoicedFactor * 0.65 + spectralFlatness[f] * 0.85));
      rapLikelihood[f] = score;
      rapSum += score;
    }
  }

  const globalRapScore = activeVocalFrames > 20 ? rapSum / activeVocalFrames : 0;

  return {
    f0Midi: smoothedMidi,
    pitchConf,
    voiced,
    rapLikelihood,
    globalRapScore
  };
}

function medianFilterVoiced(midi, voiced, radius) {
  const n = midi.length;
  const out = new Float32Array(n);
  const scratch = new Float32Array(radius * 2 + 1);
  for (let i = 0; i < n; i++) {
    if (!voiced[i]) {
      out[i] = 0;
      continue;
    }
    let cnt = 0;
    const lo = Math.max(0, i - radius);
    const hi = Math.min(n - 1, i + radius);
    for (let j = lo; j <= hi; j++) {
      if (voiced[j] && midi[j] > 0) scratch[cnt++] = midi[j];
    }
    out[i] = cnt > 0 ? fastMedian(scratch, cnt) : midi[i];
  }
  return out;
}

/* ==================== GENERAL DSP UTILITIES ==================== */
export function normalizeEnvelope(arr) {
  const n = arr.length;
  const out = new Float32Array(n);
  // Use 99.2nd percentile normalization so one loud pop doesn't crush the whole track
  const step = Math.max(1, Math.floor(n / 4096));
  const sample = [];
  for (let i = 0; i < n; i += step) sample.push(arr[i]);
  sample.sort((a, b) => a - b);
  const p99 = sample[Math.min(sample.length - 1, Math.floor(sample.length * 0.992))] || 1e-6;
  const scale = p99 > 1e-6 ? 1 / p99 : 0;
  for (let i = 0; i < n; i++) {
    const v = arr[i] * scale;
    out[i] = v > 1.5 ? 1.5 : v < 0 ? 0 : v;
  }
  return out;
}

export function smoothArray(arr, radius) {
  const n = arr.length;
  const out = new Float32Array(n);
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + arr[i];
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - radius);
    const hi = Math.min(n - 1, i + radius);
    out[i] = (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
  }
  return out;
}

export function adaptiveThreshold(arr, halfWin = 20, multiplier = 1.35, offset = 0.08) {
  const n = arr.length;
  const thresh = new Float32Array(n);
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + arr[i];
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - halfWin);
    const hi = Math.min(n - 1, i + halfWin);
    const mean = (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
    thresh[i] = mean * multiplier + offset;
  }
  return thresh;
}

export function pickPeaks(arr, minDistFrames, thresholdArr) {
  const peaks = [];
  const n = arr.length;
  let lastIdx = -minDistFrames - 1;

  for (let i = 1; i < n - 1; i++) {
    const v = arr[i];
    if (v >= arr[i - 1] && v > arr[i + 1] && v >= thresholdArr[i]) {
      if (i - lastIdx >= minDistFrames) {
        peaks.push({ frame: i, strength: v });
        lastIdx = i;
      } else if (peaks.length > 0 && v > peaks[peaks.length - 1].strength) {
        peaks[peaks.length - 1] = { frame: i, strength: v };
        lastIdx = i;
      }
    }
  }
  return peaks;
}

export function cosineSimilarity(arr, offA, offB, len) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    const a = arr[offA + i];
    const b = arr[offB + i];
    dot += a * b;
    na += a * a;
    nb += b * b;
  }
  const denom = Math.sqrt(na * nb);
  return denom > 1e-8 ? dot / denom : 0;
}
