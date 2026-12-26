// Module « Électroménager » : le four Electrolux et le lave-vaisselle LG du foyer, par la fonction serveur « electromenager ».
//  • Accès officiels des deux marques : chaque appareil se relie une fois, avec des codes créés sur le site de la marque.
//    Les codes partent au serveur, qui les garde chiffrés ; ils ne restent pas sur l'appareil.
//  • Modes, bornes, commandes et réglages viennent de ce que la marque déclare pour le modèle relié (colonne « fonctions »).
//  • Allumer le four demande toujours une confirmation ; le serveur vérifie ensuite porte, commande à distance et réglages avant l'ordre de marche.
//  • Le robot garde son propre écran (module robot), ouvert depuis ici.
//  • Hors ligne, l'écran le dit et montre le dernier état connu : il n'affirme jamais qu'un four est éteint sans l'avoir lu.
//  • Alertes de fin et d'erreur : envoyées par le serveur (toutes les 5 min), même appli fermée.
const cache = Modules.cache('electromenager');
let appareils = [];   // lignes electro_appareils (sans les jetons)
let ouvert = null;    // marque dont le formulaire de liaison est déplié
let occupe = '';      // « marque:commande » en cours
let brouillon = null; // cuisson en préparation : { programme, temperature, duree, depart, sonde } (durées en secondes, null = aucune)
let deplies = {};     // marque → réglages dépliés
let avis = {};        // marque → dernier refus ou doute, affiché dans le bloc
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
// Commandes simples proposées pour un appareil : [{ nom, texte }]. L'allumage du four passe par le formulaire de cuisson.
const TEXTES = { PAUSE: 'Pause', RESUME: 'Reprendre', ON: 'Réveiller', OFF: 'Éteindre', POWER_ON: 'Allumer', POWER_OFF: 'Éteindre', WAKE_UP: 'Réveiller' };
const QUAND = { PAUSE: ['marche'], RESUME: ['pause'], ON: ['arret'], OFF: ['pret', 'fini'], POWER_ON: ['arret'], WAKE_UP: ['arret'], POWER_OFF: ['pret', 'fini'] };
const lancable = (a) => (a.marque === 'electrolux' ? a.etat.distance === true && a.etat.porte === 'fermee' : a.etat.distance !== false && a.etat.porte !== 'ouverte');
function commandesPossibles(a) {
  const e = a.etat, c = a.commandes || [];
  if (!e || a.statut !== 'ok' || !e.enLigne) return [];
  const l = [], four = a.marque === 'electrolux';
  if (c.includes('START') && lancable(a) && (e.phase === 'pause' ? !c.includes('RESUME') : !four && e.phase === 'pret')) l.push({ nom: 'START', texte: e.phase === 'pause' ? 'Reprendre' : 'Démarrer' });
  for (const nom of c) {
    if (nom === 'START' || nom === 'STOP' || (nom === 'RESUME' && !lancable(a))) continue;
    // Commande déclarée par la marque mais inconnue de Tribu : proposée sous son nom.
    if (!QUAND[nom] || QUAND[nom].includes(e.phase)) l.push({ nom, texte: TEXTES[nom] || nom.charAt(0) + nom.slice(1).toLowerCase().replace(/_/g, ' ') });
  }
  if ((four || c.includes('STOP')) && (ACTIFS.includes(e.phase) || e.phase === 'inconnu')) l.push({ nom: 'STOP', texte: four ? 'Arrêter le four' : 'Arrêter' });
  return l;
}
// Le formulaire de cuisson : 'lancer', 'modifier' ou null (four éteint côté commande à distance, porte ouverte, alarme…).
function cuissonPossible(a) {
  const e = a?.etat;
  if (a?.marque !== 'electrolux' || a.statut !== 'ok' || !e?.enLigne || e.distance !== true || !a.fonctions?.programmes?.some((p) => !p.surPlace)) return null;
  if (['marche', 'pause', 'differe'].includes(e.phase)) return (e.cavite ?? null) === (a.fonctions.cavite ?? null) ? 'modifier' : null;
  return ['pret', 'arret', 'fini'].includes(e.phase) ? 'lancer' : null;
}
// Point de départ du formulaire : la cuisson en cours, ou les valeurs d'usine du mode.
function brouillonPour(a, code) {
  const l = a.fonctions.programmes.filter((p) => !p.surPlace), e = a.etat, modifier = cuissonPossible(a) === 'modifier';
  const p = l.find((x) => x.code === (code ?? e.code)) || l.find((x) => x.code === 'TRUE_FAN') || l[0];
  const garde = modifier && p.code === e.code;
  const borne = ([min, max, , def], v) => Math.min(max, Math.max(min, v ?? def ?? min));
  return {
    programme: p.code,
    temperature: p.t ? borne(p.t, garde ? e.cible : null) : null,
    duree: !p.d ? null : garde ? (e.duree > 0 ? e.duree : null) : p.d[3] ?? (p.d[0] > 0 ? p.d[0] : null),
    depart: modifier && e.attente > 0 ? e.attente : null,
    sonde: e.sonde && p.sd ? borne(p.sd, garde ? e.consigneSonde : null) : null,
  };
}
const dureeTexte = (s) => (s < 60 || s % 60 ? `${Math.floor(s / 60) ? `${Math.floor(s / 60)} min ` : ''}${s % 60} s` : duree(s * 1000));
function resumeCuisson(a, b) {
  const p = a.fonctions.programmes.find((x) => x.code === b.programme);
  return [p.nom, b.temperature != null ? `${fmtNum(b.temperature)} °C` : '', b.sonde != null ? `jusqu'à ${fmtNum(b.sonde)} °C à cœur` : b.duree ? `pendant ${dureeTexte(b.duree)}` : 'sans durée', b.depart ? `départ dans ${dureeTexte(b.depart)}` : ''].filter(Boolean).join(', ');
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
  const { data, error } = await db.from('electro_appareils').select('marque, nom, modele, commandes, fonctions, statut, etat, etat_le').eq('foyer_id', foyer());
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
const saisie = () => /^(INPUT|SELECT)$/.test(document.activeElement?.tagName || '') && !!document.activeElement.closest('.elm');
function redessiner() {
  if (typeof document === 'undefined' || sheets.length) return;
  // Pas de redessin pendant une saisie.
  if (state.tab === 'electromenager') { if (!ouvert && !brouillon && !saisie()) render(); return; }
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

// Envoie une demande au serveur ; un refus ou un doute reste écrit dans le bloc, pas seulement dans un message fugitif.
async function executer(marque, cle, action, corps, dire) {
  if (occupe) return false;
  if (!enLigne()) { toast(`Il faut une connexion internet pour commander ${DEFS[marque].le}.`); return false; }
  occupe = `${marque}:${cle}`; avis[marque] = ''; render();
  let r = null;
  try {
    r = await appeler(action, { marque, ...corps });
    remplacer(r.appareil);
    const texte = dire(r);
    if (r.confirme) toast(texte); else avis[marque] = texte;
  } catch (e) { avis[marque] = e.message; }
  occupe = ''; render();
  if (avis[marque]) { toast(avis[marque]); lire(true); }
  return !!r?.confirme;
}
const DOUTE = { electrolux: 'Commande envoyée, mais le four ne l\'a pas confirmée. Va vérifier sur place.', lg: 'Commande envoyée, sans confirmation. Vérifie l\'appareil avant de recommencer.' };
const FAITS = { START: ['Le four reprend', 'Le lave-vaisselle démarre'], RESUME: ['Le four reprend', 'Le lave-vaisselle reprend'], STOP: ['Le four est arrêté', 'Le lave-vaisselle est arrêté'], DIFFERER: ['', 'Départ différé réglé'] };
const commander = (marque, nom, plus = {}) => executer(marque, nom, 'commande', { nom, ...plus }, (r) => (r.confirme ? FAITS[nom]?.[DEFS[marque].ordre] || 'C\'est fait' : DOUTE[marque]));
function regler(marque, cle, valeur) {
  const nom = appareils.find((a) => a.marque === marque)?.fonctions?.reglages?.find((x) => x.cle === cle)?.nom || 'Réglage';
  return executer(marque, cle, 'regler', { cle, valeur }, (r) => (r.confirme ? `${nom} : c'est réglé` : `${nom} : ${DEFS[marque].le} n'a pas confirmé.`));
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
// --- Cuisson ---
const LIMITE_S = (p) => p[2] < 60 && p[1] <= 600; // programmes très courts (pizza) : saisie en secondes
function champNombre(nom, texte, limites, valeur, { unite, diviseur = 1, vide = '' } = {}) {
  const [min, max, pas] = limites.slice(0, 3).map((x) => x / diviseur);
  if (min === max) return `<p class="small">${texte} : ${fmtNum(min)} ${unite}, fixé par ce mode.</p>`;
  return `<label class="field"><span>${texte} (${unite}), de ${fmtNum(min)} à ${fmtNum(max)}</span><input class="input" name="${nom}" type="number" inputmode="numeric" min="${min}" max="${max}" step="${pas || 'any'}" value="${valeur == null ? '' : valeur / diviseur}" ${vide ? `placeholder="${vide}"` : 'required'}></label>`;
}
const uniteDuree = (p) => (LIMITE_S(p) ? { unite: 's' } : { unite: 'min', diviseur: 60 });
function formulaireCuisson(a, sorte) {
  const b = brouillon, l = a.fonctions.programmes, p = l.find((x) => x.code === b.programme), surPlace = l.filter((x) => x.surPlace);
  return `<form class="stack elm-cuisson" data-form="electromenager-cuire">
    <label class="field"><span>Mode de cuisson</span><select class="input" name="programme">${l.filter((x) => !x.surPlace).map((x) => `<option value="${esc(x.code)}" ${x.code === b.programme ? 'selected' : ''}>${esc(x.nom)}</option>`).join('')}</select></label>
    ${p.t ? champNombre('temperature', 'Température', p.t, b.temperature, { unite: '°C' }) : ''}
    ${a.etat.sonde && p.sd ? champNombre('sonde', 'Température à cœur, sonde branchée', p.sd, b.sonde, { unite: '°C' }) : p.d ? champNombre('duree', 'Durée', p.d, b.duree, { ...uniteDuree(p.d), vide: p.d[0] > 0 ? '' : 'Sans durée' }) : ''}
    ${p.s && sorte === 'lancer' ? champNombre('depart', 'Départ différé', [Math.max(p.s[0], p.s[2]), p.s[1], p.s[2]], b.depart, { unite: 'min', diviseur: 60, vide: 'Tout de suite' }) : ''}
    <div class="grid2"><button type="button" class="btn" data-act="electromenager-cuire-fermer">Annuler</button><button class="btn primary">${sorte === 'lancer' ? 'Allumer le four' : 'Appliquer'}</button></div>
    ${surPlace.length ? `<p class="small elm-doux">À lancer sur le four seulement, Electrolux l'interdit à distance : ${esc(surPlace.map((x) => x.nom.toLowerCase()).join(', '))}.</p>` : ''}
  </form>`;
}
function lireFormulaire(f, a) {
  const p = a.fonctions.programmes.find((x) => x.code === f.programme.value);
  const v = (nom, k = 1) => (f[nom] && f[nom].value !== '' ? Math.round(Number(f[nom].value) * k * 10) / 10 : null);
  const fixe = (limites) => (limites && limites[0] === limites[1] ? limites[0] : null);
  return {
    programme: p.code, temperature: fixe(p.t) ?? v('temperature'), sonde: a.etat.sonde ? fixe(p.sd) ?? v('sonde') : null,
    duree: a.etat.sonde && p.sd ? null : fixe(p.d) ?? v('duree', p.d && LIMITE_S(p.d) ? 1 : 60), depart: v('depart', 60),
  };
}
async function cuire(b) {
  const a = appareils.find((x) => x.marque === 'electrolux'), sorte = cuissonPossible(a);
  if (!sorte) { toast('Le four n\'est plus dans un état qui le permet.'); brouillon = null; render(); return; }
  brouillon = b;
  const fin = b.duree || b.sonde != null ? '' : ' Sans durée, il chauffera jusqu\'à ce que quelqu\'un l\'arrête.';
  const question = sorte === 'lancer' ? `Allumer le four : ${resumeCuisson(a, b)} ?${fin} Vérifie que rien n'est resté dedans et que quelqu'un est à la maison.` : `Modifier la cuisson : ${resumeCuisson(a, b)} ?${fin}`;
  if (!(await confirmSheet(question, sorte === 'lancer' ? 'Allumer le four' : 'Appliquer', sorte === 'lancer'))) return;
  const { depart, ...reste } = b;
  brouillon = null;
  executer('electrolux', 'cuire', 'cuire', { ...reste, ...(sorte === 'lancer' && depart ? { depart } : {}), demarrer: sorte === 'lancer' },
    (r) => (!r.confirme ? DOUTE.electrolux : sorte === 'modifier' ? 'Cuisson modifiée' : depart ? 'Départ différé réglé' : 'Le four est allumé'));
}

// --- Réglages déclarés par l'appareil ---
const LUMIERE = /(^|\.)cavityLight$/;
function ligneReglage(a, r) {
  const v = a.etat.valeurs?.[r.cle], attrs = `data-elm-reglage="${esc(r.cle)}" data-marque="${a.marque}" ${occupe ? 'disabled' : ''}`;
  if (r.type === 'bool') return `<label class="check"><input type="checkbox" ${attrs} ${v === true ? 'checked' : ''}> ${esc(r.nom)}</label>`;
  if (r.type === 'choix') return `<label class="field"><span>${esc(r.nom)}</span><select class="input" ${attrs}>${r.valeurs.some(([x]) => x === v) ? '' : '<option value="" selected>Non communiqué</option>'}${r.valeurs.map(([x, t], i) => `<option value="${i}" ${x === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
  const k = r.unite === 's' ? 60 : 1;
  return `<label class="field"><span>${esc(r.nom)}${r.unite ? ` (${k === 60 ? 'min' : r.unite})` : ''}, de ${fmtNum(r.plage[0] / k)} à ${fmtNum(r.plage[1] / k)}</span><input class="input" type="number" inputmode="numeric" min="${r.plage[0] / k}" max="${r.plage[1] / k}" step="${r.plage[2] / k || 'any'}" value="${v == null ? '' : v / k}" ${attrs}></label>`;
}
function blocReglages(a) {
  const l = (a.fonctions?.reglages || []).filter((r) => !LUMIERE.test(r.cle));
  if (!l.length) return '';
  const o = !!deplies[a.marque];
  return `<button class="btn small elm-deplier" data-act="electromenager-reglages" data-marque="${a.marque}" aria-expanded="${o}">${o ? 'Masquer les réglages' : `Réglages (${l.length})`}</button>${o ? `<div class="stack">${l.map((r) => ligneReglage(a, r)).join('')}</div>` : ''}`;
}
function blocDiffere(a) {
  const d = a.fonctions?.differe;
  if (a.marque !== 'lg' || !d || a.etat.phase !== 'pret' || !lancable(a)) return '';
  const heures = []; for (let h = Math.max(1, d[0]); h <= d[1]; h += d[2]) heures.push(h);
  return `<label class="field"><span>Ou le lancer plus tard</span><select class="input" data-elm-differer ${occupe ? 'disabled' : ''}><option value="">Choisir un délai</option>${heures.map((h) => `<option value="${h}">Dans ${h} h, vers ${heureCourte(Date.now() + h * 3600e3)}</option>`).join('')}</select></label>`;
}
function blocRobot() {
  const X = Modules.get('robot')?.expose;
  if (!X) return '';
  const carte = X.carteAccueil?.();
  return `<div class="elm-robot">${carte || `<section class="card elm-bloc"><h3 class="elm-titre">${Modules.get('robot').icone} Robot</h3><p class="small">Relie le robot aspirateur pour choisir les pièces et programmer le ménage.</p></section>`}
    <button class="btn block" data-act="tab" data-tab="robot">${carte ? 'Carte, pièces et programmes du robot' : 'Relier le robot'}</button></div>`;
}
function bloc(marque) {
  const d = DEFS[marque];
  const a = appareils.find((x) => x.marque === marque);
  const titre = `<h3 class="elm-titre">${d.ico} ${d.nom}</h3>`;
  if (!a || a.statut !== 'ok') {
    const texte = a ? `La liaison avec ${d.marque} a expiré : il faut créer de nouveaux codes. Les alertes sont suspendues.` : `Relie ${d.le} ${d.marque} pour le commander d'ici et être prévenu à la fin.`;
    return `<section class="card elm-bloc">${titre}<p class="small">${texte}</p>${ouvert === marque ? formulaire(marque) : `<button class="btn primary" data-act="electromenager-ouvrir" data-marque="${marque}">${a ? 'Relier de nouveau' : `Relier ${d.le}`}</button>`}
      ${a ? `<button class="btn small" data-act="electromenager-delier" data-marque="${marque}">Délier</button>` : ''}</section>`;
  }
  const e = a.etat;
  const lu = a.etat_le ? `lu à ${heureCourte(a.etat_le)}` : '';
  const pied = `<div class="row small"><span class="elm-doux grow">${esc([d.marque, a.modele, lu].filter(Boolean).join(' · '))}</span><button class="btn small" data-act="electromenager-delier" data-marque="${marque}">Délier</button></div>`;
  if (!e) return `<section class="card elm-bloc">${titre}<p class="small">${esc(a.erreur || 'Lecture de l\'état…')}</p>${pied}</section>`;
  const p = e.enLigne ? progres(e) : null;
  const boutons = commandesPossibles(a).map((c) => `<button class="btn ${c.nom === 'START' ? 'primary' : ''}" data-act="electromenager-commande" data-marque="${marque}" data-nom="${c.nom}" ${occupe ? 'disabled' : ''}>${occupe === `${marque}:${c.nom}` ? 'Envoi…' : c.texte}</button>`).join('');
  const sorte = cuissonPossible(a);
  const lumiere = e.enLigne ? (a.fonctions?.reglages || []).find((x) => LUMIERE.test(x.cle)) : null;
  const allumee = lumiere && e.valeurs?.[lumiere.cle] === true;
  const enPreparation = brouillon && sorte && marque === 'electrolux';
  const cuisson = !sorte || enPreparation ? '' : `<button class="btn ${sorte === 'lancer' ? 'primary' : ''}" data-act="electromenager-cuire" ${occupe ? 'disabled' : ''}>${occupe === 'electrolux:cuire' ? 'Réglage du four…' : sorte === 'lancer' ? 'Allumer le four' : 'Modifier la cuisson'}</button>`;
  const eclairage = lumiere ? `<button class="btn" data-act="electromenager-lumiere" data-cle="${esc(lumiere.cle)}" data-v="${allumee ? '' : '1'}" aria-pressed="${allumee}" ${occupe ? 'disabled' : ''}>${allumee ? 'Éteindre la lumière' : 'Allumer la lumière'}</button>` : '';
  const verrou = marque === 'electrolux' && e.enLigne && e.distance !== true;
  const distance = marque === 'lg' && e.enLigne && e.phase === 'pret' && a.commandes?.includes('START') && e.distance === false;
  return `<section class="card elm-bloc ${e.enLigne && ACTIFS.includes(e.phase) ? 'elm-actif' : ''}">${titre}
    <p class="elm-gros">${esc(e.enLigne ? e.libelle : e.phase === 'fini' ? e.libelle : 'Hors ligne')}</p>
    ${e.enLigne ? `${resumeTemps(e) ? `<p>${esc(resumeTemps(e))}</p>` : ''}${mesures(e) ? `<p class="small">${esc(mesures(e))}</p>` : ''}`
    : e.phase !== 'fini' ? `<p class="small elm-alerte">${marque === 'electrolux' ? 'Tribu ne peut pas savoir si le four chauffe : vérifie sur place.' : 'Le lave-vaisselle ne répond pas.'}</p>${e.phase !== 'inconnu' ? `<p class="small elm-doux">Dernier état connu : ${esc(e.libelle.toLowerCase())}.</p>` : ''}` : ''}
    ${p != null ? `<div class="elm-progres" role="progressbar" aria-valuenow="${p}" aria-valuemin="0" aria-valuemax="100" aria-label="Avancement"><i style="width:${p}%"></i></div>` : ''}
    ${e.enLigne ? (e.alertes || []).map((x) => `<p class="small elm-alerte">${esc(x)}</p>`).join('') : ''}
    ${avis[marque] ? `<p class="small elm-alerte" role="status">${esc(avis[marque])}</p>` : ''}
    ${enPreparation ? formulaireCuisson(a, sorte) : ''}
    ${cuisson || boutons || eclairage ? `<div class="elm-boutons">${cuisson}${boutons}${eclairage}</div>` : ''}
    ${verrou ? '<p class="small elm-doux">Pour l\'allumer d\'ici, active d\'abord la commande à distance sur l\'écran du four.</p>' : ''}
    ${e.enLigne ? blocDiffere(a) + blocReglages(a) : ''}
    ${distance ? '<p class="small elm-doux">Pour le démarrer d\'ici, active d\'abord « Démarrage à distance » sur le lave-vaisselle.</p>' : ''}
    ${a.erreur ? `<p class="small elm-alerte">${esc(a.erreur)}</p>` : ''}${pied}</section>`;
}
function rendu() {
  programmer();
  return `<div class="elm">${Object.keys(DEFS).map(bloc).join('')}${blocRobot()}
    <p class="small elm-doux elm-note">Le foyer est prévenu à la fin, avec jusqu'à cinq minutes de retard : garde la minuterie du four.</p></div>`;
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
  ordre: 6.5,
  icone: ICO,
  description: 'Four, lave-vaisselle et robot : commandes, réglages et alertes',
  libelle: 'Électroménager',
  notifications: [
    { type: 'electro_fini', libelle: 'Électroménager : terminé', description: 'Quand le four ou le lave-vaisselle a fini.' },
    { type: 'electro_alerte', libelle: 'Électroménager : problème', description: 'Erreur, alarme, liquide de rinçage, liaison à refaire.' },
  ],
  charger,
  rendu,
  actions: {
    'electromenager-ouvrir': (b) => { ouvert = b.dataset.marque; render(); },
    'electromenager-reglages': (b) => { deplies = { ...deplies, [b.dataset.marque]: !deplies[b.dataset.marque] }; render(); },
    'electromenager-cuire': () => { brouillon = brouillonPour(appareils.find((a) => a.marque === 'electrolux')); render(); },
    'electromenager-cuire-fermer': () => { brouillon = null; render(); },
    'electromenager-lumiere': (b) => regler('electrolux', b.dataset.cle, !!b.dataset.v),
    'electromenager-commande': async (b) => {
      const { marque, nom } = b.dataset;
      const four = marque === 'electrolux', reprise = nom === 'RESUME' || (four && nom === 'START');
      const question = nom === 'STOP' ? (four ? 'Arrêter le four ? La cuisson en cours sera interrompue.' : 'Arrêter le lave-vaisselle ?')
        : reprise ? `${four ? 'Le four va se remettre à chauffer' : 'Le lavage va reprendre'}. Continuer ?` : nom === 'START' ? 'Démarrer le lave-vaisselle ? Vérifie que la vaisselle et le détergent sont en place.' : '';
      if (!question || (await confirmSheet(question, nom === 'STOP' ? 'Arrêter' : reprise ? 'Reprendre' : 'Démarrer', nom === 'STOP'))) commander(marque, nom);
    },
    'electromenager-delier': async (b) => {
      const { marque } = b.dataset;
      if (!(await confirmSheet(`Délier ${DEFS[marque].le} ? Tribu oubliera ses codes et n'enverra plus d'alerte.`, 'Délier'))) return;
      try { await appeler('delier', { marque }); garder(appareils.filter((a) => a.marque !== marque)); ouvert = null; render(); toast('Appareil délié'); } catch (e) { fail(e); }
    },
  },
  expose: { carteAccueil, duree, resumeTemps, progres, commandesPossibles, cuissonPossible, brouillonPour, resumeCuisson, mesures },
});

if (typeof document !== 'undefined') {
  document.addEventListener('change', async (ev) => {
    const x = ev.target;
    if (x.name === 'programme' && x.form?.dataset.form === 'electromenager-cuire') { brouillon = brouillonPour(appareils.find((a) => a.marque === 'electrolux'), x.value); render(); return; }
    if (x.matches?.('[data-elm-differer]')) {
      const h = Number(x.value);
      if (!h) return;
      if (await confirmSheet(`Lancer le lave-vaisselle dans ${h} h ? Vérifie que la vaisselle et le détergent sont en place.`, 'Programmer', false)) commander('lg', 'DIFFERER', { heures: h }); else render();
      return;
    }
    if (!x.dataset?.elmReglage) return;
    const { elmReglage: cle, marque } = x.dataset;
    const r = appareils.find((a) => a.marque === marque)?.fonctions?.reglages?.find((y) => y.cle === cle);
    if (!r || (r.type !== 'bool' && x.value === '')) return;
    if (r.type === 'nombre' && !x.checkValidity()) { x.reportValidity(); return; }
    x.blur();
    regler(marque, cle, r.type === 'bool' ? x.checked : r.type === 'choix' ? r.valeurs[Number(x.value)][0] : Number(x.value) * (r.unite === 's' ? 60 : 1));
  });
  document.addEventListener('submit', async (ev) => {
    const f = ev.target;
    if (f.dataset?.form === 'electromenager-cuire') { ev.preventDefault(); cuire(lireFormulaire(f, appareils.find((a) => a.marque === 'electrolux'))); return; }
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
