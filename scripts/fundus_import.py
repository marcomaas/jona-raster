"""Linkfundus idempotent nach jona_fundus laden.

    python3 scripts/fundus_import.py <pfad/zu/samstag-linkfundus.json> [--trocken]

Format der Datei:
    {"<begriff-id>": [{"titel": "...", "url": "https://...", "warum": "...", "quelle": "..."}]}

Je Begriff wird der Stand der Datei hergestellt: Einträge werden über
(begriff_id, url) eingefügt oder aktualisiert, Einträge dieses Begriffs, die in
der Datei nicht mehr stehen, entfernt. Begriffe, die in der Datei fehlen, bleiben
unberührt. Zweimal laufen lassen ändert nichts.

Schreibt mit dem service_role_key aus ~/.marvin/config/supabase.json, weil
jona_fundus für anon gesperrt ist. Der Schlüssel wird nie ausgegeben.
"""

import argparse
import json
import sys
import time
import urllib.request
from pathlib import Path

KONFIG = Path.home() / ".marvin" / "config" / "supabase.json"


def lade_konfig():
    c = json.loads(KONFIG.read_text())
    return c["url"].rstrip("/"), c["service_role_key"]


def anfrage(url, schluessel, methode, pfad, daten=None, prefer=None):
    kopf = {"apikey": schluessel, "Authorization": "Bearer " + schluessel, "Content-Type": "application/json"}
    if prefer:
        kopf["Prefer"] = prefer
    body = json.dumps(daten).encode() if daten is not None else None
    for versuch in range(3):
        req = urllib.request.Request(url + "/rest/v1/" + pfad, data=body, method=methode, headers=kopf)
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                text = r.read().decode()
                return json.loads(text) if text else None
        except urllib.error.HTTPError as e:
            raise SystemExit(f"{methode} {pfad.split('?')[0]}: HTTP {e.code} {e.read().decode()[:300]}")
        except (TimeoutError, urllib.error.URLError) as e:
            # Alle Schreibwege sind idempotent, ein Wiederholen ist gefahrlos.
            if versuch == 2:
                raise SystemExit(f"{methode} {pfad.split('?')[0]}: keine Antwort ({e})")
            time.sleep(2 * (versuch + 1))


def zeilen_aus_datei(daten):
    if not isinstance(daten, dict):
        raise SystemExit("Erwartet ein Objekt {begriff-id: [links]}")
    zeilen = {}
    for begriff, links in daten.items():
        if not isinstance(links, list):
            raise SystemExit(f"{begriff}: erwartet eine Liste")
        gesehen = set()
        zeilen[begriff] = []
        for i, l in enumerate(links):
            url = str(l.get("url", "")).strip()
            titel = str(l.get("titel", "")).strip()
            if not url.startswith(("https://", "http://")) or not titel:
                print(f"  übersprungen ({begriff} #{i}): titel/url fehlt oder ungültig", file=sys.stderr)
                continue
            if url in gesehen:
                continue
            gesehen.add(url)
            zeilen[begriff].append(
                {
                    "begriff_id": begriff,
                    "titel": titel,
                    "url": url,
                    "warum": str(l.get("warum", "")).strip(),
                    "quelle": str(l.get("quelle", "")).strip(),
                    "sort": i,
                }
            )
    return zeilen


def importieren(pfad, trocken=False):
    zeilen = zeilen_aus_datei(json.loads(Path(pfad).read_text()))
    alle = [z for liste in zeilen.values() for z in liste]
    print(f"{len(zeilen)} Begriffe, {len(alle)} Links in {Path(pfad).name}")
    if trocken:
        return {"begriffe": len(zeilen), "links": len(alle), "geschrieben": False}
    url, schluessel = lade_konfig()
    if alle:
        anfrage(
            url,
            schluessel,
            "POST",
            "jona_fundus?on_conflict=begriff_id,url",
            alle,
            prefer="resolution=merge-duplicates,return=minimal",
        )
    # Bestand einmal holen; veraltet ist, was zu einem Begriff der Datei gehört,
    # dessen URL dort nicht mehr steht.
    bestand = anfrage(url, schluessel, "GET", "jona_fundus?select=id,begriff_id,url")
    soll = {(z["begriff_id"], z["url"]) for z in alle}
    weg = [b["id"] for b in bestand if b["begriff_id"] in zeilen and (b["begriff_id"], b["url"]) not in soll]
    if weg:
        anfrage(url, schluessel, "DELETE", "jona_fundus?id=in.(" + ",".join(str(i) for i in weg) + ")")
    gesamt = len(bestand) - len(weg)
    print(f"geschrieben: {len(alle)}, veraltet entfernt: {len(weg)}, jetzt in jona_fundus: {gesamt}")
    return {"begriffe": len(zeilen), "links": len(alle), "entfernt": len(weg), "gesamt": gesamt}


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("datei")
    ap.add_argument("--trocken", action="store_true", help="nur lesen und zählen")
    a = ap.parse_args(argv)
    importieren(a.datei, a.trocken)


if __name__ == "__main__":
    main()
