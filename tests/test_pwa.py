"""Stage 3B: web app manifest, icons and the extra CORS origins setting."""
import json
import re
import struct
from pathlib import Path

import pytest

from cc_engine.api import CORS_ORIGINS, EXTRA_CORS_ENV, cors_origins

PUBLIC = Path(__file__).resolve().parents[1] / "web" / "public"


def test_manifest():
    text = (PUBLIC / "manifest.webmanifest").read_text(encoding="utf-8")
    manifest = json.loads(text)
    assert (manifest["name"], manifest["short_name"]) == ("CardLedger", "CardLedger")
    assert (manifest["display"], manifest["start_url"]) == ("standalone", "/")
    assert manifest["theme_color"] == manifest["background_color"] == "#f4f6f9"
    assert not re.search(r"paise|rupee|duckdb", text, re.IGNORECASE)
    assert [i["sizes"] for i in manifest["icons"]] == ["192x192", "512x512"]
    for icon in manifest["icons"]:
        assert icon["purpose"] == "any maskable"
        data = (PUBLIC / icon["src"].lstrip("/")).read_bytes()
        assert data[:8] == b"\x89PNG\r\n\x1a\n"
        assert "{}x{}".format(*struct.unpack(">II", data[16:24])) == icon["sizes"]


@pytest.mark.parametrize("value", [None, "", " , "])
def test_cors_origins_default(monkeypatch, value):
    if value is None:
        monkeypatch.delenv(EXTRA_CORS_ENV, raising=False)
    else:
        monkeypatch.setenv(EXTRA_CORS_ENV, value)
    assert cors_origins() == CORS_ORIGINS


def test_cors_origins_appends_extras_once(monkeypatch):
    monkeypatch.setenv(EXTRA_CORS_ENV, " http://10.0.2.2:5173/, http://10.0.2.2:4173,http://localhost:5173")
    assert cors_origins() == [*CORS_ORIGINS, "http://10.0.2.2:5173", "http://10.0.2.2:4173"]
