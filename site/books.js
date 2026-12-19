// Livre de recettes, achats et dépenses. Sans compte, les écritures restent en mémoire ; connecté, elles sont enregistrées.
// Aucun innerHTML, rien dans localStorage.
(() => {
  const KINDS = { sale: 'Recette', purchase: 'Achat', expense: 'Dépense' };
  const two = (n) => String(n).padStart(2, '0');
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
  const newId = () => {
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };
  let entries = []; // { id, day, kind, label, amount, vatRate, saved }
  let period = today().slice(0, 7);
  let connected = false; // vrai dès qu'un enregistrement ou une reprise a réussi
  const draft = { kind: 'sale', day: today(), label: '', amount: 0, vatRate: '0', reference: '', party: '', photo: null };

  // La photo est réduite et ré-encodée sur l'appareil : plus légère, et sans les données cachées du fichier (position GPS comprise).
  async function shrink(file) {
    const bitmap = await createImageBitmap(file);
    for (const [side, quality] of [[1600, 0.75], [1200, 0.65], [900, 0.6]]) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const canvas = el('canvas', { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', quality));
      if (blob && blob.size <= 1000000) return blob;
    }
    throw new Error('too_large');
  }
  async function upload(entry) {
    const res = await Account.api(`/api/v1/entries/${entry.id}/receipt`, 'PUT', entry.photo);
    if (!res.ok) throw new Error(String(res.status));
    entry.receipt = true;
    entry.photo = null;
  }
  async function showPhoto(entry) {
    try {
      let blob = entry.photo;
      if (!blob) {
        const res = await Account.api(`/api/v1/entries/${entry.id}/receipt`);
        if (!res.ok) throw new Error(String(res.status));
        blob = await res.blob();
      }
      const img = $('photo-img');
      URL.revokeObjectURL(img.src);
      img.src = URL.createObjectURL(blob);
      $('photo').showModal();
    } catch { say('Impossible d’afficher ce reçu.'); }
  }

  const ofMonth = (p) => entries.filter((e) => e.day.startsWith(p)).sort((a, b) => a.day.localeCompare(b.day));
  const unsaved = () => entries.filter((e) => !e.saved || e.photo);
  const say = (m, ok = false) => { const n = $('books-message'); n.textContent = m; n.className = ok ? 'state' : 'error'; };

  async function call(path, method, body) {
    const res = await Account.api(path, method, body);
    if (!res.ok) throw new Error(String(res.status));
    return res.status === 204 ? null : res.json();
  }
  async function fetchMonth(p) {
    const { entries: rows } = await call(`/api/v1/entries?period=${p}`);
    const local = unsaved();
    const ids = new Set(local.map((e) => e.id));
    entries = [...entries.filter((e) => !e.day.startsWith(p) && e.saved), ...rows.filter((r) => !ids.has(r.id)).map((r) => ({ id: r.id, day: r.day, kind: r.kind, label: r.label, amount: r.amount, vatRate: r.vat_rate, reference: r.reference, party: r.party, number: r.number, createdAt: r.created_at, cancelled: r.cancelled, receipt: r.receipt, saved: true })), ...local];
    connected = true;
  }
  async function sync() {
    try {
      const todo = entries.filter((e) => !e.saved);
      for (let i = 0; i < todo.length; i += 100) {
        const chunk = todo.slice(i, i + 100);
        await call('/api/v1/entries', 'POST', { entries: chunk.map((e) => ({ id: e.id, day: e.day, kind: e.kind, label: e.label, amount: e.amount, vat_rate: e.vatRate, reference: e.reference, party: e.party })) });
        chunk.forEach((e) => { e.saved = true; });
      }
      for (const e of entries.filter((x) => x.photo)) await upload(e);
      await fetchMonth(period);
      say('Vos comptes sont enregistrés.', true);
    } catch { say('L’enregistrement a échoué. Vos écritures sont toujours à l’écran : réessayez.'); }
    render();
  }

  // --- Saisie ----------------------------------------------------------------
  async function add(ev) {
    ev.preventDefault();
    const f = $('books-form').elements;
    draft.label = f.label.value.trim();
    draft.day = f.day.value;
    if (!/^20\d{2}-\d{2}-\d{2}$/.test(draft.day)) return say('Choisissez la date.');
    if (!draft.label) return say('Indiquez de quoi il s’agit, par exemple « Loyer » ou « Vente comptoir ».');
    if (!draft.amount) return say('Saisissez le montant.');
    const e = { id: newId(), day: draft.day, kind: draft.kind, label: draft.label, amount: draft.amount, vatRate: Number(draft.vatRate), reference: draft.reference.trim(), party: draft.party.trim(), saved: false, photo: draft.photo, receipt: false };
    entries.push(e);
    period = e.day.slice(0, 7);
    draft.label = '';
    draft.reference = '';
    draft.party = '';
    draft.amount = 0;
    draft.photo = null;
    say('');
    render();
    $('books-form').elements.label.focus();
    if (connected) await sync();
  }
  // Une écriture enregistrée s'annule (elle reste au journal) ; une écriture jamais enregistrée se retire simplement.
  async function remove(entry) {
    try {
      if (entry.saved) {
        await call(`/api/v1/entries/${entry.id}`, 'DELETE');
        entry.cancelled = true;
      } else entries = entries.filter((x) => x !== entry);
      say('');
    } catch { say('L’annulation a échoué. Réessayez.'); }
    render();
  }
  const numberOf = (e) => (e.number ? String(e.number).padStart(5, '0') : '');

  // Export pour le comptable. Une cellule qui commence par = + - @ serait lue comme une formule : on la neutralise.
  function download(name, rows) {
    const cell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s) && typeof v !== 'number') s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };
    const url = URL.createObjectURL(new Blob([`\ufeff${rows.map((l) => l.map(cell).join(';')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' }));
    el('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const vatOf = (e) => Tax.books([{ ...e, cancelled: false }])[e.kind === 'sale' ? 'vatCollected' : 'vatDeductible'];
  function columns(e) {
    const vat = vatOf(e);
    return [numberOf(e), e.day, KINDS[e.kind], e.reference, e.party, e.label, e.amount - vat, `${e.vatRate} %`, vat, e.amount,
      e.receipt || e.photo ? 'oui' : 'non', e.createdAt ?? 'non enregistrée', e.cancelled ? 'annulée' : 'valide'];
  }
  const HEAD = ['N°', 'Date', 'Type', 'Référence', 'Client ou fournisseur', 'Libellé', 'Montant HT', 'Taux TVA', 'TVA', 'Montant TTC', 'Reçu', 'Enregistrée le', 'État'];
  const exportCsv = () => download(`dani-comptes-${period}.csv`, [HEAD, ...ofMonth(period).map(columns)]);
  // Le journal de TVA collectée : toutes les ventes avec TVA, annulées comprises, pour qu'aucun numéro ne manque sans explication.
  const exportVat = () => download(`dani-tva-collectee-${period}.csv`, [HEAD, ...ofMonth(period).filter((e) => e.kind === 'sale' && e.vatRate).map(columns)]);

  function render() {
    const f = $('books-form');
    const field = (label, node) => el('label', { class: 'field' }, label, node);
    const kinds = el('div', { class: 'chips', role: 'group', 'aria-label': 'Type d’écriture' }, ...Object.entries(KINDS).map(([k, l]) => {
      const b = el('button', { type: 'button', class: 'chip', 'aria-pressed': String(draft.kind === k) }, l);
      b.addEventListener('click', () => { draft.label = f.elements.label.value; draft.kind = k; if (k === 'sale') draft.photo = null; render(); });
      return b;
    }));
    const day_ = el('input', { type: 'date', name: 'day', value: draft.day });
    day_.addEventListener('change', () => { draft.day = day_.value; });
    const label = el('input', { name: 'label', maxlength: 120, autocomplete: 'off', value: draft.label, placeholder: { sale: 'Vente comptoir', purchase: 'Marchandises', expense: 'Loyer, électricité, transport…' }[draft.kind] });
    label.addEventListener('input', () => { draft.label = label.value; });
    const amount = el('input', { name: 'amount', inputmode: 'numeric', autocomplete: 'off', maxlength: 18, placeholder: '0', value: draft.amount ? num(draft.amount) : '' });
    amount.addEventListener('input', () => { const d = amount.value.replace(/\D/g, '').slice(0, 13); draft.amount = Number(d); amount.value = d ? num(draft.amount) : ''; });
    const vat = el('select', { name: 'vat' }, ...[['0', 'Sans TVA'], ['18', '18 %'], ['12', '12 %'], ['9', '9 %']].map(([v, l]) => el('option', { value: v, selected: draft.vatRate === v }, l)));
    vat.addEventListener('change', () => { draft.vatRate = vat.value; });
    const file = el('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'file' });
    file.addEventListener('change', async () => {
      if (!file.files[0]) return;
      try { draft.photo = await shrink(file.files[0]); say(''); } catch { say('Cette image ne peut pas être lue. Prenez une photo ou choisissez un JPEG ou un PNG.'); }
      draft.label = f.elements.label.value;
      render();
    });
    const bound = (key, max, placeholder) => {
      const input = el('input', { name: key, maxlength: max, autocomplete: 'off', value: draft[key], placeholder });
      input.addEventListener('input', () => { draft[key] = input.value; });
      return input;
    };
    const trace = row(field(draft.kind === 'sale' ? 'N° de facture' : 'N° de facture ou de reçu', bound('reference', 40, 'F-2026-001')),
      field(draft.kind === 'sale' ? 'Client (facultatif)' : 'Fournisseur (facultatif)', bound('party', 80, '')));
    const receipt = draft.kind === 'sale' ? '' : el('label', { class: 'field' }, draft.photo ? 'Photo du reçu jointe. La remplacer :' : 'Photo du reçu (facultatif, utile pour justifier la TVA)', file);
    f.replaceChildren(el('h2', {}, 'Nouvelle écriture'), kinds, row(field('Date', day_), field('Montant TTC', el('span', { class: 'affix' }, amount, el('span', {}, 'FCFA')))),
      row(field('Libellé', label), field('TVA comprise', vat)), trace, receipt, el('button', { type: 'submit', class: 'primary' }, `Ajouter ${draft.kind === 'sale' ? 'la recette' : draft.kind === 'purchase' ? 'l’achat' : 'la dépense'}`));

    const month_ = ofMonth(period);
    const t = Tax.books(month_);
    $('books-month').value = period;
    $('books-balance').textContent = xof(t.balance);
    $('books-lines').replaceChildren(...[['Recettes', t.sales], ['Achats', t.purchases], ['Dépenses', t.expenses], ['TVA sur les recettes', t.vatCollected], ['TVA sur les achats et dépenses', t.vatDeductible]]
      .map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, xof(v)))));
    $('books-list').replaceChildren(...(month_.length ? month_.map((e) => {
      let armed = false; // deux clics avant d'annuler
      const undo = el('button', { type: 'button', class: 'link danger', 'aria-label': `${e.saved ? 'Annuler' : 'Retirer'} ${e.label}` }, e.saved ? 'Annuler' : 'Retirer');
      undo.addEventListener('click', () => { if (!armed && e.saved) { armed = true; undo.textContent = 'Confirmer l’annulation'; return; } remove(e); });
      const see = e.receipt || e.photo ? el('button', { type: 'button', class: 'link' }, 'Voir le reçu') : '';
      if (see) see.addEventListener('click', () => showPhoto(e));
      const vat = vatOf(e);
      const facts = [e.number ? `N° ${numberOf(e)}` : 'non enregistrée', KINDS[e.kind], e.reference, e.party, e.vatRate ? `TVA ${e.vatRate} % : ${num(vat)}` : '', e.cancelled ? 'annulée' : ''].filter(Boolean);
      return el('li', { class: e.cancelled ? 'off' : '' }, el('span', { class: 'when' }, `${e.day.slice(8)}/${e.day.slice(5, 7)}`),
        el('span', { class: 'what' }, e.label, el('small', {}, facts.join(', ')), see),
        el('strong', { class: e.kind === 'sale' ? 'in' : '' }, `${e.kind === 'sale' ? '+' : '−'} ${num(e.amount)}`), e.cancelled ? el('span', {}) : undo);
    }) : [el('li', { class: 'none' }, 'Aucune écriture pour ce mois. Ajoutez votre première recette ou dépense ci-dessus.')]));
    $('books-export').hidden = !month_.length;
    $('books-vat').hidden = !month_.some((e) => e.kind === 'sale' && e.vatRate);
    $('books-save').textContent = connected ? 'Actualiser' : unsaved().length ? 'Enregistrer mes comptes' : 'Reprendre mes comptes';
  }

  $('photo-close').addEventListener('click', () => $('photo').close());
  $('books-form').addEventListener('submit', add);
  $('books-save').addEventListener('click', () => Account.require(sync));
  $('books-export').addEventListener('click', exportCsv);
  $('books-vat').addEventListener('click', exportVat);
  $('books-month').addEventListener('change', async (e) => {
    if (!/^20\d{2}-\d{2}$/.test(e.target.value)) return;
    period = e.target.value;
    if (connected) { try { await fetchMonth(period); } catch { say('Impossible de charger ce mois.'); } }
    render();
  });
  document.addEventListener('dani:logout', () => { entries = []; connected = false; draft.label = ''; draft.amount = 0; draft.photo = null; URL.revokeObjectURL($('photo-img').src); say(''); render(); });
  document.addEventListener('dani:erased', () => { entries = []; render(); });
  window.addEventListener('beforeunload', (e) => { if (unsaved().length) e.preventDefault(); });
  // Pour la déclaration : les totaux d'un mois (repris du serveur si la personne est connectée).
  window.Books = {
    async totals(p) {
      if (connected) await fetchMonth(p);
      const rows = ofMonth(p);
      const sales = rows.filter((e) => e.kind === 'sale' && e.vatRate && !e.cancelled).map((e) => ({ number: numberOf(e), day: e.day, reference: e.reference, party: e.party, label: e.label, rate: e.vatRate, vat: vatOf(e) }));
      return { count: rows.filter((e) => !e.cancelled).length, lines: sales, ...Tax.books(rows) };
    },
  };
  render();
})();
