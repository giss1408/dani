"""The browser engine (site/calc.js) must give the same totals as the server engine (backend/app/tax.py). Needs python3 and node."""

import json
import random
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))
from app import tax  # noqa: E402

random.seed(1)
cases, expected = [], []
edges = [5_000_000, 50_000_000, 200_000_000, 500_000_000]
for i in range(400):
    ca = random.choice(edges) + random.choice([0, 1]) if i < 40 else random.randrange(1, 2_000_000_000)
    act = {"TCE": "services", "TEE": "commerce", "RME": "CGA"}.get(tax.determine_regime(ca))
    profit, rate = random.randrange(0, 400_000_000), random.choice([0.25, 0.3])
    cases.append(["company", [ca, act, profit, rate]])
    expected.append(tax.company_tax(ca, act, profit, rate)["total"])
    pay = [random.randrange(0, 12_000_000), random.randrange(0, 500_000), random.randrange(0, 200_000), random.randrange(0, 60_000),
           random.choice(list(tax.TRANSPORT_LIMITS)), random.choice(list(tax.RICF))]
    cases.append(["payroll", pay])
    expected.append(tax.payroll(*pay)["net"])

for i in range(200):
    regime = random.choice(list(tax.REGIMES))
    act = random.choice(list(tax.ACTIVITY_RATES[regime])) if regime in tax.ACTIVITY_RATES else None
    money = [random.randrange(0, 90_000_000) for _ in range(4)]
    staff = [{"gross": random.randrange(0, 5_000_000), "bonus": random.randrange(0, 100_000), "benefit": 0, "transport": random.randrange(0, 60_000),
              "city": random.choice(list(tax.TRANSPORT_LIMITS)), "parts": random.choice(list(tax.RICF))} for _ in range(random.randrange(0, 4))]
    r = tax.monthly(regime, act, *money, staff)
    cases.append(["monthly", [dict(regime=regime, activity=act, turnover=money[0], vatCollected=money[1], vatDeductible=money[2], vatCredit=money[3], employees=staff)]])
    expected.append(r["total"] * 1000 + r["vat_credit_forward"] % 1000)

for i in range(100):
    items = [{"kind": random.choice(["sale", "purchase", "expense"]), "amount": random.randrange(1, 50_000_000), "rate": random.choice(tax.VAT_RATES_PCT), "off": random.random() < 0.1}
             for _ in range(random.randrange(0, 30))]
    b = tax.books([{"kind": x["kind"], "amount": x["amount"], "vat_rate": x["rate"], "cancelled": x["off"]} for x in items])
    cases.append(["books", [[{"kind": x["kind"], "amount": x["amount"], "vatRate": x["rate"], "cancelled": x["off"]} for x in items]]])
    expected.append([b["balance"], b["vat_collected"], b["vat_deductible"], [[x["rate"], x["base"], x["vat"]] for x in b["vat_by_rate"]]])

js = "const T=require(process.argv[1]);const c=JSON.parse(require('fs').readFileSync(0));console.log(JSON.stringify(c.map(([f,a])=>{const r=T[f](...a);return f==='books'?[r.balance,r.vatCollected,r.vatDeductible,r.vatByRate.map(x=>[x.rate,x.base,x.vat])]:f==='payroll'?r.net:f==='monthly'?r.total*1000+r.creditForward%1000:r.total})))"
out = json.loads(subprocess.run(["node", "-e", js, str(ROOT / "site" / "calc.js")], input=json.dumps(cases), capture_output=True, text=True, check=True).stdout)
bad = [(c, e, o) for c, e, o in zip(cases, expected, out) if e != o]
print(f"{len(cases)} cases, {len(bad)} differences")
for b in bad[:5]:
    print(b)
sys.exit(1 if bad else 0)
