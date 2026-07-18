#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Générateur des pages locales d'alombre.net.

Lit villes.json + index.html et produit :
  - une page <slug>/index.html par ville (sauf la ville "home", servie par /) ;
  - js/cities.js (registre runtime pour la personnalisation dynamique) ;
  - la section "Villes" du sitemap.xml (réécrite entre les marqueurs).

Usage : python3 tools/generate-cities.py   (depuis la racine du site)

Extensible : ajouter une ville dans villes.json puis relancer.
Pour un autre pays : ajouter un champ country/lang dans le registre et
décliner BASE_URL + les gabarits de textes ci-dessous.
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASE_URL = "https://alombre.net"

def load_registry():
    data = json.loads((ROOT / "villes.json").read_text(encoding="utf-8"))
    return data["cities"]

def esc(s):
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")

def city_head_meta(city):
    name, prep = city["name"], city["prep"]
    title = f"À l'ombre {prep} — Itinéraires piétons pour les fortes chaleurs | alombre"
    desc = (f"Canicule {prep} ? Calculez gratuitement votre itinéraire piéton à l'ombre : "
            f"trajet le plus frais rue par rue, heure par heure, refuges de fraîcheur et "
            f"indice de confort thermique ACI.")
    url = f"{BASE_URL}/{city['slug']}/"
    return title, desc, url

def build_jsonld(city, url, title, desc):
    name, prep = city["name"], city["prep"]
    faq_entities = [{
        "@type": "Question",
        "name": item["q"],
        "acceptedAnswer": {"@type": "Answer", "text": item["a"]}
    } for item in city.get("faq", [])]
    graph = {
        "@context": "https://schema.org",
        "@graph": [
            {
                "@type": "WebApplication",
                "@id": f"{url}#app",
                "name": "alombre",
                "url": url,
                "description": desc,
                "applicationCategory": "TravelApplication",
                "operatingSystem": "Any (navigateur web)",
                "offers": {"@type": "Offer", "price": "0", "priceCurrency": "EUR"},
                "areaServed": {"@type": "City", "name": name},
                "inLanguage": "fr-FR"
            },
            {
                "@type": "BreadcrumbList",
                "itemListElement": [
                    {"@type": "ListItem", "position": 1, "name": "alombre", "item": f"{BASE_URL}/"},
                    {"@type": "ListItem", "position": 2, "name": f"À l'ombre {prep}", "item": url}
                ]
            }
        ]
    }
    if faq_entities:
        graph["@graph"].append({"@type": "FAQPage", "@id": f"{url}#faq", "mainEntity": faq_entities})
    return json.dumps(graph, ensure_ascii=False, indent=2)

def build_article(city, registry_by_slug):
    """Contenu éditorial localisé qui remplace l'article de la page d'accueil."""
    name, prep = city["name"], city["prep"]
    faq_html = "\n".join(
        f"    <details>\n      <summary>{esc(item['q'])}</summary>\n      <p>{esc(item['a'])}</p>\n    </details>"
        for item in city.get("faq", [])
    )
    neighbors = []
    for slug in city.get("neighbors", []):
        n = registry_by_slug.get(slug)
        if not n:
            continue
        href = "../" if n.get("home") else f"../{n['slug']}/"
        neighbors.append(f'<a href="{href}">À l\'ombre {esc(n["prep"])}</a>')
    neighbors_html = " · ".join(neighbors)
    return f"""<article class="seo-content">
  <h1>Traversez {esc(name)} par les rues les plus fraîches</h1>

  <p>{esc(city["intro"])}</p>

  <h2>Trois itinéraires {esc(prep)} : confortable, compromis ou rapide</h2>
  <p>
    Pour chaque trajet à pied {esc(prep)}, <strong>alombre</strong> compare le réseau piéton réel
    d'OpenStreetMap avec l'ombre portée par chaque bâtiment, calculée d'après la hauteur des
    immeubles et la position exacte du soleil à l'heure de votre déplacement. Trois options
    s'affichent — la plus confortable, le meilleur compromis et la plus rapide — avec, pour
    chacune, la durée, la part du parcours à l'ombre, la température ressentie estimée et
    l'indice de confort thermique ACI. Le temps supplémentaire est toujours indiqué :
    c'est vous qui décidez.
  </p>

  <h2>La météo et les refuges de fraîcheur intégrés</h2>
  <p>
    La météo du jour {esc(prep)} — température, humidité, vent, pluie — est prise en compte
    automatiquement, et les passages couverts cartographiés dans OpenStreetMap comptent comme
    de l'ombre parfaite lorsqu'ils sont ouverts. Un guidage piéton pas à pas vous accompagne
    ensuite rue par rue, avec recalcul si vous vous écartez du parcours. L'application est
    gratuite, sans compte, et s'installe sur iPhone comme sur Android.
  </p>

  <section class="seo-faq" aria-label="Questions fréquentes">
    <h2>Questions fréquentes — {esc(name)}</h2>
{faq_html}
  </section>

  <section aria-label="Autres villes">
    <h2>alombre dans d'autres villes</h2>
    <p>{neighbors_html} · <a href="../">Toutes les villes</a></p>
  </section>

  <footer class="seo-footer-note">
    <p>
      alombre — <a href="{BASE_URL}/">alombre.net</a> · Itinéraires piétons à l'ombre {esc(prep)}
      et dans les principales villes françaises · Données : OpenStreetMap, Open-Meteo ·
      Guides : <a href="../chien-canicule-paris.html">promener son chien en canicule</a> ·
      <a href="../canicule-paris.html">se déplacer pendant une canicule</a> ·
      <a href="../ombre-paris.html">comment la carte de l'ombre est calculée</a>.
    </p>
    <p>📸 Suivez l'aventure sur <a href="https://www.instagram.com/alombreavecmonchien/">Instagram @alombreavecmonchien</a>.</p>
  </footer>
</article>"""

def generate_city_page(index_html, city, registry_by_slug):
    html = index_html
    title, desc, url = city_head_meta(city)
    name, prep = city["name"], city["prep"]

    # -- Métadonnées de tête --
    html = re.sub(r"<title>.*?</title>", f"<title>{esc(title)}</title>", html, flags=re.S)
    html = re.sub(r'(<meta name="description" content=").*?(">)', rf"\g<1>{esc(desc)}\g<2>", html)
    html = re.sub(r'(<link rel="canonical" href=").*?(">)', rf"\g<1>{url}\g<2>", html)
    html = re.sub(r'(<meta property="og:title" content=").*?(">)', rf"\g<1>{esc(title)}\g<2>", html)
    html = re.sub(r'(<meta property="og:description" content=").*?(">)', rf"\g<1>{esc(desc)}\g<2>", html)
    html = re.sub(r'(<meta property="og:url" content=").*?(">)', rf"\g<1>{url}\g<2>", html)
    html = re.sub(r'(<meta name="twitter:title" content=").*?(">)', rf"\g<1>{esc(title)}\g<2>", html)
    html = re.sub(r'(<meta name="twitter:description" content=").*?(">)', rf"\g<1>{esc(desc)}\g<2>", html)

    # -- Données structurées : remplace le premier bloc JSON-LD --
    jsonld = build_jsonld(city, url, title, desc)
    html = re.sub(
        r'<script type="application/ld\+json">.*?</script>',
        f'<script type="application/ld+json">\n{jsonld}\n</script>',
        html, count=1, flags=re.S
    )

    # -- H1 du panneau (titre d'instructions) --
    html = re.sub(
        r'(<strong class="instructions__title">).*?(</strong>)',
        rf"\g<1>Traversez {esc(name)} par les rues les plus fraîches.\g<2>",
        html
    )

    # -- Article éditorial localisé --
    html = re.sub(
        r'<article class="seo-content">.*?</article>',
        build_article(city, registry_by_slug),
        html, count=1, flags=re.S
    )

    # -- Configuration runtime de la ville (avant le premier script) --
    config = json.dumps({"slug": city["slug"], "name": name, "prep": prep,
                         "lat": city["lat"], "lon": city["lon"], "zoom": city.get("zoom", 16)},
                        ensure_ascii=False)
    anchor = '<script src="vendor/leaflet/leaflet.js"'
    if anchor not in html:
        raise RuntimeError(
            f"Ancrage introuvable pour injecter ALOMBRE_CITY ({city['slug']}) : "
            f"la balise « {anchor} » a changé dans index.html — mettre à jour le générateur."
        )
    html = html.replace(anchor, f'<script>window.ALOMBRE_CITY = {config};</script>\n{anchor}', 1)

    # -- Chemins relatifs depuis /slug/ --
    for prefix in ('href="css/', 'src="js/', 'href="icons/', 'href="manifest.json',
                   'href="vendor/', 'src="vendor/',
                   'href="canicule-paris.html', 'href="ombre-paris.html'):
        html = html.replace(prefix, prefix.replace('="', '="../'))

    return html

def generate_cities_js(cities):
    runtime = {c["slug"]: {"name": c["name"], "prep": c["prep"], "lat": c["lat"],
                           "lon": c["lon"], "zoom": c.get("zoom", 16), "home": c.get("home", False)}
               for c in cities}
    body = json.dumps(runtime, ensure_ascii=False, indent=2)
    return ("/*\n * Cities.js — registre des villes (GÉNÉRÉ par tools/generate-cities.py\n"
            " * depuis villes.json — ne pas éditer à la main).\n */\n"
            f"const CityRegistry = {body};\n")

def update_sitemap(cities):
    path = ROOT / "sitemap.xml"
    xml = path.read_text(encoding="utf-8")
    entries = "\n".join(
        f"  <url>\n    <loc>{BASE_URL}/{c['slug']}/</loc>\n    <changefreq>monthly</changefreq>\n    <priority>0.9</priority>\n  </url>"
        for c in cities if not c.get("home")
    )
    block = f"<!-- villes:debut -->\n{entries}\n  <!-- villes:fin -->"
    if "<!-- villes:debut -->" in xml:
        xml = re.sub(r"<!-- villes:debut -->.*?<!-- villes:fin -->", block, xml, flags=re.S)
    else:
        xml = xml.replace("</urlset>", f"  {block}\n</urlset>")
    path.write_text(xml, encoding="utf-8")

def main():
    cities = load_registry()
    registry_by_slug = {c["slug"]: c for c in cities}
    index_html = (ROOT / "index.html").read_text(encoding="utf-8")

    generated = []
    for city in cities:
        if city.get("home"):
            continue
        out_dir = ROOT / city["slug"]
        out_dir.mkdir(exist_ok=True)
        (out_dir / "index.html").write_text(generate_city_page(index_html, city, registry_by_slug), encoding="utf-8")
        generated.append(city["slug"])

    (ROOT / "js" / "cities.js").write_text(generate_cities_js(cities), encoding="utf-8")
    update_sitemap(cities)

    # Minification des assets servis en prod (.min.js / .min.css). Se fait ici
    # pour que les .min soient toujours à jour à la livraison — les pages
    # référencent les versions minifiées, les sources restent lisibles.
    from minify import minify_all
    minify_all(verbose=False)

    print(f"Pages générées : {', '.join(generated)}")
    print("js/cities.js, sitemap.xml et assets .min mis à jour.")

if __name__ == "__main__":
    sys.exit(main())
