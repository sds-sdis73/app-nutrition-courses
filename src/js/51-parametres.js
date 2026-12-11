// ---------------------------------------------------------------------------
// Paramètres
// ---------------------------------------------------------------------------
function openSettings() {
  const s = state.settings;
  const el = openSheet(`${sheetHead('Paramètres')}
    <div class="card row" style="padding:12px;margin-bottom:16px;box-shadow:none;background:var(--surface-2)">
      <div class="grow"><div class="muted small">Connecté en tant que</div><b style="word-break:break-all">${esc(state.user?.email || '')}</b></div>
      <button class="btn small" data-x="logout">Se déconnecter</button></div>
    <button class="btn block" data-act="basiques" style="margin-bottom:10px">${ICON.cart} Basiques du placard · ${basiques().length}</button>
    <button class="btn block" data-x="rappels" style="margin-bottom:10px">${ICON.clock} Rappels (notifications)</button>
    <button class="btn block" data-act="mc-sheet" style="margin-bottom:10px">🍲 Monsieur Cuisine</button>
    <button class="btn soft block" data-x="foyer" style="margin-bottom:16px">${ICON.users} Mon foyer · ${state.members.length ? `${state.members.length} membre${state.members.length > 1 ? 's' : ''}` : 'à configurer'}</button>
    <form class="stack" data-form="settings">
      <h3 style="margin:0">Supermarché</h3>
      <label class="field"><span>Nom du magasin</span><input class="input" name="store_name" value="${esc(s.store_name)}" placeholder="Ex. Super U de ma ville"></label>
      <label class="field"><span>Adresse Courses U du magasin</span><input class="input" name="store_slug" value="${esc(s.store_slug ? `https://www.coursesu.com/drive-${s.store_slug}` : '')}" placeholder="https://www.coursesu.com/drive-…"></label>
      <p class="muted small" style="margin:0">Pour changer de magasin : sur coursesu.com, choisissez votre magasin, puis copiez l'adresse de sa page (elle commence par <code>coursesu.com/drive-</code>).</p>
      <button class="btn primary block">Enregistrer</button>
    </form>
    <p class="muted small">La sauvegarde complète des données est dans Plus › Sauvegarde.</p>`);
  $('[data-x="foyer"]', el).addEventListener('click', () => { closeSheet(); openFoyer(); });
  $('[data-x="rappels"]', el).addEventListener('click', () => openRappels());
  $('[data-x="logout"]', el).addEventListener('click', async () => {
    while (sheets.length) closeSheet();
    await db.auth.signOut({ scope: 'local' }); // cet appareil seulement : les autres téléphones du foyer restent connectés
  });
  const form = $('form', el);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = form.store_slug.value.trim();
    const slug = raw ? slugMagasin(raw) : '';
    if (raw && !slug) { toast('Adresse du magasin invalide'); return; }
    try {
      await Data.saveSettings({ store_name: form.store_name.value.trim() || (slug ? nomMagasin(slug) : ''), store_slug: slug });
      closeSheet(); render(); toast('Paramètres enregistrés');
    } catch (err) { fail(err); }
  });
}
