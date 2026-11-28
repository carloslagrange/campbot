# CampBot

Watches for open campsites on ReserveCalifornia and Recreation.gov, shows them in a local dashboard, and can post a
digest to Slack. No AI calls. Comes set up for four Southern California coastal parks.

CampBot is unofficial. It does not book anything, and ReserveCalifornia's interface may change or stop working.
Please keep checks infrequent.

## Quick start

You need Python 3.10 or newer and an internet connection.

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
cp config.example.yaml config.yaml
.venv/bin/python dashboard/server.py
```

Open http://127.0.0.1:8765 and press **Refresh** to fetch availability. The dashboard only listens on your own
computer.

## Choose your campgrounds

Use the **＋** button in the dashboard to add or remove ReserveCalifornia parks. Those changes are saved in
`data/campgrounds.json` and applied on top of `config.yaml`; the scheduled check uses them too.

You can also edit `config.yaml` (your copy is ignored by git, so updating CampBot won't overwrite it). Find IDs with:

```bash
.venv/bin/python check.py --lookup "San Elijo"
```

Per campground:

| Setting | Meaning |
|---|---|
| `days_ahead`, `min_nights`, `max_nights` | What to search |
| `weekends_only` | Only stays that include a Friday or Saturday night |
| `exclude_types` | Site types to skip |
| `include_sites` | Report only these site numbers |
| `tag_new` | Mark stays with a newly opened site |
| `show_numbers` | List site numbers instead of counts per type |
| `tide_station`, `surf_buoy`, `beach_facing` | NOAA tide station, NDBC buoy id, and the direction the beach faces |

Weekend stays are marked 🏕️ and listed first. If results look wrong, use
`.venv/bin/python check.py --debug-rc <facility_id>`.

## Slack digest (optional)

Create an [incoming webhook](https://api.slack.com/apps), then save it outside this folder:

```bash
mkdir -p ~/.config/camp-bot
```

Put `SLACK_WEBHOOK_URL=your-webhook-url` in `~/.config/camp-bot/env` and run `chmod 600` on that file. Keep it private.

Try a check without posting:

```bash
./run.sh --dry-run
```

`./run.sh` runs a real check. Without a webhook it prints the results and saves them for the dashboard.

## Run automatically (macOS)

After the quick start, this keeps the dashboard running and checks at 8:01 and 17:01:

```bash
python3 tools/macos/install.py
```

Remove it with `python3 tools/macos/install.py --uninstall`. Run the install again if you move the folder.
Logs are in `~/Library/Logs/campbot*.log`. On other systems, schedule `run.sh` with cron or similar.

## Dashboard

- **All parks:** upcoming weekends across every campground, with open counts, weather and a surf estimate.
- **Maps:** official site maps with live-coloured sites, a 3D **Aerial** model, satellite and street views. Tents and
  RVs in the Aerial view are illustrations showing that a site is booked.
- **Add or remove campgrounds:** search ReserveCalifornia parks from the **＋** button.
- **Stats, weather and surf:** availability trends, forecasts, water temperature, tides and wave buoy readings.
- **Light and dark modes.**

The Aerial view needs a prepared 3D scene and campsite positions for each park. They are included for the four
sample parks, South Carlsbad SB and Clear Lake SP (add the last two with **＋**). Other parks don't get one
automatically. To build one, see `tools/scene/README.md` (3D model) and `tools/georef/README.md` (placing sites on
maps). Inland parks are experimental. Tides and surf are set up for beach parks.

## License

Code: MIT, see `LICENSE`. Data and services have their own terms, see `NOTICE.md`.
