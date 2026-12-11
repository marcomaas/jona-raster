"""Ende-zu-Ende-Test gegen die echte Supabase: zwei Teilnehmende, Moderation, Bühne.

    python3 tests/test_e2e.py

Liest die Moderations-PIN aus der Umgebungsvariable JONA_PIN oder aus der
Moderationsdatei in Marcos Dropbox (nie aus dem Repository). Alle Testgeräte
tragen das Präfix `pwtest-`; Runden, Stimmen und Vorschläge des Tests werden am
Ende über jona_mod_test_aufraeumen entfernt, Seed-Kacheln bleiben stehen.

Nicht während des Seminars laufen lassen: der Test startet und stoppt echte Runden.
"""

import functools
import http.server
import json
import os
import re
import secrets
import sys
import threading
import urllib.request
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 8794
MODDATEI = (
    Path.home()
    / "Datenfreunde Dropbox"
    / "Marco Maas"
    / "claude mm"
    / "marco"
    / "vortraege"
    / "2026-12-11-kas-jona-starterwoche-bad-honnef"
    / "_work"
    / "samstag-moderation.md"
)


def konfig():
    text = (ROOT / "assets" / "js" / "config.js").read_text()
    url = re.search(r'url:\s*"([^"]+)"', text).group(1)
    anon = re.search(r'anon:\s*"([^"]+)"', text).group(1)
    return url, anon


def pin_lesen():
    if os.environ.get("JONA_PIN"):
        return os.environ["JONA_PIN"]
    m = re.search(r"PIN:\s*\**(\d{6})", MODDATEI.read_text())
    if not m:
        raise SystemExit("PIN nicht gefunden (JONA_PIN setzen)")
    return m.group(1)


URL, ANON = konfig()


def rpc(name, args):
    req = urllib.request.Request(
        URL + "/rest/v1/rpc/" + name,
        data=json.dumps(args).encode(),
        method="POST",
        headers={"apikey": ANON, "Authorization": "Bearer " + ANON, "Content-Type": "application/json"},
    )
    return json.load(urllib.request.urlopen(req, timeout=15))


def server():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    handler.log_message = lambda *a: None
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def teilnehmer(browser, geraet, dialog_gesehen):
    ctx = browser.new_context(viewport={"width": 360, "height": 720})
    skript = "localStorage.setItem('jona_geraet', %s);" % json.dumps(geraet)
    if dialog_gesehen:
        skript += "localStorage.setItem('jona_dialog_gesehen', '1');"
    ctx.add_init_script(skript)
    seite = ctx.new_page()
    seite.goto(f"http://127.0.0.1:{PORT}/index.html", wait_until="domcontentloaded")
    return seite


def kachel(seite, titel):
    return seite.locator(".kachel", has=seite.locator(".kachel-kopf", has_text=titel)).first


def test_ablauf():
    pin = pin_lesen()
    lauf = secrets.token_hex(3)
    praefix = "pwtest-"
    ga, gb = praefix + "a" + lauf, praefix + "b" + lauf
    vorschlag = f"PW-Test Frage {lauf}"
    runden = []
    vorher = rpc("jona_mod_lage", {"p_pin": pin})
    assert vorher["ok"], "PIN wird nicht angenommen"
    assert vorher["phase"] != "abstimmung", "Es läuft gerade eine echte Abstimmung, Test abgebrochen"
    srv = server()
    ergebnis = {}
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            a = teilnehmer(browser, ga, dialog_gesehen=False)
            b = teilnehmer(browser, gb, dialog_gesehen=False)

            # Erstaufruf: Dialog bei beiden; A schlägt vor, B überspringt.
            expect(a.locator("#dialog-vorschlag")).to_be_visible(timeout=15000)
            a.fill("#vf0", vorschlag)
            a.click("#vorschlag-senden")
            expect(a.locator("#vorschlag-meldung")).to_contain_text("Danke", timeout=10000)
            expect(b.locator("#dialog-vorschlag")).to_be_visible(timeout=15000)
            b.click("#vorschlag-spaeter")
            expect(b.locator("#dialog-vorschlag")).to_be_hidden()

            # Vorschlag erscheint beim anderen Gerät.
            expect(kachel(b, vorschlag)).to_be_visible(timeout=10000)
            ergebnis["vorschlag_beim_anderen"] = True

            # Aufklappen der Erläuterung.
            k = kachel(b, "Passkeys")
            k.locator(".kachel-kopf").click()
            expect(k.locator(".kachel-text")).to_contain_text("Fingerabdruck")

            # Moderation: anmelden, 3 Stimmen, Runde starten.
            m = browser.new_context(viewport={"width": 1100, "height": 900}).new_page()
            m.goto(f"http://127.0.0.1:{PORT}/index.html#moderation", wait_until="domcontentloaded")
            m.fill("#pin-eingabe", pin)
            m.click("#pin-form button[type=submit]")
            expect(m.locator("#m-steuer")).to_contain_text("bereit", timeout=15000)
            m.click("[data-akt=n3]")
            expect(m.locator("[data-akt=n3].primaer")).to_be_visible(timeout=10000)
            m.click("[data-akt=starten]")
            expect(m.locator("#m-steuer .phase.abstimmung")).to_be_visible(timeout=10000)
            runden.append(rpc("jona_mod_lage", {"p_pin": pin})["runde_id"])

            # A: drei Stimmen, die vierte wird abgelehnt.
            expect(a.locator("#banner.laeuft")).to_be_visible(timeout=10000)
            for t in ["Passwörter", "Backups", "GEO"]:
                kachel(a, t).locator(".stimm-knopf").click()
                expect(kachel(a, t)).to_have_class(re.compile("gewaehlt"), timeout=8000)
            expect(a.locator("#banner")).to_contain_text("Alle 3 Stimmen vergeben")
            kachel(a, "Updates").locator(".stimm-knopf").click()
            expect(a.locator("#stimm-meldung")).to_contain_text("Alle Stimmen", timeout=8000)
            assert rpc("jona_abstimmen", {"p_geraet": ga, "p_kachel": "updates"})["fehler"] == "keine_stimmen_mehr"
            ergebnis["vierte_stimme_abgelehnt"] = True

            # Zurücknehmen und neu vergeben.
            kachel(a, "GEO").locator(".stimm-knopf").click()
            expect(kachel(a, "GEO")).not_to_have_class(re.compile("gewaehlt"), timeout=8000)
            kachel(a, vorschlag).locator(".stimm-knopf").click()
            expect(kachel(a, vorschlag)).to_have_class(re.compile("gewaehlt"), timeout=8000)

            # B: zwei Stimmen, Backups bekommt damit 2.
            expect(b.locator("#banner.laeuft")).to_be_visible(timeout=10000)
            for t in ["Backups", "Phishing erkennen"]:
                kachel(b, t).locator(".stimm-knopf").click()
                expect(kachel(b, t)).to_have_class(re.compile("gewaehlt"), timeout=8000)

            # Bühne öffnen (mit PIN in der Sitzung, damit der Knopf ohne Abfrage geht).
            bctx = browser.new_context(viewport={"width": 1280, "height": 720})
            bctx.add_init_script("sessionStorage.setItem('jona_pin', %s);" % json.dumps(pin))
            buehne = bctx.new_page()
            buehne.goto(f"http://127.0.0.1:{PORT}/index.html#buehne", wait_until="domcontentloaded")
            expect(buehne.locator("#b-stimmen")).to_have_text("5", timeout=10000)

            # Stoppen und Ergebnis prüfen.
            m.click("[data-akt=stoppen]")
            expect(m.locator("[data-akt=zeigen]")).to_be_visible(timeout=10000)
            lage = rpc("jona_mod_lage", {"p_pin": pin})
            runde = [r for r in lage["runden"] if r["id"] == runden[0]][0]
            stimmen = {e["id"]: e["stimmen"] for e in runde["ergebnis"]}
            assert runde["gewinner_id"] == "backups", runde
            assert stimmen["backups"] == 2 and stimmen["passwoerter"] == 1 and stimmen["phishing"] == 1, stimmen
            assert "geo" not in stimmen, stimmen
            assert sum(stimmen.values()) == 5 and not runde["gleichstand"]
            ergebnis["ergebnis_korrekt"] = stimmen
            assert rpc("jona_abstimmen", {"p_geraet": gb, "p_kachel": "updates"})["fehler"] == "keine_abstimmung"

            # Teilnehmende sehen bis zur Auflösung nur „beendet“.
            expect(a.locator("#banner")).to_contain_text("Abstimmung beendet", timeout=8000)

            # Ergebnis zeigen: Animation, dann Gewinnertafel.
            m.click("[data-akt=zeigen]")
            expect(buehne.locator("#show")).to_be_visible(timeout=10000)
            expect(buehne.locator("#tafel")).to_be_visible(timeout=25000)
            expect(buehne.locator("#tafel-titel")).to_have_text("Backups")
            expect(buehne.locator("#tafel-stimmen")).to_have_text("2")
            expect(buehne.locator("#b-aktion")).to_have_text("Nächste Runde")
            buehne.screenshot(path=str(ROOT / "tests" / "letzter-lauf-gewinnertafel.png"))
            ergebnis["gewinnertafel"] = True
            expect(a.locator("#banner")).to_contain_text("Ergebnis Runde", timeout=8000)
            expect(a.locator("#banner")).to_contain_text("Backups")

            # Export enthält den Vorschlag.
            expect(m.locator("#m-export")).to_have_value(re.compile(re.escape(vorschlag)), timeout=8000)
            browser.close()
    finally:
        aufr = rpc("jona_mod_test_aufraeumen", {"p_pin": pin, "p_runden": runden, "p_praefix": praefix})
        rpc("jona_mod_stimmen_setzen", {"p_pin": pin, "p_n": vorher["stimmen_pro_person"]})
        srv.shutdown()
        print("Aufräumen:", aufr)
    return ergebnis


if __name__ == "__main__":
    print(json.dumps(test_ablauf(), ensure_ascii=False))
    print("BESTANDEN")
    sys.exit(0)
