import time

import requests

UA = "camp-availability-bot/1.0 (personal use; low frequency)"


def request_json(method, url, retries=3, **kwargs):
    headers = {"User-Agent": UA, **kwargs.pop("headers", {})}
    last = None
    for attempt in range(retries):
        try:
            r = requests.request(method, url, headers=headers, timeout=30, **kwargs)
            if r.status_code == 429 or r.status_code >= 500:
                raise requests.HTTPError(f"{r.status_code} from {url}")
            r.raise_for_status()
            return r.json()
        except (requests.RequestException, ValueError) as e:
            last = e
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"request failed: {url}: {last}")
