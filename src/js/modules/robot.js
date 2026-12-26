// Module « Robot » : le robot aspirateur Dreame du foyer (L10s Pro Ultra Heat), piloté depuis Tribu par la fonction serveur « robot ».
//  • Accès non officiel au nuage Dreamehome : il peut s'interrompre sans prévenir, l'application Dreamehome reste le secours.
//  • Le mot de passe Dreamehome est envoyé une seule fois au serveur pour ouvrir la liaison ; il n'est gardé nulle part.
//  • Nettoyer : des pièces (chacune avec son mode), des zones dessinées, ou tout le logement.
//  • Programmes : enregistrés dans robot_programmes, lancés par le serveur (toutes les 5 min), même appli fermée.
//  • Une commande sans réponse du robot n'est jamais renvoyée toute seule : elle a pu passer.
const cache = Modules.cache('robot');
let cx = null;           // ligne robot_connexions (sans les jetons) ou null
let carte = null;        // carte décodée par le serveur
let carteLe = null;
let programmes = [];
let historique = null;
let vue = 'nettoyer';    // nettoyer | programmes | entretien | reglages
let quoi = 'pieces';     // pieces | zones | tout
let choix = {};          // { [pièce]: { mode, aspiration, eau, passages, trajet } }
let zones = [];          // [[x0, y0, x1, y1]] en millimètres
let general = { mode: 'aspirer', aspiration: 1, eau: 2, passages: 1, trajet: 1 };
let progCharge = null;   // programme dont on modifie le contenu
let edition = null;      // carte en cours de modification { murs, interdits, sansSerpillere, outil } ; pour couper ou réunir : + pieces, coupe
let trait = null;        // tracé en cours au doigt ou à la souris
let ordre = null;        // ordre des pièces en cours de modification
let manuel = null;       // pilotage manuel : { sens, envoi }
let occupe = '';         // libellé de la commande en cours
let lecture = false, lectureCarte = false, minuteur = null, essaiCarte = 0, essaiDetails = 0;

const ICO = I('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="9" r="2.6"/><path d="M5.5 15.5h13"/>');
const P_ASPIRER = I('<path d="M12 21a9 9 0 1 1 9-9"/><path d="M12 16a4 4 0 1 1 4-4"/><path d="M21 12v5M18.5 14.5 21 17l2-2.5"/>');
const P_PAUSE = I('<path d="M8 5v14M16 5v14"/>');
const P_JOUER = I('<path d="M7 4.5v15l12-7.5z"/>');
const P_STOP = I('<rect x="6" y="6" width="12" height="12" rx="2"/>');
const P_BASE = I('<path d="M4 11 12 4l8 7"/><path d="M6 10v10h12V10"/><path d="M10 20v-5h4v5"/>');
const MODES = [['aspirer', 'Aspirer'], ['laver', 'Laver'], ['les_deux', 'Aspirer et laver']];
const ASPIRATIONS = [[0, 'Silence'], [1, 'Standard'], [2, 'Fort'], [3, 'Turbo']];
const EAUX = [[1, 'Peu'], [2, 'Moyen'], [3, 'Beaucoup']];
const TRAJETS = [[1, 'Normal'], [2, 'Serré'], [3, 'Très serré']];
const JOURS = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];
const JOURS_LONGS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const COULEURS = { aspirer: '#C98A3C', laver: '#4F86B5', les_deux: '#3E6B3A', general: '#3E6B3A' };
const PIERRES = ['#E4DDD2', '#DAD5C8', '#E8E1D0', '#D8D8CC', '#E6D9CE'];
const libelle = (l, v) => (l.find((x) => x[0] === v) || [])[1] || '';

// --- Fonctions pures (testées) ----------------------------------------------
// « Aspirer et laver · Fort · eau moyen · 2 passages »
function resumeReglage(r) {
  if (r.mode === 'auto') return 'Automatique';
  const l = [libelle(MODES, r.mode)];
  if (r.mode !== 'laver') l.push(libelle(ASPIRATIONS, r.aspiration).toLowerCase());
  if (r.mode !== 'aspirer') l.push(`eau : ${libelle(EAUX, r.eau).toLowerCase()}`);
  if (r.mode !== 'aspirer' && r.trajet > 1) l.push(`trajet ${libelle(TRAJETS, r.trajet).toLowerCase()}`);
  if (r.passages > 1) l.push(`${r.passages} passages`);
  return l.join(' · ');
}
function resumeNettoyage(n, pieces = []) {
  if (n?.type === 'tout') return `Tout le logement · ${resumeReglage(n)}`;
  if (n?.type === 'zones') return `${n.zones.length} zone${n.zones.length > 1 ? 's' : ''} · ${resumeReglage(n)}`;
  const nom = (id) => pieces.find((p) => p.id === id)?.nom || `Pièce ${id}`;
  const parMode = MODES.map(([m, t]) => [t, (n?.pieces || []).filter((p) => p.mode === m).map((p) => nom(p.id))]).filter(([, l]) => l.length);
  return parMode.map(([t, l]) => `${t} : ${l.join(', ')}`).join(' · ');
}
// Réglage gardé par le robot pour une pièce : [aspiration, eau, passages, ordre, mode, détail].
function reglageRobot(r) {
  if (!Array.isArray(r) || r.length < 5) return null;
  const e = r[1];
  const d = Number(r[5]) || 1;
  return { mode: ['aspirer', 'laver', 'les_deux'][r[4]] || 'aspirer', aspiration: Math.min(3, Math.max(0, r[0])), eau: e >= 5 ? (e < 6 ? 1 : e > 26 ? 3 : 2) : Math.min(3, Math.max(1, e - 1)), passages: Math.min(3, Math.max(1, r[2])), trajet: Math.min(3, Math.max(1, d & 15)) };
}
function resumeHoraire(p) {
  if (!p.heure || !p.jours?.length) return 'Sans horaire';
  const j = [...p.jours].sort((a, b) => a - b);
  const s = j.join('');
  const jours = s === '0123456' ? 'Tous les jours' : s === '01234' ? 'En semaine' : s === '56' ? 'Le week-end' : j.map((x) => JOURS_LONGS[x].slice(0, 3)).join(', ');
  return `${jours.charAt(0).toUpperCase()}${jours.slice(1)} à ${p.heure.slice(0, 5).replace(/^0/, '').replace(':', ' h ')}`;
}
// Suivi par pièce : dates connues et retard (même calcul que piecesEnRetard côté serveur, vérifié par les tests).
const DELAIS = [[2, '2 jours'], [3, '3 jours'], [5, '5 jours'], [7, '7 jours'], [14, '14 jours'], [30, '30 jours'], [0, 'Pas de rappel']];
function suiviPieces(suivi, c, t = Date.now()) {
  if (!suivi || !c) return [];
  return c.pieces.map((p) => {
    const x = suivi.cartes[c.id]?.[p.id] || {};
    const der = Math.max(Date.parse(x.aspire || suivi.depuis), Date.parse(x.lave || suivi.depuis));
    const seuil = x.jours ?? 7, jours = Math.floor((t - der) / 864e5);
    return { id: p.id, nom: p.nom, aspire: x.aspire || null, lave: x.lave || null, seuil, jours, retard: !!seuil && jours >= seuil };
  });
}
function ilYA(iso, t = Date.now()) {
  const minuit = (x) => { const d = new Date(x); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const j = Math.round((minuit(t) - minuit(iso)) / 864e5);
  return j <= 0 ? 'aujourd\'hui' : j === 1 ? 'hier' : `il y a ${j} jours`;
}
// Géométrie : millimètres du robot (y vers le haut) ↔ cases de l'image affichée (rognée, tournée par quarts de tour).
function geometrie(c, marge = 3) {
  let gx0 = Infinity, gy0 = Infinity, gx1 = -1, gy1 = -1, i = 0;
  for (let k = 0; k < c.px.length; k += 2) {
    const n = c.px[k + 1];
    if (c.px[k]) {
      const j0 = Math.floor(i / c.l), j1 = Math.floor((i + n - 1) / c.l);
      gy0 = Math.min(gy0, j0); gy1 = Math.max(gy1, j1);
      if (j0 === j1) { gx0 = Math.min(gx0, i % c.l); gx1 = Math.max(gx1, (i + n - 1) % c.l); } else { gx0 = 0; gx1 = c.l - 1; }
    }
    i += n;
  }
  if (gx1 < 0) { gx0 = 0; gy0 = 0; gx1 = c.l - 1; gy1 = c.h - 1; }
  gx0 -= marge; gy0 -= marge; gx1 += marge; gy1 += marge;
  const l = gx1 - gx0 + 1, h = gy1 - gy0 + 1;
  const tour = (((Math.round((c.rotation || 0) / 90) % 4) + 4) % 4);
  // (u, v) : case rognée, v vers le bas ; puis quart de tour vers la droite.
  const tourner = (u, v) => [[u, v], [h - v, u], [l - u, h - v], [v, l - u]][tour];
  const detourner = (a, b) => [[a, b], [b, h - a], [l - a, h - b], [l - b, a]][tour];
  return {
    l: tour % 2 ? h : l, h: tour % 2 ? l : h,
    vers: (x, y) => tourner((x - c.x0) / c.pas - gx0, h - ((y - c.y0) / c.pas - gy0)),
    depuis: (a, b) => { const [u, v] = detourner(a, b); return [Math.round((u + gx0) * c.pas + c.x0), Math.round((h - v + gy0) * c.pas + c.y0)]; },
  };
}
// Image développée : une valeur par case.
function developper(c) {
  const t = new Uint8Array(c.l * c.h);
  let i = 0;
  for (let k = 0; k < c.px.length; k += 2) { t.fill(c.px[k], i, i + c.px[k + 1]); i += c.px[k + 1]; }
  return t;
}
function pieceEn(c, grille, x, y) {
  const i = Math.floor((x - c.x0) / c.pas), j = Math.floor((y - c.y0) / c.pas);
  if (i < 0 || j < 0 || i >= c.l || j >= c.h) return null;
  const lire = (a, b) => { const v = grille[b * c.l + a]; return c.pieces.some((p) => p.id === v) ? v : null; };
  // Un doigt posé sur un mur compte pour la pièce d'à côté.
  for (let r = 0; r <= 3; r++) for (const [a, b] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]]) { const v = lire(i + a, j + b); if (v) return v; }
  return null;
}
function demandeActuelle(q, ch, z, g) {
  if (q === 'pieces') return { type: 'pieces', pieces: Object.entries(ch).map(([id, r]) => ({ id: Number(id), ...r })) };
  if (q === 'zones') return { type: 'zones', zones: z, ...g, mode: g.mode === 'auto' ? 'aspirer' : g.mode };
  return { type: 'tout', ...g };
}
// Ordre suivi par le robot, ou [] s'il décide seul.
function ordrePieces(c) {
  const rang = (id) => Number(c.ordre2 ? c.ordre2[id] : c.reglages?.[id]?.[3]) || 0;
  return c.pieces.map((p) => p.id).filter(rang).sort((a, b) => rang(a) - rang(b));
}

// --- Données ---------------------------------------------------------------------
const absente = (e) => /relation|does not exist|schema cache/i.test(e?.message || '');
const enregistrer = () => cache.set('donnees', { cx, carte, carteLe, programmes });
async function charger(force, { horsLigne } = {}) {
  ({ cx, carte, carteLe, programmes } = cache.get('donnees', { cx: null, carte: null, carteLe: null, programmes: [] }));
  if (horsLigne || !navigator.onLine) return;
  const { data, error } = await db.from('robot_connexions').select('nom, modele, version, statut, appareils, etat, etat_le, details, details_le, carte_le, suivi, updated_at').eq('foyer_id', foyer()).maybeSingle();
  if (error) { if (absente(error)) { cx = null; return; } throw error; }
  cx = data || null;
  if (!cx) { carte = null; programmes = []; enregistrer(); return; }
  const { data: p, error: e2 } = await db.from(T.robot_programmes).select('*').eq('foyer_id', foyer()).order('created_at');
  if (!e2) programmes = p || [];
  enregistrer();
}
const enLigne = () => typeof navigator === 'undefined' || navigator.onLine !== false;
const appeler = (action, corps = {}) => Foyer.invoke('robot', { action, ...corps });

// La demande porte le numéro de la carte : le serveur refuse de la lancer sur une autre carte (autre étage, carte refaite).
const demande = () => ({ ...demandeActuelle(quoi, choix, zones, general), ...(carte && quoi !== 'tout' ? { carte: carte.id } : {}) });

async function lire(force) {
  if (!cx || cx.statut !== 'ok' || lecture || !enLigne()) return;
  lecture = true;
  try {
    const avant = cx.etat?.tache;
    const r = await appeler('lire', { force: !!force });
    cx = { ...cx, ...r.cx, hs: null };
    if (avant && !cx.etat?.tache) historique = null;
  } catch (e) {
    if (/expiré/.test(e.message)) cx = { ...cx, statut: 'reconnexion' };
    else cx = { ...cx, hs: e.message };
    if (force) toast(e.message);
  } finally { lecture = false; }
  enregistrer(); redessiner();
}
async function lireCarte(force) {
  if (!cx || cx.statut !== 'ok' || lectureCarte || !enLigne()) return;
  const age = Date.now() - essaiCarte;
  if (!force && age < (cx.etat?.tache ? 20e3 : 10 * 60e3)) return;
  lectureCarte = true; essaiCarte = Date.now();
  try {
    const r = await appeler('carte', { force: !!force });
    recevoirCarte(r);
    if (force) toast(r.ancienne ? 'Le robot ne répond pas : dernière carte connue' : 'Carte à jour');
  } catch (e) { if (force || !carte) toast(e.message); } finally { lectureCarte = false; }
  redessiner();
}
function recevoirCarte(r) {
  carte = r.carte; carteLe = r.carte_le; grille = null;
  for (const id of Object.keys(choix)) if (!carte.pieces.some((p) => p.id === Number(id))) delete choix[id];
  enregistrer();
}
async function lireDetails(force) {
  if (!cx || cx.statut !== 'ok' || !enLigne() || (!force && Date.now() - essaiDetails < 5 * 60e3)) return;
  essaiDetails = Date.now();
  try { const r = await appeler('reglages'); cx = { ...cx, ...r.cx }; enregistrer(); redessiner(); } catch (e) { if (force) toast(e.message); }
}
async function lireHistorique() {
  if (historique || !cx || cx.statut !== 'ok' || !enLigne()) return;
  historique = [];
  try { historique = (await appeler('historique')).historique; redessiner(); } catch { /* facultatif */ }
}

// Redessine l'écran (sauf pendant un tracé) ou seulement la carte de l'Accueil.
function redessiner() {
  if (typeof document === 'undefined' || trait) return;
  if (state.tab === 'robot' && !sheets.length) { render(); return; }
  const el = $('[data-acc-robot]');
  if (el) el.outerHTML = carteAccueil();
}
// Écrans où le robot est visible : le sien, et sa carte dans l'Accueil et l'Électroménager.
const visibleIci = () => ['robot', 'accueil', 'electromenager'].includes(state.tab);
const affiche = () => visibleIci() && typeof document !== 'undefined' && !document.hidden;
function relire() {
  if (!affiche() || !cx) return;
  const age = cx.etat_le ? Date.now() - Date.parse(cx.etat_le) : Infinity;
  if (age > (state.tab !== 'robot' ? 60e3 : cx.etat?.phase === 'base' && !cx.etat?.tache ? 30e3 : 10e3)) lire(false);
  if (state.tab === 'robot') {
    if (vue === 'nettoyer') lireCarte(false);
    if (vue === 'entretien') lireHistorique();
    if (vue !== 'nettoyer' || !cx.details) lireDetails(false);
  }
}
// Rien en arrière-plan : la surveillance pour les alertes est faite par le serveur.
function programmer() {
  if (minuteur) return;
  minuteur = setInterval(() => {
    if (!visibleIci()) { clearInterval(minuteur); minuteur = null; return; }
    relire();
  }, 10e3);
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (affiche()) relire(); });

// Envoie une commande ; en cas de silence du robot, le dit et relit l'état au lieu de recommencer.
async function executer(nom, corps, fait) {
  if (occupe) return false;
  if (!enLigne()) { toast('Il faut une connexion internet pour piloter le robot.'); return false; }
  occupe = nom; render();
  let ok = false;
  try {
    const r = await appeler(corps.action, corps);
    if (r.cx) cx = { ...cx, ...r.cx };
    if (r.carte) recevoirCarte(r);
    toast(r.confirme === false ? 'Commande envoyée, mais le robot n\'a pas répondu. Vérifie son état avant de recommencer.' : r.suspendus?.length ? `${fait}. Programmes à revoir, mis en pause : ${r.suspendus.join(', ')}` : fait);
    if (r.suspendus?.length) programmes = programmes.map((p) => (r.suspendus.includes(p.nom) ? { ...p, actif: false } : p));
    if (r.videe) { carte = null; carteLe = null; choix = {}; zones = []; }
    ok = true;
  } catch (e) { toast(e.message); if (/expiré/.test(e.message)) cx = { ...cx, statut: 'reconnexion' }; }
  occupe = '';
  enregistrer(); render();
  setTimeout(() => { lire(true); if (['lancer', 'commande'].includes(corps.action)) essaiCarte = 0; }, 2500);
  return ok;
}

// --- Carte dessinée ---------------------------------------------------------------
let grille = null;
const images = new Map();
const rvb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
function imageCarte(c, g, teintes) {
  const cle = `${carteLe}|${c.id}|${c.rotation}|${JSON.stringify(teintes)}`;
  if (images.has(cle)) return images.get(cle);
  grille = grille || developper(c);
  const toile = document.createElement('canvas');
  if (!toile.getContext) return '';
  toile.width = g.l; toile.height = g.h;
  const ctx = toile.getContext('2d');
  const im = ctx.createImageData(g.l, g.h);
  const palette = new Map([[100, rvb('#8C8172')], [99, rvb('#EFEBE3')], ...c.pieces.map((p, i) => [p.id, rvb(teintes[p.id] || PIERRES[i % PIERRES.length])])]);
  for (let b = 0; b < g.h; b++) for (let a = 0; a < g.l; a++) {
    const [x, y] = g.depuis(a + 0.5, b + 0.5);
    const i = Math.floor((x - c.x0) / c.pas), j = Math.floor((y - c.y0) / c.pas);
    const v = i >= 0 && j >= 0 && i < c.l && j < c.h ? grille[j * c.l + i] : 0;
    if (!v) continue;
    const t = palette.get(v) || palette.get(99);
    const k = (b * g.l + a) * 4;
    im.data[k] = t[0]; im.data[k + 1] = t[1]; im.data[k + 2] = t[2]; im.data[k + 3] = 255;
  }
  ctx.putImageData(im, 0, 0);
  const url = toile.toDataURL();
  if (images.size > 12) images.clear();
  images.set(cle, url);
  return url;
}
function rect(g, z, cls, extra = '') {
  const [a, b] = g.vers(z[0], z[1]), [c, d] = g.vers(z[2], z[3]);
  return `<rect class="${cls}" x="${Math.min(a, c).toFixed(1)}" y="${Math.min(b, d).toFixed(1)}" width="${Math.abs(c - a).toFixed(1)}" height="${Math.abs(d - b).toFixed(1)}" ${extra}/>`;
}
function ligne(g, z, cls) { const [a, b] = g.vers(z[0], z[1]), [c, d] = g.vers(z[2], z[3]); return `<line class="${cls}" x1="${a.toFixed(1)}" y1="${b.toFixed(1)}" x2="${c.toFixed(1)}" y2="${d.toFixed(1)}"/>`; }

// dessin : null (toucher une pièce), 'zones' ou un outil de modification ('interdits', 'sansSerpillere', 'murs').
function dessinCarte(dessin) {
  const c = carte;
  const g = geometrie(c);
  const actives = new Set(cx.etat?.tache ? c.actives : []);
  const teintes = {};
  if (!edition && quoi === 'pieces') for (const [id, r] of Object.entries(choix)) teintes[id] = COULEURS[r.mode];
  for (const id of edition?.pieces || []) teintes[id] = COULEURS.les_deux;
  if (!edition && quoi === 'tout') for (const p of c.pieces) teintes[p.id] = COULEURS[general.mode] || COULEURS.general;
  if (cx.etat?.tache && !Object.keys(teintes).length) for (const id of actives) teintes[id] = '#A9C2A0';
  const u = Math.max(g.l, g.h) / 100; // unité d'épaisseur : 1 % de la carte
  const f = edition || { murs: c.murs, interdits: c.interdits, sansSerpillere: c.sansSerpillere };
  const point = (p, cls, r) => { if (!p) return ''; const [a, b] = g.vers(p.x, p.y); return `<circle class="${cls}" cx="${a.toFixed(1)}" cy="${b.toFixed(1)}" r="${(r * u).toFixed(2)}"/>`; };
  const trace = !edition && cx.etat?.tache ? c.trace.map((s) => { let d = ''; for (let i = 0; i < s.length; i += 2) { const [a, b] = g.vers(s[i], s[i + 1]); d += `${i ? 'L' : 'M'}${a.toFixed(1)} ${b.toFixed(1)}`; } return `<path class="rb-trace" d="${d}" style="stroke-width:${(0.35 * u).toFixed(2)}"/>`; }).join('') : '';
  const z = !edition && quoi === 'zones' ? zones : [];
  const etiquettes = c.pieces.map((p) => { const [a, b] = g.vers(p.x, p.y); return `<text class="rb-nom ${teintes[p.id] && teintes[p.id] !== '#A9C2A0' ? 'pris' : ''}" x="${a.toFixed(1)}" y="${(b + 1.2 * u).toFixed(1)}" style="font-size:${(3.9 * u).toFixed(2)}px">${esc(p.nom)}</text>`; }).join('');
  return `<svg class="rb-carte ${dessin ? 'rb-dessine' : ''}" viewBox="0 0 ${g.l} ${g.h}" style="--e:${(0.7 * u).toFixed(2)}px" ${dessin ? `data-rb-dessin="${dessin}"` : !edition && quoi === 'pieces' ? 'data-act="robot-toucher"' : ''} role="img" aria-label="Carte du logement">
    <image href="${imageCarte(c, g, teintes)}" width="${g.l}" height="${g.h}" preserveAspectRatio="none"/>
    ${f.interdits.map((r) => rect(g, r, 'rb-interdit')).join('')}${f.sansSerpillere.map((r) => rect(g, r, 'rb-sec')).join('')}${f.murs.map((m) => ligne(g, m, 'rb-mur')).join('')}${edition?.coupe ? ligne(g, edition.coupe, 'rb-coupe') : ''}
    ${trace}${etiquettes}
    ${z.map((r, i) => { const [a, b] = g.vers((r[0] + r[2]) / 2, (r[1] + r[3]) / 2); return `${rect(g, r, 'rb-zone')}<text class="rb-nom pris" x="${a.toFixed(1)}" y="${(b + 1.6 * u).toFixed(1)}" style="font-size:${(5 * u).toFixed(2)}px">${i + 1}</text>`; }).join('')}
    ${point(c.base, 'rb-p-base', 1.7)}${point(c.robot, 'rb-p-robot', 1.5)}
    <g data-rb-trait></g></svg>`;
}

// --- Écran --------------------------------------------------------------------------
const puces = (act, liste, valeur, attrs = '') => `<div class="chips rb-puces" role="group">${liste.map(([v, t]) => `<button type="button" class="chip" data-act="${act}" data-v="${v}" ${attrs} aria-pressed="${String(v) === String(valeur)}">${t}</button>`).join('')}</div>`;
const champ = (titre, contenu) => `<div class="rb-champ"><span class="small">${titre}</span>${contenu}</div>`;
const inter = (attrs, on, label) => `<input type="checkbox" role="switch" class="notif-switch" ${attrs} ${on ? 'checked' : ''} aria-label="${esc(label)}">`;

function formulaireLiaison(reconnexion) {
  return `<section class="card rb-bloc rb-liaison">
    <h3 class="rb-titre">${ICO} ${reconnexion ? 'Reconnecter le robot' : 'Relier le robot'}</h3>
    <p class="small">${reconnexion ? 'La liaison avec Dreamehome a expiré ; les programmes sont suspendus. Saisis de nouveau ton compte, tes programmes sont conservés.' : 'Saisis le compte de l\'application Dreamehome qui pilote le robot. Tout le foyer pourra ensuite le commander depuis Tribu.'}</p>
    <form class="stack" data-form="robot-lier">
      <label class="field"><span>E-mail Dreamehome</span><input class="input" name="email" type="email" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>
      <label class="field"><span>Mot de passe Dreamehome</span><input class="input" name="mdp" type="password" autocomplete="off" required></label>
      <p class="small rb-alerte" data-erreur hidden></p>
      <button class="btn primary block">${reconnexion ? 'Reconnecter' : 'Relier le robot'}</button>
    </form>
    <p class="muted small">Le mot de passe sert une seule fois, à ouvrir la liaison ; il n'est pas gardé. Après quelques erreurs, Dreame bloque le compte un moment : vérifie-le d'abord dans l'application.</p>
    <p class="muted small">Dreame ne propose pas d'accès officiel : cette liaison peut s'interrompre sans prévenir. Garde l'application Dreamehome en secours.</p>
  </section>`;
}

function blocEtat() {
  const e = cx.etat;
  if (!e) return `<section class="card rb-bloc rb-etat"><h2 class="rb-gros">${esc(cx.nom)}</h2><p class="small">${esc(cx.hs || 'Lecture de l\'état du robot…')}</p><button class="btn small" data-act="robot-actualiser">Actualiser</button></section>`;
  const b = (nom, ico, texte, cls = '') => `<button class="btn ${cls}" data-act="robot-commande" data-nom="${nom}" ${occupe ? 'disabled' : ''}>${ico} ${texte}</button>`;
  const boutons = e.tache
    ? `${e.pause ? b('reprendre', P_JOUER, 'Reprendre', 'primary') : b('pause', P_PAUSE, 'Pause', 'primary')}${b('arreter', P_STOP, 'Arrêter')}${b('base', P_BASE, 'À la base')}`
    : e.phase === 'retour' ? b('pause', P_PAUSE, 'Pause') : e.aLaBase ? '' : b('base', P_BASE, 'À la base', 'primary');
  const mesures = [e.batterie != null ? `Batterie ${e.batterie} %${e.charge ? ', en charge' : ''}` : '', e.tache && e.m2 != null ? `${e.m2} m²` : '', e.tache && e.minutes != null ? `${e.minutes} min` : '', e.sechageProgres ? `séchage ${e.sechageProgres} %` : ''].filter(Boolean).join(' · ');
  return `<section class="card rb-bloc rb-etat">
    <h2 class="rb-gros">${esc(e.libelle)}</h2>
    <p>${mesures}</p>
    ${e.progres != null ? `<div class="rb-progres" role="progressbar" aria-valuenow="${Number(e.progres)}" aria-valuemin="0" aria-valuemax="100" aria-label="Avancement"><i style="width:${Math.min(100, Number(e.progres))}%"></i></div>` : ''}
    ${alertes(e)}
    ${boutons ? `<div class="rb-boutons">${boutons}</div>` : ''}
    ${cx.hs ? `<p class="small rb-alerte">${esc(cx.hs)}</p>` : ''}
    <p class="small rb-doux">${esc(cx.nom)} · ${cx.etat_le ? `état lu à ${new Date(cx.etat_le).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}` : ''}</p>
  </section>`;
}
function alertes(e) {
  const l = [...(e.erreur ? [e.erreur] : []), ...e.alertes];
  return l.map((a) => `<div class="rb-avis"><div><b>${esc(a.titre)}</b>${a.aide ? `<span class="small">${esc(a.aide)}</span>` : ''}</div>${a.effacable ? `<button class="btn small" data-act="robot-commande" data-nom="effacer" data-arg="${a.code}" ${occupe ? 'disabled' : ''}>C'est fait</button>` : ''}</div>`).join('');
}

function blocCarte() {
  if (!carte) return `<section class="card rb-bloc"><p class="small">${lectureCarte ? 'Lecture de la carte…' : 'La carte du robot n\'a pas encore été lue.'}</p><button class="btn small" data-act="robot-carte-maj">Lire la carte</button></section>`;
  const nouvelle = carte.nouvelle && !cx.etat?.tache ? `<div class="rb-avis"><div><b>Le robot a refait sa carte</b><span class="small">La garder remplace l'ancienne. Les programmes par pièce ou par zone seront à refaire.</span></div></div>
    <div class="rb-boutons"><button class="btn primary" data-act="robot-carte-nouvelle" data-v="1" ${occupe ? 'disabled' : ''}>Garder la nouvelle</button><button class="btn" data-act="robot-carte-nouvelle" data-v="0" ${occupe ? 'disabled' : ''}>Revenir à l'ancienne</button></div>` : '';
  return `<section class="card rb-bloc rb-b-carte">${nouvelle}${dessinCarte(quoi === 'zones' ? 'zones' : null)}
    <div class="row small"><span class="rb-doux grow">${quoi === 'zones' ? 'Trace un rectangle sur la carte.' : quoi === 'pieces' ? 'Touche une pièce pour la choisir.' : ''}</span><button class="btn small" data-act="robot-carte-maj" ${lectureCarte ? 'disabled' : ''}>${lectureCarte ? 'Lecture…' : 'Actualiser'}</button></div></section>`;
}

const trajetPossible = () => cx.details?.trajet !== false;
function champsReglage(r, act, attrs = '', { auto = false, trajet = true } = {}) {
  const modes = auto && cx.details?.genie ? [['auto', 'Automatique'], ...MODES] : MODES;
  return `${champ('Mode', puces(act, modes, r.mode, `data-k="mode" ${attrs}`))}
    ${r.mode === 'auto' ? '<p class="small rb-doux">Le robot choisit tout seul l\'aspiration et l\'eau selon la saleté (CleanGenius).</p>' : `
    ${r.mode !== 'laver' ? champ('Aspiration', puces(act, ASPIRATIONS, r.aspiration, `data-k="aspiration" ${attrs}`)) : ''}
    ${r.mode !== 'aspirer' ? champ('Eau', puces(act, EAUX, r.eau, `data-k="eau" ${attrs}`)) : ''}
    ${r.mode !== 'aspirer' && trajet && trajetPossible() ? champ('Trajet', puces(act, TRAJETS, r.trajet, `data-k="trajet" ${attrs}`)) : ''}`}`;
}
function blocChoix() {
  const e = cx.etat;
  let contenu = '', n = 0;
  if (quoi === 'pieces') {
    const pieces = carte?.pieces || [];
    n = Object.keys(choix).length;
    contenu = `<div class="chips rb-puces" role="group" aria-label="Pièces">${pieces.map((p) => `<button type="button" class="chip" data-act="robot-piece" data-id="${p.id}" aria-pressed="${!!choix[p.id]}">${esc(p.nom)}</button>`).join('')}</div>
      ${n ? `<ul class="rb-liste">${pieces.filter((p) => choix[p.id]).map((p) => `<li><button class="rb-ligne" data-act="robot-piece-regler" data-id="${p.id}"><i style="background:${COULEURS[choix[p.id].mode]}"></i><span><b>${esc(p.nom)}</b><span class="small muted">${esc(resumeReglage(choix[p.id]))}</span></span>${ICON.next}</button></li>`).join('')}</ul>
        <p class="small muted">Touche une ligne pour changer le mode de la pièce. ${ordrePieces(carte).length ? 'Le robot suit l\'ordre choisi dans Réglages.' : 'Le robot décide de l\'ordre, sauf si tu le fixes dans Réglages.'}</p>` : '<p class="small muted">Choisis une ou plusieurs pièces : chacune garde son propre mode.</p>'}`;
  } else {
    n = quoi === 'tout' ? 1 : zones.length;
    if (quoi === 'zones') {
      if (general.mode === 'auto') general = { ...general, mode: 'aspirer' };
      contenu = zones.length ? `<ul class="rb-liste">${zones.map((z, i) => `<li class="rb-ligne"><i style="background:${COULEURS.general}"></i><span><b>Zone ${i + 1}</b><span class="small muted">${((z[2] - z[0]) / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} × ${((z[3] - z[1]) / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} m</span></span><button class="btn small" data-act="robot-zone-retirer" data-i="${i}">Retirer</button></li>`).join('')}</ul>` : '';
    }
    contenu += champsReglage(general, 'robot-general', '', { auto: quoi === 'tout', trajet: false });
    if (quoi === 'zones') contenu += champ('Passages', puces('robot-general', [[1, '1'], [2, '2'], [3, '3']], general.passages, 'data-k="passages"'));
  }
  const pc = progCharge && programmes.find((p) => p.id === progCharge);
  return `<section class="card rb-bloc rb-choix">
    <div class="seg" role="group" aria-label="Que nettoyer">${[['pieces', 'Pièces'], ['zones', 'Zones'], ['tout', 'Tout']].map(([k, t]) => `<button type="button" data-act="robot-quoi" data-v="${k}" aria-pressed="${quoi === k}">${t}</button>`).join('')}</div>
    ${contenu}
    <button class="btn primary block" data-act="robot-lancer" ${!n || occupe || e?.tache ? 'disabled' : ''}>${occupe === 'lancer' ? 'Envoi au robot…' : 'Lancer le nettoyage'}</button>
    ${e?.tache ? '<p class="small muted">Un nettoyage est en cours.</p>' : ''}
    ${n ? (pc ? `<div class="rb-boutons"><button class="btn" data-act="robot-prog-contenu">Mettre à jour « ${esc(pc.nom)} »</button><button class="btn" data-act="robot-prog-lacher">Annuler</button></div>` : '<button class="btn block" data-act="robot-prog-nouveau">Enregistrer en programme</button>') : ''}
  </section>`;
}

function blocProgrammes() {
  const robot = (cx.details?.programmes || []);
  return `<section class="card rb-bloc"><h3 class="rb-titre">Programmes</h3>
    ${programmes.length ? `<ul class="rb-liste">${programmes.map((p) => `<li class="rb-prog"><div class="row"><button class="rb-ligne" data-act="robot-prog" data-id="${p.id}"><span><b>${esc(p.nom)}</b><span class="small">${esc(resumeHoraire(p))}</span></span></button>
        ${p.heure && p.jours?.length ? inter(`data-act="robot-prog-actif" data-id="${p.id}"`, p.actif, `Activer ${p.nom}`) : ''}</div>
        <p class="small muted">${esc(resumeNettoyage(p.nettoyage, carte?.pieces))}</p>
        ${p.dernier_le ? `<p class="small muted">Dernier passage le ${new Date(p.dernier_le).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} : ${esc((p.dernier_resultat || 'en cours').toLowerCase())}</p>` : ''}
        <button class="btn small" data-act="robot-prog-lancer" data-id="${p.id}" ${occupe || cx.etat?.tache ? 'disabled' : ''}>${P_JOUER} Lancer maintenant</button></li>`).join('')}</ul>` : '<p class="small muted">Aucun programme. Dans Nettoyer, choisis les pièces et leurs modes, puis « Enregistrer en programme ».</p>'}
    <p class="small muted">Tribu lance les programmes à l'heure dite, à 5 minutes près, même appli fermée. Si le robot n'a pas démarré, le foyer reçoit une notification.</p></section>
    ${robot.length ? `<section class="card rb-bloc"><h3 class="rb-titre">Programmes de Dreamehome</h3><p class="small muted">Ils sont dans le robot et partent en plus de ceux de Tribu.</p>
      <ul class="rb-liste">${robot.map((p) => `<li class="row"><span class="grow">${esc(resumeHoraire(p))}${p.actif ? '' : ' (désactivé)'}</span><button class="btn small" data-act="robot-prog-robot-suppr" data-id="${esc(p.id)}">Supprimer</button></li>`).join('')}</ul></section>` : ''}`;
}

function blocSuivi() {
  const l = suiviPieces(cx.suivi, carte);
  const retard = l.filter((p) => p.retard);
  const passages = (cx.suivi?.passages || []).filter((p) => Date.now() - Date.parse(p.le) < 7 * 864e5);
  const finis = passages.filter((p) => p.fini), m2 = passages.reduce((a, p) => a + (p.m2 || 0), 0);
  return `<section class="card rb-bloc"><h3 class="rb-titre">Suivi par pièce</h3>
    ${l.length ? `<p class="small">Sur 7 jours : ${finis.length} ménage${finis.length > 1 ? 's' : ''} terminé${finis.length > 1 ? 's' : ''}${m2 ? `, ${m2} m²` : ''}${passages.length > finis.length ? `, ${passages.length - finis.length} interrompu${passages.length - finis.length > 1 ? 's' : ''}` : ''}.</p>
      <ul class="rb-liste">${l.map((p) => `<li class="rb-reglage"><span><b>${esc(p.nom)}</b>${p.retard ? ' <span class="rb-retard small">à faire</span>' : ''}<br><span class="small muted">${p.aspire || p.lave ? `${p.aspire ? `Aspiration ${ilYA(p.aspire)}` : 'Pas encore d\'aspiration'} · ${p.lave ? `lavage ${ilYA(p.lave)}` : 'pas encore de lavage'}` : 'Aucun ménage noté'}</span></span>
        <select class="input" data-robot-delai="${p.id}" aria-label="Rappel pour ${esc(p.nom)}">${DELAIS.map(([v, t]) => `<option value="${v}" ${v === p.seuil ? 'selected' : ''}>${t}</option>`).join('')}</select></li>`).join('')}</ul>
      ${retard.length ? `<button class="btn primary block" data-act="robot-retards">Choisir les pièces à faire (${retard.length})</button>` : ''}
      <p class="small muted">Une pièce est comptée quand le ménage va au bout, même lancé depuis Dreamehome. Les zones tracées ne comptent pas. Bilan envoyé le dimanche à 18 h.</p>` : '<p class="small muted">Le suivi commence au prochain relevé du robot.</p>'}</section>`;
}
function blocEntretien() {
  const e = cx.etat || {};
  const b = (nom, texte) => `<button class="btn" data-act="robot-commande" data-nom="${nom}" ${occupe || e.tache ? 'disabled' : ''}>${texte}</button>`;
  const usure = cx.details?.usure || [];
  return `${blocSuivi()}<section class="card rb-bloc"><h3 class="rb-titre">La base</h3>
      <div class="rb-boutons rb-deux">${b('vider', 'Vider le bac')}${e.lavage ? b('laverPause', 'Arrêter le lavage') : e.code === 21 ? b('laverReprise', 'Reprendre le lavage') : b('laver', 'Laver les serpillières')}${e.sechage ? b('secherStop', 'Arrêter le séchage') : b('secher', 'Sécher les serpillières')}<button class="btn" data-act="robot-commande" data-nom="localiser" ${occupe ? 'disabled' : ''}>Faire sonner</button><button class="btn" data-act="robot-manuel" ${occupe || e.tache ? 'disabled' : ''}>Piloter à la main</button></div></section>
    <section class="card rb-bloc"><h3 class="rb-titre">Usure du robot</h3>
      ${usure.length ? `<ul class="rb-liste">${usure.map((u) => `<li class="rb-usure"><div class="row"><span class="grow"><b>${esc(u.nom)}</b></span><span class="small ${u.pct <= 10 ? 'rb-alerte' : 'muted'}">${u.pct} %${u.heures ? ` · ${u.heures} h restantes` : ''}</span></div><div class="rb-progres"><i class="${u.pct <= 10 ? 'bas' : ''}" style="width:${Math.min(100, u.pct)}%"></i></div>
        <button class="btn small" data-act="robot-usure" data-cle="${u.cle}" data-nom="${esc(u.nom)}">${u.cle === 'capteurs' ? 'Je les ai essuyés' : 'Je l\'ai remplacé'}</button></li>`).join('')}</ul>` : '<p class="small muted">Lecture en cours…</p>'}</section>
    <section class="card rb-bloc"><h3 class="rb-titre">Derniers ménages</h3>
      ${historique?.length ? `<ul class="rb-liste rb-histo">${historique.slice(0, 12).map((h) => `<li class="row"><span class="grow">${new Date(h.debut).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span><span class="small muted">${h.m2} m² · ${h.minutes} min${h.fini === false ? ' · interrompu' : ''}</span></li>`).join('')}</ul>` : '<p class="small muted">Rien à afficher pour le moment.</p>'}</section>`;
}

function blocReglages() {
  const d = cx.details;
  const controle = (r) => (r.oui ? inter(`data-robot-regler="${r.cle}"`, !!r.valeur, r.nom)
    : r.choix ? `<select class="input" data-robot-regler="${r.cle}" aria-label="${esc(r.nom)}">${r.valeur in r.choix ? '' : '<option selected disabled>Autre</option>'}${Object.entries(r.choix).map(([v, t]) => `<option value="${v}" ${Number(v) === r.valeur ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`
      : `<select class="input" data-robot-regler="${r.cle}" aria-label="${esc(r.nom)}">${[...new Set([...Array.from({ length: (r.max - r.min) / r.pas + 1 }, (_, i) => r.min + i * r.pas), r.valeur])].sort((a, b) => a - b).map((v) => `<option value="${v}" ${v === r.valeur ? 'selected' : ''}>${v}${r.unite || ''}</option>`).join('')}</select>`);
  return `<section class="card rb-bloc"><h3 class="rb-titre">Réglages du robot</h3>
      ${d ? `<div class="rb-reglages">${d.liste.map((r) => `<label class="rb-reglage"><span>${esc(r.nom)}</span>${controle(r)}</label>`).join('')}</div>` : '<p class="small muted">Lecture en cours…</p>'}</section>
    ${d?.calme ? `<section class="card rb-bloc"><h3 class="rb-titre">Ne pas déranger</h3><p class="small muted">Pendant ces heures, le robot ne parle pas et ne reprend pas un ménage interrompu.</p>
      <form class="stack" data-form="robot-calme"><label class="rb-reglage"><span>Activé</span>${inter('name="actif"', d.calme.actif, 'Ne pas déranger')}</label>
      <div class="row"><label class="field grow"><span>De</span><input class="input" type="time" name="debut" value="${esc(d.calme.debut)}" required></label><label class="field grow"><span>À</span><input class="input" type="time" name="fin" value="${esc(d.calme.fin)}" required></label></div>
      <button class="btn block">Enregistrer les heures</button></form></section>` : ''}
    <section class="card rb-bloc"><h3 class="rb-titre">Carte</h3>
      <div class="rb-boutons rb-deux"><button class="btn" data-act="robot-interdits" ${carte ? '' : 'disabled'}>Zones interdites et murs</button><button class="btn" data-act="robot-noms" ${carte ? '' : 'disabled'}>Noms des pièces</button><button class="btn" data-act="robot-ordre" ${carte ? '' : 'disabled'}>Ordre des pièces</button><button class="btn" data-act="robot-decoupe" data-v="coupe" ${carte ? '' : 'disabled'}>Couper une pièce</button><button class="btn" data-act="robot-decoupe" data-v="reunion" ${carte ? '' : 'disabled'}>Réunir deux pièces</button><button class="btn" data-act="robot-etages">Étages et cartes</button><button class="btn" data-act="robot-cartographier" ${occupe || cx.etat?.tache ? 'disabled' : ''}>Refaire la carte</button></div>
      <p class="small muted">La caméra en direct reste dans l'application Dreamehome.</p></section>
    <section class="card rb-bloc"><h3 class="rb-titre">Compte</h3>
      <p class="small">${esc(cx.nom)} · ${esc(cx.modele)}${cx.version ? ` · version ${esc(cx.version)}` : ''}</p>
      ${cx.appareils?.length > 1 ? `<div class="chips rb-puces">${cx.appareils.map((a) => `<button class="chip" data-act="robot-choisir" data-did="${esc(a.did)}" aria-pressed="${a.nom === cx.nom && a.modele === cx.modele}">${esc(a.nom)}</button>`).join('')}</div>` : ''}
      <button class="btn small" data-act="robot-delier">Délier le robot</button></section>`;
}

const VUES = [['nettoyer', 'Nettoyer'], ['programmes', 'Programmes'], ['entretien', 'Entretien'], ['reglages', 'Réglages']];
function rendu() {
  if (!cx) return `<div class="rb rb-seul">${formulaireLiaison(false)}</div>`;
  if (cx.statut !== 'ok') return `<div class="rb rb-seul">${formulaireLiaison(true)}</div>`;
  programmer();
  setTimeout(relire, 0);
  const onglets = `<div class="chips rb-vues" role="group" aria-label="Partie du robot">${VUES.map(([k, t]) => `<button type="button" class="chip" data-act="robot-vue" data-v="${k}" aria-pressed="${vue === k}">${t}</button>`).join('')}</div>`;
  const corps = vue === 'nettoyer' ? `<div class="rb-col">${blocCarte()}</div><div class="rb-col">${blocChoix()}</div>`
    : `<div class="rb-col rb-large">${vue === 'programmes' ? blocProgrammes() : vue === 'entretien' ? blocEntretien() : blocReglages()}</div>`;
  return `<div class="rb">${blocEtat()}${onglets}${corps}</div>`;
}

function carteAccueil() {
  if (!cx) return '';
  programmer();
  setTimeout(relire, 0);
  const e = cx.etat;
  const premiere = e?.erreur || e?.alertes?.[0];
  const retard = suiviPieces(cx.suivi, carte).filter((p) => p.retard).map((p) => p.nom);
  return `<section class="card acc-carte acc-d-robot" data-acc-robot>
    <button class="acc-tete" data-act="tab" data-tab="robot"><span class="acc-ico">${ICO}</span><h2>Robot</h2><span class="acc-voir">${ICON.next}</span></button>
    ${cx.statut !== 'ok' ? '<p class="acc-alerte">Compte Dreamehome à reconnecter</p>' : !e ? '<p class="muted">Lecture de l\'état…</p>' : `
    <p class="rb-acc-etat">${esc(e.libelle)}</p>
    <p class="small">${e.batterie != null ? `Batterie ${e.batterie} %` : ''}${e.tache && e.m2 != null ? ` · ${e.m2} m² en ${e.minutes ?? 0} min` : ''}</p>
    ${premiere ? `<p class="small acc-alerte">${esc(premiere.titre)}</p>` : ''}
    ${retard.length && !e.tache ? `<p class="small">À faire : ${esc(retard.slice(0, 3).join(', '))}${retard.length > 3 ? ` et ${retard.length - 3} de plus` : ''}</p>` : ''}
    ${e.tache ? `<div class="row"><button class="btn small" data-act="robot-commande" data-nom="${e.pause ? 'reprendre' : 'pause'}" ${occupe ? 'disabled' : ''}>${e.pause ? 'Reprendre' : 'Pause'}</button><button class="btn small" data-act="robot-commande" data-nom="base" ${occupe ? 'disabled' : ''}>À la base</button></div>` : ''}`}
  </section>`;
}

// --- Feuilles ----------------------------------------------------------------------
function feuillePiece(id) {
  const p = carte.pieces.find((x) => x.id === id);
  const corps = () => `${champsReglage(choix[id], 'robot-piece-valeur', `data-id="${id}"`)}
    ${champ('Passages', puces('robot-piece-valeur', [[1, '1'], [2, '2'], [3, '3']], choix[id].passages, `data-k="passages" data-id="${id}"`))}
    ${Object.keys(choix).length > 1 ? `<button class="btn block" data-act="robot-piece-partout" data-id="${id}">Appliquer à toutes les pièces choisies</button>` : ''}
    <button class="btn primary block" data-act="close-sheet">Terminé</button>`;
  const el = openSheet(`${sheetHead(p.nom)}<div class="stack" data-rb-piece="${id}">${corps()}</div>`, { onClose: () => setTimeout(redessiner, 0) });
  return { el, corps };
}
let feuille = null;

function feuilleProgramme(prog) {
  const nouveau = !prog;
  const p = prog || { nom: '', heure: '09:00', jours: [], actif: true };
  const n = nouveau ? demandeActuelle(quoi, choix, zones, general) : p.nettoyage;
  openSheet(`${sheetHead(nouveau ? 'Nouveau programme' : 'Programme')}
    <form class="stack" data-form="robot-programme" data-id="${p.id || ''}">
      <label class="field"><span>Nom</span><input class="input" name="nom" maxlength="40" required value="${esc(p.nom)}" placeholder="ex. Ménage du lundi"></label>
      <p class="small muted">${esc(resumeNettoyage(n, carte?.pieces))}</p>
      ${nouveau ? '' : `<button type="button" class="btn block" data-act="robot-prog-charger" data-id="${p.id}">Changer les pièces ou les modes</button>`}
      <div class="field"><span>Jours (aucun : à lancer à la main)</span><div class="rb-jours">${JOURS.map((j, i) => `<label><input type="checkbox" name="jour" value="${i}" ${p.jours?.includes(i) ? 'checked' : ''} aria-label="${JOURS_LONGS[i]}"><span>${j}</span></label>`).join('')}</div></div>
      <label class="field"><span>Heure</span><input class="input" type="time" name="heure" step="300" value="${esc((p.heure || '09:00').slice(0, 5))}"></label>
      <button class="btn primary block">Enregistrer</button>
      ${nouveau ? '' : `<button type="button" class="btn danger block" data-act="robot-prog-suppr" data-id="${p.id}">Supprimer le programme</button>`}
    </form>`);
}

const OUTILS = [['interdits', 'Zone interdite'], ['sansSerpillere', 'Sans serpillière'], ['murs', 'Mur']];
function feuilleInterdits() {
  edition = { murs: [...carte.murs], interdits: [...carte.interdits], sansSerpillere: [...carte.sansSerpillere], outil: 'interdits' };
  const el = openSheet(`${sheetHead('Zones interdites et murs')}<div class="stack" data-rb-edition></div>`, { full: true, onClose: () => { edition = null; setTimeout(redessiner, 0); } });
  dessinerEdition(el);
}
// Couper une pièce en deux, ou en réunir deux.
function feuilleDecoupe(outil) {
  edition = { murs: carte.murs, interdits: [], sansSerpillere: [], outil, pieces: [], coupe: null };
  dessinerEdition(openSheet(`${sheetHead(outil === 'coupe' ? 'Couper une pièce' : 'Réunir deux pièces')}<div class="stack" data-rb-edition></div>`, { full: true, onClose: () => { edition = null; setTimeout(redessiner, 0); } }));
}
function dessinerDecoupe(c) {
  const coupe = edition.outil === 'coupe', n = edition.pieces.length;
  const pret = coupe ? n === 1 && edition.coupe : n === 2;
  c.innerHTML = `<div class="chips rb-puces" role="group" aria-label="Pièces">${carte.pieces.map((p) => `<button type="button" class="chip" data-act="robot-decoupe-piece" data-id="${p.id}" aria-pressed="${edition.pieces.includes(p.id)}">${esc(p.nom)}</button>`).join('')}</div>
    <div class="rb-edition">${dessinCarte(coupe && n ? 'coupe' : null)}</div>
    <p class="small muted">${coupe ? (n ? 'Trace un trait en travers de la pièce, d\'un mur à l\'autre.' : 'Choisis d\'abord la pièce à couper.') : 'Choisis deux pièces qui se touchent.'} Les programmes qui utilisent ${coupe ? 'cette pièce' : 'ces pièces'} seront mis en pause.</p>
    <button class="btn primary block" data-act="robot-decoupe-ok" ${pret && !occupe ? '' : 'disabled'}>${coupe ? 'Couper la pièce' : 'Réunir les deux pièces'}</button>`;
}
function dessinerOrdre() {
  const c = $('[data-rb-ordre]');
  if (!c || !ordre) return;
  const nom = (id) => carte.pieces.find((p) => p.id === id)?.nom || '';
  const b = (id, i, sens, texte, off) => `<button class="btn small" data-act="robot-ordre-bouger" data-i="${i}" data-v="${sens}" aria-label="${texte} ${esc(nom(id))}" ${off ? 'disabled' : ''}>${sens < 0 ? '↑' : '↓'}</button>`;
  c.innerHTML = `<p class="small muted">Le robot suit cet ordre, en sautant les pièces non choisies.</p>
    <ol class="rb-liste">${ordre.map((id, i) => `<li class="row"><span class="grow"><b>${i + 1}.</b> ${esc(nom(id))}</span>${b(id, i, -1, 'Monter', !i)}${b(id, i, 1, 'Descendre', i === ordre.length - 1)}</li>`).join('')}</ol>
    <button class="btn primary block" data-act="robot-ordre-ok">Enregistrer l'ordre</button>
    ${carte.ordre2 || !ordrePieces(carte).length ? '' : '<button class="btn block" data-act="robot-ordre-auto">Laisser le robot décider</button>'}`;
}

// Pilotage manuel : un envoi à la fois tant que le doigt reste posé, puis un arrêt. Sans nouvel ordre, le robot s'arrête de lui-même.
function envoyerManuel() { if (manuel && !manuel.envoi) manuel.fin = boucleManuel(manuel); }
async function boucleManuel(m) {
  m.envoi = true;
  try {
    while (manuel === m && m.sens) await Promise.all([appeler('manuel', { sens: m.sens }), new Promise((r) => setTimeout(r, 400))]);
    await appeler('manuel', { sens: 'stop' });
  } catch (e) { m.sens = null; toast(e.message); }
  m.envoi = false;
  if (manuel === m && m.sens) envoyerManuel();
}
async function feuilleManuel() {
  if (occupe) return;
  occupe = 'manuel'; render();
  try { await appeler('manuel', { sens: 'debut' }); } catch (e) { toast(e.message); return; } finally { occupe = ''; render(); }
  const m = manuel = { sens: null, envoi: false };
  const b = (sens, signe, texte) => `<button type="button" class="btn rb-m-${sens}" data-rb-sens="${sens}" aria-label="${texte}">${signe}</button>`;
  openSheet(`${sheetHead('Piloter à la main')}<div class="stack"><p class="small muted">Garde le doigt posé pour avancer ou tourner. La commande passe par internet : le robot réagit avec un léger retard. Reste près de lui.</p>
    <div class="rb-manette">${b('avant', '↑', 'Avancer')}${b('gauche', '↺', 'Tourner à gauche')}${b('droite', '↻', 'Tourner à droite')}${b('arriere', '↓', 'Reculer')}</div>
    <button class="btn block" data-act="robot-manuel-base">Terminer et rentrer à la base</button></div>`, { onClose: () => {
    m.sens = null; manuel = null;
    // « Arrêter » quitte le mode manuel. On attend la fin du dernier envoi : arrivé après, il le rouvrirait.
    Promise.resolve(m.fin).then(() => appeler('commande', { nom: m.base ? 'base' : 'arreter' })).catch((e) => toast(e.message)).finally(() => setTimeout(() => lire(true), 2500));
  } });
}

function dessinerEdition(el = topSheet()) {
  const c = el && $('[data-rb-edition]', el);
  if (!c || !edition) return;
  if (edition.pieces) { dessinerDecoupe(c); return; }
  const l = OUTILS.flatMap(([k, t]) => edition[k].map((z, i) => ({ k, i, t })));
  c.innerHTML = `${puces('robot-outil', OUTILS, edition.outil)}<div class="rb-edition">${dessinCarte(edition.outil)}</div>
    <p class="small muted">${edition.outil === 'murs' ? 'Trace un trait que le robot ne franchira pas.' : 'Trace un rectangle sur la carte.'}</p>
    ${l.length ? `<ul class="rb-liste">${l.map((x) => `<li class="row"><i class="rb-rond ${x.k}"></i><span class="grow">${x.t} ${x.i + 1}</span><button class="btn small" data-act="robot-interdit-retirer" data-k="${x.k}" data-i="${x.i}">Retirer</button></li>`).join('')}</ul>` : ''}
    <button class="btn primary block" data-act="robot-interdits-ok">Enregistrer dans le robot</button>`;
}

// --- Tracé au doigt ou à la souris ---------------------------------------------------
function pointCarte(svg, e) {
  const m = svg.getScreenCTM();
  if (!m) return null;
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
  return geometrie(carte).depuis(p.x, p.y);
}
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (e) => {
    const m = manuel && e.target.closest?.('[data-rb-sens]');
    if (!m || !e.isPrimary) return;
    e.preventDefault();
    manuel.sens = m.dataset.rbSens; envoyerManuel();
  });
  const lacher = () => { if (manuel) manuel.sens = null; };
  for (const t of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(t, lacher);
  document.addEventListener('visibilitychange', lacher);
  document.addEventListener('contextmenu', (e) => { if (e.target.closest?.('[data-rb-sens]')) e.preventDefault(); });
  // Au clavier : une pression, un petit déplacement.
  document.addEventListener('click', (e) => { const m = manuel && !e.detail && e.target.closest?.('[data-rb-sens]'); if (m) { manuel.sens = m.dataset.rbSens; envoyerManuel(); setTimeout(lacher, 0); } });
  document.addEventListener('pointerdown', (e) => {
    const svg = e.target.closest?.('[data-rb-dessin]');
    if (!svg || !carte || !e.isPrimary || (e.pointerType === 'mouse' && e.button)) return;
    const p = pointCarte(svg, e);
    if (!p) return;
    e.preventDefault();
    trait = { svg, outil: svg.dataset.rbDessin, de: p, a: p, id: e.pointerId };
    svg.setPointerCapture?.(e.pointerId);
  });
  document.addEventListener('pointermove', (e) => {
    if (!trait || e.pointerId !== trait.id) return;
    trait.a = pointCarte(trait.svg, e) || trait.a;
    const g = geometrie(carte);
    const c = $('[data-rb-trait]', trait.svg);
    if (c) c.innerHTML = ['murs', 'coupe'].includes(trait.outil) ? ligne(g, [...trait.de, ...trait.a], trait.outil === 'murs' ? 'rb-mur' : 'rb-coupe') : rect(g, [...trait.de, ...trait.a], trait.outil === 'zones' ? 'rb-zone' : trait.outil === 'interdits' ? 'rb-interdit' : 'rb-sec');
  });
  const finir = (annule) => (e) => {
    if (!trait || e.pointerId !== trait.id) return;
    const { outil, de, a } = trait;
    trait = null;
    if (!annule) {
      if (outil === 'murs' || outil === 'coupe') {
        if (Math.hypot(a[0] - de[0], a[1] - de[1]) < 200) toast('Trait trop court'); else if (outil === 'coupe') edition.coupe = [...de, ...a]; else edition.murs.push([...de, ...a]);
      } else {
        const z = [Math.min(de[0], a[0]), Math.min(de[1], a[1]), Math.max(de[0], a[0]), Math.max(de[1], a[1])];
        const petite = z[2] - z[0] < 300 || z[3] - z[1] < 300;
        if (petite) toast('Zone trop petite : au moins 30 cm de côté');
        else if (outil === 'zones') { if (zones.length >= 5) toast('Cinq zones au plus'); else zones.push(z); } else edition[outil].push(z);
      }
    }
    if (outil === 'zones') render(); else dessinerEdition();
  };
  document.addEventListener('pointerup', finir(false));
  document.addEventListener('pointercancel', finir(true));
}

// --- Actions --------------------------------------------------------------------------
const reglagePiece = (id) => reglageRobot(carte.reglages?.[id]) || { mode: 'aspirer', aspiration: 1, eau: 2, passages: 1, trajet: 1 };
function basculer(id) {
  if (!id) return;
  if (choix[id]) { const { [id]: _, ...reste } = choix; choix = reste; } else choix = { ...choix, [id]: reglagePiece(id) };
  render();
}
async function garderProgramme(p) {
  const l = await Sync.upsert(T.robot_programmes, { ...p, updated_at: new Date().toISOString() });
  programmes = programmes.some((x) => x.id === l.id) ? programmes.map((x) => (x.id === l.id ? { ...x, ...l } : x)) : [...programmes, l];
  enregistrer();
  return l;
}
const FAITS = { pause: 'Robot en pause', reprendre: 'Le robot reprend', arreter: 'Nettoyage arrêté', base: 'Le robot rentre à sa base', localiser: 'Le robot sonne', vider: 'Vidage du bac', laver: 'Lavage des serpillières', laverPause: 'Lavage arrêté', laverReprise: 'Le lavage reprend', secher: 'Séchage lancé', secherStop: 'Séchage arrêté', effacer: 'C\'est noté' };

Modules.register({
  id: 'robot',
  onglet: 'plus',
  parent: 'electromenager', // pas de ligne dans Plus : l'écran s'ouvre depuis l'Électroménager
  icone: ICO,
  description: 'Robot aspirateur : pièces, modes, programmes et alertes',
  libelle: 'Robot',
  tables: { robot_programmes: 'robot_programmes' },
  notifications: [
    { type: 'robot_alerte', libelle: 'Robot : problème', description: 'Robot coincé, bac à vider, programme qui n\'a pas démarré.' },
    { type: 'robot_fini', libelle: 'Robot : ménage terminé', description: 'Quand le robot a fini.' },
    { type: 'robot_bilan', libelle: 'Robot : bilan de la semaine', description: 'Le dimanche à 18 h : ménages faits et pièces à faire.' },
  ],
  charger,
  rendu,
  actions: {
    'robot-actualiser': () => { toast('Actualisation…'); lire(true); },
    'robot-carte-maj': () => { lireCarte(true); render(); },
    'robot-vue': (b) => { vue = b.dataset.v; render(); },
    'robot-quoi': (b) => { quoi = b.dataset.v; render(); },
    'robot-toucher': (b, e) => { const p = pointCarte(b, e); if (!p) return; grille = grille || developper(carte); basculer(pieceEn(carte, grille, p[0], p[1])); },
    'robot-piece': (b) => basculer(Number(b.dataset.id)),
    'robot-piece-regler': (b) => { feuille = feuillePiece(Number(b.dataset.id)); },
    'robot-piece-valeur': (b) => {
      const id = b.dataset.id, k = b.dataset.k;
      choix = { ...choix, [id]: { ...choix[id], [k]: k === 'mode' ? b.dataset.v : Number(b.dataset.v) } };
      const c = $(`[data-rb-piece="${id}"]`);
      if (c) c.innerHTML = feuille.corps();
    },
    'robot-piece-partout': (b) => { const r = choix[b.dataset.id]; choix = Object.fromEntries(Object.keys(choix).map((id) => [id, { ...r }])); closeSheet(); toast('Même mode dans toutes les pièces choisies'); },
    'robot-general': (b) => { const k = b.dataset.k; general = { ...general, [k]: k === 'mode' ? b.dataset.v : Number(b.dataset.v) }; render(); },
    'robot-zone-retirer': (b) => { zones = zones.filter((_, i) => i !== Number(b.dataset.i)); render(); },
    'robot-lancer': () => executer('lancer', { action: 'lancer', nettoyage: demande() }, 'Le robot démarre'),
    'robot-commande': async (b) => {
      const { nom, arg } = b.dataset;
      if (nom === 'arreter' && !(await confirmSheet('Arrêter ce nettoyage ? Il ne pourra pas être repris.', 'Arrêter'))) return;
      executer(nom, { action: 'commande', nom, arg }, FAITS[nom] || 'Fait');
    },
    'robot-usure': async (b) => { if (await confirmSheet(`Remettre le compteur à 100 % : ${b.dataset.nom} ?`, 'Remettre à 100 %', false)) executer('usure', { action: 'commande', nom: 'usure', arg: b.dataset.cle }, 'Compteur remis à 100 %'); },
    'robot-prog-nouveau': () => feuilleProgramme(null),
    'robot-prog': (b) => feuilleProgramme(programmes.find((p) => p.id === b.dataset.id)),
    'robot-prog-actif': async (b) => { const p = programmes.find((x) => x.id === b.dataset.id); try { await garderProgramme({ ...p, actif: b.checked }); toast(b.checked ? 'Programme activé' : 'Programme en pause'); } catch (e) { fail(e); } render(); },
    'robot-prog-lancer': (b) => { const p = programmes.find((x) => x.id === b.dataset.id); executer('lancer', { action: 'lancer', nettoyage: p.nettoyage }, `« ${p.nom} » démarre`); },
    'robot-prog-charger': (b) => {
      const p = programmes.find((x) => x.id === b.dataset.id), n = p.nettoyage;
      quoi = n.type; progCharge = p.id; vue = 'nettoyer';
      if (n.type === 'pieces') choix = Object.fromEntries(n.pieces.filter((x) => !carte || carte.pieces.some((y) => y.id === x.id)).map(({ id, ...r }) => [id, r]));
      else { const { type: _t, zones: z, carte: _c, ...r } = n; general = { ...general, ...r }; zones = z ? z.map((x) => [...x]) : zones; }
      closeSheet(); render();
    },
    'robot-prog-contenu': async () => { const p = programmes.find((x) => x.id === progCharge); try { await garderProgramme({ ...p, nettoyage: demande() }); progCharge = null; vue = 'programmes'; render(); toast('Programme mis à jour'); } catch (e) { fail(e); } },
    'robot-prog-lacher': () => { progCharge = null; render(); },
    'robot-prog-suppr': async (b) => {
      if (!(await confirmSheet('Supprimer ce programme ?', 'Supprimer'))) return;
      try { await Sync.supprimer(T.robot_programmes, b.dataset.id); programmes = programmes.filter((p) => p.id !== b.dataset.id); if (progCharge === b.dataset.id) progCharge = null; enregistrer(); closeSheet(); render(); } catch (e) { fail(e); }
    },
    'robot-prog-robot-suppr': async (b) => { if (await confirmSheet('Supprimer ce programme du robot ? Il disparaîtra aussi de Dreamehome.', 'Supprimer')) executer('programmeRobot', { action: 'commande', nom: 'programmeRobot', arg: b.dataset.id }, 'Programme supprimé'); },
    'robot-interdits': feuilleInterdits,
    'robot-outil': (b) => { edition.outil = b.dataset.v; dessinerEdition(); },
    'robot-interdit-retirer': (b) => { edition[b.dataset.k].splice(Number(b.dataset.i), 1); dessinerEdition(); },
    'robot-interdits-ok': async (b) => {
      const { murs, interdits, sansSerpillere } = edition;
      b.disabled = true; b.textContent = 'Envoi au robot…';
      if (await executer('interdits', { action: 'interdits', murs, interdits, sansSerpillere }, 'Zones enregistrées')) closeSheet(); else dessinerEdition();
    },
    'robot-retards': () => {
      const l = suiviPieces(cx.suivi, carte).filter((p) => p.retard);
      quoi = 'pieces'; choix = {}; vue = 'nettoyer'; progCharge = null;
      for (const p of l) choix[p.id] = reglagePiece(p.id);
      render(); window.scrollTo(0, 0);
    },
    'robot-ordre': () => {
      const o = ordrePieces(carte);
      ordre = [...o, ...carte.pieces.map((p) => p.id).filter((id) => !o.includes(id))];
      openSheet(`${sheetHead('Ordre des pièces')}<div class="stack" data-rb-ordre></div>`, { onClose: () => { ordre = null; } });
      dessinerOrdre();
    },
    'robot-ordre-bouger': (b) => { const i = Number(b.dataset.i), j = i + Number(b.dataset.v); [ordre[i], ordre[j]] = [ordre[j], ordre[i]]; dessinerOrdre(); },
    'robot-ordre-ok': () => { const ids = ordre; closeSheet(); executer('ordre', { action: 'ordre', ids }, 'Ordre enregistré'); },
    'robot-ordre-auto': () => { closeSheet(); executer('ordre', { action: 'ordre', ids: [] }, 'Le robot décide de l\'ordre'); },
    'robot-decoupe': (b) => feuilleDecoupe(b.dataset.v),
    'robot-decoupe-piece': (b) => {
      const id = Number(b.dataset.id), l = edition.pieces;
      edition.pieces = l.includes(id) ? l.filter((x) => x !== id) : edition.outil === 'coupe' ? [id] : [...l, id].slice(-2);
      edition.coupe = null; dessinerEdition();
    },
    'robot-decoupe-ok': async (b) => {
      const { outil, pieces, coupe } = edition;
      b.disabled = true; b.textContent = 'Envoi au robot…';
      choix = {};
      const ok = await executer(outil, outil === 'coupe' ? { action: 'couper', id: pieces[0], trait: coupe } : { action: 'reunir', ids: pieces }, outil === 'coupe' ? 'Pièce coupée en deux' : 'Pièces réunies');
      if (ok) closeSheet(); else dessinerEdition();
    },
    'robot-cartographier': async () => {
      if (!(await confirmSheet('Refaire la carte ? Le robot parcourt tout le logement sans nettoyer. Ouvre les portes et laisse-le partir de sa base. À la fin, tu choisiras de garder la nouvelle carte ou l\'ancienne.', 'Refaire la carte', false))) return;
      executer('cartographier', { action: 'cartographier' }, 'Le robot part faire sa carte');
    },
    'robot-carte-nouvelle': async (b) => {
      const garder = b.dataset.v === '1';
      if (!(await confirmSheet(garder ? 'Garder la nouvelle carte ? L\'ancienne sera remplacée, avec ses noms de pièces et ses zones interdites.' : 'Jeter la nouvelle carte et revenir à l\'ancienne ?', garder ? 'Garder la nouvelle' : 'Revenir à l\'ancienne'))) return;
      choix = {}; zones = [];
      executer('carteNouvelle', { action: 'carteNouvelle', garder }, garder ? 'Nouvelle carte gardée' : 'Ancienne carte conservée');
    },
    'robot-manuel': feuilleManuel,
    'robot-manuel-base': () => { if (manuel) manuel.base = true; closeSheet(); },
    'robot-carte-suppr': async (b) => {
      closeSheet();
      if (!(await confirmSheet(`Supprimer définitivement la carte « ${b.dataset.nom} » du robot ? Ses pièces, ses noms et ses zones interdites seront perdus, dans Dreamehome aussi.`, 'Supprimer la carte'))) return;
      executer('supprimerCarte', { action: 'supprimerCarte', id: Number(b.dataset.id) }, 'Carte supprimée');
    },
    'robot-noms': () => openSheet(`${sheetHead('Noms des pièces')}<ul class="rb-liste">${carte.pieces.map((p) => `<li><form class="row" data-form="robot-nom" data-id="${p.id}"><input class="input grow" name="nom" maxlength="20" required value="${esc(p.nom)}" aria-label="Nom de ${esc(p.nom)}"><button class="btn small">Enregistrer</button></form></li>`).join('')}</ul>`),
    'robot-etages': async () => {
      try {
        toast('Lecture des cartes…');
        const { etages } = await appeler('etages');
        if (!etages.length) { toast('Le robot n\'a pas de carte enregistrée.'); return; }
        const nom = (e, i) => esc(e.nom || `Carte ${i + 1}`);
        openSheet(`${sheetHead('Étages et cartes')}<ul class="rb-liste">${etages.map((e, i) => `<li class="row"><span class="grow"><b>${nom(e, i)}</b><br><span class="small muted">${e.pieces} pièces${e.courante ? ' · utilisée' : ''}</span></span>${e.courante ? '' : `<button class="btn small" data-act="robot-etage" data-id="${e.id}">Utiliser</button>`}${e.courante && etages.length > 1 ? '' : `<button class="btn small" data-act="robot-carte-suppr" data-id="${e.id}" data-nom="${nom(e, i)}">Supprimer</button>`}</li>`).join('')}</ul>`);
      } catch (e) { toast(e.message); }
    },
    'robot-etage': async (b) => { closeSheet(); choix = {}; zones = []; await executer('etage', { action: 'etage', id: Number(b.dataset.id) }, 'Étage changé'); },
    'robot-choisir': async (b) => { if (b.getAttribute('aria-pressed') === 'true') return; carte = null; choix = {}; zones = []; historique = null; essaiCarte = 0; essaiDetails = 0; await executer('choisir', { action: 'choisir', did: b.dataset.did }, 'Robot changé'); },
    'robot-delier': async () => {
      if (!(await confirmSheet('Délier le robot ? Les programmes de Tribu ne partiront plus ; ils restent enregistrés.', 'Délier'))) return;
      try { await appeler('delier'); cx = null; carte = null; choix = {}; zones = []; historique = null; enregistrer(); render(); toast('Robot délié'); } catch (e) { fail(e); }
    },
  },
  expose: { carteAccueil, resumeReglage, resumeNettoyage, resumeHoraire, reglageRobot, geometrie, developper, pieceEn, demandeActuelle, ordrePieces, suiviPieces, ilYA },
});

if (typeof document !== 'undefined') {
  // Réglages : interrupteurs et listes, envoyés dès le changement.
  document.addEventListener('change', async (e) => {
    const piece = e.target.dataset?.robotDelai;
    if (piece) { await executer('delai', { action: 'delai', id: Number(piece), jours: Number(e.target.value) }, 'Rappel enregistré'); return; }
    const cle = e.target.dataset?.robotRegler;
    if (!cle) return;
    await executer('regler', { action: 'regler', cle, valeur: e.target.type === 'checkbox' ? Number(e.target.checked) : Number(e.target.value) }, 'Réglage enregistré');
  });
  document.addEventListener('submit', async (e) => {
    const f = e.target, quel = f.dataset?.form;
    if (!/^robot-/.test(quel || '')) return;
    e.preventDefault();
    if (quel === 'robot-lier') {
      const btn = $('button', f), err = $('[data-erreur]', f), texte = btn.textContent;
      btn.disabled = true; btn.textContent = 'Connexion à Dreamehome…'; err.hidden = true;
      try {
        const r = await appeler('lier', { email: f.email.value.trim(), mdp: f.mdp.value });
        cx = r.cx; essaiCarte = 0; essaiDetails = 0; enregistrer();
        toast(r.connu ? 'Robot relié' : 'Robot relié. Ce modèle n\'est pas celui prévu : certaines fonctions peuvent manquer.');
        await charger(true, {}).catch(() => {}); render();
      } catch (x) { btn.disabled = false; btn.textContent = texte; f.mdp.value = ''; err.textContent = x.message; err.hidden = false; }
    }
    if (quel === 'robot-calme') executer('calme', { action: 'calme', actif: f.actif.checked, debut: f.debut.value, fin: f.fin.value }, 'Heures enregistrées');
    if (quel === 'robot-nom') { closeSheet(); executer('nommer', { action: 'nommer', id: Number(f.dataset.id), nom: f.nom.value.trim() }, 'Nom enregistré'); }
    if (quel === 'robot-programme') {
      const p = programmes.find((x) => x.id === f.dataset.id);
      const jours = [...f.querySelectorAll('[name=jour]:checked')].map((x) => Number(x.value));
      const ligne1 = { ...(p || { nettoyage: demande() }), nom: f.nom.value.trim(), jours, heure: jours.length ? f.heure.value || '09:00' : null, actif: jours.length > 0 && (p?.heure ? p.actif : true) };
      try { await garderProgramme(ligne1); closeSheet(); vue = 'programmes'; render(); toast('Programme enregistré'); } catch (x) { fail(x); }
    }
  });
}
