// ---------------------------------------------------------------------------
// Rendu et navigation
// ---------------------------------------------------------------------------
// state.tab est l'écran affiché (identifiant de module : 'planning', 'agenda'…) ; son onglet vient du registre.
function render() {
  const main = $('#main');
  let m = Modules.get(state.tab);
  if (!m || !m.rendu || !Modules.visible(m)) { state.tab = Nav.resoudre(ECRAN_OUVERTURE); m = Modules.get(state.tab); }
  const duo = Ecran.duo(m.id);
  $('#title').textContent = duo ? duo[2] : Modules.titre(m);
  Nav.marquer(m.onglet, m);
  // Repères pour la mise en page ordinateur (largeur de l'écran, titre masqué sur l'Accueil…).
  document.body.dataset.ecran = duo ? 'duo' : m.id;
  document.body.dataset.onglet = m.onglet;
  if (m.onglet !== 'plus') store.set(`vue:${m.onglet}`, m.id);
  const dessiner = (x) => { try { return x.rendu(); } catch (e) { console.error(`écran ${x.id}`, e); return `<div class="empty"><p>Cet écran n'a pas pu s'afficher.</p></div>`; } };
  // Ordinateur : deux écrans liés côte à côte (Repas à gauche, Courses à droite).
  const vue = duo && duo.slice(0, 2).every((id) => Modules.get(id)?.rendu && Modules.visible(Modules.get(id)))
    ? `<div class="duo">${duo.slice(0, 2).map((id, i) => `<section class="duo-col duo-${i ? 'droite' : 'gauche'}" data-duo="${id}"><h2 class="duo-titre">${esc(Modules.get(id).segment || Modules.titre(Modules.get(id)))}</h2>${dessiner(Modules.get(id))}</section>`).join('')}</div>`
    : dessiner(m);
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
// Clavier (ordinateur) : Échap ferme le panneau ouvert ; Ctrl (ou Cmd) + Entrée enregistre le formulaire du panneau ;
// hors saisie et sans panneau ouvert : 1 à 5 ouvrent les onglets, N ouvre « Ajouter ».
const enSaisie = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if (sheets.length) closeSheet(); return; }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && sheets.length) {
    const f = topSheet()?.querySelector('form');
    if (f) { e.preventDefault(); f.requestSubmit(); }
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || enSaisie(e.target) || sheets.length || !state.loaded || document.body.classList.contains('logged-out')) return;
  const onglet = ONGLETS[Number(e.key) - 1];
  if (/^[1-9]$/.test(e.key) && onglet) { e.preventDefault(); ACTIONS.tab({ dataset: { tab: onglet.id } }); return; }
  if (e.key === 'n' || e.key === 'N') { e.preventDefault(); ACTIONS['ajout-rapide'](); }
});

