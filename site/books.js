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
  const draft = { kind: 'sale', day: today(), label: '', amount: 0, vatRate: '0', photo: null };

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
    entries = [...entries.filter((e) => !e.day.startsWith(p) && e.saved), ...rows.filter((r) => !ids.has(r.id)).map((r) => ({ id: r.id, day: r.day, kind: r.kind, label: r.label, amount: r.amount, vatRate: r.vat_rate, receipt: r.receipt, saved: true })), ...local];
    connected = true;
  }
  async function sync() {
    try {
      const todo = entries.filter((e) => !e.saved);
      for (let i = 0; i < todo.length; i += 100) {
        const chunk = todo.slice(i, i + 100);
        await call('/api/v1/entries', 'POST', { entries: chunk.map((e) => ({ id: e.id, day: e.day, kind: e.kind, label: e.label, amount: e.amount, vat_rate: e.vatRate })) });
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
    const e = { id: newId(), day: draft.day, kind: draft.kind, label: draft.label, amount: draft.amount, vatRate: Number(draft.vatRate), saved: false, photo: draft.photo, receipt: false };
    entries.push(e);
    period = e.day.slice(0, 7);
    draft.label = '';
    draft.amount = 0;
    draft.photo = null;
    say('');
    render();
    $('books-form').elements.label.focus();
    if (connected) await sync();
  }
  async function remove(entry) {
    try {
      if (entry.saved) await call(`/api/v1/entries/${entry.id}`, 'DELETE');
      entries = entries.filter((x) => x !== entry);
      say('');
    } catch { say('La suppression a échoué. Réessayez.'); }
    render();
  }

  // Export pour le comptable. Une cellule qui commence par = + - @ serait lue comme une formule : on la neutralise.
  function exportCsv() {
    const cell = (v) => { let s = String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };
    const lines = [['Date', 'Type', 'Libellé', 'Montant TTC', 'Taux TVA', 'Reçu'], ...ofMonth(period).map((e) => [e.day, KINDS[e.kind], e.label, e.amount, `${e.vatRate} %`, e.receipt || e.photo ? 'oui' : 'non'])];
    const url = URL.createObjectURL(new Blob([`\ufeff${lines.map((l) => l.map(cell).join(';')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' }));
    const a = el('a', { href: url, download: `dani-comptes-${period}.csv` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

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
    const receipt = draft.kind === 'sale' ? '' : el('label', { class: 'field' }, draft.photo ? 'Photo du reçu jointe. La remplacer :' : 'Photo du reçu (facultatif, utile pour justifier la TVA)', file);
    f.replaceChildren(el('h2', {}, 'Nouvelle écriture'), kinds, row(field('Date', day_), field('Montant TTC', el('span', { class: 'affix' }, amount, el('span', {}, 'FCFA')))),
      row(field('Libellé', label), field('TVA comprise', vat)), receipt, el('button', { type: 'submit', class: 'primary' }, `Ajouter ${draft.kind === 'sale' ? 'la recette' : draft.kind === 'purchase' ? 'l’achat' : 'la dépense'}`));

    const month_ = ofMonth(period);
    const t = Tax.books(month_);
    $('books-month').value = period;
    $('books-balance').textContent = xof(t.balance);
    $('books-lines').replaceChildren(...[['Recettes', t.sales], ['Achats', t.purchases], ['Dépenses', t.expenses], ['TVA sur les recettes', t.vatCollected], ['TVA sur les achats et dépenses', t.vatDeductible]]
      .map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, xof(v)))));
    $('books-list').replaceChildren(...(month_.length ? month_.map((e) => {
      const del = el('button', { type: 'button', class: 'close', 'aria-label': `Supprimer ${e.label}` }, '×');
      del.addEventListener('click', () => remove(e));
      const see = e.receipt || e.photo ? el('button', { type: 'button', class: 'link' }, 'Voir le reçu') : '';
      if (see) see.addEventListener('click', () => showPhoto(e));
      return el('li', {}, el('span', { class: 'when' }, `${e.day.slice(8)}/${e.day.slice(5, 7)}`), el('span', { class: 'what' }, e.label, el('small', {}, `${KINDS[e.kind]}${e.saved && !e.photo ? '' : ', non enregistrée'}`), see),
        el('strong', { class: e.kind === 'sale' ? 'in' : '' }, `${e.kind === 'sale' ? '+' : '−'} ${num(e.amount)}`), del);
    }) : [el('li', { class: 'none' }, 'Aucune écriture pour ce mois. Ajoutez votre première recette ou dépense ci-dessus.')]));
    $('books-export').hidden = !month_.length;
    $('books-save').textContent = connected ? 'Actualiser' : unsaved().length ? 'Enregistrer mes comptes' : 'Reprendre mes comptes';
  }

  $('photo-close').addEventListener('click', () => $('photo').close());
  $('books-form').addEventListener('submit', add);
  $('books-save').addEventListener('click', () => Account.require(sync));
  $('books-export').addEventListener('click', exportCsv);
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
      return { count: rows.length, ...Tax.books(rows) };
    },
  };
  render();
})();
