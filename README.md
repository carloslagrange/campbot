# CampBot

Watches for open campsites on ReserveCalifornia and Recreation.gov, shows them in a local dashboard, and can post a
digest to Slack. No AI calls. It starts with no parks: you add the ones you want.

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

Open http://127.0.0.1:8765, add a park with **＋ Add a park** (or the ＋ in the sidebar), and it fetches availability. The dashboard only listens on your own
computer. (Pillow, in `requirements.txt`, is only needed to build 3D Aerial views for parks you add.)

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
| `slack_days_ahead` | How far ahead the Slack digest reports (default: 60 days, or `days_ahead` if that is longer) |

Weekend stays are marked 🏕️ and listed first. If results look wrong, use
`.venv/bin/python check.py --debug-rc <facility_id>`.

## Alerts: iMessage, a Mac notification or Slack

Good sites usually come from cancellations and get rebooked fast, so the watch list is most useful with alerts.
Open **Alerts** in the sidebar and tick any of these (alerts go to every one you choose):

- **iMessage** (recommended on a Mac): enter your phone number or Apple ID email. Messages on this Mac sends the
  alert, so it reaches your phone for free. Messages must be signed in to iMessage; the first alert asks you to let
  CampBot control Messages (choose OK, or allow it later in System Settings → Privacy & Security → Automation).
- **Mac notification:** pops up on this Mac only.
- **Slack:** paste an incoming webhook (api.slack.com/apps → Create New App → Incoming Webhooks → Add New Webhook,
  then pick a channel). Slack can also get the twice-daily summary of open stays at 8:01 and 17:01.

With none ticked, alerts are off; watches still show what's open in the dashboard.

Press **Save and send a test** to check they arrive. Settings are saved in `data/notify.json`, readable only by your account.
A `SLACK_WEBHOOK_URL=...` line in `~/.config/camp-bot/env` also works, for setups without the dashboard.

To see what would be sent without sending it:

```bash
./run.sh --dry-run
```

```bash
.venv/bin/python watch.py --dry-run
```

Alerts are only sent while this computer is awake, and the watch list only checks on the schedule set in its dialog.

## Run automatically (macOS)

After the quick start, this keeps the dashboard running, checks at 8:01 and 17:01, and checks the watch list every
5 minutes (only watches that are due; set the schedule in the watch list dialog):

```bash
python3 tools/macos/install.py
```

Remove it with `python3 tools/macos/install.py --uninstall`. Run the install again if you move the folder.
Logs are in `~/Library/Logs/campbot*.log`. On other systems, schedule `run.sh` with cron or similar.

## Dashboard

- **Home** (click the CampBot wordmark): a search bar for Where, Check in, Check out and Site. Where autocompletes
  any ReserveCalifornia park. Anywhere, Beach and Inland cover the parks on your list; a park on your list opens its
  page; any other park is checked live for those dates (nothing is saved) with **Add to my parks**. Below the search:
  - **Hard to get:** open premium sites, Fri + Sat nights and nearly full parks, plus "new since last check". Each
    check also records when sites open and get booked (`data/history.json`), so "usually booked within …" appears
    once CampBot has seen a site book a few times.
  - **When dates open:** ReserveCalifornia releases one more night each morning at 8 AM, about six months ahead;
    this shows what opens next and when holiday weekends release.
  - **Watch list** summary.
- **Sidebar:** "Your stay" dates (the park counts follow them, and each park page starts from them but can use its
  own), your parks with open counts, the watch list, add or remove parks, Refresh and light/dark mode. On narrow
  screens it slides in from ☰.
- **Weekends:** upcoming Fri + Sat nights across every park, with weather and a surf estimate. Drag a park's column
  (or use **Reorder**) to change the order everywhere.
- **Park pages:** official site maps with live-coloured sites, a 3D **Aerial** model, satellite and street views,
  stats, weather, surf, water temperature, tides and wave buoy readings. Tents and RVs in the Aerial view are
  illustrations showing that a site is booked.
- **Watch list** (binoculars): watch certain dates, a date range, or chosen sites on any date. Slack gets an alert
  when something newly opens. Click a site on a map and choose **Add to watch list…**.

**Aerial views:** prebuilt models come with CampBot for San Elijo SB, San Clemente SB, Crystal Cove SP Beach Cottages,
Doheny SB, South Carlsbad SB and Clear Lake SP; they appear if you add one of those parks. For other parks, tick
**Build 3D Aerial view** when adding (or choose Aerial later); it takes a minute or two. Campsites are placed from GPS
or OpenStreetMap where possible, otherwise estimated: press **Adjust** and click a few sites on the official map and
the satellite photo. See `tools/scene/README.md` and `tools/georef/README.md` for the details. Inland parks are
experimental; tides and surf are set up for beach parks.

## Your data stays yours

Each copy of CampBot is separate. Your parks, watch list, dates and history live in this folder's `data/` and your
`config.yaml`, both ignored by git, so updating CampBot never overwrites them and nothing is shared with anyone else.
Your alert settings (including any Slack webhook) stay in `data/notify.json` or `~/.config/camp-bot/env`.

The dashboard has no sign-in, so it only listens on your own computer (127.0.0.1). It refuses to start on any other
address unless you set `CAMP_ALLOW_REMOTE=1`; if you do, anyone who can reach it can change your parks and watch list.
To run CampBot for several people, give each person their own copy.

## License

Code: MIT, see `LICENSE`. Data and services have their own terms, see `NOTICE.md`.
