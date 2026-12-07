"""Стили BJCP 2021 → app/data/bjcp-2021.json: код, название, категория и рамки OG / FG / IBU / EBC / ABV.

    python scripts/bjcp.py

Источник — github.com/beerjson/bjcp-json (MIT). Цвет переводится из SRM в EBC (× 1.97).
У специальных стилей (фруктовые, пряные, дикие и т. п.) рамки берутся от базового стиля — там null.
Категорий 27 (исторические) и 33 (выдержка в дереве) в источнике нет.
У 21B Specialty IPA общих рамок нет: в источнике под этим кодом стоят рамки Black IPA. Здесь у самого 21B
рамки пустые, а подстили (SPECIALTY_IPA, рамки — с bjcp.org) идут следом под тем же кодом: «Specialty IPA: Red IPA».
"""
import json
import urllib.request
from pathlib import Path

URL = "https://raw.githubusercontent.com/beerjson/bjcp-json/main/styles/bjcp_styleguide-2021.json"
OUT = Path(__file__).resolve().parent.parent / "app" / "data" / "bjcp-2021.json"


# подстили 21B: название, OG, FG, IBU, SRM, ABV
SPECIALTY_IPA = [
    ("Belgian IPA", (1.058, 1.080), (1.008, 1.016), (50, 100), (5, 8), (6.2, 9.5)),
    ("Black IPA", (1.050, 1.085), (1.010, 1.018), (50, 90), (25, 40), (5.5, 9.0)),
    ("Brown IPA", (1.056, 1.070), (1.008, 1.016), (40, 70), (18, 35), (5.5, 7.5)),
    ("Red IPA", (1.056, 1.070), (1.008, 1.016), (40, 70), (11, 17), (5.5, 7.5)),
    ("Rye IPA", (1.056, 1.075), (1.008, 1.014), (50, 75), (6, 14), (5.5, 8.0)),
    ("White IPA", (1.056, 1.065), (1.010, 1.016), (40, 70), (5, 6), (5.5, 7.0)),
    ("Brut IPA", (1.046, 1.057), (0.990, 1.004), (20, 30), (2, 4), (6.0, 7.5)),
]


def with_specialty_ipa(styles):
    """21B без рамок и его подстили сразу за ним."""
    out = []
    for s in styles:
        if s["code"] != "21B":
            out.append(s)
            continue
        out.append({**s, "og": None, "fg": None, "ibu": None, "ebc": None, "abv": None})
        for name, og, fg, ibu, srm, abv in SPECIALTY_IPA:
            out.append({"code": "21B", "name": f"{s['name']}: {name}", "category": s["category"],
                        "og": list(og), "fg": list(fg), "ibu": [float(v) for v in ibu],
                        "ebc": [round(v * 1.97, 0) for v in srm], "abv": list(abv)})
    return out


def span(style, key, scale=1.0, digits=3):
    r = style.get(key)
    if not r:
        return None
    return [round(r["minimum"]["value"] * scale, digits), round(r["maximum"]["value"] * scale, digits)]


def main():
    with urllib.request.urlopen(URL, timeout=30) as resp:
        styles = json.load(resp)["beerjson"]["styles"]
    out = [{
        "code": s["style_id"],
        "name": s["name"],
        "category": s["category"],
        "og": span(s, "original_gravity"),
        "fg": span(s, "final_gravity"),
        "ibu": span(s, "international_bitterness_units", digits=0),
        "ebc": span(s, "color", 1.97, 0),
        "abv": span(s, "alcohol_by_volume", digits=1),
    } for s in styles]
    out = with_specialty_ipa(out)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"{OUT.name}: {len(out)} стилей")


if __name__ == "__main__":
    main()
