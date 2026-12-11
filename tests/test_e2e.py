"""Ende-zu-Ende-Test gegen die echte Supabase: zwei Teilnehmende, Moderation, Bühne.

    python3 tests/test_e2e.py

Liest die Moderations-PIN aus der Umgebungsvariable JONA_PIN oder aus der
Moderationsdatei in Marcos Dropbox (nie aus dem Repository). Alle Testgeräte
tragen das Präfix `pwtest-`; Runden, Stimmen und Vorschläge des Tests werden am
Ende über jona_mod_test_aufraeumen entfernt, Seed-Kacheln bleiben stehen.

Nicht während des Seminars laufen lassen: der Test startet und stoppt echte Runden.

Mit SCHNAPPSCHUSS=<verzeichnis> legt der Lauf Bildschirmfotos von Lobby, Abstimmung mit
fliegender Stimme, Auflösung, Gewinnertafel, Handy und Moderation dort ab.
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
SCHNAPP = os.environ.get("SCHNAPPSCHUSS")


def foto(seite, name):
    if SCHNAPP:
        Path(SCHNAPP).mkdir(parents=True, exist_ok=True)
        seite.screenshot(path=str(Path(SCHNAPP) / (name + ".png")))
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
    ctx = browser.new_context(viewport={"width": 390, "height": 844})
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
    assert vorher["phase"] == "bereit", "Die App ist nicht in der Lobby (läuft eine echte Runde oder Auflösung?), Test abgebrochen"
    srv = server()
    ergebnis = {}
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            # Vorschau der Moderation: keine Geräte-ID, kein Dialog, kein Gerät im Zähler.
            vctx = browser.new_context(viewport={"width": 390, "height": 844})
            v = vctx.new_page()
            g0 = rpc("jona_mod_lage", {"p_pin": pin})["geraete_gesamt"]
            v.goto(f"http://127.0.0.1:{PORT}/index.html?vorschau=ruhe", wait_until="domcontentloaded")
            expect(v.locator(".kachel").first).to_be_visible(timeout=15000)
            v.wait_for_timeout(2500)
            assert v.evaluate("localStorage.getItem('jona_geraet')") is None
            expect(v.locator("#dialog-vorschlag")).to_be_hidden()
            assert rpc("jona_mod_lage", {"p_pin": pin})["geraete_gesamt"] == g0, "Vorschau zählt als Gerät"
            vctx.close()
            ergebnis["vorschau_kein_geraet"] = True

            a = teilnehmer(browser, ga, dialog_gesehen=False)
            b = teilnehmer(browser, gb, dialog_gesehen=False)

            # Erstaufruf: Dialog bei beiden; A schlägt vor, B überspringt.
            expect(a.locator("#dialog-vorschlag")).to_be_visible(timeout=15000)
            a.wait_for_timeout(600)
            foto(a, "handy-dialog")
            a.fill("#vf0", vorschlag)
            a.click("#vorschlag-senden")
            expect(a.locator("#vorschlag-meldung")).to_contain_text("Danke", timeout=10000)
            expect(b.locator("#dialog-vorschlag")).to_be_visible(timeout=15000)
            b.click("#vorschlag-spaeter")
            expect(b.locator("#dialog-vorschlag")).to_be_hidden()

            # Vorschlag erscheint beim anderen Gerät.
            expect(kachel(b, vorschlag)).to_be_visible(timeout=10000)
            ergebnis["vorschlag_beim_anderen"] = True

            # Antippen zoomt in die Detailkarte, Tippen schließt sie.
            k = kachel(b, "Passkeys")
            expect(k.locator(".kachel-text")).to_contain_text("Fingerabdruck")
            k.locator(".kachel-kopf").click()
            expect(b.locator("#detail")).to_be_visible()
            expect(b.locator("#detail")).to_contain_text("Fingerabdruck")
            b.wait_for_timeout(600)
            foto(b, "handy-detail")
            b.locator("#detail").click()
            expect(b.locator("#detail")).to_be_hidden()
            foto(b, "handy-ruhe")

            # Moderation: anmelden, 3 Stimmen, Runde starten.
            m = browser.new_context(viewport={"width": 1280, "height": 800}).new_page()
            m.goto(f"http://127.0.0.1:{PORT}/index.html#moderation", wait_until="domcontentloaded")
            m.fill("#pin-eingabe", pin)
            m.click("#pin-form button[type=submit]")
            expect(m.locator("#m-steuer")).to_contain_text("bereit", timeout=15000)

            # Bühne vor der Runde öffnen (PIN in der Sitzung), Show starten: Lobby.
            bctx = browser.new_context(viewport={"width": 1280, "height": 720})
            bctx.add_init_script("sessionStorage.setItem('jona_pin', %s);" % json.dumps(pin))
            buehne = bctx.new_page()
            buehne.goto(f"http://127.0.0.1:{PORT}/index.html#buehne", wait_until="domcontentloaded")
            buehne.click("#b-start")
            expect(buehne.locator("#start-schicht")).to_be_hidden()
            expect(buehne.locator("#b-ticker")).to_contain_text(vorschlag, timeout=10000)
            buehne.wait_for_timeout(1500)
            foto(buehne, "buehne-lobby")
            m.click("[data-akt=n3]")
            expect(m.locator("[data-akt=n3].primaer")).to_be_visible(timeout=10000)
            m.click("[data-akt=starten]")
            expect(m.locator("#m-steuer .phase.abstimmung")).to_be_visible(timeout=10000)
            runden.append(rpc("jona_mod_lage", {"p_pin": pin})["runde_id"])

            # Countdown, Balken, Endspurt aus dem Show-Pult.
            m.click("[data-akt=cd][data-n='90']")
            expect(buehne.locator("#b-uhr")).to_be_visible(timeout=8000)
            expect(a.locator("#tn-cd")).to_be_visible(timeout=8000)
            m.click("[data-akt=endspurt]")
            expect(buehne.locator("#endspurt")).to_be_visible(timeout=6000)
            expect(a.locator("#banner .flash")).to_be_visible(timeout=6000)

            def zaehlung():
                return rpc("jona_mod_lage", {"p_pin": pin})["zaehlung"] or {}

            gew = re.compile("gewaehlt")
            # A: Antippen wählt aus, ohne Senden zählt nichts.
            expect(a.locator("#banner.laeuft")).to_be_visible(timeout=10000)
            expect(a.locator("#auswahl-leiste")).to_be_visible()
            for t in ["Passwörter", "Backups", "GEO"]:
                kachel(a, t).locator(".kachel-kopf").click()
                expect(kachel(a, t)).to_have_class(gew, timeout=4000)
            expect(a.locator("#auswahl-leiste")).to_contain_text("3 von 3")
            expect(a.locator("#leiste-status")).to_contain_text("Nicht gesendet")
            a.wait_for_timeout(1500)
            assert zaehlung() == {}, zaehlung()
            ergebnis["auswahl_ohne_senden_zaehlt_nicht"] = True

            # Die vierte Auswahl wird abgewiesen.
            kachel(a, "Updates").locator(".kachel-kopf").click()
            expect(a.locator("#stimm-meldung")).to_contain_text("schon 3 gewählt", timeout=4000)
            expect(kachel(a, "Updates")).not_to_have_class(gew)
            ergebnis["vierte_auswahl_abgewiesen"] = True

            # (i) öffnet die Details, die Auswahl bleibt.
            kachel(a, "Backups").locator(".kachel-info").click()
            expect(a.locator("#detail")).to_be_visible()
            expect(a.locator("#detail")).to_contain_text("3-2-1")
            a.locator("#detail").click()
            expect(a.locator("#detail")).to_be_hidden()
            expect(kachel(a, "Backups")).to_have_class(gew)
            expect(a.locator("#auswahl-leiste")).to_contain_text("3 von 3")
            ergebnis["info_aendert_auswahl_nicht"] = True
            foto(a, "handy-leiste-vor-senden")

            # Senden zählt.
            a.click("#senden")
            expect(a.locator("#leiste-status")).to_contain_text("Gesendet", timeout=10000)
            z = zaehlung()
            assert z == {"passwoerter": 1, "backups": 1, "geo": 1}, z
            assert rpc("jona_abstimmen", {"p_geraet": ga, "p_kachel": "updates"})["fehler"] == "keine_stimmen_mehr"
            a.wait_for_timeout(600)
            foto(a, "handy-leiste-gesendet")
            ergebnis["senden_zaehlt"] = True

            # Abwählen und erneut senden nimmt die Stimme zurück.
            kachel(a, "GEO").locator(".kachel-kopf").click()
            expect(kachel(a, "GEO")).not_to_have_class(gew, timeout=4000)
            expect(a.locator("#leiste-status")).to_contain_text("Nicht gesendet")
            kachel(a, vorschlag).locator(".kachel-kopf").click()
            expect(kachel(a, vorschlag)).to_have_class(gew, timeout=4000)
            a.click("#senden")
            expect(a.locator("#leiste-status")).to_contain_text("Gesendet", timeout=10000)
            z = zaehlung()
            assert "geo" not in z and z.get("backups") == 1 and sum(z.values()) == 3, z
            ergebnis["abwaehlen_nimmt_zurueck"] = True

            # B: zwei Auswahlen, Senden; die Bühne zeigt die Stimmen im Flug.
            expect(b.locator("#banner.laeuft")).to_be_visible(timeout=10000)
            expect(buehne.locator("#b-stimmen")).to_have_text("3", timeout=10000)
            for t in ["Backups", "Phishing erkennen"]:
                kachel(b, t).locator(".kachel-kopf").click()
                expect(kachel(b, t)).to_have_class(gew, timeout=4000)
            b.click("#senden")
            expect(b.locator("#bestaetigung")).to_be_visible(timeout=8000)
            foto(b, "handy-stimme")
            buehne.wait_for_selector(".licht", timeout=8000)
            foto(buehne, "buehne-abstimmung-flug")
            expect(b.locator("#leiste-status")).to_contain_text("Gesendet", timeout=10000)
            foto(b, "handy-abstimmung")
            expect(buehne.locator("#b-stimmen")).to_have_text("5", timeout=10000)

            # Balken live: die Bühne zeigt die Zwischenstände.
            m.click("[data-akt=balken]")
            expect(buehne.locator(".live-zeile").first).to_be_visible(timeout=8000)
            foto(m, "moderation-abstimmung")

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
            foto(a, "handy-gestoppt")

            # Ergebnis zeigen: Animation, dann Gewinnertafel.
            m.click("[data-akt=zeigen]")
            expect(buehne.locator("#show")).to_be_visible(timeout=10000)
            buehne.wait_for_timeout(2600)
            foto(buehne, "buehne-aufloesung")
            expect(buehne.locator("#tafel")).to_be_visible(timeout=25000)
            buehne.wait_for_timeout(1200)
            expect(buehne.locator("#tafel-titel")).to_have_text("Backups")
            expect(buehne.locator("#tafel-stimmen")).to_have_text("2")
            expect(buehne.locator("#b-aktion")).to_have_text("Nächste Runde")
            buehne.screenshot(path=str(ROOT / "tests" / "letzter-lauf-gewinnertafel.png"))
            ergebnis["gewinnertafel"] = True
            expect(a.locator("#banner")).to_contain_text("Ergebnis Runde", timeout=20000)
            expect(a.locator("#banner")).to_contain_text("Dein Thema hat gewonnen!")
            expect(b.locator("#banner")).to_contain_text("Backups", timeout=20000)
            a.wait_for_timeout(800)
            foto(a, "handy-gewonnen")

            # Bühne frei: Tafel bleibt stehen.
            m.click("[data-akt=buehnefrei]")
            expect(buehne.locator("#tafel-frei")).to_be_visible(timeout=8000)
            expect(buehne.locator("#tafel")).to_be_visible()
            ergebnis["buehne_frei"] = True

            # Export enthält den Vorschlag.
            expect(m.locator("#m-export")).to_have_value(re.compile(re.escape(vorschlag)), timeout=8000)

            # Vorschau in der Moderation: eine geänderte Kachel erscheint dort.
            neu = vorschlag + " geaendert"
            zeile = m.locator(".zeile", has=m.locator(f'input[value="{vorschlag}"]'))
            zeile.locator("input[type=text]").fill(neu)
            zeile.locator("[data-akt=speichern]").click()
            vorschau = m.frame_locator("#m-vorschau")
            expect(vorschau.locator(".kachel-kopf", has_text=neu)).to_have_count(1, timeout=15000)
            ergebnis["vorschau_aktualisiert"] = True
            m.click("[data-vorschau=abstimmung]")
            expect(vorschau.locator(".kachel.waehlbar").first).to_be_visible(timeout=10000)
            m.locator(".vorschau-panel").scroll_into_view_if_needed()
            m.wait_for_timeout(1200)
            foto(m, "moderation-vorschau")

            # Ausgeblendete Kacheln stehen in einem eigenen Abschnitt unter den aktiven.
            zeile = m.locator("#m-liste .zeile", has=m.locator(f'input[value="{neu}"]'))
            zeile.locator("[data-akt=ausblenden]").click()
            aus = m.locator("#m-liste-aus .zeile", has=m.locator(f'input[value="{neu}"]'))
            expect(aus).to_have_count(1, timeout=10000)
            expect(m.locator("#m-liste .zeile", has=m.locator(f'input[value="{neu}"]'))).to_have_count(0)
            expect(m.locator("#m-aus summary")).to_contain_text("Ausgeblendet (")
            expect(vorschau.locator(".kachel-kopf", has_text=neu)).to_have_count(0, timeout=15000)
            m.locator("#m-aus summary").click()
            aus.scroll_into_view_if_needed()
            m.wait_for_timeout(500)
            foto(m, "moderation-ausgeblendet")
            ergebnis["ausgeblendet_eigener_abschnitt"] = True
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
