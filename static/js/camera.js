/* Performance Scale — Camera height + AR try-on (Adidas) */

function waitForPose(timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    (function check() {
      if (typeof Pose !== 'undefined') return resolve();
      if (Date.now() - start > timeoutMs) {
        return reject(new Error('MediaPipe Pose failed to load. Check internet connection.'));
      }
      setTimeout(check, 80);
    })();
  });
}

// Phase 5 acceptance targets — runtime gates adapt tracking/compositing to keep
// the try-on within these budgets on the target laptop/browser.
const AR_QUALITY = Object.freeze({
  MIN_FPS: 24,
  MAX_JITTER_PX: 5,
  REACQUIRE_TARGET_MS: 500,
  POSE_HOLD_MS: 500,
  // Phase 5: brief landmark dropout coast (== COAST_FRAMES). Keep equal so
  // arLandmarkFollowActive and smoothFootPosition agree on when lock dies.
  LOST_FRAMES_BEFORE_DROP: 6,
  COAST_FRAMES: 6,
  FOLLOW_ANGLE_MIN_CUTOFF: 1.8,
  FOLLOW_ANGLE_BETA: 0.06,
  ERASE_PAD: 1.2,
  FPS_SAMPLE: 30,
  JITTER_SAMPLE: 12,
  // Detection pacing. MIN_INTERVAL caps the rAF fallback so a fast display does
  // not starve the main thread; STALL_MS is how long detection may go quiet
  // before the watchdog forces a detect on the rAF path.
  DETECT_MIN_INTERVAL_MS: 22,
  DETECT_STALL_MS: 220,
  // Pose geometry: reject hallucinated foot-only locks (tiny heel→toe near ankle).
  MIN_FOOT_PX_FRAC: 0.14,
  MAX_FOOT_PX_FRAC: 0.72,
  MIN_FOOT_SHIN_RATIO: 0.22,
  MAX_FOOT_SHIN_RATIO: 2.6,
  // Close-up pose (large footPx, no knee): size from landmarks, not baseShoeW cap.
  CLOSEUP_POSE_MAX_SHOE_W_FRAC: 0.65,
  // After repeated foot-only rejects, seed close-up assist in the guide.
  CLOSEUP_ASSIST_MS: 1100,
  CLOSEUP_ASSIST_REJECT_STREAK: 10
});

// True when heel→toe span is large enough to be a real foot in frame (not a
// hallucinated ankle segment). Exported for regression tests.
function arFootPxPlausible(footPx, panelW, minFrac = AR_QUALITY.MIN_FOOT_PX_FRAC) {
  return footPx >= panelW * minFrac;
}

// Catalog product photos (Adidas side/3/4 views) already have toe along +X
// of the sprite box after cutout. Landmark angle is atan2(heel→toe) in the
// same screen frame, so yaw = footAngle (offset 0). A +180 offset flips the
// sole toward the camera and points the toe at the heel — the reverse bug.
const AR_SPRITE = Object.freeze({
  TOE_AXIS_DEG: 0,
  LEFT_FOOT_FLIP_DEG: 0,
  GLB_TOE_AXIS_DEG: 0
});

function arFootAngleFromDisplayPoints(heelC, toeC) {
  return Math.atan2(toeC.y - heelC.y, toeC.x - heelC.x) * (180 / Math.PI);
}

function arFootAngleFromLandmarks(heel, toe, map, containerW, mirrored) {
  let hx = heel.x * map.dispW + map.offsetX;
  let hy = heel.y * map.dispH + map.offsetY;
  let tx = toe.x * map.dispW + map.offsetX;
  let ty = toe.y * map.dispH + map.offsetY;
  if (mirrored) {
    hx = containerW - hx;
    tx = containerW - tx;
  }
  return arFootAngleFromDisplayPoints({ x: hx, y: hy }, { x: tx, y: ty });
}

function arShoeDisplayYaw(footAngleDeg, side, opts = {}) {
  const spriteOffset = opts.showing3D ? AR_SPRITE.GLB_TOE_AXIS_DEG : AR_SPRITE.TOE_AXIS_DEG;
  let yaw = footAngleDeg + spriteOffset;
  if (side === 'left') yaw += AR_SPRITE.LEFT_FOOT_FLIP_DEG;
  return yaw;
}

// Phase 3: person segmentation mask → foot axis when pose landmarks fail.
const AR_MASK = Object.freeze({
  THRESHOLD: 0.45,
  MIN_AREA_FRAC: 0.08,
  MAX_AREA_FRAC: 0.45,
  MIN_REJECT_STREAK: 4,
  MIN_ELONGATION: 1.35,
  SHOE_LENGTH_SCALE: 1.1,
  SAMPLE_STEP: 3
});

function arLargestBlobFromPixels(pixels, step) {
  if (!pixels.length) return null;
  const key = (x, y) => `${Math.round(x / step)},${Math.round(y / step)}`;
  const set = new Map();
  for (const p of pixels) set.set(key(p.x, p.y), p);
  const seen = new Set();
  let best = null;
  for (const [k, start] of set) {
    if (seen.has(k)) continue;
    const comp = [];
    const queue = [start];
    seen.add(k);
    while (queue.length) {
      const p = queue.pop();
      comp.push(p);
      for (const [dx, dy] of [[step, 0], [-step, 0], [0, step], [0, -step]]) {
        const nk = key(p.x + dx, p.y + dy);
        if (set.has(nk) && !seen.has(nk)) {
          seen.add(nk);
          queue.push(set.get(nk));
        }
      }
    }
    if (!best || comp.length > best.points.length) best = { points: comp };
  }
  return best;
}

function arPcaFootAxis(points) {
  if (!points || points.length < 8) return null;
  const n = points.length;
  let mx = 0;
  let my = 0;
  for (const p of points) {
    mx += p.x;
    my += p.y;
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of points) {
    const dx = p.x - mx;
    const dy = p.y - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  sxx /= n;
  syy /= n;
  sxy /= n;
  const trace = sxx + syy;
  const det = sxx * syy - sxy * sxy;
  const lambda1 = trace / 2 + Math.sqrt(Math.max(0, (trace * trace) / 4 - det));
  const lambda2 = trace / 2 - Math.sqrt(Math.max(0, (trace * trace) / 4 - det));
  let vx = lambda1 - syy;
  let vy = sxy;
  if (Math.abs(vx) + Math.abs(vy) < 1e-6) {
    vx = sxx >= syy ? 1 : 0;
    vy = sxx >= syy ? 0 : 1;
  }
  const norm = Math.hypot(vx, vy) || 1;
  vx /= norm;
  vy /= norm;
  let minP = Infinity;
  let maxP = -Infinity;
  let endA = { x: mx, y: my };
  let endB = { x: mx, y: my };
  for (const p of points) {
    const proj = (p.x - mx) * vx + (p.y - my) * vy;
    if (proj < minP) {
      minP = proj;
      endA = { x: mx + minP * vx, y: my + minP * vy };
    }
    if (proj > maxP) {
      maxP = proj;
      endB = { x: mx + maxP * vx, y: my + maxP * vy };
    }
  }
  const length = maxP - minP;
  const angleDeg = Math.atan2(vy, vx) * (180 / Math.PI);
  const elongation = lambda2 > 1e-6 ? Math.sqrt(Math.max(1, lambda1 / lambda2)) : 8;
  return { endA, endB, length, angleDeg, elongation, cx: mx, cy: my };
}

function arPickHeelToeFromAxis(endA, endB, angleDeg) {
  const absAng = Math.abs(((angleDeg + 180) % 360) - 180);
  const horizontal = absAng < 55 || absAng > 125;
  const heel = horizontal
    ? (endA.y < endB.y ? endA : endB)
    : (endA.y > endB.y ? endA : endB);
  const toe = horizontal
    ? (endA.y < endB.y ? endB : endA)
    : (endA.y > endB.y ? endB : endA);
  return { heel, toe, horizontal };
}

function arFootFromSegMask(segMask, overlayW, overlayH, mirrored, opts = {}) {
  if (!segMask?.data || !overlayW || !overlayH) return null;
  const threshold = opts.threshold ?? AR_MASK.THRESHOLD;
  const minFrac = opts.minAreaFrac ?? AR_MASK.MIN_AREA_FRAC;
  const maxFrac = opts.maxAreaFrac ?? AR_MASK.MAX_AREA_FRAC;
  const step = opts.sampleStep ?? AR_MASK.SAMPLE_STEP;
  const minElong = opts.minElongation ?? AR_MASK.MIN_ELONGATION;
  const { w: mw, h: mh, data } = segMask;

  const pixels = [];
  for (let oy = 0; oy < overlayH; oy += step) {
    const my = Math.min(mh - 1, Math.floor((oy / overlayH) * mh));
    for (let ox = 0; ox < overlayW; ox += step) {
      const srcX = mirrored ? (overlayW - 1 - ox) : ox;
      const mx = Math.min(mw - 1, Math.floor((srcX / overlayW) * mw));
      if (data[my * mw + mx] >= threshold) {
        pixels.push({ x: ox + step * 0.5, y: oy + step * 0.5 });
      }
    }
  }
  if (!pixels.length) return null;

  const panelArea = overlayW * overlayH;
  const blob = arLargestBlobFromPixels(pixels, step);
  if (!blob || blob.points.length < 12) return null;

  const blobArea = blob.points.length * step * step;
  const areaFrac = blobArea / panelArea;
  if (areaFrac < minFrac || areaFrac > maxFrac) return null;

  const pca = arPcaFootAxis(blob.points);
  if (!pca || pca.elongation < minElong) return null;

  const footPx = pca.length;
  if (!arFootPxPlausible(footPx, overlayW)) return null;

  const { heel, toe, horizontal } = arPickHeelToeFromAxis(pca.endA, pca.endB, pca.angleDeg);
  const footAngle = arFootAngleFromDisplayPoints(heel, toe);
  const shoeW = Math.min(
    footPx * (opts.shoeLengthScale ?? AR_MASK.SHOE_LENGTH_SCALE),
    overlayW * (opts.maxShoeFrac ?? AR_QUALITY.CLOSEUP_POSE_MAX_SHOE_W_FRAC)
  );
  const confidence = Math.min(1, 0.48 + areaFrac * 0.65 + Math.min(0.22, (pca.elongation - 1) * 0.08));

  return {
    x: heel.x,
    y: heel.y,
    shoeW,
    angle: footAngle,
    confidence,
    maskTrack: true,
    side: toe.x < heel.x ? 'left' : 'right',
    debug: {
      areaFrac,
      footPx,
      elongation: pca.elongation,
      horizontal,
      heel,
      toe,
      cx: pca.cx,
      cy: pca.cy
    }
  };
}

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

// Phase 5: landmark-driven follow is active while we have a smoothed foot and
// have not exceeded the brief coast window (foot-only rejects bypass coast).
function arLandmarkFollowActive(trackMode, smoothFoot, lostTrackFrames, coastFrames = AR_QUALITY.COAST_FRAMES) {
  const landmarkFollow = trackMode === 'pose' || trackMode === 'closeup-pose' || trackMode === 'mask';
  return landmarkFollow && !!smoothFoot && lostTrackFrames <= coastFrames;
}

function filterAngleOneEuro(filter, angleDeg, t) {
  if (filter.xPrev === null) return filter.filter(angleDeg, t);
  const delta = ((angleDeg - filter.xPrev + 540) % 360) - 180;
  return filter.filter(filter.xPrev + delta, t);
}

// Cover-mapping unit helpers used by Phase 5 regression tests and rendering.
function arLandmarkToDisplay(lm, map, containerW, mirrored) {
  let x = lm.x * map.dispW + map.offsetX;
  let y = lm.y * map.dispH + map.offsetY;
  if (mirrored) x = containerW - x;
  return { x, y };
}

if (typeof window !== 'undefined') {
  window.__AR_QUALITY__ = {
    AR_QUALITY,
    arComputeFps,
    arComputeJitterPx,
    arQualityPassed,
    arLandmarkToDisplay,
    arFootPxPlausible,
    AR_SPRITE,
    arFootAngleFromDisplayPoints,
    arFootAngleFromLandmarks,
    arShoeDisplayYaw,
    AR_MASK,
    arFootFromSegMask,
    arPcaFootAxis,
    arLandmarkFollowActive,
    filterAngleOneEuro
  };
}

// Phase 1 AR feasibility assets. These app-owned generic models validate the
// 3D pipeline for every supported sport without pretending to be exact Adidas
// product geometry. Product-specific models can replace these URLs later.
const AR_SPORT_PROTOTYPES = Object.freeze({
  running: {
    modelUrl: '/static/models/ar/running-prototype.glb',
    lengthMm: 290, widthMm: 108, heightMm: 105,
    heelPivot: [0, 0, 0], toeAxis: [1, 0, 0], canonicalFoot: 'right'
  },
  tennis: {
    modelUrl: '/static/models/ar/tennis-prototype.glb',
    lengthMm: 285, widthMm: 112, heightMm: 100,
    heelPivot: [0, 0, 0], toeAxis: [1, 0, 0], canonicalFoot: 'right'
  },
  football: {
    modelUrl: '/static/models/ar/football-prototype.glb',
    lengthMm: 288, widthMm: 102, heightMm: 90,
    heelPivot: [0, 0, 0], toeAxis: [1, 0, 0], canonicalFoot: 'right'
  },
  cricket: {
    modelUrl: '/static/models/ar/cricket-prototype.glb',
    lengthMm: 295, widthMm: 115, heightMm: 135,
    heelPivot: [0, 0, 0], toeAxis: [1, 0, 0], canonicalFoot: 'right'
  },
  basketball: {
    modelUrl: '/static/models/ar/basketball-prototype.glb',
    lengthMm: 300, widthMm: 118, heightMm: 155,
    heelPivot: [0, 0, 0], toeAxis: [1, 0, 0], canonicalFoot: 'right'
  }
});

let threeArBundlePromise = null;
let poseLandmarkerBundlePromise = null;

const POSE_LANDMARKER_WASM =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm';
const POSE_LANDMARKER_MODEL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

function loadThreeArBundle() {
  if (!threeArBundlePromise) {
    threeArBundlePromise = Promise.all([
      import('three'),
      import('three/addons/loaders/GLTFLoader.js'),
      import('three/addons/environments/RoomEnvironment.js')
    ]).then(([THREE, loaderModule, envModule]) => ({
      THREE,
      GLTFLoader: loaderModule.GLTFLoader,
      RoomEnvironment: envModule.RoomEnvironment
    }));
  }
  return threeArBundlePromise;
}

function loadPoseLandmarkerBundle() {
  if (!poseLandmarkerBundlePromise) {
    poseLandmarkerBundlePromise = import('@mediapipe/tasks-vision');
  }
  return poseLandmarkerBundlePromise;
}

function calculateBMICategory(bmi) {
  if (!bmi || bmi <= 0) return 'NO DATA';
  if (bmi < 18.5) return 'UNDERWEIGHT';
  if (bmi < 25) return 'NORMAL';
  if (bmi < 30) return 'OVERWEIGHT';
  return 'OBESE';
}

function landmarkVisible(p, min = 0.15) {
  return p && (p.visibility == null || p.visibility >= min);
}

// Phase 2 confidence gate: MediaPipe Tasks landmarks expose both visibility
// and presence. Require both so low-confidence ankle/toe guesses cannot lock.
function landmarkConfident(p, minVis = 0.35, minPresence = 0.35) {
  if (!p) return false;
  const vis = p.visibility == null ? 1 : p.visibility;
  const presence = p.presence == null ? 1 : p.presence;
  return vis >= minVis && presence >= minPresence;
}

// Compact visibility/presence readout for the tracking debug overlay.
function scoreOf(p) {
  if (!p) return null;
  return {
    vis: p.visibility == null ? 1 : p.visibility,
    presence: p.presence == null ? 1 : p.presence
  };
}

// Load a CORS-enabled copy so the canvas stays untainted and pixels are
// readable for true background removal. Adidas images are served via Cloudinary,
// which returns Access-Control-Allow-Origin: *, so this normally succeeds.
// If it fails, we simply keep the plain multiply-blended <img> instead.
function loadCorsImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('CORS image load failed'));
    img.src = url;
  });
}

function sampleBackgroundColor(data, w, h) {
  // Sample the full border (not just 6 corner pixels) and take the median —
  // robust to gradient/vignette product backgrounds that a 6-point average
  // got wrong, leaving a visible background halo around the cutout.
  const step = 4;
  const rs = [], gs = [], bs = [];
  const sampleAt = (x, y) => {
    const i = (y * w + x) * 4;
    rs.push(data[i]); gs.push(data[i + 1]); bs.push(data[i + 2]);
  };
  for (let x = 0; x < w; x += step) { sampleAt(x, 1); sampleAt(x, h - 2); }
  for (let y = 0; y < h; y += step) { sampleAt(1, y); sampleAt(w - 2, y); }
  return { r: median(rs), g: median(gs), b: median(bs) };
}

function boxBlurAlpha(alpha, w, h, radius) {
  const out = new Uint8ClampedArray(alpha.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0, count = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -radius; dx <= radius; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          sum += alpha[yy * w + xx];
          count++;
        }
      }
      out[y * w + x] = sum / count;
    }
  }
  return out;
}

function stripProductBackground(sourceImg) {
  const w = sourceImg.naturalWidth || sourceImg.width;
  const h = sourceImg.naturalHeight || sourceImg.height;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(sourceImg, 0, 0, w, h);

  let imgData;
  try {
    imgData = ctx.getImageData(0, 0, w, h);
  } catch (e) {
    return null;
  }

  const d = imgData.data;
  const bg = sampleBackgroundColor(d, w, h);
  const hardCut = 38;
  const softCut = 28;
  const alpha = new Uint8ClampedArray(w * h);

  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const dr = d[i] - bg.r;
    const dg = d[i + 1] - bg.g;
    const db = d[i + 2] - bg.b;
    const dist = Math.sqrt(dr * dr + dg * dg + db * db);
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

    if (dist < hardCut || lum > 238) {
      alpha[p] = 0;
    } else if (dist < hardCut + softCut) {
      alpha[p] = Math.round(((dist - hardCut) / softCut) * 255);
    } else {
      alpha[p] = 255;
    }
  }

  // Feather the cutout edge spatially (not just in color-distance space) so
  // it blends into the video instead of showing a hard, jagged silhouette —
  // a big part of why the shoe looked pasted-on rather than worn.
  const feathered = boxBlurAlpha(alpha, w, h, 1);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    d[i + 3] = feathered[p];
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

const DEFAULT_HEIGHT_CAL_FACTOR = 170 / 0.50; // ~340, calibrated for typical laptop framing

// Normalized body span shrinks/grows with distance from the camera, not just
// with real height, so a factor calibrated at one distance is systematically
// wrong at another. We pin the "ready to scan" distance to the span the
// factor was actually calibrated at (or this default) and guide/reject
// outside a tolerance band instead of accepting any framing that fits.
const DEFAULT_TARGET_SPAN = 0.50;
const CAPTURE_SPAN_TOLERANCE = 0.08;  // ±8% — samples used for the final height
const GUIDANCE_SPAN_TOLERANCE = 0.20; // ±20% — looser band for on-screen coaching

function getTargetSpan() {
  const stored = parseFloat(localStorage.getItem('heightCalSpan'));
  return (stored > 0.2 && stored < 1) ? stored : DEFAULT_TARGET_SPAN;
}

// Approximate correction for using the nose (not an actual head-top landmark)
// as the top-of-body reference — nose-to-crown is roughly this fraction of
// total height for an adult. Only applied to the uncalibrated default factor;
// a personal calibration already absorbs this into the user's own factor.
const HEAD_CROWN_CORRECTION = 1.015;

function getBodySpan(landmarks) {
  if (!landmarks) return 0;
  const nose = landmarks[0];
  if (!landmarkVisible(nose, 0.08)) return 0;
  const footYs = [27, 28, 29, 30, 31, 32]
    .map(i => landmarks[i])
    .filter(p => landmarkVisible(p, 0.06))
    .map(p => p.y);
  if (!footYs.length) return 0;
  return Math.max(...footYs) - nose.y;
}

function estimateHeightFromLandmarks(landmarks) {
  if (!landmarks || landmarks.length < 29) return null;

  const span = getBodySpan(landmarks);
  if (span < 0.28) return null;

  // Reject frames taken at a meaningfully different distance than the one the
  // active factor was calibrated at — normalized span scales with camera
  // distance as well as height, so using the factor off-distance produces a
  // systematically wrong number instead of just a noisy-but-right one.
  const targetSpan = getTargetSpan();
  if (Math.abs(span - targetSpan) / targetSpan > CAPTURE_SPAN_TOLERANCE) return null;

  const storedFactor = parseFloat(localStorage.getItem('heightCalFactor'));
  const heightCm = storedFactor
    ? span * storedFactor
    : span * DEFAULT_HEIGHT_CAL_FACTOR * HEAD_CROWN_CORRECTION;

  if (heightCm < 90 || heightCm > 230) return null;
  return Math.round(heightCm * 10) / 10;
}

function average(nums) {
  if (!nums.length) return null;
  return Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 10) / 10;
}

function median(nums) {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.round(value * 10) / 10;
}

// Median with outlier rejection — throws away pose spikes (e.g. a 224cm frame
// among a cluster of 165cm readings) so a single bad frame can't win.
function robustEstimate(nums, toleranceCm = 6) {
  if (!nums.length) return null;
  const med = median(nums);
  const kept = nums.filter(n => Math.abs(n - med) <= toleranceCm);
  return median(kept.length ? kept : nums);
}

function getVideoCoverMapping(video, containerW, containerH) {
  const vw = video?.videoWidth || containerW;
  const vh = video?.videoHeight || containerH;
  if (!vw || !vh) {
    return { offsetX: 0, offsetY: 0, dispW: containerW, dispH: containerH };
  }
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

function landmarkToContainer(lm, map, containerW, mirrored) {
  return arLandmarkToDisplay(lm, map, containerW, mirrored);
}

if (typeof window !== 'undefined' && window.__AR_QUALITY__) {
  window.__AR_QUALITY__.getVideoCoverMapping = getVideoCoverMapping;
}

function isFullBodyVisible(landmarks) {
  return getBodySpan(landmarks) >= 0.28;
}

function analyzeBodyFrame(landmarks, targetSpan = DEFAULT_TARGET_SPAN) {
  if (!landmarks) {
    return { percent: 0, level: 'none', message: 'Detecting body… stand in front of the camera' };
  }

  const nose = landmarks[0];
  const lShoulder = landmarks[11];
  const rShoulder = landmarks[12];
  const lAnkle = landmarks[27];
  const rAnkle = landmarks[28];

  const hasHead = landmarkVisible(nose, 0.1);
  const hasFoot = landmarkVisible(lAnkle, 0.06) || landmarkVisible(rAnkle, 0.06);
  const span = getBodySpan(landmarks);

  if (!hasHead) {
    return { percent: 15, level: 'none', message: 'Face not visible — look at the camera' };
  }

  if (!hasFoot) {
    const shoulderW = (lShoulder && rShoulder) ? Math.abs(lShoulder.x - rShoulder.x) : 0;
    if (shoulderW > 0.35) {
      return {
        percent: 25,
        level: 'close',
        message: 'TOO CLOSE — step back until your feet appear at the bottom'
      };
    }
    return {
      percent: 40,
      level: 'partial',
      message: 'Feet not visible — step back or tilt the laptop down'
    };
  }

  // The "ready" zone is locked to the distance the active height factor was
  // calibrated at (targetSpan), not a wide range — normalized span scales
  // with camera distance, so accepting a broad range means the same factor
  // gets applied at the wrong distance and produces a wrong height.
  const readyLo = targetSpan * (1 - CAPTURE_SPAN_TOLERANCE);
  const readyHi = targetSpan * (1 + CAPTURE_SPAN_TOLERANCE);
  const farLo = targetSpan * (1 - GUIDANCE_SPAN_TOLERANCE);
  const farHi = targetSpan * (1 + GUIDANCE_SPAN_TOLERANCE);

  if (span > readyHi) {
    if (span > farHi) {
      return { percent: 25, level: 'close', message: 'Too close — step back to match your calibrated distance' };
    }
    return { percent: 70, level: 'almost', message: 'A touch too close — step back slightly, then hold still' };
  }

  if (span < readyLo) {
    if (span < farLo) {
      return { percent: 40, level: 'far', message: 'Move CLOSER — step forward to match your calibrated distance' };
    }
    return { percent: 70, level: 'almost', message: 'A touch too far — step forward slightly, then hold still' };
  }

  return {
    percent: 100,
    level: 'ready',
    message: 'Good framing — hold still, capturing height…'
  };
}

class CameraHeightMeasurer {
  constructor() {
    this.video = document.getElementById('heightCameraVideo');
    if (!this.video) return;

    this.canvas = document.getElementById('heightCameraCanvas');
    this.ctx = this.canvas?.getContext('2d');
    this.statusEl = document.getElementById('heightCameraStatus');
    this.liveEl = document.getElementById('liveHeightEstimate');
    this.progressEl = document.getElementById('captureProgress');
    this.progressBar = document.getElementById('captureProgressBar');
    this.capturedBadge = document.getElementById('capturedBadge');
    this.capturedText = document.getElementById('capturedHeightText');
    this.scanOverlay = document.getElementById('scanOverlay');
    this.readinessBar = document.getElementById('bodyReadinessBar');
    this.readinessLabel = document.getElementById('bodyReadinessLabel');
    this.tooCloseBanner = document.getElementById('tooCloseBanner');
    this.captureNowBtn = document.getElementById('captureNowBtn');

    this.pose = null;
    this.mpCamera = null;
    this.stream = null;
    this.running = false;
    this.frameId = null;
    this.lastLandmarks = null;
    this.recentEstimates = [];
    this.measuredHeight = 0;
    this.bodyDetected = false;
    this.autoCaptureEnabled = document.body.dataset.page === 'biometrics';
    this.autoCaptured = false;
    this.stableFrameCount = 0;
    this.stableFramesNeeded = 6;
    this.stabilityRangeCm = 5;
    this.minSamples = 4;
    this.stuckSince = null;
    // Smooths frame-to-frame landmark jitter before it reaches the capture
    // stability logic — tuned low/slow since the user is meant to hold still.
    this.heightFilter = new OneEuroFilter(1.0, 0.015);

    this.captureNowBtn?.addEventListener('click', () => this.captureHeight());
  }

  setReadiness(analysis) {
    if (this.readinessBar) {
      this.readinessBar.style.width = `${analysis.percent}%`;
      this.readinessBar.dataset.level = analysis.level;
    }
    if (this.readinessLabel) this.readinessLabel.textContent = `${analysis.percent}% ready`;
    if (this.tooCloseBanner) {
      this.tooCloseBanner.hidden = analysis.level !== 'close';
    }
  }

  setProgress(pct) {
    if (!this.progressEl || !this.progressBar) return;
    if (pct <= 0) {
      this.progressEl.hidden = true;
      this.progressBar.style.width = '0%';
      return;
    }
    this.progressEl.hidden = false;
    this.progressBar.style.width = `${Math.min(100, pct * 100)}%`;
  }

  showCapturedBadge(h) {
    if (!h || h < 50) return;
    if (this.capturedBadge) {
      this.capturedBadge.hidden = false;
      if (this.capturedText) this.capturedText.textContent = `${h} cm captured`;
    }
    document.getElementById('heightSection')?.classList.add('captured');
    if (this.scanOverlay) this.scanOverlay.style.display = 'none';
    this.setProgress(0);
    this.setReadiness({ percent: 100, level: 'ready', message: `Height captured: ${h} cm` });
  }

  checkAutoCapture() {
    if (!this.autoCaptureEnabled || this.autoCaptured || !this.running) return;
    if (this.recentEstimates.length < this.minSamples) return;

    const window = this.recentEstimates.slice(-8);
    const med = median(window);
    // Count how many recent frames agree with the median. A lone spike (e.g. a
    // 224cm frame among 165s) no longer blocks capture and no longer gets used.
    const agree = window.filter(n => Math.abs(n - med) <= this.stabilityRangeCm);
    const needed = Math.max(this.minSamples, Math.ceil(window.length * 0.6));

    if (agree.length >= needed) {
      this.stableFrameCount++;
      this.setProgress(this.stableFrameCount / this.stableFramesNeeded);
      this.setStatus(`Hold still — capturing height (${Math.round((this.stableFrameCount / this.stableFramesNeeded) * 100)}%)`, 'success');
      if (this.stableFrameCount >= this.stableFramesNeeded) {
        this.performAutoCapture(robustEstimate(agree));
      }
    } else {
      // Decay instead of reset — one noisy frame among a mostly-good streak
      // shouldn't throw away all the progress already made.
      this.stableFrameCount = Math.max(0, this.stableFrameCount - 1);
      this.setProgress(this.stableFrameCount / this.stableFramesNeeded);
    }
  }

  performAutoCapture(h) {
    if (this.autoCaptured) return;
    this.autoCaptured = true;
    this.measuredHeight = h;
    this.setStatus(`Height captured automatically: ${h} cm`, 'success');
    this.setLiveEstimate(h);
    this.showCapturedBadge(h);
    window.dispatchEvent(new CustomEvent('height-measured', { detail: { height: h, auto: true } }));
    window.dispatchEvent(new CustomEvent('height-auto-captured', { detail: { height: h } }));
  }

  setStatus(msg, type = 'info') {
    if (!this.statusEl) return;
    this.statusEl.textContent = msg;
    this.statusEl.dataset.type = type;
  }

  setLiveEstimate(h) {
    if (!this.liveEl) return;
    if (h) {
      this.liveEl.textContent = `Live estimate: ~${h} cm`;
      this.liveEl.style.display = 'block';
    } else {
      this.liveEl.textContent = '';
      this.liveEl.style.display = 'none';
    }
  }

  async ensurePose() {
    if (this.pose) return;
    await waitForPose();
    this.pose = new Pose({
      locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/pose/${file}`
    });
    this.pose.setOptions({
      modelComplexity: 0,
      smoothLandmarks: true,
      enableSegmentation: false,
      minDetectionConfidence: 0.25,
      minTrackingConfidence: 0.25
    });
    this.pose.onResults((results) => this.onResults(results));
  }

  onResults(results) {
    const lm = results.poseLandmarks || null;
    this.lastLandmarks = lm;

    if (!lm) {
      this.bodyDetected = false;
      this.stableFrameCount = 0;
      this.setProgress(0);
      this.heightFilter.reset();
      const analysis = analyzeBodyFrame(null);
      this.setReadiness(analysis);
      if (!this.autoCaptured) this.setStatus(analysis.message, 'info');
      if (this.captureNowBtn) this.captureNowBtn.disabled = true;
      this.drawPreview(null);
      return;
    }

    const targetSpan = getTargetSpan();
    const analysis = analyzeBodyFrame(lm, targetSpan);
    const rawEst = estimateHeightFromLandmarks(lm);

    if (rawEst) {
      this.bodyDetected = true;
      this.stuckSince = null;
      // Smooth the per-frame estimate before it feeds the stability check —
      // otherwise a single jittery frame can undo an otherwise-good streak.
      const est = this.heightFilter.filter(rawEst, performance.now());
      this.recentEstimates.push(est);
      if (this.recentEstimates.length > 20) this.recentEstimates.shift();
      const live = robustEstimate(this.recentEstimates.slice(-6)) || est;
      this.setLiveEstimate(live);
      this.setReadiness(analysis);
      if (this.captureNowBtn) this.captureNowBtn.disabled = false;
      if (!this.autoCaptured) {
        this.setStatus(`Hold still — live estimate ~${live} cm`, 'success');
        this.checkAutoCapture();
      }
    } else {
      this.bodyDetected = analysis.percent >= 80;
      this.heightFilter.reset();
      // Decay rather than reset — a single off-distance/occluded frame in an
      // otherwise good streak shouldn't throw away all prior progress.
      this.stableFrameCount = Math.max(0, this.stableFrameCount - 1);
      this.setProgress(this.stableFrameCount / this.stableFramesNeeded);
      this.setLiveEstimate(null);
      if (this.captureNowBtn) this.captureNowBtn.disabled = true;
      if (!this.autoCaptured) {
        this.setStatus(analysis.message, analysis.level === 'close' ? 'error' : 'info');
      }
      if (!this.stuckSince) this.stuckSince = Date.now();
      else if (Date.now() - this.stuckSince > 5000) {
        document.getElementById('manualHeightFallback')?.removeAttribute('hidden');
      }
      this.setReadiness(analysis);
    }

    this.drawPreview(lm);
  }

  async toggleCamera() {
    if (this.running) this.stopCamera();
    else await this.startCamera();
  }

  async startCamera() {
    if (!this.video) return;
    try {
      await this.ensurePose();
      this.recentEstimates = [];
      this.stableFrameCount = 0;
      this.stuckSince = null;
      this.heightFilter.reset();
      this.autoCaptured = false;
      this.measuredHeight = 0;
      if (this.capturedBadge) this.capturedBadge.hidden = true;
      document.getElementById('heightSection')?.classList.remove('captured');

      if (this.mpCamera) {
        this.mpCamera.stop();
        this.mpCamera = null;
      }
      if (this.stream) {
        this.stream.getTracks().forEach(t => t.stop());
        this.stream = null;
      }

      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }
      });
      this.video.srcObject = this.stream;

      await new Promise((resolve) => {
        if (this.video.videoWidth > 0) return resolve();
        this.video.onloadedmetadata = () => resolve();
      });
      await this.video.play();

      this.running = true;
      this.resizeCanvas();
      this.setStatus('Fill the frame with your body — head near top, feet near bottom', 'info');

      if (typeof Camera !== 'undefined') {
        this.mpCamera = new Camera(this.video, {
          onFrame: async () => {
            if (!this.running || !this.pose) return;
            await this.pose.send({ image: this.video });
          },
          width: 1280,
          height: 720
        });
        await this.mpCamera.start();
      } else {
        this.loop();
      }
    } catch (err) {
      console.error(err);
      this.setStatus(err.message || 'Camera access denied', 'error');
    }
  }

  resetForRetry() {
    this.measuredHeight = 0;
    this.autoCaptured = false;
    this.recentEstimates = [];
    this.stableFrameCount = 0;
    this.stuckSince = null;
    this.heightFilter.reset();
    if (this.capturedBadge) this.capturedBadge.hidden = true;
    document.getElementById('heightSection')?.classList.remove('captured');
    if (this.scanOverlay) this.scanOverlay.style.display = '';
    if (cameraBiometricManager) {
      cameraBiometricManager.height = 0;
      cameraBiometricManager.updateDisplay();
    }
    this.startCamera();
  }

  stopCamera() {
    this.running = false;
    if (this.mpCamera) {
      this.mpCamera.stop();
      this.mpCamera = null;
    }
    if (this.frameId) cancelAnimationFrame(this.frameId);
    if (this.stream) {
      this.stream.getTracks().forEach(t => t.stop());
      this.stream = null;
    }
    if (this.video) this.video.srcObject = null;
    this.setLiveEstimate(null);
    if (!this.autoCaptured) this.setStatus('Camera stopped', 'info');
  }

  resizeCanvas() {
    if (!this.video || !this.canvas) return;
    const w = this.video.clientWidth || 640;
    const h = this.video.clientHeight || 360;
    this.canvas.width = w;
    this.canvas.height = h;
  }

  loop() {
    if (!this.running) return;
    if (this.video.readyState >= 2 && this.pose) {
      this.pose.send({ image: this.video }).catch(() => {});
    }
    this.frameId = requestAnimationFrame(() => this.loop());
  }

  drawPreview(lm) {
    if (!this.ctx || !this.canvas || !this.video) return;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!lm) return;

    const map = getVideoCoverMapping(this.video, this.canvas.width, this.canvas.height);
    const mirrored = true;

    this.ctx.strokeStyle = '#007aff';
    this.ctx.fillStyle = '#ff4d00';
    this.ctx.lineWidth = 2;

    [[0, 11], [0, 12], [11, 23], [12, 24], [23, 27], [24, 28]].forEach(([a, b]) => {
      const p1 = lm[a];
      const p2 = lm[b];
      if (!landmarkVisible(p1) || !landmarkVisible(p2)) return;
      const c1 = landmarkToContainer(p1, map, this.canvas.width, mirrored);
      const c2 = landmarkToContainer(p2, map, this.canvas.width, mirrored);
      this.ctx.beginPath();
      this.ctx.moveTo(c1.x, c1.y);
      this.ctx.lineTo(c2.x, c2.y);
      this.ctx.stroke();
    });

    [0, 27, 28, 31, 32].forEach(i => {
      const p = lm[i];
      if (!landmarkVisible(p, 0.1)) return;
      const c = landmarkToContainer(p, map, this.canvas.width, mirrored);
      this.ctx.beginPath();
      this.ctx.arc(c.x, c.y, 6, 0, Math.PI * 2);
      this.ctx.fill();
    });
  }

  captureHeight() {
    if (!this.running) {
      this.setStatus('Start the camera first', 'error');
      return null;
    }

    if (this.recentEstimates.length >= 2) {
      const h = robustEstimate(this.recentEstimates.slice(-8));
      this.measuredHeight = h;
      this.autoCaptured = true;
      this.setStatus(`Height captured: ${h} cm`, 'success');
      this.setLiveEstimate(h);
      this.showCapturedBadge(h);
      window.dispatchEvent(new CustomEvent('height-measured', { detail: { height: h } }));
      window.dispatchEvent(new CustomEvent('height-auto-captured', { detail: { height: h } }));
      return h;
    }

    if (this.lastLandmarks) {
      const h = estimateHeightFromLandmarks(this.lastLandmarks);
      if (h) {
        this.measuredHeight = h;
        this.autoCaptured = true;
        this.setStatus(`Height captured: ${h} cm`, 'success');
        this.setLiveEstimate(h);
        this.showCapturedBadge(h);
        window.dispatchEvent(new CustomEvent('height-measured', { detail: { height: h } }));
        window.dispatchEvent(new CustomEvent('height-auto-captured', { detail: { height: h } }));
        return h;
      }
    }

    const analysis = analyzeBodyFrame(this.lastLandmarks, getTargetSpan());
    this.setStatus(analysis.message, 'error');
    return null;
  }

  getHeight() {
    return this.measuredHeight;
  }

  getCurrentSpan() {
    return this.lastLandmarks ? getBodySpan(this.lastLandmarks) : 0;
  }

  // One-camera height has no absolute scale reference, so the only way to get a
  // trustworthy number is to calibrate against a known height. When the user
  // types their real height while standing in frame, we lock the scale factor
  // to their body so every later scan is personalised and accurate.
  calibrateWith(realHeightCm) {
    const span = this.getCurrentSpan();
    if (realHeightCm >= 100 && realHeightCm <= 230 && span > 0.2) {
      const factor = realHeightCm / span;
      localStorage.setItem('heightCalFactor', factor.toFixed(2));
      // Remember the distance (span) calibration happened at too — the
      // "ready to scan" zone locks to this so later scans apply the factor
      // at the same distance it was derived for, not an arbitrary one.
      localStorage.setItem('heightCalSpan', span.toFixed(3));
      this.setStatus(`Camera calibrated to ${realHeightCm} cm — stand at this same distance for future scans`, 'success');
      return true;
    }
    return false;
  }
}

// One Euro Filter — removes webcam landmark jitter while keeping near-zero lag
// during fast movement. Far better than a fixed low-pass alpha: it widens the
// cutoff as speed rises, so a still foot is rock-steady but a moving foot tracks
// crisply. https://gery.casiez.net/1euro/
class OneEuroFilter {
  constructor(minCutoff = 1.2, beta = 0.02, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.reset();
  }

  reset() {
    this.xPrev = null;
    this.dxPrev = 0;
    this.tPrev = null;
  }

  _alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  filter(x, t) {
    if (this.xPrev === null) {
      this.xPrev = x;
      this.tPrev = t;
      return x;
    }
    // dt is floored at 8ms rather than 1ms. alpha = 1/(1 + tau/dt), so a 1ms dt
    // at the default cutoff gives alpha ~= 0.009: the output stops following
    // the input and the overlay reads as frozen. Two filter calls landing in the
    // same millisecond (duplicate frame callback, back-to-back detects) were
    // enough to trigger it.
    const dt = Math.min(Math.max((t - this.tPrev) / 1000, 0.008), 0.1);
    this.tPrev = t;
    const dx = (x - this.xPrev) / dt;
    const aD = this._alpha(this.dCutoff, dt);
    const dxHat = this.dxPrev + aD * (dx - this.dxPrev);
    this.dxPrev = dxHat;
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const a = this._alpha(cutoff, dt);
    const xHat = this.xPrev + a * (x - this.xPrev);
    this.xPrev = xHat;
    return xHat;
  }
}

// Shortest-path angular smoothing so rotation doesn't spin the long way around
// when the measured angle crosses the ±180° boundary.
function smoothAngleDeg(prev, next, alpha) {
  let delta = ((next - prev + 540) % 360) - 180;
  return prev + delta * alpha;
}

class EnhancedVirtualTryOn {
  constructor() {
    this.modal = document.getElementById('tryOnModal');
    if (!this.modal) return;

    this.video = document.getElementById('tryOnVideo');
    this.canvas = document.getElementById('tryOnCanvas');
    this.ctx = this.canvas?.getContext('2d');
    this.occlusionCanvas = document.getElementById('tryOnOcclusionCanvas');
    this.occlusionCtx = this.occlusionCanvas?.getContext('2d');
    this.overlayRoot = document.getElementById('tryOnShoeOverlayContainer');
    this.shoeInfo = document.getElementById('tryOnShoeInfo');
    this.statusEl = document.getElementById('tryOnArStatus');
    this.closeBtn = document.getElementById('tryOnCloseBtn');
    this.cameraToggle = document.getElementById('tryOnCameraToggle');
    this.facingToggle = document.getElementById('tryOnFacingToggle');
    this.mirrorToggle = document.getElementById('tryOnMirrorToggle');
    this.poseToggle = document.getElementById('tryOnPoseToggle');
    this.footToggle = document.getElementById('tryOnFootToggle');
    this.preview3DToggle = document.getElementById('tryOn3DToggle');
    this.sizeDownBtn = document.getElementById('tryOnSizeDown');
    this.sizeUpBtn = document.getElementById('tryOnSizeUp');
    this.rotateLeftBtn = document.getElementById('tryOnRotateLeft');
    this.rotateRightBtn = document.getElementById('tryOnRotateRight');
    this.errorEl = document.getElementById('tryOnCameraError');
    this.footGuideEl = document.getElementById('tryOnFootGuide');

    this.stream = null;
    this.isCameraOn = false;
    // Phase A: rear camera for feet by default; no mirror on environment cam.
    this.facingMode = 'environment';
    this.isMirrored = false;
    this.userPlaced = false; // recovery overlay only after intentional drag
    this.showPose = false;
    this.shoeOnFoot = 'right';
    this.footOnlyRejectStreak = 0;
    this.closeupAssistUsed = false;
    this.manualAssistReady = false;
    this.poseDebug = null;
    this.maskDebug = null;
    this.currentShoe = null;
    this.pose = null;                 // legacy unused for try-on; height uses separate class
    this.poseLandmarker = null;       // Phase 2 MediaPipe Tasks Vision
    this.poseBusy = false;
    this.lastVideoDetectTime = -1;
    this.lastDetectAt = 0;
    this.lastDetectTs = 0;
    this.detectTimes = [];
    this.detectErrorStreak = 0;
    this.lastDetectError = null;
    this.detectPumpActive = false;
    this.detectPumpToken = 0;
    this.frameId = null;
    this.loopToken = 0;
    this.loopErrorStreak = 0;
    this.lastLandmarks = null;
    this.lastWorldLandmarks = null;
    this.trackMode = 'none'; // pose | closeup | recovery | none
    this.smoothFoot = null;
    this.shoeObject = null;
    this.shoeImg = null;
    this.shadowEl = null;
    this.lostTrackFrames = 0;
    this.lastFoot = null;
    this.lastDisplayYaw = null;
    this.lastTrackAt = 0;
    this.manualPlacement = null;
    this.isDragging = false;
    this.manualScale = 1;
    this.manualAngle = 0;
    this.shoeCanvas = null;
    this.shoeSpriteReady = false;
    this.bodyDetected = false;
    this.arRenderer = null;
    this.arScene = null;
    this.arCamera = null;
    this.arModel = null;
    this.arModelRoot = null;
    this.arCanvas = null;
    this.arModelReady = false;
    // The generic per-sport 3D mesh does not represent the actual selected
    // product (all shoes of a sport share one placeholder GLB) — it stays
    // opt-in behind this flag so the accurate per-product photo cutout
    // (shoeImg/shoeCanvas) is what users see by default.
    this.show3DPreview = false;
    this.arMetadata = null;
    this.arLoadToken = 0;
    this.arKeyLight = null;
    this.arFillLight = null;
    this.arHemiLight = null;
    this.arGround = null;
    this.arEnvTarget = null;
    this.arPmrem = null;
    this.arMaxDim = 0.3;
    this.arSourceSize = null;
    this.arLightSampleAt = 0;
    this._lightSampleCanvas = document.createElement('canvas');
    this._lightSampleCanvas.width = 32;
    this._lightSampleCanvas.height = 24;
    this._lightSampleCtx = this._lightSampleCanvas.getContext('2d', { willReadFrequently: true });

    // Phase 5 quality monitor / adaptive gates
    this.frameTimes = [];
    this.jitterPoints = [];
    this.qualityMetrics = {
      fps: 0,
      detectHz: 0,
      jitterPx: 0,
      lastReacquireMs: null,
      compositeActive: false,
      glbActive: false,
      passed: false,
      mode: 'quality'
    };
    this.lostAt = null;
    this.wasTracking = false;
    this.compositeFrameSkip = 0;
    this.perfMode = false;
    this._maskPerfSkip = 0;

    this.footFilters = {
      // Higher beta than the other channels: position must widen its cutoff
      // quickly with speed, otherwise a quickly moving foot outruns the overlay.
      x: new OneEuroFilter(1.4, 0.05),
      y: new OneEuroFilter(1.4, 0.05),
      w: new OneEuroFilter(0.8, 0.01),
      h: new OneEuroFilter(0.8, 0.01),
      pitch: new OneEuroFilter(0.8, 0.01),
      roll: new OneEuroFilter(0.8, 0.01),
      angle: new OneEuroFilter(AR_QUALITY.FOLLOW_ANGLE_MIN_CUTOFF, AR_QUALITY.FOLLOW_ANGLE_BETA)
    };

    // Smooths the close-up (landmark-free) patch tracker's raw per-frame
    // output. That tracker searches a coarse 2px-step grid, so its raw x/y/
    // scale can read as a slight stepped/jumpy motion; smoothing here only
    // touches the RENDERED position, never the search anchor itself (see
    // closeupTrackStep), so tracking accuracy is unaffected — only playback
    // smoothness. Deliberately does NOT add any pitch/roll — this tracker has
    // no depth data, and faking tilt from motion was already tried and
    // reverted elsewhere (see the note in applyFootToShoe).
    this.closeupFilters = {
      x: new OneEuroFilter(1.6, 0.025),
      y: new OneEuroFilter(1.6, 0.025),
      scale: new OneEuroFilter(1.0, 0.015)
    };

    // Phase 2 close-up similarity tracker: translation + rotation + scale on a
    // downscaled grayscale frame. Keeps an original template to limit drift.
    this.trackW = 192;
    this.trackH = 144;
    this.trackCanvas = document.createElement('canvas');
    this.trackCanvas.width = this.trackW;
    this.trackCanvas.height = this.trackH;
    this.trackCtx = this.trackCanvas.getContext('2d', { willReadFrequently: true });
    this.template = null;
    this.originalTemplate = null;
    this.regionActive = false;
    this.closeupLostFrames = 0;
    // Hard cap (in track-space px) on how far the close-up tracker may drift
    // from where the user actually dropped the shoe. Repetitive backgrounds
    // (plaid, tile) can look like a near-perfect match several patch-widths
    // away; without a leash the tracker "walks" the shoe off the foot frame
    // by frame instead of ever losing lock outright. 40% of the shorter
    // track dimension allows real foot repositioning while still catching
    // the runaway drift onto unrelated background.
    this.maxCloseupLeashPx = Math.round(Math.min(this.trackW, this.trackH) * 0.4);
    this.lastSegMask = null;
    this.compositeEnabled = true;
    // Foot-erase blur made the locked shoe look fully smeared. Keep occlusion
    // only; erase stays off unless explicitly enabled later.
    this.footEraseEnabled = false;
    this._blurCanvas = document.createElement('canvas');
    this._maskCanvas = document.createElement('canvas');
    this._blurCtx = this._blurCanvas.getContext('2d', { willReadFrequently: false });
    this._maskCtx = this._maskCanvas.getContext('2d', { willReadFrequently: false });

    this.landmarks = {
      LEFT_HIP: 23, RIGHT_HIP: 24,
      LEFT_KNEE: 25, RIGHT_KNEE: 26,
      LEFT_ANKLE: 27, LEFT_HEEL: 29, LEFT_FOOT_INDEX: 31,
      RIGHT_ANKLE: 28, RIGHT_HEEL: 30, RIGHT_FOOT_INDEX: 32
    };

    this.closeBtn?.addEventListener('click', () => this.close());
    this.modal?.addEventListener('click', (e) => { if (e.target === this.modal) this.close(); });
    this.cameraToggle?.addEventListener('click', () => this.toggleCamera());
    this.facingToggle?.addEventListener('click', () => this.toggleFacingMode());
    this.mirrorToggle?.addEventListener('click', () => this.toggleMirror());
    this.poseToggle?.addEventListener('click', () => this.togglePose());
    this.footToggle?.addEventListener('click', () => this.toggleFoot());
    this.preview3DToggle?.addEventListener('click', () => this.toggle3DPreview());
    this.sizeDownBtn?.addEventListener('click', () => this.adjustScale(0.85));
    this.sizeUpBtn?.addEventListener('click', () => this.adjustScale(1.18));
    this.rotateLeftBtn?.addEventListener('click', () => this.adjustAngle(-15));
    this.rotateRightBtn?.addEventListener('click', () => this.adjustAngle(15));
    window.addEventListener('resize', () => this.handleResize());
    this.setupManualDrag();
    this.setupFootGuideTap();
    this.updateFacingToggleLabel();
  }

  setArStatus(msg) {
    if (this.statusEl) this.statusEl.textContent = msg;
  }

  async ensurePose() {
    if (this.poseLandmarker) return;
    const vision = await loadPoseLandmarkerBundle();
    const fileset = await vision.FilesetResolver.forVisionTasks(POSE_LANDMARKER_WASM);
    const options = {
      baseOptions: {
        modelAssetPath: POSE_LANDMARKER_MODEL,
        delegate: 'GPU'
      },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: 0.45,
      minPosePresenceConfidence: 0.45,
      minTrackingConfidence: 0.45,
      outputSegmentationMasks: true
    };
    try {
      this.poseLandmarker = await vision.PoseLandmarker.createFromOptions(fileset, options);
    } catch (_) {
      options.baseOptions.delegate = 'CPU';
      this.poseLandmarker = await vision.PoseLandmarker.createFromOptions(fileset, options);
    }
  }

  async open(shoe) {
    this.disposeArRenderer();
    const openToken = ++this.arLoadToken;
    this.currentShoe = shoe;
    this.smoothFoot = null;
    this.lostTrackFrames = 0;
    this.lastTrackAt = 0;
    this.manualPlacement = null;
    this.isDragging = false;
    this.manualScale = 1;
    this.manualAngle = 0;
    this.userPlaced = false;
    this.shoeSpriteReady = false;
    this.arModelReady = false;
    this.footOnlyRejectStreak = 0;
    this.closeupAssistUsed = false;
    this.manualAssistReady = false;
    this.poseDebug = null;
    this.maskDebug = null;
    // Reset to the accurate photo cutout each time a shoe is opened, rather
    // than carrying over a previous "generic 3D preview" choice — avoids the
    // user forgetting it's enabled and mistaking the placeholder for the shoe.
    this.show3DPreview = false;
    this.arMetadata = AR_SPORT_PROTOTYPES[String(shoe?.sport || '').toLowerCase()] || null;
    this.openedAt = Date.now();
    this.bodyDetected = false;
    this.template = null;
    this.originalTemplate = null;
    this.regionActive = false;
    this.closeupLostFrames = 0;
    this.trackMode = 'none';
    this.lastVideoDetectTime = -1;
    this.lastDetectAt = 0;
    this.detectTimes = [];
    this.detectErrorStreak = 0;
    this.lastDetectError = null;
    this.frameTimes = [];
    this.jitterPoints = [];
    this.lostAt = null;
    this.wasTracking = false;
    this.compositeFrameSkip = 0;
    this.perfMode = false;
    this._maskPerfSkip = 0;
    this.qualityMetrics = {
      fps: 0,
      detectHz: 0,
      jitterPx: 0,
      lastReacquireMs: null,
      compositeActive: false,
      glbActive: false,
      passed: false,
      mode: 'quality'
    };
    Object.values(this.footFilters).forEach(f => f.reset());
    this._overlayShoeId = null;
    this.updateShoeInfo(shoe);
    this.modal?.classList.add('show');
    this.hideError();
    this.setFootGuideVisible(true);
    this.clearCompositeLayers();
    this.setArStatus('Point camera at foot + shin — tap guide on foot-only close-up to place shoe');
    try {
      await this.ensurePose();
      if (openToken !== this.arLoadToken || !this.modal?.classList.contains('show')) return;
      await this.startCamera();
      if (openToken !== this.arLoadToken || !this.modal?.classList.contains('show')) {
        this.stopCamera();
        return;
      }
      this.ensureShoeElement();
      this.startLoop();
    } catch (err) {
      this.showError(err);
    }
  }

  close() {
    if (this.frameId) cancelAnimationFrame(this.frameId);
    this.frameId = null;
    this.loopToken++;
    this.stopCamera();
    this.modal?.classList.remove('show');
    this.currentShoe = null;
    this.smoothFoot = null;
    this.shoeImg = null;
    this.shoeCanvas = null;
    this.shoeSpriteReady = false;
    this.arLoadToken++;
    this.disposeArRenderer();
    this.arModelReady = false;
    this.arMetadata = null;
    this.manualPlacement = null;
    this.isDragging = false;
    this.template = null;
    this.originalTemplate = null;
    this.regionActive = false;
    this.trackMode = 'none';
    this.lastLandmarks = null;
    this.lastWorldLandmarks = null;
    this.lastSegMask = null;
    this.clearCompositeLayers();
    if (this.overlayRoot) this.overlayRoot.innerHTML = '';
  }

  // Synchronous: the shoe is shown IMMEDIATELY as a plain <img> using
  // mix-blend-mode: multiply, which hides the light product-photo background
  // against the live video right away. We never block on network/canvas work.
  ensureShoeElement() {
    if (!this.overlayRoot || !this.currentShoe) return;

    this.overlayRoot.innerHTML = '';
    this.shoeObject = document.createElement('div');
    this.shoeObject.className = 'try-on-shoe-object';

    this.shadowEl = document.createElement('div');
    this.shadowEl.className = 'try-on-shoe-shadow';
    this.shoeObject.appendChild(this.shadowEl);

    const url = this.resolveShoeImage(this.currentShoe);
    this.shoeImg = document.createElement('img');
    this.shoeImg.className = 'try-on-shoe-overlay-img try-on-shoe-cutout-fallback';
    this.shoeImg.alt = this.currentShoe.name;
    this.shoeImg.draggable = false;
    this.shoeImg.loading = 'eager';
    this.shoeImg.decoding = 'async';
    this.attachImageFallback(this.shoeImg, this.currentShoe);
    this.shoeImg.src = url;
    this.shoeObject.appendChild(this.shoeImg);
    this.shoeCanvas = null;

    this.shoeObject.style.display = 'none';
    this.overlayRoot.appendChild(this.shoeObject);
    this._overlayShoeId = this.currentShoe.name;
    this.shoeSpriteReady = true;

    if (this.preview3DToggle) {
      this.preview3DToggle.classList.remove('active');
      this.preview3DToggle.disabled = !this.arMetadata;
      this.preview3DToggle.title = this.arMetadata
        ? '3D preview loading…'
        : 'No 3D preview available for this shoe';
    }

    // Fire-and-forget: try to produce a true transparent cutout and swap it in.
    this.enhanceCutout(url);
    if (this.arMetadata) this.loadArPrototype();
  }

  // Non-blocking upgrade to real alpha transparency. If the CORS load or canvas
  // read fails, we simply keep the multiply-blended <img> already on screen.
  // This is the ACCURATE per-product representation (the real photo, cut out) —
  // it stays the default overlay regardless of whether the generic 3D
  // prototype has also finished loading in the background.
  async enhanceCutout(url) {
    const targetShoe = this.currentShoe?.name;
    try {
      const corsImg = await loadCorsImage(url);
      const canvas = stripProductBackground(corsImg);
      if (!canvas) return;
      if (!this.shoeObject || this.currentShoe?.name !== targetShoe) return;

      canvas.className = 'try-on-shoe-overlay-canvas';
      canvas.draggable = false;
      const previousSprite = this.shoeImg;
      this.shoeCanvas = canvas;
      this.shoeImg = null;
      // If the user has already switched to the 3D preview, keep the upgraded
      // cutout in reserve (unattached) — applyPreviewMode() attaches it when
      // they switch back to the accurate photo view.
      if (this.show3DPreview) return;

      // Fade the real cutout in rather than popping it in over the sticker
      // fallback — softens the visible swap between the two render paths.
      canvas.style.opacity = '0';
      if (previousSprite && previousSprite.parentNode === this.shoeObject) {
        this.shoeObject.replaceChild(canvas, previousSprite);
      } else {
        this.shoeObject.appendChild(canvas);
      }
      requestAnimationFrame(() => { canvas.style.opacity = '1'; });
    } catch (e) {
      /* keep multiply <img> fallback */
    }
  }

  async sampleProductTint(imageUrl) {
    // Pull a dominant non-background color from the catalog photo so each SKU
    // gets a distinct prototype tint (sport GLBs alone all looked like one orange shoe).
    const fallback = { r: 0.55, g: 0.55, b: 0.58 };
    if (!imageUrl) return fallback;
    try {
      const img = await loadCorsImage(imageUrl);
      const c = document.createElement('canvas');
      c.width = 48;
      c.height = 48;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, 48, 48);
      const data = ctx.getImageData(0, 0, 48, 48).data;
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < data.length; i += 16) {
        const rr = data[i], gg = data[i + 1], bb = data[i + 2], aa = data[i + 3];
        if (aa < 200) continue;
        const max = Math.max(rr, gg, bb);
        const min = Math.min(rr, gg, bb);
        const lum = (0.2126 * rr + 0.7152 * gg + 0.0722 * bb) / 255;
        // Skip near-white product backgrounds and near-black soles.
        if (lum > 0.88 || lum < 0.12) continue;
        if (max - min < 18 && lum > 0.75) continue;
        r += rr; g += gg; b += bb; n++;
      }
      if (n < 8) return fallback;
      return { r: (r / n) / 255, g: (g / n) / 255, b: (b / n) / 255 };
    } catch (_) {
      return fallback;
    }
  }

  applyProductTintToModel(THREE, model, tint) {
    if (!model || !tint) return;
    const upper = new THREE.Color(tint.r, tint.g, tint.b);
    const sole = new THREE.Color(0.12, 0.12, 0.13);
    const midsole = new THREE.Color(0.92, 0.92, 0.93);
    model.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(model);
    const minY = bounds.min.y;
    const sizeY = Math.max(0.001, bounds.max.y - bounds.min.y);

    model.traverse((node) => {
      if (!node.isMesh) return;
      const mats = Array.isArray(node.material) ? node.material : [node.material];
      // Classify by mesh height center: sole / midsole / upper.
      node.geometry?.computeBoundingBox?.();
      const bb = node.geometry?.boundingBox;
      let role = 'upper';
      if (bb) {
        const cy = (bb.min.y + bb.max.y) * 0.5;
        const t = (cy - minY) / sizeY;
        if (t < 0.22) role = 'sole';
        else if (t < 0.42) role = 'midsole';
      }
      mats.forEach((mat, idx) => {
        if (!mat) return;
        const std = mat.isMeshStandardMaterial || mat.isMeshPhysicalMaterial
          ? mat
          : new THREE.MeshStandardMaterial();
        if (std !== mat) {
          if (Array.isArray(node.material)) node.material[idx] = std;
          else node.material = std;
        }
        std.vertexColors = false;
        if (role === 'sole') std.color.copy(sole);
        else if (role === 'midsole') std.color.copy(midsole);
        else std.color.copy(upper);
        std.roughness = role === 'sole' ? 0.85 : 0.55;
        std.metalness = 0.06;
        std.envMapIntensity = 0.85;
        std.side = THREE.DoubleSide;
        std.needsUpdate = true;
      });
    });
  }

  async loadArPrototype() {
    const metadata = this.arMetadata;
    const targetShoe = this.currentShoe?.name;
    const token = this.arLoadToken;
    if (!metadata || !targetShoe) return;

    try {
      const { THREE, GLTFLoader, RoomEnvironment } = await loadThreeArBundle();
      // Bust CDN/browser/Three cache so switching SKUs reloads a fresh scene graph.
      if (THREE.Cache?.clear) THREE.Cache.clear();
      const sport = String(this.currentShoe?.sport || 'sport').toLowerCase();
      const bust = encodeURIComponent(`${sport}-${targetShoe}-v3`);
      const modelUrl = `${metadata.modelUrl}?v=${bust}`;
      const tintPromise = this.sampleProductTint(this.resolveShoeImage(this.currentShoe) || this.currentShoe?.image);
      const gltf = await new GLTFLoader().loadAsync(modelUrl);
      const tint = await tintPromise;
      if (token !== this.arLoadToken || this.currentShoe?.name !== targetShoe) return;

      this.disposeArRenderer();

      const canvas = document.createElement('canvas');
      canvas.className = 'try-on-shoe-webgl';
      canvas.setAttribute('aria-label', `${this.currentShoe.name} AR prototype`);

      const renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        powerPreference: 'high-performance',
        premultipliedAlpha: true
      });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(512, 256, false);
      renderer.setClearColor(0x000000, 0);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.05;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;

      const scene = new THREE.Scene();
      const pmrem = new THREE.PMREMGenerator(renderer);
      const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
      scene.environment = envTarget.texture;
      scene.environmentIntensity = 0.72;

      const camera = new THREE.PerspectiveCamera(28, 2, 0.01, 10);
      const root = new THREE.Group();
      const model = gltf.scene;

      const sourceBounds = new THREE.Box3().setFromObject(model);
      const sourceSize = sourceBounds.getSize(new THREE.Vector3());
      const sourceCenter = sourceBounds.getCenter(new THREE.Vector3());
      const heelPivotX = sourceBounds.min.x + sourceSize.x * 0.12;
      model.position.set(-heelPivotX, -sourceBounds.min.y, -sourceCenter.z);
      root.add(model);
      scene.add(root);

      const maxDim = Math.max(sourceSize.x, sourceSize.y, sourceSize.z, 0.1);
      camera.filmGauge = 35;
      this.frameArCamera(camera, sourceSize);

      const hemi = new THREE.HemisphereLight(0xf5f7ff, 0x2a2a30, 0.55);
      scene.add(hemi);
      const key = new THREE.DirectionalLight(0xfff4e8, 1.35);
      key.position.set(maxDim * 0.9, maxDim * 2.1, maxDim * 1.1);
      key.castShadow = true;
      key.shadow.mapSize.set(1024, 1024);
      key.shadow.camera.near = 0.05;
      key.shadow.camera.far = maxDim * 6;
      key.shadow.camera.left = -maxDim;
      key.shadow.camera.right = maxDim;
      key.shadow.camera.top = maxDim;
      key.shadow.camera.bottom = -maxDim;
      key.shadow.bias = -0.0004;
      key.shadow.normalBias = 0.02;
      scene.add(key);
      const fill = new THREE.DirectionalLight(0xdde7ff, 0.45);
      fill.position.set(-maxDim * 1.2, maxDim * 0.8, maxDim * 0.6);
      scene.add(fill);

      // Per-SKU color from catalog photo (not the shared orange cricket prototype look).
      this.applyProductTintToModel(THREE, model, tint);

      model.traverse((node) => {
        if (!node.isMesh) return;
        node.castShadow = true;
        node.receiveShadow = true;
      });

      const ground = new THREE.Mesh(
        new THREE.PlaneGeometry(maxDim * 2.0, maxDim * 1.15),
        new THREE.ShadowMaterial({ color: 0x000000, opacity: 0.28 })
      );
      ground.rotation.x = -Math.PI / 2;
      ground.position.y = 0.001;
      ground.receiveShadow = true;
      root.add(ground);

      this.arRenderer = renderer;
      this.arScene = scene;
      this.arCamera = camera;
      this.arModel = model;
      this.arModelRoot = root;
      this.arCanvas = canvas;
      this.arKeyLight = key;
      this.arFillLight = fill;
      this.arHemiLight = hemi;
      this.arGround = ground;
      this.arPmrem = pmrem;
      this.arEnvTarget = envTarget;
      this.arMaxDim = maxDim;
      this.arSourceSize = sourceSize;
      this.arModelReady = true;
      this.arProductTint = tint;
      if (this.preview3DToggle) {
        this.preview3DToggle.disabled = false;
        this.preview3DToggle.title = 'Preview a generic 3D shape (not the exact product)';
      }

      // Do NOT touch the visible sprite here — the generic per-sport mesh is
      // opt-in (show3DPreview), so the accurate 2D product-photo cutout stays
      // on screen by default even after the 3D model finishes loading.
      // applyPreviewMode() performs the actual swap when the user opts in.
      if (this.show3DPreview) {
        this.applyPreviewMode();
      } else {
        this.renderArPrototype();
      }
    } catch (error) {
      console.warn('3D AR prototype unavailable; retaining 2D fallback.', error);
    }
  }

  sampleCameraLighting() {
    if (!this.video || this.video.readyState < 2 || !this._lightSampleCtx) {
      return { lum: 0.55, warmth: 0 };
    }
    const ctx = this._lightSampleCtx;
    const w = this._lightSampleCanvas.width;
    const h = this._lightSampleCanvas.height;
    ctx.drawImage(this.video, 0, 0, w, h);
    let r = 0, g = 0, b = 0, n = 0;
    try {
      const data = ctx.getImageData(0, 0, w, h).data;
      for (let i = 0; i < data.length; i += 16) {
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
        n++;
      }
    } catch (_) {
      return { lum: 0.55, warmth: 0 };
    }
    if (!n) return { lum: 0.55, warmth: 0 };
    r /= n; g /= n; b /= n;
    const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    const warmth = Math.max(-1, Math.min(1, ((r - b) / 255) * 1.4));
    return { lum, warmth };
  }

  syncArLighting(force = false) {
    if (!this.arRenderer || !this.arKeyLight) return;
    const now = performance.now();
    if (!force && now - this.arLightSampleAt < 180) return;
    this.arLightSampleAt = now;
    const { lum, warmth } = this.sampleCameraLighting();
    // Map scene brightness into exposure and key/fill intensities.
    const exposure = Math.max(0.72, Math.min(1.45, 0.55 + lum * 1.15));
    this.arRenderer.toneMappingExposure = exposure;
    this.arKeyLight.intensity = Math.max(0.7, Math.min(2.1, 0.55 + lum * 2.0));
    if (this.arFillLight) this.arFillLight.intensity = Math.max(0.2, Math.min(0.9, 0.25 + lum * 0.8));
    if (this.arHemiLight) this.arHemiLight.intensity = Math.max(0.25, Math.min(0.95, 0.3 + lum * 0.85));
    if (this.arScene && typeof this.arScene.environmentIntensity === 'number') {
      this.arScene.environmentIntensity = Math.max(0.4, Math.min(1.1, 0.45 + lum * 0.9));
    }
    // Warm indoor scenes shift key light toward amber.
    const warmT = (warmth + 1) * 0.5;
    this.arKeyLight.color.setRGB(1.0, 0.92 + warmT * 0.06, 0.82 + (1 - warmT) * 0.14);
    if (this.arGround?.material) {
      this.arGround.material.opacity = Math.max(0.18, Math.min(0.42, 0.38 - lum * 0.18));
    }
  }

  // Position the camera so the shoe's length fills ~86% of the render box for
  // the current aspect/FOV. A gentle 3/4 direction keeps it readable, and the
  // fill margin leaves room for yaw/pitch rotation without clipping.
  frameArCamera(camera, size) {
    if (!camera || !size) return;
    const vHalf = ((camera.fov || 28) * Math.PI) / 180 / 2;
    const tanV = Math.tan(vHalf);
    const tanH = (camera.aspect || 2) * tanV;
    const fill = 0.86;
    const distW = size.x / (2 * fill * Math.max(tanH, 1e-4));
    const distH = size.y / (2 * fill * Math.max(tanV, 1e-4));
    const dist = Math.max(distW, distH);
    const dir = { x: 0.12, y: 0.42, z: 1.0 };
    const dl = Math.hypot(dir.x, dir.y, dir.z) || 1;
    const tx = size.x * 0.38;
    const ty = size.y * 0.5;
    camera.position.set(
      tx + (dir.x / dl) * dist,
      ty + (dir.y / dl) * dist,
      (dir.z / dl) * dist
    );
    camera.lookAt(tx, ty, 0);
  }

  renderArPrototype(foot = null) {
    if (!this.arModelReady || !this.arRenderer || !this.arScene || !this.arCamera || !this.arModelRoot) return;

    // Keep WebGL buffer aspect matched to the on-screen shoe box.
    const boxW = Math.max(64, Math.round(this.shoeObject?.clientWidth || 256));
    const boxH = Math.max(48, Math.round(this.shoeObject?.clientHeight || 128));
    const canvas = this.arCanvas;
    if (canvas && (canvas.width !== boxW || canvas.height !== boxH)) {
      this.arRenderer.setSize(boxW, boxH, false);
      this.arCamera.aspect = boxW / Math.max(boxH, 1);
      // Slight FOV tweak so the shoe fills the overlay consistently.
      this.arCamera.fov = boxW / boxH > 1.6 ? 26 : 30;
      this.arCamera.updateProjectionMatrix();
      // Re-fit distance to the new aspect/FOV so the shoe still fills the box.
      this.frameArCamera(this.arCamera, this.arSourceSize);
    }

    const pitch = foot?.pitch || 0;
    const roll = foot?.roll ?? 0;
    // Phase A/C fix: do NOT apply large foot yaw in WebGL. A fixed framing camera
    // was built for a side-view shoe; rotating ~90° (toes-up foot) spins the mesh
    // out of the frustum and leaves only scraps + the shadow plane on screen.
    // Yaw is applied via CSS on the overlay box instead (see applyFootToShoe).
    this.arModelRoot.rotation.set(
      pitch * (Math.PI / 180),
      Math.max(-12, Math.min(12, roll)) * (Math.PI / 180),
      0
    );
    const hand = this.shoeOnFoot === this.arMetadata?.canonicalFoot ? 1 : -1;
    this.arModelRoot.scale.set(1, 1, hand);

    if (this.arGround) {
      // Keep ground under the sole in model space (no independent yaw).
      this.arGround.rotation.set(-Math.PI / 2, 0, 0);
      this.arGround.material.opacity = Math.max(
        0.12,
        Math.min(0.36, 0.3 - Math.abs(pitch) * 0.008)
      );
    }

    this.syncArLighting(false);
    this.arRenderer.render(this.arScene, this.arCamera);
  }

  disposeArRenderer() {
    if (this.arScene) {
      this.arScene.traverse((node) => {
        node.geometry?.dispose?.();
        if (Array.isArray(node.material)) node.material.forEach(material => material?.dispose?.());
        else node.material?.dispose?.();
      });
    }
    if (this.arEnvTarget?.texture) this.arEnvTarget.texture.dispose?.();
    this.arEnvTarget?.dispose?.();
    this.arPmrem?.dispose?.();
    this.arRenderer?.dispose?.();
    this.arCanvas?.remove?.();
    this.arRenderer = null;
    this.arScene = null;
    this.arCamera = null;
    this.arModel = null;
    this.arModelRoot = null;
    this.arCanvas = null;
    this.arKeyLight = null;
    this.arFillLight = null;
    this.arHemiLight = null;
    this.arGround = null;
    this.arPmrem = null;
    this.arEnvTarget = null;
    this.arSourceSize = null;
  }

  resolveShoeImage(shoe) {
    if (!shoe) return '';
    const candidates = [shoe.image, shoe.Image_URL, shoe.image_url, shoe.img, shoe.thumbnail];
    const valid = candidates.find(v => typeof v === 'string' && /^https?:\/\//i.test(v.trim()));
    return valid ? valid.trim() : '';
  }

  attachImageFallback(imgEl, shoe) {
    if (!imgEl) return;
    imgEl.onerror = () => {
      imgEl.style.display = 'none';
      if (this.shoeObject) this.shoeObject.style.display = 'none';
      this.setArStatus(`Image unavailable for ${shoe?.name || 'shoe'} in dataset`);
    };
  }

  updateShoeInfo(shoe) {
    if (!this.shoeInfo) return;
    this.shoeInfo.innerHTML = `
      <img src="${shoe.image}" alt="${shoe.name}" class="try-on-shoe-image">
      <div class="try-on-shoe-details">
        <div class="try-on-shoe-name">${shoe.name}</div>
        <div class="try-on-shoe-brand">Adidas • ${shoe.sport}</div>
        ${this.arMetadata ? '<div class="try-on-prototype-badge">Showing actual product photo · optional 3D shape preview is generic, not exact</div>' : ''}
      </div>`;
  }

  async startCamera() {
    if (!this.video) throw new Error('Video element missing');
    const ideal = this.facingMode === 'environment' ? 'environment' : 'user';
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal }, width: { ideal: 1280 }, height: { ideal: 720 } }
      });
    } catch (firstErr) {
      // Laptops often have no rear camera — fall back without breaking try-on.
      const fallback = ideal === 'environment' ? 'user' : 'environment';
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: fallback }, width: { ideal: 1280 }, height: { ideal: 720 } }
        });
        this.facingMode = fallback;
        this.isMirrored = fallback === 'user';
        this.updateFacingToggleLabel();
        this.setArStatus(`Using ${fallback === 'user' ? 'front' : 'rear'} camera (other facing unavailable)`);
      } catch (_) {
        throw firstErr;
      }
    }
    this.stream = stream;
    this.video.srcObject = this.stream;
    await this.video.play();
    this.isCameraOn = true;
    this.video.style.transform = this.isMirrored ? 'scaleX(-1)' : 'scaleX(1)';
    this.handleResize();
    // Re-arm per-frame detection for this track; the previous pump (if any) is
    // invalidated by the token bump so a swapped camera cannot leave two pumps.
    this.stopFrameDetectPump();
    this.startFrameDetectPump();
  }

  stopCamera() {
    this.stopFrameDetectPump();
    if (this.stream) {
      this.stream.getTracks().forEach(t => t.stop());
      this.stream = null;
    }
    if (this.video) this.video.srcObject = null;
    this.isCameraOn = false;
  }

  toggleCamera() {
    if (this.isCameraOn) this.stopCamera();
    else this.startCamera().catch(e => this.showError(e));
  }

  async toggleFacingMode() {
    this.facingMode = this.facingMode === 'environment' ? 'user' : 'environment';
    this.isMirrored = this.facingMode === 'user';
    this.updateFacingToggleLabel();
    if (this.video) this.video.style.transform = this.isMirrored ? 'scaleX(-1)' : 'scaleX(1)';
    this.mirrorToggle?.classList.toggle('active', !this.isMirrored);
    if (!this.isCameraOn) return;
    this.stopCamera();
    try {
      await this.startCamera();
    } catch (e) {
      this.showError(e);
    }
  }

  updateFacingToggleLabel() {
    if (!this.facingToggle) return;
    const rear = this.facingMode === 'environment';
    this.facingToggle.classList.toggle('active', rear);
    this.facingToggle.innerHTML =
      `<span class="material-icons-round">cameraswitch</span> ${rear ? 'Rear Camera' : 'Front Camera'}`;
  }

  setFootGuideVisible(visible) {
    if (!this.footGuideEl) return;
    this.footGuideEl.classList.toggle('is-hidden', !visible);
    this.footGuideEl.setAttribute('aria-hidden', visible ? 'false' : 'true');
    if (!visible) this.setFootGuideTappable(false);
  }

  setFootGuideTappable(tappable) {
    if (!this.footGuideEl) return;
    this.footGuideEl.classList.toggle('is-tappable', !!tappable);
    this.footGuideEl.setAttribute('aria-label',
      tappable ? 'Tap to place shoe on foot' : 'Foot framing guide');
  }

  setupFootGuideTap() {
    if (!this.footGuideEl) return;
    this.footGuideEl.addEventListener('pointerdown', (e) => {
      if (!this.manualAssistReady || this.userPlaced || this.isDragging) return;
      e.stopPropagation();
      e.preventDefault();
      this.placeShoeFromAssist();
    });
  }

  toggleMirror() {
    this.isMirrored = !this.isMirrored;
    if (this.video) this.video.style.transform = this.isMirrored ? 'scaleX(-1)' : 'scaleX(1)';
    this.mirrorToggle?.classList.toggle('active', !this.isMirrored);
  }

  togglePose() {
    this.showPose = !this.showPose;
    this.poseToggle?.classList.toggle('active', this.showPose);
    // Debug canvas sits under the foot guide (z=5) by default — raise it while
    // tracking readout is on so H/T markers and numbers stay readable.
    if (this.canvas) this.canvas.style.zIndex = this.showPose ? '6' : '';
  }

  // Switches the visible overlay sprite between the accurate 2D product-photo
  // cutout (default) and the generic per-sport 3D prototype (opt-in — it is
  // the SAME shape for every shoe of a sport, only tinted, so it never shows
  // the user's actual selected shoe).
  toggle3DPreview() {
    if (!this.arModelReady) {
      this.setArStatus(this.arMetadata
        ? '3D preview still loading…'
        : 'No 3D preview available for this shoe.');
      return;
    }
    this.show3DPreview = !this.show3DPreview;
    this.preview3DToggle?.classList.toggle('active', this.show3DPreview);
    this.applyPreviewMode();
  }

  applyPreviewMode() {
    if (!this.shoeObject) return;
    if (this.show3DPreview && this.arCanvas) {
      if (this.shadowEl?.parentNode === this.shoeObject) this.shadowEl.remove();
      if (this.shoeImg?.parentNode === this.shoeObject) this.shoeImg.remove();
      if (this.shoeCanvas?.parentNode === this.shoeObject) this.shoeCanvas.remove();
      if (this.arCanvas.parentNode !== this.shoeObject) this.shoeObject.appendChild(this.arCanvas);
    } else {
      if (this.arCanvas?.parentNode === this.shoeObject) this.arCanvas.remove();
      if (this.shadowEl && this.shadowEl.parentNode !== this.shoeObject) {
        this.shoeObject.insertBefore(this.shadowEl, this.shoeObject.firstChild);
      }
      const sprite = this.shoeCanvas || this.shoeImg;
      if (sprite && sprite.parentNode !== this.shoeObject) this.shoeObject.appendChild(sprite);
    }
    // Reflow the box/transform for the sprite that is now visible instead of
    // waiting for the next tracked frame.
    if (this.lastFoot) this.applyFootToShoe(this.lastFoot);
  }

  toggleFoot() {
    this.shoeOnFoot = this.shoeOnFoot === 'right' ? 'left' : 'right';
    this.smoothFoot = null;
    this.lastFoot = null;
    this.lastTrackAt = 0;
    Object.values(this.footFilters).forEach(filter => filter.reset());
    if (this.footToggle) {
      this.footToggle.innerHTML = `<span class="material-icons-round">swap_horiz</span> ${this.shoeOnFoot === 'right' ? 'Right Foot' : 'Left Foot'}`;
    }
    this.renderArPrototype();
  }

  handleResize() {
    if (!this.canvas || !this.video) return;
    const box = this.video.parentElement;
    if (!box) return;
    const w = box.clientWidth;
    const h = box.clientHeight;
    this.canvas.width = w;
    this.canvas.height = h;
    if (this.occlusionCanvas) {
      this.occlusionCanvas.width = w;
      this.occlusionCanvas.height = h;
    }
    if (this.overlayRoot) {
      this.overlayRoot.style.width = w + 'px';
      this.overlayRoot.style.height = h + 'px';
    }
  }

  // A second open() used to start a second rAF chain that close() could not
  // cancel (only one frameId is stored), leaving an orphan chain competing for
  // the same detector.
  startLoop() {
    if (this.frameId) cancelAnimationFrame(this.frameId);
    this.frameId = null;
    this.loopToken++;
    this.loop(this.loopToken);
  }

  loop(token = this.loopToken) {
    if (token !== this.loopToken) return;
    if (!this.modal?.classList.contains('show')) return;
    // Everything below runs inside try/finally: before this, a single throw in
    // compositing/rendering skipped the requestAnimationFrame at the bottom and
    // permanently killed the chain — the shoe stayed visible, frozen at its
    // last tracked position, with no error surfaced.
    try {
      this.loopBody();
    } catch (err) {
      this.loopErrorStreak = (this.loopErrorStreak || 0) + 1;
      if (this.loopErrorStreak === 1 || this.loopErrorStreak % 60 === 0) {
        console.warn('[AR] render loop error', err);
      }
    } finally {
      this.frameId = requestAnimationFrame(() => this.loop(token));
    }
  }

  loopBody() {
    const now = performance.now();
    this.updateQualityMetrics(now);
    this.runPoseDetect();

    // Phase 5: frame-based follow — re-render smoothFoot every rAF while locked;
    // coast only for ≤COAST_FRAMES missed detects (not foot-only rejects).
    const poseLocked = arLandmarkFollowActive(
      this.trackMode, this.smoothFoot, this.lostTrackFrames);
    const closeupLocked = this.trackMode === 'closeup' && this.regionActive;
    const hasSprite = this.arModelReady || this.shoeCanvas || this.shoeImg;
    const trackingNow = poseLocked || closeupLocked;

    // Phase A: do NOT auto-seed a floating center shoe. Recovery only after user drag.

    if (poseLocked && this.smoothFoot && hasSprite) {
      this.shoeObject.style.display = 'block';
      this.shoeObject.classList.remove('manual-mode');
      this.setFootGuideVisible(false);
      const tf = { ...this.smoothFoot };
      tf.shoeW *= this.manualScale;
      tf.shoeH = tf.shoeW / this.spriteAspect();
      tf.angle += this.manualAngle;
      this.applyFootToShoe(tf);
      if (this.shouldRunComposite()) this.updateFootComposite(tf, this.lastLandmarks);
      const lockLabel = this.trackMode === 'mask'
        ? 'Mask track lock'
        : (this.trackMode === 'closeup-pose'
          ? 'Close-up pose lock'
          : 'Pose lock + PBR composite');
      const coastSuffix = this.lostTrackFrames > 0 ? ` · coast×${this.lostTrackFrames}` : '';
      this.setArStatus(this.qualityStatus(lockLabel + coastSuffix));
    } else if (closeupLocked && this.manualPlacement && hasSprite) {
      this.shoeObject.style.display = 'block';
      this.shoeObject.classList.remove('manual-mode');
      this.setFootGuideVisible(false);
      if (!this.isDragging) this.closeupTrackStep();
      this.manualPlacement.shoeW = this.baseShoeW() * this.manualScale * (this.manualPlacement.trackScale || 1);
      this.manualPlacement.shoeH = this.manualPlacement.shoeW / this.spriteAspect();
      this.manualPlacement.angle = this.manualAngle + (this.manualPlacement.trackAngle || 0);
      this.applyFootToShoe(this.manualPlacement);
      if (this.shouldRunComposite()) this.updateFootComposite(this.manualPlacement, this.lastLandmarks);
      this.setArStatus(this.qualityStatus('Close-up lock + composite'));
    } else if (this.userPlaced && (this.manualPlacement || this.isDragging) && hasSprite) {
      this.shoeObject.style.display = 'block';
      this.shoeObject.classList.add('manual-mode');
      this.setFootGuideVisible(false);
      this.trackMode = 'recovery';
      this.applyFootToShoe(this.manualPlacement);
      this.clearCompositeLayers();
      this.qualityMetrics.compositeActive = false;
      this.setArStatus(this.closeupAssistUsed && !this.regionActive
        ? 'Placed — adjust rotate/size · drag to refine · step back for auto lock'
        : (this.bodyDetected
          ? 'Recovery mode — drag onto foot to reacquire (target ≤500ms).'
          : 'Recovery mode — show lower leg for pose lock, or drag onto foot.'));
    } else {
      if (this.shoeObject) this.shoeObject.style.display = 'none';
      this.clearCompositeLayers();
      this.qualityMetrics.compositeActive = false;
      this.setFootGuideVisible(true);
      if (this.manualAssistReady) {
        this.setFootGuideTappable(true);
        this.setArStatus('Foot close-up — tap guide to place shoe once, or step back for shin');
      } else {
        this.setFootGuideTappable(false);
        const assistHint = this.footOnlyRejectStreak >= AR_MASK.MIN_REJECT_STREAK
          ? 'Foot close-up — trying mask track, or step back for shin…'
          : 'Point camera at foot + lower leg for auto pose lock…';
        this.setArStatus(assistHint);
      }
    }

    // Last thing drawn each frame so neither the composite (which clears the
    // canvas mid-frame) nor the unlocked-state clear can wipe it.
    this.drawTrackingDebug();

    this.noteTrackingEdge(trackingNow, now);
  }

  updateQualityMetrics(now = performance.now()) {
    this.frameTimes.push(now);
    if (this.frameTimes.length > AR_QUALITY.FPS_SAMPLE) this.frameTimes.shift();
    const fps = arComputeFps(this.frameTimes);
    const jitterPx = arComputeJitterPx(this.jitterPoints);
    this.qualityMetrics.fps = fps;
    this.qualityMetrics.detectHz = this.detectHz();
    this.qualityMetrics.jitterPx = jitterPx;
    this.qualityMetrics.glbActive = !!this.arModelReady;
    this.qualityMetrics.compositeActive =
      (this.trackMode === 'pose' || this.trackMode === 'closeup-pose'
        || this.trackMode === 'mask' || this.trackMode === 'closeup');
    this.qualityMetrics.passed = arQualityPassed(this.qualityMetrics);
    this.qualityMetrics.mode = this.perfMode ? 'perf' : 'quality';

    // Adaptive gate: drop into perf mode under 24 FPS, tighten filters if jittery.
    if (fps > 0 && fps < AR_QUALITY.MIN_FPS) this.perfMode = true;
    else if (fps >= AR_QUALITY.MIN_FPS + 4) this.perfMode = false;

    if (jitterPx > AR_QUALITY.MAX_JITTER_PX) {
      Object.values(this.footFilters).forEach((f) => {
        f.minCutoff = Math.min(3.2, (f.minCutoff || 1.4) * 1.02);
      });
    } else if (jitterPx < AR_QUALITY.MAX_JITTER_PX * 0.6) {
      this.footFilters.x.minCutoff = 1.4;
      this.footFilters.y.minCutoff = 1.4;
      this.footFilters.w.minCutoff = 0.8;
      this.footFilters.h.minCutoff = 0.8;
      this.footFilters.pitch.minCutoff = 0.8;
      this.footFilters.roll.minCutoff = 0.8;
      // Angle filter was ratcheted with the rest but never restored — rotation
      // stayed over-smoothed after a jitter spike until the try-on was reopened.
      this.footFilters.angle.minCutoff = AR_QUALITY.FOLLOW_ANGLE_MIN_CUTOFF;
    }
  }

  noteTrackingEdge(trackingNow, now) {
    if (this.wasTracking && !trackingNow) {
      this.lostAt = now;
    } else if (!this.wasTracking && trackingNow && this.lostAt != null) {
      this.qualityMetrics.lastReacquireMs = now - this.lostAt;
      this.lostAt = null;
    }
    this.wasTracking = trackingNow;
  }

  shouldRunComposite() {
    if (this.perfMode) {
      this.compositeFrameSkip = (this.compositeFrameSkip + 1) % 2;
      return this.compositeFrameSkip === 0;
    }
    return true;
  }

  qualityStatus(prefix) {
    const m = this.qualityMetrics;
    const gate = m.passed ? 'PASS' : 'WATCH';
    const fps = m.fps ? m.fps.toFixed(0) : '—';
    const jit = m.jitterPx != null ? m.jitterPx.toFixed(1) : '—';
    const reac = m.lastReacquireMs != null ? `${Math.round(m.lastReacquireMs)}ms` : '—';
    // Detect Hz is reported separately from render FPS so a frozen overlay can
    // be told apart from a slow one: a live render with 0 Hz detect means the
    // shoe is being redrawn from a stale pose, not tracking.
    const hz = m.detectHz ? m.detectHz.toFixed(0) : '0';
    const detect = this.detectErrorStreak > 0 ? `detect ERR` : `${hz} Hz track`;
    return `${prefix} · ${gate} · ${fps} FPS · ${detect} · ${jit}px jitter · reacquire ${reac}${this.perfMode ? ' · perf mode' : ''}`;
  }

  recordJitterSample(foot) {
    if (!foot) return;
    this.jitterPoints.push({ x: foot.x, y: foot.y });
    if (this.jitterPoints.length > AR_QUALITY.JITTER_SAMPLE) this.jitterPoints.shift();
  }

  // Prefers requestVideoFrameCallback: it fires exactly once per decoded camera
  // frame, which is the only reliable "there is new pixel data" signal. The old
  // `video.currentTime !== lastVideoDetectTime` gate looked equivalent but is
  // not — on several webcams (and after the facingMode fallback path)
  // currentTime for a MediaStream advances coarsely or stalls while frames keep
  // arriving, so detection stopped while the last smoothFoot kept being
  // re-applied every rAF: the shoe stayed on screen frozen in place.
  startFrameDetectPump() {
    if (!this.video || typeof this.video.requestVideoFrameCallback !== 'function') return false;
    const token = ++this.detectPumpToken;
    const onFrame = () => {
      if (token !== this.detectPumpToken) return;
      if (!this.modal?.classList.contains('show')) return;
      // Re-assert on every frame so that if the watchdog demoted the pump
      // during a stall, a recovered pump re-suppresses the rAF fallback
      // instead of both paths detecting in parallel.
      this.detectPumpActive = true;
      this.runPoseDetect(true);
      try {
        this.video.requestVideoFrameCallback(onFrame);
      } catch (_) {
        this.detectPumpActive = false;
      }
    };
    try {
      this.video.requestVideoFrameCallback(onFrame);
      this.detectPumpActive = true;
      // Start the stall clock now. Without this, lastDetectAt is still 0 on the
      // first rAF tick, the watchdog reads it as a 220ms+ stall and demotes a
      // pump that simply had not fired its first frame yet.
      this.lastDetectAt = performance.now();
      return true;
    } catch (_) {
      this.detectPumpActive = false;
      return false;
    }
  }

  stopFrameDetectPump() {
    this.detectPumpToken++;
    this.detectPumpActive = false;
  }

  // `fromFrameCallback` marks a call that is already known to carry a fresh
  // frame. rAF-driven calls (the fallback path, and the stall watchdog) instead
  // throttle on elapsed time so a stalled currentTime can never wedge tracking.
  runPoseDetect(fromFrameCallback = false) {
    if (this.poseBusy || !this.isCameraOn || !this.video || this.video.readyState < 2) return;
    if (!this.poseLandmarker) return;
    const now = performance.now();
    if (!fromFrameCallback) {
      // Skip the rAF path entirely while the frame pump is healthy, except when
      // it has gone quiet — then this becomes the recovery path.
      const pumpStalled = now - this.lastDetectAt > AR_QUALITY.DETECT_STALL_MS;
      if (this.detectPumpActive && !pumpStalled) return;
      if (now - this.lastDetectAt < AR_QUALITY.DETECT_MIN_INTERVAL_MS) return;
      if (pumpStalled && this.detectPumpActive) {
        // The frame callback died (tab throttling, track replaced). Fall back to
        // rAF-driven detection instead of freezing.
        this.detectPumpActive = false;
      }
    }
    this.poseBusy = true;
    this.lastDetectAt = now;
    this.lastVideoDetectTime = this.video.currentTime;
    // MediaPipe rejects a timestamp that is not strictly greater than the
    // previous one and then keeps erroring, so a single duplicate/backwards
    // value would silently kill tracking for the rest of the session.
    const ts = Math.max(now, this.lastDetectTs + 1);
    this.lastDetectTs = ts;
    try {
      const result = this.poseLandmarker.detectForVideo(this.video, ts);
      this.detectErrorStreak = 0;
      this.detectTimes.push(now);
      if (this.detectTimes.length > AR_QUALITY.FPS_SAMPLE) this.detectTimes.shift();
      this.onPoseLandmarkerResult(result);
    } catch (err) {
      // Previously swallowed outright, which hid a permanently broken graph
      // behind a shoe that simply stopped moving.
      this.detectErrorStreak++;
      if (this.detectErrorStreak === 1 || this.detectErrorStreak % 60 === 0) {
        console.warn('[AR] pose detect failed', err);
      }
      this.lastDetectError = err?.message || String(err);
    } finally {
      this.poseBusy = false;
    }
  }

  detectHz() {
    return arComputeFps(this.detectTimes);
  }

  // Manual / template recovery only — pose/mask/closeup-pose size from footPx.
  baseShoeW() {
    const { w } = this.getOverlaySize();
    return Math.min(Math.max(w * 0.5, 220), 440);
  }

  // Aspect ratio (w/h) of the actual shoe sprite so the placement box matches
  // it and the image fills the box instead of being letterboxed small.
  spriteAspect() {
    if (this.show3DPreview && this.arModelReady && this.arMetadata) {
      return this.arMetadata.lengthMm / Math.max(this.arMetadata.heightMm * 1.15, 1);
    }
    const c = this.shoeCanvas;
    if (c && c.width && c.height) return c.width / c.height;
    const img = this.shoeImg;
    if (img && img.naturalWidth && img.naturalHeight) return img.naturalWidth / img.naturalHeight;
    return 1.4;
  }

  buildManualPlacement(x, y, extras = null) {
    const assistBaseW = extras?._assistBaseW;
    const shoeW = assistBaseW != null
      ? assistBaseW * this.manualScale
      : this.baseShoeW() * this.manualScale;
    const base = {
      x,
      y,
      shoeW,
      shoeH: shoeW / this.spriteAspect(),
      angle: this.manualAngle,
      tracked: false
    };
    // Preserve assist/drag metadata (heel anchor, side, template track offsets)
    // so rotate/size refresh does not jump the shoe from heel→center.
    if (extras) {
      if (extras.tracked != null) base.tracked = extras.tracked;
      if (extras.heelFrac != null) base.heelFrac = extras.heelFrac;
      if (extras.soleFrac != null) base.soleFrac = extras.soleFrac;
      if (extras.side) base.side = extras.side;
      if (extras.trackScale != null) base.trackScale = extras.trackScale;
      if (extras.trackAngle != null) base.trackAngle = extras.trackAngle;
      if (assistBaseW != null) base._assistBaseW = assistBaseW;
    }
    return base;
  }

  refreshManualPlacement() {
    if (!this.userPlaced && this.trackMode !== 'pose' && this.trackMode !== 'closeup-pose'
      && this.trackMode !== 'mask' && this.trackMode !== 'closeup') {
      if (this.shoeObject) this.shoeObject.style.display = 'none';
      return;
    }
    const { w, h } = this.getOverlaySize();
    const prev = this.manualPlacement;
    const x = prev ? prev.x : w / 2;
    const y = prev ? prev.y : h * 0.62;
    this.manualPlacement = this.buildManualPlacement(x, y, prev);
    if (this.shoeObject) {
      this.shoeObject.style.display = 'block';
      this.shoeObject.classList.add('manual-mode');
    }
    this.applyFootToShoe(this.manualPlacement);
  }

  adjustScale(factor) {
    this.manualScale = Math.min(Math.max(this.manualScale * factor, 0.4), 3.5);
    // Pose lock applies manualScale in the render loop; only refresh overlay box otherwise.
    if (this.trackMode === 'closeup' || this.userPlaced) this.refreshManualPlacement();
  }

  adjustAngle(deltaDeg) {
    this.manualAngle = ((this.manualAngle + deltaDeg + 180) % 360) - 180;
    if (this.trackMode === 'closeup' || this.userPlaced) this.refreshManualPlacement();
  }

  setupManualDrag() {
    if (!this.overlayRoot) return;

    const onPointerDown = (e) => {
      // Pose lock owns the shoe; only allow drag in recovery/close-up modes.
      if (arLandmarkFollowActive(this.trackMode, this.smoothFoot, this.lostTrackFrames)) return;
      const rect = this.overlayRoot.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      this.isDragging = true;
      this.userPlaced = true;
      this.regionActive = false;
      this.originalTemplate = null;
      this.template = null;
      this.trackMode = 'recovery';
      this.manualPlacement = this.buildManualPlacement(x, y);
      this.manualPlacement.trackScale = 1;
      this.manualPlacement.trackAngle = 0;
      if (this.shoeObject) {
        this.shoeObject.style.display = 'block';
        this.shoeObject.classList.add('manual-mode');
      }
      this.setFootGuideVisible(false);
      this.overlayRoot.setPointerCapture(e.pointerId);
      e.preventDefault();
    };

    const onPointerMove = (e) => {
      if (!this.isDragging || !this.manualPlacement) return;
      const rect = this.overlayRoot.getBoundingClientRect();
      this.manualPlacement.x = e.clientX - rect.left;
      this.manualPlacement.y = e.clientY - rect.top;
      this.applyFootToShoe(this.manualPlacement);
    };

    const onPointerUp = (e) => {
      if (!this.isDragging) return;
      this.isDragging = false;
      try { this.overlayRoot.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      this.captureCloseupTemplate();
    };

    const onWheel = (e) => {
      e.preventDefault();
      this.adjustScale(e.deltaY < 0 ? 1.08 : 0.93);
    };

    this.overlayRoot.style.pointerEvents = 'auto';
    this.overlayRoot.style.touchAction = 'none';
    this.overlayRoot.addEventListener('pointerdown', onPointerDown);
    this.overlayRoot.addEventListener('pointermove', onPointerMove);
    this.overlayRoot.addEventListener('pointerup', onPointerUp);
    this.overlayRoot.addEventListener('pointercancel', onPointerUp);
    this.overlayRoot.addEventListener('wheel', onWheel, { passive: false });
  }

  onPoseLandmarkerResult(result) {
    const landmarks = result?.landmarks?.[0] || null;
    const world = result?.worldLandmarks?.[0] || null;
    this.lastLandmarks = landmarks;
    this.lastWorldLandmarks = world;
    this.bodyDetected = !!landmarks;
    // Otherwise the debug overlay keeps showing the last pose after the model
    // stops returning one, which reads as a lock that is still alive.
    if (!landmarks) this.poseDebug = null;
    this.captureSegmentationMask(result);

    if (this.ctx && this.canvas) {
      // Erase/pose drawing is owned by updateFootComposite during lock.
      // When unlocked, clear so stale erase patches do not linger.
      if (this.trackMode !== 'pose' && this.trackMode !== 'closeup-pose'
        && this.trackMode !== 'mask' && this.trackMode !== 'closeup') {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        if ((this.showPose) && landmarks) this.drawPose(landmarks);
      }
    }
    if (this.currentShoe) this.updateFootTracking(landmarks, world);
  }

  // Back-compat alias if anything still calls the old callback name.
  onPoseResults(results) {
    this.onPoseLandmarkerResult({
      landmarks: results.poseLandmarks ? [results.poseLandmarks] : [],
      worldLandmarks: results.poseWorldLandmarks ? [results.poseWorldLandmarks] : []
    });
  }

  getOverlaySize() {
    const box = this.video?.parentElement;
    const w = box?.clientWidth || this.overlayRoot?.clientWidth || 640;
    const h = box?.clientHeight || this.overlayRoot?.clientHeight || 480;
    return { w, h };
  }

  // --- Phase 3: foot erase + ankle occlusion compositing ---

  clearCompositeLayers() {
    if (this.ctx && this.canvas) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    if (this.occlusionCtx && this.occlusionCanvas) {
      this.occlusionCtx.clearRect(0, 0, this.occlusionCanvas.width, this.occlusionCanvas.height);
    }
  }

  captureSegmentationMask(result) {
    const mask = result?.segmentationMasks?.[0];
    if (!mask) {
      this.lastSegMask = null;
      return;
    }
    try {
      const w = mask.width;
      const h = mask.height;
      let data = null;
      if (typeof mask.getAsFloat32Array === 'function') {
        data = new Float32Array(mask.getAsFloat32Array());
      } else if (typeof mask.getAsUint8Array === 'function') {
        const u8 = mask.getAsUint8Array();
        data = new Float32Array(u8.length);
        for (let i = 0; i < u8.length; i++) data[i] = u8[i] / 255;
      }
      this.lastSegMask = data ? { w, h, data } : null;
    } catch (_) {
      this.lastSegMask = null;
    }
  }

  drawMirroredVideo(ctx, w, h) {
    if (!this.video || this.video.readyState < 2) return;
    const map = getVideoCoverMapping(this.video, w, h);
    ctx.save();
    if (this.isMirrored) {
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(this.video, map.offsetX, map.offsetY, map.dispW, map.dispH);
    ctx.restore();
  }

  buildFootErasePath(ctx, foot, landmarks) {
    const { w, h } = this.getOverlaySize();
    const map = getVideoCoverMapping(this.video, w, h);
    const side = foot.side || this.shoeOnFoot;
    const isLeft = side === 'left';
    const ai = isLeft ? this.landmarks.LEFT_ANKLE : this.landmarks.RIGHT_ANKLE;
    const hi = isLeft ? this.landmarks.LEFT_HEEL : this.landmarks.RIGHT_HEEL;
    const fi = isLeft ? this.landmarks.LEFT_FOOT_INDEX : this.landmarks.RIGHT_FOOT_INDEX;

    // Only erase with a tight heel→toe capsule on the LOCKED side.
    // Ellipse fallback created the huge blur blotch over the real foot.
    if (!landmarks || !landmarkConfident(landmarks[hi], 0.3) || !landmarkConfident(landmarks[fi], 0.3)) {
      return false;
    }
    const heel = landmarkToContainer(landmarks[hi], map, w, this.isMirrored);
    const toe = landmarkToContainer(landmarks[fi], map, w, this.isMirrored);
    const ankle = landmarkConfident(landmarks[ai], 0.25)
      ? landmarkToContainer(landmarks[ai], map, w, this.isMirrored)
      : { x: (heel.x + toe.x) / 2, y: Math.min(heel.y, toe.y) - foot.shoeH * 0.08 };
    const dx = toe.x - heel.x;
    const dy = toe.y - heel.y;
    const len = Math.hypot(dx, dy) || 1;
    const halfW = Math.min(foot.shoeW * 0.22, len * 0.28) * AR_QUALITY.ERASE_PAD;
    const px = (-dy / len) * halfW;
    const py = (dx / len) * halfW;
    const back = 0.12;
    const forward = 0.14;
    const hx = heel.x - dx * back;
    const hy = heel.y - dy * back;
    const tx = toe.x + dx * forward;
    const ty = toe.y + dy * forward;
    ctx.beginPath();
    ctx.moveTo(hx + px, hy + py);
    ctx.lineTo(ankle.x + px * 1.05, ankle.y + py * 1.05);
    ctx.lineTo(tx + px * 0.8, ty + py * 0.8);
    ctx.lineTo(tx - px * 0.8, ty - py * 0.8);
    ctx.lineTo(ankle.x - px * 1.05, ankle.y - py * 1.05);
    ctx.lineTo(hx - px, hy - py);
    ctx.closePath();
    return true;
  }

  buildAnkleOcclusionPath(ctx, foot, landmarks) {
    const { w, h } = this.getOverlaySize();
    const map = getVideoCoverMapping(this.video, w, h);
    const side = foot.side || this.shoeOnFoot;
    const isLeft = side === 'left';
    const ki = isLeft ? this.landmarks.LEFT_KNEE : this.landmarks.RIGHT_KNEE;
    const ai = isLeft ? this.landmarks.LEFT_ANKLE : this.landmarks.RIGHT_ANKLE;

    if (landmarks && landmarkConfident(landmarks[ai], 0.3)) {
      const ankle = landmarkToContainer(landmarks[ai], map, w, this.isMirrored);
      const knee = landmarkConfident(landmarks[ki], 0.25)
        ? landmarkToContainer(landmarks[ki], map, w, this.isMirrored)
        : { x: ankle.x, y: ankle.y - foot.shoeH * 0.9 };
      const t = 0.35;
      const midX = ankle.x + (knee.x - ankle.x) * t;
      const midY = ankle.y + (knee.y - ankle.y) * t;
      const width = foot.shoeW * 0.28;
      ctx.beginPath();
      ctx.moveTo(ankle.x - width, ankle.y - foot.shoeH * 0.02);
      ctx.quadraticCurveTo(midX - width * 0.85, midY, midX - width * 0.55, midY - foot.shoeH * 0.1);
      ctx.lineTo(midX + width * 0.55, midY - foot.shoeH * 0.1);
      ctx.quadraticCurveTo(midX + width * 0.85, midY, ankle.x + width, ankle.y - foot.shoeH * 0.02);
      ctx.closePath();
      return true;
    }
    return false;
  }

  applySegMaskToContext(ctx, w, h, threshold = 0.45) {
    if (!this.lastSegMask) return;
    try {
      const { w: mw, h: mh, data } = this.lastSegMask;
      const img = ctx.getImageData(0, 0, w, h);
      const px = img.data;
      for (let y = 0; y < h; y++) {
        const my = Math.min(mh - 1, Math.floor((y / h) * mh));
        for (let x = 0; x < w; x++) {
          const srcX = this.isMirrored ? (w - 1 - x) : x;
          const mx = Math.min(mw - 1, Math.floor((srcX / w) * mw));
          if (data[my * mw + mx] < threshold) px[(y * w + x) * 4 + 3] = 0;
        }
      }
      ctx.putImageData(img, 0, 0);
    } catch (_) {
      /* keep unmasked occlusion if pixel read fails */
    }
  }

  updateFootComposite(foot, landmarks) {
    if (!this.compositeEnabled || !foot || !this.ctx || !this.canvas) return;
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (!w || !h) return;

    // Always clear previous erase — stale blur layers made the shoe look smeared.
    this.ctx.clearRect(0, 0, w, h);
    if (this.occlusionCtx && this.occlusionCanvas) {
      this.occlusionCtx.clearRect(0, 0, this.occlusionCanvas.width, this.occlusionCanvas.height);
    }

    if (this.showPose && landmarks) this.drawPose(landmarks);

    // Foot-erase (blur inpaint) is OFF by default — it was the "fully blur shoe" bug.
    if (!this.footEraseEnabled) return;

    if ((foot.confidence || 0) < 0.7) return;

    this._maskCanvas.width = w;
    this._maskCanvas.height = h;
    const mctx = this._maskCtx;
    mctx.clearRect(0, 0, w, h);
    mctx.fillStyle = '#ffffff';
    if (!this.buildFootErasePath(mctx, foot, landmarks)) return;
    mctx.fill();

    const blurScale = 0.35;
    const bw = Math.max(64, Math.round(w * blurScale));
    const bh = Math.max(48, Math.round(h * blurScale));
    this._blurCanvas.width = bw;
    this._blurCanvas.height = bh;
    this._blurCtx.filter = 'blur(10px)';
    this.drawMirroredVideo(this._blurCtx, bw, bh);
    this._blurCtx.filter = 'none';

    this.ctx.drawImage(this._blurCanvas, 0, 0, w, h);
    this.ctx.globalCompositeOperation = 'destination-in';
    this.ctx.filter = 'blur(2px)';
    this.ctx.drawImage(this._maskCanvas, 0, 0);
    this.ctx.filter = 'none';
    this.ctx.globalCompositeOperation = 'source-over';

    if (this.showPose && landmarks) this.drawPose(landmarks);

    if (!this.occlusionCtx || !this.occlusionCanvas) return;
    const octx = this.occlusionCtx;
    octx.clearRect(0, 0, w, h);

    mctx.clearRect(0, 0, w, h);
    mctx.fillStyle = '#ffffff';
    if (!this.buildAnkleOcclusionPath(mctx, foot, landmarks)) return;
    mctx.fill();

    octx.save();
    this.buildAnkleOcclusionPath(octx, foot, landmarks);
    octx.clip();
    this.drawMirroredVideo(octx, w, h);
    octx.restore();

    if (this.lastSegMask && !this.perfMode) this.applySegMaskToContext(octx, w, h, 0.40);

    octx.globalCompositeOperation = 'destination-in';
    octx.filter = 'blur(1.8px)';
    octx.drawImage(this._maskCanvas, 0, 0);
    octx.filter = 'none';
    octx.globalCompositeOperation = 'source-over';
  }

  // --- Phase 2 close-up similarity tracker (dx, dy, scale, rotation) ---

  grabGray() {
    if (!this.video || this.video.readyState < 2) return null;
    const map = getVideoCoverMapping(this.video, this.trackW, this.trackH);
    this.trackCtx.save();
    this.trackCtx.clearRect(0, 0, this.trackW, this.trackH);
    if (this.isMirrored) {
      this.trackCtx.translate(this.trackW, 0);
      this.trackCtx.scale(-1, 1);
    }
    this.trackCtx.drawImage(this.video, map.offsetX, map.offsetY, map.dispW, map.dispH);
    this.trackCtx.restore();
    const px = this.trackCtx.getImageData(0, 0, this.trackW, this.trackH).data;
    const gray = new Uint8ClampedArray(this.trackW * this.trackH);
    for (let i = 0, j = 0; i < px.length; i += 4, j++) {
      gray[j] = px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;
    }
    return gray;
  }

  samplePatch(gray, cx, cy, tw, th, angleDeg = 0, scale = 1) {
    const data = new Uint8ClampedArray(tw * th);
    const rad = angleDeg * Math.PI / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const halfW = tw / 2;
    const halfH = th / 2;
    for (let y = 0; y < th; y++) {
      for (let x = 0; x < tw; x++) {
        const lx = (x - halfW) * scale;
        const ly = (y - halfH) * scale;
        const gx = Math.round(cx + lx * cos - ly * sin);
        const gy = Math.round(cy + lx * sin + ly * cos);
        if (gx < 0 || gy < 0 || gx >= this.trackW || gy >= this.trackH) {
          data[y * tw + x] = 0;
    } else {
          data[y * tw + x] = gray[gy * this.trackW + gx];
        }
      }
    }
    return data;
  }

  patchSad(a, b) {
    let sad = 0;
    const step = 2;
    let samples = 0;
    for (let i = 0; i < a.length; i += step) {
      sad += Math.abs(a[i] - b[i]);
      samples++;
    }
    return { sad, avg: sad / Math.max(samples, 1), samples };
  }

  captureCloseupTemplate() {
    if (!this.manualPlacement) return;
    const gray = this.grabGray();
    if (!gray) return;
    const { w: cw, h: ch } = this.getOverlaySize();
    const sx = this.trackW / cw;
    const sy = this.trackH / ch;
    const cx = Math.round(this.manualPlacement.x * sx);
    const cy = Math.round((this.manualPlacement.y + this.manualPlacement.shoeH * 0.08) * sy);
    const tw = 36;
    const th = 28;
    const data = this.samplePatch(gray, cx, cy, tw, th, 0, 1);
    // anchorCx/anchorCy are never mutated by tracking — they mark the point
    // the user actually dropped the shoe on, so drift can be measured against
    // ground truth instead of against the (possibly already-drifted) live cx/cy.
    this.template = { data, tw, th, cx, cy, angle: 0, scale: 1, anchorCx: cx, anchorCy: cy };
    this.originalTemplate = { data: data.slice(0), tw, th };
    this.manualPlacement.trackScale = 1;
    this.manualPlacement.trackAngle = 0;
    this.regionActive = true;
    this.closeupLostFrames = 0;
    this.trackMode = 'closeup';
    this.lastTrackAt = Date.now();
    // Fresh lock — reset so smoothing doesn't drag in lag/history from
    // wherever the shoe was previously tracking before this drag.
    Object.values(this.closeupFilters).forEach(f => f.reset());
  }

  // Legacy name used by older call sites — route to Phase 2 close-up capture.
  captureTemplate() {
    this.captureCloseupTemplate();
  }

  closeupTrackStep() {
    if (!this.template || !this.manualPlacement || !this.originalTemplate) return;
    const gray = this.grabGray();
    if (!gray) return;

    const { data, tw, th, cx, cy, angle, scale } = this.template;

    // Hierarchical search keeps this under budget on the main thread:
    // 1) translation only, 2) refine angle/scale around the best location.
    let best = Infinity;
    let bestDx = 0;
    let bestDy = 0;
    let bestAngle = angle;
    let bestScale = scale;
    const searchR = this.perfMode ? 6 : 10;
    const candidates = [];

    for (let dy = -searchR; dy <= searchR; dy += 2) {
      for (let dx = -searchR; dx <= searchR; dx += 2) {
        const candidate = this.samplePatch(gray, cx + dx, cy + dy, tw, th, angle, scale);
        const { avg } = this.patchSad(data, candidate);
        candidates.push({ dx, dy, avg });
        if (avg < best) {
          best = avg;
          bestDx = dx;
          bestDy = dy;
        }
      }
    }

    // Ambiguity guard: on a repetitive surface (plaid, tile) several distinct
    // locations can score nearly as well as the true best one. If the closest
    // competitor at least ~6px away is almost as good a match, the "best"
    // pick is not trustworthy this frame — skip the update instead of risking
    // a hop onto the wrong repeat of the pattern.
    let secondBest = Infinity;
    for (const c of candidates) {
      if (Math.hypot(c.dx - bestDx, c.dy - bestDy) < 6) continue;
      if (c.avg < secondBest) secondBest = c.avg;
    }
    if (secondBest < Infinity && best > 0 && secondBest / best < 1.2) {
      this.closeupLostFrames++;
      if (this.closeupLostFrames > 18) {
        this.regionActive = false;
        this.trackMode = 'recovery';
      }
      return;
    }

    for (const a of [-10, -5, 0, 5, 10]) {
      for (const s of [0.92, 1.0, 1.08]) {
        const candidate = this.samplePatch(
          gray, cx + bestDx, cy + bestDy, tw, th, angle + a, scale * s
        );
        const { avg } = this.patchSad(data, candidate);
        if (avg < best) {
          best = avg;
          bestAngle = angle + a;
          bestScale = scale * s;
        }
      }
    }

    if (best > 32) {
      this.closeupLostFrames++;
      if (this.closeupLostFrames > 18) {
        this.regionActive = false;
        this.trackMode = 'recovery';
      }
      return;
    }

    const drifted = this.samplePatch(gray, cx + bestDx, cy + bestDy, tw, th, bestAngle, bestScale);
    const vsOriginal = this.patchSad(this.originalTemplate.data, drifted).avg;
    if (vsOriginal > 48) {
      this.closeupLostFrames++;
      if (this.closeupLostFrames > 12) {
        this.regionActive = false;
        this.trackMode = 'recovery';
      }
      return;
    }

    // Leash: reject any candidate that has wandered too far from where the
    // user actually dropped the shoe. A real foot doesn't teleport across the
    // frame in a handful of frames — a candidate this far out means the
    // tracker latched onto a different, similar-looking patch of background
    // rather than following the foot (the plaid/pillow drift bug).
    const candCx = cx + bestDx;
    const candCy = cy + bestDy;
    const driftFromAnchor = Math.hypot(candCx - this.template.anchorCx, candCy - this.template.anchorCy);
    if (driftFromAnchor > this.maxCloseupLeashPx) {
      this.closeupLostFrames++;
      if (this.closeupLostFrames > 12) {
        this.regionActive = false;
        this.trackMode = 'recovery';
      }
      return;
    }

    this.closeupLostFrames = 0;
    const { w: cw, h: ch } = this.getOverlaySize();
    const rawX = this.manualPlacement.x + bestDx * (cw / this.trackW);
    const rawY = this.manualPlacement.y + bestDy * (ch / this.trackH);
    const clampedScale = Math.min(Math.max(bestScale, 0.7), 1.45);
    const nowMs = performance.now();
    // Smooth only the RENDERED x/y/angle/scale — the coarse 2px-step search
    // grid otherwise makes real (correctly tracked) motion read as a slight
    // stepped jitter. The search anchor (template.cx/cy/angle/scale below)
    // stays on the raw values so tracking accuracy itself is unaffected.
    this.manualPlacement.x = Math.max(0, Math.min(cw, this.closeupFilters.x.filter(rawX, nowMs)));
    this.manualPlacement.y = Math.max(0, Math.min(ch, this.closeupFilters.y.filter(rawY, nowMs)));
    this.manualPlacement.trackAngle = smoothAngleDeg(this.manualPlacement.trackAngle || 0, bestAngle, 0.45);
    this.manualPlacement.trackScale = this.closeupFilters.scale.filter(clampedScale, nowMs);
    this.recordJitterSample(this.manualPlacement);

    this.template.cx = candCx;
    this.template.cy = candCy;
    this.template.angle = bestAngle;
    this.template.scale = bestScale;
    if (vsOriginal < 28) this.template.data = drifted;
    this.lastTrackAt = Date.now();
    this.trackMode = 'closeup';
  }

  // Compatibility shim for older loop references.
  regionTrackStep() {
    this.closeupTrackStep();
  }

  footPositionFromPose(landmarks, side, worldLandmarks = null) {
      const isLeft = side === 'left';
      const ki = isLeft ? this.landmarks.LEFT_KNEE : this.landmarks.RIGHT_KNEE;
      const ai = isLeft ? this.landmarks.LEFT_ANKLE : this.landmarks.RIGHT_ANKLE;
      const hi = isLeft ? this.landmarks.LEFT_HEEL : this.landmarks.RIGHT_HEEL;
      const fi = isLeft ? this.landmarks.LEFT_FOOT_INDEX : this.landmarks.RIGHT_FOOT_INDEX;

    const knee = landmarks[ki];
    const ankle = landmarks[ai];
    const heel = landmarks[hi];
    const toe = landmarks[fi];
    const worldHeel = worldLandmarks?.[hi] || null;
    const worldToe = worldLandmarks?.[fi] || null;
    const worldAnkle = worldLandmarks?.[ai] || null;

    const { w, h } = this.getOverlaySize();
    const map = getVideoCoverMapping(this.video, w, h);

    const heelOk = landmarkConfident(heel, 0.35);
    const toeOk = landmarkConfident(toe, 0.35);
    const ankleOk = landmarkConfident(ankle, 0.40);
    const kneeOk = landmarkConfident(knee, 0.45);

    if (!this.poseDebug) this.poseDebug = {};
    const dbg = {
      heel: scoreOf(heel), toe: scoreOf(toe),
      ankle: scoreOf(ankle), knee: scoreOf(knee),
      heelOk, toeOk, ankleOk, kneeOk,
      reject: null,
      footOnly: false,
      poseMode: null
    };
    this.poseDebug[side] = dbg;

    if (!heelOk || !toeOk) {
      dbg.reject = !heelOk && !toeOk ? 'heel+toe weak' : (!heelOk ? 'heel weak' : 'toe weak');
      return null;
    }
    if (!ankleOk) {
      dbg.reject = 'ankle weak';
      dbg.footOnly = true;
      return null;
    }

    const heelC = landmarkToContainer(heel, map, w, this.isMirrored);
    const toeC = landmarkToContainer(toe, map, w, this.isMirrored);
    const ankleC = landmarkToContainer(ankle, map, w, this.isMirrored);
    const kneeC = kneeOk ? landmarkToContainer(knee, map, w, this.isMirrored) : null;
    const angle = arFootAngleFromLandmarks(heel, toe, map, w, this.isMirrored);
    const footPx = Math.hypot(toeC.x - heelC.x, toeC.y - heelC.y);
    const shinPx = kneeC ? Math.hypot(ankleC.x - kneeC.x, ankleC.y - kneeC.y) : 0;
    const heelAnklePx = Math.hypot(heelC.x - ankleC.x, heelC.y - ankleC.y);

    dbg.heelC = heelC;
    dbg.toeC = toeC;
    dbg.ankleC = ankleC;
    dbg.kneeC = kneeC;
    dbg.footPx = footPx;
    dbg.shinPx = shinPx;
    dbg.angle = angle;

    const minFoot = w * AR_QUALITY.MIN_FOOT_PX_FRAC;
    const maxFoot = w * AR_QUALITY.MAX_FOOT_PX_FRAC;
    if (footPx < minFoot) {
      dbg.reject = `footPx too small (${footPx.toFixed(0)}<${minFoot.toFixed(0)})`;
      dbg.footOnly = true;
      dbg.clamped = 'min';
      return null;
    }
    if (footPx > maxFoot) {
      dbg.reject = `footPx too large (${footPx.toFixed(0)}>${maxFoot.toFixed(0)})`;
      return null;
    }
    if (heelAnklePx > Math.max(footPx * 0.85, w * 0.1)) {
      dbg.reject = 'heel far from ankle';
      dbg.footOnly = true;
      return null;
    }

    // Phase 1: split full pose (shin visible) vs close-up pose (large foot, no knee).
    const closeupPose = !kneeOk;
    dbg.poseMode = closeupPose ? 'closeup-pose' : 'pose';

    if (!closeupPose) {
      if (shinPx > 8) {
        const ratio = footPx / shinPx;
        dbg.footShinRatio = ratio;
        if (ratio < AR_QUALITY.MIN_FOOT_SHIN_RATIO || ratio > AR_QUALITY.MAX_FOOT_SHIN_RATIO) {
          dbg.reject = `foot/shin ratio ${ratio.toFixed(2)}`;
          dbg.footOnly = true;
          return null;
        }
      }
    }

    let pitch = 0;
    let roll = 0;
    if (worldHeel && worldToe && landmarkConfident(worldHeel, 0.3) && landmarkConfident(worldToe, 0.3)) {
      const dz = worldToe.z - worldHeel.z;
      const dy = worldToe.y - worldHeel.y;
      pitch = Math.max(-18, Math.min(18, Math.atan2(dz, Math.hypot(worldToe.x - worldHeel.x, dy) + 1e-4) * (180 / Math.PI)));
    } else if (typeof heel.z === 'number' && typeof toe.z === 'number') {
      pitch = Math.max(-14, Math.min(14, (toe.z - heel.z) * 35));
    }
    if (worldAnkle && worldHeel && landmarkConfident(worldAnkle, 0.3) && landmarkConfident(worldHeel, 0.3)) {
      roll = Math.max(-10, Math.min(10, (worldAnkle.x - worldHeel.x) * 40));
    }

    const maxShoeFrac = closeupPose
      ? AR_QUALITY.CLOSEUP_POSE_MAX_SHOE_W_FRAC
      : 0.55;
    const shoeW = closeupPose
      ? Math.min(footPx * 1.18, w * maxShoeFrac)
      : Math.min(Math.max(footPx * 1.18, w * 0.16), w * maxShoeFrac);
    const shoeH = shoeW / this.spriteAspect();
    const confidence = closeupPose
      ? Math.min(1, 0.52 + Math.min(0.35, footPx / (w * 0.45) * 0.35))
      : Math.min(1, (
        0.58 + Math.min(0.25, footPx / (w * 0.45) * 0.25) + Math.min(0.17, shinPx / (h * 0.35) * 0.17)
      ));

    dbg.shoeW = shoeW;
    dbg.confidence = confidence;
    dbg.clamped = footPx * 1.18 > w * maxShoeFrac ? 'max' : null;

    return {
      x: heelC.x,
      y: heelC.y,
      shoeW,
      shoeH,
      angle,
      pitch,
      roll,
      confidence,
      tracked: true,
      closeupPose,
      side: isLeft ? 'left' : 'right',
      heelFrac: 0.12,
      soleFrac: 0.90
    };
  }

  pickBestFoot(landmarks, worldLandmarks = null) {
    const scored = ['left', 'right'].map((side) => {
      const foot = this.footPositionFromPose(landmarks, side, worldLandmarks);
      return { side, confidence: foot?.confidence || 0 };
    }).sort((a, b) => b.confidence - a.confidence);

    const best = scored[0];
    if (!best || best.confidence < 0.55) return null;

    // Keep user's foot toggle only when it is nearly as confident as the best.
    const preferred = scored.find((s) => s.side === this.shoeOnFoot);
    if (preferred && preferred.confidence >= best.confidence - 0.08) {
      return preferred.side;
    }
    return best.side;
  }

  smoothFootPosition(foot) {
    if (!foot || (foot.confidence || 0) < 0.55) {
      this.lostTrackFrames++;
      // Coast ≤ COAST_FRAMES on brief dropout / weak confidence; hard-drop after.
      // LOST_FRAMES_BEFORE_DROP is kept equal to COAST_FRAMES so follow-active
      // and smoothFoot lifetime stay in sync (Phase 5).
      if (this.lostTrackFrames > AR_QUALITY.COAST_FRAMES) {
        this.smoothFoot = null;
        if (this.trackMode === 'pose' || this.trackMode === 'closeup-pose' || this.trackMode === 'mask') {
          this.trackMode = 'recovery';
        }
        Object.values(this.footFilters).forEach(f => f.reset());
        return null;
      }
      return this.smoothFoot || null;
    }

    this.lostTrackFrames = 0;
    const t = performance.now();
    const x = this.footFilters.x.filter(foot.x, t);
    const y = this.footFilters.y.filter(foot.y, t);
    const shoeW = this.footFilters.w.filter(foot.shoeW, t);
    const shoeH = this.footFilters.h.filter(foot.shoeH, t);
    const pitch = this.footFilters.pitch.filter(foot.pitch || 0, t);
    const roll = this.footFilters.roll.filter(foot.roll || 0, t);
    const angle = filterAngleOneEuro(this.footFilters.angle, foot.angle, t);
    this.smoothFoot = {
      x, y, shoeW, shoeH, angle, pitch, roll,
      confidence: foot.confidence,
      tracked: true,
      side: foot.side || this.shoeOnFoot,
      heelFrac: foot.heelFrac != null ? foot.heelFrac : 0.12,
      soleFrac: foot.soleFrac != null ? foot.soleFrac : 0.90,
      closeupPose: !!foot.closeupPose,
      maskTrack: !!foot.maskTrack
    };
    this.recordJitterSample(this.smoothFoot);
    return this.smoothFoot;
  }

  updateFootTracking(landmarks, worldLandmarks = null) {
    if (!this.shoeSpriteReady) return;
    if (!this.arModelReady && !this.shoeCanvas && !this.shoeImg) this.ensureShoeElement();

    let foot = null;
    if (landmarks) {
      const side = this.pickBestFoot(landmarks, worldLandmarks);
      if (side) {
        // Only touch the DOM when the side actually flips; this used to rewrite
        // innerHTML on every single detected frame.
        if (side !== this.shoeOnFoot && this.footToggle) {
          this.footToggle.innerHTML =
            `<span class="material-icons-round">swap_horiz</span> ${side === 'left' ? 'Left Foot' : 'Right Foot'}`;
        }
        this.shoeOnFoot = side;
        foot = this.footPositionFromPose(landmarks, side, worldLandmarks);
      }
    }

    // Count foot-only / geometric rejects so close-up assist can kick in.
    // Hard-drop coasting only for geometric foot-only fails — coasting a
    // hallucinated ankle lock is the "blinks in the wrong place" bug. Brief
    // weak visibility still uses normal coast so real foot+shin stays stable.
    const dbgL = this.poseDebug?.left;
    const dbgR = this.poseDebug?.right;
    const footOnlyReject = !!(dbgL?.footOnly || dbgR?.footOnly);
    if (!foot && footOnlyReject) {
      this.footOnlyRejectStreak++;
      this.smoothFoot = null;
      this.lostTrackFrames = AR_QUALITY.COAST_FRAMES + 1;
      if (this.trackMode === 'pose' || this.trackMode === 'closeup-pose' || this.trackMode === 'mask') {
        this.trackMode = 'none';
      }
      Object.values(this.footFilters).forEach(f => f.reset());
    } else if (foot) {
      this.footOnlyRejectStreak = 0;
    }

    // Phase 3/5: when pose rejects foot-only framing, follow the person mask blob.
    // In perf mode still run mask every other detect so the shoe keeps moving.
    if (!foot && this.footOnlyRejectStreak >= AR_MASK.MIN_REJECT_STREAK && this.lastSegMask) {
      const maskOk = !this.perfMode || (this._maskPerfSkip = (this._maskPerfSkip + 1) % 2) === 0;
      if (maskOk) foot = this.footPositionFromSegMask();
    }

    if (foot && !foot.maskTrack) this.maskDebug = null;

    const smoothed = this.smoothFootPosition(foot);
    if (smoothed) {
      // Fresh measurement only: coast frames must not clear recovery/template
      // state or treat assist absolute angle as a pose offset.
      if (foot) {
        this.lastTrackAt = Date.now();
        // manualAngle is a user offset on pose lock (`tf.angle += manualAngle`).
        // Assist stores absolute foot angle there for rotate UX — reset so a
        // later pose lock does not double-apply that absolute angle.
        this.manualAngle = 0;
        this.manualPlacement = null;
        this.regionActive = false;
        this.template = null;
        this.originalTemplate = null;
        this.closeupAssistUsed = false;
        this.manualAssistReady = false;
        this.setFootGuideTappable(false);
        if (foot.maskTrack) {
          this.trackMode = 'mask';
          if (foot.side && foot.side !== this.shoeOnFoot && this.footToggle) {
            this.footToggle.innerHTML =
              `<span class="material-icons-round">swap_horiz</span> ${foot.side === 'left' ? 'Left Foot' : 'Right Foot'}`;
          }
          if (foot.side) this.shoeOnFoot = foot.side;
        } else if (foot.closeupPose) this.trackMode = 'closeup-pose';
        else this.trackMode = 'pose';
        if (this.shoeObject) {
          this.shoeObject.style.display = 'block';
          this.shoeObject.classList.remove('manual-mode');
        }
      }
      return;
    }

    this.maybeOfferManualAssist();
  }

  // Phase 3: PCA on the pose segmentation mask when landmarks are unusable.
  footPositionFromSegMask() {
    if (!this.lastSegMask || !this.video) return null;
    const { w, h } = this.getOverlaySize();
    const raw = arFootFromSegMask(this.lastSegMask, w, h, this.isMirrored);
    if (!raw) {
      this.maskDebug = { reject: 'mask blob failed gate' };
      return null;
    }
    this.maskDebug = raw.debug;
    return {
      x: raw.x,
      y: raw.y,
      shoeW: raw.shoeW,
      shoeH: raw.shoeW / this.spriteAspect(),
      angle: raw.angle,
      pitch: 0,
      roll: 0,
      confidence: raw.confidence,
      tracked: true,
      maskTrack: true,
      side: raw.side || this.shoeOnFoot,
      heelFrac: 0.12,
      soleFrac: 0.90
    };
  }

  // Phase 2: heel/toe hint for assist seeding — only when span is plausibly
  // large (real foot), never from tiny hallucinated segments.
  getLandmarkFootHint(side) {
    const landmarks = this.lastLandmarks;
    if (!landmarks || !this.video) return null;
    const isLeft = side === 'left';
    const hi = isLeft ? this.landmarks.LEFT_HEEL : this.landmarks.RIGHT_HEEL;
    const fi = isLeft ? this.landmarks.LEFT_FOOT_INDEX : this.landmarks.RIGHT_FOOT_INDEX;
    const heel = landmarks[hi];
    const toe = landmarks[fi];
    if (!landmarkConfident(heel, 0.35) || !landmarkConfident(toe, 0.35)) return null;

    const { w, h } = this.getOverlaySize();
    const map = getVideoCoverMapping(this.video, w, h);
    const heelC = landmarkToContainer(heel, map, w, this.isMirrored);
    const toeC = landmarkToContainer(toe, map, w, this.isMirrored);
    const footPx = Math.hypot(toeC.x - heelC.x, toeC.y - heelC.y);
    if (!arFootPxPlausible(footPx, w)) return null;

    return {
      x: heelC.x,
      y: heelC.y,
      angle: arFootAngleFromLandmarks(heel, toe, map, w, this.isMirrored),
      footPx,
      side: isLeft ? 'left' : 'right'
    };
  }

  // Phase 4: foot-only framing — show tappable guide only; never auto-show shoe
  // or start template tracking until the user taps (or drags in recovery).
  maybeOfferManualAssist() {
    if (this.manualAssistReady || this.userPlaced || this.isDragging) return;
    if (this.trackMode === 'pose' || this.trackMode === 'closeup-pose'
      || this.trackMode === 'mask' || this.trackMode === 'closeup') return;
    if (!this.shoeSpriteReady || !(this.arModelReady || this.shoeCanvas || this.shoeImg)) return;
    if (!this.openedAt || Date.now() - this.openedAt < AR_QUALITY.CLOSEUP_ASSIST_MS) return;
    if (this.footOnlyRejectStreak < AR_QUALITY.CLOSEUP_ASSIST_REJECT_STREAK) return;

    this.manualAssistReady = true;
    this.setFootGuideVisible(true);
    this.setFootGuideTappable(true);
    this.setArStatus('Foot close-up — tap guide to place shoe once, or step back for shin');
  }

  getAssistPlacementHint() {
    const { w, h } = this.getOverlaySize();
    const other = this.shoeOnFoot === 'left' ? 'right' : 'left';
    const landmark = this.getLandmarkFootHint(this.shoeOnFoot) || this.getLandmarkFootHint(other);
    if (landmark) {
      return {
        x: landmark.x,
        y: landmark.y,
        angle: landmark.angle,
        footPx: landmark.footPx,
        side: landmark.side,
        tracked: true,
        shoeW: Math.min(landmark.footPx * 1.18, w * AR_QUALITY.CLOSEUP_POSE_MAX_SHOE_W_FRAC)
      };
    }
    if (this.lastSegMask) {
      const raw = arFootFromSegMask(this.lastSegMask, w, h, this.isMirrored);
      if (raw) {
        return {
          x: raw.x,
          y: raw.y,
          angle: raw.angle,
          side: raw.side || this.shoeOnFoot,
          tracked: true,
          shoeW: raw.shoeW
        };
      }
    }
    return {
      x: w * 0.5,
      y: h * 0.58,
      angle: 0,
      tracked: false,
      shoeW: this.baseShoeW() * this.manualScale
    };
  }

  buildAssistPlacement(hint) {
    const shoeW = hint.shoeW ?? this.baseShoeW() * this.manualScale;
    const tracked = !!hint.tracked;
    return {
      x: hint.x,
      y: hint.y,
      shoeW,
      shoeH: shoeW / this.spriteAspect(),
      angle: hint.angle ?? this.manualAngle,
      tracked,
      heelFrac: tracked ? 0.12 : 0.5,
      soleFrac: tracked ? 0.90 : 0.88,
      side: hint.side || this.shoeOnFoot,
      trackScale: 1,
      trackAngle: 0,
      // Base width at manualScale=1 so size buttons scale from footPx, not 440cap.
      _assistBaseW: shoeW / Math.max(this.manualScale, 1e-6)
    };
  }

  placeShoeFromAssist() {
    if (!this.manualAssistReady || this.userPlaced || this.isDragging) return;
    if (!this.shoeSpriteReady || !(this.arModelReady || this.shoeCanvas || this.shoeImg)) return;

    const hint = this.getAssistPlacementHint();
    this.manualAssistReady = false;
    this.setFootGuideTappable(false);
    this.closeupAssistUsed = true;
    this.manualScale = 1;
    this.manualAngle = hint.angle ?? 0;
    if (hint.side && hint.side !== this.shoeOnFoot) {
      this.shoeOnFoot = hint.side;
      if (this.footToggle) {
        this.footToggle.innerHTML =
          `<span class="material-icons-round">swap_horiz</span> ${hint.side === 'left' ? 'Left Foot' : 'Right Foot'}`;
      }
    }
    this.userPlaced = true;
    this.trackMode = 'assist';
    this.manualPlacement = this.buildAssistPlacement(hint);
    if (this.shoeObject) {
      this.shoeObject.style.display = 'block';
      this.shoeObject.classList.add('manual-mode');
    }
    this.setFootGuideVisible(false);
    this.applyFootToShoe(this.manualPlacement);
    this.setArStatus('Placed — adjust rotate/size · drag to refine · step back for auto lock');
  }

  applyFootToShoe(foot) {
    if ((!this.arModelReady && !this.shoeCanvas && !this.shoeImg) || !this.shoeObject || !foot) return;
    const prev = this.lastFoot || foot;
    const dx = foot.x - prev.x;
    const dy = foot.y - prev.y;
    this.lastFoot = { ...foot };

    const speed = Math.min(Math.hypot(dx, dy), 26);
    // Pitch (toe up/down) now comes from the foot's actual pose depth, not
    // from how fast it moved on screen — a moving-but-flat foot no longer
    // fake-tilts. Movement still contributes a small roll/pop for liveliness.
    const tiltX = foot.pitch || 0;
    const tiltY = foot.roll != null
      ? Math.max(-10, Math.min(10, foot.roll))
      : Math.max(-8, Math.min(8, dx * 0.8));
    const pop = 1 + Math.min(speed / 80, 0.08);

    // Heel-anchored for pose lock. Manual/close-up keep center placement (drag UX).
    const poseAnchor = foot.tracked && foot.heelFrac != null;
    const heelFrac = poseAnchor ? foot.heelFrac : 0.5;
    const soleFrac = poseAnchor ? (foot.soleFrac != null ? foot.soleFrac : 0.90) : 0.88;
    this.shoeObject.style.left = `${foot.x - foot.shoeW * heelFrac}px`;
    this.shoeObject.style.top = `${foot.y - foot.shoeH * soleFrac}px`;
    this.shoeObject.style.width = `${foot.shoeW}px`;
    this.shoeObject.style.height = `${foot.shoeH}px`;
    this.shoeObject.style.transformOrigin = `${heelFrac * 100}% ${soleFrac * 100}%`;
    // Yaw on the DOM box around the heel; WebGL keeps a stable side-view mesh.
    const footSide = foot.side || this.shoeOnFoot;
    const footAngle = foot.angle || 0;
    const showing3D = this.show3DPreview && this.arModelReady;
    const yaw = arShoeDisplayYaw(footAngle, footSide, { showing3D });
    this.lastDisplayYaw = yaw;
    this.shoeObject.style.transform = showing3D
      ? `rotateZ(${yaw}deg) scale(${pop})`
      : `perspective(700px) rotateZ(${yaw}deg) rotateX(${tiltX}deg) rotateY(${tiltY}deg) scale(${pop})`;

    const sprite = this.shoeCanvas || this.shoeImg;
    if (sprite) {
      sprite.style.width = '100%';
      sprite.style.height = '100%';
      sprite.style.left = '0';
      sprite.style.top = '0';
      sprite.style.transform = 'none';
      sprite.style.objectFit = 'contain';
    }
    if (showing3D) this.renderArPrototype(foot);

    if (this.shadowEl) {
      // Shadow reacts to real, already-computed motion `speed` (the same
      // signal driving `pop` above) — a soft/lighter shadow during fast
      // movement, settling crisp when still. This is a size/opacity cue on
      // the shadow only, not a tilt on the shoe itself, so it adds liveliness
      // in close-up/manual mode (where tiltX is always 0 — no depth data)
      // without reintroducing fake motion-based pitch on the shoe body.
      const motion = speed / 26; // 0..1
      const shadowScale = Math.max(0.7, Math.min(1.3, foot.shoeW / 170)) * (1 + motion * 0.12);
      this.shadowEl.style.transform = `translate(-50%, 0) scale(${shadowScale})`;
      this.shadowEl.style.opacity = `${Math.max(0.18, 0.5 - Math.abs(tiltX) * 0.01 - motion * 0.14)}`;
    }
  }

  // Draws what the tracker actually believes, not just where the shoe ended up:
  // the heel/toe/ankle/knee it selected, the box derived from them, and the
  // numbers behind the decision. "Shoe in the wrong place" on its own cannot
  // distinguish bad landmarks from bad placement math — this can.
  drawTrackingDebug() {
    if (!this.showPose || !this.ctx || !this.canvas) return;
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (!w || !h) return;

    const side = this.shoeOnFoot;
    const dbg = this.poseDebug?.[side];

    ctx.save();
    ctx.lineWidth = 2;
    ctx.font = '13px monospace';
    ctx.textBaseline = 'top';

    const marker = (pt, label, color) => {
      if (!pt) return;
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#000';
      ctx.fillRect(pt.x + 9, pt.y - 9, 16, 17);
      ctx.fillStyle = color;
      ctx.fillText(label, pt.x + 12, pt.y - 7);
    };

    if (dbg?.heelC && dbg?.toeC) {
      ctx.strokeStyle = 'rgba(0, 200, 255, 0.95)';
      ctx.beginPath();
      ctx.moveTo(dbg.heelC.x, dbg.heelC.y);
      ctx.lineTo(dbg.toeC.x, dbg.toeC.y);
      ctx.stroke();
    }
    marker(dbg?.kneeC, 'K', 'rgba(180, 120, 255, 0.95)');
    marker(dbg?.ankleC, 'A', 'rgba(255, 214, 0, 0.95)');
    marker(dbg?.heelC, 'H', 'rgba(0, 200, 255, 0.95)');
    marker(dbg?.toeC, 'T', 'rgba(52, 199, 89, 0.95)');

    const md = this.maskDebug;
    if (md?.heel && md?.toe) {
      ctx.strokeStyle = 'rgba(255, 105, 180, 0.95)';
      ctx.beginPath();
      ctx.moveTo(md.heel.x, md.heel.y);
      ctx.lineTo(md.toe.x, md.toe.y);
      ctx.stroke();
      marker(md.heel, 'Mh', 'rgba(255, 105, 180, 0.95)');
      marker(md.toe, 'Mt', 'rgba(255, 180, 220, 0.95)');
    }

    // The box the DOM overlay is currently using, so a mismatch between the
    // landmarks and the rendered shoe is visible in one glance.
    const f = this.smoothFoot;
    if (f) {
      const hf = f.heelFrac != null ? f.heelFrac : 0.12;
      const sf = f.soleFrac != null ? f.soleFrac : 0.90;
      ctx.strokeStyle = 'rgba(255, 77, 0, 0.9)';
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(f.x - f.shoeW * hf, f.y - f.shoeH * sf, f.shoeW, f.shoeH);
      ctx.setLineDash([]);
    }

    const pct = (s) => (s ? `${s.vis.toFixed(2)}/${s.presence.toFixed(2)}` : '—');
    const maskLine = md?.reject
      ? `MASK: ${md.reject}`
      : (md?.footPx
        ? `MASK · area ${(md.areaFrac * 100).toFixed(0)}%  footPx ${md.footPx.toFixed(0)}  elong ${md.elongation.toFixed(1)}`
        : null);
    const poseLine = dbg?.reject
      ? `REJECTED: ${dbg.reject}${dbg.footOnly ? ' · FOOT-ONLY' : ''}`
      : `${dbg?.poseMode === 'closeup-pose' ? 'CLOSEUP-POSE · ' : ''}footPx ${dbg?.footPx?.toFixed(0) ?? '—'}  shin ${dbg?.shinPx?.toFixed(0) ?? '—'}  shoeW ${dbg?.shoeW?.toFixed(0) ?? '—'}${dbg?.clamped ? ` (CLAMPED ${dbg.clamped})` : ''}  ang ${dbg?.angle?.toFixed(0) ?? '—'}→yaw ${this.lastDisplayYaw?.toFixed(0) ?? '—'}  conf ${dbg?.confidence?.toFixed(2) ?? '—'}`;
    const lines = [
      `panel ${w}x${h}  video ${this.video?.videoWidth || 0}x${this.video?.videoHeight || 0}  mirror ${this.isMirrored}`,
      `mode ${this.trackMode}  side ${side}  follow ${this.lostTrackFrames > 0 ? `coast×${this.lostTrackFrames}` : 'live'}  detect ${this.detectHz().toFixed(0)}Hz${this.detectErrorStreak ? ' ERR' : ''}  footOnly×${this.footOnlyRejectStreak || 0}`,
      dbg
        ? `vis/pres  H ${pct(dbg.heel)}  T ${pct(dbg.toe)}  A ${pct(dbg.ankle)}  K ${pct(dbg.knee)}`
        : 'no landmarks for this side',
      this.trackMode === 'mask' && maskLine ? maskLine : poseLine
    ];
    ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.fillRect(8, 8, Math.min(w - 16, 620), lines.length * 18 + 12);
    ctx.fillStyle = '#fff';
    lines.forEach((line, i) => ctx.fillText(line, 16, 14 + i * 18));
    ctx.restore();
  }

  drawPose(landmarks) {
    const pairs = [[25, 27], [27, 29], [29, 31], [26, 28], [28, 30], [30, 32]];
    const { w, h } = this.getOverlaySize();
    const map = getVideoCoverMapping(this.video, w, h);
    this.ctx.strokeStyle = 'rgba(255, 77, 0, 0.9)';
    this.ctx.lineWidth = 3;
    pairs.forEach(([a, b]) => {
      const p1 = landmarks[a];
      const p2 = landmarks[b];
      if (!landmarkVisible(p1, 0.05) || !landmarkVisible(p2, 0.05)) return;
      const c1 = landmarkToContainer(p1, map, w, this.isMirrored);
      const c2 = landmarkToContainer(p2, map, w, this.isMirrored);
      this.ctx.beginPath();
      this.ctx.moveTo(c1.x, c1.y);
      this.ctx.lineTo(c2.x, c2.y);
      this.ctx.stroke();
    });
    // Dots on ankle/heel/toe so the user can see exactly which foot points the
    // model has locked onto (green = confident, amber = weak).
    [27, 28, 29, 30, 31, 32].forEach(i => {
      const p = landmarks[i];
      if (!landmarkConfident(p, 0.25, 0.25)) return;
      const c = landmarkToContainer(p, map, w, this.isMirrored);
      const vis = p.visibility == null ? 0.5 : p.visibility;
      this.ctx.fillStyle = vis >= 0.5 ? 'rgba(52, 199, 89, 0.95)' : 'rgba(255, 179, 0, 0.95)';
      this.ctx.beginPath();
      this.ctx.arc(c.x, c.y, 5, 0, Math.PI * 2);
      this.ctx.fill();
    });
  }

  showError(err) {
    if (this.errorEl) {
      this.errorEl.hidden = false;
      this.errorEl.querySelector('.try-on-error-text').textContent =
        err?.message || 'Camera or pose detection unavailable';
    }
  }

  hideError() {
    if (this.errorEl) this.errorEl.hidden = true;
  }
}

class CameraBiometricManager {
  constructor() {
    this.height = 0;
    this.weight = 0;
    this.bmi = 0;
    this.category = 'NO DATA';

    this.heightValueEl = document.getElementById('heightValue');
    this.weightValueEl = document.getElementById('weightValue');
    this.bmiEl = document.getElementById('bmi');
    this.categoryEl = document.getElementById('category');
    this.weightInput = document.getElementById('manualWeightInput');

    this.weightInput?.addEventListener('input', () => this.onWeightInput());
    window.addEventListener('height-measured', (e) => {
      this.height = e.detail.height;
      this.recalculate();
      this.updateDisplay();
    });
  }

  onWeightInput() {
    this.weight = parseFloat(this.weightInput?.value) || 0;
    this.recalculate();
    this.updateDisplay();
  }

  recalculate() {
    if (this.height > 50 && this.weight > 5) {
      const hm = this.height / 100;
      this.bmi = Math.round((this.weight / (hm * hm)) * 10) / 10;
      this.category = calculateBMICategory(this.bmi);
    } else {
      this.bmi = 0;
      this.category = 'NO DATA';
    }
  }

  updateDisplay() {
    if (this.heightValueEl) this.heightValueEl.textContent = this.height > 0 ? this.height.toFixed(1) : '0.0';
    if (this.weightValueEl) this.weightValueEl.textContent = this.weight > 0 ? this.weight.toFixed(1) : '0.0';
    if (this.bmiEl) this.bmiEl.textContent = this.bmi > 0 ? this.bmi.toFixed(1) : '0.0';
    if (this.categoryEl) {
      this.categoryEl.textContent = this.category;
      this.categoryEl.className = 'biometric-category ' + ({
        UNDERWEIGHT: 'category-underweight',
        NORMAL: 'category-normal',
        OVERWEIGHT: 'category-overweight',
        OBESE: 'category-obese'
      }[this.category] || '');
    }
  }

  getCurrentData() {
    return {
      height: this.height,
      weight: this.weight,
      bmi: this.bmi,
      category: this.category,
      timestamp: new Date().toLocaleTimeString(),
      status: 'Camera height + manual weight'
    };
  }

  hasValidData() {
    return this.height > 50 && this.weight > 5;
  }
}

function saveBiometricToStorage(data) {
  const payload = {
    height: data.height,
    weight: data.weight,
    bmi: data.bmi,
    category: data.category,
    timestamp: new Date().toISOString(),
    version: '1.0',
    source: 'camera_manual'
  };
  try {
    localStorage.setItem('performanceScaleBiometrics', JSON.stringify(payload));
  } catch (e) {
    console.error('Failed to save biometrics:', e);
    return false;
  }
  fetch('/api/profile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      height: payload.height,
      weight: payload.weight,
      bmi: payload.bmi,
      category: payload.category
    })
  }).catch(err => console.warn('Server profile sync failed:', err));
  return true;
}

function showBioToast(message, type = 'success') {
  const toast = document.getElementById('toast');
  const toastMessage = document.getElementById('toastMessage');
  if (!toast || !toastMessage) return;
  toastMessage.textContent = message;
  toast.className = 'toast show';
  const icon = toast.querySelector('.toast-icon');
  const icons = { success: 'check_circle', error: 'error', info: 'info', warning: 'warning' };
  if (icon) icon.textContent = icons[type] || 'info';
  setTimeout(() => toast.classList.remove('show'), 3000);
}

class BiometricsPageController {
  constructor() {
    if (document.body.dataset.page !== 'biometrics') return;

    this.saveBtn = document.getElementById('saveBiometricBtn');
    this.retryBtn = document.getElementById('retryHeightBtn');
    this.weightInput = document.getElementById('manualWeightInput');
    this.manualHeightInput = document.getElementById('manualHeightInput');
    this.steps = document.querySelectorAll('.bio-step');

    this.saveBtn?.addEventListener('click', () => this.saveAndContinue());
    this.retryBtn?.addEventListener('click', () => this.retryHeight());
    this.weightInput?.addEventListener('input', () => this.onWeightChange());
    this.manualHeightInput?.addEventListener('input', () => this.onManualHeight());

    window.addEventListener('height-auto-captured', () => this.onHeightCaptured());
    window.addEventListener('height-measured', () => this.updateSaveState());

    document.getElementById('themeToggle')?.addEventListener('click', () => {
      const dark = document.body.classList.toggle('theme-dark');
      localStorage.setItem('performanceScaleTheme', dark ? 'dark' : 'light');
    });
    if (localStorage.getItem('performanceScaleTheme') === 'dark') {
      document.body.classList.add('theme-dark');
    }

    this.loadExisting();
    setTimeout(() => cameraHeightMeasurer?.startCamera(), 500);
  }

  loadExisting() {
    try {
      const saved = localStorage.getItem('performanceScaleBiometrics');
      if (!saved) return;
      const data = JSON.parse(saved);
      if (data.height > 50) {
        const status = document.getElementById('heightCameraStatus');
        if (status) {
          status.textContent = `Last saved: ${data.height} cm — scanning for a new measurement…`;
        }
      }
      if (data.weight > 0 && this.weightInput) {
        this.weightInput.value = data.weight;
      }
    } catch (e) { /* ignore */ }
  }

  setStep(stepName) {
    this.steps.forEach(el => {
      el.classList.toggle('active', el.dataset.step === stepName);
      el.classList.toggle('done', this.isStepBefore(el.dataset.step, stepName));
    });
  }

  isStepBefore(step, current) {
    const order = ['height', 'weight', 'save'];
    return order.indexOf(step) < order.indexOf(current);
  }

  onHeightCaptured() {
    this.setStep('weight');
    if (this.weightInput) {
      this.weightInput.disabled = false;
      this.weightInput.focus();
    }
    if (this.retryBtn) this.retryBtn.hidden = false;
    this.updateSaveState();
  }

  onManualHeight() {
    const h = parseFloat(this.manualHeightInput?.value);
    if (!h || h < 100 || h > 230) return;
    // If the camera is currently seeing the user, use this exact height to
    // calibrate the scale factor so subsequent auto-scans become accurate.
    cameraHeightMeasurer?.calibrateWith(h);
    if (cameraBiometricManager) {
      cameraBiometricManager.height = h;
      cameraBiometricManager.recalculate();
      cameraBiometricManager.updateDisplay();
    }
    if (cameraHeightMeasurer) {
      cameraHeightMeasurer.measuredHeight = h;
      cameraHeightMeasurer.autoCaptured = true;
      cameraHeightMeasurer.showCapturedBadge(h);
      cameraHeightMeasurer.setStatus(`Height set manually: ${h} cm`, 'success');
    }
    window.dispatchEvent(new CustomEvent('height-measured', { detail: { height: h, manual: true } }));
    this.onHeightCaptured();
    this.updateSaveState();
  }

  onWeightChange() {
    if (cameraBiometricManager) cameraBiometricManager.onWeightInput();
    if (cameraBiometricManager?.hasValidData()) this.setStep('save');
    this.updateSaveState();
  }

  updateSaveState() {
    const valid = cameraBiometricManager?.hasValidData();
    if (this.saveBtn) this.saveBtn.disabled = !valid;
  }

  retryHeight() {
    if (cameraHeightMeasurer) {
      cameraHeightMeasurer.autoCaptured = false;
      cameraHeightMeasurer.measuredHeight = 0;
      cameraHeightMeasurer.stuckSince = null;
    }
    if (this.manualHeightInput) this.manualHeightInput.value = '';
    if (this.weightInput) this.weightInput.disabled = true;
    if (this.saveBtn) this.saveBtn.disabled = true;
    if (this.retryBtn) this.retryBtn.hidden = true;
    this.setStep('height');
    if (cameraBiometricManager) {
      cameraBiometricManager.height = 0;
      cameraBiometricManager.updateDisplay();
    }
    cameraHeightMeasurer?.resetForRetry();
  }

  saveAndContinue() {
    if (!cameraBiometricManager?.hasValidData()) {
      showBioToast('Complete height and weight first', 'error');
      return;
    }
    const data = cameraBiometricManager.getCurrentData();
    if (saveBiometricToStorage(data)) {
      showBioToast('Profile saved — returning to recommendations', 'success');
      setTimeout(() => { window.location.href = '/'; }, 800);
    }
  }
}

let enhancedVirtualTryOn;
let cameraHeightMeasurer;
let cameraBiometricManager;

document.addEventListener('DOMContentLoaded', () => {
  if (document.getElementById('heightCameraVideo')) {
    cameraHeightMeasurer = new CameraHeightMeasurer();
  }
  if (document.getElementById('tryOnModal')) {
    enhancedVirtualTryOn = new EnhancedVirtualTryOn();
  }
  if (document.getElementById('manualWeightInput')) {
    cameraBiometricManager = new CameraBiometricManager();
  }
  if (document.body.dataset.page === 'biometrics') {
    new BiometricsPageController();
  }
});

function addTryNowButton(shoeCard, shoe) {
  const shoeCta = shoeCard.querySelector('.shoe-cta');
  if (!shoeCta || shoeCta.querySelector('.try-now-btn')) return;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'try-now-btn';
  btn.innerHTML = '<span class="material-icons-round">camera</span> AR Try-On';
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (enhancedVirtualTryOn) enhancedVirtualTryOn.open(shoe);
    else alert('Camera module still loading…');
  });
  shoeCta.appendChild(btn);
}
