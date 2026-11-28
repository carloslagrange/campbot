# Aerial view scene data

The dashboard's **Aerial** view draws each park from `dashboard/static/scene/<campground>.{json,bin,jpg}`:
lidar terrain, ground colours and planting from aerial photos, and mapped roads, stairs, rail and buildings.
Rebuild after adding a campground:

```
pip install pillow
python tools/scene/build_scene.py fetch data/snapshot.json /tmp/campbot-geo
python tools/scene/build_scene.py build /tmp/campbot-geo dashboard/static/scene
```

Inland parks (no ocean coastline in the map extract) are experimental: lakes are detected from flat elevation.
Map data © OpenStreetMap contributors (ODbL). Elevation: USGS 3D Elevation Program.
Photos: USDA NAIP via the USGS National Map. US coverage only.
