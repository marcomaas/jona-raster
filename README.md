# jona-raster: Begriffe-Raster mit Abstimmung

Kleine Web-App für Marcos Seminarblock „Digital, souverän und sicher arbeiten“ in der
JONA-Starterwoche (Konrad-Adenauer-Stiftung, Bad Honnef, Samstag 12.12.2026, 09:30–10:20).

Live: **https://marcomaas.github.io/jona-raster/** (GitHub Pages aus `main`).
Angelegt aus [marcomaas/df-app-template](https://github.com/marcomaas/df-app-template),
gestaltet in der Marke `marco`.

## Ansichten

| Adresse | Für wen | Was |
|---|---|---|
| `/` | Teilnehmende (Handy) | Icon-Kacheln im Zweier- oder Dreierraster mit Bereichs-Chips, Detailkarte beim Antippen, „Bring dein Thema ins Rennen“ (bis zu drei je Gerät), in der Abstimmung Antippen zum Auswählen (bis zu 1 bzw. 3), (i) für Details und Leiste „Deine Auswahl“ mit „Senden“ (erst Senden zählt), Countdown oben, nach der Auflösung „Dein Thema hat gewonnen!“ bzw. Platz |
| `/#buehne` | Beamer | Fernsehquiz-Studio: Lobby mit QR-Code, „X sind dabei“ und einfliegenden Gruppenvorschlägen; Abstimmung mit Countdown, Lichtpunkten je Stimme, verdeckten oder live gezeigten Balken, Endspurt; Auflösung Platz 5 bis 2, Trommelwirbel, Gewinnertafel mit Fanfare, Konfetti und Lichtkegeln; Ton aus `klang.js` nach „Show starten“ |
| `/#moderation` | Marco und Anca (PIN) | Show-Pult (Live-Zahlen, Countdown 30/60/90/offen, Endspurt, Balken zeigen/verdecken, Stopp, Auflösung, Bühne frei, Nächste Runde, Ton und Lautstärke des Beamers, Gerätezähler zurücksetzen), Live-Vorschau der Handyansicht (`?vorschau=ruhe` bzw. `?vorschau=abstimmung`, zählt nicht als Gerät), Kachelpflege, Linkfundus, Export |

## Technik

- Eine statische Seite (`index.html`, `assets/js/app.js`), kein Build.
- Daten in Supabase, Tabellen mit Präfix `jona_`, Schema und Funktionen in
  [`supabase/schema.sql`](supabase/schema.sql). RLS ist überall an, es gibt keine Policies:
  der Browser (anon) ruft ausschließlich SECURITY-DEFINER-Funktionen auf.
- Moderationsfunktionen verlangen die PIN; sie liegt nur als bcrypt-Hash in `jona_geheim`.
  Nach 30 Fehlversuchen in 10 Minuten sperren sie für den Rest dieses Fensters.
- Live-Stand per Polling alle 2 Sekunden (`jona_lage`); Kacheln werden nur bei geänderter
  Version neu übertragen.
- Gerät = zufällige Kennung in `localStorage`, keine Namen, keine Cookies, keine Zähldienste.
- QR-Code: qrcodejs 1.0.0 von cdnjs mit SRI; ist cdnjs nicht erreichbar, lädt die Seite
  dieselbe Datei aus `assets/vendor/`.

## Linkfundus

`jona_fundus` hält Links je Begriff, nur in der Moderation sichtbar.

```bash
python3 scripts/fundus_import.py "<pfad>/samstag-linkfundus.json"
```

Idempotent: legt an oder aktualisiert über (Begriff, URL), entfernt Links eines Begriffs, die
nicht mehr in der Datei stehen. Schreibt mit dem `service_role_key` aus
`~/.marvin/config/supabase.json`. Die Begriff-IDs stehen in `supabase/seed-kacheln.json`.

## Tests

```bash
python3 tests/run_layout_tests.py      # Layout in sechs Rahmengrößen, drei Ansichten
python3 tests/test_fundus_import.py    # Aufbereitung der Fundus-Datei
python3 tests/test_e2e.py              # Playwright gegen die echte Supabase
```

`test_e2e.py` braucht die PIN (Umgebungsvariable `JONA_PIN` oder Marcos Moderationsdatei),
startet und stoppt eine echte Runde und räumt danach alles weg, was Geräte mit dem Präfix
`pwtest-` angelegt haben. **Nicht während des Seminars laufen lassen.**

## Nach dem Seminar

Die Daten in den `jona_*`-Tabellen werden auf Marcos Ansage gelöscht. Überprüfung der App
bis 31.12.2026 (Eintrag in `df-apps-hub`).

## Lizenz

Code unter der Lizenz in `LICENSE`. Herausgeber und verantwortlich für den Inhalt: Marco Maas,
[Impressum](https://www.datenfreunde.com/impressum).
