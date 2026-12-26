// Module « Recettes » (onglet Cuisine) : recettes du catalogue Monsieur Cuisine et recettes de sites converties pour le robot.
//  • Choisir : recherche (sans accents), catégories, recettes bébé par âge, fiche avec les réglages du robot.
//  • À envoyer : la liste commune du foyer (mc_envois) ; « Envoyer vers Monsieur Cuisine » appelle la fonction serveur
//    monsieur-cuisine (action « envoyer »), qui crée les recettes en privé dans le compte relié (liaison Lidl déjà en place).
//  • La fiche règle les portions (4 au départ), planifie un repas (module cuisine-mc, table repas_prevus) ou ajoute la recette aux
//    courses. Une recette de site planifiée est envoyée d'elle-même dans le compte ; celles de Monsieur Cuisine y sont déjà.
// Catalogue à usage personnel : réservé aux foyers inscrits dans mc_catalogue_acces (migration 2026-12-20_recettes-mc.sql) ;
// les recettes ne sont jamais dans le dépôt (chargées par tools/importer-recettes-mc.py).
const cache = Modules.cache('recettes-mc');

let acces = false;             // le foyer voit le catalogue
let envois = new Map();        // recette_id → { statut, erreur, titre, image, ajoutee_le }
let relie = false;             // Monsieur Cuisine est relié (mc_connexions)
let cible = null;              // { date, moment } : repas à remplir, choisi dans l'écran Repas
const ui = { vue: 'choisir', q: '', type: '', origine: '', age: 4, page: 0, fin: false, rows: [], charge: false, erreur: '', envoi: null, bilan: null };
let minuteur = null;
let jeton = 0;                 // ignore les réponses d'une recherche dépassée

const PAGE = 30;
const LISTE = 'id,titre,source,image,note,avis,score,total_min,categories,bebe,age_min,age_max';
const ICO = I('<path d="M6 13.9A4 4 0 1 1 8.6 6.1a5 5 0 0 1 6.8 0A4 4 0 1 1 18 13.9V20H6z"/><path d="M6 17h12"/>');

const ORIGINES = ['Monsieur Cuisine', 'Membres Monsieur Cuisine', 'Marmiton', 'Cuisine AZ', 'Ptitchef', 'Journal des Femmes', '750g'];
const cuisine = () => Modules.get('cuisine-mc')?.expose;

// --- Fonctions pures (testées) ----------------------------------------------
const CATEGORIES = { 259: 'Plats', 339: 'Entrées', 227: 'Soupes', 243: 'Accompagnements', 283: 'One-pot', 583: 'Végétarien', 315: 'Au four',
  219: 'Sauces', 251: 'Snacks', 307: 'Desserts', 323: 'Petit-déjeuner', 275: 'Boissons', 347: 'Confitures' };
const PROGRAMMES = { kneading: 'Pétrir', cooking_eggs: 'Œufs', kneading_solid_dough: 'Pâte ferme', kneading_soft_dough: 'Pâte molle', kneading_liquid_dough: 'Pâte liquide', steaming: 'Vapeur',
  roasting: 'Saisir', slow_cooking: 'Mijoter', rice_cooking: 'Riz', turbo: 'Turbo', fermentation: 'Fermenter', puree: 'Mixer', smoothie: 'Smoothie',
  sous_vide: 'Sous-vide', food_processor: 'Trancheuse-râpe' };
const AGES = [[0, 0, 'Tous âges'], [4, 8, '4 à 8 mois'], [8, 12, '8 à 12 mois'], [12, 18, '12 à 18 mois'], [18, 36, '18 mois à 3 ans']];
const ETATS = { a_envoyer: 'À envoyer', envoi: 'Envoi…', envoyee: 'Envoyée', erreur: 'Erreur' };

// Espaces insécables : « 1 h 15 » ne se coupe pas en fin de ligne.
const duree = (m) => (!m ? '' : m >= 60 ? `${Math.floor(m / 60)}\u00a0h${m % 60 ? `\u00a0${String(m % 60).padStart(2, '0')}` : ''}` : `${m}\u00a0min`);
const secondes = (t) => (t >= 60 ? `${Math.floor(t / 60)} min${t % 60 ? ` ${t % 60} s` : ''}` : `${t} s`);

// Réglage du robot d'une étape → libellés courts (« 4 min », « 100 °C », « vit. 1 », « sens inverse »).
function reglage(m) {
  if (!m || typeof m !== 'object') return [];
  const ds = Array.isArray(m.deviceSettings) ? m.deviceSettings : [];
  if (m.type === 'scale') return ['Balance', `${ds[0]?.weight ?? '?'} g`];
  if (m.type === 'cooking_eggs') {
    const o = m.modeSetting || ds[0] || {};
    return ['Cuire des œufs', o.texture === 'soft' ? 'mollets' : 'durs', `taille ${({ small: 'S', large: 'L' })[o.size] || 'M'}`];
  }
  return ds.flatMap((d, i) => {
    const p = i ? ['puis'] : [];
    if (m.type !== 'customized') p.push(PROGRAMMES[m.type] || m.type);
    if (d.time) p.push(secondes(d.time));
    if (d.temperature) p.push(`${d.temperature} °C`);
    if (d.speed) p.push(`vit. ${d.speed}`);
    if (d.clockwise === false) p.push('sens inverse');
    return p;
  });
}
// Mots de la recherche, simplifiés comme la colonne mc_catalogue.recherche (sans accents ni caractères spéciaux de filtre).
const motsRecherche = (q) => sansAccents(String(q || '').replace(/œ/gi, 'oe').replace(/æ/gi, 'ae'))
  .replace(/[%_,()*\\.:"'’]/g, ' ').split(/\s+/).filter((w) => w.length > 1).slice(0, 5);
// Ligne d'information sous le titre d'une recette.
function infoRecette(r) {
  const p = [];
  if (r.bebe) p.push(`${r.age_min ?? '?'} à ${r.age_max ?? '?'}\u00a0mois`);
  else if (r.note) p.push(`★\u00a0${String(Number(r.note).toFixed(1)).replace('.', ',')} (${r.avis}\u00a0avis)`);
  if (r.total_min) p.push(duree(r.total_min));
  return p.join(' · ');
}
const aEnvoyer = (liste) => liste.filter((e) => e.statut === 'a_envoyer' || e.statut === 'erreur');

// --- Données -----------------------------------------------------------------
const absente = (e) => /does not exist|schema cache|relation .* not/i.test(e?.message || '');
async function chargerEnvois() {
  const { data, error } = await db.from(T.mc_envois).select('recette_id,statut,erreur,ajoutee_le,mc_catalogue(titre,image)').eq('foyer_id', foyer()).order('ajoutee_le');
  if (error) throw error;
  envois = new Map(data.map((e) => [e.recette_id, { statut: e.statut, erreur: e.erreur, ajoutee_le: e.ajoutee_le, titre: e.mc_catalogue?.titre || e.recette_id, image: e.mc_catalogue?.image || '' }]));
  enregistrer();
}
function enregistrer() { cache.set('etat', { acces, relie, envois: [...envois] }); }

async function chargerPage() {
  const n = ++jeton;
  let q = db.from(T.mc_catalogue).select(LISTE).order('score', { ascending: false, nullsFirst: false }).range(ui.page * PAGE, ui.page * PAGE + PAGE - 1);
  for (const w of motsRecherche(ui.q)) q = q.ilike('recherche', `%${w}%`);
  if (ui.type === 'bebe') {
    q = q.eq('bebe', true);
    const [a, b] = AGES[ui.age] || AGES[0];
    if (b) q = q.lte('age_min', b - 1).gte('age_max', a);
  } else {
    q = q.eq('bebe', false);
    if (ui.type) q = q.contains('categories', [Number(ui.type)]);
    if (ui.origine) q = q.eq('source', ui.origine);
  }
  const { data, error } = await q;
  if (n !== jeton) return false;
  if (error) throw error;
  ui.rows.push(...data);
  ui.fin = data.length < PAGE;
  return true;
}
async function relancer() {
  ui.page = 0; ui.rows = []; ui.fin = false; ui.erreur = ''; ui.charge = true;
  majListe();
  try { if (await chargerPage()) ui.charge = false; } catch (e) { ui.charge = false; ui.erreur = e.message; }
  majListe();
}

async function charger(force, { horsLigne } = {}) {
  if (horsLigne) {
    const c = cache.get('etat', null);
    if (c) { acces = c.acces; relie = c.relie; envois = new Map(c.envois || []); }
    return;
  }
  const a = await db.from(T.mc_catalogue_acces).select('foyer_id').eq('foyer_id', foyer()).maybeSingle();
  if (a.error && !absente(a.error)) throw a.error;
  acces = !!a.data;
  if (!acces) { envois = new Map(); enregistrer(); return; }
  const c = await db.from('mc_connexions').select('statut').eq('foyer_id', foyer()).maybeSingle();
  relie = ['ok', 'erreur'].includes(c.data?.statut);
  await chargerEnvois();
  if (force || !ui.rows.length) await relancer();
}

// --- Rendu -------------------------------------------------------------------
const vignette = (src, classe) => (safeUrl(src)
  ? `<img class="${classe}" src="${esc(safeUrl(src))}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'${classe} rmc-vide'}))">`
  : `<span class="${classe} rmc-vide"></span>`);

function carte(r) {
  const e = envois.get(r.id);
  const pastille = e ? `<span class="rmc-pastille" data-etat="${esc(e.statut)}">${e.statut === 'envoyee' ? 'Envoyée' : 'Choisie'}</span>` : '';
  return `<button class="rmc-carte" data-act="rmc-fiche" data-id="${esc(r.id)}">${vignette(r.image, 'rmc-photo')}${pastille}
    <span class="rmc-carte-txt"><b>${esc(r.titre)}</b><span class="muted small">${esc(infoRecette(r))}</span></span></button>`;
}
function htmlListe() {
  if (ui.erreur) return `<p class="muted rmc-msg">Chargement impossible : ${esc(ui.erreur)}</p>`;
  if (!ui.rows.length) return `<p class="muted rmc-msg">${ui.charge ? 'Chargement…' : 'Aucune recette ne correspond.'}</p>`;
  return `<div class="rmc-grille">${ui.rows.map(carte).join('')}</div>
    ${ui.fin ? '' : `<button class="btn block rmc-plus" data-act="rmc-plus" ${ui.charge ? 'disabled' : ''}>${ui.charge ? 'Chargement…' : 'Voir plus de recettes'}</button>`}`;
}
// Mise à jour de la seule liste (la recherche garde le clavier ouvert).
function majListe() {
  const l = document.querySelector('[data-rmc-liste]');
  if (l) l.innerHTML = htmlListe();
}

const quandTexte = ({ date, moment }) => `${isoToDate(date).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })}, ${moment}`;
// Depuis l'écran Repas : choisir la recette d'un jour et d'un moment précis.
function choisirPour(date, moment) {
  cible = { date, moment };
  ui.vue = 'choisir';
  switchTab('recettes-mc');
}

function vueChoisir() {
  const options = [['', 'Toutes les recettes'], ['bebe', 'Bébé'], ...Object.entries(CATEGORIES)];
  return `${cible ? `<div class="card rmc-cible"><span class="grow">Repas du <b>${esc(quandTexte(cible))}</b> : choisissez une recette.</span><button class="btn small" data-act="rmc-cible-annuler">Annuler</button></div>` : ''}<div class="rmc-filtres">
      <label class="rmc-cherche">${ICON.search}<input class="input" type="search" id="rmc-q" placeholder="Rechercher une recette" value="${esc(ui.q)}" enterkeyhint="search" autocomplete="off"></label>
      <select class="input" id="rmc-type" aria-label="Catégorie">${options.map(([v, l]) => `<option value="${v}" ${ui.type === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
      ${ui.type !== 'bebe' ? `<select class="input" id="rmc-origine" aria-label="Origine"><option value="">Toutes les origines</option>${ORIGINES.map((o) => `<option ${ui.origine === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>` : ''}
      ${ui.type === 'bebe' ? `<select class="input" id="rmc-age" aria-label="Âge">${AGES.map((a, i) => `<option value="${i}" ${ui.age === i ? 'selected' : ''}>${a[2]}</option>`).join('')}</select>` : ''}
    </div>
    ${ui.type === 'bebe' ? '<p class="muted small rmc-note">Recettes bébé : sans sel, sans sucre ni miel ajoutés ; viande, poisson et œuf cuits à cœur.</p>' : ''}
    <div data-rmc-liste>${htmlListe()}</div>`;
}

function vueEnvoi() {
  const liste = [...envois.entries()].map(([id, e]) => ({ id, ...e }));
  const attente = aEnvoyer(liste);
  const envoyees = liste.filter((e) => e.statut === 'envoyee');
  const ligne = (e) => `<div class="rmc-ligne">${vignette(e.image, 'rmc-mini')}
      <button class="rmc-ligne-txt" data-act="rmc-fiche" data-id="${esc(e.id)}"><b>${esc(e.titre)}</b>${e.erreur ? `<span class="small rmc-err">${esc(e.erreur)}</span>` : ''}</button>
      <span class="rmc-etat" data-etat="${esc(e.statut)}">${ETATS[e.statut] || e.statut}</span>
      ${e.statut === 'envoi' ? '' : `<button class="icon-btn" data-act="rmc-retirer" data-id="${esc(e.id)}" aria-label="Retirer ${esc(e.titre)} de la liste">${ICON.close}</button>`}</div>`;
  const enCours = ui.envoi;
  const bilan = ui.bilan;
  return `${relie ? '' : `<div class="card rmc-carte-info"><p><b>Monsieur Cuisine n'est pas relié.</b> L'envoi utilise la liaison de votre compte : reliez-le une fois, puis revenez ici.</p>
      <button class="btn block" data-act="mc-sheet">Relier Monsieur Cuisine</button></div>`}
    ${bilan ? `<div class="card rmc-carte-info ${bilan.erreurs ? 'rmc-bilan-err' : ''}"><p>${esc(bilan.texte)}</p></div>` : ''}
    <section class="card rmc-bloc">
      <h3>À envoyer${attente.length ? ` <span class="muted">(${attente.length})</span>` : ''}</h3>
      ${attente.length || liste.some((e) => e.statut === 'envoi') ? liste.filter((e) => e.statut !== 'envoyee').map(ligne).join('')
        : '<p class="muted small">Aucune recette en attente. Choisissez-en dans « Choisir » : toute la famille partage cette liste.</p>'}
      <button class="btn primary block rmc-envoyer" data-act="rmc-envoyer" ${attente.length && relie && !enCours ? '' : 'disabled'}>
        ${enCours ? `Envoi en cours… ${enCours.faites} envoyée${enCours.faites > 1 ? 's' : ''}` : `Envoyer vers Monsieur Cuisine${attente.length ? ` (${attente.length})` : ''}`}</button>
      <p class="muted small">Les recettes sont créées en privé dans votre compte, avec leur photo et les réglages du robot. Elles arrivent sur le robot à sa prochaine synchronisation. Une recette planifiée dans « Repas » est envoyée d'elle-même : inutile de la mettre ici.</p>
    </section>
    ${envoyees.length ? `<section class="card rmc-bloc"><h3>Déjà envoyées <span class="muted">(${envoyees.length})</span></h3>
      ${envoyees.map(ligne).join('')}
      <button class="btn block" data-act="rmc-nettoyer">Retirer les recettes envoyées de la liste</button></section>` : ''}`;
}

function rendu() {
  if (!acces) return `<div class="empty">${ICO}<p>Le catalogue de recettes n'est pas ouvert à ce foyer.</p></div>`;
  const n = aEnvoyer([...envois.values()]).length;
  const seg = `<div class="seg seg2 rmc-seg" role="group">${[['choisir', 'Choisir'], ['envoi', `À envoyer${n ? ` (${n})` : ''}`]]
    .map(([v, l]) => `<button data-act="rmc-vue" data-v="${v}" aria-pressed="${ui.vue === v}">${esc(l)}</button>`).join('')}</div>`;
  if (state.offline && !ui.rows.length && ui.vue === 'choisir') return `<div class="rmc">${seg}<p class="muted rmc-msg">Le catalogue s'affiche quand le réseau revient.</p></div>`;
  return `<div class="rmc">${seg}${ui.vue === 'envoi' ? vueEnvoi() : vueChoisir()}</div>`;
}

// Étapes avec les réglages du robot (aussi utilisé par la fiche d'un repas).
const htmlEtapes = (etapes) => `<ol class="rmc-etapes">${etapes.map((s) => {
  const p = reglage(s[2]);
  return `<li><b>${esc(s[0])}</b><span>${esc(s[1])}</span>${p.length ? `<span class="rmc-reglage">${p.map((x) => `<span>${esc(x)}</span>`).join('')}</span>` : ''}</li>`;
}).join('')}</ol>`;

// --- Fiche d'une recette -----------------------------------------------------
async function ouvrirFiche(id) {
  const el = openSheet('<div data-rmc-fiche><div class="spinner"></div></div>', { full: true });
  const { data: r, error } = await db.from(T.mc_catalogue).select('*').eq('id', id).maybeSingle();
  const zone = $('[data-rmc-fiche]', el);
  if (!zone) return;
  if (error || !r) { zone.innerHTML = `${sheetHead('Recette')}<p class="muted">Recette introuvable${error ? ` : ${esc(error.message)}` : ''}.</p>`; return; }
  const C = cuisine();
  const rec = C.recetteCatalogue(r);
  const deMc = !!r.mc_id;
  let portions = C.portionsDefaut(rec);
  const dessiner = () => {
    const e = envois.get(id);
    const f = C.facteur(rec, portions);
    const etapes = Array.isArray(r.etapes) ? r.etapes : [];
    const meta = [r.prep_min ? `prépa ${duree(r.prep_min)}` : '', r.total_min ? `total ${duree(r.total_min)}` : ''].filter(Boolean);
    const planif = C.planningDisponible();
    zone.innerHTML = `
      <div class="sheet-head"><button class="icon-btn" data-act="close-sheet" aria-label="Retour">${ICON.back}</button><h2>${esc(r.titre)}</h2></div>
      ${safeUrl(r.image) ? `<img class="detail-cover" src="${esc(safeUrl(r.image))}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
      <p class="muted small rmc-meta">${esc([infoRecette({ ...r, total_min: null }), ...meta].filter(Boolean).join(' · '))}<br>
        ${esc(r.source)}${safeUrl(r.url) ? ` · <a href="${esc(safeUrl(r.url))}" target="_blank" rel="noopener">recette d'origine</a>` : ''}</p>
      ${r.bebe ? '<p class="small rmc-note">Sans sel ni sucre ajoutés. Adaptez la texture à l\'âge de l\'enfant (indiqué dans les étapes).</p>' : ''}
      ${C.htmlPortions(portions, rec.unite_portion)}
      <h3>Ingrédients</h3>
      ${r.deduits ? '<p class="muted small rmc-note">Liste relevée dans les étapes : Monsieur Cuisine ne la donne pas pour cette recette. À relire avant les courses.</p>' : ''}
      <ul class="rmc-ings">${rec.ingredients.map((g) => `<li><span class="rmc-q">${esc(C.quantitePour(g, f))}</span>${g.nom ? esc(g.nom) : '<span class="muted">Ingrédient sans nom : voir les étapes</span>'}</li>`).join('')}</ul>
      <h3>Étapes</h3>
      ${rec.portions && portions !== rec.portions ? `<p class="muted small rmc-note">Les étapes et le robot gardent les quantités d'origine, pour ${rec.portions} ${esc(rec.unite_portion || 'portions')}.</p>` : ''}
      ${htmlEtapes(etapes)}
      ${deMc ? '' : e?.statut === 'envoi' ? '<button class="btn block" disabled>Envoi en cours…</button>'
        : `<button class="btn block" data-act="rmc-basculer" data-id="${esc(id)}">${e ? (e.statut === 'envoyee' ? 'Déjà dans Monsieur Cuisine · retirer de la liste d\'envoi' : 'Retirer de la liste d\'envoi') : 'Envoyer sans planifier (liste d\'envoi)'}</button>`}
      <div class="rmc-bas">${planif ? `<button class="btn primary" data-x="planifier">${cible ? `Prévoir ${esc(isoToDate(cible.date).toLocaleDateString('fr-FR', { weekday: 'long' }))} ${cible.moment}` : 'Planifier'}</button>` : ''}
        <button class="btn ${planif ? '' : 'primary'}" data-x="courses">${ICON.cart} Aux courses</button></div>`;
  };
  el.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-x]');
    if (!b) return;
    const x = b.dataset.x;
    if (x === 'moins' || x === 'plus') { portions = Math.max(1, Math.min(50, portions + (x === 'plus' ? 1 : -1))); dessiner(); }
    if (x === 'courses') {
      if (state.offline) { toast('Hors ligne : réessayez quand le réseau revient'); return; }
      b.disabled = true;
      try { await C.ajouterRecetteAuxCourses(r, portions); } catch (err) { fail(err); }
      b.disabled = false;
    }
    if (x === 'planifier') {
      if (!cible) { feuillePlanifier(r, portions); return; }
      b.disabled = true;
      const quand = cible;
      try { await C.planifier(r, { ...quand, portions }); cible = null; closeSheet(); toast(`Prévu ${quandTexte(quand)}`); switchTab('planning'); } catch (err) { b.disabled = false; fail(err); }
    }
  });
  dessiner();
  el.rmcRedessiner = dessiner;
}

// Choix du jour et du moment (sans passer par l'écran Repas).
function feuillePlanifier(r, portions) {
  const C = cuisine();
  const auj = isoDate(new Date());
  let moment = 'soir';
  const el = openSheet(`${sheetHead('Planifier')}<form class="stack"><p><b>${esc(r.titre)}</b> <span class="muted">· ${portions} ${esc(r.unite_portion || 'portions')}</span></p>
    <label class="field"><span>Jour</span><input class="input" type="date" name="date" min="${auj}" value="${auj}" required></label>
    <div class="field"><span>Repas</span><div class="seg seg2">${Object.entries(C.MOMENTS).map(([k, l]) => `<button type="button" data-m="${k}" aria-pressed="${k === moment}">${l}</button>`).join('')}</div></div>
    <button class="btn primary block">Ajouter au planning</button></form>`);
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    moment = b.dataset.m;
    for (const x of el.querySelectorAll('[data-m]')) x.setAttribute('aria-pressed', String(x === b));
  });
  $('form', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const quand = { date: e.target.date.value, moment };
    const bouton = $('.btn.primary', el);
    bouton.disabled = true;
    try { await C.planifier(r, { ...quand, portions }); closeSheet(); toast(`Prévu ${quandTexte(quand)}`); render(); } catch (err) { bouton.disabled = false; fail(err); }
  });
}

// --- Actions -----------------------------------------------------------------
async function basculer(id, titre) {
  if (state.offline) { toast('Hors ligne : réessayez quand le réseau revient'); return; }
  try {
    if (envois.has(id)) {
      const { error } = await db.from(T.mc_envois).delete().eq('foyer_id', foyer()).eq('recette_id', id);
      if (error) throw error;
      toast('Retirée de la liste');
    } else {
      const { error } = await db.from(T.mc_envois).insert({ recette_id: id });
      if (error) throw error;
      toast('Ajoutée à la liste Monsieur Cuisine');
    }
    await chargerEnvois();
  } catch (e) { fail(e); }
  topSheet()?.rmcRedessiner?.();
  render();
}

async function envoyer() {
  if (ui.envoi) return;
  if (state.offline) { toast('Hors ligne : réessayez quand le réseau revient'); return; }
  ui.envoi = { faites: 0, erreurs: 0, photos: 0 };
  ui.bilan = null;
  render();
  let erreur = '';
  try {
    for (let i = 0; i < 50; i++) {
      const r = await Foyer.invoke('monsieur-cuisine', { action: 'envoyer' });
      ui.envoi.faites += r.envoyees || 0;
      ui.envoi.erreurs += r.erreurs || 0;
      ui.envoi.photos += (r.resultats || []).filter((x) => x.ok && x.photo_generee).length;
      await chargerEnvois().catch(() => {});
      render();
      if (!r.reste || !((r.envoyees || 0) + (r.erreurs || 0))) break;
    }
  } catch (e) { erreur = e.message || String(e); }
  const { faites, erreurs, photos } = ui.envoi;
  ui.envoi = null;
  const morceaux = [];
  if (faites) morceaux.push(`${faites} recette${faites > 1 ? 's' : ''} envoyée${faites > 1 ? 's' : ''} dans Monsieur Cuisine${photos ? ` (${photos} avec une photo de remplacement)` : ''}.`);
  if (erreurs) morceaux.push(`${erreurs} en erreur : le détail est sous chaque recette ; un nouvel appui sur « Envoyer » les retente.`);
  if (erreur) morceaux.push(`Envoi interrompu : ${erreur}`);
  if (!morceaux.length) morceaux.push('Rien à envoyer.');
  ui.bilan = { texte: morceaux.join(' '), erreurs: !!(erreurs || erreur) };
  await chargerEnvois().catch(() => {});
  if (erreur && /reli|liaison|reconnect/i.test(erreur)) relie = false;
  render();
  toast(faites ? `${faites} recette${faites > 1 ? 's' : ''} envoyée${faites > 1 ? 's' : ''}` : erreur ? 'Envoi interrompu' : erreurs ? 'Envoi en erreur' : 'Rien à envoyer');
}

Modules.register({
  id: 'recettes-mc',
  onglet: 'cuisine',
  segment: 'Recettes',
  ordre: 15,
  icone: ICO,
  libelle: 'Recettes',
  tables: { mc_catalogue: 'mc_catalogue', mc_catalogue_acces: 'mc_catalogue_acces', mc_envois: 'mc_envois' },
  visible: () => acces,
  charger,
  rendu,
  actions: {
    'rmc-cible-annuler': () => { cible = null; switchTab('planning'); },
    'rmc-vue': (b) => {
      ui.vue = b.dataset.v;
      render();
      // La liste est commune : relue à chaque ouverture (un autre membre a pu en ajouter).
      if (ui.vue === 'envoi' && !state.offline) chargerEnvois().then(render).catch(() => {});
    },
    'rmc-fiche': (b) => ouvrirFiche(b.dataset.id),
    'rmc-plus': async (b) => {
      b.disabled = true; ui.page++; ui.charge = true;
      try { await chargerPage(); } catch (e) { ui.page--; toast(e.message); }
      ui.charge = false; majListe();
    },
    'rmc-basculer': (b) => basculer(b.dataset.id),
    'rmc-retirer': (b) => basculer(b.dataset.id),
    'rmc-envoyer': () => envoyer(),
    'rmc-nettoyer': async () => {
      try {
        const { error } = await db.from(T.mc_envois).delete().eq('foyer_id', foyer()).eq('statut', 'envoyee');
        if (error) throw error;
        ui.bilan = null;
        await chargerEnvois(); render(); toast('Liste nettoyée');
      } catch (e) { fail(e); }
    },
  },
  expose: { choisirPour, htmlEtapes, reglage, motsRecherche, infoRecette, aEnvoyer, duree },
});

// Recherche (sans redessiner l'écran : le clavier reste ouvert) et filtres.
document.addEventListener('input', (e) => {
  if (e.target?.id !== 'rmc-q') return;
  clearTimeout(minuteur);
  minuteur = setTimeout(() => { ui.q = e.target.value.trim(); relancer(); }, 350);
});
document.addEventListener('change', (e) => {
  const id = e.target?.id;
  if (id === 'rmc-type') { ui.type = e.target.value; render(); relancer(); }
  if (id === 'rmc-origine') { ui.origine = e.target.value; relancer(); }
  if (id === 'rmc-age') { ui.age = Number(e.target.value) || 0; relancer(); }
});
