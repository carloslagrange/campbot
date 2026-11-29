#!/usr/bin/env python3
"""Set up CampBot to run on its own on Linux (systemd user services), from wherever this folder is.

  python3 tools/linux/install.py              # dashboard always on, checks at 8:01 and 17:01, watch list every 5 min
  python3 tools/linux/install.py --uninstall

Times follow the computer's time zone (check it with: timedatectl). Logs: journalctl --user -u 'campbot*'
The dashboard and the jobs also read ~/.config/camp-bot/env (or $CAMPBOT_ENV) if it exists.

--units-dir DIR --no-load writes the files elsewhere without starting anything.
"""
import argparse
import getpass
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
ENV_FILE = os.environ.get("CAMPBOT_ENV") or os.path.expanduser("~/.config/camp-bot/env")


def _p(path: str) -> str:
    """A path for a systemd setting that takes the rest of the line (WorkingDirectory, EnvironmentFile)."""
    return path.replace("%", "%%")


def _q(path: str) -> str:
    """Quote a path for ExecStart (spaces and specifiers)."""
    return '"' + _p(path).replace("\\", "\\\\").replace('"', '\\"') + '"'


def units() -> dict:
    python = os.path.join(ROOT, ".venv", "bin", "python")
    common = f"WorkingDirectory={_p(ROOT)}\nEnvironmentFile=-{_p(ENV_FILE)}\n"
    return {
        "campbot-dashboard.service": f"""[Unit]
Description=CampBot dashboard
After=network-online.target
Wants=network-online.target

[Service]
{common}ExecStart={_q(python)} {_q(os.path.join(ROOT, "dashboard", "server.py"))}
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
""",
        "campbot-check.service": f"""[Unit]
Description=CampBot availability check
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
{common}ExecStart=/bin/bash {_q(os.path.join(ROOT, "run.sh"))}
""",
        "campbot-check.timer": """[Unit]
Description=CampBot availability check at 8:01 and 17:01

[Timer]
OnCalendar=*-*-* 08:01:00
OnCalendar=*-*-* 17:01:00

[Install]
WantedBy=timers.target
""",
        # Only asks ReserveCalifornia about watches that are due under the schedule set in the dashboard.
        "campbot-watch.service": f"""[Unit]
Description=CampBot watch list check
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
{common}ExecStart=/bin/bash {_q(os.path.join(ROOT, "watch.sh"))}
""",
        "campbot-watch.timer": """[Unit]
Description=CampBot watch list check every 5 minutes

[Timer]
OnBootSec=1min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
""",
    }


STARTED = ("campbot-dashboard.service", "campbot-check.timer", "campbot-watch.timer")


def systemctl(*args: str, check: bool = True):
    return subprocess.run(["systemctl", "--user", *args], check=check, capture_output=not check)


def linger_on() -> bool:
    """Whether the jobs keep running after you log out (and start at boot before anyone logs in)."""
    user = getpass.getuser()
    done = subprocess.run(["loginctl", "show-user", user, "--property=Linger", "--value"],
                          capture_output=True, text=True)
    if done.stdout.strip() == "yes":
        return True
    return subprocess.run(["loginctl", "enable-linger", user], capture_output=True).returncode == 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--uninstall", action="store_true")
    ap.add_argument("--units-dir", default=os.path.expanduser("~/.config/systemd/user"))
    ap.add_argument("--no-load", action="store_true")
    args = ap.parse_args()
    if not args.no_load and not shutil.which("systemctl"):
        sys.exit("systemctl not found: this installer needs systemd. Schedule run.sh and watch.sh with cron instead.")
    if not args.uninstall:
        for need in (".venv/bin/python", "config.yaml"):
            if not os.path.exists(os.path.join(ROOT, need)):
                sys.exit(f"{need} is missing. Follow the setup steps in README.md first.")
    if args.uninstall:
        if not args.no_load:
            systemctl("disable", "--now", *STARTED, check=False)
        for name in units():
            path = os.path.join(args.units_dir, name)
            if os.path.exists(path):
                os.remove(path)
            print("removed", name)
        if not args.no_load:
            systemctl("daemon-reload", check=False)
        return
    os.makedirs(args.units_dir, exist_ok=True)
    for name, text in units().items():
        with open(os.path.join(args.units_dir, name), "w") as f:
            f.write(text)
        print("installed", name)
    if args.no_load:
        return
    systemctl("daemon-reload")
    systemctl("enable", *STARTED)
    systemctl("restart", *STARTED)  # picks up a moved folder or changed code on a reinstall
    print("Dashboard: http://127.0.0.1:8765 on this computer. Logs: journalctl --user -u 'campbot*'")
    if not linger_on():
        print("\nNOTE: CampBot will stop when you log out. To keep it running (and start it at boot), run:\n"
              f"  sudo loginctl enable-linger {getpass.getuser()}")


if __name__ == "__main__":
    main()
