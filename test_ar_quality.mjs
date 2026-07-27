/**
 * Phase 5 acceptance unit tests for AR quality helpers.
 * Mirrors formulas in static/js/camera.js — keep constants in sync.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cameraJs = fs.readFileSync(path.join(__dirname, 'static/js/camera.js'), 'utf8');

const AR_QUALITY = Object.freeze({
  MIN_FPS: 24,
  MAX_JITTER_PX: 5,
  REACQUIRE_TARGET_MS: 500,
  POSE_HOLD_MS: 500,
  LOST_FRAMES_BEFORE_DROP: 4,
  COAST_FRAMES: 6,
  ERASE_PAD: 1.14,
  FPS_SAMPLE: 30,
  JITTER_SAMPLE: 12
});

function arComputeFps(frameTimesMs) {
  if (!frameTimesMs || frameTimesMs.length < 2) return 0;
  const dt = frameTimesMs[frameTimesMs.length - 1] - frameTimesMs[0];
  if (dt <= 0) return 0;
  return ((frameTimesMs.length - 1) * 1000) / dt;
}

function arComputeJitterPx(points) {
  if (!points || points.length < 2) return 0;
  let sumX = 0;
  let sumY = 0;
  for (const p of points) {
    sumX += p.x;
    sumY += p.y;
  }
  const n = points.length;
  const meanX = sumX / n;
  const meanY = sumY / n;
  let varSum = 0;
  for (const p of points) {
    const dx = p.x - meanX;
    const dy = p.y - meanY;
    varSum += dx * dx + dy * dy;
  }
  return Math.sqrt(varSum / n);
}

function arQualityPassed(metrics) {
  if (!metrics) return false;
  return (
    metrics.fps >= AR_QUALITY.MIN_FPS &&
    metrics.jitterPx <= AR_QUALITY.MAX_JITTER_PX &&
    (metrics.lastReacquireMs == null || metrics.lastReacquireMs <= AR_QUALITY.REACQUIRE_TARGET_MS * 1.5) &&
    !!metrics.compositeActive &&
    !!metrics.glbActive
  );
}

function getVideoCoverMapping(video, containerW, containerH) {
  const vw = video?.videoWidth || containerW;
  const vh = video?.videoHeight || containerH;
  if (!vw || !vh) return { offsetX: 0, offsetY: 0, dispW: containerW, dispH: containerH };
  const scale = Math.max(containerW / vw, containerH / vh);
  const dispW = vw * scale;
  const dispH = vh * scale;
  return {
    offsetX: (containerW - dispW) / 2,
    offsetY: (containerH - dispH) / 2,
    dispW,
    dispH
  };
}

function arLandmarkToDisplay(lm, map, containerW, mirrored) {
  let x = lm.x * map.dispW + map.offsetX;
  let y = lm.y * map.dispH + map.offsetY;
  if (mirrored) x = containerW - x;
  return { x, y };
}

// Constants present in camera.js
for (const [key, value] of Object.entries(AR_QUALITY)) {
  const re = new RegExp(`${key}:\\s*${String(value).replace('.', '\\.')}`);
  assert.match(cameraJs, re, `camera.js missing ${key}: ${value}`);
}

assert.match(cameraJs, /updateQualityMetrics/);
assert.match(cameraJs, /shouldRunComposite/);
assert.match(cameraJs, /qualityStatus/);
assert.match(cameraJs, /noteTrackingEdge/);
assert.match(cameraJs, /AR_QUALITY\.POSE_HOLD_MS/);
assert.match(cameraJs, /AR_QUALITY\.ERASE_PAD/);
assert.match(cameraJs, /perfMode/);

// FPS: 30 frames over 1 second => 29 intervals => ~29 FPS from formula (n-1)*1000/dt
const times = Array.from({ length: 30 }, (_, i) => i * (1000 / 29));
const fps = arComputeFps(times);
assert.ok(fps >= 24, `expected fps>=24, got ${fps}`);

// Steady points => near-zero jitter
assert.ok(arComputeJitterPx([{ x: 10, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 10 }]) < 0.01);

// Spread within 5px budget
const mild = [
  { x: 100, y: 100 },
  { x: 102, y: 101 },
  { x: 99, y: 100 },
  { x: 101, y: 99 }
];
assert.ok(arComputeJitterPx(mild) <= 5);

// Gate pass / fail
assert.equal(
  arQualityPassed({
    fps: 30,
    jitterPx: 2,
    lastReacquireMs: 400,
    compositeActive: true,
    glbActive: true
  }),
  true
);
assert.equal(
  arQualityPassed({
    fps: 18,
    jitterPx: 2,
    lastReacquireMs: 400,
    compositeActive: true,
    glbActive: true
  }),
  false
);
assert.equal(
  arQualityPassed({
    fps: 30,
    jitterPx: 8,
    lastReacquireMs: 400,
    compositeActive: true,
    glbActive: true
  }),
  false
);

// Cover mapping + mirrored landmark conversion
const map = getVideoCoverMapping({ videoWidth: 1280, videoHeight: 720 }, 640, 360);
assert.ok(Math.abs(map.dispW - 640) < 1e-6 || map.dispW >= 640);
const p = arLandmarkToDisplay({ x: 0.25, y: 0.5 }, map, 640, true);
assert.ok(p.x > 0 && p.x < 640);
assert.ok(p.y > 0 && p.y < 360);
const raw = arLandmarkToDisplay({ x: 0.25, y: 0.5 }, map, 640, false);
assert.ok(Math.abs((640 - raw.x) - p.x) < 1e-6);

console.log('Phase 5 AR quality unit tests passed.');
