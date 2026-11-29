"""The Linux installer writes valid systemd units (without starting anything)."""
import os
import shutil
import subprocess
import sys

import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "tools", "linux"))
import install  # noqa: E402


def test_units_point_at_this_folder():
    units = install.units()
    assert set(units) == {"campbot-dashboard.service", "campbot-check.service", "campbot-check.timer",
                          "campbot-watch.service", "campbot-watch.timer"}
    assert f"WorkingDirectory={ROOT}\n" in units["campbot-dashboard.service"]
    assert "Restart=always" in units["campbot-dashboard.service"]
    assert "OnCalendar=*-*-* 08:01:00" in units["campbot-check.timer"]
    assert "OnCalendar=*-*-* 17:01:00" in units["campbot-check.timer"]
    assert "OnUnitActiveSec=5min" in units["campbot-watch.timer"]


def test_paths_with_spaces_and_percent_are_escaped(monkeypatch):
    monkeypatch.setattr(install, "ROOT", "/home/me/My 100% Camp")
    text = install.units()["campbot-check.service"]
    assert "WorkingDirectory=/home/me/My 100%% Camp\n" in text
    assert 'ExecStart=/bin/bash "/home/me/My 100%% Camp/run.sh"' in text


def test_install_and_uninstall_files(tmp_path, monkeypatch):
    root = tmp_path / "campbot"
    (root / ".venv" / "bin").mkdir(parents=True)
    (root / ".venv" / "bin" / "python").touch()
    (root / "config.yaml").touch()
    monkeypatch.setattr(install, "ROOT", str(root))
    units = tmp_path / "units"
    monkeypatch.setattr(sys, "argv", ["install.py", "--units-dir", str(units), "--no-load"])
    install.main()
    assert sorted(os.listdir(units)) == sorted(install.units())
    if shutil.which("systemd-analyze"):
        done = subprocess.run(["systemd-analyze", "verify", *[str(p) for p in units.iterdir()]],
                              capture_output=True, text=True)
        assert "bad unit file" not in done.stderr and "not absolute" not in done.stderr, done.stderr
    monkeypatch.setattr(sys, "argv", ["install.py", "--units-dir", str(units), "--no-load", "--uninstall"])
    install.main()
    assert os.listdir(units) == []


def test_refuses_before_setup(tmp_path, monkeypatch):
    monkeypatch.setattr(install, "ROOT", str(tmp_path))
    monkeypatch.setattr(sys, "argv", ["install.py", "--units-dir", str(tmp_path / "u"), "--no-load"])
    with pytest.raises(SystemExit, match="missing"):
        install.main()
