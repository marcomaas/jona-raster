"""Prüft die Aufbereitung der Linkfundus-Datei (ohne Netz).

python3 -m pytest tests/test_fundus_import.py   oder   python3 tests/test_fundus_import.py
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import fundus_import  # noqa: E402


def test_zeilen_filtern_ungueltige_und_doppelte():
    daten = {
        "backups": [
            {"titel": "A", "url": "https://a.example/", "warum": " w ", "quelle": "q"},
            {"titel": "A doppelt", "url": "https://a.example/"},
            {"titel": "", "url": "https://leer.example/"},
            {"titel": "kein Link", "url": "ftp://x"},
            {"titel": "B", "url": "https://b.example/"},
        ]
    }
    z = fundus_import.zeilen_aus_datei(daten)["backups"]
    assert [x["url"] for x in z] == ["https://a.example/", "https://b.example/"]
    assert z[0]["warum"] == "w" and z[0]["begriff_id"] == "backups"
    assert z[1]["sort"] == 4


def test_falsches_format_bricht_ab():
    try:
        fundus_import.zeilen_aus_datei([{"titel": "x"}])
    except SystemExit:
        return
    raise AssertionError("Liste statt Objekt hätte abbrechen müssen")


if __name__ == "__main__":
    test_zeilen_filtern_ungueltige_und_doppelte()
    test_falsches_format_bricht_ab()
    print("BESTANDEN")
