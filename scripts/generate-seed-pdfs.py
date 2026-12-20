#!/usr/bin/env python3
"""Gera os PDFs-semente da Bibliotheca a partir de textos de domínio público
do Project Gutenberg (https://www.gutenberg.org). O texto é reproduzido sem
alterações de conteúdo; apenas a tipografia (capa, margens, sumário PDF) é
nossa. Cada PDF traz página de atribuição com a fonte e o nº do eBook.

Uso:  pip install reportlab && python3 scripts/generate-seed-pdfs.py
      python3 scripts/generate-seed-pdfs.py --only dom-casmurro,frankenstein,alice-wonderland
      SEED_BOOKS_ONLY=dom-casmurro,frankenstein python3 scripts/generate-seed-pdfs.py
Saída: public/books/<slug>.pdf + public/books/manifest.json
Sem seleção, gera as 15 obras (uso local completo). Com --only/SEED_BOOKS_ONLY,
gera só os slugs pedidos e um manifest.json só com eles — é o que o deploy
do GitHub Pages faz (3 PDFs de demonstração, sem versionar binários no repo).
"""
import argparse, json, os, re, sys, urllib.request
from pathlib import Path
from xml.sax.saxutils import escape

try:
    from reportlab.lib.pagesizes import A5
    from reportlab.lib.units import mm
    from reportlab.lib.colors import HexColor
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.enums import TA_CENTER, TA_JUSTIFY
    from reportlab.platypus import (SimpleDocTemplate, Paragraph, Spacer,
                                    PageBreak, KeepTogether)
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
except ImportError:
    sys.exit("Instale o reportlab: pip install reportlab")

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "books"
OUT.mkdir(parents=True, exist_ok=True)

# slug, gutenberg id, título, autor, ano original, cor da capa
BOOKS = [
    ("dom-casmurro", 55752, "Dom Casmurro", "Machado de Assis", 1899, "#3a2418"),
    ("memorias-postumas", 54829, "Memórias Póstumas de Brás Cubas", "Machado de Assis", 1881, "#2c1e33"),
    ("quincas-borba", 55682, "Quincas Borba", "Machado de Assis", 1891, "#1f2d24"),
    ("frankenstein", 84, "Frankenstein", "Mary Shelley", 1818, "#16202b"),
    ("dracula", 345, "Dracula", "Bram Stoker", 1897, "#33141a"),
    ("dorian-gray", 174, "The Picture of Dorian Gray", "Oscar Wilde", 1890, "#2e2440"),
    ("pride-and-prejudice", 1342, "Pride and Prejudice", "Jane Austen", 1813, "#40301c"),
    ("sherlock-holmes", 1661, "The Adventures of Sherlock Holmes", "Arthur Conan Doyle", 1892, "#1d2b2b"),
    ("alice-wonderland", 11, "Alice's Adventures in Wonderland", "Lewis Carroll", 1865, "#243447"),
    ("treasure-island", 120, "Treasure Island", "Robert Louis Stevenson", 1883, "#33270f"),
    ("time-machine", 35, "The Time Machine", "H. G. Wells", 1895, "#1c2433"),
    ("meditations", 2680, "Meditations", "Marcus Aurelius", 180, "#2b2118"),
    ("zarathustra", 1998, "Thus Spake Zarathustra", "Friedrich Nietzsche", 1883, "#26182e"),
    ("leaves-of-grass", 1322, "Leaves of Grass", "Walt Whitman", 1855, "#20301e"),
    ("beowulf", 16328, "Beowulf", "Anonymous (trad. J. Lesslie Hall)", 1000, "#2f1f16"),
]

SERIF, SERIF_B, SERIF_I = "Times-Roman", "Times-Bold", "Times-Italic"
for name, path in [("Serif", "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf"),
                   ("Serif-Bold", "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf"),
                   ("Serif-Italic", "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Italic.ttf")]:
    if Path(path).exists():
        pdfmetrics.registerFont(TTFont(name, path))
if "Serif" in pdfmetrics.getRegisteredFontNames():
    SERIF, SERIF_B = "Serif", "Serif-Bold"
    SERIF_I = "Serif-Italic" if "Serif-Italic" in pdfmetrics.getRegisteredFontNames() else "Serif"
    pdfmetrics.registerFontFamily("Serif", normal="Serif", bold="Serif-Bold", italic="Serif-Italic")

GOLD, BEIGE, INK = HexColor("#C5A572"), HexColor("#E9DCC3"), HexColor("#241a12")
CHAPTER = re.compile(r"^(chapter|cap[ií]tulo|letter|part|livro|book|canto|section|"
                     r"prologue|preface|introduction|contents|[ivxlcdm]{1,7}\.?)\b", re.I)


def fetch(gid: int) -> str:
    for url in (f"https://www.gutenberg.org/files/{gid}/{gid}-0.txt",
                f"https://www.gutenberg.org/cache/epub/{gid}/pg{gid}.txt"):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Bibliotheca/1.0 (seed generator)"})
            return urllib.request.urlopen(req, timeout=60).read().decode("utf-8", "replace")
        except Exception:
            continue
    raise SystemExit(f"Não consegui baixar o eBook {gid} do Project Gutenberg")


def body_text(raw: str) -> str:
    m = re.search(r"\*\*\* START OF.*?\*\*\*", raw, re.S)
    if m:
        raw = raw[m.end():]
    m = re.search(r"\*\*\* END OF", raw)
    if m:
        raw = raw[:m.start()]
    return raw.strip()


def is_heading(block: str) -> bool:
    if "\n" in block or len(block) > 78 or len(block) < 3:
        return False
    if CHAPTER.match(block):
        return True
    letters = [c for c in block if c.isalpha()]
    return len(letters) >= 4 and sum(c.isupper() for c in letters) / len(letters) > 0.85


class Doc(SimpleDocTemplate):
    def afterFlowable(self, flowable):
        if isinstance(flowable, Paragraph) and flowable.style.name == "Heading":
            text = flowable.getPlainText()
            key = f"h-{abs(hash((text, self.page)))}"
            self.canv.bookmarkPage(key)
            self.canv.addOutlineEntry(text[:80], key, 0, 0)


def build(slug, gid, title, author, year, cover_hex):
    text = body_text(fetch(gid))
    cover = HexColor(cover_hex)
    styles = {
        "coverTitle": ParagraphStyle("ct", fontName=SERIF_B, fontSize=30, leading=36,
                                     textColor=BEIGE, alignment=TA_CENTER),
        "coverAuthor": ParagraphStyle("ca", fontName=SERIF_I, fontSize=15, leading=20,
                                      textColor=GOLD, alignment=TA_CENTER),
        "coverSub": ParagraphStyle("cs", fontName=SERIF, fontSize=10, leading=14,
                                   textColor=GOLD, alignment=TA_CENTER),
        "body": ParagraphStyle("body", fontName=SERIF, fontSize=10.5, leading=15.5,
                               textColor=INK, alignment=TA_JUSTIFY, spaceAfter=7,
                               firstLineIndent=12),
        "verse": ParagraphStyle("verse", fontName=SERIF, fontSize=10.5, leading=15,
                                textColor=INK, spaceAfter=7, leftIndent=14),
        "Heading": ParagraphStyle("Heading", fontName=SERIF_B, fontSize=14, leading=18,
                                  textColor=HexColor("#4a3421"), alignment=TA_CENTER,
                                  spaceBefore=18, spaceAfter=12),
        "note": ParagraphStyle("note", fontName=SERIF_I, fontSize=9.5, leading=14,
                               textColor=HexColor("#55452F"), alignment=TA_CENTER),
    }
    story = [Spacer(1, 52 * mm),
             Paragraph(escape(title).upper(), styles["coverTitle"]),
             Spacer(1, 8 * mm),
             Paragraph("— ◆ —", styles["coverAuthor"]),
             Spacer(1, 8 * mm),
             Paragraph(escape(author), styles["coverAuthor"]),
             Spacer(1, 26 * mm),
             Paragraph(f"BIBLIOTHECA · {year}", styles["coverSub"]),
             PageBreak(),
             Paragraph("Sobre esta edição", styles["Heading"]),
             Paragraph(
                 f"Texto de domínio público reproduzido a partir do Project Gutenberg "
                 f"(eBook nº {gid}, https://www.gutenberg.org/ebooks/{gid}), sem alterações "
                 f"de conteúdo. A capa e a tipografia desta edição digital foram geradas "
                 f"pela Bibliotheca. Verifique o estatuto de direitos no seu país antes de "
                 f"redistribuir comercialmente.", styles["note"]),
             PageBreak()]
    for block in re.split(r"\n\s*\n", text):
        block = block.strip("\n ")
        if not block.strip():
            continue
        lines = [ln.strip() for ln in block.splitlines() if ln.strip()]
        joined = " ".join(lines)
        if joined.startswith("[Illustration"):
            continue
        if is_heading(joined):
            story.append(Paragraph(escape(joined.title() if joined.isupper() else joined),
                                   styles["Heading"]))
        elif len(lines) >= 4 and sum(len(ln) for ln in lines) / len(lines) < 52:
            story.append(Paragraph("<br/>".join(escape(ln) for ln in lines), styles["verse"]))
        else:
            story.append(Paragraph(escape(joined), styles["body"]))

    def cover_page(canv, doc):
        canv.saveState()
        canv.setFillColor(cover); canv.rect(0, 0, *A5, stroke=0, fill=1)
        canv.setStrokeColor(GOLD); canv.setLineWidth(1.4)
        canv.rect(12 * mm, 12 * mm, A5[0] - 24 * mm, A5[1] - 24 * mm)
        canv.setLineWidth(0.5)
        canv.rect(14.5 * mm, 14.5 * mm, A5[0] - 29 * mm, A5[1] - 29 * mm)
        canv.restoreState()

    def later_pages(canv, doc):
        canv.saveState()
        canv.setFillColor(HexColor("#f7f0dd")); canv.rect(0, 0, *A5, stroke=0, fill=1)
        canv.setFillColor(HexColor("#8a7350")); canv.setFont(SERIF_I, 8)
        canv.drawCentredString(A5[0] / 2, A5[1] - 13 * mm, title)
        canv.drawCentredString(A5[0] / 2, 12 * mm, f"— {doc.page} —")
        canv.restoreState()

    path = OUT / f"{slug}.pdf"
    doc = Doc(str(path), pagesize=A5, title=title, author=author,
              subject=f"Project Gutenberg eBook {gid} (domínio público)",
              leftMargin=18 * mm, rightMargin=18 * mm, topMargin=18 * mm, bottomMargin=16 * mm)
    doc.build(story, onFirstPage=cover_page, onLaterPages=later_pages)
    return path


def selected_books(only: str | None):
    """Filtra BOOKS pelos slugs de --only/SEED_BOOKS_ONLY (vazio = todos)."""
    wanted = [slug.strip() for slug in (only or "").split(",") if slug.strip()]
    if not wanted:
        return BOOKS
    known = {book[0] for book in BOOKS}
    unknown = [slug for slug in wanted if slug not in known]
    if unknown:
        raise SystemExit(
            f"Slug(s) desconhecido(s): {', '.join(unknown)}. "
            f"Disponíveis: {', '.join(sorted(known))}"
        )
    # Preserva a ordem do catálogo, não a da lista de seleção.
    return [book for book in BOOKS if book[0] in set(wanted)]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Gera os PDFs-semente da Bibliotheca.")
    parser.add_argument(
        "--only",
        default=os.environ.get("SEED_BOOKS_ONLY", ""),
        help="slugs separados por vírgula (ex.: dom-casmurro,frankenstein); "
             "padrão: variável SEED_BOOKS_ONLY ou todas as obras",
    )
    args = parser.parse_args()
    manifest = []
    for slug, gid, title, author, year, color in selected_books(args.only):
        p = build(slug, gid, title, author, year, color)
        manifest.append({"slug": slug, "gutenbergId": gid, "file": f"books/{slug}.pdf",
                         "bytes": p.stat().st_size})
        print(slug, p.stat().st_size)
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2))
