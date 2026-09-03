# PERFORMANCE SCALE — Current Status Report (Updated)

**Smart Shoe Recommendation Kiosk System**  
Event: AAVISHAKAR · Academic Year 2025–2026  
Team: Bathakari Vishnu (Lead), Nama Pravallika, Tejovathu Greeshmitha  
Institution: Gayatri Vidya Parishad College for Degree and PG Courses  
Document date: September 2026

---

## 1. Problem Statement & Background

Athletes often choose shoes by brand, looks, or size rather than body measurements and activity needs. Improper footwear can reduce performance and raise injury risk. At AAVISHAKAR, Infosys Development Centre Head Mr. Suresh Narra challenged students to build a **data-driven sports shoe selection system**. Performance Scale is that response.

## 2. Abstract (Current System)

Performance Scale combines:

- Arduino **height + weight** sensing and **BMI**
- Sports profile (sport, surface, skill, role, age, injury, brand, gender)
- **Rule-based multi-attribute recommendation** over **74 shoes / 5 sports**
- Match scores, benefits, and explanation scores
- **Camera AR Virtual Try-On** (MediaPipe pose / close-up-pose / mask, tap-to-place assist, optional GLB preview)

**Honesty notes:** BMI is one factor, not a prescription. AR is visual preview, not certified fit. Hardware foot-length platform from the original proposal is **not shipped**.

## 3. Objectives — Status

| Objective | Status |
|-----------|--------|
| Sensor height/weight | Done |
| BMI category | Done |
| Sports profile inputs | Done |
| Ranked recommendations | Done (rules) |
| Explanations | Partial |
| Virtual Try-On | Done (AR Phases 1–5) |
| Foot measurement sensors | Not done |
| Login / feedback / ML hybrid | Not done |
| Admin CRUD | Not done (optional) |

## 4. Architecture (As Built)

Sensors → Serial → Flask (`/data`, `/api/recommendations`, profiles, SQLite) → Web UI → Optional AR (`camera.js`).

## 5. Key Implemented Features

### Biometrics
Live polling, sanitization, BMI, SQLite history.

### Recommendation
Filter by sport/gender/brand; score BMI, surface, cushioning mapping, skill, age, role, injury, rating.

### AR Try-On
Pose + close-up-pose gates, mask PCA fallback, guide-only assist, frame-based follow, quality gates, PBR/GLB optional preview.

## 6. Corrections vs Original PDF

- Foot platform: proposed, not built  
- “AI”: multi-attribute rules today; ML later  
- Try-On: now implemented (was conceptual earlier)  
- Cost BOM: still to finalize  

## 7. Future Scope (Strong B.Tech)

Foot profile fields, budget/cushion prefs, structured why-recommended, feedback loop, ML hybrid + P@K/NDCG eval, light auth. Optional: foot hardware, gait, CF/LTR, licensed GLBs.

## 8. References (Selected)

1. IEEE BHI 2021 — BMI + pronation + activity footwear ANN — DOI 10.1109/bhi50953.2021.9508613  
2. IEEE Access 2020 — Mymo running shoe recommendation — DOI 10.1109/access.2020.3002075  
3. Appl. Sci. 2025 — Knowledge-graph personalized shoes — DOI 10.3390/app152011281  
4. Eng. Proc. 2025 — CNN + GenAI shoe recommender — DOI 10.3390/engproc2025092062  
5. Industry: Nike Fit, Volumental, Road Runner Fit Finder  

## 9. Conclusion

Performance Scale is a **working biometric + recommendation + AR kiosk demo**. This updated document replaces overstated claims from the early event PDF and marks a clear path to the Strong B.Tech recommendation target.
