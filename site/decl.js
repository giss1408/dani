// Déclaration mensuelle guidée. Tout se calcule sur l'appareil (calc.js) ; le serveur n'est appelé que pour enregistrer ou reprendre.
// Aucun innerHTML, rien dans localStorage.
(() => {
  const STEPS = ['Entreprise', 'Ventes', 'Salaires', 'Récapitulatif'];
  const newPerson = () => ({ name: '', gross: 0, bonus: 0, benefit: 0, transport: 0, city: 'abidjan', parts: '1' });
  // Le mois dont l'échéance (le 15 du mois suivant) n'est pas encore passée : le mois dernier jusqu'au 15, puis le mois en cours.
  const openMonth = () => { const d = new Date(); if (d.getDate() <= 15) d.setMonth(d.getMonth() - 1, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  const blank = () => ({
    company: { name: '', ncc: '', rccm: '', naf: '', annual: 0, regime: '', activity: '' },
    month: { period: openMonth(), turnover: 0, collected: 0, deductible: 0, credit: 0, filed: false },
    employees: [],
  });
  let data = blank();
  let step = 0;
  let history = [];
  let message = '';
  let dirty = false;
  let trace = null; // les ventes des comptes pour le mois déclaré
  async function refreshTrace() {
    const p = data.month.period;
    try { trace = { period: p, ...(await Books.totals(p)) }; } catch { trace = null; }
    summary();
  }

  const regime = () => data.company.regime || Tax.regimeOf(data.company.annual);
  const flat = () => Boolean(Tax.ACTIVITIES[regime()]);
  function activity() {
    const list = Tax.ACTIVITIES[regime()];
    if (!list) return null;
    return list.some((a) => a[0] === data.company.activity) ? data.company.activity : list[0][0];
  }
  const people = () => data.employees.map((e) => ({ ...e, parts: Number(e.parts) }));
  const result = () => Tax.monthly({ regime: regime(), activity: activity(), turnover: data.month.turnover, vatCollected: data.month.collected, vatDeductible: data.month.deductible, vatCredit: data.month.credit, employees: people() });
  const monthName = (p) => new Date(`${p}-01T00:00:00`).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
  const dueDate = (p) => { const [y, m] = p.split('-').map(Number); return day(new Date(y, m, 15)); };

  // --- Champs liés à un objet ------------------------------------------------
  function touched() { dirty = true; message = ''; summary(); }
  function text(obj, key, label, attrs = {}) {
    const input = el('input', { autocomplete: 'off', maxlength: 80, value: obj[key], ...attrs });
    input.addEventListener('input', () => { obj[key] = input.value; touched(); });
    return el('label', { class: 'field' }, label, input);
  }
  function amount(obj, key, label) {
    const input = el('input', { inputmode: 'numeric', autocomplete: 'off', maxlength: 18, value: obj[key] ? num(obj[key]) : '', placeholder: '0' });
    input.addEventListener('input', () => {
      const digits = input.value.replace(/\D/g, '').slice(0, 13);
      obj[key] = Number(digits);
      input.value = digits ? num(obj[key]) : '';
      touched();
    });
    return el('label', { class: 'field' }, label, el('span', { class: 'affix' }, input, el('span', {}, 'FCFA')));
  }
  function pick(obj, key, label, options, redraw = false) {
    const sel = el('select', {}, ...options.map(([v, l]) => el('option', { value: v, selected: String(obj[key]) === v }, l)));
    sel.addEventListener('change', () => { obj[key] = sel.value; touched(); if (redraw) render(); });
    return el('label', { class: 'field' }, label, sel);
  }
  const button = (label, cls, onClick) => { const b = el('button', { type: 'button', class: cls }, label); b.addEventListener('click', onClick); return b; };

  // --- Étapes ----------------------------------------------------------------
  function companyStep() {
    const c = data.company;
    const activities = Tax.ACTIVITIES[regime()];
    const annual = amount(c, 'annual', 'Chiffre d’affaires annuel TTC (estimé)');
    annual.querySelector('input').addEventListener('change', render); // le régime, donc l'activité, peut changer
    return [
      button('Reprendre mon entreprise enregistrée', 'link', () => Account.require(load)),
      text(c, 'name', 'Nom de l’entreprise'),
      row(text(c, 'ncc', 'NCC (7 chiffres et 1 lettre)', { maxlength: 8 }), text(c, 'rccm', 'RCCM (facultatif)')),
      annual,
      row(pick(c, 'regime', 'Régime fiscal', [['', `Automatique : ${Tax.regimeOf(c.annual)}`], ...Object.keys(Tax.REGIMES).map((k) => [k, k])], true),
        activities ? pick(c, 'activity', 'Activité', activities.map(([v, l]) => [v, l])) : text(c, 'naf', 'Code NAF (facultatif)')),
    ];
  }
  function salesStep() {
    const m = data.month;
    const period = text(m, 'period', 'Mois déclaré', { type: 'month' });
    period.querySelector('input').addEventListener('change', () => { carryCredit(); render(); refreshTrace(); });
    const fromBooks = button('Reprendre les montants de mes comptes', 'link', async () => {
      try {
        const t = await Books.totals(m.period);
        if (!t.count) message = 'Aucune écriture dans vos comptes pour ce mois.';
        else {
          Object.assign(m, { turnover: t.sales, collected: t.vatCollected, deductible: t.vatDeductible });
          touched();
          message = '';
        }
      } catch { message = 'Impossible de lire vos comptes pour le moment.'; }
      render();
    });
    if (flat()) return [period, fromBooks, amount(m, 'turnover', 'Ventes encaissées ce mois-là, TTC'), hint(`Au régime ${regime()}, l’impôt du mois porte sur le chiffre d’affaires. Pas de TVA à saisir.`)];
    return [period, fromBooks, amount(m, 'collected', 'TVA collectée sur vos ventes'), amount(m, 'deductible', 'TVA déductible sur vos achats'), amount(m, 'credit', 'Crédit de TVA reporté du mois précédent'),
      hint(`Au régime ${regime()}, l’impôt sur les bénéfices se paie par acomptes, pas dans cette déclaration.`)];
  }
  function salaryStep() {
    const cards = data.employees.map((e, i) => el('div', { class: 'person' },
      text(e, 'name', `Nom du salarié ${i + 1}`),
      row(amount(e, 'gross', 'Salaire brut'), amount(e, 'bonus', 'Primes')),
      row(amount(e, 'transport', 'Indemnité de transport'), amount(e, 'benefit', 'Avantages en nature')),
      row(pick(e, 'city', 'Ville', [['abidjan', 'Abidjan'], ['bouake', 'Bouaké'], ['autres', 'Autre ville']]),
        pick(e, 'parts', 'Parts', ['1', '1.5', '2', '2.5', '3', '3.5', '4', '4.5', '5'].map((v) => [v, v.replace('.', ',')]))),
      button(`Retirer ${e.name || 'ce salarié'}`, 'link danger', () => { data.employees.splice(i, 1); touched(); render(); })));
    return [hint(data.employees.length ? 'Ajustez les montants de ce mois-ci.' : 'Aucun salarié ? Passez à l’étape suivante.'), ...cards,
      button('Ajouter un salarié', 'chip', () => { if (data.employees.length < 100) { data.employees.push(newPerson()); touched(); render(); } })];
  }
  function reviewStep() {
    const filed = el('input', { type: 'checkbox', checked: data.month.filed });
    filed.addEventListener('change', () => { data.month.filed = filed.checked; touched(); });
    const nodes = [
      el('h3', {}, `${data.company.name} — ${monthName(data.month.period)}`),
      hint(`NCC ${data.company.ncc.toUpperCase()}, régime ${regime()}. À déclarer et payer avant le ${dueDate(data.month.period)}.`),
      el('ol', {}, el('li', {}, 'Connectez-vous sur e-impots.gouv.ci et reportez les montants « DGI ».'), el('li', {}, 'Déclarez les cotisations à la CNPS.'), el('li', {}, 'Cochez la case ci-dessous et enregistrez.')),
      el('label', { class: 'check' }, filed, 'J’ai transmis cette déclaration'),
      button('Enregistrer ma déclaration', 'primary', () => Account.require(save)),
      button('Imprimer ou enregistrer en PDF', 'ghost', () => window.print()),
    ];
    if (history.length) nodes.push(el('h3', {}, 'Mes déclarations'), el('ul', { class: 'history' }, ...history.map((h) =>
      el('li', {}, el('span', {}, `${monthName(h.period)}${h.filed ? ' (transmise)' : ''}`), el('strong', {}, xof(h.total))))));
    if (history.length) {
      let armed = false; // deux clics : pas de boîte de dialogue, pas d'effacement par accident
      const wipe = button('Effacer mon entreprise, mes déclarations et mes comptes', 'link danger', () => {
        if (!armed) { armed = true; wipe.textContent = 'Cliquez encore pour tout effacer définitivement'; return; }
        Account.require(erase);
      });
      nodes.push(wipe);
    }
    return nodes;
  }

  // --- Contrôles avant d'avancer ----------------------------------------------
  function problem(at) {
    const c = data.company;
    if (at === 0) {
      if (!c.name.trim()) return 'Saisissez le nom de l’entreprise.';
      if (!/^\d{7}[A-Za-z]$/.test(c.ncc.trim())) return 'NCC : 7 chiffres suivis d’une lettre, par exemple 1234567A.';
      if (!c.annual) return 'Saisissez le chiffre d’affaires annuel : il détermine le régime.';
    }
    if (at === 1 && !/^20\d{2}-(0[1-9]|1[0-2])$/.test(data.month.period)) return 'Choisissez le mois déclaré.';
    if (at === 2 && data.employees.some((e) => !e.name.trim() || !e.gross)) return 'Chaque salarié a besoin d’un nom et d’un salaire brut.';
    return '';
  }
  function go(to) {
    for (let at = 0; at < to; at++) {
      const p = problem(at);
      if (p) { step = at; message = p; return render(); }
    }
    step = to;
    message = '';
    render();
    refreshTrace();
    $('steps').scrollIntoView({ block: 'nearest' });
  }

  function render() {
    $('steps').replaceChildren(...STEPS.map((label, i) => el('li', { class: i < step ? 'done' : '', 'aria-current': i === step ? 'step' : false }, label)));
    const nav = el('div', { class: 'nav' });
    if (step > 0) nav.append(button('Retour', 'ghost', () => go(step - 1)));
    if (step < 3) nav.append(el('button', { type: 'submit', class: 'primary' }, 'Continuer'));
    $('decl-form').replaceChildren(el('h2', {}, STEPS[step]), ...[companyStep, salesStep, salaryStep, reviewStep][step](), el('p', { class: 'error', role: 'alert' }, message), nav);
    summary();
  }

  function summary() {
    if (!data.company.annual) {
      $('decl-label').textContent = 'Total du mois';
      $('decl-total').textContent = '—';
      $('decl-sub').textContent = 'Le total se construit à chaque étape.';
      return $('decl-lines').replaceChildren();
    }
    const r = result();
    $('decl-label').textContent = `Total ${monthName(data.month.period || openMonth())}`;
    $('decl-total').textContent = xof(r.total);
    $('decl-sub').textContent = data.month.period ? `Avant le ${dueDate(data.month.period)}` : '';
    const block = (title, lines, sum) => (lines.length ? [el('h3', {}, `${title} : ${xof(sum)}`), el('dl', {}, ...lines.map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, xof(v)))))] : []);
    const extra = [];
    if (r.creditForward) extra.push(el('p', { class: 'sub' }, `Crédit de TVA à reporter : ${xof(r.creditForward)}`));
    if (data.employees.length) extra.push(el('p', { class: 'sub' }, `Salaires nets à verser : ${xof(r.netSalaries)}`));
    if (!flat()) extra.push(...justification());
    $('decl-lines').replaceChildren(...block('DGI', r.dgi, r.totalDgi), ...block('Cotisations sociales', r.social, r.totalSocial), ...extra);
  }

  // La TVA collectée déclarée, rattachée aux ventes qui la justifient (imprimée avec le récapitulatif).
  function justification() {
    const declared = data.month.collected;
    const found = trace && trace.period === data.month.period ? trace : null;
    const lines = found ? found.lines : [];
    const traced = lines.reduce((a, l) => a + l.vat, 0);
    if (!declared && !traced) return [];
    const gap = declared - traced;
    const out = [el('h3', {}, `TVA collectée : ${xof(declared)}`),
      el('p', { class: gap ? 'warn' : 'sub' }, gap === 0 ? `Justifiée par ${lines.length} vente(s) de vos comptes.`
        : gap > 0 ? `${xof(gap)} ne sont justifiés par aucune vente enregistrée.` : `Vos ventes portent ${xof(-gap)} de TVA de plus que le montant déclaré.`)];
    if (found && found.vatByRate.length) out.push(el('dl', {}, ...found.vatByRate.map((r) => el('div', {}, el('dt', {}, `${r.rate} % sur ${xof(r.base)} HT`), el('dd', {}, xof(r.vat))))));
    if (lines.length) out.push(el('details', {}, el('summary', {}, 'Détail vente par vente'), el('dl', {}, ...lines.map((l) =>
      el('div', {}, el('dt', {}, [l.number ? `N° ${l.number}` : 'non enregistrée', `${l.day.slice(8)}/${l.day.slice(5, 7)}`, l.reference, l.party, l.label].filter(Boolean).join(', ')), el('dd', {}, xof(l.vat)))))));
    return out;
  }
  window.addEventListener('beforeprint', () => { for (const d of $('declaration').querySelectorAll('details')) d.open = true; });

  // --- Enregistrement et reprise ------------------------------------------------
  function carryCredit() {
    const [y, m] = data.month.period.split('-').map(Number);
    const before = new Date(y, m - 2, 1);
    const key = `${before.getFullYear()}-${String(before.getMonth() + 1).padStart(2, '0')}`;
    const found = history.find((h) => h.period === key);
    if (found) data.month.credit = found.vat_credit_forward;
  }
  async function call(path, method, body) {
    const res = await Account.api(path, method, body);
    if (!res.ok) throw new Error(String(res.status));
    return res.status === 204 ? null : res.json();
  }
  async function load() {
    try {
      const [{ company }, { items }] = await Promise.all([call('/api/v1/company'), call('/api/v1/declarations')]);
      history = items;
      if (!company) message = 'Aucune entreprise enregistrée pour ce compte. Remplissez-la puis enregistrez.';
      else {
        data.company = { name: company.name, ncc: company.ncc, rccm: company.rccm, naf: company.naf, annual: company.annual_turnover, regime: company.regime ?? '', activity: company.activity ?? '' };
        data.employees = company.employees.map((e) => ({ ...e, parts: String(e.parts) }));
        carryCredit();
        message = '';
      }
    } catch { message = 'Impossible de charger votre entreprise pour le moment.'; }
    render();
  }
  async function save() {
    const bad = [0, 1, 2].map(problem).find(Boolean);
    if (bad) { message = bad; return render(); }
    const c = data.company;
    const m = data.month;
    try {
      await call('/api/v1/company', 'PUT', { name: c.name, ncc: c.ncc.trim(), rccm: c.rccm, naf: c.naf, annual_turnover: c.annual, regime: c.regime || null, activity: activity(), employees: people() });
      await call(`/api/v1/declarations/${m.period}`, 'PUT', { activity: activity(), turnover: flat() ? m.turnover : 0, vat_collected: flat() ? 0 : m.collected, vat_deductible: flat() ? 0 : m.deductible, vat_credit: flat() ? 0 : m.credit, employees: people(), filed: m.filed });
      history = (await call('/api/v1/declarations')).items;
      await refreshTrace();
      dirty = false;
      message = '';
      render();
      $('decl-form').querySelector('.error').before(el('p', { class: 'state', role: 'status' }, `Déclaration de ${monthName(m.period)} enregistrée.`));
    } catch { message = 'L’enregistrement a échoué. Vos saisies sont toujours là : réessayez.'; render(); }
  }

  async function erase() {
    try {
      await call('/api/v1/company', 'DELETE');
      data = blank(); history = []; step = 0; dirty = false;
      message = 'Votre entreprise, vos déclarations et vos comptes ont été effacés.';
      document.dispatchEvent(new Event('dani:erased'));
    } catch { message = 'L’effacement a échoué. Réessayez.'; }
    render();
  }

  const SCREENS = { calc: 'calculator', books: 'books', decl: 'declaration' };
  function mode(name) {
    for (const [key, id] of Object.entries(SCREENS)) {
      $(id).hidden = key !== name;
      if (key === name) $(`mode-${key}`).setAttribute('aria-current', 'page'); else $(`mode-${key}`).removeAttribute('aria-current');
    }
    $('peek').hidden = name !== 'calc';
  }
  for (const key of Object.keys(SCREENS)) $(`mode-${key}`).addEventListener('click', () => mode(key));
  // Les employés saisis sur l'onglet Salaire du calculateur arrivent ici et remplacent ceux de la déclaration.
  document.addEventListener('dani:staff', (ev) => {
    if (!ev.detail.length) return;
    data.employees = ev.detail.map((e) => ({ ...e, parts: String(e.parts) }));
    dirty = true;
    step = data.company.annual ? 2 : 0;
    message = step ? '' : `${data.employees.length} employé(s) ajouté(s). Décrivez d’abord l’entreprise.`;
    mode('decl');
    render();
    $('steps').scrollIntoView({ block: 'nearest' });
  });
  $('decl-form').addEventListener('submit', (e) => { e.preventDefault(); if (step < 3) go(step + 1); });
  // Se déconnecter efface les données de l'entreprise de l'écran (appareil partagé).
  document.addEventListener('dani:logout', () => { data = blank(); history = []; step = 0; message = ''; dirty = false; render(); });
  window.addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });
  render();
})();
