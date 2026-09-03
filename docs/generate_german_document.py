"""Generate German translation of PERFORMANCE SCALE.pdf (content-faithful)."""
from pathlib import Path

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor

OUT = Path(r"C:\Users\bv793\Downloads\PERFORMANCE_SCALE_Deutsch.docx")
REPO_OUT = Path(__file__).resolve().parent / "PERFORMANCE_SCALE_Deutsch.docx"
IMG = Path(__file__).resolve().parent / "pdf_images"


def font(run, size=11, bold=False, center=False):
    run.font.name = "Calibri"
    run._element.rPr.rFonts.set(qn("w:eastAsia"), "Calibri")
    run.font.size = Pt(size)
    run.bold = bold


def heading(doc, text, level=1):
    h = doc.add_heading(text, level=level)
    for run in h.runs:
        font(run, size=16 if level == 1 else 13, bold=True)
    return h


def para(doc, text, size=11, bold=False, center=False, after=8):
    p = doc.add_paragraph()
    if center:
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run(text)
    font(r, size=size, bold=bold)
    p.paragraph_format.space_after = Pt(after)
    return p


def bullets(doc, items):
    for item in items:
        p = doc.add_paragraph(item, style="List Bullet")
        for run in p.runs:
            font(run, 11)


def numbered(doc, items):
    for item in items:
        p = doc.add_paragraph(item, style="List Number")
        for run in p.runs:
            font(run, 11)


def add_image(doc, name, width=5.8):
    path = IMG / name
    if not path.exists():
        para(doc, f"[Bild fehlt: {name}]", bold=True)
        return
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(6)
    p.paragraph_format.space_after = Pt(10)
    run = p.add_run()
    run.add_picture(str(path), width=Inches(width))


def build():
    doc = Document()
    s = doc.sections[0]
    s.top_margin = Inches(0.85)
    s.bottom_margin = Inches(0.85)
    s.left_margin = Inches(0.9)
    s.right_margin = Inches(0.9)

    t = doc.add_paragraph()
    t.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = t.add_run("PERFORMANCE SCALE")
    font(r, 26, True)
    r.font.color.rgb = RGBColor(0x11, 0x11, 0x11)

    st = doc.add_paragraph()
    st.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = st.add_run("Intelligentes Kiosksystem zur Schuh-Empfehlung")
    font(r, 14, True)

    for line in [
        "Veranstaltung: AAVISHAKAR – Innovations- und Technologieveranstaltung",
        "Problemstellung von:",
        "Mr. Suresh Narra",
        "Development Centre Head",
        "Infosys – Information Technology & SDLC",
        "Einrichtung: Gayatri Vidya Parishad College for Degree and PG Courses",
        "Teammitglieder:",
        "Bathakari Vishnu (4. Jahr CSE) – Teamleiter",
        "Nama Pravallika (3. Jahr CSE)",
        "Tejovathu Greeshmitha (3. Jahr CSE)",
        "Studienjahr: 2025 – 2026",
        "Student Convener & Mentor: Prof. D. Saritha",
    ]:
        para(doc, line, center=True, after=2)

    doc.add_page_break()

    heading(doc, "Problemstellung und Hintergrund")
    heading(doc, "Problemstellung", 2)
    para(
        doc,
        "Bei Sport- und Leichtathletikaktivitäten spielt die Auswahl geeigneten Schuhwerks "
        "eine entscheidende Rolle für Leistung, Komfort und Verletzungsprävention. Dennoch "
        "wählen die meisten Sportlerinnen und Sportler sowie Kundinnen und Kunden Schuhe "
        "vor allem nach Markenvorliebe, Aussehen oder der grundlegenden Schuhgröße aus "
        "und nicht anhand ihrer Körpermaße und Aktivitätsanforderungen.",
    )
    para(doc, "Eine ungeeignete Schuhauswahl kann zu mehreren Problemen führen, wie zum Beispiel:", bold=True)
    bullets(
        doc,
        [
            "Verminderte sportliche Leistung",
            "Schlechtes Gleichgewicht und schlechter Halt (Grip)",
            "Fuß- und Knöchelverletzungen",
            "Langfristige Gesundheitsprobleme im Zusammenhang mit Haltung und Bewegung",
            "Unbehagen bei sportlichen Aktivitäten",
        ],
    )
    para(
        doc,
        "Trotz der Bedeutung von Schuhwerk für die sportliche Leistung gibt es nur sehr wenige "
        "Systeme, die Nutzerinnen und Nutzern helfen, die am besten geeigneten Schuhe mithilfe "
        "wissenschaftlicher Messungen und Analysen auszuwählen.",
    )

    heading(doc, "Veranstaltungskontext und Inspiration", 2)
    para(
        doc,
        "Während der von unserer Hochschule organisierten Innovationsveranstaltung AAVISHAKAR "
        "wurde Mr. Suresh Narra, Development Centre Head bei Infosys, als Ehrengast eingeladen.",
    )
    para(
        doc,
        "In seinem Austausch mit den Studierenden betonte er die Bedeutung industrieorientierter "
        "Innovation und der Lösung realer Probleme.",
    )
    para(doc, "Anschließend stellte er den Studierenden eine Problemstellungs-Herausforderung vor:")
    para(
        doc,
        "Entwickeln Sie ein technisches System, das Sportlerinnen und Sportlern oder Kundinnen "
        "und Kunden dabei helfen kann, die am besten geeigneten Sportschuhe mithilfe "
        "datengestützter Analyse auszuwählen.",
        bold=True,
    )
    para(
        doc,
        "Die Studierenden erhielten eine Frist von 15 Tagen, um eine innovative Lösung zu "
        "recherchieren, zu entwerfen und zu präsentieren.",
    )
    para(
        doc,
        "Inspiriert von dieser Herausforderung beschloss unser Team, an einem Smart Shoe "
        "Recommendation Kiosk System zu arbeiten, das biometrische Analyse und Nutzerdaten "
        "verwendet, um geeignetes Sportschuhwerk zu empfehlen.",
    )

    heading(doc, "Projektidee / Kurzfassung")
    heading(doc, "Kurzfassung", 2)
    para(
        doc,
        "Das PerformanceScale Smart Shoe Recommendation System ist ein innovativer Kiosk, "
        "der Sportlerinnen und Sportler sowie Kundinnen und Kunden bei der Auswahl der am "
        "besten geeigneten Sportschuhe unterstützt.",
    )
    add_image(doc, "page03_img01.jpeg", 5.8)
    para(
        doc,
        "Das System kombiniert biometrische Sensoren, Nutzereingaben und intelligente "
        "Empfehlungsalgorithmen, um die körperlichen Parameter und Aktivitätsanforderungen "
        "der Nutzerin bzw. des Nutzers zu analysieren.",
    )
    para(doc, "Der Kiosk misst mehrere körperliche Parameter, zum Beispiel:", bold=True)
    bullets(doc, ["Körpergröße", "Gewicht", "Body-Mass-Index (BMI)", "Fußmaße", "Schuhgröße"])
    add_image(doc, "page04_img01.jpeg", 5.8)
    para(doc, "Das System erfasst außerdem zusätzliche Nutzerinformationen, darunter:", bold=True)
    bullets(doc, ["Sportart", "Spielfläche / Untergrund", "Alter", "Verletzungshistorie"])
    para(
        doc,
        "Auf Grundlage dieser Daten verarbeitet das System die Informationen und empfiehlt "
        "drei geeignete Adidas-Sportschuhe zusammen mit einem Übereinstimmungsprozentsatz "
        "(Match Percentage), der angibt, wie geeignet jeder Schuh für die Nutzerin bzw. den "
        "Nutzer ist.",
    )
    para(
        doc,
        "Das System umfasst außerdem eine Virtual-Try-On-Funktion, mit der Nutzerinnen und "
        "Nutzer die empfohlenen Schuhe visualisieren können, bevor sie einen Kauf tätigen.",
    )
    para(
        doc,
        "Diese Lösung zielt darauf ab, sportliche Leistung, Komfort und Verletzungsprävention "
        "zu verbessern, indem sie bei der Auswahl wissenschaftlich geeigneten Schuhwerks hilft.",
    )

    heading(doc, "Spezifische Ziele unserer vorgeschlagenen Lösung")
    numbered(
        doc,
        [
            "Die körperlichen Parameter der Nutzerin bzw. des Nutzers wie Körpergröße, Gewicht und BMI zu analysieren.",
            "Fußstruktur und Schuhgröße mithilfe sensorbasierter Technologie zu analysieren.",
            "Zusätzliche Nutzerdaten wie Sportart und Spielfläche zu erfassen.",
            "Ein System zu entwickeln, das auf Grundlage der erfassten Daten die besten Schuhe empfiehlt.",
            "Das Kundenerlebnis in Sportfachgeschäften zu verbessern.",
            "Die Wahrscheinlichkeit von Verletzungen durch ungeeignetes Schuhwerk zu verringern.",
        ],
    )

    heading(doc, "Systemarchitektur")
    heading(doc, "Überblick über die Systemarchitektur", 2)
    add_image(doc, "page06_img01.jpeg", 3.6)
    para(doc, "Das PerformanceScale-System besteht aus den folgenden Hauptkomponenten:")

    heading(doc, "1. Sensormodul", 2)
    para(doc, "Sensoren erfassen biometrische Daten, darunter:")
    bullets(
        doc,
        [
            "Körpergröße (Ultraschallsensor)",
            "Gewicht (Wägezelle / Load Cell)",
            "Fußmesssensoren",
        ],
    )

    heading(doc, "2. Verarbeitungseinheit", 2)
    para(
        doc,
        "Ein Mikrocontroller oder ein Rechensystem verarbeitet die Sensordaten und führt "
        "Berechnungen durch, zum Beispiel:",
    )
    bullets(doc, ["BMI-Berechnung", "Analyse der Fußmaße"])

    heading(doc, "3. Benutzeroberfläche", 2)
    para(doc, "Eine Touchscreen-Oberfläche ermöglicht es den Nutzerinnen und Nutzern:")
    bullets(
        doc,
        [
            "Persönliche Angaben einzugeben",
            "Die Sportart auszuwählen",
            "Die Spielfläche / den Untergrund einzugeben",
        ],
    )

    heading(doc, "4. Empfehlungsengine", 2)
    para(
        doc,
        "Die Software analysiert die erfassten Daten und berechnet Übereinstimmungswerte "
        "(Match Scores) für verfügbare Schuhe.",
    )

    heading(doc, "5. Ausgabeanzeige", 2)
    para(doc, "Das System zeigt an:")
    bullets(
        doc,
        [
            "Link zu den empfohlenen Schuhen",
            "Übereinstimmungsprozentsatz (Match Percentage)",
            "Virtual-Try-On-Visualisierung",
        ],
    )

    heading(doc, "Entwicklung der Lösung – Phasenweise Umsetzung")
    para(
        doc,
        "Um das PerformanceScale Smart Shoe Recommendation Kiosk System erfolgreich "
        "aufzubauen, wurde die Projektentwicklung in mehrere Phasen unterteilt. Jede Phase "
        "konzentrierte sich auf einen bestimmten Aspekt des Systems, einschließlich "
        "Hardwareentwicklung, Softwareumsetzung und Gestaltung der Nutzerinteraktion.",
    )
    para(
        doc,
        "Die Aufteilung der Arbeit in Phasen half unserem Team, das Projekt effizient innerhalb "
        "des 15-tägigen Entwicklungszeitplans der AAVISHAKAR-Innovationsherausforderung "
        "abzuschließen.",
    )

    heading(doc, "Phase 1 – Hardware-Design und Sensorintegration", 2)
    para(
        doc,
        "Die erste Entwicklungsphase konzentrierte sich auf die Gestaltung der Hardwarestruktur "
        "des Kiosksystems und die Integration mehrerer Sensoren, die für die biometrische "
        "Messung erforderlich sind.",
    )
    para(
        doc,
        "In dieser Phase identifizierte unser Team die notwendigen Hardwarekomponenten zur "
        "Erfassung körperlicher Daten der Nutzerin bzw. des Nutzers. Sensoren wurden anhand "
        "ihrer Fähigkeit ausgewählt, wichtige Parameter wie Körpergröße, Gewicht und Fußmaße "
        "zu messen.",
    )
    para(doc, "Die folgenden Komponenten wurden integriert:")
    bullets(
        doc,
        [
            "Ultraschallsensor – zur Messung der Körpergröße der Nutzerin bzw. des Nutzers.",
            "Wägezellensensor (Load Cell) – zur Messung des Körpergewichts der Nutzerin bzw. des Nutzers.",
            "Fußmessplattform – zur Analyse von Fußlänge und Fußbreite.",
        ],
    )
    para(
        doc,
        "Diese Sensoren wurden an die Verarbeitungseinheit (Mikrocontroller/Rechensystem) "
        "angeschlossen, die Rohdaten von den Sensoren empfängt.",
    )
    para(doc, "In dieser Phase wurde außerdem das Backend-Datenerfassungssystem entwickelt.")
    para(
        doc,
        "Die Backend-Software verarbeitet Sensordaten und wandelt sie in aussagekräftige "
        "Messwerte um, zum Beispiel:",
    )
    bullets(
        doc,
        [
            "Body-Mass-Index (BMI)",
            "Schuhgrößenschätzung",
            "Grundlegende biometrische Analyse",
        ],
    )
    para(
        doc,
        "Die erfolgreiche Integration von Hardware- und Backend-Systemen bildete die Grundlage "
        "des PerformanceScale-Kiosks.",
    )
    add_image(doc, "page08_img01.jpeg", 5.6)

    heading(doc, "Phase 2 – Benutzeroberflächendesign und Frontend-Entwicklung", 2)
    para(
        doc,
        "Nach der Herstellung der Hardwarefunktionalität konzentrierte sich die zweite Phase "
        "auf die Erstellung einer interaktiven und benutzerfreundlichen Oberfläche für den Kiosk.",
    )
    para(
        doc,
        "Ziel dieser Phase war es, ein System zu gestalten, mit dem Nutzerinnen und Nutzer "
        "ohne Unterstützung durch Verkaufspersonal einfach interagieren können.",
    )
    para(doc, "In dieser Phase abgeschlossene Kernaufgaben umfassten:")
    bullets(
        doc,
        [
            "Gestaltung der grafischen Benutzeroberfläche (GUI) für den Kiosk",
            "Entwicklung der Frontend-Anwendung",
            "Erstellung von Bildschirmen zur Eingabe von Nutzerdaten",
            "Gestaltung der Anzeigeoberfläche für Empfehlungen",
        ],
    )
    add_image(doc, "page09_img01.jpeg", 5.8)
    para(
        doc,
        "Die Oberfläche wurde so gestaltet, dass sie die Nutzerin bzw. den Nutzer Schritt für "
        "Schritt durch den Prozess der Kiosknutzung führt.",
    )
    para(doc, "Das Frontend-System ermöglicht die Eingabe zusätzlicher Informationen, zum Beispiel:")
    bullets(
        doc,
        [
            "Sportart (Laufen, Fußball, Cricket usw.)",
            "Spielfläche (Rasen, Kunstrasen, Indoor)",
            "Altersgruppe",
            "Verletzungshistorie (falls vorhanden)",
        ],
    )
    add_image(doc, "page10_img01.jpeg", 5.8)
    para(
        doc,
        "Diese Informationen helfen dem System, die Anforderungen der Nutzerin bzw. des Nutzers "
        "besser zu verstehen und die Empfehlungsgenauigkeit zu verbessern.",
    )
    para(
        doc,
        "Besonderes Augenmerk lag auf Einfachheit, Zugänglichkeit und visueller Klarheit, "
        "damit der Kiosk von Menschen aller Altersgruppen leicht genutzt werden kann.",
    )

    heading(doc, "Phase 3 – Nutzerinteraktionsablauf und KI-Empfehlungssystem", 2)
    para(
        doc,
        "Die dritte Phase konzentrierte sich auf die Gestaltung des logischen Arbeitsablaufs "
        "des Systems und die Umsetzung der Empfehlungsengine.",
    )
    para(
        doc,
        "In dieser Phase wurden die erfassten Daten aus Sensoren und Nutzereingaben kombiniert "
        "und analysiert, um die am besten geeigneten Sportschuhe zu bestimmen.",
    )
    para(doc, "Unser Team entwickelte einen Empfehlungsalgorithmus, der mehrere Parameter bewertet, darunter:")
    bullets(
        doc,
        [
            "Körpermaße",
            "Fußmaße",
            "BMI",
            "Sportart",
            "Spielfläche",
            "Nutzervorlieben",
        ],
    )
    para(
        doc,
        "Auf Grundlage dieser Analyse berechnet das System einen Übereinstimmungswert "
        "(Match Score) für verschiedene verfügbare Schuhe.",
    )
    para(
        doc,
        "Anschließend empfiehlt das System drei geeignete Adidas-Schuhe und zeigt sie "
        "zusammen mit ihrem Kompatibilitätsprozentsatz an.",
    )
    add_image(doc, "page11_img01.jpeg", 5.4)
    para(
        doc,
        "Diese Phase umfasste außerdem die Entwicklung einer Virtual-Try-On-Funktion, mit der "
        "Nutzerinnen und Nutzer visualisieren können, wie die empfohlenen Schuhe aussehen "
        "würden, bevor sie eine endgültige Entscheidung treffen.",
    )
    para(
        doc,
        "Der Interaktionsablauf wurde sorgfältig gestaltet, damit der gesamte Prozess – von "
        "der biometrischen Erfassung bis zur Schuhempfehlung – für die Nutzerin bzw. den "
        "Nutzer reibungslos, intuitiv und ansprechend bleibt.",
    )

    heading(doc, "Phase 4 – Systemtests und Optimierung", 2)
    para(
        doc,
        "Nach Fertigstellung der wichtigsten Systemkomponenten konzentrierte sich die letzte "
        "Phase auf Tests, Fehlersuche und die Verbesserung der Gesamtleistung des Systems.",
    )
    para(doc, "In dieser Phase testete das Team das System, um Folgendes sicherzustellen:")
    bullets(
        doc,
        [
            "Genaue Sensormessungen",
            "Korrekte Datenverarbeitung",
            "Reibungslose Leistung der Benutzeroberfläche",
            "Zuverlässige Schuhempfehlungsergebnisse",
        ],
    )
    para(doc, "Kleinere Verbesserungen wurden in Bereichen wie den folgenden vorgenommen:")
    bullets(
        doc,
        [
            "Reaktionsfähigkeit der Benutzeroberfläche (UI)",
            "Effizienz der Datenverarbeitung",
            "Verfeinerung der Empfehlungslogik",
        ],
    )
    para(
        doc,
        "Diese Testphase stellte sicher, dass der PerformanceScale-Kiosk reibungslos arbeitet "
        "und zuverlässige Ergebnisse liefert.",
    )

    heading(doc, "Teambeiträge")
    heading(doc, "Teamstruktur und Verantwortlichkeiten", 2)
    para(doc, "Teamleiter – B. Vishnu, Verantwortlichkeiten:", bold=True)
    bullets(
        doc,
        [
            "Entwicklung des Backend-Systems",
            "Hardware- und Sensorintegration",
            "Datenverarbeitung und Empfehlungslogik",
        ],
    )
    para(doc, "Teammitglied – N. Pravallika, Verantwortlichkeiten:", bold=True)
    bullets(
        doc,
        [
            "Gestaltung der Frontend-Oberfläche",
            "Entwicklung der Benutzeroberfläche",
            "Recherche zu Leistungsfaktoren von Schuhwerk",
        ],
    )
    para(doc, "Teammitglied – T. Greeshmitha, Verantwortlichkeiten:", bold=True)
    bullets(
        doc,
        [
            "Ablauf der Nutzerinteraktion",
            "Recherche zu Sportschuhtechnologie",
            "Inhaltsdokumentation",
        ],
    )
    para(
        doc,
        "Unser Team arbeitete eng zusammen, um sicherzustellen, dass das Projekt innerhalb "
        "der Frist abgeschlossen wurde.",
    )

    heading(doc, "Projektprüfungen und Feedback")
    para(
        doc,
        "Während der Entwicklung des PerformanceScale Smart Shoe Recommendation Kiosk "
        "System durchlief unser Projekt zwei Prüfungsstufen, gefolgt von der endgültigen "
        "Einreichung und Demonstration. Diese Prüfungen halfen uns, unser Konzept zu "
        "verfeinern und die Qualität der endgültigen Lösung zu verbessern.",
    )

    heading(doc, "Prüfung 1 – Konzeptprüfung und Problemverständnis", 2)
    para(
        doc,
        "Die erste Prüfung konzentrierte sich auf die Bewertung des Konzepts unserer Lösung "
        "und unseres Verständnisses der während der AAVISHAKAR-Veranstaltung gegebenen "
        "Problemstellung.",
    )
    para(
        doc,
        "In dieser Phase präsentierte unser Team die ursprüngliche Idee des Smart Shoe "
        "Recommendation Kiosk System und erläuterte, wie biometrische Messungen und "
        "Nutzereingabedaten verwendet werden könnten, um geeignete Sportschuhe zu empfehlen.",
    )
    para(doc, "Erhaltenes Feedback:", bold=True)
    bullets(
        doc,
        [
            "Die Genauigkeit des Empfehlungssystems verbessern.",
            "Die Gesamtfunktionalität des Systems verbessern, um die Lösung praxisnäher zu machen.",
            "Eine Virtual-Try-On-Funktion umsetzen, damit Nutzerinnen und Nutzer die empfohlenen Schuhe visuell sehen können.",
        ],
    )
    para(
        doc,
        "Dieses Feedback half uns, Bereiche zu identifizieren, in denen das Projekt verbessert "
        "werden musste.",
    )

    heading(doc, "Prüfung 2 – Fortschrittsprüfung", 2)
    para(
        doc,
        "In der zweiten Prüfung präsentierte unser Team das aktualisierte System, nachdem das "
        "in der ersten Prüfung erhaltene Feedback umgesetzt worden war.",
    )
    para(doc, "Wir demonstrierten Verbesserungen am System, darunter:")
    numbered(
        doc,
        [
            "Verfeinerung der Empfehlungslogik",
            "Verbesserungen der Benutzeroberfläche",
            "Konzeptionelle Entwicklung der Virtual-Try-On-Funktion",
        ],
    )
    para(doc, "Erhaltenes Feedback:", bold=True)
    para(
        doc,
        "Nach Bewertung unseres Fortschritts schlugen die Prüferinnen und Prüfer zusätzliche "
        "Verbesserungen vor:",
    )
    bullets(
        doc,
        [
            "Eine geschichtenbasierte Animation entwickeln, die das Problem und die von unserem System bereitgestellte Lösung erklärt.",
            "Eine Kostenanalyse des vorgeschlagenen Kiosksystems einbeziehen, um dessen Machbarkeit für die Umsetzung in der Praxis zu zeigen.",
        ],
    )
    para(
        doc,
        "Diese Vorschläge halfen uns, die Präsentation und die praktische Perspektive unseres "
        "Projekts zu verbessern.",
    )

    heading(doc, "Endgültige Einreichung und Demonstration")
    para(
        doc,
        "Am Tag der endgültigen Einreichung setzte unser Team die in der zweiten Prüfung "
        "gegebenen Vorschläge um.",
    )
    para(doc, "Wir bereiteten ein geschichtenbasiertes Animationsvideo vor und präsentierten es, das Folgendes erklärte:")
    numbered(
        doc,
        [
            "Das Problem, dem Sportlerinnen und Sportler bei der Auswahl von Sportschuhen gegenüberstehen",
            "Wie der PerformanceScale Smart Shoe Recommendation Kiosk dieses Problem löst",
            "Den Arbeitsprozess des Systems",
        ],
    )
    para(
        doc,
        "Die Animation zeigte klar die Nutzerreise, die Systemfunktionalität und den "
        "Empfehlungsprozess und erleichterte es den Bewerterinnen und Bewertern, Konzept "
        "und Wirkung der Lösung zu verstehen.",
    )
    para(
        doc,
        "Die Abschlusspräsentation zeigte erfolgreich unser technisches Konzept, unsere "
        "Innovation und die praktische Anwendung des Systems.",
    )
    add_image(doc, "page14_img01.jpeg", 5.8)
    para(doc, "https://drive.google.com/file/d/13GYwXNdFslyA6F7E-HcfRLaVlCDj0K0j/view?usp=sharing")
    para(doc, "Dieser Link führt zum Animationsvideo.")
    add_image(doc, "page15_img01.jpeg", 5.8)

    heading(doc, "Machbarkeit, zukünftiger Umfang und Literatur")
    heading(doc, "Machbarkeitsanalyse", 2)
    para(
        doc,
        "Das PerformanceScale Smart Shoe Recommendation Kiosk System ist so konzipiert, "
        "dass es praktisch und für die Umsetzung in der Praxis machbar ist, insbesondere in "
        "Sport-Einzelhandelsumgebungen.",
    )

    heading(doc, "Technische Machbarkeit", 2)
    para(doc, "Das System verwendet Technologien, die leicht verfügbar und weit verbreitet sind, zum Beispiel:")
    bullets(
        doc,
        [
            "Biometrische Sensoren zur Messung von Körpergröße und Gewicht",
            "Mikrocontroller oder Verarbeitungseinheiten zur Datenanalyse",
            "Touchscreen-Oberfläche für die Nutzerinteraktion",
            "Softwarebasierte Empfehlungsalgorithmen",
        ],
    )
    para(
        doc,
        "Da diese Komponenten allgemein verfügbar und leicht zu integrieren sind, kann das "
        "System entwickelt und umgesetzt werden, ohne dass eine sehr komplexe Infrastruktur "
        "erforderlich ist.",
    )

    heading(doc, "Wirtschaftliche Machbarkeit", 2)
    para(
        doc,
        "Das Kiosksystem kann in Sportfachgeschäften, Einkaufszentren und sportlichen "
        "Trainingszentren installiert werden. Durch personalisierte Schuhempfehlungen kann "
        "es die Kundenzufriedenheit verbessern und den Produktabsatz steigern.",
    )
    para(
        doc,
        "Die Umsetzungskosten sind moderat (*die Kosten des Systems angeben) im Vergleich "
        "zu dem Wert, den es durch Verbesserung des Kundenerlebnisses und Verringerung "
        "falscher Produktkäufe bietet.",
    )
    add_image(doc, "page16_img01.jpeg", 5.8)

    heading(doc, "Betriebliche Machbarkeit", 2)
    para(
        doc,
        "Das System ist einfach und benutzerfreundlich gestaltet. Kundinnen und Kunden können "
        "unabhängig mit dem Kiosk interagieren, ohne Unterstützung durch Verkaufspersonal. "
        "Der schrittweise Interaktionsablauf macht das System für Menschen unterschiedlicher "
        "Altersgruppen leicht nutzbar.",
    )

    heading(doc, "Zielgruppe und Empfehlungsansatz für die Zukunft", 2)
    para(
        doc,
        "Das Kiosksystem ist darauf ausgelegt, zwei primäre Nutzerkategorien zu bedienen, "
        "und Empfehlungen werden auf Grundlage ihrer Bedürfnisse erzeugt.",
    )
    para(doc, "1. Sportprofis und Athletinnen/Athleten", bold=True)
    para(
        doc,
        "Sportprofis benötigen Schuhe, die hohe Leistung und Verletzungsprävention unterstützen.",
    )
    para(doc, "Für diese Gruppe analysiert der Kiosk Faktoren wie:")
    bullets(
        doc,
        [
            "Sportart (Laufen, Fußball, Cricket usw.)",
            "Spielfläche (Rasen, Kunstrasen, Indoor-Plätze)",
            "Körpermaße und BMI",
            "Fußstruktur und -größe",
        ],
    )
    para(
        doc,
        "Auf Grundlage dieser Parameter empfiehlt das System leistungsorientierte Sportschuhe, "
        "die besseren Halt, Komfort und Unterstützung bei sportlichen Aktivitäten bieten.",
    )
    para(doc, "2. Allgemeine Nutzerinnen und Nutzer / allgemeine Kundschaft", bold=True)
    para(
        doc,
        "Viele Kundinnen und Kunden kaufen Sportschuhe für den Alltag, zum Gehen, für "
        "Freizeitsport oder Fitnessaktivitäten.",
    )
    para(doc, "Für diese Kategorie konzentriert sich das System auf:")
    bullets(
        doc,
        [
            "Komfort",
            "Passende Fußanpassung",
            "Gewichtsunterstützung",
            "Alltägliche Nutzbarkeit",
        ],
    )
    para(
        doc,
        "Die für allgemeine Nutzerinnen und Nutzer erzeugten Empfehlungen betonen Komfort, "
        "Haltbarkeit und ergonomische Unterstützung und machen sie für Alltagsaktivitäten geeignet.",
    )

    heading(doc, "Schlussfolgerung")
    para(
        doc,
        "Das PerformanceScale Smart Shoe Recommendation System bietet eine innovative "
        "Lösung für die Auswahl von Sportschuhwerk auf Grundlage wissenschaftlicher Analyse. "
        "Durch die Kombination biometrischer Sensoren, intelligenter Software und "
        "Nutzerinteraktion stellt das System sicher, dass Kundinnen und Kunden personalisierte "
        "Schuhempfehlungen erhalten.",
    )
    para(
        doc,
        "Dieses Projekt zeigt, wie Technologie die sportliche Leistung steigern und "
        "Einzelhandelserlebnisse verbessern kann.",
    )

    heading(doc, "Literatur / Quellen")
    numbered(
        doc,
        [
            "Forschungsartikel zur Biomechanik von Sportschuhwerk und zur Leistungsanalyse",
            "Studien zu biometrischen Messsystemen in Einzelhandelsumgebungen",
            "Dokumentation zu Sensortechnologien und eingebetteten Systemen",
            "Artikel zu intelligenten Kiosksystemen im Einzelhandel und in Selbstbedienungsanwendungen",
            "Online-Ressourcen zu Sportschuhdesign und Fußstrukturanalyse",
        ],
    )

    heading(doc, "GitHub-Repository")
    para(
        doc,
        "Der Quellcode und die Umsetzungsdetails des Projekts sind über das folgende "
        "GitHub-Repository zugänglich:",
    )
    para(doc, "Infosys Kiosk Project Repository:", bold=True)
    para(doc, "https://github.com/Vishnu0721/Performance_Scale")
    para(
        doc,
        "Dieses Repository enthält die Projektdateien, den Umsetzungscode und die Dokumentation "
        "zur Entwicklung des Infosys-Kiosk-Systems.",
    )

    heading(doc, "Zukünftiger Umfang")
    para(
        doc,
        "Das PerformanceScale Smart Shoe Recommendation System kann mit zusätzlichen "
        "Technologien und Funktionen weiter verbessert werden.",
    )
    para(doc, "Mögliche zukünftige Verbesserungen umfassen:")
    bullets(
        doc,
        [
            "Integration von Modellen der künstlichen Intelligenz für genauere Empfehlungen",
            "Entwicklung einer mit dem Kiosksystem verbundenen mobilen Anwendung",
            "Cloud-basierte Speicherung für Nutzerdaten und Analysen",
            "Fortschrittliche Fußdruck- und Ganganalysetechnologie",
            "Integration mit mehreren Sportmarken und Einzelhandelsplattformen",
        ],
    )
    para(
        doc,
        "In Zukunft könnten solche intelligenten Kioske zu einem Standardmerkmal in "
        "Sportfachgeschäften werden und Kundinnen und Kunden helfen, das am besten geeignete "
        "Schuhwerk durch wissenschaftliche Analyse auszuwählen.",
    )

    doc.save(REPO_OUT)
    try:
        doc.save(OUT)
        print(OUT)
    except PermissionError:
        alt = OUT.with_name("PERFORMANCE_SCALE_Deutsch_mit_Bildern.docx")
        doc.save(alt)
        print("LOCKED original, wrote", alt)
    print(REPO_OUT)


if __name__ == "__main__":
    build()
