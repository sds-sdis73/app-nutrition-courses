// Module « Électroménager » : le four Electrolux et le lave-vaisselle LG du foyer, par la fonction serveur « electromenager ».
//  • Accès officiels des deux marques : chaque appareil se relie une fois, avec des codes créés sur le site de la marque.
//    Les codes partent au serveur, qui les garde chiffrés ; ils ne restent pas sur l'appareil.
//  • Four : état et arrêt seulement, jamais de démarrage à distance (choix de sécurité). Lave-vaisselle : état, démarrage, arrêt.
//  • Hors ligne, l'écran le dit et montre le dernier état connu : il n'affirme jamais qu'un four est éteint sans l'avoir lu.
//  • Alertes de fin et d'erreur : envoyées par le serveur (toutes les 5 min), même appli fermée.
const cache = Modules.cache('electromenager');
let appareils = [];   // lignes electro_appareils (sans les jetons)
let ouvert = null;    // marque dont le formulaire de liaison est déplié
let occupe = '';      // « marque:commande » en cours
let lecture = false, minuteur = null, dernierEssai = 0;

const ICO = I('<rect x="4" y="3" width="16" height="18" rx="2.5"/><path d="M4 8h16M8 5.5h.01M11 5.5h.01"/><rect x="7.5" y="11" width="9" height="6.5" rx="1.5"/>');
const ICO_LV = I('<rect x="4" y="3" width="16" height="18" rx="2.5"/><path d="M4 8h16M8 5.5h.01"/><circle cx="12" cy="14.5" r="3.6"/>');
const DEFS = {
  electrolux: { marque: 'Electrolux', nom: 'Four', le: 'le four', ico: ICO, ordre: 0 },
  lg: { marque: 'LG', nom: 'Lave-vaisselle', le: 'le lave-vaisselle', ico: ICO_LV, ordre: 1 },
};
const ACTIFS = ['marche', 'pause', 'differe', 'alarme'];

// --- Fonctions pures (testées) ----------------------------------------------
const heureCourte = (iso) => { const d = new Date(iso); return `${d.getHours()} h ${String(d.getMinutes()).padStart(2, '0')}`; };
function duree(ms) {
  const m = Math.max(0, Math.round(ms / 60e3));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}
// « Encore 42 min · fin vers 19 h 05 »
function resumeTemps(e, t = Date.now()) {
  if (e.phase === 'differe') return e.depart ? `Départ vers ${heureCourte(e.depart)}` : '';
  if (!['marche', 'pause'].includes(e.phase)) return '';
  if (e.fin && Date.parse(e.fin) > t) return e.phase === 'pause' ? `Il restait ${duree(Date.parse(e.fin) - t)}` : `Encore ${duree(Date.parse(e.fin) - t)} · fin vers ${heureCourte(e.fin)}`;
  if (e.fin) return 'Fin imminente';
  return e.depart ? `Depuis ${duree(t - Date.parse(e.depart))}, sans minuterie` : 'Sans heure de fin';
}
function progres(e, t = Date.now()) {
  if (e.phase !== 'marche' || !e.fin || !e.depart) return null;
  const a = Date.parse(e.depart), b = Date.parse(e.fin);
  return b > a ? Math.min(100, Math.max(0, Math.round(((t - a) / (b - a)) * 100))) : null;
}
// Commandes proposées pour un appareil : [{ nom, texte }]. Le four n'a jamais que l'arrêt.
function commandesPossibles(a) {
  const e = a.etat;
  if (!e || a.statut !== 'ok' || !e.enLigne) return [];
  const l = [];
  if (a.marque === 'lg' && a.commandes?.includes('START') && ['pret', 'pause'].includes(e.phase) && e.distance !== false && e.porte !== 'ouverte') l.push({ nom: 'START', texte: e.phase === 'pause' ? 'Reprendre' : 'Démarrer' });
  if (a.commandes?.includes('STOP') && (ACTIFS.includes(e.phase) || e.phase === 'inconnu')) l.push({ nom: 'STOP', texte: a.marque === 'electrolux' ? 'Arrêter le four' : 'Arrêter' });
  return l;
}
function mesures(e) {
  return [e.programme, e.consigne != null ? `réglé sur ${fmtNum(e.consigne)} °C` : '', e.temperature != null ? `${fmtNum(e.temperature)} °C dans le four` : '', e.porte === 'ouverte' ? 'porte ouverte' : ''].filter(Boolean).join(' · ');
}

// --- Données ---------------------------------------------------------------------
const absente = (e) => /relation|does not exist|schema cache/i.test(e?.message || '');
const enLigne = () => typeof navigator === 'undefined' || navigator.onLine !== false;
const appeler = (action, corps = {}) => Foyer.invoke('electromenager', { action, ...corps });
const trier = (l) => [...l].sort((a, b) => DEFS[a.marque].ordre - DEFS[b.marque].ordre);
function garder(l) { appareils = trier(l); cache.set('appareils', appareils.map(({ erreur: _e, ...a }) => a)); }
const remplacer = (a) => garder([...appareils.filter((x) => x.marque !== a.marque), a]);

async function charger(force, { horsLigne } = {}) {
  appareils = cache.get('appareils', []);
  if (horsLigne || !enLigne()) return;
  const { data, error } = await db.from('electro_appareils').select('marque, nom, modele, commandes, statut, etat, etat_le').eq('foyer_id', foyer());
  if (error) { if (absente(error)) { appareils = []; return; } throw error; }
  garder(data || []);
}
async function lire(force) {
  if (!appareils.some((a) => a.statut === 'ok') || lecture || occupe || !enLigne()) return;
  lecture = true; dernierEssai = Date.now();
  try {
    const r = await appeler('lire', { force: !!force });
    // Une commande partie entre-temps a un état plus frais : on garde le sien.
    if (!occupe) garder(r.appareils);
  } catch (e) { if (force) toast(e.message); } finally { lecture = false; }
  redessiner();
}
function redessiner() {
  if (typeof document === 'undefined' || sheets.length) return;
  // Pas de redessin pendant la saisie des codes.
  if (state.tab === 'electromenager') { if (!ouvert) render(); return; }
  const el = $('[data-acc-electro]');
  if (el) el.outerHTML = carteAccueil();
}
const affiche = () => (state.tab === 'electromenager' || state.tab === 'accueil') && typeof document !== 'undefined' && !document.hidden;
function relire() { if (affiche() && Date.now() - dernierEssai > (state.tab === 'accueil' ? 60e3 : 25e3)) lire(false); }
function programmer() {
  setTimeout(relire, 0);
  if (minuteur) return;
  minuteur = setInterval(() => {
    if (state.tab !== 'electromenager' && state.tab !== 'accueil') { clearInterval(minuteur); minuteur = null; return; }
    relire();
  }, 10e3);
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', relire);

async function commander(marque, nom) {
  if (occupe) return;
  if (!enLigne()) { toast(`Il faut une connexion internet pour commander ${DEFS[marque].le}.`); return; }
  occupe = `${marque}:${nom}`; render();
  try {
    const r = await appeler('commande', { marque, nom });
    remplacer(r.appareil);
    if (r.confirme) toast(nom === 'START' ? 'Le lave-vaisselle démarre' : marque === 'electrolux' ? 'Le four est arrêté' : 'Le lave-vaisselle est arrêté');
    else toast(marque === 'electrolux' ? 'Arrêt demandé, mais le four ne l\'a pas confirmé. Va vérifier sur place.' : 'Commande envoyée, sans confirmation. Vérifie l\'appareil avant de recommencer.');
  } catch (e) { toast(marque === 'electrolux' ? `${e.message} Va vérifier le four sur place.` : e.message); }
  occupe = ''; render();
}

// --- Écran --------------------------------------------------------------------------
const lien = (url, texte) => `<a href="${url}" target="_blank" rel="noopener">${texte}</a>`;
function formulaire(marque) {
  const d = DEFS[marque];
  const etapes = marque === 'electrolux'
    ? [`Ouvre ${lien('https://developer.electrolux.one', 'developer.electrolux.one')} et connecte-toi avec le compte de l'application Electrolux.`, 'Crée une clé d\'API (« API key »), puis copie-la ci-dessous.', 'Génère les jetons, puis copie le « refresh token » ci-dessous.']
    : [`Ouvre ${lien('https://connect-pat.lgthinq.com', 'connect-pat.lgthinq.com')} et connecte-toi avec le compte de l'application ThinQ.`, 'Touche « Add new token », donne-lui un nom et coche toutes les autorisations.', 'Crée le jeton, puis copie-le ci-dessous.'];
  const champ = (nom, texte) => `<label class="field"><span>${texte}</span><input class="input" name="${nom}" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>`;
  return `<ol class="elm-etapes">${etapes.map((e) => `<li>${e}</li>`).join('')}</ol>
    <form class="stack" data-form="electromenager-lier" data-marque="${marque}">
      ${marque === 'electrolux' ? champ('cle', 'Clé d\'API') + champ('jeton', 'Jeton de renouvellement (refresh token)') : champ('jeton', 'Jeton personnel')}
      <p class="small elm-alerte" data-erreur hidden></p>
      <button class="btn primary block">Relier ${d.le}</button>
    </form>
    <p class="muted small">${d.nom === 'Four' ? 'Le four' : 'Le lave-vaisselle'} doit déjà être connecté dans l'application ${marque === 'lg' ? 'ThinQ' : 'Electrolux'}. Les codes sont gardés chiffrés sur le serveur de Tribu. Ne les envoie à personne.</p>`;
}
function bloc(marque) {
  const d = DEFS[marque];
  const a = appareils.find((x) => x.marque === marque);
  const titre = `<h3 class="elm-titre">${d.ico} ${d.nom}</h3>`;
  if (!a || a.statut !== 'ok') {
    const texte = a ? `La liaison avec ${d.marque} a expiré : il faut créer de nouveaux codes. Les alertes sont suspendues.` : `Relie ${d.le} ${d.marque} pour voir où il en est et être prévenu à la fin.`;
    return `<section class="card elm-bloc">${titre}<p class="small">${texte}</p>${ouvert === marque ? formulaire(marque) : `<button class="btn primary" data-act="electromenager-ouvrir" data-marque="${marque}">${a ? 'Relier de nouveau' : `Relier ${d.le}`}</button>`}
      ${a ? `<button class="btn small" data-act="electromenager-delier" data-marque="${marque}">Délier</button>` : ''}</section>`;
  }
  const e = a.etat;
  const lu = a.etat_le ? `lu à ${heureCourte(a.etat_le)}` : '';
  const pied = `<div class="row small"><span class="elm-doux grow">${esc([d.marque, a.modele, lu].filter(Boolean).join(' · '))}</span><button class="btn small" data-act="electromenager-delier" data-marque="${marque}">Délier</button></div>`;
  if (!e) return `<section class="card elm-bloc">${titre}<p class="small">${esc(a.erreur || 'Lecture de l\'état…')}</p>${pied}</section>`;
  const p = e.enLigne ? progres(e) : null;
  const boutons = commandesPossibles(a).map((c) => `<button class="btn ${c.nom === 'START' ? 'primary' : ''}" data-act="electromenager-commande" data-marque="${marque}" data-nom="${c.nom}" ${occupe ? 'disabled' : ''}>${occupe === `${marque}:${c.nom}` ? 'Envoi…' : c.texte}</button>`).join('');
  const distance = marque === 'lg' && e.enLigne && e.phase === 'pret' && a.commandes?.includes('START') && e.distance === false;
  return `<section class="card elm-bloc ${e.enLigne && ACTIFS.includes(e.phase) ? 'elm-actif' : ''}">${titre}
    <p class="elm-gros">${esc(e.enLigne ? e.libelle : e.phase === 'fini' ? e.libelle : 'Hors ligne')}</p>
    ${e.enLigne ? `${resumeTemps(e) ? `<p>${esc(resumeTemps(e))}</p>` : ''}${mesures(e) ? `<p class="small">${esc(mesures(e))}</p>` : ''}`
    : e.phase !== 'fini' ? `<p class="small elm-alerte">${marque === 'electrolux' ? 'Tribu ne peut pas savoir si le four chauffe : vérifie sur place.' : 'Le lave-vaisselle ne répond pas.'}</p>${e.phase !== 'inconnu' ? `<p class="small elm-doux">Dernier état connu : ${esc(e.libelle.toLowerCase())}.</p>` : ''}` : ''}
    ${p != null ? `<div class="elm-progres" role="progressbar" aria-valuenow="${p}" aria-valuemin="0" aria-valuemax="100" aria-label="Avancement"><i style="width:${p}%"></i></div>` : ''}
    ${e.enLigne ? (e.alertes || []).map((x) => `<p class="small elm-alerte">${esc(x)}</p>`).join('') : ''}
    ${boutons ? `<div class="elm-boutons">${boutons}</div>` : ''}
    ${distance ? '<p class="small elm-doux">Pour le démarrer d\'ici, active d\'abord « Démarrage à distance » sur le lave-vaisselle.</p>' : ''}
    ${a.erreur ? `<p class="small elm-alerte">${esc(a.erreur)}</p>` : ''}${pied}</section>`;
}
function rendu() {
  programmer();
  return `<div class="elm">${Object.keys(DEFS).map(bloc).join('')}
    <p class="small elm-doux elm-note">Le foyer est prévenu à la fin, avec jusqu'à cinq minutes de retard : garde la minuterie du four. Par sécurité, Tribu peut arrêter le four mais jamais l'allumer.</p></div>`;
}

// Carte de l'Accueil : seulement quand un appareil tourne, a fini, ou demande quelque chose.
function carteAccueil() {
  if (!appareils.length) return '';
  programmer();
  const l = appareils.filter((a) => a.statut !== 'ok' || (a.etat && (ACTIFS.includes(a.etat.phase) || a.etat.phase === 'fini')));
  if (!l.length) return '<span hidden data-acc-electro></span>';
  return `<section class="card acc-carte acc-d-electro" data-acc-electro>
    <button class="acc-tete" data-act="tab" data-tab="electromenager"><span class="acc-ico">${ICO}</span><h2>Électroménager</h2><span class="acc-voir">${ICON.next}</span></button>
    ${l.map((a) => {
    const e = a.etat, d = DEFS[a.marque];
    if (a.statut !== 'ok') return `<p class="small acc-alerte">${d.nom} à relier de nouveau</p>`;
    const flou = !e.enLigne && e.phase !== 'fini';
    return `<div class="elm-acc"><b>${d.nom}</b><span class="${e.phase === 'alarme' || flou ? 'acc-alerte' : ''}">${esc(flou ? 'Hors ligne, état inconnu' : [e.libelle, resumeTemps(e)].filter(Boolean).join(' · '))}</span></div>`;
  }).join('')}</section>`;
}

Modules.register({
  id: 'electromenager',
  onglet: 'plus',
  segment: 'Électroménager',
  ordre: 6.7,
  icone: ICO,
  description: 'Four et lave-vaisselle : temps restant, arrêt et alertes',
  libelle: 'Électroménager',
  notifications: [
    { type: 'electro_fini', libelle: 'Électroménager : terminé', description: 'Quand le four ou le lave-vaisselle a fini.' },
    { type: 'electro_alerte', libelle: 'Électroménager : problème', description: 'Erreur, alarme, liquide de rinçage, liaison à refaire.' },
  ],
  charger,
  rendu,
  actions: {
    'electromenager-ouvrir': (b) => { ouvert = b.dataset.marque; render(); },
    'electromenager-commande': async (b) => {
      const { marque, nom } = b.dataset;
      const question = nom === 'START' ? 'Démarrer le lave-vaisselle ? Vérifie que la vaisselle et le détergent sont en place.' : marque === 'electrolux' ? 'Arrêter le four ? La cuisson en cours sera interrompue.' : 'Arrêter le lave-vaisselle ?';
      if (await confirmSheet(question, nom === 'START' ? 'Démarrer' : 'Arrêter', nom !== 'START')) commander(marque, nom);
    },
    'electromenager-delier': async (b) => {
      const { marque } = b.dataset;
      if (!(await confirmSheet(`Délier ${DEFS[marque].le} ? Tribu oubliera ses codes et n'enverra plus d'alerte.`, 'Délier'))) return;
      try { await appeler('delier', { marque }); garder(appareils.filter((a) => a.marque !== marque)); ouvert = null; render(); toast('Appareil délié'); } catch (e) { fail(e); }
    },
  },
  expose: { carteAccueil, duree, resumeTemps, progres, commandesPossibles, mesures },
});

if (typeof document !== 'undefined') {
  document.addEventListener('submit', async (ev) => {
    const f = ev.target;
    if (f.dataset?.form !== 'electromenager-lier') return;
    ev.preventDefault();
    const { marque } = f.dataset;
    const btn = $('button', f), err = $('[data-erreur]', f), texte = btn.textContent;
    btn.disabled = true; btn.textContent = `Connexion à ${DEFS[marque].marque}…`; err.hidden = true;
    try {
      const r = await appeler('lier', { marque, jeton: f.jeton.value.trim(), ...(f.cle ? { cle: f.cle.value.trim() } : {}) });
      ouvert = null; remplacer(r.appareil); render(); toast(`${DEFS[marque].nom} relié`);
    } catch (e) { btn.disabled = false; btn.textContent = texte; err.textContent = e.message; err.hidden = false; }
  });
}
