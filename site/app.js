// Calculateur de dani. Le calcul est local (calc.js) : ce fichier n'appelle jamais le serveur (le compte est dans account.js).
// Sécurité : aucun innerHTML, rien dans localStorage.
const MAX = 1e13;
const $ = (id) => document.getElementById(id);
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (v === true) n.setAttribute(k, '');
    else if (v !== false && v != null) n.setAttribute(k, String(v));
  }
  n.append(...kids);
  return n;
}
const nf = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
const num = (n) => nf.format(n).replace(/[\u202f\u00a0]/g, ' ');
const xof = (n) => `${num(n)} FCFA`;
const day = (d) => d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const short = (n) => (n >= 1e9 ? `${num(n / 1e9)} Md` : `${num(n / 1e6)} M`);

// Valeurs d'exemple : un résultat est visible dès l'arrivée.
const state = {
  company: { ca: 45000000, activity: 'general', profit: 8000000, isRate: '0.25' },
  payroll: { gross: 450000, bonus: 0, benefit: 0, transport: 30000, city: 'abidjan', parts: '2' },
  vat: { collected: 1800000, deductible: 650000 },
  property: { kind: 'bati', zone: 'abidjan_centre', area: 120, locationRate: 2500, buildCoef: 1, yearBuilt: 2015, occupied: true, landValue: 5000000 },
  deadlines: {},
};
const edited = new Set();
let tab = 'company';

const TABS = [['company', 'Entreprise'], ['payroll', 'Salaire'], ['vat', 'TVA'], ['property', 'Foncier'], ['deadlines', 'Échéances']];

// --- Champs ----------------------------------------------------------------
function changed() { edited.add(tab); update(); }

function money(key, label, { big = false, unit = 'FCFA' } = {}) {
  const s = state[tab];
  const input = el('input', { name: key, inputmode: 'numeric', autocomplete: 'off', maxlength: 22, value: s[key] == null ? '' : num(s[key]) });
  input.addEventListener('input', () => {
    // groupe les milliers pendant la saisie sans déplacer le curseur
    const before = input.value.slice(0, input.selectionStart).replace(/\D/g, '').length;
    const digits = input.value.replace(/\D/g, '').slice(0, 14);
    s[key] = digits === '' ? null : Math.min(Number(digits), MAX);
    input.value = digits === '' ? '' : num(s[key]);
    let pos = 0, seen = 0;
    while (pos < input.value.length && seen < before) { if (/\d/.test(input.value[pos])) seen++; pos++; }
    input.setSelectionRange(pos, pos);
    changed();
  });
  return el('label', { class: big ? 'field big' : 'field' }, label, el('span', { class: 'affix' }, input, el('span', {}, unit)));
}
function plain(key, label, unit) {
  const s = state[tab];
  const input = el('input', { name: key, inputmode: 'decimal', autocomplete: 'off', maxlength: 10, value: s[key] ?? '' });
  input.addEventListener('input', () => {
    const v = input.value.trim().replace(',', '.');
    s[key] = v === '' ? null : /^\d+(\.\d+)?$/.test(v) ? Math.min(Number(v), 1e9) : NaN;
    changed();
  });
  return el('label', { class: 'field' }, label, unit ? el('span', { class: 'affix' }, input, el('span', {}, unit)) : input);
}
function choice(key, label, options, rebuild = false) {
  const s = state[tab];
  const sel = el('select', { name: key }, ...options.map(([v, l]) => el('option', { value: v, selected: String(s[key]) === v }, l)));
  sel.addEventListener('change', () => { s[key] = sel.value; if (rebuild) buildForm(); changed(); });
  return el('label', { class: 'field' }, label, sel);
}
function toggle(key, label) {
  const s = state[tab];
  const box = el('input', { type: 'checkbox', name: key, checked: s[key] });
  box.addEventListener('change', () => { s[key] = box.checked; changed(); });
  return el('label', { class: 'check' }, box, label);
}
const row = (...k) => el('div', { class: 'row' }, ...k);
const hint = (t) => el('p', { class: 'hint' }, t);

// --- Entreprise : échelle des régimes et activités --------------------------
function ruler() {
  let low = 0;
  return el('ol', { class: 'ruler', id: 'ruler', 'aria-label': 'Régime selon le chiffre d’affaires' },
    ...Object.entries(Tax.REGIMES).map(([code, r]) => {
      const range = r.max === Infinity ? `> ${short(low)}` : `≤ ${short(r.max)}`;
      low = r.max;
      return el('li', { 'data-code': code }, el('strong', {}, code), el('span', {}, range));
    }));
}
function companyExtras(box) {
  const regime = Tax.regimeOf(state.company.ca ?? 0);
  if (box.dataset.regime === regime) return;
  box.dataset.regime = regime;
  const list = Tax.ACTIVITIES[regime];
  if (list) {
    if (!list.some((a) => a[0] === state.company.activity)) state.company.activity = list[0][0];
    box.replaceChildren(choice('activity', 'Votre activité', list.map(([v, l, rate]) => [v, `${l} (${(rate * 100).toLocaleString('fr-FR')} %)`])));
  } else {
    box.replaceChildren(row(money('profit', 'Bénéfice net comptable'), choice('isRate', 'Taux d’IS', [['0.25', '25 %'], ['0.3', '30 %']])));
  }
}

function buildForm() {
  const form = $('calc-form');
  form.replaceChildren();
  form.setAttribute('aria-labelledby', `tab-${tab}`);
  if (tab === 'company') {
    const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Essayer avec un montant' },
      ...[4e6, 45e6, 150e6, 380e6, 9e8].map((v) => {
        const b = el('button', { type: 'button', class: 'chip' }, short(v));
        b.addEventListener('click', () => { state.company.ca = v; buildForm(); changed(); });
        return b;
      }));
    form.append(money('ca', 'Chiffre d’affaires annuel TTC', { big: true }), chips, ruler(), el('div', { id: 'extras' }));
  } else if (tab === 'payroll') {
    form.append(money('gross', 'Salaire brut mensuel', { big: true }), row(money('bonus', 'Primes'), money('benefit', 'Avantages en nature')),
      row(money('transport', 'Indemnité de transport'), choice('city', 'Ville', [['abidjan', 'Abidjan'], ['bouake', 'Bouaké'], ['autres', 'Autre ville']])),
      choice('parts', 'Parts de quotient familial', ['1', '1.5', '2', '2.5', '3', '3.5', '4', '4.5', '5'].map((v) => [v, v.replace('.', ',')])));
  } else if (tab === 'vat') {
    form.append(money('collected', 'TVA collectée sur vos ventes', { big: true }), money('deductible', 'TVA déductible sur vos achats', { big: true }),
      hint('Taux : 18 % normal, 12 % produits transformés localement, 9 % réduit.'));
  } else if (tab === 'property') {
    const built = state.property.kind === 'bati';
    const zones = built
      ? [['abidjan_centre', 'Abidjan centre (Cocody, Plateau)'], ['abidjan_ext', 'Abidjan périphérie (Yopougon, Abobo)'], ['province', 'Province']]
      : [['abidjan', 'Abidjan'], ['province', 'Province']];
    if (!zones.some((z) => z[0] === state.property.zone)) state.property.zone = zones[0][0];
    form.append(row(choice('kind', 'Nature du bien', [['bati', 'Bâti'], ['non_bati', 'Terrain nu']], true), choice('zone', 'Zone', zones)));
    if (built) form.append(row(plain('area', 'Surface', 'm²'), money('locationRate', 'Valeur locative par m²')),
      row(plain('buildCoef', 'Coefficient de construction'), plain('yearBuilt', 'Année d’achèvement')), toggle('occupied', 'Occupé par son propriétaire'),
      hint('Neuf : exonéré de foncier bâti 5 ans. Les taux réels dépendent de la commune.'));
    else form.append(plain('area', 'Surface', 'm²'), money('landValue', 'Valeur foncière par hectare'));
  } else {
    form.append(el('h3', {}, 'Vos prochaines dates'), hint('Calculées à partir d’aujourd’hui. Mettez-les dans votre agenda : un retard coûte des pénalités.'));
  }
}

// --- Résultat ---------------------------------------------------------------
function compute() {
  const s = state[tab];
  if (tab === 'company') {
    if (!s.ca) return { empty: 'Saisissez votre chiffre d’affaires.' };
    const r = Tax.company(s.ca, s.activity, s.profit ?? 0, Number(s.isRate));
    return { label: 'Impôt annuel estimé', total: r.total, sub: `Soit environ ${xof(r.total / 12)} par mois`,
      lines: [['Régime', `${r.regime} — ${Tax.REGIMES[r.regime].label}`], ...r.lines] };
  }
  if (tab === 'payroll') {
    if (!s.gross) return { empty: 'Saisissez le salaire brut.' };
    const p = Tax.payroll(s.gross, s.bonus ?? 0, s.benefit ?? 0, s.transport ?? 0, s.city, Number(s.parts));
    return { label: 'Net à payer au salarié', total: p.net, sub: `Coût total employeur : ${xof(p.employerCost)}`,
      lines: [['Base imposable', p.taxable], ['ITS avant réduction', p.itsGross], ['Réduction charges de famille', -p.ricf], ['ITS retenu', p.its], ['CNPS salarié', p.cnpsEmployee], ['CMU salarié', p.cmuEmployee], ['Charges patronales', p.cnpsEmployer + p.cmuEmployer]] };
  }
  if (tab === 'vat') {
    const v = Tax.vat(s.collected ?? 0, s.deductible ?? 0);
    return { label: v.credit ? 'Crédit de TVA' : 'TVA à payer', total: v.credit || v.toPay, sub: 'Déclaration le 15 du mois suivant',
      lines: [['TVA collectée', s.collected ?? 0], ['TVA déductible', -(s.deductible ?? 0)]] };
  }
  if (tab === 'property') {
    const used = s.kind === 'bati' ? [s.area, s.locationRate, s.buildCoef] : [s.area, s.landValue];
    if ([s.area, s.buildCoef, s.yearBuilt].some(Number.isNaN)) return { error: 'Utilisez uniquement des chiffres.' };
    if (used.some((v) => v == null)) return { empty: 'Complétez la surface et les valeurs.' };
    const r = Tax.property({ ...s, year: new Date().getFullYear() });
    return { label: 'Impôt foncier annuel', total: r.total, sub: 'Payable avant le 31 mars', lines: r.lines };
  }
  const d = Tax.deadlines();
  return { label: 'Prochaine échéance', text: day(d[0][1]), sub: d[0][0], lines: d.map(([n, date]) => [n, day(date)]) };
}

function update() {
  if (tab === 'company') {
    companyExtras($('extras'));
    const regime = state.company.ca ? Tax.regimeOf(state.company.ca) : null;
    for (const li of $('ruler').children) {
      const on = li.dataset.code === regime;
      li.classList.toggle('on', on);
      if (on) li.setAttribute('aria-current', 'true'); else li.removeAttribute('aria-current');
    }
  }
  const r = compute();
  const amount = r.total !== undefined ? xof(r.total) : r.text ?? '';
  $('calc-error').hidden = !r.error;
  $('calc-error').textContent = r.error ?? '';
  $('badge').hidden = edited.has(tab) || tab === 'deadlines';
  $('total-label').textContent = r.label ?? '';
  $('total-amount').textContent = amount;
  $('sub').textContent = r.empty ?? r.sub ?? '';
  $('lines').replaceChildren(...(r.lines ?? []).map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, typeof v === 'number' ? xof(v) : v))));
  $('peek-label').textContent = r.label ?? 'Avis de calcul';
  $('peek-amount').textContent = amount || '—';
}

// --- Onglets ----------------------------------------------------------------
function open_(id, focus = false) {
  tab = id;
  $('tabs').replaceChildren(...TABS.map(([key, label], i) => {
    const b = el('button', { type: 'button', role: 'tab', id: `tab-${key}`, 'aria-selected': String(key === tab), tabindex: key === tab ? 0 : -1 }, label);
    b.addEventListener('click', () => open_(key));
    b.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (step) { e.preventDefault(); open_(TABS[(i + step + TABS.length) % TABS.length][0], true); }
    });
    return b;
  }));
  if (focus) $(`tab-${tab}`).focus();
  buildForm();
  update();
}
$('calc-form').addEventListener('submit', (e) => e.preventDefault());
$('print').addEventListener('click', () => window.print());
// Sur mobile, le total reste visible tant que l'avis est hors de l'écran.
new IntersectionObserver(([e]) => $('peek').classList.toggle('gone', e.isIntersecting || $('calculator').hidden)).observe($('total'));

open_('company');
