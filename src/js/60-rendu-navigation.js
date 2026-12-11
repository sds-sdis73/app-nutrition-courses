// ---------------------------------------------------------------------------
// Rendu et navigation
// ---------------------------------------------------------------------------
// state.tab est l'écran affiché (identifiant de module : 'planning', 'agenda'…) ; son onglet vient du registre.
function render() {
  const main = $('#main');
  let m = Modules.get(state.tab);
  if (!m || !m.rendu || !Modules.visible(m)) { state.tab = Nav.resoudre(ECRAN_OUVERTURE); m = Modules.get(state.tab); }
  $('#title').textContent = Modules.titre(m);
  Nav.marquer(m.onglet);
  if (m.onglet !== 'plus') store.set(`vue:${m.onglet}`, m.id);
  let vue;
  try { vue = m.rendu(); } catch (e) { console.error(`écran ${m.id}`, e); vue = `<div class="empty"><p>Cet écran n'a pas pu s'afficher.</p></div>`; }
  main.innerHTML = (state.offline ? `<div class="offline-banner">${ICON.info} Hors ligne : données du dernier chargement${Queue.size() ? ` · ${Queue.size()} saisie(s) en attente` : ''}</div>` : '') + Nav.segments(m) + vue;
  Nav.centrerSegment(main);
}
// Ouvre un écran ou un onglet (dans ce cas, son dernier écran affiché).
function switchTab(tab) {
  state.tab = Nav.resoudre(tab);
  store.set('tab', state.tab);
  render();
  window.scrollTo({ top: 0 });
}

const ACTIONS = {
  tab: (b) => { while (sheets.length) closeSheet(); switchTab(b.dataset.tab); },
  'plus-ouvrir': (b) => { const m = Modules.get(b.dataset.id); if (!m) return; if (m.ouvrir) m.ouvrir(); else switchTab(m.id); },
  'ajout-rapide': () => { while (sheets.length) closeSheet(); AjoutRapide.ouvrir(); },
  rappels: () => openRappels(),
  'push-test': async () => { try { const r = await Foyer.invoke('send-reminders', { test: true }); toast(r.sent ? 'Notification de test envoyée' : 'Aucun appareil abonné'); } catch (e) { toast(e.message); } },
  'close-sheet': () => closeSheet(),
  settings: () => openSettings(),
  week: async (b) => {
    state.week = addDays(state.week, 7 * Number(b.dataset.d));
    try { await Data.loadWeek(); } catch (e) { if (isNetworkError(e)) { state.offline = true; Offline.restoreWeek(); } else fail(e); }
    render();
  },
  foyer: () => openFoyer(),
  'mc-sheet': () => mcSheet(),
  basiques: () => openBasiques(),
  'link-item': (b) => linkItem(b.dataset.k, b.dataset.n),
  'choisir-magasin': () => choisirMagasin(),
};

Forme.install();
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const fn = ACTIONS[b.dataset.act];
  if (fn) { e.preventDefault(); fn(b, e); }
});
document.addEventListener('change', (e) => {
  // Menu « Plus » : afficher ou masquer un écran facultatif (batch cooking…).
  if (e.target.dataset.afficher) Modules.masquer(e.target.dataset.afficher, !e.target.checked);
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (sheets.length) closeSheet();
});

