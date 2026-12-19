// Calcul fiscal dans le navigateur (essai sans compte). Miroir de backend/app/tax.py : `make parity` vérifie qu'ils concordent.
// Règles de skill.md, montants entiers en FCFA.
const Tax = (() => {
  const REGIMES = {
    TCE: { label: 'Taxe communale de l’entreprenant', max: 5e6 },
    TEE: { label: 'Taxe d’État de l’entreprenant', max: 5e7 },
    RME: { label: 'Régime micro-entreprise', max: 2e8 },
    RSI: { label: 'Réel simplifié', max: 5e8 },
    RNI: { label: 'Réel normal', max: Infinity },
  };
  const ACTIVITIES = {
    TCE: [['negoce', 'Négoce', 0.02], ['services', 'Services', 0.025]],
    TEE: [['commerce', 'Commerce', 0.04], ['general', 'Général', 0.05]],
    RME: [['general', 'Général', 0.07], ['CGA', 'Adhérent CGA', 0.05]],
  };
  const r = Math.round;
  const regimeOf = (ca) => Object.keys(REGIMES).find((k) => ca <= REGIMES[k].max);

  function company(ca, activity, profit, isRate) {
    const regime = regimeOf(ca);
    const lines = [];
    let total;
    if (regime === 'RSI' || regime === 'RNI') {
      const is = r(profit * isRate);
      const imf = r(Math.max(0.005 * ca, 3e6));
      const kept = is < imf ? imf : is;
      total = Math.max(kept, 1e7);
      lines.push(['Impôt sur les bénéfices (IS)', is], ['Impôt minimum forfaitaire (IMF)', imf], ['Retenu : le plus élevé des deux', kept]);
      if (kept < 1e7) lines.push(['Relevé au minimum de perception', 1e7]);
    } else {
      const list = ACTIVITIES[regime];
      const [, , rate] = list.find((a) => a[0] === activity) ?? list[0];
      total = r(ca * rate);
      lines.push([`${(rate * 100).toLocaleString('fr-FR')} % du chiffre d’affaires TTC`, total]);
    }
    return { regime, lines, total };
  }

  const vat = (collected, deductible) => ({ toPay: Math.max(collected - deductible, 0), credit: Math.max(deductible - collected, 0) });

  const BRACKETS = [[75e3, 0], [24e4, 0.16], [8e5, 0.21], [24e5, 0.24], [8e6, 0.28], [Infinity, 0.32]];
  const RICF = { 1: 0, 1.5: 5500, 2: 11000, 2.5: 16500, 3: 22000, 3.5: 27500, 4: 33000, 4.5: 38500, 5: 44000 };
  const TRANSPORT = { abidjan: 3e4, bouake: 24e3, autres: 2e4 };
  function progressive(base) {
    let prev = 0, tax = 0;
    for (const [top, rate] of BRACKETS) { if (base > prev) tax += (Math.min(base, top) - prev) * rate; prev = top; }
    return r(tax);
  }
  function payroll(gross, bonus, benefit, transport, city, parts) {
    const taxable = gross + bonus + benefit + (transport - Math.min(transport, TRANSPORT[city]));
    const itsGross = progressive(taxable);
    const its = Math.max(0, itsGross - RICF[parts]);
    const base = Math.min(gross + bonus, 3375000);
    const cnpsEmployer = r(base * 0.077), cnpsEmployee = r(base * 0.063);
    const cmuEmployer = r(gross * 0.015), cmuEmployee = r(gross * 0.005);
    return { taxable, itsGross, ricf: RICF[parts], its, cnpsEmployee, cnpsEmployer, cmuEmployee, cmuEmployer,
      net: gross + bonus + transport - its - cnpsEmployee - cmuEmployee, employerCost: gross + bonus + transport + cnpsEmployer + cmuEmployer };
  }

  const BUILT = { abidjan_ext: 0.125, abidjan_centre: 0.15, province: 0.1 };
  const LAND = { abidjan: 0.05, province: 0.03 };
  function property({ kind, zone, area, locationRate, buildCoef, yearBuilt, occupied, landValue, year }) {
    if (kind === 'bati') {
      const vlc = r(area * locationRate * buildCoef);
      const exempt = yearBuilt != null && year - yearBuilt < 5;
      const land = exempt ? 0 : r(vlc * BUILT[zone]);
      const waste = r(vlc * (occupied ? 0.1 : 0.2));
      return { lines: [['Valeur locative cadastrale (VLC)', vlc], [exempt ? 'Foncier bâti, exonéré 5 ans' : 'Foncier bâti', land], ['Taxe d’ordures ménagères', waste]], total: land + waste };
    }
    const revenue = r((area / 1e4) * landValue);
    const tax = r(revenue * LAND[zone]);
    return { lines: [['Revenu cadastral', revenue], ['Foncier non bâti', tax]], total: tax };
  }

  function deadlines(today = new Date()) {
    const monthly = new Date(today.getFullYear(), today.getMonth() + (today.getDate() > 15 ? 2 : 1), 15);
    let annual = new Date(today.getFullYear(), 4, 30);
    if (annual < new Date(today.getFullYear(), today.getMonth(), today.getDate())) annual = new Date(today.getFullYear() + 1, 4, 30);
    return [['TVA, ITS, CNPS et taxe du régime', monthly], ['Déclaration annuelle et bilan (30 juin si audit)', annual]];
  }

  // La déclaration d'un mois (miroir de tax.monthly).
  function monthly({ regime, activity, turnover, vatCollected, vatDeductible, vatCredit, employees }) {
    const dgi = [];
    let creditForward = 0;
    if (ACTIVITIES[regime]) {
      const [, , rate] = ACTIVITIES[regime].find((a) => a[0] === activity) ?? ACTIVITIES[regime][0];
      dgi.push([`Taxe du régime ${regime} (${(rate * 100).toLocaleString('fr-FR')} % du chiffre d’affaires du mois)`, r(turnover * rate)]);
    } else {
      const balance = vatCollected - vatDeductible - vatCredit;
      dgi.push(['TVA à payer', Math.max(balance, 0)]);
      creditForward = Math.max(-balance, 0);
    }
    const slips = employees.map((e) => payroll(e.gross, e.bonus, e.benefit, e.transport, e.city, e.parts));
    const sum = (key) => slips.reduce((a, s) => a + s[key], 0);
    let social = [];
    if (slips.length) {
      dgi.push(['ITS retenu sur les salaires', sum('its')]);
      social = [['CNPS, part salariale', sum('cnpsEmployee')], ['CNPS, part patronale', sum('cnpsEmployer')], ['CMU, part salariale', sum('cmuEmployee')], ['CMU, part patronale', sum('cmuEmployer')]];
    }
    const totalDgi = dgi.reduce((a, l) => a + l[1], 0), totalSocial = social.reduce((a, l) => a + l[1], 0);
    return { dgi, social, totalDgi, totalSocial, total: totalDgi + totalSocial, creditForward, netSalaries: sum('net') };
  }

  // Recettes, achats, dépenses (miroir de tax.books). Montants TTC.
  function books(entries) {
    const out = { sales: 0, purchases: 0, expenses: 0, vatCollected: 0, vatDeductible: 0 };
    const byRate = {};
    for (const e of entries) {
      if (e.cancelled) continue;
      const vat = r((e.amount * e.vatRate) / (100 + e.vatRate));
      out[{ sale: 'sales', purchase: 'purchases', expense: 'expenses' }[e.kind]] += e.amount;
      out[e.kind === 'sale' ? 'vatCollected' : 'vatDeductible'] += vat;
      if (e.kind === 'sale' && e.vatRate) {
        byRate[e.vatRate] ??= { rate: e.vatRate, base: 0, vat: 0 };
        byRate[e.vatRate].base += e.amount - vat;
        byRate[e.vatRate].vat += vat;
      }
    }
    out.balance = out.sales - out.purchases - out.expenses;
    out.vatByRate = Object.values(byRate).sort((a, b) => b.rate - a.rate);
    return out;
  }

  return { books, monthly, REGIMES, ACTIVITIES, regimeOf, company, vat, progressive, payroll, property, deadlines };
})();
if (typeof module !== 'undefined') module.exports = Tax;
