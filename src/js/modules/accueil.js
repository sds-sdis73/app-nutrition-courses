// Module « Accueil » (premier onglet) : le résumé de la maison en quatre cartes.
//  1. Poêle : température de la pièce, état, consigne, alarme, granulés. Lecture seule : aucune commande ici
//     (la température se règle dans l'onglet Poêle › Programme). Lu au relais avec ?max=1200 : le relais relève
//     déjà le poêle toutes les 15 min, donc l'Accueil ne le réveille pas, sauf si le dernier relevé a plus de 20 min.
//     Relu au plus une fois par minute, seulement quand l'Accueil est affiché et l'appli au premier plan.
//  2. Énergie : la consommation d'hier (tuile du module energie, rangé dans Plus ; la carte ouvre le détail).
//  3. Repas du jour : le planning Monsieur Cuisine du jour (ou du prochain jour prévu).
//  4. Tâches à faire : en retard et du jour, cochables d'ici.
//  5. Météo : la station du foyer (carte fournie par le module meteo, rangé dans Plus ; se met à jour seule).
//  6. Robot : son état et ses alertes (carte fournie par le module robot ; absente tant qu'aucun robot n'est relié).
//  7. Électroménager : four et lave-vaisselle (carte fournie par le module electromenager ; seulement quand un appareil tourne ou a fini).
// Le code de la maison n'est demandé qu'ici, une fois par appareil, et gardé sur l'appareil (module poele-edilkamin).

const PHASES_POELE = { 0: 'Éteint', 1: 'Allumage', 2: 'En chauffe', 3: 'Extinction', 4: 'Refroidissement', 5: 'Nettoyage final' };
const ALARMES_POELE = {
  1: 'Conduit de fumée obstrué', 2: 'Panne de l\'extracteur de fumées', 3: 'Fin de granulés', 4: 'Échec d\'allumage',
  5: 'Alarme non nommée', 6: 'Sonde de fumées en panne', 7: 'Surchauffe des fumées', 8: 'Thermostat de sécurité du réservoir',
  9: 'Panne du motoréducteur (vis)', 10: 'Surchauffe de la carte', 11: 'Pressostat de sécurité', 12: 'Sonde d\'ambiance en panne',
  13: 'Sonde 2 en panne', 14: 'Sonde 3 en panne', 15: 'Thermostat de sécurité', 16: 'Capteur de pression en panne',
  17: 'Sonde extérieure en panne', 18: 'Sonde du ballon en panne', 19: 'Échec du nettoyage du creuset', 20: 'Panne de la régulation (triac)',
  21: 'Coupure de courant', 22: 'Porte ouverte', 23: 'Surchauffe du panneau', 24: 'Fusible de la carte',
};
const MAX_AGE_POELE = 1200;     // secondes : au-delà seulement, le relais réveille le poêle
const RELECTURE_MS = 60 * 1000; // une lecture par minute au plus

const P = () => Modules.get('poele-edilkamin')?.expose || null;
const cacheAcc = Modules.cache('accueil');
// statut : 'code' (pas de code sur l'appareil), 'refus' (code refusé), 'ok', 'erreur' (relais injoignable).
let poele = { statut: 'code', etat: null, granules: null, recu: 0 };
let lecture = null;
let minuteur = null;

const virgule = (n, d = 1) => Number(n).toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });

// --- Fonctions pures (testées) ----------------------------------------------
function etatPoele(e) {
  if (!e) return { texte: 'Inconnu', ton: '' };
  if (e.alarme) return { texte: `Alarme : ${ALARMES_POELE[e.alarme] || `code ${e.alarme}`}`, ton: 'danger' };
  if (!e.allume && !e.phase) return { texte: e.chrono?.actif ? 'Éteint (programme)' : 'Éteint', ton: '' };
  const ph = PHASES_POELE[e.phase] || `Phase ${e.phase}`;
  return { texte: e.phase === 2 && e.puissance ? `${ph} · P${e.puissance}` : ph, ton: e.phase === 2 ? 'ok' : 'alerte' };
}
const consoPoele = (p, rg) => (p >= 1 ? rg.conso_p1 + ((Math.min(p, 5) - 1) * (rg.conso_p5 - rg.conso_p1)) / 4 : 0);
// Granulés restants (kg) et heures d'autonomie, comme dans l'appli du poêle (estimation sans capteur de niveau).
function autonomiePoele(e, g, maintenant = Date.now()) {
  if (!e || !g || typeof g.stock_kg !== 'number' || !g.reglages) return null;
  const brule = e.allume && (e.phase === 1 || e.phase === 2);
  let kg = g.stock_kg;
  if (brule && g.dernier?.t) kg -= consoPoele(e.puissance, g.reglages) * Math.max(0, maintenant - g.dernier.t) / 3600000;
  kg = Math.max(0, kg);
  const p = brule ? e.puissance : (e.auto ? 3 : e.puissance_manuelle);
  const r = consoPoele(p || 3, g.reglages);
  const h = r ? kg / r : null;
  return { kg, h, marche: brule, bas: h !== null && h < (g.reglages.alerte_h || 4) };
}
function ageReleve(s) {
  if (s == null || !Number.isFinite(s)) return '';
  if (s < 90) return 'relevé à l\'instant';
  if (s < 3600) return `relevé il y a ${Math.round(s / 60)} min`;
  return `relevé il y a ${Math.floor(s / 3600)} h`;
}

// --- Lecture du relais --------------------------------------------------------
function chargerCache() {
  const c = cacheAcc.get('poele', null);
  if (c && c.etat) poele = { statut: P()?.codeLocal() ? 'ok' : 'code', etat: c.etat, granules: c.granules, recu: c.recu || 0, ancien: true };
}

async function lirePoele(force = false) {
  const code = P()?.codeLocal();
  if (!code) { poele = { ...poele, statut: 'code' }; return; }
  if (lecture) return lecture;
  if (!force && poele.statut === 'ok' && !poele.ancien && Date.now() - poele.recu < RELECTURE_MS) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  lecture = (async () => {
    try {
      const r = await fetch(`${P().POELE_ORIGINE}/api/etat?max=${MAX_AGE_POELE}`, { headers: { 'X-Code': code }, cache: 'no-store' });
      if (r.status === 401 || r.status === 403) { poele = { statut: 'refus', etat: null, granules: null, recu: 0 }; return; }
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok || !j.etat) { poele = { ...poele, statut: poele.etat ? 'ok' : 'erreur', erreur: true }; return; }
      poele = { statut: 'ok', etat: j.etat, granules: j.granules || null, recu: Date.now() };
      cacheAcc.set('poele', { etat: j.etat, granules: j.granules || null, recu: poele.recu });
    } catch {
      poele = { ...poele, statut: poele.etat ? 'ok' : 'erreur', erreur: true };
    } finally {
      lecture = null;
      redessinerPoele();
    }
  })();
  return lecture;
}

const affiche = () => state.tab === 'accueil' && typeof document !== 'undefined' && !document.hidden;
function redessinerPoele() {
  const el = typeof document !== 'undefined' && $('[data-acc-poele]');
  if (el && state.tab === 'accueil') el.outerHTML = cartePoele();
}
// Relecture tant que l'Accueil est affiché ; rien en arrière-plan ni sur les autres onglets.
function programmer() {
  if (minuteur) return;
  minuteur = setInterval(() => {
    if (state.tab !== 'accueil') { clearInterval(minuteur); minuteur = null; return; }
    if (affiche()) lirePoele();
  }, RELECTURE_MS);
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (affiche()) lirePoele(); });

// --- Cartes ------------------------------------------------------------------
function entete(icone, titre, onglet) {
  return `<button class="acc-tete" data-act="tab" data-tab="${onglet}"><span class="acc-ico">${icone}</span><h2>${esc(titre)}</h2><span class="acc-voir">${ICON.next}</span></button>`;
}

function cartePoele() {
  const tete = entete(ONGLETS.find((o) => o.id === 'poele')?.icone || '', 'Poêle', 'poele');
  let corps;
  if (!P()) corps = '<p class="muted">Module du poêle absent.</p>';
  else if (poele.statut === 'code' || poele.statut === 'refus') {
    corps = `<p class="muted">${poele.statut === 'refus' ? 'Le code de la maison a été refusé. ' : ''}Saisissez le code de la maison une fois sur cet appareil pour voir le poêle ici.</p>
      <button class="btn soft block" data-act="accueil-code">Saisir le code</button>`;
  } else if (!poele.etat) {
    corps = poele.statut === 'erreur' ? '<p class="muted">Relais du poêle injoignable pour l\'instant.</p>' : '<div class="spinner"></div>';
  } else {
    const e = poele.etat;
    const st = etatPoele(e);
    const age = (e.age_s || 0) + (poele.recu ? (Date.now() - poele.recu) / 1000 : 0);
    const au = autonomiePoele(e, poele.granules);
    const gran = au ? `${virgule(au.kg, 1)} kg de granulés${au.h !== null ? ` · ${au.marche ? '' : 'à P3 : '}≈ ${virgule(au.h, 0)} h` : ''}` : '';
    corps = `<div class="acc-poele">
        <div class="acc-gros">${e.piece != null ? `${virgule(e.piece, 1)}<small> °C</small>` : '–'}</div>
        <div class="acc-poele-etat"><span class="acc-pastille ${st.ton}">${esc(st.texte)}</span>
          ${e.consigne != null ? `<span class="small muted">Consigne ${virgule(e.consigne, e.consigne % 1 ? 1 : 0)} °C${e.auto ? ' · auto' : ''}</span>` : ''}</div>
      </div>
      ${e.alarme ? `<p class="acc-alerte">${esc(ALARMES_POELE[e.alarme] || `Alarme ${e.alarme}`)} : à réarmer sur le poêle ou la télécommande.</p>` : ''}
      ${gran ? `<p class="small ${au.bas ? 'acc-alerte' : 'muted'}">${au.bas ? 'Granulés bas : ' : ''}${esc(gran)}</p>` : ''}
      ${e.entretien_requis ? '<p class="small acc-alerte">Entretien à prévoir.</p>' : ''}
      <p class="small muted acc-pied">${esc(ageReleve(age))}${poele.erreur ? ' · relais injoignable' : ''}</p>`;
  }
  return `<section class="card acc-carte acc-d-poele" data-acc-poele>${tete}${corps}</section>`;
}

function carteEnergie() {
  const m = Modules.get('energie');
  const r = m?.resume?.();
  const tete = entete(m?.icone || '', 'Énergie', 'energie');
  if (!r) return `<section class="card acc-carte acc-d-energie">${tete}<p class="muted">Compteur Linky pas encore relié, ou pas encore de relevé.</p></section>`;
  return `<section class="card acc-carte acc-d-energie">${tete}<p class="small muted acc-sous">${esc(r.titre)}</p>
    <div class="acc-gros">${esc(r.valeur)}</div>${r.detail ? `<p class="small muted">${esc(r.detail)}</p>` : ''}</section>`;
}

// Carte Météo : fournie par le module meteo (qui la redessine seul quand un relevé arrive).
function carteMeteo() {
  try { return Modules.get('meteo')?.expose?.carteAccueil?.() || ''; } catch (e) { console.warn('carte météo', e); return ''; }
}
// Carte Robot : fournie par le module robot (vide tant qu'aucun robot n'est relié).
function carteRobot() {
  try { return Modules.get('robot')?.expose?.carteAccueil?.() || ''; } catch (e) { console.warn('carte robot', e); return ''; }
}
// Carte Électroménager : fournie par le module electromenager (vide quand tout est à l'arrêt).
function carteElectro() {
  try { return Modules.get('electromenager')?.expose?.carteAccueil?.() || ''; } catch (e) { console.warn('carte électroménager', e); return ''; }
}

function carteRepas() {
  const C = Modules.get('cuisine-mc')?.expose;
  const tete = entete(ICON.chef, 'Repas du jour', 'planning');
  const j = C?.repasDuJour?.();
  if (!j) return `<section class="card acc-carte acc-d-repas">${tete}<p class="muted">Monsieur Cuisine n'est pas relié.</p></section>`;
  if (!j.repas.length) return `<section class="card acc-carte acc-d-repas">${tete}<p class="muted">Rien de prévu dans le planning.</p></section>`;
  const quand = j.aujourdhui ? '' : `<p class="small muted acc-sous">Rien aujourd'hui. Prochain : ${esc(isoToDate(j.date).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }))}</p>`;
  return `<section class="card acc-carte acc-d-repas">${tete}${quand}<div class="acc-repas">${j.repas.map((r) => `
    <button class="acc-repas-l" data-act="cmc-recette" data-id="${esc(r.id)}">
      ${r.image ? `<img src="${esc(r.image)}" alt="" loading="lazy">` : `<span class="acc-repas-vide">${ICON.chef}</span>`}
      <span><b>${esc(r.titre)}</b>${r.moment || r.duree ? `<span class="small muted">${[esc(r.moment), r.duree ? `${r.duree} min` : ''].filter(Boolean).join(' · ')}</span>` : ''}</span>
    </button>`).join('')}</div></section>`;
}

function carteTaches() {
  const X = Modules.get('taches')?.expose;
  const tete = entete(ICON.check, 'Tâches à faire', 'taches');
  const l = X?.tachesAFaire?.() || [];
  if (!l.length) return `<section class="card acc-carte acc-d-taches">${tete}<p class="muted">Rien d'urgent : tout est fait pour aujourd'hui.</p></section>`;
  const max = 5;
  return `<section class="card acc-carte acc-d-taches">${tete}<ul class="acc-taches">${l.slice(0, max).map((t) => `
    <li><button class="acc-coche" role="checkbox" aria-checked="false" aria-label="Fait : ${esc(t.titre)}" data-act="accueil-cocher" data-id="${esc(t.id)}"></button>
      <button class="acc-tache" data-act="taches-ouvrir" data-id="${esc(t.id)}"><span>${esc(t.titre)}</span>
        <span class="small ${t.retard ? 'acc-retard' : 'muted'}">${t.retard ? 'En retard' : 'Aujourd\'hui'}${t.heure ? ` · ${esc(t.heure.slice(0, 5))}` : ''}${t.qui ? ` · ${esc(t.qui)}` : ''}</span></button></li>`).join('')}</ul>
    ${l.length > max ? `<button class="btn small block" data-act="tab" data-tab="taches">Voir les ${l.length} tâches</button>` : ''}</section>`;
}

// --- Ordinateur : repas des prochains jours et bloc « Les prochains jours » ----------------
// Repas prévus sur les 7 prochains jours (3 au plus), au lieu du seul repas du jour.
function carteRepasOrdi() {
  const C = Modules.get('cuisine-mc')?.expose;
  const tete = entete(ICON.chef, 'Repas', 'planning');
  if (!C?.repasDuJour?.()) return carteRepas();
  const auj = minuitLocal(new Date());
  const vus = new Set(), jours = [];
  for (let i = 0; i < 7 && jours.length < 3; i++) {
    const j = C.repasDuJour(addDays(auj, i));
    if (j?.repas?.length && j.date === isoDate(addDays(auj, i)) && !vus.has(j.date)) { vus.add(j.date); jours.push(j); }
  }
  if (!jours.length) return carteRepas();
  const quand = (iso) => { const e = Math.round((isoToDate(iso) - auj) / 864e5); return e === 0 ? 'Aujourd\'hui' : e === 1 ? 'Demain' : majuscule1(isoToDate(iso).toLocaleDateString('fr-FR', { weekday: 'long' })); };
  return `<section class="card acc-carte acc-d-repas">${tete}<div class="acc-repas">${jours.flatMap((j) => j.repas.map((r) => `
    <button class="acc-repas-l" data-act="cmc-recette" data-id="${esc(r.id)}">
      ${r.image ? `<img src="${esc(r.image)}" alt="" loading="lazy">` : `<span class="acc-repas-vide">${ICON.chef}</span>`}
      <span><b>${esc(r.titre)}</b><span class="small muted">${esc(quand(j.date))}${r.moment ? ` ${esc(r.moment.toLowerCase())}` : ''}${r.duree ? ` · ${r.duree} min` : ''}</span></span>
    </button>`)).join('')}</div></section>`;
}
const minuitLocal = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const majuscule1 = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);

// Les 7 prochains jours : événements de l'agenda et TOUTES les tâches ouvertes (en retard, datées, plus tard, sans date).
function prochainsJours(maintenant = new Date(), { evenements = [], taches = [] } = {}) {
  const auj = isoDate(maintenant);
  const fin = isoDate(addDays(minuitLocal(maintenant), 6));
  const jours = [];
  for (let i = 0; i < 7; i++) { const d = addDays(minuitLocal(maintenant), i); jours.push({ iso: isoDate(d), date: d, elements: [] }); }
  const cle = (x) => `${x.heure ? '1' : '0'}${x.heure || ''}`;
  for (const e of evenements) { const j = jours.find((x) => x.iso === e.date); if (j) j.elements.push({ ...e, sorte: 'evenement' }); }
  const ouvertes = taches.filter((t) => !t.fait);
  for (const t of ouvertes) {
    if (!t.echeance || t.echeance < auj || t.echeance > fin) continue;
    jours.find((x) => x.iso === t.echeance).elements.push({ sorte: 'tache', id: t.id, titre: t.titre, heure: t.heure ? String(t.heure).slice(0, 5) : null, responsable: t.responsable || null, priorite: t.priorite || 0 });
  }
  for (const j of jours) j.elements.sort((a, b) => cle(a).localeCompare(cle(b)));
  const tri = (a, b) => String(a.echeance || '').localeCompare(String(b.echeance || '')) || (b.priorite || 0) - (a.priorite || 0) || String(a.titre).localeCompare(String(b.titre));
  return {
    jours,
    retard: ouvertes.filter((t) => t.echeance && t.echeance < auj).sort(tri),
    plusTard: ouvertes.filter((t) => t.echeance && t.echeance > fin).sort(tri),
    sansDate: ouvertes.filter((t) => !t.echeance).sort(tri),
  };
}
function carteProchainsJours() {
  const A = Modules.get('agenda');
  const maintenant = new Date();
  let evenements = [];
  try { evenements = (A?.agenda?.(minuitLocal(maintenant), addDays(minuitLocal(maintenant), 6)) || []).filter((e) => e.type !== 'fete'); } catch (e) { console.warn('prochains jours', e); }
  const p = prochainsJours(maintenant, { evenements, taches: window.Taches?.liste?.({ ouvertes: true }) || [] });
  const qui = (id) => memberById(id)?.nom || '';
  const fmtH = (h) => { const [a, b] = String(h).split(':').map(Number); return b ? `${a} h ${String(b).padStart(2, '0')}` : `${a} h`; };
  const tache = (t, detail = '') => `<li class="acc-pj-tache"><button class="acc-coche" role="checkbox" aria-checked="false" aria-label="Fait : ${esc(t.titre)}" data-act="accueil-cocher" data-id="${esc(t.id)}"></button>
    <button class="acc-pj-l" data-act="taches-ouvrir" data-id="${esc(t.id)}"><span>${esc(t.titre)}</span>${[detail, t.heure ? fmtH(t.heure) : '', qui(t.responsable)].filter(Boolean).length ? `<small>${esc([detail, t.heure ? fmtH(t.heure) : '', qui(t.responsable)].filter(Boolean).join(' · '))}</small>` : ''}</button></li>`;
  const evenement = (e) => `<li class="acc-pj-ev" style="--agenda-c:${e.couleur || 'var(--muted)'}"><button class="acc-pj-l" ${e.act ? `data-act="${esc(e.act)}" ${Object.entries(e.data || {}).map(([k, v]) => `data-${k}="${esc(v)}"`).join(' ')}` : 'disabled'}>
    <span>${esc(e.titre)}</span><small>${esc([e.heure ? fmtH(e.heure) : 'Journée', e.detail].filter(Boolean).join(' · '))}</small></button></li>`;
  const nomJour = (j, i) => (i === 0 ? 'Aujourd\'hui' : i === 1 ? 'Demain' : majuscule1(j.date.toLocaleDateString('fr-FR', { weekday: 'long' })));
  const fmtJ = (iso) => isoToDate(iso).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
  const colonnes = p.jours.map((j, i) => `<div class="acc-pj-jour${i === 0 ? ' auj' : ''}">
    <button class="acc-pj-tete" data-act="agenda-jour" data-date="${j.iso}"><b>${esc(nomJour(j, i))}</b><small>${j.date.getDate()}</small></button>
    ${j.elements.length ? `<ul>${j.elements.map((x) => (x.sorte === 'tache' ? tache(x) : evenement(x))).join('')}</ul>` : '<p class="acc-pj-rien">Rien de prévu</p>'}</div>`).join('');
  const groupe = (titre, l, cls, detail) => (l.length ? `<div class="acc-pj-groupe ${cls}"><h3>${esc(titre)} <span>${l.length}</span></h3><ul>${l.map((t) => tache(t, detail(t))).join('')}</ul></div>` : '');
  const cote = groupe('En retard', p.retard, 'retard', (t) => fmtJ(t.echeance)) + groupe('Plus tard', p.plusTard, '', (t) => fmtJ(t.echeance)) + groupe('Sans date', p.sansDate, '', () => '');
  return `<section class="card acc-carte acc-pj">
    <div class="acc-pj-entete">${entete(I('<rect x="3" y="4" width="18" height="17" rx="3"/><path d="M3 9h18M8 2v4M16 2v4"/>'), 'Les prochains jours', 'agenda')}<button class="btn small" data-act="taches-nouvelle">${ICON.plus} Tâche</button><button class="btn small" data-act="agenda-nouveau">${ICON.plus} Événement</button></div>
    <div class="acc-pj-corps"><div class="acc-pj-semaine">${colonnes}</div>${cote ? `<aside class="acc-pj-cote">${cote}</aside>` : ''}</div></section>`;
}

function rendu() {
  if (poele.statut !== 'ok' || !poele.etat) chargerCache();
  programmer();
  setTimeout(() => { if (affiche()) lirePoele(); }, 0);
  const nom = memberById(state.compte?.member_id)?.nom || '';
  const h = new Date().getHours();
  const salut = h < 5 || h >= 18 ? 'Bonsoir' : 'Bonjour';
  const jour = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  const salutation = `<header class="acc-salut"><h1>${salut}${nom ? ` ${esc(nom)}` : ''}</h1><p class="muted">${esc(jour.charAt(0).toUpperCase() + jour.slice(1))}</p></header>`;
  // Ordinateur : Poêle, Énergie et Repas sur une ligne ; dessous, la semaine qui vient avec toutes les tâches.
  if (Ecran.ordi()) return `<div class="acc acc-ordi">${salutation}<div class="acc-haut">${cartePoele()}${carteMeteo()}${carteEnergie()}${carteRepasOrdi()}${carteElectro()}${carteRobot()}</div>${carteProchainsJours()}</div>`;
  return `<div class="acc">
    ${salutation}
    ${cartePoele()}${carteMeteo()}${carteEnergie()}${carteRepas()}${carteTaches()}${carteElectro()}${carteRobot()}
  </div>`;
}

// Saisie du code de la maison : vérifié auprès du relais avant d'être gardé sur l'appareil.
function feuilleCode() {
  const el = openSheet(`${sheetHead('Code de la maison')}
    <p class="muted small" style="margin-top:0">Le même code que dans l'appli du poêle. Il reste sur cet appareil seulement et n'est envoyé qu'au relais du poêle.</p>
    <form class="stack" data-form="poele-code">
      <label class="field"><span>Code</span><input class="input" name="code" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>
      <p class="small acc-alerte" data-erreur hidden></p>
      <button class="btn primary block">Valider</button>
    </form>`);
  const form = $('form', el);
  const err = $('[data-erreur]', el);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const c = form.code.value.trim();
    if (!c) return;
    err.hidden = true;
    try {
      const r = await fetch(`${P().POELE_ORIGINE}/api/statut`, { headers: { 'X-Code': c }, cache: 'no-store' });
      if (r.status === 401 || r.status === 403) { err.textContent = 'Code incorrect.'; err.hidden = false; return; }
      P().retenirCode(c);
      closeSheet();
      poele = { statut: 'ok', etat: null, granules: null, recu: 0 };
      redessinerPoele();
      lirePoele(true);
    } catch { err.textContent = 'Relais du poêle injoignable. Réessayez dans un instant.'; err.hidden = false; }
  });
  setTimeout(() => form.code.focus(), 50);
}

Modules.register({
  id: 'accueil',
  onglet: 'accueil',
  segment: 'Accueil',
  ordre: 10,
  libelle: 'Accueil',
  rendu,
  actions: {
    'accueil-code': () => feuilleCode(),
    // Coche une tâche depuis l'Accueil (même effet que dans Famille › Tâches), puis redessine l'Accueil.
    'accueil-cocher': async (b) => {
      b.setAttribute('aria-checked', 'true');
      b.closest('li')?.classList.add('fait');
      await ACTIONS['taches-cocher']?.(b);
      setTimeout(() => { if (state.tab === 'accueil' && !sheets.length) render(); }, 450);
    },
  },
  expose: { etatPoele, autonomiePoele, ageReleve, consoPoele, MAX_AGE_POELE, prochainsJours },
});
