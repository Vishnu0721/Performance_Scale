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
  let x = lm.x * map.dispW + map.offsetX;
  let y = lm.y * map.dispH + map.offsetY;
  if (mirrored) x = containerW - x;
  return { x, y };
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
    const dt = Math.min(Math.max((t - this.tPrev) / 1000, 1e-3), 0.1);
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
    this.overlayRoot = document.getElementById('tryOnShoeOverlayContainer');
    this.shoeInfo = document.getElementById('tryOnShoeInfo');
    this.statusEl = document.getElementById('tryOnArStatus');
    this.closeBtn = document.getElementById('tryOnCloseBtn');
    this.cameraToggle = document.getElementById('tryOnCameraToggle');
    this.mirrorToggle = document.getElementById('tryOnMirrorToggle');
    this.poseToggle = document.getElementById('tryOnPoseToggle');
    this.footToggle = document.getElementById('tryOnFootToggle');
    this.sizeDownBtn = document.getElementById('tryOnSizeDown');
    this.sizeUpBtn = document.getElementById('tryOnSizeUp');
    this.rotateLeftBtn = document.getElementById('tryOnRotateLeft');
    this.rotateRightBtn = document.getElementById('tryOnRotateRight');
    this.errorEl = document.getElementById('tryOnCameraError');

    this.stream = null;
    this.isCameraOn = false;
    this.isMirrored = true;
    this.showPose = false;
    this.shoeOnFoot = 'right';
    this.currentShoe = null;
    this.pose = null;
    this.frameId = null;
    this.lastLandmarks = null;
    this.smoothFoot = null;
    this.shoeObject = null;
    this.shoeImg = null;
    this.shadowEl = null;
    this.lostTrackFrames = 0;
    this.lastFoot = null;
    this.lastTrackAt = 0;
    this.manualPlacement = null;
    this.isDragging = false;
    this.manualScale = 1;
    this.manualAngle = 0;
    this.shoeCanvas = null;
    this.shoeSpriteReady = false;
    this.bodyDetected = false;
    this.footFilters = {
      x: new OneEuroFilter(1.4, 0.03),
      y: new OneEuroFilter(1.4, 0.03),
      w: new OneEuroFilter(0.8, 0.01),
      h: new OneEuroFilter(0.8, 0.01),
      pitch: new OneEuroFilter(0.8, 0.01)
    };

    // Region tracker (optical-flow style) — lets the shoe follow a foot close-up
    // that MediaPipe Pose can't handle. Works on a small grayscale copy of the
    // video by matching a template patch frame-to-frame.
    this.trackW = 192;
    this.trackH = 144;
    this.trackCanvas = document.createElement('canvas');
    this.trackCanvas.width = this.trackW;
    this.trackCanvas.height = this.trackH;
    this.trackCtx = this.trackCanvas.getContext('2d', { willReadFrequently: true });
    this.template = null;
    this.regionActive = false;

    this.landmarks = {
      LEFT_HIP: 23, RIGHT_HIP: 24,
      LEFT_KNEE: 25, RIGHT_KNEE: 26,
      LEFT_ANKLE: 27, LEFT_HEEL: 29, LEFT_FOOT_INDEX: 31,
      RIGHT_ANKLE: 28, RIGHT_HEEL: 30, RIGHT_FOOT_INDEX: 32
    };

    this.closeBtn?.addEventListener('click', () => this.close());
    this.modal?.addEventListener('click', (e) => { if (e.target === this.modal) this.close(); });
    this.cameraToggle?.addEventListener('click', () => this.toggleCamera());
    this.mirrorToggle?.addEventListener('click', () => this.toggleMirror());
    this.poseToggle?.addEventListener('click', () => this.togglePose());
    this.footToggle?.addEventListener('click', () => this.toggleFoot());
    this.sizeDownBtn?.addEventListener('click', () => this.adjustScale(0.85));
    this.sizeUpBtn?.addEventListener('click', () => this.adjustScale(1.18));
    this.rotateLeftBtn?.addEventListener('click', () => this.adjustAngle(-15));
    this.rotateRightBtn?.addEventListener('click', () => this.adjustAngle(15));
    window.addEventListener('resize', () => this.handleResize());
    this.setupManualDrag();
  }

  setArStatus(msg) {
    if (this.statusEl) this.statusEl.textContent = msg;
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
      minDetectionConfidence: 0.25,
      minTrackingConfidence: 0.25
    });
    this.pose.onResults((r) => this.onPoseResults(r));
  }

  async open(shoe) {
    this.currentShoe = shoe;
    this.smoothFoot = null;
    this.lostTrackFrames = 0;
    this.lastTrackAt = 0;
    this.manualPlacement = null;
    this.isDragging = false;
    this.manualScale = 1;
    this.manualAngle = 0;
    this.shoeSpriteReady = false;
    this.openedAt = Date.now();
    this.bodyDetected = false;
    this.template = null;
    this.regionActive = false;
    Object.values(this.footFilters).forEach(f => f.reset());
    this._overlayShoeId = null;
    this.updateShoeInfo(shoe);
    this.modal?.classList.add('show');
    this.hideError();
    this.setArStatus('Starting camera — point at your foot and lower leg…');
    try {
      await this.ensurePose();
      await this.startCamera();
      this.ensureShoeElement();
      this.loop();
    } catch (err) {
      this.showError(err);
    }
  }

  close() {
    if (this.frameId) cancelAnimationFrame(this.frameId);
    this.stopCamera();
    this.modal?.classList.remove('show');
    this.currentShoe = null;
    this.smoothFoot = null;
    this.shoeImg = null;
    this.shoeCanvas = null;
    this.shoeSpriteReady = false;
    this.manualPlacement = null;
    this.isDragging = false;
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

    // Fire-and-forget: try to produce a true transparent cutout and swap it in.
    this.enhanceCutout(url);
  }

  // Non-blocking upgrade to real alpha transparency. If the CORS load or canvas
  // read fails, we simply keep the multiply-blended <img> already on screen.
  async enhanceCutout(url) {
    const targetShoe = this.currentShoe?.name;
    try {
      const corsImg = await loadCorsImage(url);
      const canvas = stripProductBackground(corsImg);
      if (!canvas) return;
      if (!this.shoeObject || this.currentShoe?.name !== targetShoe) return;

      canvas.className = 'try-on-shoe-overlay-canvas';
      canvas.draggable = false;
      // Fade the real cutout in rather than popping it in over the sticker
      // fallback — softens the visible swap between the two render paths.
      canvas.style.opacity = '0';
      if (this.shoeImg && this.shoeImg.parentNode === this.shoeObject) {
        this.shoeObject.replaceChild(canvas, this.shoeImg);
      } else {
        this.shoeObject.appendChild(canvas);
      }
      requestAnimationFrame(() => { canvas.style.opacity = '1'; });
      this.shoeCanvas = canvas;
      this.shoeImg = null;
    } catch (e) {
      /* keep multiply <img> fallback */
    }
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
      </div>`;
  }

  async startCamera() {
    if (!this.video) throw new Error('Video element missing');
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    this.isCameraOn = true;
    this.video.style.transform = this.isMirrored ? 'scaleX(-1)' : 'scaleX(1)';
    this.handleResize();
  }

  stopCamera() {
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

  toggleMirror() {
    this.isMirrored = !this.isMirrored;
    if (this.video) this.video.style.transform = this.isMirrored ? 'scaleX(-1)' : 'scaleX(1)';
    this.mirrorToggle?.classList.toggle('active', !this.isMirrored);
  }

  togglePose() {
    this.showPose = !this.showPose;
    this.poseToggle?.classList.toggle('active', this.showPose);
  }

  toggleFoot() {
    this.shoeOnFoot = this.shoeOnFoot === 'right' ? 'left' : 'right';
    if (this.footToggle) {
      this.footToggle.innerHTML = `<span class="material-icons-round">swap_horiz</span> ${this.shoeOnFoot === 'right' ? 'Right Foot' : 'Left Foot'}`;
    }
  }

  handleResize() {
    if (!this.canvas || !this.video) return;
    const box = this.video.parentElement;
    if (!box) return;
    this.canvas.width = box.clientWidth;
    this.canvas.height = box.clientHeight;
    if (this.overlayRoot) {
      this.overlayRoot.style.width = box.clientWidth + 'px';
      this.overlayRoot.style.height = box.clientHeight + 'px';
    }
  }

  loop() {
    if (!this.modal?.classList.contains('show')) return;
    if (this.isCameraOn && this.video?.readyState >= 2 && this.pose) {
      this.pose.send({ image: this.video }).catch(() => {});
    }

    const trackedRecently = Date.now() - this.lastTrackAt < 1200;
    const hasSprite = this.shoeCanvas || this.shoeImg;

    // If tracking hasn't locked shortly after opening, seed a default placement
    // near the foot area so the shoe is ALWAYS visible (background removed) and
    // the user can drag/resize/rotate it. Auto-tracking still takes over the
    // moment the leg is detected. No white box; fully adjustable.
    if (!trackedRecently && !this.manualPlacement && hasSprite &&
        this.openedAt && Date.now() - this.openedAt > 1500) {
      const { w, h } = this.getOverlaySize();
      this.manualPlacement = this.buildManualPlacement(w / 2, h * 0.62);
    }

    if (trackedRecently && this.smoothFoot && hasSprite) {
      this.shoeObject.style.display = 'block';
      this.shoeObject.classList.remove('manual-mode');
      // Apply the manual scale/angle on top of the pose-derived fit so the size
      // and rotate controls still let the user fine-tune a tracked shoe.
      const tf = { ...this.smoothFoot };
      tf.shoeW *= this.manualScale;
      tf.shoeH = (tf.shoeW / this.spriteAspect());
      tf.angle += this.manualAngle;
      this.applyFootToShoe(tf);
      this.setArStatus('Shoe locked to your foot — use +/− and rotate to fine-tune');
    } else if ((this.manualPlacement || this.isDragging) && hasSprite) {
      this.shoeObject.style.display = 'block';
      this.shoeObject.classList.toggle('manual-mode', !this.isDragging);
      // Region tracker follows the foot patch the user placed the shoe on,
      // which works for close-ups that MediaPipe Pose cannot handle.
      if (this.regionActive && !this.isDragging) {
        this.regionTrackStep();
        // Keep manual scale/angle applied while region-tracking position.
        this.manualPlacement.shoeW = this.baseShoeW() * this.manualScale;
        this.manualPlacement.shoeH = this.manualPlacement.shoeW / this.spriteAspect();
        this.manualPlacement.angle = this.manualAngle;
      }
      this.applyFootToShoe(this.manualPlacement);
      if (this.regionActive) {
        this.setArStatus('Tracking your foot — drag to re-place • +/− resize • rotate to align');
      } else {
        const det = this.bodyDetected
          ? 'Leg detected but foot not clear.'
          : 'Drag the shoe onto your foot to start tracking.';
        this.setArStatus(`${det} Drag onto your foot • +/− resize • rotate to align.`);
      }
    } else {
      if (this.shoeObject) this.shoeObject.style.display = 'none';
      this.setArStatus('Point the camera at your foot and lower leg — the shoe appears when detected. Tap and drag to place manually.');
    }

    this.frameId = requestAnimationFrame(() => this.loop());
  }

  // Base shoe width scaled for a close-up foot shot (fills much more of the
  // frame than a full-body capture would).
  baseShoeW() {
    const { w } = this.getOverlaySize();
    return Math.min(Math.max(w * 0.42, 170), 360);
  }

  // Aspect ratio (w/h) of the actual shoe sprite so the placement box matches
  // it and the image fills the box instead of being letterboxed small.
  spriteAspect() {
    const c = this.shoeCanvas;
    if (c && c.width && c.height) return c.width / c.height;
    const img = this.shoeImg;
    if (img && img.naturalWidth && img.naturalHeight) return img.naturalWidth / img.naturalHeight;
    return 1.4;
  }

  buildManualPlacement(x, y) {
    const shoeW = this.baseShoeW() * this.manualScale;
    return { x, y, shoeW, shoeH: shoeW / this.spriteAspect(), angle: this.manualAngle, tracked: false };
  }

  refreshManualPlacement() {
    const { w, h } = this.getOverlaySize();
    const x = this.manualPlacement ? this.manualPlacement.x : w / 2;
    const y = this.manualPlacement ? this.manualPlacement.y : h * 0.62;
    this.manualPlacement = this.buildManualPlacement(x, y);
    if (this.shoeObject) {
      this.shoeObject.style.display = 'block';
      this.shoeObject.classList.add('manual-mode');
    }
    this.applyFootToShoe(this.manualPlacement);
  }

  adjustScale(factor) {
    this.manualScale = Math.min(Math.max(this.manualScale * factor, 0.4), 3.5);
    if (!(Date.now() - this.lastTrackAt < 1200)) this.refreshManualPlacement();
  }

  adjustAngle(deltaDeg) {
    this.manualAngle = ((this.manualAngle + deltaDeg + 180) % 360) - 180;
    if (!(Date.now() - this.lastTrackAt < 1200)) this.refreshManualPlacement();
  }

  setupManualDrag() {
    if (!this.overlayRoot) return;

    const onPointerDown = (e) => {
      if (Date.now() - this.lastTrackAt < 1200) return;
      const rect = this.overlayRoot.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      this.isDragging = true;
      this.regionActive = false;  // pause tracking while repositioning
      this.manualPlacement = this.buildManualPlacement(x, y);
      if (this.shoeObject) {
        this.shoeObject.style.display = 'block';
        this.shoeObject.classList.add('manual-mode');
      }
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
      // Lock the tracker onto whatever the shoe was dropped on (the foot).
      this.captureTemplate();
    };

    // Mouse-wheel over the preview resizes the shoe (desktop convenience).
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

  onPoseResults(results) {
    this.lastLandmarks = results.poseLandmarks || null;
    this.bodyDetected = !!this.lastLandmarks;
    if (this.ctx && this.canvas) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    // Always draw the detected leg skeleton when we have landmarks but no lock,
    // so the user gets clear feedback on whether the model sees their foot.
    const locked = Date.now() - this.lastTrackAt < 1200;
    if ((this.showPose || !locked) && this.lastLandmarks) this.drawPose(this.lastLandmarks);
    if (this.currentShoe) this.updateFootTracking(this.lastLandmarks);
  }

  getOverlaySize() {
    const box = this.video?.parentElement;
    const w = box?.clientWidth || this.overlayRoot?.clientWidth || 640;
    const h = box?.clientHeight || this.overlayRoot?.clientHeight || 480;
    return { w, h };
  }

  // --- Region tracker (template matching on a downscaled grayscale frame) ---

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

  // Capture a template patch of the video centered under the shoe's foot point
  // so the tracker follows the actual foot the user placed the shoe on.
  captureTemplate() {
    if (!this.manualPlacement) return;
    const gray = this.grabGray();
    if (!gray) return;
    const { w: cw, h: ch } = this.getOverlaySize();
    const sx = this.trackW / cw;
    const sy = this.trackH / ch;
    // Foot is a little below the shoe object's anchor point.
    const cx = Math.round(this.manualPlacement.x * sx);
    const cy = Math.round((this.manualPlacement.y + this.manualPlacement.shoeH * 0.1) * sy);
    const tw = 34;
    const th = 26;
    const x0 = Math.max(0, Math.min(this.trackW - tw, cx - (tw >> 1)));
    const y0 = Math.max(0, Math.min(this.trackH - th, cy - (th >> 1)));
    const data = new Uint8ClampedArray(tw * th);
    for (let y = 0; y < th; y++) {
      for (let x = 0; x < tw; x++) {
        data[y * tw + x] = gray[(y0 + y) * this.trackW + (x0 + x)];
      }
    }
    this.template = { data, tw, th, cx: x0 + (tw >> 1), cy: y0 + (th >> 1) };
    this.regionActive = true;
  }

  regionTrackStep() {
    if (!this.template || !this.manualPlacement) return;
    const gray = this.grabGray();
    if (!gray) return;
    const { data, tw, th } = this.template;
    const R = 12;
    let best = Infinity, bestDx = 0, bestDy = 0;
    const baseX = this.template.cx - (tw >> 1);
    const baseY = this.template.cy - (th >> 1);
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        const ox = baseX + dx;
        const oy = baseY + dy;
        if (ox < 0 || oy < 0 || ox + tw > this.trackW || oy + th > this.trackH) continue;
        let sad = 0;
        // Sub-sample every 2px for speed; enough for a robust match.
        for (let y = 0; y < th; y += 2) {
          const trow = y * tw;
          const grow = (oy + y) * this.trackW + ox;
          for (let x = 0; x < tw; x += 2) {
            sad += Math.abs(data[trow + x] - gray[grow + x]);
            if (sad >= best) break;
          }
          if (sad >= best) break;
        }
        if (sad < best) { best = sad; bestDx = dx; bestDy = dy; }
      }
    }
    const samples = Math.ceil(th / 2) * Math.ceil(tw / 2);
    const avgSad = best / samples;
    // Only accept confident matches; otherwise hold still (likely occlusion).
    if (avgSad > 34) return;

    const { w: cw, h: ch } = this.getOverlaySize();
    this.manualPlacement.x += bestDx * (cw / this.trackW);
    this.manualPlacement.y += bestDy * (ch / this.trackH);
    this.manualPlacement.x = Math.max(0, Math.min(cw, this.manualPlacement.x));
    this.manualPlacement.y = Math.max(0, Math.min(ch, this.manualPlacement.y));

    // Recenter and refresh the template at the new spot so it keeps following
    // the foot as its appearance changes.
    this.template.cx += bestDx;
    this.template.cy += bestDy;
    this.captureTemplate();
  }

  footPositionFromPose(landmarks, side) {
    const isLeft = side === 'left';
    const ki = isLeft ? this.landmarks.LEFT_KNEE : this.landmarks.RIGHT_KNEE;
    const ai = isLeft ? this.landmarks.LEFT_ANKLE : this.landmarks.RIGHT_ANKLE;
    const hi = isLeft ? this.landmarks.LEFT_HEEL : this.landmarks.RIGHT_HEEL;
    const fi = isLeft ? this.landmarks.LEFT_FOOT_INDEX : this.landmarks.RIGHT_FOOT_INDEX;

    const knee = landmarks[ki];
    const ankle = landmarks[ai];
    const heel = landmarks[hi];
    const toe = landmarks[fi];

    const { w, h } = this.getOverlaySize();
    const map = getVideoCoverMapping(this.video, w, h);
    const visMin = 0.02;

    const footPts = [ankle, heel, toe].filter(p => landmarkVisible(p, visMin));
    if (footPts.length === 0 && !landmarkVisible(knee, 0.05)) return null;

    let nx, ny;
    if (heel && toe && landmarkVisible(heel, visMin) && landmarkVisible(toe, visMin)) {
      nx = (heel.x + toe.x) / 2;
      ny = Math.max(heel.y, toe.y);
    } else if (ankle && landmarkVisible(ankle, visMin)) {
      nx = ankle.x;
      ny = ankle.y;
    } else if (knee && landmarkVisible(knee, 0.05)) {
      nx = knee.x;
      ny = knee.y + 0.12;
    } else {
      return null;
    }

    const pos = landmarkToContainer({ x: nx, y: ny }, map, w, this.isMirrored);

    // Foot direction, most robust first: ankle→toe (28→32), then heel→toe, then
    // knee→ankle as a last resort. This drives the shoe's rotation to follow the
    // way the foot points.
    let angle = 0;
    if (ankle && toe && landmarkVisible(ankle, visMin) && landmarkVisible(toe, visMin)) {
      angle = Math.atan2(toe.y - ankle.y, toe.x - ankle.x) * (180 / Math.PI);
      if (this.isMirrored) angle = -angle;
    } else if (heel && toe && landmarkVisible(heel, visMin) && landmarkVisible(toe, visMin)) {
      angle = Math.atan2(toe.y - heel.y, toe.x - heel.x) * (180 / Math.PI);
      if (this.isMirrored) angle = -angle;
    } else if (knee && ankle && landmarkVisible(knee, 0.05) && landmarkVisible(ankle, visMin)) {
      angle = Math.atan2(ankle.y - knee.y, ankle.x - knee.x) * (180 / Math.PI);
      if (this.isMirrored) angle = -angle;
    }

    let footLen = 0.08;
    if (heel && toe && landmarkVisible(heel, visMin) && landmarkVisible(toe, visMin)) {
      footLen = Math.hypot(toe.x - heel.x, toe.y - heel.y);
    } else if (ankle && knee && landmarkVisible(ankle, visMin)) {
      footLen = Math.hypot(ankle.x - knee.x, ankle.y - knee.y) * 0.45;
    }

    const scale = Math.min(Math.max(footLen * 7.5, 0.55), 1.8);
    const shoeW = Math.max(110 * scale, 90);
    const shoeH = Math.max(52 * scale, 44);

    // Approximate foot pitch (toe pointing toward/away from the camera) from
    // the relative depth of heel vs toe. MediaPipe's z is experimental/noisy,
    // so this is clamped small and heavily smoothed downstream — enough to
    // replace the old velocity-driven fake tilt with something tied to the
    // foot's actual orientation instead of how fast it moved on screen.
    let pitch = 0;
    if (heel && toe && typeof heel.z === 'number' && typeof toe.z === 'number' &&
        landmarkVisible(heel, visMin) && landmarkVisible(toe, visMin)) {
      const dz = toe.z - heel.z;
      pitch = Math.max(-14, Math.min(14, dz * 40));
    }

    return { x: pos.x, y: pos.y, shoeW, shoeH, angle, pitch, tracked: true };
  }

  pickBestFoot(landmarks) {
    const preferred = this.shoeOnFoot;
    const prefFoot = this.footPositionFromPose(landmarks, preferred);
    if (prefFoot) return preferred;

    const scores = ['left', 'right'].map(side => {
      const isLeft = side === 'left';
      const ki = isLeft ? this.landmarks.LEFT_KNEE : this.landmarks.RIGHT_KNEE;
      const ai = isLeft ? this.landmarks.LEFT_ANKLE : this.landmarks.RIGHT_ANKLE;
      const hi = isLeft ? this.landmarks.LEFT_HEEL : this.landmarks.RIGHT_HEEL;
      const fi = isLeft ? this.landmarks.LEFT_FOOT_INDEX : this.landmarks.RIGHT_FOOT_INDEX;
      const pts = [landmarks[ki], landmarks[ai], landmarks[hi], landmarks[fi]].filter(Boolean);
      const vis = pts.reduce((s, p) => s + (p.visibility ?? 0.35), 0);
      return { side, vis };
    });
    scores.sort((a, b) => b.vis - a.vis);
    return scores[0].vis > 0.15 ? scores[0].side : null;
  }

  smoothFootPosition(foot) {
    if (!foot) {
      this.lostTrackFrames++;
      if (this.lostTrackFrames > 10) {
        this.smoothFoot = null;
        Object.values(this.footFilters).forEach(f => f.reset());
      }
      return this.smoothFoot;
    }
    this.lostTrackFrames = 0;
    const t = performance.now();
    const x = this.footFilters.x.filter(foot.x, t);
    const y = this.footFilters.y.filter(foot.y, t);
    const shoeW = this.footFilters.w.filter(foot.shoeW, t);
    const shoeH = this.footFilters.h.filter(foot.shoeH, t);
    const pitch = this.footFilters.pitch.filter(foot.pitch || 0, t);
    const angle = this.smoothFoot
      ? smoothAngleDeg(this.smoothFoot.angle, foot.angle, 0.35)
      : foot.angle;
    this.smoothFoot = { x, y, shoeW, shoeH, angle, pitch, tracked: true };
    return this.smoothFoot;
  }

  updateFootTracking(landmarks) {
    if (!this.shoeSpriteReady) return;
    if (!this.shoeCanvas && !this.shoeImg) this.ensureShoeElement();

    let foot = null;
    if (landmarks) {
      const side = this.pickBestFoot(landmarks) || this.shoeOnFoot;
      foot = this.footPositionFromPose(landmarks, side);
      if (!foot) {
        const other = side === 'left' ? 'right' : 'left';
        foot = this.footPositionFromPose(landmarks, other);
      }
    }

    const smoothed = this.smoothFootPosition(foot);
    if (smoothed) {
      this.lastTrackAt = Date.now();
      this.manualPlacement = null;
      this.regionActive = false;  // pose lock supersedes region tracking
      if (this.shoeObject) {
        this.shoeObject.style.display = 'block';
        this.shoeObject.classList.remove('manual-mode');
      }
      this.applyFootToShoe(smoothed);
    }
  }

  applyFootToShoe(foot) {
    if ((!this.shoeCanvas && !this.shoeImg) || !this.shoeObject || !foot) return;
    const prev = this.lastFoot || foot;
    const dx = foot.x - prev.x;
    const dy = foot.y - prev.y;
    this.lastFoot = { ...foot };

    const speed = Math.min(Math.hypot(dx, dy), 26);
    // Pitch (toe up/down) now comes from the foot's actual pose depth, not
    // from how fast it moved on screen — a moving-but-flat foot no longer
    // fake-tilts. Movement still contributes a small roll/pop for liveliness.
    const tiltX = foot.pitch || 0;
    const tiltY = Math.max(-8, Math.min(8, dx * 0.8));
    const pop = 1 + Math.min(speed / 80, 0.08);

    this.shoeObject.style.left = `${foot.x - foot.shoeW / 2}px`;
    this.shoeObject.style.top = `${foot.y - foot.shoeH * 0.88}px`;
    this.shoeObject.style.width = `${foot.shoeW}px`;
    this.shoeObject.style.height = `${foot.shoeH}px`;
    this.shoeObject.style.transform = `perspective(700px) rotateZ(${foot.angle}deg) rotateX(${tiltX}deg) rotateY(${tiltY}deg) scale(${pop})`;

    const sprite = this.shoeCanvas || this.shoeImg;
    sprite.style.width = '100%';
    sprite.style.height = '100%';
    sprite.style.left = '0';
    sprite.style.top = '0';
    sprite.style.transform = 'none';
    sprite.style.objectFit = 'contain';

    if (this.shadowEl) {
      const shadowScale = Math.max(0.7, Math.min(1.3, foot.shoeW / 170));
      this.shadowEl.style.transform = `translate(-50%, 0) scale(${shadowScale})`;
      this.shadowEl.style.opacity = `${Math.max(0.2, 0.5 - Math.abs(tiltX) * 0.01)}`;
    }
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
      if (!landmarkVisible(p, 0.05)) return;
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
