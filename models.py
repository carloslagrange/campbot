from dataclasses import dataclass, field
from datetime import date


@dataclass
class Site:
    section: str          # e.g. "Middle Section (sites 1-39, 93-128)" or loop name
    site_type: str        # e.g. "Campsite", "Premium Campsite"
    site_id: str
    available_dates: set[date] = field(default_factory=set)
    facility_id: int | None = None
    unit_id: int | None = None   # provider's id for the site (ReserveCalifornia UnitId)
    map_x: float | None = None   # pixel position on the facility's official map image
    map_y: float | None = None
    lat: float | None = None     # per-site GPS, when the provider has it
    lon: float | None = None
    listed_through: date | None = None  # last night the provider lists at all, if it says
