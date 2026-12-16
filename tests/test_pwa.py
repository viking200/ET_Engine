"""Stage 3B: web app manifest, icons and the extra CORS origins setting."""
import json
import re
import struct
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from cc_engine.api import CORS_ORIGINS, EXTRA_CORS_ENV, cors_origins, create_app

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


def test_health(tmp_path):
    with TestClient(create_app(str(tmp_path / "health.duckdb"), inbox_dir=tmp_path / "inbox")) as client:
        res = client.get("/health")
    assert (res.status_code, res.json()) == (200, {"status": "ok"})


@pytest.mark.parametrize("origin, hosted", [
    (None, False), ("http://10.0.2.2:5173", False), ("https://cardledger.vercel.app/", True),
])
def test_taken_name_names_the_owner_only_on_device(monkeypatch, tmp_path, origin, hosted):
    if origin is None:
        monkeypatch.delenv(EXTRA_CORS_ENV, raising=False)
    else:
        monkeypatch.setenv(EXTRA_CORS_ENV, origin)
    with TestClient(create_app(str(tmp_path / "names.duckdb"), inbox_dir=tmp_path / "inbox")) as client:
        owner = client.post("/users", json={"display_name": "Asha"}).json()["user_id"]
        other = client.post("/users", json={"display_name": "Ben"}).json()["user_id"]
        answers = [client.post("/users", json={"display_name": " asha "}),
                   client.put(f"/users/{other}", json={"display_name": "ASHA"})]
    for res in answers:
        assert (res.status_code, res.json()["detail"]["code"]) == (409, "PROFILE_NAME_TAKEN")
        assert (owner in res.text) is not hosted
        assert ("existing" in res.json()["detail"]) is not hosted


@pytest.mark.parametrize("value", [
    "https://et-engine-three.vercel.app", " https://et-engine-three.vercel.app/ ,",
])
def test_deployed_origin_is_allowed(monkeypatch, tmp_path, value):
    origin = "https://et-engine-three.vercel.app"
    monkeypatch.setenv(EXTRA_CORS_ENV, value)
    with TestClient(create_app(str(tmp_path / "cors.duckdb"), inbox_dir=tmp_path / "inbox")) as client:
        health = client.get("/health", headers={"Origin": origin})
        preflight = client.options("/users", headers={"Origin": origin, "Access-Control-Request-Method": "POST",
                                                      "Access-Control-Request-Headers": "content-type"})
    for res in (health, preflight):
        assert (res.status_code, res.headers["access-control-allow-origin"]) == (200, origin)


def test_cors_origins_normalizes_https_extras(monkeypatch):
    monkeypatch.setenv(EXTRA_CORS_ENV, "  https://cardledger.vercel.app/ ,, https://demo.example.com//  , ")
    assert cors_origins() == [*CORS_ORIGINS, "https://cardledger.vercel.app", "https://demo.example.com"]


def test_cors_origins_appends_extras_once(monkeypatch):
    monkeypatch.setenv(EXTRA_CORS_ENV, " http://10.0.2.2:5173/, http://10.0.2.2:4173,http://localhost:5173")
    assert cors_origins() == [*CORS_ORIGINS, "http://10.0.2.2:5173", "http://10.0.2.2:4173"]
