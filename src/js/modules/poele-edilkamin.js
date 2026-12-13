// Module « Poêle » (onglet Poêle) : l'appli du poêle à granulés (Edilkamin), hébergée avec son relais sur Netlify,
// affichée dans un cadre (iframe). Rien n'est recopié dans Tribu : identifiants Edilkamin, relevés et commandes
// restent du côté du relais. Voir INTEGRATION-TRIBU.md du projet « Appli Edilkamin ».
//  - Le code de la maison n'est jamais dans ce dépôt (public). L'appli du poêle le demande elle-même une fois par
//    appareil et le garde. S'il a été saisi sur l'Accueil de Tribu, il est gardé sur cet appareil seulement
//    (localStorage, jamais en base) et transmis au cadre par message, pour ne pas le saisir deux fois.
//  - Le cadre n'existe que pendant que l'onglet est affiché : l'appli du poêle ne relit l'état (et ne réveille
//    le poêle) que lorsqu'elle est visible. Un cadre caché resterait « au premier plan » pour elle et réveillerait
//    le poêle toutes les minutes : il est donc détruit dès qu'on quitte l'onglet.
//  - Le cadre est posé par-dessus la zone de contenu (hors de #main) : un nouvel affichage de Tribu pendant qu'on
//    est sur l'onglet ne le recharge pas.
const POELE_ORIGINE = 'https://poele-relais-test.netlify.app';

let hote = null;      // conteneur du cadre (dans body), ou null quand l'onglet n'est pas affiché
let cadre = null;
let observateur = null;

const actif = () => state.tab === 'poele-edilkamin';
// Code de la maison, sur cet appareil seulement (saisi depuis la carte Poêle de l'Accueil).
const CLE_CODE = 'poele:code';
const codeLocal = () => String(store.get(CLE_CODE, '') || '');
const retenirCode = (c) => store.set(CLE_CODE, String(c || '').trim());
const oublierCode = () => { try { localStorage.removeItem(CLE_CODE); } catch { /* stockage indisponible */ } };
const prenom = () => (memberById(state.compte?.member_id)?.nom || '').trim().slice(0, 30);

// Adresse du cadre : mode intégré (marge du haut réduite) et prénom ; jamais le code.
function adresseCadre() {
  const p = new URLSearchParams({ integre: '1' });
  if (prenom()) p.set('qui', prenom());
  return `${POELE_ORIGINE}/#${p.toString()}`;
}

// Couleurs de fond, de texte et de filets de l'univers de Tribu ; les couleurs d'usage du poêle (pièce, consigne,
// alertes) et ses polices restent les siennes (les polices de Tribu ne sont pas chargées dans le cadre).
function variablesTheme() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n) => cs.getPropertyValue(n).trim();
  const out = {};
  const map = { '--fond': '--bg', '--fond-2': '--bg', '--fond-carte': '--surface', '--encre': '--text', '--gris': '--muted', '--filet': '--border' };
  for (const [poele, tribu] of Object.entries(map)) if (v(tribu)) out[poele] = v(tribu);
  return out;
}

function placer() {
  if (!hote) return;
  const place = $('[data-poele-place]');
  const barre = Ecran.ordi() ? null : $('.tabbar');
  if (!place) return;
  const haut = Math.max(0, place.getBoundingClientRect().top);
  const bas = barre ? barre.getBoundingClientRect().height : 0;
  hote.style.top = `${haut}px`;
  hote.style.bottom = `${bas}px`;
}

function ouvrir() {
  if (hote) { placer(); return; }
  hote = document.createElement('div');
  hote.className = 'poele-hote';
  if (!navigator.onLine) {
    hote.innerHTML = `<div class="empty">${ICON.info}<p>Hors ligne : le poêle n'est pas joignable.</p><p class="small">Il réapparaît dès le retour du réseau.</p></div>`;
  } else {
    cadre = document.createElement('iframe');
    cadre.className = 'poele-cadre';
    cadre.title = 'Poêle à granulés';
    cadre.src = adresseCadre();
    cadre.setAttribute('allow', 'clipboard-write');
    hote.append(cadre);
  }
  document.body.append(hote);
  placer();
}

function fermer() {
  if (!hote) return;
  hote.remove();
  hote = null;
  cadre = null;
}

// Après chaque affichage de Tribu : le cadre suit l'onglet (créé en arrivant, détruit en partant).
function synchroniser() { if (actif() && $('[data-poele-place]')) ouvrir(); else fermer(); }

function surveiller() {
  if (observateur) return;
  const main = $('#main');
  if (!main || typeof MutationObserver === 'undefined') return;
  observateur = new MutationObserver(() => synchroniser());
  observateur.observe(main, { childList: true });
  window.addEventListener('resize', placer);
  window.addEventListener('online', () => { if (actif()) { fermer(); synchroniser(); } });
}

// L'appli du poêle annonce qu'elle est prête : on lui passe le thème de l'univers choisi, et le code s'il est
// connu sur cet appareil (adressé à la seule origine du relais).
window.addEventListener('message', (ev) => {
  if (ev.origin !== POELE_ORIGINE || !cadre || ev.source !== cadre.contentWindow) return;
  if (!ev.data || ev.data.type !== 'poele:pret') return;
  cadre.contentWindow.postMessage({ type: 'poele:theme', variables: variablesTheme() }, POELE_ORIGINE);
  if (codeLocal()) cadre.contentWindow.postMessage({ type: 'poele:acces', code: codeLocal(), qui: prenom() || 'Tribu' }, POELE_ORIGINE);
});

Modules.register({
  id: 'poele-edilkamin',
  onglet: 'poele',
  segment: 'Poêle',
  ordre: 10,
  libelle: 'Poêle',
  rendu: () => {
    surveiller();
    setTimeout(synchroniser, 0);
    return '<div class="poele-place" data-poele-place></div>';
  },
  expose: { POELE_ORIGINE, adresseCadre, variablesTheme, codeLocal, retenirCode, oublierCode, prenom },
});
