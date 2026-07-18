#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Met à jour data/coverage.json d'après les manifests générés.

Version étendue du script du §6 de docs/generation-workflow.md :
ajoute automatiquement les villes absentes (bbox lue dans villes.json,
tuiles attendues recalculées en slippy z=14, comme le générateur).

Usage : python3 tools/update-coverage.py   (depuis la racine du dépôt)
"""
import json
import math
from datetime import datetime, timezone
from pathlib import Path

TILE_Z = 14

def deg2tile(lat, lon, z):
    n = 2 ** z
    x = int((lon + 180.0) / 360.0 * n)
    lat_r = math.radians(lat)
    y = int((1.0 - math.asinh(math.tan(lat_r)) / math.pi) / 2.0 * n)
    return x, y

def tiles_expected(bbox, z=TILE_Z):
    x1, y1 = deg2tile(bbox["n"], bbox["w"], z)  # nord-ouest
    x2, y2 = deg2tile(bbox["s"], bbox["e"], z)  # sud-est
    return (abs(x2 - x1) + 1) * (abs(y2 - y1) + 1)

def main():
    cov = json.loads(Path("data/coverage.json").read_text(encoding="utf-8"))
    villes = json.loads(Path("villes.json").read_text(encoding="utf-8"))
    by_slug = {c["slug"]: c for c in cov["cities"]}

    for city in villes["cities"]:
        slug = city["slug"]
        mpath = Path(f"data/{slug}/manifest.json")
        if not mpath.exists():
            continue
        manifest = json.loads(mpath.read_text(encoding="utf-8"))
        generated = sum(1 for t in manifest["tiles"].values() if "generated" in t)
        bbox = city.get("bbox")
        expected = tiles_expected(bbox) if bbox else len(manifest["tiles"])

        entry = by_slug.get(slug)
        if entry is None:
            entry = {"slug": slug, "bbox": bbox, "tilesExpected": expected,
                     "tilesGenerated": generated, "partial": generated < expected}
            cov["cities"].append(entry)
            by_slug[slug] = entry
        else:
            entry["bbox"] = bbox or entry.get("bbox")
            entry["tilesExpected"] = expected
            entry["tilesGenerated"] = generated
            entry["partial"] = generated < expected

    cov["generatedAt"] = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    Path("data/coverage.json").write_text(
        json.dumps(cov, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    for c in cov["cities"]:
        flag = "⚠ partiel" if c["partial"] else "✓ complet"
        print(f"{c['slug']:<12} {c['tilesGenerated']:>3}/{c['tilesExpected']:<3} {flag}")
    print("coverage.json mis à jour.")

if __name__ == "__main__":
    main()
