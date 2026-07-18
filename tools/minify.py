#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Minification des assets d'alombre.net — produit les fichiers `.min` servis
en production, à partir des sources qui restent lisibles et modifiables.

  js/<nom>.js      → js/<nom>.min.js     (sauf vendor/ et *.min.js déjà faits)
  css/style.css    → css/style.min.css

S'appuie sur rjsmin / rcssmin (embarqués dans tools/vendor/, sans Node ni
chaîne de build). Minification sûre : chaînes, gabarits et expressions
régulières sont préservés — aucune régression fonctionnelle.

Usage :
  python3 tools/minify.py            # minifie tout et affiche le gain
Appelé aussi automatiquement en fin de tools/generate-cities.py, pour que
les .min soient toujours à jour avant chaque livraison.
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent / "vendor"))
import rjsmin   # noqa: E402
import rcssmin  # noqa: E402


def _write_min(src: Path, dst: Path, minifier) -> tuple:
    raw = src.read_text(encoding="utf-8")
    mini = minifier(raw)
    dst.write_text(mini, encoding="utf-8")
    return len(raw.encode("utf-8")), len(mini.encode("utf-8"))


def minify_all(verbose: bool = True) -> None:
    total_before = total_after = 0
    jobs = []

    for js in sorted((ROOT / "js").glob("*.js")):
        if js.name.endswith(".min.js"):
            continue
        jobs.append((js, js.with_suffix(".min.js"), rjsmin.jsmin))

    css = ROOT / "css" / "style.css"
    if css.exists():
        jobs.append((css, css.with_name("style.min.css"), rcssmin.cssmin))

    for src, dst, minifier in jobs:
        before, after = _write_min(src, dst, minifier)
        total_before += before
        total_after += after
        if verbose:
            pct = (1 - after / before) * 100 if before else 0
            print(f"  {src.relative_to(ROOT)} : {before:>7} → {after:>7} o  (-{pct:.0f} %)")

    if verbose and total_before:
        pct = (1 - total_after / total_before) * 100
        print(f"Total : {total_before} → {total_after} octets  (-{pct:.0f} %)")


if __name__ == "__main__":
    minify_all()
