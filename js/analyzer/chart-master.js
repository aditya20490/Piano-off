/**
 * Magic Tiles Studio — 7-Stage Offline Chart Mastering Engine
 *
 * Stage 1: Stereo STFT, Mid-Side Center Isolation & HPSS (via dsp-core.js)
 * Stage 2: Variable-Tempo Beat & Downbeat DP Tracker + Auto baseBeats
 * Stage 3: Macro Song Structure Segmentation (Intro/Verse/Chorus/Drop) & Motif Groups
 * Stage 4: Hierarchical Vocal / Rap / Melody / Drum Salience Router + YIN Pitch
 * Stage 5: Zero-Gap Beat-Coordinate Geometry & Acoustic Long-Tile Sustains
 * Stage 6: Minimax Viterbi 4-Lane Two-Thumb Ergonomic Choreography + Motif Mirroring
 * Stage 7: Automated Global Phase-Anchor QA & Self-Repair Loop
 */

import {
  TARGET_SR,
  prepareAudioStreams,
  extractSpectralFeatures,
  extractPitchContour,
  normalizeEnvelope,
  smoothArray,
  adaptiveThreshold,
  pickPeaks,
  cosineSimilarity
} from './dsp-core.js';

const DIFFICULTY_PRESETS = {
  normal: {
    densityTarget: 0.44,
    allowSixteenths: false,
    allowTriplets: false,
    maxDoubleRatio: 0.05,
    minInterOnsetSec: 0.19,
    minHoldUnits: 1.55,
    maxHoldUnits: 5.0,
    salienceThreshold: 0.34,
    chorusBoost: 0.07
  },
  hard: {
    densityTarget: 0.68,
    allowSixteenths: true,
    allowTriplets: true,
    maxDoubleRatio: 0.12,
    minInterOnsetSec: 0.135,
    minHoldUnits: 1.45,
    maxHoldUnits: 6.0,
    salienceThreshold: 0.24,
    chorusBoost: 0.09
  },
  expert: {
    densityTarget: 0.88,
    allowSixteenths: true,
    allowTriplets: true,
    maxDoubleRatio: 0.21,
    minInterOnsetSec: 0.095,
    minHoldUnits: 1.4,
    maxHoldUnits: 6.5,
    salienceThreshold: 0.17,
    chorusBoost: 0.11
  }
};

export function masterSongChart({
  left,
  right,
  sampleRate,
  difficulty = 'hard',
  tempoScale = 1,
  onProgress
}) {
  const report = (stage, pct, message) => {
    if (typeof onProgress === 'function') onProgress(stage, pct, message);
  };

  const diffKey = DIFFICULTY_PRESETS[difficulty] ? difficulty : 'hard';
  const preset = DIFFICULTY_PRESETS[diffKey];
  const scale = tempoScale === 0.5 || tempoScale === 2 ? tempoScale : 1;

  // ==================== STAGE 1: STFT + MID-SIDE + HPSS ====================
  report(1, 2, 'Preparing stereo Mid-Side audio streams...');
  const streams = prepareAudioStreams(left, right, sampleRate, TARGET_SR);
  const features = extractSpectralFeatures(streams, report);
  report(1, 20, 'Spectral & HPSS stem features ready.');

  // ==================== STAGE 2: BEAT & DOWNBEAT DP TRACKING ====================
  report(2, 23, 'Estimating tempo & tracking variable-tempo beat grid...');
  const rhythm = trackBeatsAndDownbeats(features, scale, report);
  const baseBeats = computeAutoBaseBeats(rhythm.bpm, diffKey);
  const tps = (rhythm.bpm / 60) / baseBeats;
  report(2, 36, `Locked ${rhythm.bpm.toFixed(1)} BPM (${tps.toFixed(2)} TPS, baseBeats=${baseBeats})`);

  // ==================== STAGE 3: MACRO SONG STRUCTURE ====================
  report(3, 39, 'Segmenting Intro, Verse, Chorus & recurring motifs...');
  const sections = segmentSongStructure(features, rhythm);
  report(3, 46, `Detected ${sections.length} musical sections.`);

  // ==================== STAGE 4: PITCH + SALIENCE ROUTING ====================
  report(4, 48, 'Tracking vocal & melodic pitch contours (YIN)...');
  const pitch = extractPitchContour(streams, features, report);
  report(4, 60, 'Routing vocals, rap syllables, melody & drum accents...');
  const rawEvents = extractSalientEvents(features, pitch, rhythm, sections, preset, baseBeats);
  report(4, 70, `Selected ${rawEvents.length} musical events.`);

  // ==================== STAGE 5: ZERO-GAP BEAT GEOMETRY ====================
  report(5, 73, 'Constructing zero-gap beat geometry & Long-Tile sustains...');
  const geoEvents = buildZeroGapGeometry(rawEvents, features, pitch, rhythm, sections, preset, baseBeats);
  report(5, 81, `Formed ${geoEvents.length} flush-attached tile events.`);

  // ==================== STAGE 6: MINIMAX VITERBI 4-LANE CHOREOGRAPHY ====================
  report(6, 84, 'Solving two-thumb ergonomic 4-lane choreography (Viterbi)...');
  let tiles = choreographWithViterbi(geoEvents, sections, rhythm, baseBeats);
  report(6, 92, 'Choreography and motif mirroring complete.');

  // ==================== STAGE 7: AUTOMATED PHASE-ANCHOR QA & SELF-REPAIR ====================
  report(7, 94, 'Running global phase-anchor audit & collision self-repair...');
  const qa = runAutomatedQAAndRepair(tiles, features, rhythm, baseBeats, pitch.globalRapScore);
  tiles = qa.tiles;
  report(7, 100, 'Chart mastered and verified.');

  // Compute 3-Star progress checkpoints aligned to real song sections
  const starCheckpoints = computeStarCheckpoints(sections, rhythm.duration);

  return {
    version: 2,
    duration: rhythm.duration,
    bpm: Number(rhythm.bpm.toFixed(2)),
    rawBpm: Number(rhythm.rawBpm.toFixed(2)),
    baseBeats,
    tps: Number(tps.toFixed(2)),
    difficulty: diffKey,
    tempoScale: scale,
    firstBeatTime: rhythm.beats.length > 0 ? rhythm.beats[0] : 0,
    beats: rhythm.beats,
    downbeats: rhythm.downbeats,
    sections,
    starCheckpoints,
    tiles,
    qaReport: qa.report
  };
}

/* ==========================================================================
   STAGE 2: VARIABLE-TEMPO BEAT & DOWNBEAT DP TRACKER
   ========================================================================== */
function trackBeatsAndDownbeats(features, tempoScale, report) {
  const { numFrames, fps, duration, percFlux, kickFlux, snareFlux, totalFlux, melodyFlux, bassEnergy, chroma } = features;

  // Build composite beat activation envelope (heavily favors percussive & kick/snare groove, falls back to melody for solo piano)
  const beatEnv = new Float32Array(numFrames);
  let percSum = 0;
  let melSum = 0;
  for (let i = 0; i < numFrames; i++) {
    percSum += percFlux[i];
    melSum += melodyFlux[i];
  }
  const percWeight = percSum > melSum * 0.25 ? 0.65 : 0.30;
  const melWeight = 1 - percWeight;

  for (let i = 0; i < numFrames; i++) {
    beatEnv[i] =
      percWeight * (0.48 * percFlux[i] + 0.34 * kickFlux[i] + 0.18 * snareFlux[i]) +
      melWeight * (0.65 * melodyFlux[i] + 0.35 * totalFlux[i]);
  }
  const smoothBeat = normalizeEnvelope(smoothArray(beatEnv, 1));

  // Global Tempo Estimation via Perceptually-Weighted Autocorrelation (55 - 205 BPM)
  const minBpm = 55;
  const maxBpm = 205;
  const minLag = Math.max(8, Math.floor((60 * fps) / maxBpm));
  const maxLag = Math.min(Math.floor(numFrames * 0.25), Math.ceil((60 * fps) / minBpm));

  const acf = new Float32Array(maxLag + 1);
  // Downsample stride for fast autocorrelation on long tracks (>5 min)
  const sampleStride = numFrames > 25000 ? 2 : 1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    let cnt = 0;
    for (let i = 0; i < numFrames - lag; i += sampleStride) {
      sum += smoothBeat[i] * smoothBeat[i + lag];
      cnt++;
    }
    acf[lag] = cnt > 0 ? sum / cnt : 0;
  }

  // Octave-folded tempo scoring with gentle perceptual prior around 120 BPM
  let bestLag = Math.round((60 * fps) / 120);
  let bestScore = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * fps) / lag;
    // Log-normal perceptual prior peaking near 118 BPM (avoids half/double tempo traps)
    const logRatio = Math.log2(bpm / 118);
    const prior = Math.exp(-0.5 * (logRatio / 0.58) * (logRatio / 0.58));

    let comb = acf[lag];
    const lag2 = lag * 2;
    const lagHalf = Math.round(lag / 2);
    const lag3 = lag * 3;
    if (lag2 <= maxLag) comb += 0.55 * acf[lag2];
    if (lagHalf >= minLag) comb += 0.28 * acf[lagHalf];
    if (lag3 <= maxLag) comb += 0.22 * acf[lag3];

    const score = comb * prior;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  // Parabolic refinement on raw autocorrelation peak
  if (bestLag > minLag && bestLag < maxLag) {
    const y0 = acf[bestLag - 1];
    const y1 = acf[bestLag];
    const y2 = acf[bestLag + 1];
    const den = 2 * (y0 - 2 * y1 + y2);
    if (Math.abs(den) > 1e-8) {
      const shift = Math.max(-0.5, Math.min(0.5, (y0 - y2) / den));
      bestLag = bestLag + shift;
    }
  }

  const rawBpm = clamp((60 * fps) / Math.max(1, bestLag), 55, 210);
  const targetBpm = clamp(rawBpm * tempoScale, 45, 240);
  const targetPeriod = (60 * fps) / targetBpm;

  report(2, 29, `DP beat tracking around ${targetBpm.toFixed(1)} BPM...`);

  // Ellis Dynamic Programming Beat Tracker (with CASM-inspired tempo elasticity)
  const cumScore = new Float32Array(numFrames);
  const backLink = new Int32Array(numFrames);
  backLink.fill(-1);

  // Tightness weight: higher when autocorrelation periodicity is strong, softer on rubato acoustic tracks
  const maxAcf = acf[Math.round(clamp(bestLag, minLag, maxLag))] || 0.01;
  const meanAcf = acf.reduce((a, b) => a + b, 0) / Math.max(1, maxLag - minLag + 1);
  const periodicity = clamp(maxAcf / Math.max(1e-5, meanAcf), 1, 6);
  const lambda = 4.5 + periodicity * 1.65;

  const winLo = Math.max(4, Math.round(targetPeriod * 0.55));
  const winHi = Math.max(winLo + 2, Math.round(targetPeriod * 1.55));

  for (let t = 0; t < numFrames; t++) {
    let bestPrev = -1;
    let bestPrevScore = -1e9;
    const pStart = Math.max(0, t - winHi);
    const pEnd = t - winLo;

    if (pEnd >= 0) {
      for (let p = pStart; p <= pEnd; p++) {
        const dt = t - p;
        const logDev = Math.log(dt / targetPeriod);
        const penalty = -lambda * logDev * logDev;
        const cand = cumScore[p] + penalty;
        if (cand > bestPrevScore) {
          bestPrevScore = cand;
          bestPrev = p;
        }
      }
    }

    if (bestPrev >= 0 && bestPrevScore > 0) {
      cumScore[t] = smoothBeat[t] + bestPrevScore;
      backLink[t] = bestPrev;
    } else {
      cumScore[t] = smoothBeat[t];
      backLink[t] = -1;
    }
  }

  // Backtrack from highest-scoring frame near end of track
  let endFrame = numFrames - 1;
  let maxEnd = -1e9;
  const tailStart = Math.max(0, numFrames - Math.round(targetPeriod * 2.5));
  for (let t = tailStart; t < numFrames; t++) {
    if (cumScore[t] > maxEnd) {
      maxEnd = cumScore[t];
      endFrame = t;
    }
  }

  const beatFrames = [];
  let cur = endFrame;
  while (cur >= 0) {
    beatFrames.push(cur);
    cur = backLink[cur];
  }
  beatFrames.reverse();

  // Fill leading/trailing beats cleanly so the grid spans [0 .. duration]
  const stepF = targetPeriod;
  while (beatFrames.length > 0 && beatFrames[0] > stepF * 1.05) {
    beatFrames.unshift(Math.max(0, Math.round(beatFrames[0] - stepF)));
  }
  if (beatFrames.length === 0) {
    for (let f = 0; f < numFrames; f += Math.max(1, Math.round(stepF))) {
      beatFrames.push(f);
    }
  }
  while (beatFrames[beatFrames.length - 1] + stepF * 0.95 < numFrames - 1) {
    beatFrames.push(Math.min(numFrames - 1, Math.round(beatFrames[beatFrames.length - 1] + stepF)));
  }

  // Convert beat frames to seconds & refine median BPM from tracked intervals
  const beats = beatFrames.map((f) => f / fps);
  const intervals = [];
  for (let i = 1; i < beats.length; i++) {
    const dt = beats[i] - beats[i - 1];
    if (dt > 0.18 && dt < 1.6) intervals.push(dt);
  }
  intervals.sort((a, b) => a - b);
  const medianIbi = intervals.length > 0 ? intervals[intervals.length >> 1] : 60 / targetBpm;
  const trackedBpm = clamp(60 / medianIbi, 45, 240);

  // Detect 4/4 Downbeat Phase (0..3) using bass + kick + harmonic chroma change
  const phaseScores = [0, 0, 0, 0];
  for (let i = 0; i < beatFrames.length; i++) {
    const f = clamp(Math.round(beatFrames[i]), 0, numFrames - 1);
    const prevF = i > 0 ? clamp(Math.round(beatFrames[i - 1]), 0, numFrames - 1) : f;
    const chromaChange = 1 - cosineSimilarity(chroma, f * 12, prevF * 12, 12);
    const weight =
      0.42 * kickFlux[f] +
      0.28 * bassEnergy[f] +
      0.20 * chromaChange +
      0.10 * smoothBeat[f];
    phaseScores[i & 3] += weight;
  }

  let downbeatPhase = 0;
  for (let p = 1; p < 4; p++) {
    if (phaseScores[p] > phaseScores[downbeatPhase]) downbeatPhase = p;
  }

  const downbeats = [];
  for (let i = downbeatPhase; i < beats.length; i += 4) {
    downbeats.push(beats[i]);
  }

  // Exact piecewise-linear beat<->time mapper
  const beatToTime = (b) => {
    if (beats.length === 0) return b * medianIbi;
    if (b <= 0) return beats[0] + b * medianIbi;
    const last = beats.length - 1;
    if (b >= last) return beats[last] + (b - last) * medianIbi;
    const i0 = Math.floor(b);
    const frac = b - i0;
    return beats[i0] * (1 - frac) + beats[i0 + 1] * frac;
  };

  const timeToBeat = (t) => {
    if (beats.length === 0) return t / medianIbi;
    if (t <= beats[0]) return (t - beats[0]) / medianIbi;
    const last = beats.length - 1;
    if (t >= beats[last]) return last + (t - beats[last]) / medianIbi;
    let lo = 0;
    let hi = last;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (beats[mid] <= t) lo = mid;
      else hi = mid;
    }
    const span = Math.max(1e-6, beats[hi] - beats[lo]);
    return lo + (t - beats[lo]) / span;
  };

  return {
    bpm: trackedBpm,
    rawBpm,
    medianIbi,
    beats,
    beatFrames,
    downbeats,
    downbeatPhase,
    duration,
    fps,
    beatToTime,
    timeToBeat
  };
}

function computeAutoBaseBeats(bpm, difficulty) {
  // Derived from TPS = (BPM / 60) / baseBeats so scroll speed stays readable (2.8 - 6.6 TPS)
  if (bpm >= 185) return 1.0;
  if (bpm <= 72) return difficulty === 'normal' ? 0.5 : 0.25;
  return 0.5;
}

/* ==========================================================================
   STAGE 3: MACRO SONG STRUCTURE SEGMENTATION & MOTIF CLUSTERING
   ========================================================================== */
function segmentSongStructure(features, rhythm) {
  const { numFrames, fps, rms, bassEnergy, vocalEnergy, percEnergy, chroma } = features;
  const { beats, downbeatPhase, duration } = rhythm;

  if (beats.length < 16) {
    return [{
      id: 0,
      label: 'chorus',
      startTime: 0,
      endTime: duration,
      startBeat: 0,
      endBeat: Math.max(4, beats.length - 1),
      energy: 0.7,
      phase: 0,
      motifGroup: 0
    }];
  }

  // Group beats into 4-bar phrases (16 beats); use 2-bar (8 beats) for short tracks (< 70s)
  const phraseBeats = duration < 70 ? 8 : 16;
  const phrases = [];
  const startB = downbeatPhase;

  if (startB > 0) {
    phrases.push(buildPhraseSummary(0, startB, beats, features));
  }
  for (let b = startB; b < beats.length - 1; b += phraseBeats) {
    const endB = Math.min(beats.length - 1, b + phraseBeats);
    if (endB - b >= 4 || phrases.length === 0) {
      phrases.push(buildPhraseSummary(b, endB, beats, features));
    } else if (phrases.length > 0) {
      phrases[phrases.length - 1].endBeat = endB;
      phrases[phrases.length - 1].endTime = beats[endB];
    }
  }

  // Compute global energy statistics
  const energies = phrases.map((p) => p.energy).slice().sort((a, b) => a - b);
  const p60 = energies[Math.floor(energies.length * 0.6)] || 0.5;
  const p30 = energies[Math.floor(energies.length * 0.3)] || 0.25;

  // Cluster recurring phrases into motifGroups via cosine similarity of (12-chroma + 4-band) descriptors
  const motifCenters = [];
  for (const p of phrases) {
    let bestGroup = -1;
    let bestSim = 0;
    for (let g = 0; g < motifCenters.length; g++) {
      const sim = vecCosine(p.descriptor, motifCenters[g]);
      if (sim > bestSim) {
        bestSim = sim;
        bestGroup = g;
      }
    }
    if (bestGroup >= 0 && bestSim >= 0.87) {
      p.motifGroup = bestGroup;
    } else {
      p.motifGroup = motifCenters.length;
      motifCenters.push(p.descriptor);
    }
  }

  // Count how often each motif repeats (choruses repeat and have high energy)
  const groupCounts = new Map();
  for (const p of phrases) {
    groupCounts.set(p.motifGroup, (groupCounts.get(p.motifGroup) || 0) + 1);
  }

  const sections = phrases.map((p, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === phrases.length - 1;
    const repeats = groupCounts.get(p.motifGroup) || 1;
    let label = 'verse';

    if (isFirst && p.energy < p60 * 0.92) {
      label = 'intro';
    } else if (isLast && p.energy < p60 * 0.88) {
      label = 'outro';
    } else if (p.energy >= p60 && (repeats >= 2 || p.energy >= p60 * 1.12)) {
      label = p.vocalEnergy < 0.25 && p.bassEnergy > 0.45 ? 'drop' : 'chorus';
    } else if (idx > 0 && idx < phrases.length - 1 && phrases[idx + 1].energy >= p60 && p.energy < p60) {
      label = 'pre-chorus';
    } else if (p.energy <= p30 && idx > 1 && idx < phrases.length - 1) {
      label = 'bridge';
    }

    // Visual theme phase: 1 = Pink/Magenta + floating musical notes (chorus/drop), 0 = Blue/Violet + glass diamonds
    const phase = (label === 'chorus' || label === 'drop') ? 1 : 0;

    return {
      id: idx,
      label,
      startTime: p.startTime,
      endTime: idx === phrases.length - 1 ? duration : p.endTime,
      startBeat: p.startBeat,
      endBeat: p.endBeat,
      energy: Number(p.energy.toFixed(3)),
      phase,
      motifGroup: p.motifGroup
    };
  });

  // Guarantee at least one phase-1 (pink chorus/drop) visual lift on songs > 35s
  if (duration > 35 && !sections.some((s) => s.phase === 1)) {
    let loudest = 0;
    for (let i = 1; i < sections.length; i++) {
      if (sections[i].energy > sections[loudest].energy) loudest = i;
    }
    sections[loudest].label = 'chorus';
    sections[loudest].phase = 1;
  }

  return sections;
}

function buildPhraseSummary(startBeat, endBeat, beats, features) {
  const { numFrames, fps, rms, bassEnergy, vocalEnergy, percEnergy, chroma } = features;
  const startTime = beats[startBeat] || 0;
  const endTime = beats[endBeat] || features.duration;
  const f0 = clamp(Math.floor(startTime * fps), 0, numFrames - 1);
  const f1 = clamp(Math.ceil(endTime * fps), f0 + 1, numFrames);
  const len = Math.max(1, f1 - f0);

  const desc = new Float32Array(16);
  let eSum = 0;
  let bSum = 0;
  let vSum = 0;
  let pSum = 0;

  for (let f = f0; f < f1; f++) {
    eSum += rms[f];
    bSum += bassEnergy[f];
    vSum += vocalEnergy[f];
    pSum += percEnergy[f];
    const cOff = f * 12;
    for (let c = 0; c < 12; c++) desc[c] += chroma[cOff + c];
  }

  for (let c = 0; c < 12; c++) desc[c] /= len;
  const meanRms = eSum / len;
  const meanBass = bSum / len;
  const meanVocal = vSum / len;
  const meanPerc = pSum / len;

  desc[12] = meanRms * 1.4;
  desc[13] = meanBass * 1.1;
  desc[14] = meanVocal * 1.1;
  desc[15] = meanPerc * 1.0;

  return {
    startBeat,
    endBeat,
    startTime,
    endTime,
    energy: meanRms * 0.5 + meanBass * 0.25 + meanPerc * 0.25,
    bassEnergy: meanBass,
    vocalEnergy: meanVocal,
    descriptor: desc,
    motifGroup: 0
  };
}

/* ==========================================================================
   STAGE 4: HIERARCHICAL VOCAL / RAP / MELODY / DRUM SALIENCE ROUTER
   ========================================================================== */
function extractSalientEvents(features, pitch, rhythm, sections, preset, baseBeats) {
  const {
    numFrames, fps, rms,
    kickFlux, snareFlux, percFlux, vocalFlux, melodyFlux, totalFlux,
    vocalEnergy, harmonicEnergy, percEnergy
  } = features;
  const { f0Midi, voiced, rapLikelihood } = pitch;
  const { beats, downbeatPhase, beatToTime } = rhythm;

  const events = [];
  const totalBeats = beats.length - 1;
  if (totalBeats <= 1) return events;

  // Estimate global noise floor to skip dead silence at song start/end
  const rmsSamples = [];
  const rStep = Math.max(1, Math.floor(numFrames / 1024));
  for (let i = 0; i < numFrames; i += rStep) rmsSamples.push(rms[i]);
  rmsSamples.sort((a, b) => a - b);
  const activeRmsFloor = Math.max(0.035, (rmsSamples[Math.floor(rmsSamples.length * 0.15)] || 0.02) * 1.25);

  // Build adaptive thresholds for onset verification
  const vocalThresh = adaptiveThreshold(vocalFlux, 18, 1.15, 0.06);
  const melodyThresh = adaptiveThreshold(melodyFlux, 18, 1.15, 0.06);
  const percThresh = adaptiveThreshold(percFlux, 18, 1.18, 0.06);
  const totalThresh = adaptiveThreshold(totalFlux, 18, 1.12, 0.05);

  // Helper to get active section for a beat
  const getSectionAtBeat = (b) => {
    for (let i = 0; i < sections.length; i++) {
      if (b >= sections[i].startBeat && b < sections[i].endBeat) return sections[i];
    }
    return sections[sections.length - 1];
  };

  // Detect whether each 4-beat bar leans straight (4 slots/beat) or triplet (3 slots/beat)
  let lastEventTime = -10;

  for (let bIdx = 0; bIdx < totalBeats; bIdx++) {
    const sec = getSectionAtBeat(bIdx);
    const beatStart = beatToTime(bIdx);
    const beatEnd = beatToTime(bIdx + 1);
    const beatDur = Math.max(0.15, beatEnd - beatStart);

    // Skip dead silence / empty lead-in or fade-out
    const fStart = clamp(Math.floor(beatStart * fps), 0, numFrames - 1);
    const fEnd = clamp(Math.ceil(beatEnd * fps), fStart + 1, numFrames);
    let beatRmsMax = 0;
    let beatVocalMean = 0;
    let beatRapMean = 0;
    let beatHarmMean = 0;
    let beatPercMean = 0;
    for (let f = fStart; f < fEnd; f++) {
      if (rms[f] > beatRmsMax) beatRmsMax = rms[f];
      beatVocalMean += vocalEnergy[f];
      beatRapMean += rapLikelihood[f];
      beatHarmMean += harmonicEnergy[f];
      beatPercMean += percEnergy[f];
    }
    const fLen = Math.max(1, fEnd - fStart);
    beatVocalMean /= fLen;
    beatRapMean /= fLen;
    beatHarmMean /= fLen;
    beatPercMean /= fLen;

    if (beatRmsMax < activeRmsFloor) continue;

    // Choose subdivision for this beat: Straight (2 or 4) vs. Triplet (3)
    let subDiv = preset.allowSixteenths ? 4 : 2;
    if (preset.allowTriplets && beatDur >= 0.36) {
      const eStraight =
        sampleLocalPeak(totalFlux, Math.round(beatToTime(bIdx + 0.5) * fps), 2) +
        sampleLocalPeak(totalFlux, Math.round(beatToTime(bIdx + 0.25) * fps), 1) * 0.5 +
        sampleLocalPeak(totalFlux, Math.round(beatToTime(bIdx + 0.75) * fps), 1) * 0.5;
      const eTriplet =
        sampleLocalPeak(totalFlux, Math.round(beatToTime(bIdx + 1 / 3) * fps), 2) +
        sampleLocalPeak(totalFlux, Math.round(beatToTime(bIdx + 2 / 3) * fps), 2);
      if (eTriplet > eStraight * 1.28 && eTriplet > 0.55) {
        subDiv = 3;
      }
    }

    // Hierarchical Layer Weights ("Who Owns the Tiles?")
    const vocalActive = beatVocalMean > 0.20;
    const isRapBeat = vocalActive && beatRapMean > 0.44;
    const isChorusOrDrop = sec.label === 'chorus' || sec.label === 'drop';
    const isDownbeat = ((bIdx - downbeatPhase) & 3) === 0;

    let wVocal = vocalActive ? 0.52 : 0.08;
    let wMelody = vocalActive ? 0.22 : (beatHarmMean > beatPercMean * 0.55 ? 0.56 : 0.24);
    let wDrum = vocalActive ? 0.26 : (1 - wVocal - wMelody);

    if (sec.label === 'drop' && !vocalActive) {
      wMelody = 0.42;
      wDrum = 0.52;
      wVocal = 0.06;
    }

    const baseThresh =
      preset.salienceThreshold -
      (isChorusOrDrop ? preset.chorusBoost : 0) +
      (sec.label === 'intro' || sec.label === 'outro' ? 0.05 : 0);

    for (let s = 0; s < subDiv; s++) {
      const subFrac = s / subDiv;
      const beatPos = bIdx + subFrac;
      const timeSec = beatToTime(beatPos);
      if (timeSec < 0.08 || timeSec > rhythm.duration - 0.12) continue;

      const fCenter = clamp(Math.round(timeSec * fps), 0, numFrames - 1);
      const searchRad = subDiv === 4 ? 1 : 2;

      const vPeak = sampleLocalPeak(vocalFlux, fCenter, searchRad);
      const mPeak = sampleLocalPeak(melodyFlux, fCenter, searchRad);
      const kPeak = sampleLocalPeak(kickFlux, fCenter, searchRad);
      const sPeak = sampleLocalPeak(snareFlux, fCenter, searchRad);
      const pPeak = sampleLocalPeak(percFlux, fCenter, searchRad);
      const tPeak = sampleLocalPeak(totalFlux, fCenter, searchRad);

      // Pitch jump onset bonus (crucial for smooth legato singing where amplitude barely spikes!)
      let pitchJumpBonus = 0;
      const fPrev = Math.max(0, fCenter - 3);
      const curMidi = sampleLocalMidi(f0Midi, voiced, fCenter, 2);
      const prevMidi = sampleLocalMidi(f0Midi, voiced, fPrev, 2);
      if (curMidi > 0 && prevMidi > 0 && Math.abs(curMidi - prevMidi) >= 1.5) {
        pitchJumpBonus = 0.28;
      } else if (curMidi > 0 && prevMidi === 0) {
        // Fresh vocal/melodic phrase entrance
        pitchJumpBonus = 0.34;
      }

      const drumScore = 0.48 * kPeak + 0.36 * sPeak + 0.16 * pPeak;
      const vocalScore = vPeak + (vocalActive ? pitchJumpBonus : 0);
      const melodyScore = mPeak + (!vocalActive ? pitchJumpBonus * 0.85 : 0);

      // Metric hierarchy prior: downbeats & main beats carry natural rhythmic gravity
      let metricPrior = 0;
      if (s === 0 && isDownbeat) metricPrior = 0.16;
      else if (s === 0) metricPrior = 0.09;
      else if (subDiv === 4 && s === 2) metricPrior = 0.04;
      else if (subDiv === 2 && s === 1) metricPrior = 0.04;
      else metricPrior = -0.05; // 16ths / triplets must earn their place with real acoustic transients

      const salience =
        wVocal * vocalScore +
        wMelody * melodyScore +
        wDrum * drumScore +
        metricPrior;

      // Require genuine acoustic onset above adaptive floor (unless strong downbeat entrance)
      const passesAdaptive =
        vPeak >= vocalThresh[fCenter] * 0.78 ||
        mPeak >= melodyThresh[fCenter] * 0.78 ||
        pPeak >= percThresh[fCenter] * 0.82 ||
        tPeak >= totalThresh[fCenter] * 0.85 ||
        pitchJumpBonus >= 0.28;

      const isSubStrong = salience >= baseThresh && (passesAdaptive || (s === 0 && isDownbeat && rms[fCenter] > activeRmsFloor * 1.8));
      if (!isSubStrong) continue;

      // Enforce physical thumb inter-onset spacing
      const dt = timeSec - lastEventTime;
      if (dt < preset.minInterOnsetSec) {
        // Replace previous event only if this one is dramatically stronger & close
        if (events.length > 0 && salience > events[events.length - 1].salience + 0.24 && dt < 0.065) {
          events[events.length - 1] = makeRawEvent({
            beatPos, timeSec, salience, curMidi, isRapBeat, vocalScore, melodyScore, drumScore,
            kPeak, sPeak, isDownbeat, isChorusOrDrop, sec, fCenter, features, pitch, rhythm, baseBeats
          });
          lastEventTime = timeSec;
        }
        continue;
      }

      events.push(makeRawEvent({
        beatPos, timeSec, salience, curMidi, isRapBeat, vocalScore, melodyScore, drumScore,
        kPeak, sPeak, isDownbeat, isChorusOrDrop, sec, fCenter, features, pitch, rhythm, baseBeats
      }));
      lastEventTime = timeSec;
    }
  }

  // Fallback safeguard for extremely ambient / minimal tracks so chart is never sparse/empty
  if (events.length < Math.max(8, Math.floor(totalBeats * 0.35))) {
    const existingBeats = new Set(events.map((e) => Math.round(e.beatPos * 4)));
    for (let b = 0; b < totalBeats; b++) {
      const t = beatToTime(b);
      const f = clamp(Math.round(t * fps), 0, numFrames - 1);
      if (rms[f] < activeRmsFloor) continue;
      if (!existingBeats.has(b * 4)) {
        const sec = getSectionAtBeat(b);
        events.push({
          beatPos: b,
          timeSec: t,
          salience: 0.45,
          midi: sampleLocalMidi(f0Midi, voiced, f, 2),
          source: 'melody',
          isDoubleCandidate: false,
          sustainSec: 0,
          sectionId: sec.id,
          sectionPhase: sec.phase,
          motifGroup: sec.motifGroup,
          isDownbeat: ((b - downbeatPhase) & 3) === 0
        });
      }
    }
    events.sort((a, b) => a.beatPos - b.beatPos);
  }

  return events;
}

function makeRawEvent({
  beatPos, timeSec, salience, curMidi, isRapBeat, vocalScore, melodyScore, drumScore,
  kPeak, sPeak, isDownbeat, isChorusOrDrop, sec, fCenter, features, pitch, rhythm, baseBeats
}) {
  // Determine dominant musical source tag
  let source = 'melody';
  if (vocalScore >= melodyScore && vocalScore >= drumScore * 0.9) {
    source = isRapBeat ? 'rap' : 'vocal';
  } else if (drumScore > melodyScore * 1.15) {
    source = 'drum';
  }

  // Estimate acoustic sustain duration (how long this vocal/melodic note truly holds)
  const sustainSec = measureAcousticSustain(fCenter, curMidi, source, features, pitch);

  // Double Tile candidate: high-impact chorus/drop downbeats or heavy simultaneous vocal + kick/snare hits
  const hasHeavyHit = (kPeak > 0.58 || sPeak > 0.62) && (vocalScore > 0.38 || melodyScore > 0.42);
  const isDoubleCandidate =
    (isChorusOrDrop && isDownbeat && salience > 0.56) ||
    (isChorusOrDrop && hasHeavyHit && salience > 0.66) ||
    (isDownbeat && kPeak > 0.72 && salience > 0.68);

  return {
    beatPos,
    timeSec,
    salience,
    midi: curMidi,
    source,
    isDoubleCandidate,
    sustainSec,
    sectionId: sec.id,
    sectionPhase: sec.phase,
    motifGroup: sec.motifGroup,
    isDownbeat
  };
}

function measureAcousticSustain(fStart, startMidi, source, features, pitch) {
  if (source === 'drum' || source === 'rap') return 0;
  const { numFrames, fps, rms, harmonicEnergy, vocalEnergy, totalFlux } = features;
  const { f0Midi, voiced } = pitch;

  const initEnergy = Math.max(harmonicEnergy[fStart], vocalEnergy[fStart], rms[fStart]);
  if (initEnergy < 0.16) return 0;

  const maxLookFrames = Math.min(numFrames - fStart - 1, Math.round(fps * 2.4));
  const minFrames = Math.round(fps * 0.24);
  let holdFrames = 0;

  for (let d = 2; d < maxLookFrames; d++) {
    const f = fStart + d;
    const curE = Math.max(harmonicEnergy[f], vocalEnergy[f], rms[f] * 0.85);

    // Stop sustain if energy drops below 42% of onset energy
    if (curE < initEnergy * 0.42) break;

    // Stop sustain if a strong new harmonic/vocal attack occurs after minFrames
    if (d > minFrames && totalFlux[f] > 0.62 && totalFlux[f] > totalFlux[f - 1] * 1.35) break;

    // Stop sustain if singing pitch shifts to a new note (>= 1.6 semitones)
    if (startMidi > 0 && voiced[f] && Math.abs(f0Midi[f] - startMidi) >= 1.6) break;

    holdFrames = d;
  }

  return holdFrames / fps;
}

/* ==========================================================================
   STAGE 5: ZERO-GAP BEAT GEOMETRY & LONG-TILE SUSTAINS
   ========================================================================== */
function buildZeroGapGeometry(rawEvents, features, pitch, rhythm, sections, preset, baseBeats) {
  const { beatToTime, timeToBeat, fps, rms, numFrames } = { ...rhythm, fps: features.fps, rms: features.rms, numFrames: features.numFrames };
  const geo = [];
  const n = rawEvents.length;
  if (n === 0) return geo;

  // Cap Double Tile density to preset maxDoubleRatio and avoid back-to-back doubles at very high speed
  const maxDoubles = Math.max(2, Math.floor(n * preset.maxDoubleRatio));
  const doubleCandidates = [];
  for (let i = 0; i < n; i++) {
    if (rawEvents[i].isDoubleCandidate) {
      doubleCandidates.push({ idx: i, salience: rawEvents[i].salience });
    }
  }
  doubleCandidates.sort((a, b) => b.salience - a.salience);

  const chosenDoubles = new Set();
  for (const cand of doubleCandidates) {
    if (chosenDoubles.size >= maxDoubles) break;
    // Prevent doubles faster than 280 ms apart unless Expert chorus
    const prevIdx = cand.idx - 1;
    const nextIdx = cand.idx + 1;
    const tooClosePrev = prevIdx >= 0 && chosenDoubles.has(prevIdx) &&
      (rawEvents[cand.idx].timeSec - rawEvents[prevIdx].timeSec) < (preset.minInterOnsetSec * 2.1);
    const tooCloseNext = nextIdx < n && chosenDoubles.has(nextIdx) &&
      (rawEvents[nextIdx].timeSec - rawEvents[cand.idx].timeSec) < (preset.minInterOnsetSec * 2.1);
    if (!tooClosePrev && !tooCloseNext) {
      chosenDoubles.add(cand.idx);
    }
  }

  for (let i = 0; i < n; i++) {
    const ev = rawEvents[i];
    const next = i + 1 < n ? rawEvents[i + 1] : null;
    const startBeat = ev.beatPos;
    const startTime = ev.timeSec;

    // Available beat span before next event
    const gapBeats = next ? Math.max(0.05, next.beatPos - startBeat) : baseBeats;
    const gapUnits = gapBeats / baseBeats;
    const isDouble = chosenDoubles.has(i);

    // Check if there is a true musical rest (low audio energy dip) between this note and next
    let hasAcousticRest = false;
    if (next && gapUnits > 1.35) {
      const midT = 0.5 * (startTime + next.timeSec);
      const midF = clamp(Math.round(midT * fps), 0, numFrames - 1);
      const startF = clamp(Math.round(startTime * fps), 0, numFrames - 1);
      if (rms[midF] < rms[startF] * 0.35 || rms[midF] < 0.08) {
        hasAcousticRest = true;
      }
    }

    let type = 'normal';
    let lengthUnits = 1.0;
    let endBeat = startBeat + baseBeats;
    let attachedNext = false;

    if (isDouble) {
      // Double Tiles are crisp 1.0-unit tiles (or scaled cleanly if tight)
      type = 'double';
      lengthUnits = Math.min(1.0, Math.max(0.85, gapUnits));
      endBeat = startBeat + lengthUnits * baseBeats;
      attachedNext = next !== null && Math.abs(gapUnits - lengthUnits) < 0.08;
    } else {
      // Evaluate Long Tile sustain vs. Normal flush-attached tile
      const sustainBeats = ev.sustainSec > 0 ? Math.max(0, timeToBeat(startTime + ev.sustainSec) - startBeat) : 0;
      const sustainUnits = sustainBeats / baseBeats;

      const qualifiesLong =
        !hasAcousticRest &&
        gapUnits >= preset.minHoldUnits &&
        (sustainUnits >= preset.minHoldUnits * 0.9 || (ev.source !== 'drum' && gapUnits >= 1.95 && rms[clamp(Math.round(((startTime + (next ? next.timeSec : startTime + 0.5)) * 0.5) * fps), 0, numFrames - 1)] > 0.22));

      if (qualifiesLong) {
        type = 'long';
        // Leave clean visual release breathing if sustain ends well before next note, or attach flush if continuous
        const rawHoldUnits = Math.min(preset.maxHoldUnits, Math.max(preset.minHoldUnits, sustainUnits || gapUnits));
        if (next && Math.abs(gapUnits - rawHoldUnits) <= 0.45 && gapUnits <= preset.maxHoldUnits) {
          // Exact 0px flush attachment to next tile!
          lengthUnits = gapUnits;
          endBeat = next.beatPos;
          attachedNext = true;
        } else {
          lengthUnits = Math.min(gapUnits - 0.12, rawHoldUnits);
          lengthUnits = Math.max(preset.minHoldUnits, Math.round(lengthUnits * 4) / 4);
          endBeat = startBeat + lengthUnits * baseBeats;
          attachedNext = next !== null && (next.beatPos - endBeat) / baseBeats < 0.08;
        }
      } else {
        // Normal Tile:
        // Zero-gap Magic Tiles / PT2 attachment rule:
        // If gap to next tile is between 0.78 and 1.38 units (and no silence), attach 100% flush!
        type = 'normal';
        if (next && !hasAcousticRest && gapUnits >= 0.76 && gapUnits <= 1.38) {
          lengthUnits = gapUnits;
          endBeat = next.beatPos;
          attachedNext = true;
        } else if (next && gapUnits < 0.76) {
          // Rapid 16th/triplet burst: snap to compact tile without vertical overlap across same lane
          lengthUnits = Math.max(0.62, gapUnits);
          endBeat = next.beatPos;
          attachedNext = true;
        } else {
          // Genuine musical rest follows -> crisp 1.0 unit tile with clean open whitespace above
          lengthUnits = 1.0;
          endBeat = startBeat + baseBeats;
          attachedNext = false;
        }
      }
    }

    const endTime = beatToTime(endBeat);

    geo.push({
      seqIndex: i,
      type,
      startBeat,
      endBeat,
      time: startTime,
      endTime: Math.max(startTime + 0.06, endTime),
      duration: Math.max(0.06, endTime - startTime),
      lengthUnits: Number(lengthUnits.toFixed(3)),
      attachedPrev: i > 0 ? geo[i - 1].attachedNext : false,
      attachedNext,
      source: ev.source,
      midi: ev.midi,
      salience: ev.salience,
      sectionId: ev.sectionId,
      sectionPhase: ev.sectionPhase,
      motifGroup: ev.motifGroup,
      isDownbeat: ev.isDownbeat
    });
  }

  return geo;
}

/* ==========================================================================
   STAGE 6: MINIMAX VITERBI 4-LANE ERGONOMIC CHOREOGRAPHY + MOTIF LOCKING
   ========================================================================== */
// State space per event:
//  - Single / Long tile: 4 states => [0], [1], [2], [3]
//  - Double tile:        2 states => [0, 2] (Lanes 1-3), [1, 3] (Lanes 2-4)
const SINGLE_STATES = [[0], [1], [2], [3]];
const DOUBLE_STATES = [[0, 2], [1, 3]];

function choreographWithViterbi(geoEvents, sections, rhythm, baseBeats) {
  const n = geoEvents.length;
  if (n === 0) return [];

  // Partition events by musical section so motifGroups can lock & mirror repeated choruses/verses
  const bySection = new Map();
  for (const ev of geoEvents) {
    if (!bySection.has(ev.sectionId)) bySection.set(ev.sectionId, []);
    bySection.get(ev.sectionId).push(ev);
  }

  const motifMemory = new Map(); // motifGroup -> { lanesByRelBeat: Array<{ relBeat, lanes }>, seenCount }
  const assignedStates = new Array(n);

  let prevTailState = null;
  let prevTailEvent = null;

  for (const sec of sections) {
    const secEvents = bySection.get(sec.id);
    if (!secEvents || secEvents.length === 0) continue;

    // Check if this section repeats a previously choreographed motifGroup
    const prevMotif = motifMemory.get(sec.motifGroup);
    const canReuseMotif =
      prevMotif &&
      secEvents.length >= 6 &&
      Math.abs(prevMotif.events.length - secEvents.length) <= Math.max(3, Math.floor(secEvents.length * 0.25));

    let secStates;
    if (canReuseMotif) {
      // Alternate horizontal mirroring (1<->4, 2<->3) on repeated laps/choruses just like Piano Tiles 2
      const mirror = (prevMotif.seenCount % 2) === 1;
      secStates = solveSectionViterbi(secEvents, prevTailState, prevTailEvent, prevMotif, sec.startBeat, mirror);
      prevMotif.seenCount++;
    } else {
      secStates = solveSectionViterbi(secEvents, prevTailState, prevTailEvent, null, sec.startBeat, false);
      if (secEvents.length >= 6) {
        motifMemory.set(sec.motifGroup, {
          events: secEvents.map((e, idx) => ({
            relBeat: e.startBeat - sec.startBeat,
            type: e.type,
            lanes: secStates[idx]
          })),
          seenCount: 1
        });
      }
    }

    for (let i = 0; i < secEvents.length; i++) {
      assignedStates[secEvents[i].seqIndex] = secStates[i];
    }
    prevTailState = secStates[secStates.length - 1];
    prevTailEvent = secEvents[secEvents.length - 1];
  }

  // Expand choreography states into individual renderable Tile objects
  const tiles = [];
  let nextTileId = 1;
  let nextGroupId = 1;

  for (let i = 0; i < n; i++) {
    const ev = geoEvents[i];
    const lanes = assignedStates[i] || (ev.type === 'double' ? [0, 2] : [i % 4]);
    const groupId = lanes.length > 1 ? nextGroupId++ : null;

    for (const lane of lanes) {
      tiles.push({
        id: nextTileId++,
        lane,
        type: lanes.length > 1 ? 'double' : ev.type,
        groupId,
        time: Number(ev.time.toFixed(4)),
        endTime: Number(ev.endTime.toFixed(4)),
        duration: Number(ev.duration.toFixed(4)),
        startBeat: Number(ev.startBeat.toFixed(4)),
        endBeat: Number(ev.endBeat.toFixed(4)),
        lengthUnits: ev.lengthUnits,
        source: ev.source,
        midi: Math.round(ev.midi || 0),
        sectionPhase: ev.sectionPhase,
        attachedPrev: ev.attachedPrev
      });
    }
  }

  return tiles;
}

function solveSectionViterbi(secEvents, prevTailState, prevTailEvent, motifRef, sectionStartBeat, mirrorMotif) {
  const m = secEvents.length;
  const stateLists = secEvents.map((e) => (e.type === 'double' ? DOUBLE_STATES : SINGLE_STATES));

  // Track both cumulative cost and minimax peak cost (blended objective for smooth difficulty curve)
  const dp = new Array(m);
  const back = new Array(m);

  // Build quick lookup from motif template (relative beat -> preferred lanes)
  const getMotifTarget = (ev) => {
    if (!motifRef) return null;
    const rel = ev.startBeat - sectionStartBeat;
    let best = null;
    let bestDiff = 0.18;
    for (const ref of motifRef.events) {
      const d = Math.abs(ref.relBeat - rel);
      if (d < bestDiff && ref.type === ev.type) {
        bestDiff = d;
        best = ref.lanes;
      }
    }
    if (!best) return null;
    return mirrorMotif ? best.map((l) => 3 - l) : best;
  };

  // Initialize first event in section
  dp[0] = new Float64Array(stateLists[0].length);
  back[0] = new Int32Array(stateLists[0].length).fill(-1);
  const motif0 = getMotifTarget(secEvents[0]);

  for (let s = 0; s < stateLists[0].length; s++) {
    const st = stateLists[0][s];
    let cost = 0;
    if (prevTailState && prevTailEvent) {
      cost += transitionCost(prevTailEvent, prevTailState, secEvents[0], st, null);
    } else if (st.length === 1) {
      // Gentle center bias on very first tile of the song
      cost += (st[0] === 1 || st[0] === 2) ? 0 : 0.35;
    }
    if (motif0 && !lanesEqual(st, motif0)) cost += 3.2;
    dp[0][s] = cost;
  }

  // Forward Viterbi DP pass
  for (let i = 1; i < m; i++) {
    const curEv = secEvents[i];
    const prevEv = secEvents[i - 1];
    const curStates = stateLists[i];
    const prevStates = stateLists[i - 1];
    const motifTarget = getMotifTarget(curEv);

    dp[i] = new Float64Array(curStates.length);
    back[i] = new Int32Array(curStates.length);

    for (let cs = 0; cs < curStates.length; cs++) {
      const st = curStates[cs];
      let bestCost = 1e12;
      let bestPrev = 0;

      for (let ps = 0; ps < prevStates.length; ps++) {
        const pSt = prevStates[ps];
        // Peek 2 steps back via backpointer for trill / stair flow awareness
        const p2Idx = back[i - 1][ps];
        const p2St = i >= 2 && p2Idx >= 0 ? stateLists[i - 2][p2Idx] : null;

        const stepCost = transitionCost(prevEv, pSt, curEv, st, p2St);
        const total = dp[i - 1][ps] + stepCost;
        if (total < bestCost) {
          bestCost = total;
          bestPrev = ps;
        }
      }

      if (motifTarget && !lanesEqual(st, motifTarget)) {
        bestCost += 3.2; // Strong motif consistency lock while still respecting hard ergonomic bans
      }

      dp[i][cs] = bestCost;
      back[i][cs] = bestPrev;
    }
  }

  // Backtrack optimal lane trajectory
  const chosen = new Array(m);
  let bestLast = 0;
  for (let s = 1; s < dp[m - 1].length; s++) {
    if (dp[m - 1][s] < dp[m - 1][bestLast]) bestLast = s;
  }

  let cur = bestLast;
  for (let i = m - 1; i >= 0; i--) {
    chosen[i] = stateLists[i][cur];
    cur = back[i][cur];
  }

  return chosen;
}

function transitionCost(prevEv, prevLanes, curEv, curLanes, prev2Lanes) {
  const dt = Math.max(0.04, curEv.time - prevEv.time);
  const overlap = prevEv.endBeat > curEv.startBeat + 0.02;

  // Hard Constraint 1: NEVER overlap two tiles in the same lane
  for (const pl of prevLanes) {
    if (curLanes.includes(pl)) {
      if (overlap) return 1e6;
    }
  }

  // Hard Constraint 2: NEVER repeat the exact same single lane back-to-back
  // (Classic Piano Tiles / Magic Tiles zero-gap visual clarity + prevents thumb jack stalls)
  if (prevLanes.length === 1 && curLanes.length === 1 && prevLanes[0] === curLanes[0]) {
    if (curEv.attachedPrev || dt < 0.48) return 1e5;
    return 18.0; // Even after a long rest, strongly prefer switching lanes
  }

  // Double -> Double: strongly enforce alternating [0,2] <-> [1,3] Jumptrills!
  if (prevLanes.length === 2 && curLanes.length === 2) {
    return lanesEqual(prevLanes, curLanes) ? 45.0 : -1.2;
  }

  // Double -> Single or Single -> Double (Hopscotch syncopation: [0,2] -> 1 -> [1,3])
  if (prevLanes.length !== curLanes.length) {
    let shared = 0;
    for (const l of curLanes) {
      if (prevLanes.includes(l)) shared++;
    }
    if (shared > 0) return dt < 0.28 ? 16.0 : 5.5;
    return -0.6;
  }

  // Single -> Single ergonomic scoring (Thumb split: Left = 0,1 | Right = 2,3)
  const p = prevLanes[0];
  const c = curLanes[0];
  const pHand = p < 2 ? 0 : 1;
  const cHand = c < 2 ? 0 : 1;
  const laneDist = Math.abs(c - p);

  let cost = 0;

  // 1. Hand Alternation (crucial on rapid streams, trills & rap flows)
  if (pHand === cHand) {
    // Same-thumb shift (0<->1 or 2<->3)
    if (dt < 0.16) cost += 7.5;      // Very fast same-thumb jump hurts flow
    else if (dt < 0.25) cost += 2.6; // Moderate speed: prefer cross-thumb
    else cost += 0.35;               // Comfortable tempo: smooth stairs welcome
  } else {
    // Cross-thumb alternation!
    if (dt < 0.26) cost -= 1.3;
    // Slight preference against wide 0<->3 leap on very fast streams
    if (laneDist === 3 && dt < 0.20) cost += 1.1;
  }

  // 2. Melodic Pitch-Contour Coupling (Rising pitch -> right, Falling pitch -> left)
  if (prevEv.midi > 0 && curEv.midi > 0) {
    const dMidi = curEv.midi - prevEv.midi;
    const dLane = c - p;
    if (Math.abs(dMidi) >= 1.5) {
      if (Math.sign(dMidi) === Math.sign(dLane)) {
        cost -= 1.65; // Matches natural piano left-to-right contour
      } else {
        cost += 1.45;
      }
    } else if (Math.abs(dMidi) < 1.2 && dt < 0.26) {
      // Repeated pitch on fast rhythm -> reward crisp cross-thumb trill!
      if (pHand !== cHand && laneDist <= 2) cost -= 1.0;
    }
  }

  // 3. Pattern Momentum (Stairs & Controlled Trills vs. Stale Oscillation)
  if (prev2Lanes && prev2Lanes.length === 1) {
    const p2 = prev2Lanes[0];
    const step1 = p - p2;
    const step2 = c - p;

    // Reward smooth stairs (0->1->2->3 or 3->2->1->0) when pitch moves smoothly
    if (Math.abs(step1) === 1 && step1 === step2 && dt >= 0.16) {
      cost -= 0.75;
    }
    // Slight penalty for mindless 2-lane back-and-forth when tempo is relaxed (keeps all 4 lanes alive)
    if (c === p2 && dt > 0.28) {
      cost += 1.25;
    }
  }

  return cost;
}

/* ==========================================================================
   STAGE 7: AUTOMATED PHASE-ANCHOR QA & SELF-REPAIR
   ========================================================================== */
function runAutomatedQAAndRepair(tiles, features, rhythm, baseBeats, globalRapScore) {
  const { totalFlux, vocalFlux, fps, numFrames } = features;
  let repairedCollisions = 0;
  let repairedSameLane = 0;
  let repairedDoubles = 0;
  let repairedMonotony = 0;

  // Sort strictly by start time, then lane
  tiles.sort((a, b) => (a.time - b.time) || (a.lane - b.lane));

  // 7A. Global Grid-Phase Anchor Audit (ChartGenEval-style micro-shift scan: -45ms .. +45ms)
  const stepMs = 2;
  let bestShiftMs = 0;
  let bestEnergy = -1;
  let zeroEnergy = 0;

  // Sample up to 240 tiles evenly for fast phase audit
  const stride = Math.max(1, Math.floor(tiles.length / 240));
  for (let shiftMs = -44; shiftMs <= 44; shiftMs += stepMs) {
    const shiftSec = shiftMs / 1000;
    let sum = 0;
    for (let i = 0; i < tiles.length; i += stride) {
      const t = tiles[i].time + shiftSec;
      const f = clamp(Math.round(t * fps), 0, numFrames - 1);
      sum += totalFlux[f] * 0.65 + vocalFlux[f] * 0.35;
    }
    // Gentle zero-shift anchor so we only shift when acoustic alignment genuinely improves
    const anchored = sum * (1 - Math.abs(shiftMs) * 0.0012);
    if (shiftMs === 0) zeroEnergy = anchored;
    if (anchored > bestEnergy) {
      bestEnergy = anchored;
      bestShiftMs = shiftMs;
    }
  }

  // Apply global phase repair if consistent drift > 6ms and improves alignment >= 5%
  let appliedOffsetMs = 0;
  if (Math.abs(bestShiftMs) > 6 && bestEnergy > zeroEnergy * 1.05) {
    appliedOffsetMs = bestShiftMs;
    const shiftSec = bestShiftMs / 1000;
    for (const tile of tiles) {
      tile.time = Number(Math.max(0.05, tile.time + shiftSec).toFixed(4));
      tile.endTime = Number(Math.max(tile.time + 0.06, tile.endTime + shiftSec).toFixed(4));
    }
  }

  // 7B. Double-Tile Legal Pair Enforcement (strictly 0-2 or 1-3)
  const groups = new Map();
  for (const tile of tiles) {
    if (tile.groupId !== null) {
      if (!groups.has(tile.groupId)) groups.set(tile.groupId, []);
      groups.get(tile.groupId).push(tile);
    }
  }
  for (const pair of groups.values()) {
    if (pair.length === 2) {
      pair.sort((a, b) => a.lane - b.lane);
      const valid =
        (pair[0].lane === 0 && pair[1].lane === 2) ||
        (pair[0].lane === 1 && pair[1].lane === 3);
      if (!valid) {
        pair[0].lane = 0;
        pair[1].lane = 2;
        repairedDoubles++;
      }
    }
  }

  // 7C. Per-Lane Overlap & Consecutive Same-Lane Single Self-Repair
  const lastTileInLane = [null, null, null, null];
  let prevSingle = null;
  const recentLanes = [];

  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];

    // Check overlap in current lane
    const prevInSame = lastTileInLane[t.lane];
    if (prevInSame && prevInSame.endTime > t.time + 0.015) {
      // Trim previous tile if long, or relocate single tile to a free lane
      if (t.groupId === null) {
        const freeLane = findFreeLane(t.time, lastTileInLane, prevSingle ? prevSingle.lane : -1);
        if (freeLane !== -1) {
          t.lane = freeLane;
          repairedCollisions++;
        } else {
          prevInSame.endTime = Number(Math.max(prevInSame.time + 0.06, t.time - 0.01).toFixed(4));
          prevInSame.duration = Number((prevInSame.endTime - prevInSame.time).toFixed(4));
          repairedCollisions++;
        }
      } else {
        prevInSame.endTime = Number(Math.max(prevInSame.time + 0.06, t.time - 0.01).toFixed(4));
        prevInSame.duration = Number((prevInSame.endTime - prevInSame.time).toFixed(4));
        repairedCollisions++;
      }
    }

    // Check consecutive single-tile same-lane rule
    if (t.groupId === null && prevSingle && prevSingle.lane === t.lane && (t.time - prevSingle.time) < 0.45) {
      const alt = findFreeLane(t.time, lastTileInLane, prevSingle.lane);
      if (alt !== -1) {
        t.lane = alt;
        repairedSameLane++;
      }
    }

    // 7D. Anti-Monotony Loop Breaker (break > 6-note strict ABABAB alternating lock on singles)
    if (t.groupId === null) {
      recentLanes.push(t.lane);
      if (recentLanes.length > 6) recentLanes.shift();
      if (
        recentLanes.length === 6 &&
        recentLanes[0] === recentLanes[2] &&
        recentLanes[2] === recentLanes[4] &&
        recentLanes[1] === recentLanes[3] &&
        recentLanes[3] === recentLanes[5]
      ) {
        const alt = findFreeLane(t.time, lastTileInLane, prevSingle ? prevSingle.lane : t.lane, [recentLanes[0], recentLanes[1]]);
        if (alt !== -1) {
          t.lane = alt;
          recentLanes[5] = alt;
          repairedMonotony++;
        }
      }
      prevSingle = t;
    } else {
      recentLanes.length = 0;
    }

    lastTileInLane[t.lane] = t;
  }

  // Compute QA telemetry
  let longNotes = 0;
  let doubleCount = 0;
  let peakTps = 0;
  for (let i = 0; i < tiles.length; i++) {
    if (tiles[i].type === 'long') longNotes++;
    if (tiles[i].type === 'double') doubleCount++;
    // Rolling 2-second peak note density
    let cnt = 0;
    const t0 = tiles[i].time;
    for (let j = i; j < tiles.length && tiles[j].time - t0 <= 2.0; j++) cnt++;
    const localTps = cnt / 2.0;
    if (localTps > peakTps) peakTps = localTps;
  }

  const activeSpan = tiles.length > 1
    ? Math.max(1, tiles[tiles.length - 1].time - tiles[0].time)
    : Math.max(1, rhythm.duration);

  return {
    tiles,
    report: {
      globalPhaseOffsetMs: appliedOffsetMs,
      repairedCollisions,
      repairedSameLane,
      repairedDoubles,
      repairedMonotony,
      avgTps: Number((tiles.length / activeSpan).toFixed(2)),
      peakTps: Number(peakTps.toFixed(2)),
      totalNotes: tiles.length,
      longNotes,
      doublePairs: Math.floor(doubleCount / 2),
      globalRapScore: Number(globalRapScore.toFixed(2))
    }
  };
}

function findFreeLane(timeSec, lastTileInLane, avoidLane, avoidSet = []) {
  // Prefer opposite hand from avoidLane first
  const preferred = avoidLane < 2 ? [2, 3, 1, 0] : [1, 0, 2, 3];
  for (const lane of preferred) {
    if (lane === avoidLane || avoidSet.includes(lane)) continue;
    const prev = lastTileInLane[lane];
    if (!prev || prev.endTime <= timeSec + 0.005) return lane;
  }
  for (const lane of preferred) {
    if (lane === avoidLane) continue;
    const prev = lastTileInLane[lane];
    if (!prev || prev.endTime <= timeSec + 0.005) return lane;
  }
  return -1;
}

function computeStarCheckpoints(sections, duration) {
  // Place 3 Star checkpoints near 33%, 66%, and 96% — snapped to real section starts when available
  const targets = [duration * 0.33, duration * 0.66, duration * 0.96];
  return targets.map((tgt, idx) => {
    if (idx === 2) return Number(tgt.toFixed(2));
    let best = tgt;
    let bestDiff = duration * 0.1;
    for (const s of sections) {
      const diff = Math.abs(s.startTime - tgt);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = s.startTime;
      }
    }
    return Number(best.toFixed(2));
  });
}

/* ==================== LOCAL HELPERS ==================== */
function sampleLocalPeak(arr, center, rad) {
  const lo = Math.max(0, center - rad);
  const hi = Math.min(arr.length - 1, center + rad);
  let m = 0;
  for (let i = lo; i <= hi; i++) {
    if (arr[i] > m) m = arr[i];
  }
  return m;
}

function sampleLocalMidi(f0Midi, voiced, center, rad) {
  const lo = Math.max(0, center - rad);
  const hi = Math.min(f0Midi.length - 1, center + rad);
  let sum = 0;
  let cnt = 0;
  for (let i = lo; i <= hi; i++) {
    if (voiced[i] && f0Midi[i] > 0) {
      sum += f0Midi[i];
      cnt++;
    }
  }
  return cnt > 0 ? sum / cnt : 0;
}

function vecCosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const den = Math.sqrt(na * nb);
  return den > 1e-8 ? dot / den : 0;
}

function lanesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
