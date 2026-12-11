#!/usr/bin/env bash
# Ersetzt die Platzhalter der Vorlage durch echte Werte.
#
#   bash scripts/setup.sh "mein-projekt" "Mein Projekttitel" "Schlüsselwort"
#
# Der Slug wird zur Subdomain: SLUG.apps.datenfreunde.com
set -euo pipefail

SLUG="${1:?Slug fehlt — kleingeschrieben, Bindestriche, keine Umlaute}"
TITEL="${2:?Titel fehlt}"
SCHLUESSEL="${3:-$TITEL}"
HEUTE="$(date +%Y-%m-%d)"

if ! printf '%s' "$SLUG" | grep -qE '^[a-z0-9-]+$'; then
  echo "Slug darf nur a-z, 0-9 und Bindestriche enthalten: $SLUG" >&2
  exit 1
fi

# Nur Textdateien anfassen, Schriften und Bilder auslassen.
DATEIEN=$(git ls-files | grep -E '\.(html|css|js|json|md|yml)$' || true)

for f in $DATEIEN; do
  # LC_ALL=C, weil sed auf macOS sonst an Umlauten scheitert.
  LC_ALL=C sed -i '' \
    -e "s|SLUG|$SLUG|g" \
    -e "s|PROJEKTTITEL|$TITEL|g" \
    -e "s|SCHLÜSSELWORT|$SCHLUESSEL|g" \
    -e "s|JJJJ-MM-TT|$HEUTE|g" \
    "$f"
done

echo "Platzhalter ersetzt."
echo "  Slug:   $SLUG"
echo "  Titel:  $TITEL"
echo "  Adresse: https://$SLUG.apps.datenfreunde.com"
echo
echo "Offen: alle mit ANPASSEN markierten Stellen, dann"
echo "  python3 tests/run_layout_tests.py"
