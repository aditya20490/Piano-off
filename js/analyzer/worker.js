/**
 * Magic Tiles Studio — Offline Mastering Web Worker
 * Runs the full 7-stage audio-to-chart pipeline off the main UI thread
 * so 60fps progress animations stay smooth even on mobile devices.
 */

import { masterSongChart } from './chart-master.js';

self.onmessage = (event) => {
  const data = event.data;
  if (!data || data.type !== 'analyze') return;

  const {
    jobId,
    left,
    right,
    sampleRate,
    difficulty,
    tempoScale
  } = data;

  try {
    const chart = masterSongChart({
      left,
      right,
      sampleRate,
      difficulty: difficulty || 'hard',
      tempoScale: tempoScale || 1,
      onProgress: (stage, pct, message) => {
        self.postMessage({
          type: 'progress',
          jobId,
          stage,
          pct: Math.max(0, Math.min(100, Math.round(pct))),
          message
        });
      }
    });

    self.postMessage({
      type: 'done',
      jobId,
      chart
    });
  } catch (err) {
    self.postMessage({
      type: 'error',
      jobId,
      error: err && err.message ? err.message : String(err)
    });
  }
};
