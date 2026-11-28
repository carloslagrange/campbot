import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import date, timedelta

from models import Site

MAX_MESSAGE_CHARS = 35000  # Slack allows 40,000 per message; one message per campground
WEEKEND_NIGHTS = {4, 5}  # Fri, Sat (Mon=0)


@dataclass
class Window:
    start: date
    nights: int
    total: int
    counts: Counter
    premium: list = field(default_factory=list)  # premium Sites free for every night
    sites: list = field(default_factory=list)    # all Sites free for every night

    @property
    def nights_list(self):
        return [self.start + timedelta(days=i) for i in range(self.nights)]

    @property
    def is_weekend(self):
        return any(x.weekday() in WEEKEND_NIGHTS for x in self.nights_list)


def is_premium(site: Site) -> bool:
    return "premium" in site.site_type.lower()


def site_key(site: Site) -> str:
    return f"{site.section}:{site.site_id}"


def site_nights(sites: list[Site]) -> set[str]:
    """Every (site, night) currently open, as 'section:site|YYYY-MM-DD' keys."""
    return {f"{site_key(s)}|{d.isoformat()}" for s in sites for d in s.available_dates}


def premium_site_nights(sites: list[Site]) -> set[str]:
    return site_nights([s for s in sites if is_premium(s)])


def build_windows(sites: list[Site], start: date, end: date, min_n: int, max_n: int,
                  weekends_only: bool, premium_enabled: bool = True) -> list[Window]:
    out = []
    d = start
    while d <= end:
        for n in range(min_n, max_n + 1):
            nights = [d + timedelta(days=i) for i in range(n)]
            if nights[-1] > end:
                break
            if weekends_only and not any(x.weekday() in WEEKEND_NIGHTS for x in nights):
                continue
            free = [s for s in sites if all(x in s.available_dates for x in nights)]
            if free:
                c = Counter((s.section, s.site_type) for s in free)
                prem = [s for s in free if premium_enabled and is_premium(s)]
                out.append(Window(d, n, len(free), c, prem, free))
        d += timedelta(days=1)
    return out


def _fmt_date(d: date) -> str:
    return d.strftime("%a %Y-%m-%d")


def _section_label(section: str) -> str:
    """Drop the "(sites 1-39, ...)" range for display. State keys keep the full name."""
    return re.sub(r"\s*\(sites[^)]*\)", "", section)


def _type_label(site_type: str) -> str:
    """Short display name: "Premium Hook Up (E/W/S) Campsite" -> "Premium Hook Up"."""
    t = site_type.replace(" (E/W/S)", "")
    return "Standard" if t == "Campsite" else t.removesuffix(" Campsite")


def _num_key(label: str):
    m = re.search(r"(\d+)", label)
    return (int(m.group(1)) if m else 0, label)


def _short(site: Site) -> str:
    m = re.search(r"#\S+$", site.site_id)
    return m.group(0) if m else site.site_id


def _numbered_detail(sites: list[Site], is_new_site=None) -> str:
    """'Section: Type #1, #2; ...' with 🆕 after any site is_new_site() accepts."""
    by_section = defaultdict(lambda: defaultdict(list))
    for s in sites:
        mark = " 🆕" if is_new_site and is_new_site(s) else ""
        by_section[s.section][s.site_type].append(_short(s) + mark)
    parts = []
    for sec, types in by_section.items():
        t = ", ".join(f"{_type_label(typ)} {', '.join(sorted(nums, key=_num_key))}" for typ, nums in sorted(types.items()))
        parts.append(f"{_section_label(sec)}: {t}")
    return "; ".join(parts)


def format_campground(name: str, windows: list[Window], checked: str, url_for=None,
                      new_keys: set | None = None, new_any_keys: set | None = None, show_numbers: bool = False) -> list[str]:
    """Return message chunks (each under MAX_MESSAGE_CHARS) for Slack.

    new_keys: premium site-night keys not open at the previous run (🆕 in the premium section).
    new_any_keys: any-site keys not open at the previous run (🆕 in the full list).
    show_numbers: list site numbers in the full list instead of counts per type.
    """
    header = f"*{name}*\nchecked {checked}"
    if not windows:
        return [f"{header}\n_No availability in range._"]

    def link(w, text):
        u = url_for(w.start, w.nights) if url_for else None
        return f"<{u}|{text}>" if u else text

    def is_new(w, sites, keys):
        if not keys:
            return False
        return any(f"{site_key(s)}|{x.isoformat()}" in keys for s in sites for x in w.nights_list)

    lines = []

    # --- Premium section: weekend stays only, with site numbers ---
    prem = sorted((w for w in windows if w.premium and w.is_weekend), key=lambda w: (w.start, w.nights))
    if prem:
        lines.append("⭐ *Premium open (weekend stays)*")
        for w in prem:
            tag = "🆕 " if is_new(w, w.premium, new_keys) else ""
            end = w.start + timedelta(days=w.nights)
            lines.append(
                f"⭐ {tag}{_fmt_date(w.start)} → {_fmt_date(end)} | "
                f"{link(w, f'{w.nights} night(s)')} | {_numbered_detail(w.premium)}"
            )
        lines.append("")
        lines.append("*All availability*")

    # --- Full list: weekend stays first, then the rest ---
    for w in sorted(windows, key=lambda w: (not w.is_weekend, w.start, w.nights)):
        by_section = defaultdict(list)
        for (sec, typ), cnt in sorted(w.counts.items()):
            by_section[sec].append(f"{_type_label(typ)} ({cnt})")
        detail = "; ".join(f"{_section_label(sec)}: {', '.join(v)}" for sec, v in by_section.items())
        if show_numbers:
            detail = _numbered_detail(w.sites, lambda s: is_new(w, [s], new_any_keys))
        mark = "🏕️ " if w.is_weekend else "• "
        end = w.start + timedelta(days=w.nights)
        counts = link(w, f"{w.nights} night(s) | {w.total} site(s)")
        tag = "🆕 " if is_new(w, w.sites, new_any_keys) else ""
        lines.append(f"{mark}{tag}{_fmt_date(w.start)} → {_fmt_date(end)} | {counts} | {detail}")

    chunks, cur = [], header
    for line in lines:
        if len(cur) + len(line) + 1 > MAX_MESSAGE_CHARS:
            chunks.append(cur)
            cur = f"*{name}* (cont.)"
        cur += "\n" + line
    chunks.append(cur)
    return chunks


# Public display helpers (shared with the dashboard snapshot).
type_label = _type_label
section_label = _section_label
site_number = _short
