#!/usr/bin/env python3
"""Set up CampBot to run on its own on macOS (launchd), from wherever this folder is.

  python3 tools/macos/install.py              # dashboard at login, checks at 8:01 and 17:01, watch list every 5 min
  python3 tools/macos/install.py --uninstall

--agents-dir DIR --no-load writes the files elsewhere without starting anything.
"""
import argparse
import os
import plistlib
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
LOGS = os.path.expanduser("~/Library/Logs")


def agents():
    python = os.path.join(ROOT, ".venv", "bin", "python")
    check_log, dash_log = os.path.join(LOGS, "campbot.log"), os.path.join(LOGS, "campbot-dashboard.log")
    watch_log = os.path.join(LOGS, "campbot-watch.log")
    return {
        "local.campbot.check": {
            "ProgramArguments": ["/bin/bash", os.path.join(ROOT, "run.sh")],
            "StartCalendarInterval": [{"Hour": 8, "Minute": 1}, {"Hour": 17, "Minute": 1}],
            "StandardOutPath": check_log, "StandardErrorPath": check_log,
        },
        "local.campbot.dashboard": {
            "ProgramArguments": [python, os.path.join(ROOT, "dashboard", "server.py")],
            "RunAtLoad": True, "KeepAlive": True, "ThrottleInterval": 10,
            "StandardOutPath": dash_log, "StandardErrorPath": dash_log,
        },
        # Only asks ReserveCalifornia about watches that are due under the schedule set in the dashboard.
        "local.campbot.watch": {
            "ProgramArguments": ["/bin/bash", os.path.join(ROOT, "watch.sh")],
            "StartInterval": 300, "RunAtLoad": True,
            "StandardOutPath": watch_log, "StandardErrorPath": watch_log,
        },
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--uninstall", action="store_true")
    ap.add_argument("--agents-dir", default=os.path.expanduser("~/Library/LaunchAgents"))
    ap.add_argument("--no-load", action="store_true")
    args = ap.parse_args()
    if not args.uninstall:
        for need in (".venv/bin/python", "config.yaml"):
            if not os.path.exists(os.path.join(ROOT, need)):
                sys.exit(f"{need} is missing. Follow the setup steps in README.md first.")
    os.makedirs(args.agents_dir, exist_ok=True)
    domain = f"gui/{os.getuid()}"
    for label, job in agents().items():
        path = os.path.join(args.agents_dir, f"{label}.plist")
        if not args.no_load:  # stop an earlier copy; fails harmlessly if there is none
            subprocess.run(["launchctl", "bootout", f"{domain}/{label}"], capture_output=True)
        if args.uninstall:
            if os.path.exists(path):
                os.remove(path)
            print("removed", label)
            continue
        with open(path, "wb") as f:
            plistlib.dump({"Label": label, "WorkingDirectory": ROOT, **job}, f)
        if not args.no_load:
            subprocess.run(["launchctl", "bootstrap", domain, path], check=True)
        print("installed", label)


if __name__ == "__main__":
    main()
