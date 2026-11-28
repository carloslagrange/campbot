#!/usr/bin/env python3
"""Campsite availability digest -> Slack. No LLM calls; safe to run on cron."""
import argparse
import dataclasses
import json
import os
import sys
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import requests

import campgrounds
import report as fmt
import snapshot
from providers import recgov, reservecalifornia

PROVIDERS = {"recgov": recgov, "reservecalifornia": reservecalifornia}


def booking_url(cg: dict):
    """Return f(start_date, nights) -> link, or None."""
    if cg["provider"] == "reservecalifornia" and cg.get("place_id"):
        base = f"https://www.reservecalifornia.com/park/{cg['place_id']}"
        return lambda d, n: f"{base}?date={d.isoformat()}&night={n}"
    if cg["provider"] == "recgov":
        base = f"https://www.recreation.gov/camping/campgrounds/{cg['campground_id']}"
        return lambda d, n: base
    if cg.get("url"):
        return lambda d, n: cg["url"]
    return None


STATE_FILE = os.environ.get("CAMP_STATE_FILE", os.path.join(os.path.dirname(__file__), "state.json"))


def load_state() -> dict:
    try:
        with open(STATE_FILE) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_state(state: dict):
    tmp = STATE_FILE + ".tmp"
    with open(tmp, "w") as f:
        json.dump(state, f)
    os.replace(tmp, STATE_FILE)


def load_campground(cg: dict, start: date, end: date) -> list:
    """Fetch one campground and apply its exclude_types / include_sites filters."""
    name = cg["name"]
    sites = PROVIDERS[cg["provider"]].fetch(cg, start, end)
    excluded = {t.lower() for t in cg.get("exclude_types", [])}
    sites = [x for x in sites if x.site_type.lower() not in excluded]
    if cg.get("include_sites"):  # allow-list of site numbers (text after "#")
        wanted = {str(n).lower() for n in cg["include_sites"]}
        number = lambda x: x.site_id.rsplit("#", 1)[-1].strip().lower()
        missing = wanted - {number(x) for x in sites}
        if missing:
            print(f"WARNING {name}: include_sites not found: {sorted(missing)}", file=sys.stderr)
        sites = [x for x in sites if number(x) in wanted]
    return sites


def up_to(sites: list, last: date) -> list:
    """Copies of the sites with only the open nights up to `last`."""
    return [dataclasses.replace(s, available_dates={d for d in s.available_dates if d <= last}) for s in sites]


def save_snapshot(entries: dict):
    try:
        snapshot.update(entries)
    except Exception as e:  # the dashboard is optional; never break the Slack run
        print(f"WARNING snapshot not saved: {e}", file=sys.stderr)


def post_slack(text: str, url: str | None = None):
    """Post to the Slack webhook set in the dashboard (Alerts), else SLACK_WEBHOOK_URL."""
    import notify
    notify.slack_post(url or notify.webhook(), text)  # its errors leave the webhook out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", default=os.path.join(os.path.dirname(__file__), "config.yaml"))
    ap.add_argument("--dry-run", action="store_true", help="print instead of posting to Slack")
    ap.add_argument("--lookup", metavar="NAME", help="search provider IDs by campground name")
    ap.add_argument("--debug-rc", type=int, metavar="FACILITY_ID", help="dump raw ReserveCalifornia grid response")
    args = ap.parse_args()

    if args.lookup:
        for mod in PROVIDERS.values():
            try:
                mod.lookup(args.lookup)
            except Exception as e:
                print(f"{mod.__name__}: lookup failed: {e}")
        return
    if args.debug_rc:
        reservecalifornia.debug(args.debug_rc)
        return

    if not os.path.exists(args.config):
        sys.exit(f"{args.config} not found. Start with: cp config.example.yaml config.yaml")
    cfg = campgrounds.load(args.config)  # config.yaml plus changes made in the dashboard
    tz = ZoneInfo(cfg.get("timezone", "America/Los_Angeles"))
    now = datetime.now(tz)
    checked = now.strftime("%Y-%m-%d %H:%M:%S")
    start = now.date() + timedelta(days=1)

    hours = os.environ.get("ONLY_AT_PACIFIC_HOURS")
    if hours and now.hour not in {int(h) for h in hours.split(",")}:
        print(f"Skipping: local hour {now.hour} not in {hours}")
        return

    state = load_state()      # {campground: [premium site-night keys open at last run]}
    new_state = dict(state)   # failed campgrounds keep their previous state
    messages = []
    snap_entries = {}         # dashboard data; failed campgrounds keep their last snapshot
    failures = 0
    for cg in cfg["campgrounds"]:
        name = cg["name"]
        end = start + timedelta(days=int(cg.get("days_ahead", 60)))
        try:
            sites = load_campground(cg, start, end)
            snap_entries[name] = snapshot.campground_entry(
                cg, sites, start, end, PROVIDERS[cg["provider"]], now)
            premium_on = bool(cg.get("premium", True))
            # The dashboard keeps the whole window; Slack reports on no more than its own.
            slack_end = min(end, start + timedelta(days=int(cg.get("slack_days_ahead", end.toordinal() - start.toordinal()))))
            sites = up_to(sites, slack_end)
            windows = fmt.build_windows(
                sites, start, slack_end,
                int(cg.get("min_nights", 1)), int(cg.get("max_nights", 2)),
                bool(cg.get("weekends_only", False)), premium_on,
            )
            now_keys = fmt.premium_site_nights(sites) if premium_on else set()
            # First run for a campground has no baseline, so nothing is tagged new.
            new_keys = (now_keys - set(state[name])) if name in state else set()
            new_state[name] = sorted(now_keys)
            new_any = set()
            if cg.get("tag_new"):  # tag any newly opened site, not just premium
                key = f"{name}::all"
                all_keys = fmt.site_nights(sites)
                new_any = (all_keys - set(state[key])) if key in state else set()
                new_state[key] = sorted(all_keys)
            messages.extend(fmt.format_campground(
                name, windows, checked, booking_url(cg), new_keys, new_any,
                bool(cg.get("show_numbers", False))))
        except Exception as e:  # report, don't die silently
            failures += 1
            print(f"ERROR {name}: {e}", file=sys.stderr)
            messages.append(f"*{name}*\n:warning: check failed: {e}")

    import notify
    digest = "" if args.dry_run else notify.digest_webhook()  # the digest goes to Slack only, when it's wanted
    if not args.dry_run and not digest:
        print("No Slack webhook for the summary (see Alerts in the dashboard): printing the results instead.", file=sys.stderr)
    for m in messages:
        if digest:
            post_slack(m, digest)
        else:
            print(m, "\n")
    if not args.dry_run:
        save_state(new_state)
        save_snapshot(snap_entries)
    if failures and failures == len(cfg["campgrounds"]):
        sys.exit(1)


if __name__ == "__main__":
    main()
