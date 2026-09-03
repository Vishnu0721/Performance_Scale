"""Generate updated Performance Scale project document (current status)."""
from pathlib import Path

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor

OUT = Path(__file__).resolve().parent / "PERFORMANCE_SCALE_Current_Status.docx"
MD_OUT = Path(__file__).resolve().parent / "PERFORMANCE_SCALE_Current_Status.md"


def set_run_font(run, size=11, bold=False, color=None):
    run.font.name = "Calibri"
    run._element.rPr.rFonts.set(qn("w:eastAsia"), "Calibri")
    run.font.size = Pt(size)
    run.bold = bold
    if color is not None:
        run.font.color.rgb = color


def add_heading(doc, text, level=1):
    h = doc.add_heading(text, level=level)
    for run in h.runs:
        set_run_font(run, size=16 if level == 1 else 13, bold=True)
    return h


def add_para(doc, text, bold=False, size=11, space_after=8):
    p = doc.add_paragraph()
    run = p.add_run(text)
    set_run_font(run, size=size, bold=bold)
    p.paragraph_format.space_after = Pt(space_after)
    p.paragraph_format.space_before = Pt(0)
    return p


def add_bullets(doc, items):
    for item in items:
        p = doc.add_paragraph(item, style="List Bullet")
        for run in p.runs:
            set_run_font(run, size=11)


def add_table(doc, headers, rows):
    table = doc.add_table(rows=1 + len(rows), cols=len(headers))
    table.style = "Table Grid"
    for i, h in enumerate(headers):
        cell = table.rows[0].cells[i]
        cell.text = h
        for p in cell.paragraphs:
            for run in p.runs:
                set_run_font(run, size=10, bold=True)
    for r_i, row in enumerate(rows):
        for c_i, val in enumerate(row):
            cell = table.rows[r_i + 1].cells[c_i]
            cell.text = val
            for p in cell.paragraphs:
                for run in p.runs:
                    set_run_font(run, size=10)
    doc.add_paragraph()


def build_docx():
    doc = Document()
    section = doc.sections[0]
    section.top_margin = Inches(0.85)
    section.bottom_margin = Inches(0.85)
    section.left_margin = Inches(0.9)
    section.right_margin = Inches(0.9)

    # Cover
    t = doc.add_paragraph()
    t.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = t.add_run("PERFORMANCE SCALE")
    set_run_font(r, size=26, bold=True, color=RGBColor(0x11, 0x11, 0x11))

    st = doc.add_paragraph()
    st.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = st.add_run("Smart Shoe Recommendation Kiosk System\nCurrent Status Report (Updated)")
    set_run_font(r, size=14, bold=True)

    add_para(doc, "", size=8)
    meta = [
        "Event: AAVISHAKAR – Innovation & Technology Event",
        "Problem Statement Given By: Mr. Suresh Narra, Development Centre Head, Infosys",
        "Institution: Gayatri Vidya Parishad College for Degree and PG Courses",
        "Team: Bathakari Vishnu (Team Lead), Nama Pravallika, Tejovathu Greeshmitha",
        "Academic Year: 2025 – 2026",
        "Event Coordinator: Prof. D. Saritha",
        "Document version: September 2026 — reflects implemented repository status",
    ]
    for line in meta:
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        r = p.add_run(line)
        set_run_font(r, size=11)

    doc.add_page_break()

    # 1 Problem
    add_heading(doc, "1. Problem Statement & Background", 1)
    add_para(
        doc,
        "In sports and athletic activities, footwear selection strongly affects performance, "
        "comfort, and injury risk. Many athletes still choose shoes mainly by brand, looks, or "
        "basic size, rather than body measurements and activity needs.",
    )
    add_para(doc, "Improper selection can cause:", bold=True)
    add_bullets(
        doc,
        [
            "Reduced athletic performance",
            "Poor balance and grip",
            "Foot and ankle injuries",
            "Long-term posture and movement issues",
            "Discomfort during sport",
        ],
    )
    add_para(
        doc,
        "During AAVISHAKAR, Mr. Suresh Narra (Infosys) challenged students to build a "
        "data-driven system that helps athletes and customers select suitable sports shoes. "
        "This project, Performance Scale, is the team’s response: a biometric kiosk-style "
        "web system with live sensors, multi-attribute recommendation, and camera-based AR try-on.",
    )

    # 2 Abstract
    add_heading(doc, "2. Abstract (Current System)", 1)
    add_para(
        doc,
        "Performance Scale is a working smart shoe recommendation system that combines "
        "Arduino-based height and weight sensing, BMI calculation, a sports profile form, "
        "and a rule-based multi-attribute recommendation engine over a catalog of 74 sports "
        "shoes across five sports (cricket, football, basketball, tennis, running).",
    )
    add_para(
        doc,
        "The system returns ranked recommendations with match scores, match details, key "
        "benefits, and explanation radar scores. Users can open a Virtual Try-On modal that "
        "uses the device camera, MediaPipe Pose Landmarker tracking, segmentation-mask "
        "fallback, guide-only tap-to-place assist, and optional 3D sport prototype GLB "
        "preview with PBR lighting.",
    )
    add_para(
        doc,
        "Important honesty statement: BMI is one recommendation factor, not a medical or "
        "footwear prescription. AR try-on is a visual preview (pose/mask-based overlay), "
        "not a certified physical-fit system. Foot length/width hardware sensing described "
        "in the original event proposal is not yet implemented; foot traits remain a planned "
        "Strong B.Tech enhancement.",
    )

    # 3 Objectives
    add_heading(doc, "3. Objectives — Status", 1)
    add_table(
        doc,
        ["Objective", "Status"],
        [
            ["Measure height & weight via sensors", "Implemented (HC-SR04 + HX711 / Arduino)"],
            ["Compute BMI and BMI category", "Implemented"],
            ["Collect sport, surface, skill, role, age, injury, brand, gender", "Implemented"],
            ["Recommend ranked shoes with match %", "Implemented (rule-based engine)"],
            ["Show explanations / benefits", "Partial (details + radar scores)"],
            ["Virtual Try-On visualization", "Implemented (AR pipeline Phases 1–5)"],
            ["Foot dimension sensors (length/width platform)", "Not implemented (future)"],
            ["Login / feedback / ML hybrid ranking", "Not implemented (future Strong B.Tech)"],
            ["Admin shoe CRUD dashboard", "Not implemented (optional)"],
        ],
    )

    # 4 Architecture
    add_heading(doc, "4. System Architecture (As Built)", 1)
    add_para(doc, "Current stack:", bold=True)
    add_bullets(
        doc,
        [
            "Hardware: Arduino sketch with ultrasonic height + load-cell weight; serial JSON/text to PC",
            "Backend: Flask (Python) — /data live biometrics, /api/recommendations, profile & history APIs, SQLite logging",
            "Catalog: shoes.json — 74 products, 5 sports, attributes (cushioning, stability, grip, surfaces, BMI categories, etc.)",
            "Frontend: HTML/CSS/JS kiosk-style UI — biometrics summary, sports profile, recommendation cards",
            "AR Try-On: camera.js — MediaPipe Tasks PoseLandmarker, One-Euro smoothing, mask PCA fallback, tap-to-place assist, Three.js GLB prototypes",
        ],
    )
    add_para(doc, "Data flow:", bold=True)
    add_para(
        doc,
        "Sensors → Serial → Flask /data → UI biometrics → Save profile → Sports form → "
        "POST /api/recommendations → Ranked shoes → Optional AR try-on on selected shoe.",
    )

    # 5 Features implemented
    add_heading(doc, "5. Implemented Capabilities (Detailed)", 1)

    add_heading(doc, "5.1 Biometrics & Profiles", 2)
    add_bullets(
        doc,
        [
            "Live height/weight polling with sanitization of bogus readings",
            "BMI calculation and category (UNDERWEIGHT / NORMAL / OVERWEIGHT / OBESE)",
            "SQLite tables: measurements, profiles, sports_profiles",
            "APIs: /data, /health, /api/profile, /api/sports-profile, /api/measurements/history",
        ],
    )

    add_heading(doc, "5.2 Recommendation Engine", 2)
    add_bullets(
        doc,
        [
            "Candidate filter by sport, gender, brand",
            "Weighted scoring via calculate_match_percentage: BMI category, surface, sport, brand, cushioning mapping, skill, age, role, injury flags, rating",
            "Outputs: match score, match_details, key_benefits, explanation scores",
            "Fallback recommendations when profile incomplete",
            "Note: still rule-based (transparent baseline). ML hybrid ranking is future work.",
        ],
    )

    add_heading(doc, "5.3 Virtual Try-On (AR)", 2)
    add_bullets(
        doc,
        [
            "Rear camera preferred; mirror toggle; left/right foot toggle",
            "Pose lock (foot + shin) and close-up-pose lock (large foot, no knee) with hallucination gate",
            "Segmentation mask PCA tracking when pose rejects foot-only framing",
            "Guide-only assist + tap-to-place (no auto-seeded wrong sticker)",
            "Template SAD tracker only after explicit drag release (recovery)",
            "Frame-based dynamic follow with brief coast; quality gates (FPS / jitter / reacquire)",
            "Optional 3D sport GLB prototype preview (not licensed Adidas product geometry)",
            "Show Tracking debug overlay for validation",
        ],
    )

    # 6 Phases
    add_heading(doc, "6. Development Phases — Updated vs Original Proposal", 1)
    add_table(
        doc,
        ["Original event phase", "What was delivered in the repo"],
        [
            [
                "Phase 1 — Hardware & sensors",
                "Height + weight integrated; foot measurement platform not built",
            ],
            [
                "Phase 2 — UI / frontend",
                "Full web UI: biometrics, sports profile, recommendations, try-on modal",
            ],
            [
                "Phase 3 — Recommendation + try-on",
                "Rule engine live; AR try-on advanced well beyond original concept sketch",
            ],
            [
                "Phase 4 — Testing",
                "test_app.py markers + test_ar_quality.mjs; ongoing live AR validation",
            ],
            [
                "AR sub-phases 1–5 (post-event)",
                "GLB path, pose tracking, compositing, PBR, follow/gates, assist/mask fixes",
            ],
        ],
    )

    # 7 Gap vs original claims
    add_heading(doc, "7. Corrections vs Earlier Document Claims", 1)
    add_para(
        doc,
        "The original PERFORMANCE SCALE PDF described some capabilities that are not fully "
        "present, or are only partially present. This updated document corrects those for viva "
        "and review honesty:",
    )
    add_bullets(
        doc,
        [
            "Foot dimension sensors / automatic shoe size from a foot platform — proposed, not shipped",
            "“AI recommendation” — currently intelligent multi-attribute rules, not a trained ML model",
            "Adidas-only catalog — catalog is multi-brand capable in code; content is sports-shoe oriented",
            "Virtual Try-On — now implemented (was only conceptual at early reviews)",
            "Cost analysis placeholder in original PDF — still needs a filled BOM if required by evaluators",
        ],
    )

    # 8 Team
    add_heading(doc, "8. Team Contributions", 1)
    add_bullets(
        doc,
        [
            "B. Vishnu (Lead): Backend, sensors/serial, recommendation logic, AR tracking core",
            "N. Pravallika: Frontend / UI, footwear factor research",
            "T. Greeshmitha: Interaction flow, sports footwear research, documentation",
        ],
    )

    # 9 Reviews
    add_heading(doc, "9. Project Reviews (Historical) & Current Response", 1)
    add_para(doc, "Review 1 feedback → Current response:", bold=True)
    add_bullets(
        doc,
        [
            "Improve recommendation accuracy → Multi-factor scoring + explanations added; further gain needs foot/budget prefs + ML",
            "Make system more practical → Live Flask kiosk UI + sensor loop + APIs",
            "Virtual Try-On → Implemented with pose/mask/assist pipeline",
        ],
    )
    add_para(doc, "Review 2 feedback → Current response:", bold=True)
    add_bullets(
        doc,
        [
            "Story animation — prepared for event (external Drive link in original submission)",
            "Cost analysis — still to be finalized with component BOM for report appendix",
        ],
    )

    # 10 Feasibility
    add_heading(doc, "10. Feasibility (Updated)", 1)
    add_para(doc, "Technical: Feasible — uses commodity Arduino sensors, Flask, browser APIs, CDN MediaPipe/Three.js.", bold=False)
    add_para(doc, "Economic: Moderate kiosk cost (PC/tablet + Arduino + sensors + stand). Exact BOM to be attached when finalized.")
    add_para(doc, "Operational: Self-serve web UI; staff optional. Camera permission required for try-on.")

    # 11 Future
    add_heading(doc, "11. Future Scope (Aligned to Strong B.Tech Target)", 1)
    add_para(doc, "Priority next steps (necessary for full ShoeRec-AI Strong version):", bold=True)
    add_bullets(
        doc,
        [
            "Foot profile fields: size, width, arch, pronation (user-entered first)",
            "Budget + cushioning preference filters",
            "Structured “Why recommended” checkmarks",
            "Like / dislike / rating feedback loop",
            "ML hybrid re-rank vs rule baseline + Precision@K / NDCG evaluation",
            "Light user accounts",
        ],
    )
    add_para(doc, "Optional advanced:", bold=True)
    add_bullets(
        doc,
        [
            "Hardware foot length/width platform",
            "Gait / pressure analysis",
            "Collaborative filtering / learning-to-rank",
            "Mobile app + cloud analytics",
            "Licensed product GLBs for AR",
        ],
    )

    # 12 References
    add_heading(doc, "12. References (Updated)", 1)
    add_bullets(
        doc,
        [
            "IEEE BHI 2021 — Footwear recommendation using BMI, pronation, activity (ANN). DOI: 10.1109/bhi50953.2021.9508613",
            "IEEE Access 2020 — Mymo running shoe recommendation from wearable gait. DOI: 10.1109/access.2020.3002075",
            "Applied Sciences 2025 — Biodata-driven knowledge graph personalized shoe recommendation. DOI: 10.3390/app152011281",
            "Eng. Proc. 2025 — Shoe recommender with CNN + generative AI. DOI: 10.3390/engproc2025092062",
            "Industry: Nike Fit, Volumental, Road Runner Sports Fit Finder (fit-first commercial systems)",
            "MediaPipe Pose Landmarker & Three.js documentation (AR implementation)",
            "Project repository: https://github.com/Vishnu0721/Performance_Scale (verify current remote name)",
        ],
    )

    # 13 Conclusion
    add_heading(doc, "13. Conclusion", 1)
    add_para(
        doc,
        "Performance Scale delivers a practical, demo-ready kiosk-style system: live biometrics, "
        "BMI-aware multi-attribute shoe ranking, and a substantial AR try-on experience. "
        "Compared with the original event PDF, recommendation and AR are stronger, while "
        "hardware foot measurement and trained ML ranking remain explicit next steps. "
        "This status report should be used for reviews and viva so claims match the running codebase.",
    )

    add_para(doc, "— End of Current Status Report —", bold=True)
    doc.save(OUT)
    return OUT


def build_md():
    text = """# PERFORMANCE SCALE — Current Status Report (Updated)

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
"""
    MD_OUT.write_text(text, encoding="utf-8")
    return MD_OUT


if __name__ == "__main__":
    docx_path = build_docx()
    md_path = build_md()
    print(docx_path)
    print(md_path)
