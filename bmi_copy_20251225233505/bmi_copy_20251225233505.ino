#include <HX711.h>

// ─── ULTRASONIC SENSOR (HC-SR04) ────────────────────────────────
#define TRIG_PIN  9
#define ECHO_PIN 10

// ─── HX711 LOAD CELL ────────────────────────────────────────────
#define HX_DOUT  6
#define HX_SCK   7

HX711 scale;

// ─── CONFIGURATION ──────────────────────────────────────────────
const float SENSOR_HEIGHT_CM    = 180.0;        // ← Sensor mounted 180 cm above floor
const float CALIBRATION_FACTOR  = -2050.0;      // ← VERY IMPORTANT - CHANGE TO YOUR REAL VALUE!
const int   AVERAGE_READINGS    = 10;           // 40 was ~4s/loop — too slow for live UI
const float DEAD_ZONE_KG        = 0.5;          // Ignore very small values (noise)
const float MIN_VALID_HEIGHT    = 50.0;         // cm
const float MAX_VALID_HEIGHT    = 220.0;        // cm

// ─── Global variables ───────────────────────────────────────────
float heightCm = 0.0;
float weightKg = 0.0;

void setup() {
  Serial.begin(9600);
  while (!Serial) delay(10);

  Serial.println("=== BMI Scale - Sensor @ 180 cm from floor ===");
  Serial.println("Initializing sensors...");

  // Ultrasonic setup
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);

  // HX711 setup
  scale.begin(HX_DOUT, HX_SCK);
  scale.set_scale(CALIBRATION_FACTOR);

  Serial.println("Waiting for load cell to stabilize (6 seconds)...");
  delay(6000);

  Serial.println("Performing strong initial tare...");
  scale.tare(100);  // Very stable zero point
  Serial.println("Tare complete. Starting continuous measurement.\n");
}

void loop() {
  // ─── HEIGHT MEASUREMENT ───────────────────────────────────────
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(3);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(11);
  digitalWrite(TRIG_PIN, LOW);

  long duration = pulseIn(ECHO_PIN, HIGH, 35000);  // ~6 meters max range

  float measuredDistance = 0.0;
  bool echoOk = false;
  if (duration > 50 && duration < 30000) {
    measuredDistance = duration * 0.0343 / 2.0;
    echoOk = true;
  }

  // No valid echo → do NOT report mount height as a person (was: 180 - 0 = 180).
  if (!echoOk) {
    heightCm = 0.0;
  } else {
    heightCm = SENSOR_HEIGHT_CM - measuredDistance;
    if (heightCm < MIN_VALID_HEIGHT || heightCm > MAX_VALID_HEIGHT) {
      heightCm = 0.0;
    }
  }

  // ─── WEIGHT MEASUREMENT ───────────────────────────────────────
  float raw = scale.get_units(AVERAGE_READINGS);

  // Apply dead zone to remove noise/small drift
  if (abs(raw) < DEAD_ZONE_KG) {
    weightKg = 0.0;
  } else {
    weightKg = raw;
  }

  // Safety limits
  if (weightKg > 200.0) weightKg = 200.0;
  if (weightKg < -10.0) weightKg = -10.0;

  // ─── OUTPUT ───────────────────────────────────────────────────
  Serial.print("Height: ");
  Serial.print(heightCm, 1);
  Serial.print(" cm | Weight: ");
  Serial.print(weightKg, 1);
  Serial.println(" kg");

  delay(200);  // ~1.25 measurements per second - good balance
}