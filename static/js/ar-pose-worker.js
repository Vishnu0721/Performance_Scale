import {
  FilesetResolver,
  PoseLandmarker
} from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/vision_bundle.mjs';

const WASM_ROOT = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm';
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';

let landmarker = null;

async function initialize() {
  const fileset = await FilesetResolver.forVisionTasks(WASM_ROOT);
  const base = {
    baseOptions: { modelAssetPath: MODEL_URL, delegate: 'GPU' },
    runningMode: 'VIDEO',
    numPoses: 1,
    minPoseDetectionConfidence: 0.45,
    minPosePresenceConfidence: 0.45,
    minTrackingConfidence: 0.45,
    outputSegmentationMasks: true
  };
  try {
    landmarker = await PoseLandmarker.createFromOptions(fileset, base);
  } catch (_) {
    base.baseOptions.delegate = 'CPU';
    landmarker = await PoseLandmarker.createFromOptions(fileset, base);
  }
  postMessage({ type: 'ready' });
}

self.onmessage = (event) => {
  if (event.data?.type !== 'detect' || !landmarker) return;
  const { bitmap, timestamp, requestId } = event.data;
  const startedAt = performance.now();
  try {
    const result = landmarker.detectForVideo(bitmap, timestamp);
    const mask = result?.segmentationMasks?.[0];
    let maskData = null;
    let maskWidth = 0;
    let maskHeight = 0;
    if (mask) {
      maskWidth = mask.width;
      maskHeight = mask.height;
      maskData = new Float32Array(mask.getAsFloat32Array());
      mask.close?.();
    }
    const message = {
      type: 'result',
      requestId,
      latencyMs: performance.now() - startedAt,
      landmarks: result?.landmarks || [],
      worldLandmarks: result?.worldLandmarks || [],
      maskWidth,
      maskHeight,
      maskData
    };
    postMessage(message, maskData ? [maskData.buffer] : []);
  } catch (error) {
    postMessage({
      type: 'detect-error',
      requestId,
      message: error?.message || String(error)
    });
  } finally {
    bitmap?.close?.();
  }
};

initialize().catch((error) => {
  postMessage({ type: 'init-error', message: error?.message || String(error) });
});
