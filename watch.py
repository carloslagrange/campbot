#!/usr/bin/env python3
"""Check the watch list and send Slack alerts for new openings. Meant to run every 5 minutes; it only asks
ReserveCalifornia about watches that are due under the schedule set in the dashboard. No LLM calls."""
import argparse
import fcntl
import os
import sys

import check
import snapshot
import watches


def main():
    root = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", default=os.environ.get("CAMP_CONFIG", os.path.join(root, "config.yaml")))
    ap.add_argument("--dry-run", action="store_true", help="check everything now and print instead of posting")
    args = ap.parse_args()
    os.makedirs(snapshot.DATA_DIR, exist_ok=True)
    with open(os.path.join(snapshot.DATA_DIR, "watch.run.lock"), "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return  # the previous run is still going
        if args.dry_run:
            # Nothing is recorded, so real alerts still go out later.
            import campgrounds
            parks = {c["name"]: c for c in campgrounds.load(args.config)["campgrounds"]}
            cache = {}
            for item in watches.read()["items"]:
                if item["park"] in parks:
                    found = watches.look(item, parks[item["park"]], cache, watches.today())["found"]
                    print(watches.message(item, parks[item["park"]], found) if found
                          else f"{item['park']}: nothing open", "\n")
            return
        if not os.environ.get("SLACK_WEBHOOK_URL"):
            # Watch alerts go to Slack. Without a webhook there is nothing to send; stay quiet on the timer.
            if sys.stdout.isatty():
                print("SLACK_WEBHOOK_URL is not set; watch alerts need Slack. Use --dry-run to see what's open.")
            return
        for text in watches.run(args.config, post=check.post_slack):
            print(text)


if __name__ == "__main__":
    main()
