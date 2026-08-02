from flask import Flask, render_template, jsonify, request
import serial
import time
import threading
import re
import os
import json
import sqlite3
from copy import deepcopy
from pathlib import Path

app = Flask(__name__)

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = Path(os.environ.get("DB_PATH", BASE_DIR / "data" / "performance_scale.db"))
SHOES_PATH = BASE_DIR / "shoes.json"

SERIAL_PORT_ENV = os.environ.get("SERIAL_PORT", "").strip()
BAUDRATE = int(os.environ.get("SERIAL_BAUD", "9600"))
FLASK_HOST = os.environ.get("FLASK_HOST", "0.0.0.0")
FLASK_PORT = int(os.environ.get("FLASK_PORT", "5000"))
FLASK_DEBUG = os.environ.get("FLASK_DEBUG", "false").lower() in ("1", "true", "yes")
MEASUREMENT_LOG_INTERVAL = float(os.environ.get("MEASUREMENT_LOG_INTERVAL", "30"))
_last_good_port = None


def detect_serial_port():
    """Prefer SERIAL_PORT env, else Arduino USB, else last working port."""
    global _last_good_port
    if SERIAL_PORT_ENV:
        return SERIAL_PORT_ENV
    try:
        from serial.tools import list_ports
    except ImportError:
        return _last_good_port or "COM4"
    ports = list(list_ports.comports())
    arduino, usb_serial, other = [], [], []
    for p in ports:
        blob = f"{p.description} {p.hwid}".lower()
        if "arduino" in blob:
            arduino.append(p.device)
        elif any(k in blob for k in ("usb serial", "ch340", "ch9102", "cp210", "ftdi")):
            usb_serial.append(p.device)
        elif str(p.device).upper().startswith("COM"):
            other.append(p.device)
    for group in (arduino, usb_serial, other):
        if group:
            return group[0]
    return _last_good_port or "COM4"


SERIAL_PORT = detect_serial_port()

# Must match SENSOR_HEIGHT_CM in the Arduino sketch. When the ultrasonic echo
# fails, the sketch used to report height = mount height (distance 0) — treat
# that empty-scale reading as invalid on the server too.
SENSOR_MOUNT_CM = float(os.environ.get("SENSOR_MOUNT_CM", "180"))

latest = {
    "height_cm": 0.0,
    "weight_kg": 0.0,
    "timestamp": "No data yet",
    "status": f"Waiting for Arduino on {SERIAL_PORT}...",
    "connected": False,
    "last_line": "",
    "serial_port": SERIAL_PORT,
}

ser = None
_serial_lock = threading.Lock()
_db_lock = threading.Lock()
_last_logged_at = 0.0

BMI_MAPPINGS = {
    "UNDERWEIGHT": {
        "weightPriority": "lightweight",
        "cushioningLevel": "medium",
        "description": "Lightweight shoes for agility and speed",
    },
    "NORMAL": {
        "weightPriority": "balanced",
        "cushioningLevel": "balanced",
        "description": "Balanced shoes for optimal performance",
    },
    "OVERWEIGHT": {
        "weightPriority": "supportive",
        "cushioningLevel": "high",
        "description": "Supportive shoes with extra cushioning",
    },
    "OBESE": {
        "weightPriority": "maximum-support",
        "cushioningLevel": "maximum",
        "description": "Maximum cushioning and stability shoes",
    },
}

SPEED_ROLES = {"striker", "winger", "sprint", "point-guard", "fast-bowler"}
STABILITY_ROLES = {"goalkeeper", "defender", "center", "wicket-keeper", "power-forward"}
ENDURANCE_ROLES = {"midfielder", "marathon", "long-distance", "all-rounder", "baseline-player"}


def load_shoe_database():
    with open(SHOES_PATH, encoding="utf-8") as f:
        raw = json.load(f)
    return {
        sport: [s for s in shoes if s.get("brand", "").lower() == "adidas"]
        for sport, shoes in raw.items()
    }


_shoe_cache = {"mtime": None, "data": None}


def get_shoe_database():
    """Reload shoes.json when the file changes so a server restart is not required."""
    mtime = SHOES_PATH.stat().st_mtime if SHOES_PATH.exists() else 0
    if _shoe_cache["mtime"] != mtime or _shoe_cache["data"] is None:
        _shoe_cache["data"] = load_shoe_database()
        _shoe_cache["mtime"] = mtime
    return _shoe_cache["data"]


def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with _db_lock:
        conn = get_db()
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS measurements (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                height_cm REAL NOT NULL,
                weight_kg REAL NOT NULL,
                bmi REAL NOT NULL,
                category TEXT NOT NULL,
                recorded_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS profiles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                height REAL NOT NULL,
                weight REAL NOT NULL,
                bmi REAL NOT NULL,
                category TEXT NOT NULL,
                saved_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sports_profiles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                gender TEXT NOT NULL,
                sport TEXT NOT NULL,
                brand TEXT NOT NULL,
                role TEXT,
                skill TEXT NOT NULL,
                surface TEXT NOT NULL,
                injury_history INTEGER NOT NULL,
                age INTEGER NOT NULL,
                height REAL,
                weight REAL,
                bmi REAL,
                bmi_category TEXT,
                saved_at TEXT NOT NULL
            );
            """
        )
        conn.commit()
        conn.close()


def calculate_bmi(height_cm, weight_kg):
    if height_cm > 50 and weight_kg > 5:
        bmi = round(weight_kg / ((height_cm / 100) ** 2), 1)
        if bmi < 18.5:
            category = "UNDERWEIGHT"
        elif bmi < 25:
            category = "NORMAL"
        elif bmi < 30:
            category = "OVERWEIGHT"
        else:
            category = "OBESE"
        return bmi, category
    return 0.0, "NO DATA"


def log_measurement(height_cm, weight_kg, bmi, category):
    global _last_logged_at
    now = time.time()
    if now - _last_logged_at < MEASUREMENT_LOG_INTERVAL:
        return
    _last_logged_at = now
    with _db_lock:
        conn = get_db()
        conn.execute(
            "INSERT INTO measurements (height_cm, weight_kg, bmi, category, recorded_at) VALUES (?, ?, ?, ?, ?)",
            (height_cm, weight_kg, bmi, category, time.strftime("%Y-%m-%d %H:%M:%S")),
        )
        conn.commit()
        conn.close()


def parse_line(line):
    if not line:
        return None, None

    if line.startswith("{"):
        try:
            payload = json.loads(line)
            height = float(payload.get("height_cm", payload.get("height", 0)))
            weight = float(payload.get("weight_kg", payload.get("weight", 0)))
            return height, weight
        except (json.JSONDecodeError, TypeError, ValueError):
            pass

    try:
        h_match = re.search(r"Height:\s*([0-9.]+)", line)
        w_match = re.search(r"Weight:\s*([0-9.-]+)", line)
        height = float(h_match.group(1)) if h_match else None
        weight = float(w_match.group(1)) if w_match else None
        return height, weight
    except (ValueError, AttributeError):
        return None, None


def sanitize_measurement(height, weight):
    """Drop known bogus empty-scale height (mount height with no weight)."""
    if height is None or weight is None:
        return height, weight
    # Firmware no-echo bug: distance=0 → height == SENSOR_MOUNT_CM.
    if abs(weight) < 0.5 and abs(height - SENSOR_MOUNT_CM) < 0.15:
        return 0.0, 0.0
    if height < 50 or height > 220:
        height = 0.0
    return height, weight


def read_serial():
    global ser, latest, SERIAL_PORT, _last_good_port

    while True:
        try:
            with _serial_lock:
                if ser is None or not ser.is_open:
                    SERIAL_PORT = detect_serial_port()
                    latest["status"] = f"Opening {SERIAL_PORT}..."
                    latest["serial_port"] = SERIAL_PORT
                    ser = serial.Serial(SERIAL_PORT, BAUDRATE, timeout=1.5)
                    time.sleep(2.5)
                    _last_good_port = SERIAL_PORT
                    latest["status"] = f"Connected on {SERIAL_PORT}"
                    latest["connected"] = True

            if ser.in_waiting > 0:
                line = ser.readline().decode("utf-8", errors="ignore").strip()
                if not line:
                    continue
                latest["last_line"] = line[:200]

                # Skip boot banners; only parse measurement lines.
                if "Height:" not in line and not line.startswith("{"):
                    continue

                height, weight = parse_line(line)
                if height is not None and weight is not None:
                    height, weight = sanitize_measurement(height, weight)
                    height = round(height, 1)
                    weight = round(weight, 1)
                    bmi, category = calculate_bmi(height, weight)
                    latest["height_cm"] = height
                    latest["weight_kg"] = weight
                    latest["timestamp"] = time.strftime("%Y-%m-%d %H:%M:%S")
                    if abs(weight) < 0.5 and height <= 0:
                        latest["status"] = f"Connected on {SERIAL_PORT} — stand under sensor / on scale"
                    else:
                        latest["status"] = f"Receiving data on {SERIAL_PORT}"
                    latest["connected"] = True
                    if bmi > 0:
                        log_measurement(height, weight, bmi, category)

        except serial.SerialException as e:
            latest["status"] = f"Serial error on {SERIAL_PORT}: {e}"
            latest["connected"] = False
            with _serial_lock:
                if ser and ser.is_open:
                    ser.close()
                ser = None
            time.sleep(3)
        except Exception as e:
            latest["status"] = f"Unexpected error: {e}"
            latest["connected"] = False
            time.sleep(1)


def get_weight_class_bonus(shoe, bmi_category):
    mapping = BMI_MAPPINGS.get(bmi_category)
    if not mapping:
        return 0
    priority = mapping["weightPriority"]
    wc = shoe.get("weightClass", "")
    if priority == "lightweight" and wc == "lightweight":
        return 15
    if priority == "maximum-support" and wc == "heavy":
        return 15
    if priority == "supportive" and wc in ("heavy", "medium"):
        return 12
    if priority == "balanced":
        return 12 if wc == "medium" else 8
    return 5


def get_skill_bonus(shoe, skill):
    if not skill:
        return 0
    cushioning = shoe.get("cushioning", 0)
    stability = shoe.get("stability", 0)
    grip = shoe.get("grip", 0)
    durability = shoe.get("durability", 0)
    weight_class = shoe.get("weightClass", "")
    bonuses = {
        "beginner": 8 if cushioning >= 8 else (6 if stability >= 8 else 3),
        "intermediate": 7 if cushioning >= 7 and grip >= 7 else 4,
        "advanced": 8 if grip >= 8 else (6 if durability >= 8 else 4),
        "professional": 10 if weight_class == "lightweight" and grip >= 8 else 5,
    }
    return bonuses.get(skill, 0)


def get_age_bonus(shoe, age):
    cushioning = shoe.get("cushioning", 0)
    stability = shoe.get("stability", 0)
    durability = shoe.get("durability", 0)
    if age < 18:
        return 5 if durability >= 8 else 2
    if age >= 40:
        return 8 if cushioning >= 8 else (6 if stability >= 8 else 3)
    if age >= 30:
        return 5 if cushioning >= 7 else 3
    return 4


def get_role_bonus(shoe, role, sport):
    if not role:
        return 0
    weight_class = shoe.get("weightClass", "")
    grip = shoe.get("grip", 0)
    stability = shoe.get("stability", 0)
    cushioning = shoe.get("cushioning", 0)
    durability = shoe.get("durability", 0)
    injury = shoe.get("injuryPrevention", False)
    if role in SPEED_ROLES:
        return 6 if weight_class == "lightweight" else (4 if grip >= 8 else 2)
    if role in STABILITY_ROLES:
        return 6 if stability >= 8 else (5 if injury else 2)
    if role in ENDURANCE_ROLES:
        return 6 if cushioning >= 8 and durability >= 7 else 3
    if sport == "running" and role == "trail-running":
        return 5 if grip >= 8 else 2
    return 2


def calculate_match_percentage(shoe, profile):
    score = 0
    bmi_category = profile.get("bmiCategory", "")
    if bmi_category in shoe.get("bmiCategories", []):
        score += 25
    else:
        score += 6

    if profile.get("surface") in shoe.get("surfaces", []):
        score += 20
    else:
        score += 4

    if shoe.get("sport") == profile.get("sport"):
        score += 10
    if shoe.get("gender") == profile.get("gender"):
        score += 5
    if shoe.get("brand", "").lower() == profile.get("brand", "").lower():
        score += 5

    score += get_weight_class_bonus(shoe, bmi_category)

    mapping = BMI_MAPPINGS.get(bmi_category)
    cushioning = shoe.get("cushioning", 0)
    if mapping:
        level = mapping["cushioningLevel"]
        if level in ("maximum", "high"):
            score += min(8, cushioning)
        elif level == "medium":
            score += max(0, 6 - abs(cushioning - 7))
        else:
            score += 6 if cushioning >= 7 else 3

    score += get_skill_bonus(shoe, profile.get("skill"))
    score += get_age_bonus(shoe, profile.get("age") or 25)
    score += get_role_bonus(shoe, profile.get("role"), profile.get("sport"))

    if profile.get("injuryHistory"):
        if shoe.get("injuryPrevention"):
            score += 10
        elif cushioning >= 8 and shoe.get("stability", 0) >= 8:
            score += 5

    score += (shoe.get("rating", 0) / 5) * 5
    return min(99, max(35, round(score)))


def gender_design_label(gender):
    g = normalize_gender(gender)
    if g == "male":
        return "Men's specific design"
    if g == "female":
        return "Women's specific design"
    if g == "unisex":
        return "Unisex fit for all athletes"
    return "Performance-tuned design"


def get_match_details(shoe, profile):
    details = [
        gender_design_label(shoe.get("gender")),
        f"{shoe.get('brand')} performance technology",
    ]
    bmi_category = profile.get("bmiCategory", "")
    if bmi_category in shoe.get("bmiCategories", []):
        details.append(f"Perfect for {bmi_category.lower()} BMI")
    if profile.get("surface") in shoe.get("surfaces", []):
        details.append(f"Optimized for {profile.get('surface')}")
    if shoe.get("injuryPrevention") and profile.get("injuryHistory"):
        details.append("Enhanced injury prevention")
    return details[:3]


def get_key_benefits(shoe, profile):
    benefits = list(shoe.get("features", []))
    bmi_category = profile.get("bmiCategory", "")
    mapping = BMI_MAPPINGS.get(bmi_category)
    if mapping:
        benefits.append(mapping["description"])
    skill = profile.get("skill")
    if skill == "professional" and shoe.get("weightClass") == "lightweight":
        benefits.append("Performance tuned for competitive play")
    elif skill == "beginner" and shoe.get("cushioning", 0) >= 8:
        benefits.append("Forgiving cushioning for new athletes")
    if profile.get("role"):
        benefits.append(f"Suited for {profile.get('role').replace('-', ' ')} role")
    if shoe.get("injuryPrevention") and profile.get("injuryHistory"):
        benefits.append("Injury prevention focus")
    shoe_gender = normalize_gender(shoe.get("gender"))
    if shoe_gender == "unisex":
        benefits.append("Unisex fit")
    elif shoe_gender == normalize_gender(profile.get("gender")):
        benefits.append("Gender-specific fit")
    seen = []
    for item in benefits:
        if item not in seen:
            seen.append(item)
    return seen[:4]


def get_explanation_scores(shoe, profile):
    bmi_category = profile.get("bmiCategory", "")
    injury = profile.get("injuryHistory", False)
    cushioning = shoe.get("cushioning", 0) * 10
    stability = shoe.get("stability", 0) * 10
    grip = shoe.get("grip", 0) * 10
    durability = shoe.get("durability", 0) * 10

    if bmi_category in ("OVERWEIGHT", "OBESE"):
        cushioning = min(95, cushioning + 15)
        stability = min(95, stability + 10)
    elif bmi_category == "UNDERWEIGHT":
        grip = min(95, grip + 10)

    if injury:
        cushioning = min(95, cushioning + 10)
        stability = min(95, stability + 15)

    wc = shoe.get("weightClass", "")
    if bmi_category == "UNDERWEIGHT":
        weight_score = 90 if wc == "lightweight" else (70 if wc == "medium" else 50)
    elif bmi_category == "OBESE":
        weight_score = 90 if wc == "heavy" else (70 if wc == "medium" else 50)
    else:
        weight_score = 85 if wc == "medium" else 75

    if injury and wc == "heavy":
        weight_score = min(95, weight_score + 10)

    return {
        "cushioning": round(cushioning),
        "stability": round(stability),
        "grip": round(grip),
        "durability": round(durability),
        "weight": weight_score,
    }


def get_fallback_recommendations(sport, gender, brand):
    sport_shoes = get_shoe_database().get(sport, [])
    filtered = [
        s
        for s in sport_shoes
        if gender_matches(s.get("gender"), gender) and s.get("brand", "").lower() == brand.lower()
    ]
    if not filtered:
        filtered = [s for s in sport_shoes if gender_matches(s.get("gender"), gender)]
    if not filtered:
        filtered = sport_shoes[:3]

    filtered = sorted(filtered, key=lambda s: s.get("id", 0), reverse=True)[:3]
    results = []
    for shoe in filtered:
        copy = deepcopy(shoe)
        copy["match_percentage"] = 70 + (copy.get("id", 0) % 5)
        copy["is_best_match"] = False
        copy["is_closest_match"] = False
        copy["match_details"] = ["General recommendation", "Popular choice for this sport"]
        copy["key_benefits"] = copy.get("features", [])[:3]
        copy["explanation"] = {"cushioning": 70, "stability": 70, "grip": 70, "durability": 70, "weight": 70}
        results.append(copy)
    return results


def get_fallback_shoes(sport, gender, brand, count, exclude_ids):
    sport_shoes = get_shoe_database().get(sport, [])
    return [
        s
        for s in sport_shoes
        if gender_matches(s.get("gender"), gender)
        and s.get("brand", "").lower() == brand.lower()
        and s.get("id") not in exclude_ids
    ][:count]


def normalize_gender(value):
    v = (value or "").strip().lower()
    if v in ("female", "women", "woman", "girls", "girl"):
        return "female"
    if v in ("male", "men", "man", "boys", "boy"):
        return "male"
    if "unisex" in v:
        return "unisex"
    return v


def gender_matches(shoe_gender, selected_gender):
    shoe = normalize_gender(shoe_gender)
    selected = normalize_gender(selected_gender)
    if not selected:
        return True
    if shoe == "unisex":
        return selected in ("male", "female", "unisex")
    return shoe == selected


def get_recommendations(profile):
    sport = profile.get("sport")
    bmi_category = profile.get("bmiCategory")
    surface = profile.get("surface")
    gender = profile.get("gender")
    brand = profile.get("brand")

    if not all([sport, bmi_category, surface, gender, brand]):
        return get_fallback_recommendations(sport, gender, brand)

    sport_shoes = get_shoe_database().get(sport, [])
    if not sport_shoes:
        return get_fallback_recommendations(sport, gender, brand)

    candidates = [
        s
        for s in sport_shoes
        if gender_matches(s.get("gender"), gender) and s.get("brand", "").lower() == brand.lower()
    ]
    if not candidates:
        return get_fallback_recommendations(sport, gender, brand)

    scored = []
    for shoe in candidates:
        copy = deepcopy(shoe)
        copy["match_score"] = calculate_match_percentage(copy, profile)
        scored.append(copy)
    scored.sort(key=lambda s: s["match_score"], reverse=True)

    top_shoes = []
    seen_ids = set()
    for shoe in scored:
        if len(top_shoes) >= 3:
            break
        if shoe["id"] not in seen_ids:
            seen_ids.add(shoe["id"])
            top_shoes.append(shoe)

    if len(top_shoes) < 3:
        padding = get_fallback_shoes(sport, gender, brand, 3 - len(top_shoes), seen_ids)
        for shoe in padding:
            copy = deepcopy(shoe)
            copy["match_score"] = calculate_match_percentage(copy, profile)
            top_shoes.append(copy)
        top_shoes.sort(key=lambda s: s["match_score"], reverse=True)

    results = []
    for index, shoe in enumerate(top_shoes[:3]):
        shoe["match_percentage"] = shoe["match_score"]
        shoe["is_best_match"] = index == 0
        shoe["is_closest_match"] = index == 1
        shoe["match_details"] = get_match_details(shoe, profile)
        shoe["key_benefits"] = get_key_benefits(shoe, profile)
        shoe["explanation"] = get_explanation_scores(shoe, profile)
        results.append(shoe)
    return results


def build_payload():
    height = latest["height_cm"]
    weight = latest["weight_kg"]
    bmi, category = calculate_bmi(height, weight)
    return {
        "height": round(height, 1),
        "weight": round(weight, 1),
        "bmi": bmi,
        "category": category,
        "timestamp": latest["timestamp"],
        "status": latest["status"],
        "connected": latest["connected"],
        "serial_port": latest.get("serial_port") or SERIAL_PORT,
        "last_line": latest.get("last_line") or "",
    }


init_db()


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/biometrics")
def biometrics():
    return render_template("biometrics.html")


@app.route("/data")
def get_data():
    return jsonify(build_payload())


@app.route("/health")
def health():
    payload = build_payload()
    return jsonify({
        "ok": True,
        "serial_port": SERIAL_PORT,
        "serial_connected": payload["connected"],
        "status": payload["status"],
        "shoe_count": sum(len(v) for v in get_shoe_database().values()),
    })


@app.route("/api/recommendations", methods=["POST"])
def api_recommendations():
    profile = request.get_json(silent=True)
    if not profile:
        return jsonify({"error": "JSON body required"}), 400
    recommendations = get_recommendations(profile)
    return jsonify({"recommendations": recommendations, "count": len(recommendations)})


@app.route("/api/measurements/history")
def api_measurement_history():
    limit = min(int(request.args.get("limit", 50)), 200)
    with _db_lock:
        conn = get_db()
        rows = conn.execute(
            "SELECT id, height_cm, weight_kg, bmi, category, recorded_at FROM measurements ORDER BY id DESC LIMIT ?",
            (limit,),
        ).fetchall()
        conn.close()
    return jsonify({"measurements": [dict(row) for row in rows]})


@app.route("/api/profile", methods=["GET", "POST"])
def api_profile():
    if request.method == "GET":
        with _db_lock:
            conn = get_db()
            row = conn.execute(
                "SELECT height, weight, bmi, category, saved_at FROM profiles ORDER BY id DESC LIMIT 1"
            ).fetchone()
            conn.close()
        if not row:
            return jsonify({"profile": None})
        return jsonify({"profile": dict(row)})

    data = request.get_json(silent=True)
    if not data:
        return jsonify({"error": "JSON body required"}), 400

    height = float(data.get("height", 0))
    weight = float(data.get("weight", 0))
    bmi = float(data.get("bmi", 0))
    category = data.get("category", "NO DATA")
    if height <= 50 or weight <= 5:
        return jsonify({"error": "Invalid height or weight"}), 400

    saved_at = time.strftime("%Y-%m-%d %H:%M:%S")
    with _db_lock:
        conn = get_db()
        conn.execute(
            "INSERT INTO profiles (height, weight, bmi, category, saved_at) VALUES (?, ?, ?, ?, ?)",
            (height, weight, bmi, category, saved_at),
        )
        conn.commit()
        conn.close()
    return jsonify({"ok": True, "saved_at": saved_at})


@app.route("/api/sports-profile", methods=["GET", "POST"])
def api_sports_profile():
    if request.method == "GET":
        with _db_lock:
            conn = get_db()
            row = conn.execute(
                """
                SELECT gender, sport, brand, role, skill, surface, injury_history, age,
                       height, weight, bmi, bmi_category, saved_at
                FROM sports_profiles
                ORDER BY id DESC
                LIMIT 1
                """
            ).fetchone()
            conn.close()
        if not row:
            return jsonify({"profile": None})
        payload = dict(row)
        payload["injury_history"] = bool(payload.get("injury_history", 0))
        return jsonify({"profile": payload})

    data = request.get_json(silent=True)
    if not data:
        return jsonify({"error": "JSON body required"}), 400

    gender = str(data.get("gender", "")).strip().lower()
    sport = str(data.get("sport", "")).strip().lower()
    brand = str(data.get("brand", "adidas")).strip().lower()
    role = str(data.get("role", "")).strip().lower()
    skill = str(data.get("skill", "")).strip().lower()
    surface = str(data.get("surface", "")).strip().lower()
    injury_history = 1 if bool(data.get("injuryHistory", False)) else 0
    age = int(data.get("age", 25))
    height = float(data.get("height", 0)) if data.get("height") is not None else 0.0
    weight = float(data.get("weight", 0)) if data.get("weight") is not None else 0.0
    bmi = float(data.get("bmi", 0)) if data.get("bmi") is not None else 0.0
    bmi_category = str(data.get("bmiCategory", "NO DATA")).strip().upper()

    if not all([gender, sport, brand, skill, surface]):
        return jsonify({"error": "Missing required sports profile fields"}), 400

    saved_at = time.strftime("%Y-%m-%d %H:%M:%S")
    with _db_lock:
        conn = get_db()
        conn.execute(
            """
            INSERT INTO sports_profiles (
                gender, sport, brand, role, skill, surface, injury_history, age,
                height, weight, bmi, bmi_category, saved_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                gender, sport, brand, role, skill, surface, injury_history, age,
                height, weight, bmi, bmi_category, saved_at
            ),
        )
        # Keep biometric snapshot persisted with the sports profile save too.
        if height > 50 and weight > 5:
            conn.execute(
                "INSERT INTO profiles (height, weight, bmi, category, saved_at) VALUES (?, ?, ?, ?, ?)",
                (height, weight, bmi, bmi_category or "NO DATA", saved_at),
            )
        conn.commit()
        conn.close()

    return jsonify({"ok": True, "saved_at": saved_at})


if __name__ == "__main__":
    # Start serial reader only when launching the app (not on `import app`).
    threading.Thread(target=read_serial, daemon=True).start()
    print("\n" + "=" * 70)
    print(" Performance Scale — Arduino BMI Monitor")
    print(f" Serial: {SERIAL_PORT} @ {BAUDRATE} baud")
    print(f" Database: {DB_PATH}")
    print(f" Shoes loaded: {sum(len(v) for v in get_shoe_database().values())}")
    print(f" Open: http://127.0.0.1:{FLASK_PORT}")
    print("=" * 70 + "\n")

    app.run(debug=FLASK_DEBUG, host=FLASK_HOST, port=FLASK_PORT)
