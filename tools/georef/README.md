# Georeferencing official site maps

ReserveCalifornia gives each site a pixel position on its section's official map, not GPS.
These tools fit a pixel -> lat/lon affine per facility, stored as `site_geo` in `config.yaml`,
so satellite/street views can pin individual sites.

Setup (separate from the bot's runtime deps): `pip install pillow numpy scipy`.
Needs the dashboard running (map images) and a snapshot at `data/snapshot.json`.

**Automatic (preferred): match drawn roads to OpenStreetMap roads**
1. Download OSM data around the park:
   `curl -o park.xml "https://api.openstreetmap.org/api/0.6/map?bbox=W,S,E,N"`
2. `python geo_auto.py FACILITY_ID park.xml --bbox -200,200,-200,200 --hint 0,0 --search 90`
   (bbox/hint are meters E/N of the facility's API point; narrow them if it snaps to a neighbouring area).
3. Check `auto_FACILITY_ID.png`: red = drawn roads, cyan = sites. Copy `geo` from the json into `site_geo`.

**Manual: landmarks**
`python geo.py drawing FID`, `python geo.py sat FID`, then
`python geo.py check FID "px,py=E,N; ..."` with 3+ matched landmarks (4+ gives a full affine).
