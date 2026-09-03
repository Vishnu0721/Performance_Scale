# Performance Scale — BMI & Sports Shoe Fitting System

Live height/weight from Arduino sensors, BMI calculation, and personalized sports shoe recommendations.

## Hardware

- **HC-SR04** ultrasonic sensor (height)
- **HX711** load cell (weight)
- Upload `bmi_copy_20251225233505/bmi_copy_20251225233505.ino` to your Arduino

Calibrate `CALIBRATION_FACTOR` and `SENSOR_HEIGHT_CM` in the sketch before use.

## Project Structure

```
BMI/
  app.py              # Flask server, serial I/O, recommendations, SQLite
  shoes.json          # Shoe catalog (74 products)
  requirements.txt
  data/               # SQLite database (created at runtime)
  static/
    css/style.css
    js/app.js
    js/camera.js
    models/ar/          # Generic Phase 1 GLB prototypes for five sports
  templates/index.html
```

## AR Try-On Phase 1–5

**Phase 1 assets:** each sport loads an app-owned generic GLB prototype to
validate Three.js loading, real-world dimensions, heel pivots, toe axes, and
left/right mirroring. These are feasibility models, not exact Adidas products.

**Phase 2 tracking:** try-on uses MediaPipe Tasks Vision PoseLandmarker
(`@mediapipe/tasks-vision@0.10.21`) with confidence-gated ankle/heel/toe locks,
world-landmark pitch/roll when available, and a close-up similarity tracker
(translation + rotation + scale) as recovery when pose landmarks are weak.
Manual drag is recovery-only.

**Phase 3 compositing:** when tracking is locked, a foot-erase layer
inpaints the real foot under the shoe (blur fill + landmark/footprint mask),
and an occlusion canvas redraws the ankle/shin over the shoe collar. Pose
segmentation masks refine occlusion edges when available.

**Phase 4 rendering:** RoomEnvironment IBL + MeshStandard PBR materials,
camera-matched exposure/key lights, WebGL yaw/pitch/roll (not CSS), dynamic
render-buffer aspect, and a soft contact shadow under the sole.

**Phase 5 follow + gates:** pose / close-up-pose / mask re-render every
detect frame (and every rAF from `smoothFoot`); brief coast is frame-based
(≤6 missed detects), not a 500ms time hold. Template SAD is recovery-only
after drag. Runtime monitor for ≥24 FPS, ≤5px jitter, ~500ms reacquire;
adaptive perf mode throttles composite/mask. Run `node test_ar_quality.mjs`.

## Setup

```bash
pip install -r requirements.txt
```

### Configuration (environment variables)

| Variable | Default | Description |
|----------|---------|-------------|
| `SERIAL_PORT` | auto (Arduino) | Arduino serial port; leave unset to auto-detect |

**AR try-on (Phases A–C):** rear camera preferred, shoe hidden until foot lock,
shoe-shaped generic GLB prototypes, heel→toe landmark scale + padded erase.
Hard-refresh after updates. Not a licensed Adidas product model / not physical fit.

| `SERIAL_BAUD` | `9600` | Baud rate |
| `FLASK_HOST` | `0.0.0.0` | Server bind address |
| `FLASK_PORT` | `5000` | Server port |
| `FLASK_DEBUG` | `false` | Flask debug mode |
| `DB_PATH` | `data/performance_scale.db` | SQLite database path |
| `MEASUREMENT_LOG_INTERVAL` | `30` | Seconds between DB logs |

## Run

```bash
python app.py
```

Open **http://127.0.0.1:5000**

1. Stand on the scale — height and weight update every 3 seconds
2. **Save Biometric Profile**
3. Fill sports profile → **Analyze & Get Recommendations**

## API

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/` | GET | Web UI |
| `/data` | GET | Live sensor JSON |
| `/health` | GET | Server + serial status |
| `/api/recommendations` | POST | Shoe recommendations (JSON profile body) |
| `/api/profile` | GET/POST | Latest saved biometric profile |
| `/api/measurements/history` | GET | Measurement history (`?limit=50`) |

### Example: get recommendations

```bash
curl -X POST http://127.0.0.1:5000/api/recommendations \
  -H "Content-Type: application/json" \
  -d "{\"gender\":\"male\",\"sport\":\"running\",\"brand\":\"nike\",\"surface\":\"road\",\"skill\":\"intermediate\",\"bmiCategory\":\"NORMAL\",\"injuryHistory\":false,\"age\":25}"
```
