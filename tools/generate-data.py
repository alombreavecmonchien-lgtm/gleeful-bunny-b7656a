#!/usr/bin/env python3
"""Générateur de tuiles de données pré-parsées Overpass pour alombre.net.

Une tuile slippy z=14 par ville, JSON compact au format alombre (clés courtes,
coords baked-in). Idempotent : tuile déjà présente = skip, sauf --force.
Manifest par ville mis à jour à chaque tuile.

Usage :
    python tools/generate-data.py --city paris --tiles 8298,5637
    python tools/generate-data.py --city paris --tiles 8298,5637 8298,5638 --force

Stdlib pure — pas de dépendance externe.
"""
import argparse
import hashlib
import json
import math
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

# ---------------------------------------------------------------------------
# Constantes
# ---------------------------------------------------------------------------

SCHEMA_VERSION = 1
TILE_ZOOM = 14

DEFAULT_HEIGHT = 15    # bâtiment sans étage renseigné (mètres)
LEVEL_HEIGHT = 3       # hauteur estimée par étage (mètres)
MAX_HEIGHT = 90        # plafond pour éviter les valeurs OSM aberrantes

COORD_DECIMALS = 5     # ~1 m de précision, largement suffisant pour piéton

# Pool de mirrors Overpass, rotation à chaque tentative
OVERPASS_URLS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.osm.jp/api/interpreter",
]

HIGHWAY_TYPES = [
    "footway", "path", "pedestrian", "living_street", "residential",
    "unclassified", "tertiary", "secondary", "primary", "service",
    "steps", "track", "corridor",
]

USER_AGENT = "alombre-net-datagen/1.0 (contact: glen.2c@gmail.com)"

RATE_LIMIT_SECONDS = 3.0        # entre deux tuiles (politesse Overpass)
BACKOFF_BASE_SECONDS = 5.0      # 5, 10, 20, 40 s entre tentatives
MAX_ATTEMPTS_PER_TILE = 4
CLIENT_TIMEOUT_SECONDS = 60     # marge sur le [timeout:35] côté serveur

REPO_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = REPO_ROOT / "data"
VILLES_JSON = REPO_ROOT / "villes.json"

# Temps moyen estimé par tuile en production (rate-limit + query Overpass)
# Utilisé uniquement par --dry-run pour donner une idée à Glen.
ESTIMATED_SECONDS_PER_TILE = 15.0


# ---------------------------------------------------------------------------
# Math slippy tiles (convention OSM z/x/y)
# ---------------------------------------------------------------------------

def bbox_from_tile(x, y, z=TILE_ZOOM):
    """Retourne la bbox {s,w,n,e} d'une tuile slippy z/x/y."""
    n = 2 ** z
    lon_west = x / n * 360.0 - 180.0
    lon_east = (x + 1) / n * 360.0 - 180.0
    lat_north = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))
    lat_south = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + 1) / n))))
    return {
        "s": round(lat_south, 6),
        "w": round(lon_west, 6),
        "n": round(lat_north, 6),
        "e": round(lon_east, 6),
    }


def tile_from_lonlat(lon, lat, z=TILE_ZOOM):
    """Retourne (x, y) de la tuile slippy contenant (lon, lat)."""
    n = 2 ** z
    x = int((lon + 180.0) / 360.0 * n)
    lat_rad = math.radians(lat)
    y = int((1.0 - math.log(math.tan(lat_rad) + 1.0 / math.cos(lat_rad)) / math.pi) / 2.0 * n)
    return x, y


def tiles_covering_bbox(city_bbox, z=TILE_ZOOM):
    """Retourne la liste triée des (x, y) couvrant une bbox {s,w,n,e}.

    Convention slippy : Y croît vers le sud, donc y_min correspond à la
    latitude nord et y_max à la latitude sud.
    """
    x_min, y_min = tile_from_lonlat(city_bbox["w"], city_bbox["n"], z)
    x_max, y_max = tile_from_lonlat(city_bbox["e"], city_bbox["s"], z)
    if x_max < x_min:
        x_min, x_max = x_max, x_min
    if y_max < y_min:
        y_min, y_max = y_max, y_min
    tiles = []
    for x in range(x_min, x_max + 1):
        for y in range(y_min, y_max + 1):
            tiles.append((x, y))
    return tiles


def load_city_bbox(city_slug):
    """Lit la bbox {s,w,n,e} d'une ville depuis villes.json.

    Lève ValueError si la ville n'est pas trouvée ou n'a pas de bbox.
    """
    if not VILLES_JSON.exists():
        raise ValueError(f"villes.json introuvable à {VILLES_JSON}")
    data = json.loads(VILLES_JSON.read_text(encoding="utf-8"))
    for city in data.get("cities", []):
        if city["slug"] == city_slug:
            if "bbox" not in city:
                raise ValueError(
                    f"La ville '{city_slug}' n'a pas de champ 'bbox' dans villes.json. "
                    f"Ajouter : \"bbox\": {{\"s\": ..., \"w\": ..., \"n\": ..., \"e\": ...}}"
                )
            return city["bbox"]
    raise ValueError(f"Ville '{city_slug}' inconnue dans villes.json")


def format_duration(seconds):
    """Formate un nombre de secondes en 'Xh Ym' ou 'Ym Xs' selon l'échelle."""
    if seconds < 60:
        return f"{seconds:.0f}s"
    if seconds < 3600:
        return f"{seconds / 60:.1f}min"
    return f"{seconds / 3600:.1f}h ({seconds / 60:.0f}min)"


# ---------------------------------------------------------------------------
# Requête Overpass
# ---------------------------------------------------------------------------

def build_query(bbox):
    """Construit la requête Overpass pour une bbox {s,w,n,e}."""
    bbox_str = f"{bbox['s']:.6f},{bbox['w']:.6f},{bbox['n']:.6f},{bbox['e']:.6f}"
    hw_regex = "|".join(HIGHWAY_TYPES)
    # timeout:35 côté serveur, on laisse 60s côté client — cf. diagnostic du bug
    return f"""[out:json][timeout:35];
(
  way["building"]({bbox_str});
  way["highway"~"^({hw_regex})$"]({bbox_str});
  node["amenity"~"^(drinking_water|bench|toilets)$"]({bbox_str});
  way["leisure"~"^(park|garden|dog_park|village_green)$"]({bbox_str});
  way["landuse"~"^(grass|recreation_ground)$"]({bbox_str});
);
(._;>;);
out body;"""


def query_hash(query):
    return hashlib.sha256(query.encode("utf-8")).hexdigest()[:12]


def call_overpass(query, mirror_url, timeout_sec=CLIENT_TIMEOUT_SECONDS):
    """Envoie la requête et retourne le JSON parsé. Lève URLError/HTTPError."""
    body = urllib.parse.urlencode({"data": query}).encode("utf-8")
    req = urllib.request.Request(
        mirror_url,
        data=body,
        headers={
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": USER_AGENT,
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
        raw = resp.read()
    return json.loads(raw.decode("utf-8"))


# ---------------------------------------------------------------------------
# Parsing Overpass → format compact alombre
# ---------------------------------------------------------------------------

def parse_height(tags):
    """Extrait une hauteur en mètres à partir des tags OSM."""
    if not tags:
        return DEFAULT_HEIGHT
    if "height" in tags:
        raw = str(tags["height"]).replace(",", ".")
        cleaned = "".join(c for c in raw if c.isdigit() or c == ".")
        try:
            h = float(cleaned)
            if h > 0:
                return min(round(h, 1), MAX_HEIGHT)
        except ValueError:
            pass
    if "building:levels" in tags:
        try:
            levels = float(str(tags["building:levels"]).replace(",", "."))
            if levels > 0:
                return min(round(levels * LEVEL_HEIGHT, 1), MAX_HEIGHT)
        except ValueError:
            pass
    return DEFAULT_HEIGHT


def dog_status(tags, is_dog_park):
    """Statut chien d'un parc : 2 = interdit (dog=no), 1 = sans laisse
    (caniparc / dog=unleashed / dog=yes clôturé), 0 = en laisse (défaut)."""
    dog = tags.get("dog")
    if dog == "no":
        return 2
    if is_dog_park or dog == "unleashed" or (dog == "yes" and tags.get("barrier")):
        return 1
    return 0


def _round_c(v):
    return round(v, COORD_DECIMALS)


def parse_response(raw):
    """Convertit un JSON Overpass en format alombre compact.

    Format retourné : {buildings, highways, pois, parks} — coords baked-in
    sur chaque way (pas de nodesById à reconstruire côté client).
    """
    elements = raw.get("elements", [])
    nodes = {}   # id -> (lat, lon) arrondis

    for el in elements:
        if el["type"] == "node":
            nodes[el["id"]] = (_round_c(el["lat"]), _round_c(el["lon"]))

    pois = {"water": [], "benches": [], "toilets": []}
    for el in elements:
        if el["type"] != "node":
            continue
        tags = el.get("tags") or {}
        amenity = tags.get("amenity")
        if amenity == "drinking_water":
            pois["water"].append({"lat": _round_c(el["lat"]), "lon": _round_c(el["lon"])})
        elif amenity == "bench":
            pois["benches"].append({"lat": _round_c(el["lat"]), "lon": _round_c(el["lon"])})
        elif amenity == "toilets":
            pois["toilets"].append({"lat": _round_c(el["lat"]), "lon": _round_c(el["lon"])})

    buildings = []
    highways = []
    parks = []

    for el in elements:
        if el["type"] != "way":
            continue
        tags = el.get("tags") or {}
        node_ids = el.get("nodes", [])
        coords = [list(nodes[nid]) for nid in node_ids if nid in nodes]

        if tags.get("building"):
            if len(coords) >= 3:
                buildings.append({
                    "id": el["id"],
                    "h": parse_height(tags),
                    "c": coords,
                })
        elif tags.get("highway"):
            if len(coords) >= 2:
                entry = {
                    "id": el["id"],
                    "t": tags["highway"],
                    "c": coords,
                }
                if "name" in tags:
                    entry["n"] = tags["name"]
                # Voies privées / interdites : bakées pour que le moteur les
                # ignore (avec foot=* pour ne pas couper une rue piétonne).
                if tags.get("access") in ("private", "no"):
                    entry["ac"] = tags["access"]
                    if tags.get("foot"):
                        entry["ft"] = tags["foot"]
                highways.append(entry)
        elif "leisure" in tags or "landuse" in tags:
            if len(coords) >= 3:
                entry = {"id": el["id"], "c": coords}
                if "name" in tags:
                    entry["n"] = tags["name"]
                is_dog_park = tags.get("leisure") == "dog_park"
                if is_dog_park:
                    entry["dp"] = 1
                # Statut chien : 1 = sans laisse, 2 = interdit (0/défaut non baké).
                ds = dog_status(tags, is_dog_park)
                if ds:
                    entry["ds"] = ds
                parks.append(entry)

    return {"buildings": buildings, "highways": highways, "pois": pois, "parks": parks}


# ---------------------------------------------------------------------------
# I/O sur disque
# ---------------------------------------------------------------------------

def tile_path(city, x, y, z=TILE_ZOOM):
    return DATA_DIR / city / "tiles" / str(z) / str(x) / f"{y}.json"


def manifest_path(city):
    return DATA_DIR / city / "manifest.json"


def load_manifest(city):
    p = manifest_path(city)
    if p.exists():
        return json.loads(p.read_text(encoding="utf-8"))
    return {"v": SCHEMA_VERSION, "city": city, "tileZ": TILE_ZOOM, "tiles": {}}


def save_manifest(city, manifest):
    p = manifest_path(city)
    p.parent.mkdir(parents=True, exist_ok=True)
    manifest["generatedAt"] = _now_iso()
    p.write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )


def write_tile_json(path, tile_json):
    """Écrit un JSON compact (pas d'espaces inutiles). Retourne la taille en octets."""
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(tile_json, ensure_ascii=False, separators=(",", ":"))
    data = (payload + "\n").encode("utf-8")
    path.write_bytes(data)
    return len(data)


def _now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


# ---------------------------------------------------------------------------
# Orchestration : une tuile
# ---------------------------------------------------------------------------

def generate_one_tile(city, x, y, force=False, fixture_path=None):
    """Génère une tuile. Retourne un dict de stats (ou d'erreur)."""
    path = tile_path(city, x, y)
    if path.exists() and not force:
        return {"skipped": True, "path": str(path)}

    bbox = bbox_from_tile(x, y)
    query = build_query(bbox)
    qhash = query_hash(query)

    print(f"  bbox : S={bbox['s']} W={bbox['w']} N={bbox['n']} E={bbox['e']}", flush=True)

    if fixture_path:
        print(f"  ⚑ FIXTURE : lecture de {fixture_path} (pas d'appel Overpass)", flush=True)
        with open(fixture_path, encoding="utf-8") as f:
            raw = json.load(f)
        source = f"fixture:{Path(fixture_path).name}"
        t_query = 0.0
        parsed = parse_response(raw)
        tile_data = {
            "v": SCHEMA_VERSION, "city": city, "z": TILE_ZOOM, "x": x, "y": y,
            "bbox": bbox, "generatedAt": _now_iso(), "queryHash": qhash,
            "source": source,
            "buildings": parsed["buildings"], "highways": parsed["highways"],
            "pois": parsed["pois"], "parks": parsed["parks"],
        }
        size = write_tile_json(path, tile_data)
        return {
            "path": str(path), "size": size, "querySeconds": 0.0, "queryHash": qhash,
            "source": source,
            "counts": {
                "buildings": len(parsed["buildings"]),
                "highways": len(parsed["highways"]),
                "pois_water": len(parsed["pois"]["water"]),
                "pois_benches": len(parsed["pois"]["benches"]),
                "pois_toilets": len(parsed["pois"]["toilets"]),
                "parks": len(parsed["parks"]),
            },
        }

    last_err = None
    raw = None
    t_query = None
    for attempt in range(MAX_ATTEMPTS_PER_TILE):
        mirror = OVERPASS_URLS[attempt % len(OVERPASS_URLS)]
        mirror_host = mirror.split("/")[2]
        print(f"  → {mirror_host} (tentative {attempt + 1}/{MAX_ATTEMPTS_PER_TILE})", flush=True)
        t0 = time.time()
        try:
            raw = call_overpass(query, mirror)
            t_query = time.time() - t0
            print(f"    ✓ OK en {t_query:.1f}s, {len(raw.get('elements', []))} éléments", flush=True)
            break
        except (urllib.error.URLError, urllib.error.HTTPError,
                json.JSONDecodeError, TimeoutError, OSError) as e:
            last_err = f"{type(e).__name__}: {e}"
            print(f"    ✗ {last_err}", flush=True)
            if attempt < MAX_ATTEMPTS_PER_TILE - 1:
                sleep_for = BACKOFF_BASE_SECONDS * (2 ** attempt)
                print(f"    ↳ backoff {sleep_for:.0f}s", flush=True)
                time.sleep(sleep_for)
    if raw is None:
        return {"error": last_err, "attempts": MAX_ATTEMPTS_PER_TILE, "queryHash": qhash}

    parsed = parse_response(raw)
    tile_data = {
        "v": SCHEMA_VERSION,
        "city": city,
        "z": TILE_ZOOM,
        "x": x,
        "y": y,
        "bbox": bbox,
        "generatedAt": _now_iso(),
        "queryHash": qhash,
        "buildings": parsed["buildings"],
        "highways": parsed["highways"],
        "pois": parsed["pois"],
        "parks": parsed["parks"],
    }
    size = write_tile_json(path, tile_data)

    return {
        "path": str(path),
        "size": size,
        "querySeconds": round(t_query or 0, 1),
        "queryHash": qhash,
        "counts": {
            "buildings": len(parsed["buildings"]),
            "highways": len(parsed["highways"]),
            "pois_water": len(parsed["pois"]["water"]),
            "pois_benches": len(parsed["pois"]["benches"]),
            "pois_toilets": len(parsed["pois"]["toilets"]),
            "parks": len(parsed["parks"]),
        },
    }


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def parse_tiles_arg(tokens):
    """['8298,5637', '8298,5638'] → [(8298, 5637), (8298, 5638)]"""
    result = []
    for tok in tokens:
        parts = tok.split(",")
        if len(parts) != 2:
            raise argparse.ArgumentTypeError(f"tuile invalide : {tok!r} (attendu X,Y)")
        try:
            result.append((int(parts[0]), int(parts[1])))
        except ValueError:
            raise argparse.ArgumentTypeError(f"tuile invalide : {tok!r} (X,Y entiers)")
    return result


def main(argv=None):
    ap = argparse.ArgumentParser(
        description="Génère des tuiles JSON pré-parsées Overpass pour alombre.net.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "Exemples :\n"
            "  python tools/generate-data.py --city paris --tiles 8298,5637\n"
            "  python tools/generate-data.py --city paris --tiles 8298,5637 8298,5638 --force\n"
            "  python tools/generate-data.py --city paris --all-tiles --dry-run\n"
            "  python tools/generate-data.py --city paris --all-tiles\n"
        ),
    )
    ap.add_argument("--city", required=True, help="Slug de ville (paris, lyon, ...)")
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--tiles", nargs="+", metavar="X,Y",
                      help="Une ou plusieurs tuiles précises à générer, ex : 8298,5637")
    mode.add_argument("--all-tiles", action="store_true",
                      help="Générer toutes les tuiles couvrant la bbox de la ville "
                           "(déclarée dans villes.json).")
    ap.add_argument("--force", action="store_true",
                    help="Réécrire les tuiles déjà présentes")
    ap.add_argument("--dry-run", action="store_true",
                    help="Ne fait aucun appel HTTP : liste juste les tuiles "
                         "à générer et l'estimation de temps.")
    ap.add_argument("--fixture", metavar="PATH",
                    help="Utiliser un fichier JSON local au format Overpass "
                         "au lieu d'appeler l'API (utile pour CI, dev offline, "
                         "environnements sans egress réseau). Une seule tuile alors.")
    args = ap.parse_args(argv)

    if args.fixture and (args.all_tiles or len(args.tiles or []) != 1):
        ap.error("--fixture ne fonctionne qu'avec une seule tuile via --tiles X,Y")

    city = args.city

    # --- Calcul de la liste des tuiles à traiter ---------------------------
    if args.all_tiles:
        try:
            city_bbox = load_city_bbox(city)
        except ValueError as e:
            ap.error(str(e))
        tiles = tiles_covering_bbox(city_bbox)
        print(f"Ville : {city}", flush=True)
        print(f"  bbox : S={city_bbox['s']} W={city_bbox['w']} "
              f"N={city_bbox['n']} E={city_bbox['e']}", flush=True)
        print(f"  → {len(tiles)} tuile(s) z={TILE_ZOOM} à couvrir", flush=True)
    else:
        tiles = parse_tiles_arg(args.tiles)
        print(f"Ville : {city} — {len(tiles)} tuile(s) à traiter", flush=True)

    # --- Mode --dry-run : lister sans exécuter -----------------------------
    if args.dry_run:
        manifest = load_manifest(city)
        already = 0
        missing = []
        errored = []
        for x, y in tiles:
            path = tile_path(city, x, y)
            key = f"{x},{y}"
            if path.exists():
                already += 1
            elif manifest.get("tiles", {}).get(key, {}).get("error"):
                errored.append((x, y))
            else:
                missing.append((x, y))
        to_do = missing if not args.force else tiles

        est_seconds = len(to_do) * ESTIMATED_SECONDS_PER_TILE
        print(f"\n--- Dry-run ---", flush=True)
        print(f"  Total tuiles couvrant la ville   : {len(tiles)}", flush=True)
        print(f"  Déjà présentes sur disque         : {already}", flush=True)
        print(f"  En erreur au dernier essai        : {len(errored)}", flush=True)
        print(f"  À générer (missing)               : {len(missing)}", flush=True)
        if args.force:
            print(f"  --force actif → toutes seraient regénérées ({len(tiles)})", flush=True)
        print(f"\n  Estimation temps : {format_duration(est_seconds)} "
              f"({ESTIMATED_SECONDS_PER_TILE:.0f}s/tuile en moyenne : query Overpass + rate-limit)", flush=True)
        # Aperçu des 5 premières tuiles à générer
        preview = to_do[:5]
        if preview:
            print(f"\n  Aperçu des 5 premières tuiles à générer :", flush=True)
            for x, y in preview:
                bbox = bbox_from_tile(x, y)
                print(f"    z={TILE_ZOOM} x={x} y={y}  "
                      f"bbox S={bbox['s']} W={bbox['w']} N={bbox['n']} E={bbox['e']}", flush=True)
            if len(to_do) > 5:
                print(f"    ... et {len(to_do) - 5} autres.", flush=True)
        print(f"\n(Rien n'a été écrit, aucun appel réseau.)", flush=True)
        sys.exit(0)

    # --- Génération réelle -------------------------------------------------
    manifest = load_manifest(city)
    t_total_start = time.time()
    n_ok, n_skip, n_err = 0, 0, 0

    for i, (x, y) in enumerate(tiles):
        print(f"\n[{i + 1}/{len(tiles)}] Tuile z={TILE_ZOOM} x={x} y={y}", flush=True)
        result = generate_one_tile(city, x, y, force=args.force, fixture_path=args.fixture)

        if result.get("skipped"):
            n_skip += 1
            print(f"  ⏭  Déjà présent : {result['path']} (--force pour refaire)", flush=True)
            continue

        key = f"{x},{y}"
        if result.get("error"):
            n_err += 1
            manifest["tiles"][key] = {
                "error": result["error"],
                "attempts": result["attempts"],
                "attemptedAt": _now_iso(),
                "queryHash": result["queryHash"],
            }
            print(f"  ✗ Échec définitif après {result['attempts']} tentatives", flush=True)
        else:
            n_ok += 1
            counts = result["counts"]
            entry = {
                "generated": _now_iso(),
                "bytes": result["size"],
                "querySeconds": result["querySeconds"],
                "queryHash": result["queryHash"],
                "counts": counts,
            }
            if result.get("source"):
                entry["source"] = result["source"]
            manifest["tiles"][key] = entry
            print(f"  ✓ {result['path']} ({result['size']} octets)", flush=True)
            print(f"     bâtiments={counts['buildings']} rues={counts['highways']} "
                  f"pois(eau/bancs/wc)={counts['pois_water']}/{counts['pois_benches']}/{counts['pois_toilets']} "
                  f"parcs={counts['parks']}", flush=True)

        save_manifest(city, manifest)

        if i < len(tiles) - 1:
            print(f"  ⋯ pause {RATE_LIMIT_SECONDS}s (politesse Overpass)", flush=True)
            time.sleep(RATE_LIMIT_SECONDS)

    t_total = time.time() - t_total_start
    print(f"\n⏱  Total : {t_total:.1f}s — {n_ok} OK, {n_skip} skipped, {n_err} erreurs", flush=True)
    sys.exit(0 if n_err == 0 else 1)


if __name__ == "__main__":
    main()
