from datetime import date

import pytest

from app import tax


@pytest.mark.parametrize("ca,code", [(5_000_000, "TCE"), (5_000_001, "TEE"), (50_000_000, "TEE"), (200_000_000, "RME"), (500_000_000, "RSI"), (500_000_001, "RNI")])
def test_regime_boundaries(ca, code):
    assert tax.determine_regime(ca) == code


def test_micro_company_rate():
    assert tax.company_tax(100_000_000, "CGA", 0, 0.25)["total"] == 5_000_000


def test_activity_required_for_flat_regimes():
    with pytest.raises(ValueError):
        tax.company_tax(1_000_000, None, 0, 0.25)


def test_real_regime_takes_imf_then_minimum():
    r = tax.company_tax(300_000_000, None, 10_000_000, 0.25)  # IS 2.5M < IMF 3M (0.5% = 1.5M -> floor 3M) < minimum 10M
    assert r["regime"] == "RSI" and r["total"] == 10_000_000
    big = tax.company_tax(1_000_000_000, None, 200_000_000, 0.3)
    assert big["total"] == 60_000_000


def test_vat_credit():
    assert tax.vat(100, 250) == {"to_pay": 0, "credit": 150}


def test_its_progressive():
    assert tax.progressive(75_000) == 0
    assert tax.progressive(240_000) == round(165_000 * 0.16)
    assert tax.progressive(500_000) == round(165_000 * 0.16 + 260_000 * 0.21)


def test_payroll_exempt_transport_and_ricf():
    p = tax.payroll(400_000, 0, 0, 30_000, "abidjan", 2)
    assert p["taxable"] == 400_000
    assert p["its"] == max(0, p["its_gross"] - 11_000)
    assert p["cnps_employee"] == round(400_000 * 0.063)
    over = tax.payroll(400_000, 0, 0, 50_000, "bouake", 1)
    assert over["taxable"] == 400_000 + 26_000


def test_cnps_ceiling():
    assert tax.payroll(10_000_000, 0, 0, 0, "abidjan", 1)["cnps_employee"] == round(3_375_000 * 0.063)


def test_new_building_exempt_five_years():
    r = tax.property_tax("bati", "abidjan_centre", 100, 1000, 1.0, 2024, True, 0, today=date(2026, 1, 1))
    assert r["lines"][1][1] == 0 and r["total"] == 10_000
    old = tax.property_tax("bati", "abidjan_centre", 100, 1000, 1.0, 2010, False, 0, today=date(2026, 1, 1))
    assert old["total"] == 15_000 + 20_000


def test_land():
    assert tax.property_tax("non_bati", "province", 20_000, 0, 1, None, True, 1_000_000)["total"] == 60_000


def test_deadlines_roll_over_year():
    assert tax.deadlines(date(2026, 12, 20))[0][1] == "2027-02-15"
    assert tax.deadlines(date(2026, 12, 10))[0][1] == "2027-01-15"
