// Compte et rappels WhatsApp. Jetons en mémoire seulement : rien dans localStorage ni cookie. Aucun innerHTML.
(() => {
  const $ = (id) => document.getElementById(id);
  const dialog = $('account');
  const VIEWS = {
    login: ['Connexion', 'Un compte sert à enregistrer vos déclarations et à recevoir des rappels. Calculer reste sans compte.'],
    register: ['Créer un compte', 'Nous vous enverrons un code sur WhatsApp. Il est envoyé par notre équipe : cela peut prendre quelques heures.'],
    activate: ['Activer le compte', 'Saisissez le code reçu sur WhatsApp. Vous pouvez fermer cette fenêtre et revenir plus tard.'],
    reminders: ['Rappels WhatsApp', 'Un message avant chaque échéance choisie, envoyé à votre numéro vérifié.'],
  };
  let tokens = null;
  let pending = null; // identifiants gardés en mémoire le temps d'activer le compte
  let after = null; // ce que la personne voulait faire quand on lui a demandé de se connecter

  function show(view) {
    for (const v of Object.keys(VIEWS)) $(`view-${v}`).hidden = v !== view;
    [$('account-title').textContent, $('account-hint').textContent] = VIEWS[view];
    $('account-error').hidden = true;
  }
  const fail = (m) => { $('account-error').textContent = m; $('account-error').hidden = false; };
  const UNAVAILABLE = 'Le service n’est pas disponible pour le moment. Réessayez plus tard.';

  function send(path, method, body, access) {
    const headers = { Accept: 'application/json' };
    const file = body instanceof Blob; // une photo part telle quelle
    if (body) headers['Content-Type'] = file ? body.type : 'application/json';
    if (access) headers.Authorization = `Bearer ${access}`;
    return fetch(path, { method, headers, body: file ? body : body ? JSON.stringify(body) : undefined, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
  }
  // Appel authentifié : un jeton expiré est renouvelé une fois.
  async function api(path, method = 'GET', body) {
    let res = await send(path, method, body, tokens.access);
    if (res.status === 401) {
      const again = await send('/auth/v1/refresh', 'POST', { refresh_token: tokens.refresh });
      if (!again.ok) { tokens = null; show('login'); throw new Error('expired'); }
      const d = await again.json();
      tokens = { access: d.access_token, refresh: d.refresh_token };
      res = await send(path, method, body, tokens.access);
    }
    return res;
  }

  function fill(state) {
    const f = $('view-reminders');
    for (const k of ['monthly', 'annual', 'property']) f.elements[k].checked = state.active ? state.kinds.includes(k) : k === 'monthly';
    f.elements.lead.value = String(state.lead_days);
    f.elements.consent.checked = state.active;
    f.querySelector('[type=submit]').textContent = state.active ? 'Enregistrer' : 'Activer les rappels';
    $('stop-reminders').hidden = !state.active;
    const next = state.next[0];
    $('reminder-state').textContent = state.active && next
      ? `Rappels actifs sur ${state.phone}. Prochaine échéance : ${new Date(`${next.due}T00:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}.`
      : '';
  }
  async function openReminders() {
    show('reminders');
    const res = await api('/api/v1/reminders');
    if (!res.ok) return fail(UNAVAILABLE);
    fill(await res.json());
  }

  async function login(phone, password) {
    const res = await send('/auth/v1/login', 'POST', { phone, password, product: 'dani', app: 'taxpayer' });
    if (res.status === 429) return fail('Trop de tentatives. Patientez quelques minutes.');
    if ([401, 403, 422].includes(res.status)) return fail('Numéro ou mot de passe incorrect, ou compte pas encore activé.');
    if (!res.ok) return fail(UNAVAILABLE);
    const d = await res.json();
    tokens = { access: d.access_token, refresh: d.refresh_token };
    pending = null;
    $('view-login').reset();
    if (!after) return openReminders();
    const next = after;
    after = null;
    dialog.close();
    return next();
  }

  const phoneOk = (p) => /^\+?[\d\s().-]{8,20}$/.test(p);
  function onSubmit(view, handler) {
    $(`view-${view}`).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const button = ev.target.querySelector('[type=submit]');
      button.disabled = true;
      $('account-error').hidden = true;
      try { await handler(ev.target.elements); } catch (e) { if (e.message !== 'expired') fail(UNAVAILABLE); } finally { button.disabled = false; }
    });
  }

  onSubmit('login', async (f) => {
    const phone = f.phone.value.trim();
    if (!phoneOk(phone) || !f.password.value) return fail('Saisissez votre numéro et votre mot de passe.');
    await login(phone, f.password.value);
  });

  onSubmit('register', async (f) => {
    const phone = f.phone.value.trim();
    const password = f.password.value;
    if (!phoneOk(phone) || password.length < 8) return fail('Saisissez votre numéro et un mot de passe de 8 caractères au moins.');
    if (!f.consent.checked) return fail('Cochez la case pour créer le compte.');
    const res = await send('/auth/v1/register', 'POST', { phone, password, product: 'dani', consent: true });
    if (res.status === 409) return fail('Ce numéro a déjà un compte Régisse. S’il a été créé pour un autre service, il ne peut pas encore être utilisé ici.');
    if (res.status === 429) return fail('Trop de tentatives. Patientez quelques minutes.');
    if ([400, 422].includes(res.status)) return fail('Numéro ivoirien invalide ou mot de passe trop simple.');
    if (!res.ok) return fail(UNAVAILABLE);
    pending = { phone, password };
    $('view-register').reset();
    $('view-activate').elements.phone.value = phone;
    show('activate');
  });

  onSubmit('activate', async (f) => {
    const phone = f.phone.value.trim();
    const code = f.code.value.trim();
    if (!phoneOk(phone) || !/^\d{6}$/.test(code)) return fail('Saisissez votre numéro et le code à 6 chiffres.');
    const res = await send('/auth/v1/activate', 'POST', { phone, code });
    if (res.status === 429) return fail('Trop de tentatives. Patientez quelques minutes.');
    if (!res.ok) return fail('Code incorrect ou expiré.');
    const known = pending && pending.phone === phone ? pending : null;
    $('view-activate').reset();
    if (known) return login(known.phone, known.password);
    $('view-login').elements.phone.value = phone;
    show('login');
    $('account-hint').textContent = 'Compte activé. Connectez-vous.';
  });

  onSubmit('reminders', async (f) => {
    const kinds = ['monthly', 'annual', 'property'].filter((k) => f[k].checked);
    if (!kinds.length) return fail('Choisissez au moins une échéance.');
    if (!f.consent.checked) return fail('Cochez la case pour recevoir les messages.');
    const res = await api('/api/v1/reminders', 'PUT', { kinds, lead_days: Number(f.lead.value), consent: true });
    if (!res.ok) return fail(UNAVAILABLE);
    fill(await res.json());
  });

  $('stop-reminders').addEventListener('click', async () => {
    try {
      const res = await api('/api/v1/reminders', 'DELETE');
      if (!res.ok) return fail(UNAVAILABLE);
      await openReminders();
      $('reminder-state').textContent = 'Rappels arrêtés. Votre numéro a été effacé de dani.';
    } catch (e) { if (e.message !== 'expired') fail(UNAVAILABLE); }
  });
  $('logout').addEventListener('click', () => {
    const t = tokens;
    tokens = null;
    dialog.close();
    document.dispatchEvent(new Event('dani:logout'));
    if (t) send('/auth/v1/logout', 'POST', { refresh_token: t.refresh }).catch(() => {});
  });

  async function open() {
    if (!dialog.open) dialog.showModal();
    if (!tokens) return show('login');
    try { await openReminders(); } catch (e) { if (e.message !== 'expired') fail(UNAVAILABLE); }
  }
  $('open-account').addEventListener('click', () => { after = null; open(); });
  $('open-remind').addEventListener('click', () => { after = null; open(); });
  // Pour les autres écrans : exécute `action` une fois connecté (tout de suite si c'est déjà le cas).
  window.Account = {
    api,
    require(action) {
      if (tokens) return action();
      after = action;
      if (!dialog.open) dialog.showModal();
      show('login');
    },
  };
  $('close-account').addEventListener('click', () => dialog.close());
  for (const b of dialog.querySelectorAll('[data-view]')) b.addEventListener('click', () => show(b.dataset.view));
})();
