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
  payroll: { current: 0, people: [{ name: 'Employé 1', gross: 450000, bonus: 0, benefit: 0, transport: 30000, city: 'abidjan', parts: '2' }] },
  vat: { collected: 1800000, deductible: 650000 },
  property: { current: 0, items: [{ name: 'Bien 1', kind: 'bati', zone: 'abidjan_centre', area: 120, locationRate: 2500, buildCoef: 1, yearBuilt: 2015, occupied: true, landValue: 5000000 }] },
  deadlines: {},
};
const edited = new Set();
let tab = 'company';

const TABS = [['company', 'Entreprise'], ['payroll', 'Salaire'], ['vat', 'TVA'], ['property', 'Foncier'], ['deadlines', 'Échéances']];

// --- Champs ----------------------------------------------------------------
// Les champs modifient l'employé ou le bien choisi, sinon l'onglet lui-même.
const target = () => (tab === 'payroll' ? state.payroll.people[state.payroll.current] : tab === 'property' ? state.property.items[state.property.current] : state[tab]);
const slip = (e) => Tax.payroll(e.gross ?? 0, e.bonus ?? 0, e.benefit ?? 0, e.transport ?? 0, e.city, Number(e.parts));
function changed() { edited.add(tab); update(); }

function money(key, label, { big = false, unit = 'FCFA' } = {}) {
  const s = target();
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
  const s = target();
  const input = el('input', { name: key, inputmode: 'decimal', autocomplete: 'off', maxlength: 10, value: s[key] ?? '' });
  input.addEventListener('input', () => {
    const v = input.value.trim().replace(',', '.');
    s[key] = v === '' ? null : /^\d+(\.\d+)?$/.test(v) ? Math.min(Number(v), 1e9) : NaN;
    changed();
  });
  return el('label', { class: 'field' }, label, unit ? el('span', { class: 'affix' }, input, el('span', {}, unit)) : input);
}
function choice(key, label, options, rebuild = false) {
  const s = target();
  const sel = el('select', { name: key }, ...options.map(([v, l]) => el('option', { value: v, selected: String(s[key]) === v }, l)));
  sel.addEventListener('change', () => { s[key] = sel.value; if (rebuild) buildForm(); changed(); });
  return el('label', { class: 'field' }, label, sel);
}
function toggle(key, label) {
  const s = target();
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

// --- Salaire : plusieurs employés --------------------------------------------
function payrollFields() {
  const p = state.payroll;
  const person = p.people[p.current];
  const select = (i) => { p.current = i; buildForm(); update(); };
  const list = el('ul', { class: 'staff', id: 'staff', 'aria-label': 'Employés' }, ...p.people.map((e, i) => {
    const b = el('button', { type: 'button', 'aria-pressed': String(i === p.current) }, el('span', {}, e.name || `Employé ${i + 1}`), el('strong', {}, ''));
    b.addEventListener('click', () => select(i));
    return el('li', {}, b);
  }));
  const add = el('button', { type: 'button', class: 'chip' }, '+ Ajouter un employé');
  add.addEventListener('click', () => {
    if (p.people.length >= 100) return;
    p.people.push({ name: `Employé ${p.people.length + 1}`, gross: null, bonus: 0, benefit: 0, transport: 0, city: person.city, parts: '1' });
    edited.add('payroll');
    select(p.people.length - 1);
    $('calc-form').elements.gross.focus();
  });
  const name = el('input', { name: 'person', maxlength: 80, autocomplete: 'off', value: person.name });
  name.addEventListener('input', () => { person.name = name.value; changed(); });
  const remove = el('button', { type: 'button', class: 'link danger' }, 'Retirer cet employé');
  remove.addEventListener('click', () => { p.people.splice(p.current, 1); edited.add('payroll'); select(Math.max(0, p.current - 1)); });
  const send = el('button', { type: 'button', class: 'primary' }, 'Utiliser dans ma déclaration du mois');
  send.addEventListener('click', () => document.dispatchEvent(new CustomEvent('dani:staff', {
    detail: p.people.filter((e) => e.gross).map((e, i) => ({ ...e, name: e.name.trim() || `Employé ${i + 1}`, bonus: e.bonus ?? 0, benefit: e.benefit ?? 0, transport: e.transport ?? 0 })),
  })));
  return [list, el('div', { class: 'chips' }, add), el('label', { class: 'field' }, 'Nom', name),
    money('gross', 'Salaire brut mensuel', { big: true }), row(money('bonus', 'Primes'), money('benefit', 'Avantages en nature')),
    row(money('transport', 'Indemnité de transport'), choice('city', 'Ville', [['abidjan', 'Abidjan'], ['bouake', 'Bouaké'], ['autres', 'Autre ville']])),
    choice('parts', 'Parts de quotient familial', ['1', '1.5', '2', '2.5', '3', '3.5', '4', '4.5', '5'].map((v) => [v, v.replace('.', ',')])),
    ...(p.people.length > 1 ? [remove] : []), send];
}

// --- Foncier : plusieurs biens ------------------------------------------------
const assess = (b) => Tax.property({ ...b, year: new Date().getFullYear() });
const needed = (b) => (b.kind === 'bati' ? [b.area, b.locationRate, b.buildCoef] : [b.area, b.landValue]);
const complete = (b) => needed(b).every((v) => v != null && !Number.isNaN(v)) && !Number.isNaN(b.yearBuilt);
function propertyFields() {
  const p = state.property;
  const item = p.items[p.current];
  const select = (i) => { p.current = i; buildForm(); update(); };
  const list = el('ul', { class: 'staff', id: 'goods', 'aria-label': 'Vos biens' }, ...p.items.map((b, i) => {
    const btn = el('button', { type: 'button', 'aria-pressed': String(i === p.current) }, el('span', {}, b.name || `Bien ${i + 1}`), el('strong', {}, ''));
    btn.addEventListener('click', () => select(i));
    return el('li', {}, btn);
  }));
  const add = el('button', { type: 'button', class: 'chip' }, '+ Ajouter un bien');
  add.addEventListener('click', () => {
    if (p.items.length >= 100) return;
    p.items.push({ name: `Bien ${p.items.length + 1}`, kind: item.kind, zone: item.zone, area: null, locationRate: item.locationRate, buildCoef: 1, yearBuilt: null, occupied: false, landValue: item.landValue });
    edited.add('property');
    select(p.items.length - 1);
    $('calc-form').elements.area.focus();
  });
  const name = el('input', { name: 'good', maxlength: 80, autocomplete: 'off', value: item.name, placeholder: 'Villa Cocody, terrain Bingerville…' });
  name.addEventListener('input', () => { item.name = name.value; changed(); });
  const remove = el('button', { type: 'button', class: 'link danger' }, 'Retirer ce bien');
  remove.addEventListener('click', () => { p.items.splice(p.current, 1); edited.add('property'); select(Math.max(0, p.current - 1)); });
  const built = item.kind === 'bati';
  const zones = built
    ? [['abidjan_centre', 'Abidjan centre (Cocody, Plateau)'], ['abidjan_ext', 'Abidjan périphérie (Yopougon, Abobo)'], ['province', 'Province']]
    : [['abidjan', 'Abidjan'], ['province', 'Province']];
  if (!zones.some((z) => z[0] === item.zone)) item.zone = zones[0][0];
  const fields = built
    ? [row(plain('area', 'Surface', 'm²'), money('locationRate', 'Valeur locative par m²')), row(plain('buildCoef', 'Coefficient de construction'), plain('yearBuilt', 'Année d’achèvement')),
      toggle('occupied', 'Occupé par son propriétaire'), hint('Neuf : exonéré de foncier bâti 5 ans. Les taux réels dépendent de la commune.')]
    : [plain('area', 'Surface', 'm²'), money('landValue', 'Valeur foncière par hectare')];
  return [list, el('div', { class: 'chips' }, add), el('label', { class: 'field' }, 'Nom du bien', name),
    row(choice('kind', 'Nature du bien', [['bati', 'Bâti'], ['non_bati', 'Terrain nu']], true), choice('zone', 'Zone', zones)), ...fields, ...(p.items.length > 1 ? [remove] : [])];
}

// --- TVA : reprendre les ventes et achats des comptes --------------------------
function vatFields() {
  const month = el('input', { type: 'month', name: 'vatMonth', value: state.vat.month ?? new Date().toISOString().slice(0, 7) });
  const use = el('button', { type: 'button', class: 'primary' }, 'Utiliser mes ventes du mois');
  const note = el('p', { class: 'hint', role: 'status' }, state.vat.message ?? '');
  month.addEventListener('change', () => { state.vat.month = month.value; });
  use.addEventListener('click', async () => {
    const p = month.value;
    try {
      const t = await Books.totals(p);
      if (!t.count) state.vat.message = 'Aucune écriture pour ce mois. Ajoutez vos ventes dans « Mes comptes ».';
      else {
        Object.assign(state.vat, { month: p, collected: t.vatCollected, deductible: t.vatDeductible, message: `${t.lines.length} vente(s) avec TVA reprises de vos comptes.`,
          trace: { month: p, lines: t.lines, collected: t.vatCollected } });
        edited.add('vat');
      }
    } catch { state.vat.message = 'Impossible de lire vos comptes pour le moment.'; }
    buildForm();
    update();
  });
  return [el('label', { class: 'field' }, 'Mois', month), use, note];
}
// Les ventes derrière le montant affiché, et ce qu'elles n'expliquent pas.
function vatProof() {
  const { trace, collected } = state.vat;
  if (!trace) return [];
  const gap = (collected ?? 0) - trace.collected;
  return [...(gap ? [['Écart non justifié par vos ventes', gap]] : []),
    ...trace.lines.map((l) => [[l.number ? `N° ${l.number}` : 'Non enregistrée', `${l.day.slice(8)}/${l.day.slice(5, 7)}`, l.reference, l.party, l.label].filter(Boolean).join(', '), l.vat])];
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
    form.append(...payrollFields());
  } else if (tab === 'vat') {
    form.append(money('collected', 'TVA collectée sur vos ventes', { big: true }), money('deductible', 'TVA déductible sur vos achats', { big: true }),
      hint('Taux : 18 % normal, 12 % produits transformés localement, 9 % réduit.'), ...vatFields());
  } else if (tab === 'property') {
    form.append(...propertyFields());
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
    const paid = s.people.filter((e) => e.gross).map((e) => ({ e, p: slip(e) }));
    if (!paid.length) return { empty: 'Saisissez le salaire brut.' };
    if (s.people.length === 1) {
      const { p } = paid[0];
      return { label: 'Net à payer au salarié', total: p.net, sub: `Coût total employeur : ${xof(p.employerCost)}`,
        lines: [['Base imposable', p.taxable], ['ITS avant réduction', p.itsGross], ['Réduction charges de famille', -p.ricf], ['ITS retenu', p.its], ['CNPS salarié', p.cnpsEmployee], ['CMU salarié', p.cmuEmployee], ['Charges patronales', p.cnpsEmployer + p.cmuEmployer]] };
    }
    const sum = (f) => paid.reduce((a, x) => a + f(x.p), 0);
    return { label: `Net à payer, ${paid.length} employé${paid.length > 1 ? 's' : ''}`, total: sum((p) => p.net), sub: `Coût total employeur : ${xof(sum((p) => p.employerCost))}`,
      lines: [['ITS à reverser', sum((p) => p.its)], ['CNPS (salariale et patronale)', sum((p) => p.cnpsEmployee + p.cnpsEmployer)], ['CMU (salariale et patronale)', sum((p) => p.cmuEmployee + p.cmuEmployer)],
        ...paid.map(({ e, p }) => [`Net ${e.name || 'sans nom'}`, p.net])] };
  }
  if (tab === 'vat') {
    const v = Tax.vat(s.collected ?? 0, s.deductible ?? 0);
    return { label: v.credit ? 'Crédit de TVA' : 'TVA à payer', total: v.credit || v.toPay, sub: 'Déclaration le 15 du mois suivant',
      lines: [['TVA collectée', s.collected ?? 0], ['TVA déductible', 0 - (s.deductible ?? 0)], ...vatProof()] };
  }
  if (tab === 'property') {
    if (s.items.some((b) => needed(b).some(Number.isNaN) || Number.isNaN(b.yearBuilt))) return { error: 'Utilisez uniquement des chiffres.' };
    const done = s.items.filter(complete).map((b) => ({ b, r: assess(b) }));
    if (!done.length) return { empty: 'Complétez la surface et les valeurs.' };
    if (s.items.length === 1) return { label: 'Impôt foncier annuel', total: done[0].r.total, sub: 'Payable avant le 31 mars', lines: done[0].r.lines };
    return { label: `Impôt foncier annuel, ${done.length} bien${done.length > 1 ? 's' : ''}`, total: done.reduce((a, x) => a + x.r.total, 0),
      sub: done.length < s.items.length ? 'Certains biens sont encore à remplir.' : 'Payable avant le 31 mars',
      lines: done.map(({ b, r }) => [b.name || 'Bien sans nom', r.total]) };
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
  if (tab === 'payroll') {
    // met à jour la liste sans reconstruire le formulaire (le curseur reste en place)
    [...$('staff').querySelectorAll('button')].forEach((b, i) => {
      const e = state.payroll.people[i];
      b.firstChild.textContent = e.name || `Employé ${i + 1}`;
      b.lastChild.textContent = e.gross ? xof(slip(e).net) : 'à remplir';
    });
  }
  if (tab === 'property') {
    [...$('goods').querySelectorAll('button')].forEach((btn, i) => {
      const b = state.property.items[i];
      btn.firstChild.textContent = b.name || `Bien ${i + 1}`;
      btn.lastChild.textContent = complete(b) ? xof(assess(b).total) : 'à remplir';
    });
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

for (const event of ['dani:logout', 'dani:erased']) document.addEventListener(event, () => { delete state.vat.trace; delete state.vat.message; });
open_('company');
