import pytest

from tests.conftest import make_token

pytestmark = pytest.mark.anyio

BODY = {"turnover_ttc": 30_000_000, "activity": "general"}


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def test_requires_token(client):
    for path in ("/v1/me", "/v1/deadlines"):
        assert (await client.get(path)).status_code == 401
    assert (await client.post("/v1/company-tax", json=BODY)).status_code == 401


async def test_rejects_bad_tokens(client):
    good = await client.post("/v1/company-tax", json=BODY, headers={"Authorization": f"Bearer {make_token()}"})
    assert good.status_code == 200
    for t in (make_token(app_name="admin"), make_token(aud="other"), make_token(exp_in=-5), make_token(pw_change=True), "garbage"):
        r = await client.post("/v1/company-tax", json=BODY, headers={"Authorization": f"Bearer {t}"})
        assert r.status_code in (401, 403), t


async def test_company_tax(client, auth):
    r = await client.post("/v1/company-tax", json=BODY, headers=auth)
    assert r.status_code == 200 and r.json()["regime"] == "TEE" and r.json()["total"] == 1_500_000


async def test_input_validation(client, auth):
    for bad in ({"turnover_ttc": -1}, {"turnover_ttc": 10**14}, {"turnover_ttc": "x"}, {**BODY, "extra": 1}, {"turnover_ttc": 1_000_000}):
        assert (await client.post("/v1/company-tax", json=bad, headers=auth)).status_code in (400, 422), bad
    assert (await client.post("/v1/payroll", json={"gross": 1, "parts": 7}, headers=auth)).status_code == 422
    assert (await client.post("/v1/property-tax", json={"kind": "bati", "zone": "abidjan", "area_m2": 50}, headers=auth)).status_code == 400


async def test_security_headers(client, auth):
    r = await client.get("/v1/deadlines", headers=auth)
    assert r.headers["cache-control"] == "no-store" and r.headers["x-content-type-options"] == "nosniff"
    assert "frame-ancestors 'none'" in r.headers["content-security-policy"]
