"""Full integration tests for Performance Scale."""
import json
import os
import struct
import sys
import urllib.error
import urllib.request
from pathlib import Path

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))

REQUIRED_SHOE_KEYS = {
    "id", "name", "brand", "gender", "sport", "price", "image", "link",
    "rating", "bmiCategories", "surfaces", "weightClass", "cushioning",
    "stability", "grip", "durability", "injuryPrevention", "features",
}
VALID_GENDERS = {"male", "female", "unisex"}
VALID_SPORTS = {"football", "running", "cricket", "basketball", "tennis"}
VALID_BMI = {"UNDERWEIGHT", "NORMAL", "OVERWEIGHT", "OBESE"}
VALID_WEIGHT = {"lightweight", "medium", "heavy"}
errors = []
passed = 0


def ok(msg):
    global passed
    passed += 1
    print(f"  OK  {msg}")


def fail(msg):
    errors.append(msg)
    print(f"FAIL  {msg}")


def test_shoes_json():
    print("\n=== shoes.json ===")
    path = BASE / "shoes.json"
    if not path.exists():
        fail("shoes.json missing")
        return
    raw = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        fail("shoes.json root must be object keyed by sport")
        return
    total = 0
    for sport, shoes in raw.items():
        if sport not in VALID_SPORTS:
            fail(f"unknown sport key: {sport}")
        if not isinstance(shoes, list):
            fail(f"{sport} value must be list")
            continue
        total += len(shoes)
        for s in shoes:
            missing = REQUIRED_SHOE_KEYS - set(s.keys())
            if missing:
                fail(f"{s.get('name', '?')}: missing keys {missing}")
            if s.get("gender") not in VALID_GENDERS:
                fail(f"{s.get('name')}: bad gender {s.get('gender')}")
            if s.get("sport") != sport:
                fail(f"{s.get('name')}: sport field {s.get('sport')} != key {sport}")
            if not str(s.get("image", "")).startswith("https://"):
                fail(f"{s.get('name')}: invalid image URL")
            if not str(s.get("link", "")).startswith("https://"):
                fail(f"{s.get('name')}: invalid link URL")
            for cat in s.get("bmiCategories", []):
                if cat not in VALID_BMI:
                    fail(f"{s.get('name')}: bad bmi category {cat}")
            if s.get("weightClass") not in VALID_WEIGHT:
                fail(f"{s.get('name')}: bad weightClass")
            for k in ("cushioning", "stability", "grip", "durability"):
                v = s.get(k)
                if not isinstance(v, (int, float)) or v < 1 or v > 10:
                    fail(f"{s.get('name')}: {k} out of range: {v}")
    if total != 74:
        fail(f"expected 74 shoes, got {total}")
    else:
        ok(f"74 shoes across {len(raw)} sports")


def test_app_module():
    print("\n=== app.py module ===")
    import app as app_module
    db = app_module.get_shoe_database()
    count = sum(len(v) for v in db.values())
    if count != 74:
        fail(f"SHOE_DATABASE has {count} shoes, expected 74")
    else:
        ok(f"get_shoe_database loads {count} Adidas shoes")
    profile = {
        "gender": "male", "sport": "cricket", "brand": "adidas",
        "surface": "grass", "skill": "intermediate", "bmiCategory": "NORMAL",
        "injuryHistory": False, "age": 25, "role": "batsman",
    }
    recs = app_module.get_recommendations(profile)
    if not recs:
        fail("get_recommendations returned empty for cricket/male")
    elif len(recs) > 3:
        fail(f"get_recommendations returned {len(recs)} items, max 3")
    else:
        ok(f"get_recommendations cricket/male -> {len(recs)} shoes")
    for r in recs:
        if "match_percentage" not in r:
            fail("recommendation missing match_percentage")
        if r.get("brand", "").lower() != "adidas":
            fail(f"non-adidas shoe in results: {r.get('name')}")
    if recs:
        ok("recommendation fields valid")
    bmi, cat = app_module.calculate_bmi(175, 70)
    if bmi != 22.9 or cat != "NORMAL":
        fail(f"BMI calc wrong: {bmi} {cat}")
    else:
        ok("calculate_bmi works")
    label = app_module.gender_design_label("unisex")
    if "Unisex" not in label:
        fail(f"gender_design_label unisex: {label}")
    else:
        ok("gender_design_label unisex")


def http_get_html(url):
    req = urllib.request.Request(url)
    with urllib.request.urlopen(req, timeout=10) as resp:
        return resp.status, resp.read().decode(errors="replace")


def http_get(url):
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as resp:
        return resp.status, json.loads(resp.read().decode())


def http_post(url, body):
    data = json.dumps(body).encode()
    req = urllib.request.Request(
        url, data=data,
        headers={"Content-Type": "application/json", "Accept": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        return resp.status, json.loads(resp.read().decode())


def test_http(base):
    print(f"\n=== HTTP API ({base}) ===")
    try:
        status, data = http_get(f"{base}/health")
        if status != 200 or not data.get("ok"):
            fail(f"/health -> {status} {data}")
        elif data.get("shoe_count") != 74:
            fail(f"/health shoe_count={data.get('shoe_count')}")
        else:
            ok("/health")
    except Exception as e:
        fail(f"/health: {e}")
        return
    try:
        status, data = http_get(f"{base}/data")
        if status != 200 or "height" not in data:
            fail(f"/data -> {data}")
        else:
            ok("/data")
    except Exception as e:
        fail(f"/data: {e}")
    try:
        status, _ = http_get_html(f"{base}/")
        if status != 200:
            fail(f"/ -> {status}")
        else:
            ok("/ index page")
    except Exception as e:
        fail(f"/: {e}")
    try:
        status, _ = http_get_html(f"{base}/biometrics")
        if status != 200:
            fail(f"/biometrics -> {status}")
        else:
            ok("/biometrics page")
    except Exception as e:
        fail(f"/biometrics: {e}")
    profile = {
        "gender": "male", "sport": "football", "brand": "adidas",
        "surface": "grass", "skill": "advanced", "bmiCategory": "NORMAL",
        "injuryHistory": False, "age": 22, "role": "striker",
    }
    try:
        status, data = http_post(f"{base}/api/recommendations", profile)
        if status != 200:
            fail(f"/api/recommendations -> {status}")
        elif not data.get("recommendations"):
            fail("recommendations empty for football")
        else:
            ok(f"/api/recommendations -> {data.get('count')} shoes")
    except Exception as e:
        fail(f"/api/recommendations: {e}")
    try:
        status, data = http_post(f"{base}/api/profile", {
            "height": 175, "weight": 70, "bmi": 22.9, "category": "NORMAL",
        })
        if status != 200 or not data.get("ok"):
            fail(f"/api/profile POST -> {data}")
        else:
            ok("/api/profile POST")
        status, data = http_get(f"{base}/api/profile")
        if status != 200 or not data.get("profile"):
            fail("/api/profile GET empty")
        else:
            ok("/api/profile GET")
    except Exception as e:
        fail(f"/api/profile: {e}")
    try:
        status, data = http_get(f"{base}/api/measurements/history?limit=5")
        if status != 200 or "measurements" not in data:
            fail(f"/api/measurements/history -> {data}")
        else:
            ok("/api/measurements/history")
    except Exception as e:
        fail(f"/api/measurements/history: {e}")
    try:
        status, data = http_post(f"{base}/api/sports-profile", {
            "gender": "female", "sport": "tennis", "brand": "adidas",
            "role": "baseline-player", "skill": "intermediate",
            "surface": "hard-court", "injuryHistory": False, "age": 28,
            "height": 165, "weight": 58, "bmi": 21.3, "bmiCategory": "NORMAL",
        })
        if status != 200 or not data.get("ok"):
            fail(f"/api/sports-profile POST -> {data}")
        else:
            ok("/api/sports-profile POST")
        status, data = http_get(f"{base}/api/sports-profile")
        if status != 200 or not data.get("profile"):
            fail("/api/sports-profile GET empty")
        else:
            ok("/api/sports-profile GET")
    except Exception as e:
        fail(f"/api/sports-profile: {e}")
    try:
        status, data = http_post(f"{base}/api/recommendations", {})
        if status != 400:
            fail(f"empty POST should 400, got {status}")
        else:
            ok("/api/recommendations rejects empty body")
    except urllib.error.HTTPError as e:
        if e.code == 400:
            ok("/api/recommendations rejects empty body")
        else:
            fail(f"empty POST unexpected: {e.code}")
    except Exception as e:
        fail(f"empty POST: {e}")


def test_static_assets():
    print("\n=== static / templates ===")
    for rel in [
        "static/css/style.css",
        "static/js/app.js",
        "static/js/camera.js",
        "templates/index.html",
        "templates/biometrics.html",
    ]:
        p = BASE / rel
        if not p.exists():
            fail(f"missing {rel}")
        else:
            ok(rel)
    index = (BASE / "templates/index.html").read_text(encoding="utf-8")
    for el in ["tryOnModal", "getRecommendations", "sportSelect", "tryOnSizeUp", "tryOnRotateLeft", "tryOnOcclusionCanvas"]:
        if el not in index:
            fail(f"index.html missing {el}")
        else:
            ok(f"index.html has {el}")

    camera_js = (BASE / "static/js/camera.js").read_text(encoding="utf-8")
    if "three@0.180.0" not in index:
        fail("index.html missing pinned Three.js import map")
    else:
        ok("Three.js import map pinned")
    if "@mediapipe/tasks-vision@0.10.21" not in index:
        fail("index.html missing pinned MediaPipe Tasks Vision import map")
    else:
        ok("MediaPipe Tasks Vision import map pinned")
    if "import('three')" not in camera_js or "GLTFLoader" not in camera_js:
        fail("camera.js missing Three.js GLB loading path")
    else:
        ok("camera.js has GLB loading path")
    for marker in (
        "PoseLandmarker",
        "detectForVideo",
        "landmarkConfident",
        "captureCloseupTemplate",
        "closeupTrackStep",
        "trackMode",
        "updateFootComposite",
        "buildFootErasePath",
        "buildAnkleOcclusionPath",
        "captureSegmentationMask",
        "outputSegmentationMasks: true",
        "RoomEnvironment",
        "PMREMGenerator",
        "sampleCameraLighting",
        "syncArLighting",
        "envMapIntensity",
        "AR_QUALITY",
        "updateQualityMetrics",
        "arQualityPassed",
        "MIN_FPS: 24",
        "MAX_JITTER_PX: 5",
        "REACQUIRE_TARGET_MS: 500",
        "facingMode",
        "userPlaced",
        "setFootGuideVisible",
        "footPx * 1.18",
        "heelFrac",
        "MIN_FOOT_PX_FRAC",
        "maybeOfferManualAssist",
        "placeShoeFromAssist",
        "manualAssistReady",
        "setFootGuideTappable",
        "getAssistPlacementHint",
        "buildAssistPlacement",
        "footOnlyRejectStreak",
        "closeup-pose",
        "CLOSEUP_POSE_MAX_SHOE_W_FRAC",
        "arFootPxPlausible",
        "AR_SPRITE",
        "arShoeDisplayYaw",
        "arFootAngleFromLandmarks",
        "getLandmarkFootHint",
        "footPositionFromSegMask",
        "AR_MASK",
        "arFootFromSegMask",
        "arLandmarkFollowActive",
        "filterAngleOneEuro",
        "FOLLOW_ANGLE_BETA",
        "COAST_FRAMES",
    ):
        if marker not in camera_js:
            fail(f"camera.js missing Phase 2/3/4/5 marker: {marker}")
        else:
            ok(f"Phase 2/3/4/5 marker: {marker}")
    if "tryOnFacingToggle" not in index or "tryOnFootGuide" not in index:
        fail("index.html missing Phase A facing toggle / foot guide")
    else:
        ok("Phase A facing toggle + foot guide")
    css = (BASE / "static/css/style.css").read_text(encoding="utf-8")
    if "try-on-occlusion-canvas" not in css:
        fail("style.css missing occlusion canvas styles")
    else:
        ok("occlusion canvas CSS present")
    if "try-on-foot-guide" not in css or "is-tappable" not in css:
        fail("style.css missing foot guide styles")
    else:
        ok("foot guide CSS present")

    sports = ("running", "tennis", "football", "cricket", "basketball")
    for sport in sports:
        model = BASE / f"static/models/ar/{sport}-prototype.glb"
        if not model.exists():
            fail(f"missing Phase 1 model: {model.relative_to(BASE)}")
            continue
        raw = model.read_bytes()
        if len(raw) < 20 or raw[:4] != b"glTF":
            fail(f"{sport} prototype is not a GLB")
            continue
        version, declared_length = struct.unpack("<II", raw[4:12])
        if version != 2 or declared_length != len(raw):
            fail(f"{sport} prototype has invalid GLB header")
            continue
        if f"{sport}-prototype.glb" not in camera_js:
            fail(f"camera.js missing {sport} prototype mapping")
            continue
        ok(f"{sport} Phase 1 GLB ({len(raw)} bytes)")


def test_phase5_quality_unit():
    print("\n=== Phase 5 AR quality (node) ===")
    import subprocess
    script = BASE / "test_ar_quality.mjs"
    if not script.exists():
        fail("test_ar_quality.mjs missing")
        return
    try:
        proc = subprocess.run(
            ["node", str(script)],
            cwd=str(BASE),
            capture_output=True,
            text=True,
            timeout=30,
        )
    except Exception as e:
        fail(f"node quality test failed to run: {e}")
        return
    if proc.returncode != 0:
        fail(f"test_ar_quality.mjs failed: {proc.stderr or proc.stdout}")
    else:
        ok("test_ar_quality.mjs")


def main():
    print("Performance Scale — full test run")
    test_shoes_json()
    test_app_module()
    test_static_assets()
    test_phase5_quality_unit()
    base = os.environ.get("TEST_BASE_URL", "http://127.0.0.1:5001")
    test_http(base)
    print(f"\n{'='*50}")
    print(f"Passed: {passed}  |  Failed: {len(errors)}")
    if errors:
        print("\nErrors:")
        for e in errors:
            print(f"  - {e}")
        sys.exit(1)
    print("All tests passed.")
    sys.exit(0)


if __name__ == "__main__":
    main()
