// Module « Énergie » : la consommation d'électricité du foyer (compteur Linky), données Enedis de la veille.
// Liaison : le titulaire donne son accord sur conso.boris.sh (consentement Enedis) et colle le jeton reçu ;
// la fonction serveur « energie » le garde chiffré, puis remplit energie_jours (Wh par jour) et energie_courbe (W par demi-heure).
// Pas de temps réel : Enedis publie la consommation de la veille le lendemain matin.
const cache = Modules.cache('energie');
let cx = null;        // { prm, synchro_le, erreur, prix_kwh } ou null
let jours = [];       // [{ jour: 'AAAA-MM-JJ', wh }], du plus ancien au plus récent
let courbe = [];      // [{ instant: 'AAAA-MM-JJ HH:MM:SS', w }]
let jourChoisi = null;
let enCours = false;

const ICO = I('<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>');
const kwh = (wh) => `${fmtNum(Math.round(wh / 100) / 10)} kWh`;
const euros = (wh, prix) => (prix ? `${(wh / 1000 * prix).toFixed(2).replace('.', ',')} €` : '');
const isoPlus = (iso, n) => isoDate(addDays(isoToDate(iso), n));
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const jourCourt = (iso) => { const t = isoToDate(iso).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' }); return t.charAt(0).toUpperCase() + t.slice(1); };

// Chiffres clés (fonction pure) : dernier jour connu, moyenne des 7 jours d'avant et écart, mois en cours,
// même période du mois précédent, mêmes jours l'an dernier.
function statsEnergie(liste, aujourdhui) {
  const l = [...liste].filter((x) => x.jour < aujourdhui).sort((a, b) => a.jour.localeCompare(b.jour));
  if (!l.length) return null;
  const dernier = l[l.length - 1];
  const avant = l.filter((x) => x.jour < dernier.jour && x.jour >= isoPlus(dernier.jour, -7));
  const moy7 = avant.length ? avant.reduce((t, x) => t + x.wh, 0) / avant.length : null;
  const somme = (a, b) => l.filter((x) => x.jour >= a && x.jour <= b).reduce((t, x) => t + x.wh, 0);
  const nb = (a, b) => l.filter((x) => x.jour >= a && x.jour <= b).length;
  const debutMois = `${dernier.jour.slice(0, 8)}01`;
  const jourDuMois = Number(dernier.jour.slice(8, 10));
  const dMoisPrec = addDays(isoToDate(debutMois), -1);
  const debutMoisPrec = `${isoDate(dMoisPrec).slice(0, 8)}01`;
  const finComparable = isoDate(new Date(dMoisPrec.getFullYear(), dMoisPrec.getMonth(), Math.min(jourDuMois, dMoisPrec.getDate())));
  const anDernier = (iso) => `${Number(iso.slice(0, 4)) - 1}${iso.slice(4)}`;
  return {
    dernier,
    moy7,
    ecart: moy7 ? Math.round(((dernier.wh - moy7) / moy7) * 100) : null,
    mois: { debut: debutMois, fin: dernier.jour, wh: somme(debutMois, dernier.jour), jours: nb(debutMois, dernier.jour) },
    moisPrec: { debut: debutMoisPrec, fin: finComparable, wh: somme(debutMoisPrec, finComparable), jours: nb(debutMoisPrec, finComparable) },
    anDernier: { wh: somme(anDernier(debutMois), anDernier(dernier.jour)), jours: nb(anDernier(debutMois), anDernier(dernier.jour)) },
  };
}
// Courbe d'un jour : 48 demi-heures (W moyens), null quand la mesure manque. La valeur de 00:30 couvre 00:00-00:30 ;
// celle de minuit (00:00:00 du lendemain) clôt la journée.
function courbeDuJour(points, iso) {
  const out = Array(48).fill(null);
  const lendemain = isoPlus(iso, 1);
  for (const p of points) {
    const j = p.instant.slice(0, 10), h = Number(p.instant.slice(11, 13)), m = Number(p.instant.slice(14, 16));
    let i = null;
    if (j === iso && (h || m)) i = h * 2 + (m >= 30 ? 1 : 0) - 1;
    else if (j === lendemain && !h && !m) i = 47;
    if (i != null && i >= 0 && i < 48) out[i] = p.w;
  }
  return out;
}
// Énergie d'une courbe (Wh) : chaque demi-heure vaut W × 0,5 h.
const whCourbe = (c) => c.reduce((t, w) => t + (w || 0) * 0.5, 0);

// Barres en SVG. jours (facultatif) : une date par barre ; toucher la colonne ouvre le détail de la journée.
function barres(valeurs, { haut = 120, etiquettes = [], titre = '', choisi = -1, jours: dates = null } = {}) {
  const max = Math.max(1, ...valeurs.filter((v) => v != null));
  const l = 100 / valeurs.length;
  return `<svg class="en-barres${dates ? ' cliquable' : ''}" viewBox="0 0 100 ${haut}" preserveAspectRatio="none" role="img" aria-label="${esc(titre)}">
    ${valeurs.map((v, i) => (v == null ? '' : `<g${dates ? ` data-act="energie-jour" data-jour="${dates[i]}"` : ''}><title>${esc(etiquettes[i] || '')}</title>${dates ? `<rect class="en-zone" x="${(i * l).toFixed(2)}" y="0" width="${l.toFixed(2)}" height="${haut}"/>` : ''}<rect x="${(i * l + l * 0.12).toFixed(2)}" y="${(haut - (v / max) * (haut - 4)).toFixed(2)}" width="${(l * 0.76).toFixed(2)}" height="${((v / max) * (haut - 4)).toFixed(2)}" rx="0.6" class="${i === choisi ? 'choisi' : ''}"/></g>`)).join('')}</svg>`;
}

async function charger(force, { horsLigne } = {}) {
  if (horsLigne || !navigator.onLine) { ({ cx, jours, courbe } = cache.get('donnees', { cx: null, jours: [], courbe: [] })); return; }
  const f = foyer();
  const { data: c, error } = await db.from('energie_connexions').select('prm, synchro_le, erreur, prix_kwh').eq('foyer_id', f).maybeSingle();
  if (error) { if (/relation|does not exist|schema cache/i.test(error.message || '')) { cx = null; return; } throw error; }
  cx = c || null;
  if (cx) {
    const [{ data: j }, { data: k }] = await Promise.all([
      db.from('energie_jours').select('jour, wh').eq('foyer_id', f).gte('jour', isoDate(addDays(new Date(), -400))).order('jour'),
      db.from('energie_courbe').select('instant, w').eq('foyer_id', f).gte('instant', `${isoDate(addDays(new Date(), -14))} 00:00:00`).order('instant'),
    ]);
    jours = j || [];
    courbe = (k || []).map((p) => ({ instant: String(p.instant).replace('T', ' ').slice(0, 19), w: p.w }));
    // Nouvelle journée publiée par Enedis le matin : synchro au plus une fois par heure, en arrière-plan.
    if (!cx.synchro_le || Date.now() - Date.parse(cx.synchro_le) > 3600e3) synchroniser(false);
  } else { jours = []; courbe = []; }
  cache.set('donnees', { cx, jours, courbe });
}
async function synchroniser(force) {
  if (enCours) return;
  enCours = true;
  try { await Foyer.invoke('energie', { action: 'synchro', force }); await charger(true, {}); if (state.tab === 'energie' || state.tab === 'accueil-famille') render(); }
  catch (e) { if (force) toast(e.message); }
  finally { enCours = false; }
}

function ecranLiaison() {
  return `<section class="card en-carte">
    <h3 class="en-titre">${ICO} Relier le compteur Linky</h3>
    <p class="small">Tribu affichera ta consommation d'électricité jour par jour et par demi-heure (la veille, publiée chaque matin par Enedis), et son coût.</p>
    <ol class="small en-etapes">
      <li>Ouvre <b>conso.boris.sh</b> et touche « Autoriser » : tu te connectes à ton compte Enedis et donnes ton accord.</li>
      <li>Le site t'affiche un <b>jeton</b> (une longue suite de caractères) : copie-le en entier.</li>
      <li>Colle-le ci-dessous. Il est gardé chiffré sur le serveur, jamais affiché ni partagé.</li></ol>
    <a class="btn soft block" href="https://conso.boris.sh/" target="_blank" rel="noopener">${ICON.ext} Ouvrir conso.boris.sh</a>
    <form class="stack" data-form="energie-lier" style="margin-top:12px">
      <label class="field"><span>Jeton</span><textarea class="input" name="jeton" rows="3" autocomplete="off" autocapitalize="off" spellcheck="false" required placeholder="eyJ…"></textarea></label>
      <button class="btn primary block">Relier le compteur</button></form>
    <p class="muted small">Service gratuit et bénévole qui relaie les données d'Enedis avec ton accord ; tu peux retirer cet accord à tout moment depuis ton espace Enedis. Ce n'est pas du temps réel : il faudrait pour cela un boîtier branché sur le compteur.</p>
  </section>`;
}

function rendu() {
  if (!cx) return ecranLiaison();
  const auj = isoDate(new Date());
  const s = statsEnergie(jours, auj);
  const prix = cx.prix_kwh ? Number(cx.prix_kwh) : null;
  const err = cx.erreur ? `<p class="en-erreur small">${esc(cx.erreur)}</p>` : '';
  const maj = cx.synchro_le ? `Mis à jour le ${esc(new Date(cx.synchro_le).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}` : 'Première lecture en cours…';
  if (!s) return `<section class="card en-carte"><p>Compteur relié. Les données arrivent : Enedis publie la consommation de la veille chaque matin.</p><p class="muted small">${maj}</p>${err}
    <button class="btn small" data-act="energie-synchro">Actualiser</button></section>`;

  // Courbe du jour choisi (par défaut, le dernier jour qui a une courbe).
  const joursCourbe = [...new Set(courbe.map((p) => p.instant.slice(0, 10)))].filter((j) => courbeDuJour(courbe, j).some((v) => v != null)).sort();
  const jc = joursCourbe.includes(jourChoisi) ? jourChoisi : joursCourbe[joursCourbe.length - 1];
  const c = jc ? courbeDuJour(courbe, jc) : null;
  const heures = Array.from({ length: 48 }, (_, i) => `${Math.floor(i / 2)} h ${i % 2 ? '30' : '00'}`);
  const pic = c ? c.reduce((m, v, i) => (v != null && v > (c[m] ?? -1) ? i : m), 0) : 0;
  const nuit = c ? c.slice(2, 10).filter((v) => v != null) : [];
  const talon = nuit.length ? Math.min(...nuit) : null;

  // 30 derniers jours.
  const j30 = Array.from({ length: 30 }, (_, i) => isoPlus(s.dernier.jour, i - 29));
  const parJour = new Map(jours.map((x) => [x.jour, x.wh]));
  const v30 = j30.map((j) => parJour.get(j) ?? null);
  const evol = s.ecart == null ? '' : `<span class="en-ecart ${s.ecart > 5 ? 'haut' : s.ecart < -5 ? 'bas' : ''}">${s.ecart > 0 ? '+' : ''}${s.ecart} % par rapport à la moyenne des 7 jours d'avant</span>`;
  const moisNom = MOIS[Number(s.mois.debut.slice(5, 7)) - 1];
  const comp = (a, b) => (b.wh && b.jours >= a.jours - 1 ? ` <span class="muted">(${a.wh > b.wh ? '+' : ''}${Math.round(((a.wh - b.wh) / b.wh) * 100)} % sur le mois d'avant)</span>` : '');

  return `<section class="card en-carte en-hier">
      <div class="muted small">${s.dernier.jour === isoPlus(auj, -1) ? 'Hier' : esc(jourCourt(s.dernier.jour))}</div>
      <div class="en-gros">${kwh(s.dernier.wh)}${prix ? ` <small>${euros(s.dernier.wh, prix)}</small>` : ''}</div>
      ${evol}
      <div class="en-cles small">
        <span><b>${kwh(s.mois.wh)}</b> en ${esc(moisNom)} (${s.mois.jours} j)${prix ? ` · ${euros(s.mois.wh, prix)}` : ''}${comp(s.mois, s.moisPrec)}</span>
        ${s.anDernier.jours ? `<span>L'an dernier à la même période : <b>${kwh(s.anDernier.wh)}</b></span>` : ''}
      </div>
    </section>
    ${c ? `<section class="card en-carte">
      <div class="row"><h3 class="en-titre grow">Par demi-heure</h3>
        <select class="input en-jour" data-energie-jour aria-label="Jour affiché">${joursCourbe.slice().reverse().map((j) => `<option value="${j}" ${j === jc ? 'selected' : ''}>${esc(jourCourt(j))}</option>`).join('')}</select></div>
      ${barres(c, { titre: `Puissance par demi-heure, ${jourCourt(jc)}`, etiquettes: c.map((w, i) => (w == null ? '' : `${heures[i]} : ${fmtNum(w)} W`)), choisi: pic })}
      <div class="en-axe small muted"><span>0 h</span><span>6 h</span><span>12 h</span><span>18 h</span><span>24 h</span></div>
      <p class="small">Total ${kwh(whCourbe(c))} · pic <b>${fmtNum(c[pic] || 0)} W</b> vers ${heures[pic]}${talon != null ? ` · talon la nuit ≈ <b>${fmtNum(talon)} W</b> (appareils toujours allumés)` : ''}</p>
    </section>` : '<section class="card en-carte"><p class="small muted">Courbe par demi-heure indisponible : sur conso.boris.sh, vérifie que l\'accord inclut la « courbe de charge ».</p></section>'}
    <section class="card en-carte">
      <h3 class="en-titre">30 derniers jours</h3>
      ${barres(v30, { haut: 90, titre: 'Consommation des 30 derniers jours (touche une barre pour le détail)', etiquettes: v30.map((v, i) => (v == null ? '' : `${jourCourt(j30[i])} : ${kwh(v)}`)), choisi: 29, jours: j30 })}
      <div class="en-axe small muted"><span>${esc(jourCourt(j30[0]))}</span><span>${esc(jourCourt(j30[29]))}</span></div>
    </section>
    <section class="card en-carte">
      <h3 class="en-titre">Jour par jour</h3>
      ${prix ? '' : '<p class="muted small">Saisis le prix du kWh plus bas pour voir le coût de chaque journée.</p>'}
      <div class="en-liste">${j30.slice().reverse().filter((j) => parJour.has(j)).map((j) => {
        const wh = parJour.get(j);
        return `<button type="button" class="en-ligne" data-act="energie-jour" data-jour="${j}"><span class="grow">${esc(jourCourt(j))}</span><b>${kwh(wh)}</b><span class="en-prix">${prix ? euros(wh, prix) : '—'}</span>${ICON.next}</button>`;
      }).join('')}</div>
    </section>
    <section class="card en-carte en-reglages">
      <form class="row" data-form="energie-prix"><label class="field grow"><span>Prix du kWh (€, abonnement non compris)</span>
        <input class="input" name="prix" type="number" step="0.0001" min="0.01" max="4.99" inputmode="decimal" value="${prix ?? ''}" placeholder="ex. 0,2516"></label>
        <button class="btn">Enregistrer</button></form>
      <p class="muted small">${maj} · compteur n° ${esc(cx.prm.replace(/(\d{4})(?=\d)/g, '$1 '))}</p>${err}
      <div class="row"><button class="btn small" data-act="energie-synchro">Actualiser</button><span class="grow"></span><button class="btn small" data-act="energie-delier">Délier le compteur</button></div>
    </section>`;
}

// Courbe d'un jour : déjà chargée (14 derniers jours) ou lue à la demande (60 jours gardés sur le serveur).
const courbesLues = new Map();
async function courbePour(iso) {
  const c = courbeDuJour(courbe, iso);
  if (c.some((v) => v != null)) return c;
  if (courbesLues.has(iso)) return courbesLues.get(iso);
  if (!navigator.onLine) return c;
  const { data } = await db.from('energie_courbe').select('instant, w').eq('foyer_id', foyer())
    .gt('instant', `${iso} 00:00:00`).lte('instant', `${isoPlus(iso, 1)} 00:00:00`).order('instant');
  const r = courbeDuJour((data || []).map((p) => ({ instant: String(p.instant).replace('T', ' ').slice(0, 19), w: p.w })), iso);
  courbesLues.set(iso, r);
  return r;
}
// Détail d'une journée : consommation, coût, comparaisons, courbe par demi-heure ; jour précédent et suivant.
function detailJour(iso) {
  const parJour = new Map(jours.map((x) => [x.jour, x.wh]));
  if (!parJour.has(iso)) return;
  const el = openSheet(`${sheetHead(jourCourt(iso))}<div data-en-detail><div class="spinner"></div></div>`);
  const dessiner = async (j) => {
    const prix = cx?.prix_kwh ? Number(cx.prix_kwh) : null;
    const wh = parJour.get(j);
    const s = statsEnergie(jours.filter((x) => x.jour <= j), isoPlus(j, 1));
    const semaineAvant = parJour.get(isoPlus(j, -7));
    const c = await courbePour(j);
    const heures = Array.from({ length: 48 }, (_, i) => `${Math.floor(i / 2)} h ${i % 2 ? '30' : '00'}`);
    const aCourbe = c.some((v) => v != null);
    const pic = aCourbe ? c.reduce((m, v, i) => (v != null && v > (c[m] ?? -1) ? i : m), 0) : 0;
    const nuit = c.slice(2, 10).filter((v) => v != null);
    // Répartition par moment de la journée (si la courbe est là).
    const tranche = (a, b) => c.slice(a, b).reduce((t, w) => t + (w || 0) * 0.5, 0);
    const moments = aCourbe ? [['Nuit (0 h – 6 h)', tranche(0, 12)], ['Matin (6 h – 12 h)', tranche(12, 24)], ['Après-midi (12 h – 18 h)', tranche(24, 36)], ['Soir (18 h – 24 h)', tranche(36, 48)]] : [];
    const prec = [...parJour.keys()].filter((x) => x < j).sort().pop();
    const suiv = [...parJour.keys()].filter((x) => x > j).sort()[0];
    $('h2', el).textContent = jourCourt(j);
    $('[data-en-detail]', el).innerHTML = `
      <div class="en-gros">${kwh(wh)}${prix ? ` <small>${euros(wh, prix)}</small>` : ''}</div>
      <div class="en-cles small">
        ${s?.ecart != null ? `<span class="en-ecart ${s.ecart > 5 ? 'haut' : s.ecart < -5 ? 'bas' : ''}">${s.ecart > 0 ? '+' : ''}${s.ecart} % par rapport à la moyenne des 7 jours d'avant (${kwh(s.moy7)})</span>` : ''}
        ${semaineAvant != null ? `<span>Même jour la semaine d'avant : <b>${kwh(semaineAvant)}</b>${prix ? ` · ${euros(semaineAvant, prix)}` : ''}</span>` : ''}
      </div>
      ${aCourbe ? `${barres(c, { titre: `Puissance par demi-heure, ${jourCourt(j)}`, etiquettes: c.map((w, i) => (w == null ? '' : `${heures[i]} : ${fmtNum(w)} W`)), choisi: pic })}
        <div class="en-axe small muted"><span>0 h</span><span>6 h</span><span>12 h</span><span>18 h</span><span>24 h</span></div>
        <p class="small">Pic <b>${fmtNum(c[pic] || 0)} W</b> vers ${heures[pic]}${nuit.length ? ` · talon la nuit ≈ <b>${fmtNum(Math.min(...nuit))} W</b>` : ''}</p>
        <div class="en-liste">${moments.map(([nom, w]) => `<div class="en-ligne fixe"><span class="grow">${nom}</span><b>${kwh(w)}</b><span class="en-prix">${prix ? euros(w, prix) : ''}</span></div>`).join('')}</div>`
      : '<p class="muted small">Pas de détail par demi-heure pour cette journée (il n\'est gardé que 60 jours, et seulement si la courbe de charge est activée chez Enedis).</p>'}
      <div class="grid2 en-nav"><button class="btn" data-x="prec" ${prec ? '' : 'disabled'}>${ICON.back} Jour d'avant</button><button class="btn" data-x="suiv" ${suiv ? '' : 'disabled'}>Jour d'après ${ICON.next}</button></div>`;
    el.dataset.jour = j;
    el.dataset.prec = prec || '';
    el.dataset.suiv = suiv || '';
  };
  dessiner(iso);
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-x]');
    if (!b) return;
    const cible = b.dataset.x === 'prec' ? el.dataset.prec : el.dataset.suiv;
    if (cible) dessiner(cible);
  });
}

Modules.register({
  id: 'energie',
  onglet: 'plus',
  segment: 'Énergie',
  ordre: 8,
  icone: ICO,
  description: 'Consommation d\'électricité (compteur Linky)',
  libelle: 'Énergie',
  tables: { energie_connexions: 'energie_connexions' },
  charger,
  rendu,
  // Tuile de l'Accueil, seulement quand le compteur est relié et qu'une journée est connue.
  resume: () => {
    if (!cx) return null;
    const s = statsEnergie(jours, isoDate(new Date()));
    if (!s) return null;
    const hier = s.dernier.jour === isoDate(addDays(new Date(), -1));
    return { ordre: 55, icone: '⚡', titre: hier ? 'Électricité hier' : 'Électricité', valeur: kwh(s.dernier.wh),
      detail: s.ecart == null ? (cx.prix_kwh ? euros(s.dernier.wh, Number(cx.prix_kwh)) : '') : `${s.ecart > 0 ? '+' : ''}${s.ecart} % vs la semaine`, act: 'tab', data: { tab: 'energie' } };
  },
  actions: {
    'energie-synchro': () => { toast('Actualisation…'); synchroniser(true); },
    'energie-jour': (b) => detailJour(b.dataset.jour),
    'energie-delier': async () => {
      if (!(await confirmSheet('Délier le compteur ? Le jeton et l\'historique de consommation seront effacés.', 'Délier'))) return;
      try { await Foyer.invoke('energie', { action: 'delier' }); cx = null; jours = []; courbe = []; cache.set('donnees', { cx, jours, courbe }); render(); toast('Compteur délié'); } catch (e) { fail(e); }
    },
  },
  expose: { statsEnergie, courbeDuJour, whCourbe },
});

// Formulaires de l'écran (liaison, prix) et choix du jour de la courbe.
document.addEventListener('submit', async (e) => {
  const f = e.target;
  if (f.dataset?.form === 'energie-lier') {
    e.preventDefault();
    const btn = $('button', f);
    btn.disabled = true; btn.textContent = 'Vérification auprès d\'Enedis…';
    try {
      const r = await Foyer.invoke('energie', { action: 'lier', jeton: f.jeton.value.trim() });
      toast(`Compteur relié : ${r.jours || 0} jour${r.jours > 1 ? 's' : ''} récupéré${r.jours > 1 ? 's' : ''}`);
      await charger(true, {}); render();
    } catch (err) { btn.disabled = false; btn.textContent = 'Relier le compteur'; toast(err.message); }
  }
  if (f.dataset?.form === 'energie-prix') {
    e.preventDefault();
    const v = parseFloat(String(f.prix.value).replace(',', '.'));
    const prix = v > 0 && v < 5 ? Math.round(v * 10000) / 10000 : null;
    try {
      const { error } = await db.from('energie_connexions').update({ prix_kwh: prix, updated_at: new Date().toISOString() }).eq('foyer_id', foyer());
      if (error) throw error;
      cx = { ...cx, prix_kwh: prix }; cache.set('donnees', { cx, jours, courbe }); render(); toast('Prix enregistré');
    } catch (err) { fail(err); }
  }
});
document.addEventListener('change', (e) => {
  if (!e.target.matches?.('[data-energie-jour]')) return;
  jourChoisi = e.target.value; render();
});
