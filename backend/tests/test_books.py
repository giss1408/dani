import uuid

import pytest
from sqlalchemy import select

from app import tax
from app.db import Base, SessionLocal, engine
from app.models import Entry, Receipt
from tests.conftest import make_token

pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
async def db():
    async with engine.begin() as c:
        await c.run_sync(Base.metadata.drop_all)
        await c.run_sync(Base.metadata.create_all)


def bearer(uid: str):
    return {"Authorization": f"Bearer {make_token(sub=uid)}"}


def line(**kw):
    return {"id": str(uuid.uuid4()), "day": "2027-01-10", "kind": "sale", "label": "Vente comptoir", "amount": 118_000, "vat_rate": 18, **kw}


def test_totals_and_included_vat():
    r = tax.books([{"kind": "sale", "amount": 118_000, "vat_rate": 18}, {"kind": "purchase", "amount": 59_000, "vat_rate": 18}, {"kind": "expense", "amount": 10_000, "vat_rate": 0}])
    assert r == {"sales": 118_000, "purchases": 59_000, "expenses": 10_000, "vat_collected": 18_000, "vat_deductible": 9_000, "balance": 49_000,
                 "vat_by_rate": [{"rate": 18, "base": 100_000, "vat": 18_000}]}


async def test_private_encrypted_idempotent_and_erasable(client, db):
    me, other = str(uuid.uuid4()), str(uuid.uuid4())
    assert (await client.get("/v1/entries?period=2027-01")).status_code == 401
    e = line()
    for _ in range(2):
        assert (await client.post("/v1/entries", json={"entries": [e]}, headers=bearer(me))).status_code == 200
    got = (await client.get("/v1/entries?period=2027-01", headers=bearer(me))).json()
    assert len(got["entries"]) == 1 and got["totals"]["vat_collected"] == 18_000
    assert (await client.get("/v1/entries?period=2027-02", headers=bearer(me))).json()["entries"] == []
    async with SessionLocal() as s:
        assert b"Vente" not in (await s.scalars(select(Entry))).one().data_enc
    assert (await client.get("/v1/entries?period=2027-01", headers=bearer(other))).json()["entries"] == []
    await client.delete(f"/v1/entries/{e['id']}", headers=bearer(other))
    assert len((await client.get("/v1/entries?period=2027-01", headers=bearer(me))).json()["entries"]) == 1
    await client.delete("/v1/company", headers=bearer(me))
    assert (await client.get("/v1/entries?period=2027-01", headers=bearer(me))).json()["entries"] == []


async def test_strict_input(client, db):
    h = bearer(str(uuid.uuid4()))
    for bad in (line(amount=0), line(vat_rate=20), line(kind="loan"), line(label=""), {**line(), "user_id": "x"}, line(day="1990-01-01")):
        assert (await client.post("/v1/entries", json={"entries": [bad]}, headers=h)).status_code == 422, bad
    assert (await client.post("/v1/entries", json={"entries": [line() for _ in range(101)]}, headers=h)).status_code == 422
    assert (await client.get("/v1/entries?period=2027-13", headers=h)).status_code == 422


JPEG = b"\xff\xd8\xff\xe0" + b"SECRET-RECEIPT" * 10
AS_JPEG = {"Content-Type": "image/jpeg"}


async def test_receipt_is_private_encrypted_checked_and_erased(client, db):
    me, other = str(uuid.uuid4()), str(uuid.uuid4())
    e = line(kind="expense")
    url = f"/v1/entries/{e['id']}/receipt"
    r = await client.put(url, content=JPEG, headers={**bearer(me), **AS_JPEG})
    assert r.status_code == 400 and r.json()["detail"] == "entry_not_found"
    await client.post("/v1/entries", json={"entries": [e]}, headers=bearer(me))
    assert (await client.put(url, content=JPEG, headers=AS_JPEG)).status_code == 401
    assert (await client.put(url, content=JPEG, headers={**bearer(other), **AS_JPEG})).status_code == 400
    for bad, kind in ((b"<svg onload=alert(1)>", "image/jpeg"), (JPEG, "text/html"), (JPEG + b"0" * 1_100_000, "image/jpeg")):
        assert (await client.put(url, content=bad, headers={**bearer(me), "Content-Type": kind})).status_code == 400
    assert (await client.put(url, content=JPEG, headers={**bearer(me), **AS_JPEG})).status_code == 204
    async with SessionLocal() as s:
        assert b"SECRET-RECEIPT" not in (await s.scalars(select(Receipt))).one().data_enc
    got = await client.get(url, headers=bearer(me))
    assert got.content == JPEG and got.headers["content-type"] == "image/jpeg" and got.headers["x-content-type-options"] == "nosniff"
    assert (await client.get(url, headers=bearer(other))).status_code == 404
    assert (await client.get("/v1/entries?period=2027-01", headers=bearer(me))).json()["entries"][0]["receipt"] is True
    r = await client.put(url, content=JPEG + b"x", headers={**bearer(me), **AS_JPEG})
    assert r.json()["detail"] == "entry_locked"  # a recorded receipt is not replaced
    await client.delete(f"/v1/entries/{e['id']}", headers=bearer(me))
    assert (await client.get(url, headers=bearer(me))).content == JPEG  # cancelled, still there
    await client.delete("/v1/company", headers=bearer(me))
    async with SessionLocal() as s:
        assert (await s.scalars(select(Receipt))).all() == []


async def test_vat_is_traceable(client, db):
    h = bearer(str(uuid.uuid4()))
    first = line(reference="F-001", party="Koffi SARL")
    second = line(amount=59_000, reference="F-002")
    await client.post("/v1/entries", json={"entries": [first, second]}, headers=h)
    r = await client.post("/v1/entries", json={"entries": [{**first, "amount": 1}]}, headers=h)
    assert r.status_code == 400 and r.json()["detail"] == "entry_locked"  # no silent rewrite
    await client.delete(f"/v1/entries/{second['id']}", headers=h)
    got = (await client.get("/v1/entries?period=2027-01", headers=h)).json()
    assert [(e["number"], e["cancelled"]) for e in got["entries"]] == [(1, False), (2, True)]  # cancelled, not gone
    assert got["totals"]["vat_collected"] == 18_000
    await client.put("/v1/company", json={"name": "B", "ncc": "1234567A", "annual_turnover": 380_000_000}, headers=h)
    saved = (await client.put("/v1/declarations/2027-01", json={"vat_collected": 20_000}, headers=h)).json()["declaration"]["vat_trace"]
    assert saved["traced"] == 18_000 and saved["declared"] == 20_000 and saved["difference"] == 2_000
    assert [(x["number"], x["reference"], x["party"], x["base"], x["vat"]) for x in saved["lines"]] == [(1, "F-001", "Koffi SARL", 100_000, 18_000)]
    await client.delete(f"/v1/entries/{first['id']}", headers=h)
    kept = (await client.get("/v1/declarations/2027-01", headers=h)).json()["declaration"]["vat_trace"]
    assert kept["traced"] == 18_000  # what was declared stays as it was
