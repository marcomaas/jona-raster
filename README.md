# Datenfreunde App-Vorlage

Startpunkt für gehostete Datenfreunde-Anwendungen: Gestaltung aus dem Design System,
Pflichtangaben verdrahtet, Einbettungs-Beispielseite, Layout-Regressionstests, Vercel-Konfiguration.

Angelegt am 29.07.2026 aus dem, was beim Bau der Waldbrand-Visualisierung
([marcomaas/fire](https://github.com/marcomaas/fire)) entstanden ist — einschließlich der
Fehler, die dabei aufgefallen sind. Die Kommentare in den Dateien nennen sie, damit sie nicht
ein zweites Mal passieren.

## Neues Projekt anlegen

Der bequeme Weg ist der Skill `/df-app` — er legt Repository, Vercel-Projekt und Subdomain an
und trägt die Anwendung in die Bestandsführung ein. Von Hand:

```bash
gh repo create marcomaas/MEIN-PROJEKT --private --template marcomaas/df-app-template --clone
cd MEIN-PROJEKT
bash scripts/setup.sh "mein-projekt" "Mein Projekttitel"   # ersetzt die Platzhalter
```

Danach die Stellen abarbeiten, die mit `ANPASSEN` markiert sind.

## Aufbau

```
index.html              die Anwendung — am WURZELVERZEICHNIS, nicht in einem Unterordner
beispiel.html           Einbettungs-Beispiele (Pflicht, siehe unten)
assets/css/base.css     Design System — beim Abgleich ersetzbar, nichts Eigenes hineinschreiben
assets/css/app.css      alles Projekteigene
assets/js/app.js        Info-Kasten, Rahmen-Erkennung
assets/vendor/fonts/    Archivo + Source Sans Pro lokal (kein Google-Fonts-Abruf)
tests/layout.test.html  Prüfungen — Konfigurationsblock am Anfang anpassen
tests/run_layout_tests.py
app.json                Metadaten für die Bestandsführung
vercel.json             statische Auslieferung, Cache-Regeln
```

**Warum die Anwendung im Wurzelverzeichnis liegt:** In der Waldbrand-Grafik lag sie unter
`app/` und wurde per Umschreibung an die Wurzel geholt. Das hat zwei Fehler verursacht — erst
brachen relative Pfade, dann blieb die Vorschaukarte leer, weil Vercel **zuerst das
Dateisystem und erst danach die Umschreibungen** prüft und eine `index.html` im
Wurzelverzeichnis die Regel für `/` schlug. Ohne Unterordner entfällt die ganze Fehlerklasse.

## Pflichtangaben

Drei Dinge müssen auf jeder öffentlich erreichbaren Seite stehen:

1. **Impressum-Verweis** auf `https://www.datenfreunde.com/impressum`.
2. **Quellen und Lizenz**, erreichbar — auch im eingebetteten Zustand.
3. **Absolute `og`-Angaben** auf jeder einzeln teilbaren Seite: `og:title`, `og:description`,
   `og:image`, `og:url`, dazu `twitter:card`.

**Die Falle bei 2:** Im Rahmen wird die Kopfzeile ausgeblendet, damit sie nicht mit der
Navigation der einbettenden Seite kollidiert — und damit verschwindet jeder Verweis darin. Bei
der Waldbrand-Grafik waren Quellen und Lizenz beim Einbetten deshalb überhaupt nicht
erreichbar. Bei einer CC-BY-Anwendung ist das ein Lizenzproblem, kein Schönheitsfehler. Die
Vorlage löst es über die Fußzeile; bei einer randlosen Anwendung ohne Fußzeile gehört der
Verweis in die Herkunfts- oder Attributionszeile. Der Test prüft das.

**Die Falle bei 3:** Vorschau-Crawler von LinkedIn, Bluesky und Mastodon führen kein
JavaScript aus. Eine Weiterleitungsseite an der Wurzel erzeugt eine leere Vorschaukarte.

## Tests

```bash
python3 tests/run_layout_tests.py
```

Bindet die Anwendung in `iframe`s von sechs Größen ein und prüft: kein waagerechtes
Überlaufen, Kästen im Sichtbereich und ohne Überlagerung, Inhalt füllt den Rahmen, Route zu
Quellen und Lizenz vorhanden und funktionsfähig, kein Text auf gleichfarbigem Grund,
Pflicht-Verweise vorhanden, Rahmen erkannt.

Anzupassen ist nur der Konfigurationsblock am Anfang von `tests/layout.test.html`: `PAGES`,
`BOXES`, `CONTENT`, `REQUIRED_LINKS`.

**Ohne Playwright.** Chrome mit `--headless=new --dump-dom --virtual-time-budget` genügt.
Keine weiteren Abhängigkeiten, kein Browser-Download, lokal und im CI identisch.

**Prüfung im `iframe`, nicht im Fenster.** Headless Chrome erzwingt eine Mindestfensterbreite
von 500 Pixel — ein Lauf mit `--window-size=400` rendert bei 500 und beschneidet nur das Bild.
Schmale Layouts lassen sich so nicht prüfen, und der Beschnitt sieht wie ein Layout-Fehler
aus.

**Der sechste Rahmenfall ist wichtig.** Er bekommt seine Größe erst nach dem Laden. Berechnet
eine Bibliothek ihre Maße aus der Containergröße und steht die noch nicht fest, fällt sie auf
einen Minimalwert zurück — bei sofort bemaßten Rahmen tritt das nie auf. Eine erste Fassung
dieser Prüfung wurde im Mutationstest deshalb *nicht* rot, obwohl der Fehler real war.

**Jede neue Prüfung einmal gegen eine eingebaute Mutation laufen lassen.** Ein Test, der nicht
rot werden kann, ist wertlos.

## Gestaltung

Farben, Schriften, Abstände und Rahmenbreiten kommen aus
[suva-df/datenfreunde-design-system](https://github.com/suva-df/datenfreunde-design-system),
Datei `material/design-tokens.json`. Namen und Werte unverändert übernommen, damit ein
späterer Abgleich offensichtlich bleibt.

Schwarz ist **#262626**, nicht #000000. Die Textschrift ist Source Sans **Pro**, nicht der
Nachfolger Source Sans 3. Geladen sind nur die Schnitte **400 und 700** — jedes andere Gewicht
lässt der Browser künstlich fetten.

**Eine bewusste Abweichung:** Das Design System zeichnet Buttons mit gelbem Rahmen *und*
gelber Schrift. Auf weißem Grund erreicht Gelb nur etwa 1,9:1 Kontrast. Auf hellen Flächen
tragen Rahmen und Schrift deshalb Schwarz, Gelb markiert ausschließlich den aktiven Zustand
und die dekorative Linie.

Nicht `marvin.branding` verwenden — die Tokens für den Brand `datenfreunde` sind dort falsch
(warme Braun-Palette, passt zu keinem Logo-Asset).

## Veröffentlichen

Vercel-Projekt anlegen, mit dem Repository verbinden, Subdomain
`SLUG.apps.datenfreunde.com` zuweisen. Ein Push veröffentlicht danach neu.

Voraussetzung im DNS, einmalig für alle Projekte: ein Wildcard-CNAME
`*.apps.datenfreunde.com` → `cname.vercel-dns.com` in Route 53.

Kein `index.html` im Wurzelverzeichnis anlegen, wenn Umschreibungen verwendet werden — siehe
oben.

## Lizenz

Anwendungen unter [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), soweit nicht
anders angegeben. Hinweis: CC-BY erlaubt kommerzielle Nutzung ausdrücklich — sie ist **keine**
Non-Commercial-Lizenz.
