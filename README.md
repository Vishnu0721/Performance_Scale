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
  templates/index.html
```

## Setup

```bash
pip install -r requirements.txt
```

### Configuration (environment variables)

| Variable | Default | Description |
|----------|---------|-------------|
| `SERIAL_PORT` | `COM3` | Arduino serial port |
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
