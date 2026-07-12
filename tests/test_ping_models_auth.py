"""Regression tests for scripts/ping-models.sh."""

import os
import re
import stat
import subprocess
from pathlib import Path


def test_ping_models_includes_new_models_with_their_example_dialects():
    script = Path(__file__).resolve().parents[1] / "scripts" / "ping-models.sh"
    model_dialects = dict(
        re.findall(r'^\s+"([^"|]+)\|([^"]+)"$', script.read_text(), re.MULTILINE)
    )

    assert {
        "gpt-5.6-luna": "responses",
        "gpt-5.6-terra": "responses",
        "gpt-5.6-sol": "responses",
        "claude-sonnet-5": "messages",
    }.items() <= model_dialects.items()


def test_ping_models_routes_gpt_54_through_responses():
    script = Path(__file__).resolve().parents[1] / "scripts" / "ping-models.sh"
    text = script.read_text()

    assert 'gpt-5.4|responses' in text
    assert 'gpt-5.4|chat' not in text


def test_ping_models_uses_dynamic_auth_headers():
    script = Path(__file__).resolve().parents[1] / "scripts" / "ping-models.sh"
    text = script.read_text()

    assert text.count('auth="Authorization: Bearer ${TOKEN}"') == 2
    assert 'auth="x-api-key: $TOKEN"' in text
    assert 'auth="Authorization: ******"' not in text


def test_ping_models_reports_curl_transport_failures(tmp_path, monkeypatch):
    repo = Path(__file__).resolve().parents[1]
    script = repo / "scripts" / "ping-models.sh"

    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    fake_curl = fake_bin / "curl"
    fake_curl.write_text("#!/usr/bin/env bash\nexit 7\n")
    fake_curl.chmod(fake_curl.stat().st_mode | stat.S_IEXEC)

    monkeypatch.setenv("PATH", f"{fake_bin}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setenv("GHCP_TOKEN", "ghcp_test_token")

    result = subprocess.run(
        ["bash", str(script), "gpt-5.4"],
        cwd=repo,
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 0
    assert "[请求失败] gpt-5.4" in result.stderr
