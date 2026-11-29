# CampBot

Watches for open campsites on ReserveCalifornia and Recreation.gov, shows them in a local dashboard, and alerts you
when something you're watching opens, by iMessage, a Mac notification or Slack. No AI calls. It starts with no
parks: you add the ones you want.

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

## Alerts: iMessage, a Mac notification, Slack, email or a webhook

Good sites usually come from cancellations and get rebooked fast, often within the hour, so the watch list is most
useful with alerts. Open **Alerts** in the sidebar, tick any of the options below, and press **Save and send a test**.
Each alert goes to every option you tick; with none ticked, alerts are off and watches only show what's open in the
dashboard.

| | Reaches your phone | Setup | Cost |
|---|---|---|---|
| **iMessage** | Yes | Your phone number or Apple ID email | Free |
| **Mac notification** | No, this Mac only | None | Free |
| **Slack** | Yes, in the Slack app | An incoming webhook | Free |
| **Email** | Yes, in your mail app | A Gmail address and app password | Free |
| **Webhook** | Depends where it goes (ntfy, Home Assistant and Discord do) | A URL | Free |

An alert names the park, the dates and the sites that opened, with a link to book on ReserveCalifornia, for example:

```text
🔔 Watch list: San Elijo SB
Fri, Dec 4 · 2 nights https://www.reservecalifornia.com/park/709/… | #21 Premium Hook Up, #39 Premium
```

### iMessage (recommended on a Mac)

Messages on the Mac running CampBot sends the alert to the number or Apple ID you enter, so it arrives on your phone
like any other text. To set it up:

1. Open Messages on this Mac and make sure it is signed in to iMessage (Messages → Settings → iMessage).
2. In **Alerts**, tick **iMessage** and enter your phone number with area code (e.g. `+1 555 555 0100`) or your
   Apple ID email.
3. Press **Save and send a test**. The first time, macOS asks whether CampBot's Python may control Messages: choose
   **OK**. If you said no, allow it in System Settings → Privacy & Security → Automation.

Sending to your own number shows up as a conversation with yourself. If the test says Messages isn't signed in to
iMessage, or that macOS blocked it, the message says what to change.

### Mac notification

Tick **Mac notification**. Alerts pop up in the corner of this Mac's screen and stay in Notification Centre. macOS
shows them as coming from Script Editor; if none appear, check that Script Editor is allowed to send notifications
in System Settings → Notifications. Handy as a second option alongside iMessage or Slack.

### Slack

1. Go to [api.slack.com/apps](https://api.slack.com/apps) → **Create New App** → From scratch, and pick your
   workspace.
2. Open **Incoming Webhooks**, turn it on, choose **Add New Webhook to Workspace**, and pick a channel (a private
   `#campsites` channel works well).
3. Copy the webhook (it starts with `https://hooks.slack.com/`), tick **Slack** in **Alerts**, paste it, and press
   **Save and send a test**.

Slack can also get the **twice-daily summary** of open stays for every park, at 8:01 and 17:01; untick "Also post the
twice-daily summary" to turn it off. The summary is only sent to Slack.

Keep the webhook private: anyone who has it can post to that channel. CampBot stores it in `data/notify.json`,
readable only by your account, never shows it in the dashboard again, and leaves it out of error messages. A
`SLACK_WEBHOOK_URL=...` line in `~/.config/camp-bot/env` also works, for setups without the dashboard.

### Email

Works on any computer, including Linux, so it's the option to use when CampBot runs somewhere other than a Mac.

1. In your Google Account, turn on 2-Step Verification, then open **Security → App passwords** and create one for
   CampBot. Google shows a 16-character password once.
2. In **Alerts**, tick **Email**, enter the address to send alerts to and the Gmail address that sends them (they can be
   the same), and paste the app password.
3. Press **Save and send a test**.

The app password is stored in `data/notify.json`, readable only by your account, and never shown in the dashboard
again. To use a provider other than Gmail, set `CAMPBOT_SMTP_HOST` and `CAMPBOT_SMTP_PORT` (465 uses SSL; other ports
use STARTTLS). Turn on mail notifications on your phone so alerts get your attention quickly.

### Webhook

Posts each alert to a URL, so it can go almost anywhere. Tick **Webhook**, paste the URL, choose what it expects, and
press **Save and send a test**.

- **JSON** (Home Assistant, n8n, Zapier, Make, IFTTT): CampBot POSTs
  `{"source": "campbot", "title": …, "message": …, "text": …, "url": …}`, where `url` is the booking link. In Home
  Assistant, add an automation with a Webhook trigger, paste its URL here, and send a notification to your phone with
  `{{ trigger.json.title }}` and `{{ trigger.json.message }}`.
- **ntfy**: free push notifications without an account. Install the ntfy app, subscribe to a long random topic name,
  and use `https://ntfy.sh/your-topic` (or your own ntfy server). Tapping the notification opens the booking page.
- **Discord**: a channel webhook from Server Settings → Integrations → Webhooks.

Keep the URL private: anyone who has it can post there. Like the Slack webhook, it's stored in `data/notify.json`
and never shown in the dashboard again.

### Good to know

- Alerts are only sent while the computer running CampBot is on and awake (an always-on Linux box works well). The watch list checks on the schedule set in its dialog
  (every 15 minutes for dated watches by default), and only if the scheduled jobs are installed (see below).
- If an alert reaches at least one of your options, it isn't repeated; if it reaches none, it is tried again at the
  next check.
- To see what would be sent without sending anything:

```bash
./run.sh --dry-run
```

```bash
.venv/bin/python watch.py --dry-run
```

## Run automatically (macOS)

After the quick start, this keeps the dashboard running, checks at 8:01 and 17:01, and checks the watch list every
5 minutes (only watches that are due; set the schedule in the watch list dialog):

```bash
python3 tools/macos/install.py
```

Remove it with `python3 tools/macos/install.py --uninstall`. Run the install again if you move the folder.
Logs are in `~/Library/Logs/campbot*.log`. On Linux, see below; elsewhere, schedule `run.sh` and
`watch.sh` with cron or similar.

## Run automatically (Linux)

On a Linux computer with systemd (Ubuntu, Debian, Fedora, Raspberry Pi OS and most others), after the quick start this
keeps the dashboard running (and restarts it if it stops), checks at 8:01 and 17:01, and checks the watch list every
5 minutes:

```bash
python3 tools/linux/install.py
```

Remove it with `python3 tools/linux/install.py --uninstall`. Run the install again if you move the folder. Logs:
`journalctl --user -u 'campbot*'`. The check times follow the computer's time zone (see `timedatectl`).

To keep CampBot running after you log out, and start it when the computer boots, it needs "lingering" on for your
account. The installer turns it on if it can; if it prints a note, run `sudo loginctl enable-linger $USER` once.

iMessage and Mac notifications need a Mac, so on Linux use email or Slack for alerts. The dashboard still only listens on that
computer (127.0.0.1); from another computer on your network, reach it with an SSH tunnel, for example
`ssh -L 8765:127.0.0.1:8765 you@that-computer`, then open http://127.0.0.1:8765.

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
- **Watch list** (binoculars): watch certain dates, a date range, or chosen sites on any date. You get an alert
  (see Alerts above) when something newly opens. Click a site on a map and choose **Add to watch list…**.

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

### Reaching it from the web, behind a sign-in

To use the dashboard from anywhere, put a reverse proxy or tunnel that requires a sign-in in front of it (for example
Cloudflare Tunnel with Cloudflare Access), forward your address to `http://127.0.0.1:8765`, and tell CampBot the name it
will be reached by:

```bash
CAMP_ALLOWED_HOSTS=camp.example.com
```

Put that line in `~/.config/camp-bot/env` (the Linux installer's dashboard service reads it) or set it when starting
`dashboard/server.py`. Several names can be separated by commas. CampBot keeps listening only on 127.0.0.1, so
nothing reaches it except through that proxy, and changes are still only accepted from the dashboard's own page.
CampBot has no sign-in of its own, so never point a public address at it without one in front.

## Tests

The tests run offline (no ReserveCalifornia or Recreation.gov requests) and use a temporary data folder, so they never
touch your parks, watch list or alert settings:

```bash
.venv/bin/pip install pytest
.venv/bin/python -m pytest
```

GitHub runs them on every push and pull request (`.github/workflows/tests.yml`).

## License

Code: MIT, see `LICENSE`. Data and services have their own terms, see `NOTICE.md`.
