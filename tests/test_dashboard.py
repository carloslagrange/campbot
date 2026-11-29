"""The dashboard's safety checks, against a real server on a spare local port."""
import http.client
import json
import os
import sys
import threading

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "dashboard"))  # it runs as a script there
import server  # noqa: E402


@pytest.fixture
def dash(data_dir, monkeypatch):
    import notify
    monkeypatch.setattr(notify, "FILE", str(data_dir / "notify.json"))
    srv = server.Server(("127.0.0.1", 0), server.Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield srv.server_address[1]
    srv.shutdown()
    srv.server_close()


def call(port, method, path, host=None, origin=None, body=None):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    headers = {"Host": host or f"127.0.0.1:{port}"}
    if origin:
        headers["Origin"] = origin
    if body is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(body)
    c.request(method, path, body=body, headers=headers)
    r = c.getresponse()
    return r.status, r.read()


def test_serves_the_page_and_api(dash):
    assert call(dash, "GET", "/")[0] == 200
    status, body = call(dash, "GET", "/api/notify")
    assert status == 200 and "channels" in json.loads(body)


def test_refuses_other_host_names(dash):
    """A website that points its own name at 127.0.0.1 (DNS rebinding) can't read or change anything."""
    assert call(dash, "GET", "/api/notify", host="evil.example")[0] == 403


def test_changes_only_from_its_own_page(dash):
    ok = call(dash, "POST", "/api/notify", origin=f"http://127.0.0.1:{dash}", body={"digest": False})
    assert ok[0] == 200
    bad = call(dash, "POST", "/api/notify", origin="https://evil.example", body={"digest": True})
    assert bad[0] == 403


def test_allowed_hosts_for_a_signed_in_proxy(dash, monkeypatch):
    """CAMP_ALLOWED_HOSTS lets a tunnel's name through; other names stay blocked."""
    assert call(dash, "GET", "/api/notify", host="camp.example.com")[0] == 403
    monkeypatch.setattr(server, "ALLOWED_HOSTS", {"camp.example.com"})
    assert call(dash, "GET", "/api/notify", host="camp.example.com")[0] == 200
    assert call(dash, "GET", "/api/notify", host="evil.example")[0] == 403
    ok = call(dash, "POST", "/api/notify", host="camp.example.com", origin="https://camp.example.com",
              body={"digest": False})
    assert ok[0] == 200
    bad = call(dash, "POST", "/api/notify", host="camp.example.com", origin="https://evil.example",
               body={"digest": False})
    assert bad[0] == 403
