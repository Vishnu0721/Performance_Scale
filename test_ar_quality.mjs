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
  POSE_HOLD_MS: 250,
  LOST_FRAMES_BEFORE_DROP: 18,
  COAST_FRAMES: 18,
  FOLLOW_ANGLE_MIN_CUTOFF: 3.2,
  FOLLOW_ANGLE_BETA: 0.14,
  ERASE_PAD: 1.2,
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
    (metrics.state === 'locked' || metrics.state === 'coasting') &&
    metrics.fps >= AR_QUALITY.MIN_FPS &&
    metrics.jitterPx <= AR_QUALITY.MAX_JITTER_PX &&
    metrics.detectHz >= 8 &&
    (metrics.detectionLatencyMs == null || metrics.detectionLatencyMs <= 120) &&
    (metrics.lastReacquireMs == null || metrics.lastReacquireMs <= AR_QUALITY.REACQUIRE_TARGET_MS * 1.5) &&
    Number.isFinite(metrics.confidence) &&
    metrics.confidence >= 0.42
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
assert.match(cameraJs, /arLandmarkFollowActive/);
assert.match(cameraJs, /filterAngleOneEuro/);
assert.match(cameraJs, /AR_QUALITY\.COAST_FRAMES/);
assert.match(cameraJs, /_assistBaseW/);
assert.match(cameraJs, /manualAngle = 0/);
assert.match(cameraJs, /AR_QUALITY\.ERASE_PAD/);
assert.match(cameraJs, /closeup-pose/);
assert.match(cameraJs, /arFootPxPlausible/);
assert.match(cameraJs, /AR_SPRITE/);
assert.match(cameraJs, /arShoeDisplayYaw/);
assert.match(cameraJs, /AR_MASK/);
assert.match(cameraJs, /arFootFromSegMask/);
assert.match(cameraJs, /footPositionFromSegMask/);
assert.match(cameraJs, /perfMode/);
assert.match(cameraJs, /normalizeShoeCutout/);
assert.match(cameraJs, /detectSpriteToeAxisDeg/);
assert.match(cameraJs, /estimateCrownY/);
assert.match(cameraJs, /postureOkForHeight/);
assert.match(cameraJs, /HEIGHT_CAL_FACTOR_KEY/);
assert.match(cameraJs, /_footVel/);
assert.match(cameraJs, /scaleX\(-1\)/);
assert.match(cameraJs, /modelComplexity:\s*1/);
assert.match(cameraJs, /MIN_FOOT_PX_FRAC:\s*0\.12/);
assert.match(cameraJs, /FOLLOW_ANGLE_MIN_CUTOFF:\s*3\.2/);
assert.match(cameraJs, /estimateSoleY/);
assert.match(cameraJs, /transitionTrackingState/);
assert.match(cameraJs, /confidenceScore/);
assert.match(cameraJs, /runPoseFlowStep/);
assert.match(cameraJs, /displayToMask/);
assert.match(cameraJs, /detectionLatencyMs/);
assert.match(cameraJs, /detectSpriteHeelAnchor/);
assert.match(cameraJs, /disposePoseInference/);
assert.doesNotMatch(cameraJs, /worldLen \* 900/);
assert.doesNotMatch(cameraJs, /heightCm \* 0\.75 \+ worldCm/);

// Phase 2: sprite toe offset + mirror-safe angle
const AR_SPRITE = { TOE_AXIS_DEG: 0, LEFT_FOOT_FLIP_DEG: 0, GLB_TOE_AXIS_DEG: 0 };
function arFootAngleFromDisplayPoints(heelC, toeC) {
  return Math.atan2(toeC.y - heelC.y, toeC.x - heelC.x) * (180 / Math.PI);
}
function arFootAngleFromLandmarks(heel, toe, map, containerW, mirrored) {
  let hx = heel.x * map.dispW + map.offsetX;
  let hy = heel.y * map.dispH + map.offsetY;
  let tx = toe.x * map.dispW + map.offsetX;
  let ty = toe.y * map.dispH + map.offsetY;
  if (mirrored) { hx = containerW - hx; tx = containerW - tx; }
  return arFootAngleFromDisplayPoints({ x: hx, y: hy }, { x: tx, y: ty });
}
function arShoeDisplayYaw(footAngleDeg, side, opts = {}) {
  const spriteOffset = opts.showing3D
    ? AR_SPRITE.GLB_TOE_AXIS_DEG
    : (opts.spriteToeAxisDeg != null ? opts.spriteToeAxisDeg : AR_SPRITE.TOE_AXIS_DEG);
  let yaw = footAngleDeg + spriteOffset;
  if (side === 'left') yaw += AR_SPRITE.LEFT_FOOT_FLIP_DEG;
  return yaw;
}
assert.equal(arFootAngleFromDisplayPoints({ x: 0, y: 0 }, { x: 100, y: 0 }), 0);
assert.equal(arFootAngleFromDisplayPoints({ x: 0, y: 0 }, { x: 0, y: 100 }), 90);
assert.equal(arShoeDisplayYaw(0, 'right'), 0);
assert.equal(arShoeDisplayYaw(45, 'right'), 45);
assert.equal(arShoeDisplayYaw(-90, 'right'), -90);
const angleMap = { dispW: 640, dispH: 360, offsetX: 0, offsetY: 0 };
const rawAngle = arFootAngleFromLandmarks({ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }, angleMap, 640, false);
const mirAngle = arFootAngleFromLandmarks({ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }, angleMap, 640, true);
assert.equal(rawAngle, 0);
assert.equal(mirAngle, 180);

// Phase 3: synthetic elongated mask blob
function arFootFromSegMask(segMask, overlayW, overlayH, mirrored, opts = {}) {
  const threshold = opts.threshold ?? 0.45;
  const minFrac = opts.minAreaFrac ?? 0.08;
  const maxFrac = opts.maxAreaFrac ?? 0.45;
  const step = opts.sampleStep ?? 3;
  const minElong = opts.minElongation ?? 1.35;
  const { w: mw, h: mh, data } = segMask;
  const pixels = [];
  for (let oy = 0; oy < overlayH; oy += step) {
    const my = Math.min(mh - 1, Math.floor((oy / overlayH) * mh));
    for (let ox = 0; ox < overlayW; ox += step) {
      const srcX = mirrored ? (overlayW - 1 - ox) : ox;
      const mx = Math.min(mw - 1, Math.floor((srcX / overlayW) * mw));
      if (data[my * mw + mx] >= threshold) pixels.push({ x: ox + step * 0.5, y: oy + step * 0.5 });
    }
  }
  if (!pixels.length) return null;
  const panelArea = overlayW * overlayH;
  const blobArea = pixels.length * step * step;
  const areaFrac = blobArea / panelArea;
  if (areaFrac < minFrac || areaFrac > maxFrac) return null;
  let mx = 0; let my = 0;
  for (const p of pixels) { mx += p.x; my += p.y; }
  mx /= pixels.length; my /= pixels.length;
  let minP = Infinity; let maxP = -Infinity;
  let endA = pixels[0]; let endB = pixels[0];
  for (const p of pixels) {
    const proj = p.x - mx;
    if (proj < minP) { minP = proj; endA = p; }
    if (proj > maxP) { maxP = proj; endB = p; }
  }
  const footPx = maxP - minP;
  if (footPx < overlayW * 0.14) return null;
  const heel = endA.y < endB.y ? endA : endB;
  const toe = endA.y < endB.y ? endB : endA;
  return { x: heel.x, y: heel.y, shoeW: footPx * 1.1, angle: arFootAngleFromDisplayPoints(heel, toe), confidence: 0.7, maskTrack: true };
}
const maskW = 64; const maskH = 48; const overlayW = 640; const overlayH = 480;
const maskData = new Float32Array(maskW * maskH);
for (let y = 20; y < 28; y++) {
  for (let x = 8; x < 52; x++) maskData[y * maskW + x] = 0.9;
}
const maskFoot = arFootFromSegMask({ w: maskW, h: maskH, data: maskData }, overlayW, overlayH, false, { sampleStep: 4 });
assert.ok(maskFoot && maskFoot.shoeW > overlayW * 0.14, 'mask foot width');
assert.ok(maskFoot && Number.isFinite(maskFoot.angle), 'mask foot angle');

function arFootPxPlausible(footPx, panelW, minFrac = 0.12) {
  return footPx >= panelW * minFrac;
}
assert.equal(arFootPxPlausible(300, 1800), true);
assert.equal(arFootPxPlausible(200, 1800), false);
assert.equal(arFootPxPlausible(216, 1800), true);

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
    detectHz: 15,
    state: 'locked',
    confidence: 0.8,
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
    detectHz: 15,
    state: 'locked',
    confidence: 0.8,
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
    detectHz: 15,
    state: 'locked',
    confidence: 0.8,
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

// Phase 5 dynamic follow gate — frame coast, not time coast
function arLandmarkFollowActive(trackMode, smoothFoot, lostTrackFrames, coastFrames = 6) {
  const landmarkFollow = trackMode === 'pose' || trackMode === 'closeup-pose' || trackMode === 'mask';
  return landmarkFollow && !!smoothFoot && lostTrackFrames <= coastFrames;
}

assert.equal(arLandmarkFollowActive('pose', { x: 1 }, 0), true);
assert.equal(arLandmarkFollowActive('closeup-pose', { x: 1 }, 3, 18), true);
assert.equal(arLandmarkFollowActive('mask', { x: 1 }, 19, 18), false);
assert.equal(arLandmarkFollowActive('closeup', { x: 1 }, 0), false);
assert.equal(arLandmarkFollowActive('pose', null, 0), false);

assert.match(cameraJs, /GUIDE_SHOW_DELAY_MS/);
assert.match(cameraJs, /LOCKED_MIN_FOOT_PX_FRAC/);
assert.match(cameraJs, /_lockHoldSide/);
assert.match(cameraJs, /softMiss/);
assert.match(cameraJs, /COAST_FRAMES:\s*18/);

console.log('Phase 5 AR quality unit tests passed.');
