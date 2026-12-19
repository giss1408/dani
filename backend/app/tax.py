"""Calcul fiscal de Côte d'Ivoire : fonctions pures, montants entiers en FCFA. Règles de `skill.md`.

Deux interprétations à faire confirmer par un fiscaliste avant tout usage réel :
- l'ITS suit un barème progressif par tranches ;
- pour RSI/RNI, « IMPOSABLE » de skill.md est l'impôt IS (bénéfice x taux), comparé à l'IMF.
"""

from __future__ import annotations  # `make parity` runs this with the system python

from datetime import date

MAX_AMOUNT = 10**13

REGIMES = {
    "TCE": "Taxe communale de l'entreprenant",
    "TEE": "Taxe d'État de l'entreprenant",
    "RME": "Régime micro-entreprise",
    "RSI": "Réel simplifié",
    "RNI": "Réel normal",
}
ACTIVITY_RATES = {
    "TCE": {"negoce": 0.02, "services": 0.025},
    "TEE": {"commerce": 0.04, "general": 0.05},
    "RME": {"general": 0.07, "CGA": 0.05},
}
MIN_PERCEPTION = 10_000_000


def determine_regime(ca_ttc: int) -> str:
    for limit, code in ((5_000_000, "TCE"), (50_000_000, "TEE"), (200_000_000, "RME"), (500_000_000, "RSI")):
        if ca_ttc <= limit:
            return code
    return "RNI"


def _r(x: float) -> int:
    return int(x + 0.5)


def company_tax(ca_ttc: int, activity: str | None, profit: int, is_rate: float) -> dict:
    regime = determine_regime(ca_ttc)
    lines: list[tuple[str, int]] = []
    if regime in ("RSI", "RNI"):
        imposable = _r(profit * is_rate)
        imf = _r(max(0.005 * ca_ttc, 3_000_000))
        retained = imf if imposable < imf else imposable
        total = max(retained, MIN_PERCEPTION)
        lines += [("Impôt sur les bénéfices (IS)", imposable), ("Impôt minimum forfaitaire (IMF)", imf), ("Retenu : le plus élevé des deux", retained)]
        if retained < MIN_PERCEPTION:
            lines.append(("Relevé au minimum de perception", MIN_PERCEPTION))
    else:
        rate = ACTIVITY_RATES[regime].get(activity or "")
        if rate is None:
            raise ValueError("activity")
        total = _r(ca_ttc * rate)
        lines.append((f"{rate * 100:g} % du chiffre d'affaires TTC", total))
    return {"regime": regime, "regime_label": REGIMES[regime], "lines": lines, "total": total}


def vat(collected: int, deductible: int) -> dict:
    due = collected - deductible
    return {"to_pay": max(due, 0), "credit": max(-due, 0)}


_BRACKETS = [(75_000, 0.0), (240_000, 0.16), (800_000, 0.21), (2_400_000, 0.24), (8_000_000, 0.28), (float("inf"), 0.32)]
RICF = {1: 0, 1.5: 5_500, 2: 11_000, 2.5: 16_500, 3: 22_000, 3.5: 27_500, 4: 33_000, 4.5: 38_500, 5: 44_000}
TRANSPORT_LIMITS = {"abidjan": 30_000, "bouake": 24_000, "autres": 20_000}


def progressive(base: int) -> int:
    prev, tax = 0, 0.0
    for top, rate in _BRACKETS:
        if base > prev:
            tax += (min(base, top) - prev) * rate
        prev = top
    return _r(tax)


def payroll(gross: int, bonus: int, benefit: int, transport: int, city: str, parts: float) -> dict:
    exempt = min(transport, TRANSPORT_LIMITS[city])
    taxable = gross + bonus + benefit + (transport - exempt)
    its_gross = progressive(taxable)
    ricf = RICF[parts]
    its = max(0, its_gross - ricf)
    cnps_base = min(gross + bonus, 3_375_000)
    cnps_emp, cnps_sal = _r(cnps_base * 0.077), _r(cnps_base * 0.063)
    cmu_emp, cmu_sal = _r(gross * 0.015), _r(gross * 0.005)
    return {
        "taxable": taxable, "its_gross": its_gross, "ricf": ricf, "its": its,
        "cnps_employee": cnps_sal, "cnps_employer": cnps_emp, "cmu_employee": cmu_sal, "cmu_employer": cmu_emp,
        "net": gross + bonus + transport - its - cnps_sal - cmu_sal,
        "employer_cost": gross + bonus + transport + cnps_emp + cmu_emp,
    }


BUILT_RATES = {"abidjan_ext": 0.125, "abidjan_centre": 0.15, "province": 0.10}
LAND_RATES = {"abidjan": 0.05, "province": 0.03}


def property_tax(kind: str, zone: str, area_m2: float, location_rate: float, build_coef: float, year_built: int | None,
                 occupied: bool, land_value_per_ha: int, today: date | None = None) -> dict:
    today = today or date.today()
    if kind == "bati":
        vlc = _r(area_m2 * location_rate * build_coef)
        exempt = year_built is not None and today.year - year_built < 5
        foncier = 0 if exempt else _r(vlc * BUILT_RATES[zone])
        waste = _r(vlc * (0.10 if occupied else 0.20))
        lines = [("Valeur locative cadastrale (VLC)", vlc),
                 ("Foncier bâti, exonéré 5 ans (construction neuve)" if exempt else "Foncier bâti", foncier),
                 ("Taxe d'ordures ménagères", waste)]
        return {"lines": lines, "total": foncier + waste}
    revenue = _r(area_m2 / 10_000 * land_value_per_ha)
    tax = _r(revenue * LAND_RATES[zone])
    return {"lines": [("Revenu cadastral", revenue), ("Foncier non bâti", tax)], "total": tax}


def deadlines(today: date) -> list[tuple[str, str]]:
    m = today.month + (2 if today.day > 15 else 1)
    y, m = today.year + (m - 1) // 12, (m - 1) % 12 + 1
    annual = date(today.year, 5, 30)
    if annual < today:
        annual = date(today.year + 1, 5, 30)
    return [("TVA, ITS, CNPS et taxe du régime (le 15 du mois suivant)", date(y, m, 15).isoformat()),
            ("Déclaration annuelle et bilan (30 juin si audit)", annual.isoformat())]


def monthly(regime: str, activity: str | None, turnover: int, vat_collected: int, vat_deductible: int, vat_credit: int, employees: list[dict]) -> dict:
    """La déclaration d'un mois : seuls les impôts mensuels du régime, plus les salaires. L'IS (RSI/RNI) est trimestriel et annuel."""
    dgi: list[tuple[str, int]] = []
    carried = 0
    if regime in ACTIVITY_RATES:
        rate = ACTIVITY_RATES[regime].get(activity or "")
        if rate is None:
            raise ValueError("activity")
        dgi.append((f"Taxe du régime {regime} ({rate * 100:g} % du chiffre d'affaires du mois)", _r(turnover * rate)))
    else:
        balance = vat_collected - vat_deductible - vat_credit
        dgi.append(("TVA à payer", max(balance, 0)))
        carried = max(-balance, 0)
    slips = [payroll(e["gross"], e["bonus"], e["benefit"], e["transport"], e["city"], e["parts"]) for e in employees]

    def total_of(key: str) -> int:
        return sum(x[key] for x in slips)

    social: list[tuple[str, int]] = []
    if slips:
        dgi.append(("ITS retenu sur les salaires", total_of("its")))
        social = [("CNPS, part salariale", total_of("cnps_employee")), ("CNPS, part patronale", total_of("cnps_employer")),
                  ("CMU, part salariale", total_of("cmu_employee")), ("CMU, part patronale", total_of("cmu_employer"))]
    total_dgi, total_social = sum(v for _, v in dgi), sum(v for _, v in social)
    return {"regime": regime, "dgi": dgi, "social": social, "total_dgi": total_dgi, "total_social": total_social, "total": total_dgi + total_social,
            "vat_credit_forward": carried, "net_salaries": total_of("net")}


VAT_RATES_PCT = (0, 9, 12, 18)


def books(entries: list[dict]) -> dict:
    """Recettes, achats et dépenses d'une période. Montants TTC ; la TVA est celle contenue dans le montant."""
    out = {"sales": 0, "purchases": 0, "expenses": 0, "vat_collected": 0, "vat_deductible": 0}
    by_rate: dict[int, list[int]] = {}
    for e in entries:
        if e.get("cancelled"):
            continue
        vat = _r(e["amount"] * e["vat_rate"] / (100 + e["vat_rate"]))
        out[{"sale": "sales", "purchase": "purchases", "expense": "expenses"}[e["kind"]]] += e["amount"]
        out["vat_collected" if e["kind"] == "sale" else "vat_deductible"] += vat
        if e["kind"] == "sale" and e["vat_rate"]:
            line = by_rate.setdefault(e["vat_rate"], [0, 0])
            line[0] += e["amount"] - vat
            line[1] += vat
    out["balance"] = out["sales"] - out["purchases"] - out["expenses"]
    out["vat_by_rate"] = [{"rate": rate, "base": base, "vat": vat} for rate, (base, vat) in sorted(by_rate.items(), reverse=True)]
    return out
