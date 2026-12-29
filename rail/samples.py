#!/usr/bin/env python3
"""Example files of the public demo, from the same lists as the tables behind them (dbt/seeds/beispiele).

  samples.py           write editor/samples/
  samples.py --check   fail if a file there does not match its list (scripts/smoke-test.sh)

Three formats on purpose, as they arrive in practice: CSV with semicolons and German dates, Excel, JSON.
Public holidays by the laws of the states, summer holidays as agreed by the states, events as announced by the organisers.
"""
import csv
import io
import json
import sys
import zipfile
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SEEDS, FILES = ROOT / "dbt/seeds/beispiele", ROOT.parent / "editor/samples"
ESCAPES = str.maketrans({"&": "&amp;", "<": "&lt;", ">": "&gt;"})


def as_csv(names, rows):
    out = io.StringIO()
    writer = csv.writer(out, delimiter=";", lineterminator="\r\n")
    writer.writerow([name.capitalize() for name in names])
    writer.writerows([[f"{date.fromisoformat(v):%d.%m.%Y}" if name == "datum" else v for name, v in zip(names, row)] for row in rows])
    return out.getvalue().encode()


def as_json(names, rows):
    return (json.dumps([dict(zip(names, row)) for row in rows], ensure_ascii=False, indent=2) + "\n").encode()


def as_excel(names, rows):
    """The smallest workbook Excel opens; always the same bytes for the same rows."""
    def cell(column, number, name, value):
        at = f"{chr(65 + column)}{number}"
        if number > 1 and name in {"beginn", "ende"}:
            return f'<c r="{at}" s="1"><v>{(date.fromisoformat(value) - date(1899, 12, 30)).days}</v></c>'
        return f'<c r="{at}" t="inlineStr"><is><t>{value.translate(ESCAPES)}</t></is></c>'
    lines = [[name.capitalize() for name in names], *rows]
    sheet = "".join(f'<row r="{n}">{"".join(cell(i, n, names[i], v) for i, v in enumerate(line))}</row>' for n, line in enumerate(lines, 1))
    head, main = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    office, package = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", "http://schemas.openxmlformats.org/package/2006"
    kind = "application/vnd.openxmlformats-officedocument.spreadsheetml"
    parts = {
        "[Content_Types].xml": f'<Types xmlns="{package}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="{kind}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="{kind}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="{kind}.styles+xml"/></Types>',
        "_rels/.rels": f'<Relationships xmlns="{package}/relationships"><Relationship Id="rId1" Type="{office}/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        "xl/workbook.xml": f'<workbook xmlns="{main}" xmlns:r="{office}"><sheets><sheet name="Sommerferien" sheetId="1" r:id="rId1"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": f'<Relationships xmlns="{package}/relationships"><Relationship Id="rId1" Type="{office}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="{office}/styles" Target="styles.xml"/></Relationships>',
        "xl/styles.xml": f'<styleSheet xmlns="{main}"><fonts count="1"><font/></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf xfId="0"/><xf numFmtId="14" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>',
        "xl/worksheets/sheet1.xml": f'<worksheet xmlns="{main}"><cols><col min="1" max="1" width="26" customWidth="1"/><col min="2" max="3" width="12" customWidth="1"/></cols><sheetData>{sheet}</sheetData></worksheet>',
    }
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        for name, content in parts.items():
            archive.writestr(zipfile.ZipInfo(name), head + content)   # stored, not packed: small, and the same with every zlib
    return out.getvalue()


SAMPLES = {"feiertage.csv": ("feiertage", as_csv), "sommerferien-2026.xlsx": ("sommerferien_2026", as_excel), "grossveranstaltungen.json": ("grossveranstaltungen", as_json)}

if __name__ == "__main__":
    for file, (seed, write) in SAMPLES.items():
        names, *rows = csv.reader((SEEDS / f"{seed}.csv").read_text().splitlines())
        content = write(names, rows)
        if "--check" not in sys.argv:
            (FILES / file).write_bytes(content)
        elif (FILES / file).read_bytes() != content:
            sys.exit(f"editor/samples/{file} does not match its list: run rail/samples.py")
    print(f"{len(SAMPLES)} example files")
