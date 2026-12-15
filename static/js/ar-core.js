(function initPerformanceScaleArCore(root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.PerformanceScaleARCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createArCore() {
  'use strict';

  const TRACK_STATES = Object.freeze({
    SEARCHING: 'searching',
    CANDIDATE: 'candidate',
    LOCKED: 'locked',
    COASTING: 'coasting',
    LOST: 'lost',
    MANUAL: 'manual'
  });

  const DEFAULT_STATE_CONFIG = Object.freeze({
    acquireMs: 150,
    coastMs: 250,
    maxCoastFrames: 18,
    minAcquireConfidence: 0.64,
    minRetainConfidence: 0.46
  });

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function shortestAngleDelta(fromDeg, toDeg) {
    return ((toDeg - fromDeg + 540) % 360) - 180;
  }

  function createTrackingState(now = 0) {
    return {
      name: TRACK_STATES.SEARCHING,
      enteredAt: now,
      candidateSince: null,
      lastMeasurementAt: null,
      coastFrames: 0,
      reason: 'init',
      side: null
    };
  }

  function transitionTrackingState(previous, event, now, config = {}) {
    const cfg = { ...DEFAULT_STATE_CONFIG, ...config };
    const next = { ...previous };
    const enter = (name, reason) => {
      if (next.name !== name) next.enteredAt = now;
      next.name = name;
      next.reason = reason;
    };

    if (event.type === 'RESET' || event.type === 'CAMERA_STOP') {
      return { ...createTrackingState(now), reason: event.reason || event.type.toLowerCase() };
    }
    if (event.type === 'MANUAL') {
      enter(TRACK_STATES.MANUAL, event.reason || 'manual');
      next.side = event.side || next.side;
      return next;
    }

    if (event.type === 'OBSERVATION') {
      const confidence = Number.isFinite(event.confidence) ? event.confidence : 0;
      const acquireGood = confidence >= cfg.minAcquireConfidence;
      const retainGood = confidence >= cfg.minRetainConfidence;
      const retaining = next.name === TRACK_STATES.LOCKED || next.name === TRACK_STATES.COASTING;

      if (retaining && retainGood) {
        enter(TRACK_STATES.LOCKED, event.reason || 'measurement');
        next.lastMeasurementAt = now;
        next.coastFrames = 0;
        next.candidateSince = null;
        next.side = event.side || next.side;
        return next;
      }

      if (!acquireGood) {
        if (retaining) return transitionTrackingState(next, { type: 'MISS', reason: 'weak-observation' }, now, cfg);
        enter(TRACK_STATES.SEARCHING, 'weak-observation');
        next.candidateSince = null;
        return next;
      }

      if (next.name !== TRACK_STATES.CANDIDATE || next.side !== (event.side || next.side)) {
        enter(TRACK_STATES.CANDIDATE, event.reason || 'candidate');
        next.candidateSince = now;
        next.side = event.side || next.side;
        return next;
      }

      if (now - next.candidateSince >= cfg.acquireMs) {
        enter(TRACK_STATES.LOCKED, event.reason || 'acquired');
        next.lastMeasurementAt = now;
        next.coastFrames = 0;
        next.candidateSince = null;
      }
      return next;
    }

    if (event.type === 'MISS') {
      const canCoast = next.lastMeasurementAt != null
        && now - next.lastMeasurementAt <= cfg.coastMs
        && next.coastFrames < cfg.maxCoastFrames;
      if ((next.name === TRACK_STATES.LOCKED || next.name === TRACK_STATES.COASTING) && canCoast) {
        enter(TRACK_STATES.COASTING, event.reason || 'brief-miss');
        next.coastFrames += 1;
      } else {
        enter(TRACK_STATES.LOST, event.reason || 'measurement-expired');
        next.candidateSince = null;
        next.coastFrames = 0;
      }
      return next;
    }

    return next;
  }

  function confidenceScore(input) {
    const visibility = clamp(input.visibility ?? 0, 0, 1);
    const presence = clamp(input.presence ?? visibility, 0, 1);
    const geometry = clamp(input.geometry ?? 0, 0, 1);
    const maskSupport = clamp(input.maskSupport ?? 0.5, 0, 1);
    const motion = clamp(input.motion ?? 1, 0, 1);
    const weights = input.weights || {
      visibility: 0.25,
      presence: 0.2,
      geometry: 0.3,
      maskSupport: 0.1,
      motion: 0.15
    };
    const score =
      visibility * weights.visibility +
      presence * weights.presence +
      geometry * weights.geometry +
      maskSupport * weights.maskSupport +
      motion * weights.motion;
    return clamp(score, 0, 1);
  }

  function coverMapping(sourceW, sourceH, displayW, displayH) {
    if (!sourceW || !sourceH || !displayW || !displayH) {
      return { scale: 1, offsetX: 0, offsetY: 0, dispW: displayW || 0, dispH: displayH || 0 };
    }
    const scale = Math.max(displayW / sourceW, displayH / sourceH);
    const dispW = sourceW * scale;
    const dispH = sourceH * scale;
    return {
      scale,
      offsetX: (displayW - dispW) / 2,
      offsetY: (displayH - dispH) / 2,
      dispW,
      dispH
    };
  }

  function normalizedToDisplay(point, mapping, displayW, mirrored = false) {
    let x = point.x * mapping.dispW + mapping.offsetX;
    const y = point.y * mapping.dispH + mapping.offsetY;
    if (mirrored) x = displayW - x;
    return { x, y };
  }

  function displayToNormalized(point, mapping, displayW, mirrored = false) {
    const displayX = mirrored ? displayW - point.x : point.x;
    return {
      x: (displayX - mapping.offsetX) / mapping.dispW,
      y: (point.y - mapping.offsetY) / mapping.dispH
    };
  }

  function displayToMask(point, mapping, displayW, maskW, maskH, mirrored = false) {
    const normalized = displayToNormalized(point, mapping, displayW, mirrored);
    return {
      x: clamp(normalized.x * maskW, 0, Math.max(0, maskW - 1)),
      y: clamp(normalized.y * maskH, 0, Math.max(0, maskH - 1))
    };
  }

  function footRoi(foot, displayW, displayH, padding = 0.35) {
    if (!foot) return null;
    const length = Math.max(24, foot.shoeW || foot.footPx || 0);
    const height = Math.max(20, foot.shoeH || length * 0.42);
    const left = clamp(foot.x - length * (0.2 + padding), 0, displayW);
    const top = clamp(foot.y - height * (1 + padding), 0, displayH);
    const right = clamp(foot.x + length * (0.9 + padding), 0, displayW);
    const bottom = clamp(foot.y + height * padding, 0, displayH);
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }

  function motionResidual(samples) {
    if (!samples || samples.length < 3) return 0;
    let sumSq = 0;
    let count = 0;
    for (let i = 2; i < samples.length; i++) {
      const a = samples[i - 2];
      const b = samples[i - 1];
      const c = samples[i];
      const dt1 = Math.max(1, b.t - a.t);
      const dt2 = Math.max(1, c.t - b.t);
      const vx = (b.x - a.x) / dt1;
      const vy = (b.y - a.y) / dt1;
      const predictedX = b.x + vx * dt2;
      const predictedY = b.y + vy * dt2;
      const dx = c.x - predictedX;
      const dy = c.y - predictedY;
      sumSq += dx * dx + dy * dy;
      count++;
    }
    return count ? Math.sqrt(sumSq / count) : 0;
  }

  function median(values) {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  function robustSimilarity(previousPoints, currentPoints) {
    if (!previousPoints || previousPoints.length < 2 || previousPoints.length !== currentPoints.length) return null;
    const dxs = [];
    const dys = [];
    for (let i = 0; i < previousPoints.length; i++) {
      dxs.push(currentPoints[i].x - previousPoints[i].x);
      dys.push(currentPoints[i].y - previousPoints[i].y);
    }
    const dx = median(dxs);
    const dy = median(dys);
    const pairs = [];
    for (let i = 0; i < previousPoints.length; i++) {
      for (let j = i + 1; j < previousPoints.length; j++) {
        const p0 = previousPoints[i];
        const p1 = previousPoints[j];
        const q0 = currentPoints[i];
        const q1 = currentPoints[j];
        const oldLen = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        const newLen = Math.hypot(q1.x - q0.x, q1.y - q0.y);
        if (oldLen < 4 || newLen < 2) continue;
        pairs.push({
          scale: newLen / oldLen,
          angle: shortestAngleDelta(
            Math.atan2(p1.y - p0.y, p1.x - p0.x) * 180 / Math.PI,
            Math.atan2(q1.y - q0.y, q1.x - q0.x) * 180 / Math.PI
          )
        });
      }
    }
    if (!pairs.length) return { dx, dy, scale: 1, angle: 0 };
    return {
      dx,
      dy,
      scale: clamp(median(pairs.map(p => p.scale)), 0.8, 1.25),
      angle: clamp(median(pairs.map(p => p.angle)), -20, 20)
    };
  }

  return Object.freeze({
    TRACK_STATES,
    DEFAULT_STATE_CONFIG,
    clamp,
    shortestAngleDelta,
    createTrackingState,
    transitionTrackingState,
    confidenceScore,
    coverMapping,
    normalizedToDisplay,
    displayToNormalized,
    displayToMask,
    footRoi,
    motionResidual,
    robustSimilarity
  });
});
