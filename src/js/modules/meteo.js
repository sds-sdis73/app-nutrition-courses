// Module « Météo » : la station météo du foyer (Bresser 5-en-1 ou toute station qui envoie vers Weather Underground).
//  • Mesures extérieures : Weather Underground (API gratuite des contributeurs), lues par la fonction serveur « meteo »
//    qui garde la clé chiffrée et met les relevés en cache (2 min) pour tous les appareils du foyer.
//  • Intérieur : Weathercloud (API non officielle), facultatif ; s'il ne répond plus, seul le bloc Intérieur disparaît.
//  • Prévisions : Open-Meteo (gratuit, sans clé), lu directement par l'appli, aux coordonnées de la station ; gardé 30 min.
//  • Historique : 24 h (pas de 5 min) et 7 jours (horaire) venus de Weather Underground ; au-delà, les résumés quotidiens
//    enregistrés chaque jour dans meteo_jours (l'historique long commence le jour de la liaison).
// Pas de temps réel à la seconde : la console envoie toutes les quelques minutes.
const cache = Modules.cache('meteo');
let cx = null;          // ligne meteo_connexions (sans la clé) ou null
let jours = [];         // [{ jour, tmin, tmax, … }] du plus ancien au plus récent
let prev = null;        // prévision Open-Meteo { recu, lat, lon, data }
let vue = { periode: '24h', mesure: 'temp' };
let enCours = false;
let dernierAppel = 0;
let minuteur = null;

const ICO = I('<path d="M17.5 19H8a5 5 0 1 1 1.4-9.8A6 6 0 0 1 21 12a3.5 3.5 0 0 1-3.5 7z"/>');
const RELECTURE_MS = 2 * 60 * 1000;
const PREVISION_MS = 30 * 60 * 1000;

// --- Fonctions pures (testées) ----------------------------------------------
const virgule = (n, d = 1) => (n == null || !Number.isFinite(Number(n)) ? '–' : Number(n).toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d }));
const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
const cardinal = (deg) => (deg == null || !Number.isFinite(deg) ? '' : POINTS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16]);

// Codes météo de l'OMM (Open-Meteo) → libellé et pictogramme.
const CODES = {
  0: ['Ciel dégagé', 'soleil'], 1: ['Plutôt dégagé', 'soleil'], 2: ['Éclaircies', 'eclaircies'], 3: ['Couvert', 'nuage'],
  45: ['Brouillard', 'brouillard'], 48: ['Brouillard givrant', 'brouillard'],
  51: ['Bruine légère', 'pluie'], 53: ['Bruine', 'pluie'], 55: ['Bruine forte', 'pluie'], 56: ['Bruine verglaçante', 'pluie'], 57: ['Bruine verglaçante', 'pluie'],
  61: ['Pluie faible', 'pluie'], 63: ['Pluie', 'pluie'], 65: ['Forte pluie', 'pluie'], 66: ['Pluie verglaçante', 'pluie'], 67: ['Pluie verglaçante', 'pluie'],
  71: ['Neige faible', 'neige'], 73: ['Neige', 'neige'], 75: ['Forte neige', 'neige'], 77: ['Grains de neige', 'neige'],
  80: ['Averses', 'averses'], 81: ['Averses', 'averses'], 82: ['Fortes averses', 'averses'], 85: ['Averses de neige', 'neige'], 86: ['Averses de neige', 'neige'],
  95: ['Orage', 'orage'], 96: ['Orage et grêle', 'orage'], 99: ['Orage et grêle', 'orage'],
};
const temps = (code) => CODES[code] || ['', 'nuage'];

// Ton du pictogramme de vent : flèche vers où va le vent (le vent du nord souffle vers le sud).
// Tendance de la pression sur 3 h (convention des météorologues : ±1 hPa en 3 h).
function tendancePression(serie, maintenant) {
  const l = (serie || []).filter((p) => p.pression != null);
  if (l.length < 2) return null;
  const der = l[l.length - 1];
  const cible = (maintenant ?? der.t) - 3 * 3600e3;
  const avant = l.reduce((m, p) => (Math.abs(p.t - cible) < Math.abs(m.t - cible) ? p : m), l[0]);
  if (Math.abs(avant.t - cible) > 3600e3) return null;
  const d = Math.round((der.pression - avant.pression) * 10) / 10;
  return { delta: d, sens: d >= 1 ? 'hausse' : d <= -1 ? 'baisse' : 'stable' };
}

// Minimum et maximum du jour en cours (heure locale) à partir de la série 24 h.
function extremesDuJour(serie, maintenant = Date.now()) {
  const d = new Date(maintenant);
  const minuit = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const l = (serie || []).filter((p) => p.t >= minuit);
  const bas = l.map((p) => p.tmin ?? p.temp).filter((v) => v != null);
  const hauts = l.map((p) => p.tmax ?? p.temp).filter((v) => v != null);
  if (!bas.length) return null;
  return { min: Math.min(...bas), max: Math.max(...hauts) };
}

// Pluie par tranche : la série donne un cumul depuis minuit (remis à zéro chaque jour) ; on en tire la pluie de chaque tranche.
// pas = 'heure' (24 h) ou 'jour' (7 jours). Renvoie [{ t, mm }] du plus ancien au plus récent.
function pluieParTranche(serie, pas) {
  const l = (serie || []).filter((p) => p.pluie != null).sort((a, b) => a.t - b.t);
  const tranches = new Map();
  const debut = (t) => { const d = new Date(t); return pas === 'jour' ? new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() : new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()).getTime(); };
  const jourDe = (t) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
  let prec = null;
  for (const p of l) {
    const inc = prec && jourDe(prec.t) === jourDe(p.t) ? Math.max(0, p.pluie - prec.pluie) : p.pluie;
    const k = debut(p.t);
    tranches.set(k, Math.round(((tranches.get(k) || 0) + inc) * 10) / 10);
    prec = p;
  }
  return [...tranches.entries()].sort((a, b) => a[0] - b[0]).map(([t, mm]) => ({ t, mm }));
}

function ageReleve(t, maintenant = Date.now()) {
  if (!t) return '';
  const s = Math.max(0, (maintenant - t) / 1000);
  if (s < 90) return 'relevé à l\'instant';
  if (s < 3600) return `relevé il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return `relevé il y a ${Math.floor(s / 3600)} h`;
  return `relevé le ${new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}`;
}

// Adresse Open-Meteo (modèles « best match » : AROME / ARPEGE de Météo-France en France).
function urlPrevision(lat, lon) {
  const q = new URLSearchParams({
    latitude: String(lat), longitude: String(lon), timezone: 'Europe/Paris', forecast_days: '7', wind_speed_unit: 'kmh',
    current: 'weather_code,is_day',
    hourly: 'temperature_2m,precipitation_probability,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,is_day',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_gusts_10m_max,sunrise,sunset',
  });
  return `https://api.open-meteo.com/v1/forecast?${q}`;
}
// Réponse Open-Meteo → { code, jour, heures: [{ t, temp, pp, mm, code, jour, rafale }], jours: [{ date, code, min, max, mm, pp, rafale, lever, coucher }] }.
function lirePrevision(j, maintenant = Date.now()) {
  if (!j?.hourly?.time || !j?.daily?.time) return null;
  const h = j.hourly, d = j.daily;
  const heures = h.time.map((iso, i) => ({ t: Date.parse(iso), iso, temp: h.temperature_2m?.[i], pp: h.precipitation_probability?.[i], mm: h.precipitation?.[i], code: h.weather_code?.[i], jour: h.is_day?.[i] !== 0, rafale: h.wind_gusts_10m?.[i] }))
    .filter((x) => x.t > maintenant - 3600e3).slice(0, 24);
  const jours = d.time.map((date, i) => ({ date, code: d.weather_code?.[i], min: d.temperature_2m_min?.[i], max: d.temperature_2m_max?.[i], mm: d.precipitation_sum?.[i], pp: d.precipitation_probability_max?.[i], rafale: d.wind_gusts_10m_max?.[i], lever: d.sunrise?.[i], coucher: d.sunset?.[i] }));
  return { code: j.current?.weather_code ?? heures[0]?.code ?? null, jour: j.current ? j.current.is_day !== 0 : true, heures, jours };
}

// --- Pictogrammes -----------------------------------------------------------------
const PICTOS = {
  soleil: (jour) => (jour ? I('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>') : I('<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>')),
  eclaircies: (jour) => (jour ? I('<path d="M8 3v1.5M3.3 5.3l1 1M2 10h1.5M5.5 13A4 4 0 1 1 12 8"/><path d="M17 20H9a3.5 3.5 0 1 1 1-6.9A4.5 4.5 0 0 1 18.8 14 3 3 0 0 1 17 20z"/>') : I('<path d="M11 7.5A4.5 4.5 0 0 1 4.5 12 5 5 0 0 0 11 4"/><path d="M17 20H9a3.5 3.5 0 1 1 1-6.9A4.5 4.5 0 0 1 18.8 14 3 3 0 0 1 17 20z"/>')),
  nuage: () => ICO,
  brouillard: () => I('<path d="M4 9h16M3 13h18M5 17h14M8 21h8"/><path d="M7 5h10"/>'),
  pluie: () => I('<path d="M16 14h1.5a3.5 3.5 0 0 0 0-7 6 6 0 0 0-11.6 1.6A3.5 3.5 0 0 0 7 14h1"/><path d="M8 17l-1 3M12 15l-1.5 5M16 17l-1 3"/>'),
  averses: (jour) => I(`<path d="M16 13h1.5a3.5 3.5 0 0 0 0-7 6 6 0 0 0-11.6 1.6A3.5 3.5 0 0 0 7 13"/><path d="M9 16l-1 3M13 15l-1 4"/>${jour ? '<path d="M18 2.5v1M21.5 6h-1"/>' : ''}`),
  neige: () => I('<path d="M16 13h1.5a3.5 3.5 0 0 0 0-7 6 6 0 0 0-11.6 1.6A3.5 3.5 0 0 0 7 13"/><path d="M8 16h.01M12 18h.01M16 16h.01M10 21h.01M14 21h.01"/>'),
  orage: () => I('<path d="M16 13h1.5a3.5 3.5 0 0 0 0-7 6 6 0 0 0-11.6 1.6A3.5 3.5 0 0 0 7 13"/><path d="m12 13-2 4h4l-2 4"/>'),
};
const picto = (code, jour = true) => PICTOS[temps(code)[1]](jour);
const P_VENT = (deg) => `<svg class="mt-fleche" viewBox="0 0 24 24" style="transform:rotate(${(Number(deg) || 0) + 180}deg)" aria-hidden="true"><path d="M12 3l5 16-5-3.5L7 19z" fill="currentColor"/></svg>`;
const P_GOUTTE = ICON.drop;
const P_HUMIDITE = I('<path d="M12 2.7 6.3 8.3a8 8 0 1 0 11.4 0z"/><path d="M9.5 16.5l5-5M9.6 11.6h.01M14.4 16.4h.01"/>');
const P_THERMO = I('<path d="M14 14.8V4a2 2 0 0 0-4 0v10.8a4 4 0 1 0 4 0z"/>');
const P_MAISON = ONGLETS.find((o) => o.id === 'accueil')?.icone || '';
const P_JAUGE = I('<path d="M12 14l3-5"/><path d="M3.3 17a9 9 0 1 1 17.4 0"/>');

// --- Données ---------------------------------------------------------------------
async function charger(force, { horsLigne } = {}) {
  ({ cx, jours, prev } = cache.get('donnees', { cx: null, jours: [], prev: null }));
  if (horsLigne || !navigator.onLine) return;
  const f = foyer();
  const { data: c, error } = await db.from('meteo_connexions').select('*').eq('foyer_id', f).maybeSingle();
  if (error) { if (/relation|does not exist|schema cache/i.test(error.message || '')) { cx = null; return; } throw error; }
  cx = c || null;
  if (cx) {
    const { data: j } = await db.from('meteo_jours').select('jour, tmin, tmax, tmoy, hmin, hmax, vent_max, rafale_max, pluie, pmin, pmax')
      .eq('foyer_id', f).gte('jour', isoDate(addDays(new Date(), -400))).order('jour');
    jours = (j || []).map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === 'jour' || v == null ? v : Number(v)])));
  } else { jours = []; prev = null; }
  enregistrer();
  if (cx) { rafraichir(false); chargerPrevision(false); }
}
const enregistrer = () => cache.set('donnees', { cx, jours, prev });

async function rafraichir(force) {
  if (!cx || enCours || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
  const age = cx.releve_le ? Date.now() - Date.parse(cx.releve_le) : Infinity;
  if (!force && (age < RELECTURE_MS || Date.now() - dernierAppel < 60e3)) return;
  enCours = true;
  dernierAppel = Date.now();
  try {
    const r = await Foyer.invoke('meteo', { action: 'lire', force: !!force });
    if (r?.cx) {
      const nouveauxJours = !cx.series_le || r.cx.series_le !== cx.series_le;
      cx = { ...cx, ...r.cx };
      if (nouveauxJours) {
        const { data: j } = await db.from('meteo_jours').select('jour, tmin, tmax, tmoy, hmin, hmax, vent_max, rafale_max, pluie, pmin, pmax')
          .eq('foyer_id', foyer()).gte('jour', isoDate(addDays(new Date(), -400))).order('jour');
        if (j) jours = j.map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === 'jour' || v == null ? v : Number(v)])));
      }
      enregistrer();
      redessiner();
    }
    if (force && r?.cx?.erreur) toast(r.cx.erreur);
  } catch (e) { if (force) toast(e.message); }
  finally { enCours = false; }
}

async function chargerPrevision(force) {
  if (!cx || cx.lat == null || cx.lon == null) return;
  if (!force && prev && prev.lat === cx.lat && prev.lon === cx.lon && Date.now() - prev.recu < PREVISION_MS) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  try {
    const r = await fetch(urlPrevision(cx.lat, cx.lon), { cache: 'no-store' });
    if (!r.ok) return;
    prev = { recu: Date.now(), lat: cx.lat, lon: cx.lon, data: await r.json() };
    enregistrer();
    redessiner();
  } catch (e) { console.warn('prévision', e); }
}
const prevision = () => (prev?.data ? lirePrevision(prev.data) : null);

// Redessine l'écran Météo, ou seulement la carte de l'Accueil (sans toucher au reste de l'Accueil).
function redessiner() {
  if (typeof document === 'undefined') return;
  if (state.tab === 'meteo' && !sheets.length) { render(); return; }
  const el = $('[data-acc-meteo]');
  if (el) el.outerHTML = carteAccueil();
}
const affiche = () => (state.tab === 'meteo' || state.tab === 'accueil') && typeof document !== 'undefined' && !document.hidden;
// Relecture toutes les 2 min tant que l'écran Météo ou l'Accueil est affiché ; rien en arrière-plan.
function programmer() {
  if (minuteur) return;
  minuteur = setInterval(() => {
    if (state.tab !== 'meteo' && state.tab !== 'accueil') { clearInterval(minuteur); minuteur = null; return; }
    if (affiche()) { rafraichir(false); chargerPrevision(false); }
  }, RELECTURE_MS);
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (affiche()) { rafraichir(false); chargerPrevision(false); } });

// --- Carte de l'Accueil ---------------------------------------------------------------
function carteAccueil() {
  const tete = `<button class="acc-tete" data-act="tab" data-tab="meteo"><span class="acc-ico">${ICO}</span><h2>Météo</h2><span class="acc-voir">${ICON.next}</span></button>`;
  if (!cx) return `<section class="card acc-carte acc-d-meteo" data-acc-meteo>${tete}<p class="muted">Station météo pas encore reliée.</p></section>`;
  if (cx) { programmer(); setTimeout(() => { if (affiche()) { rafraichir(false); chargerPrevision(false); } }, 0); }
  const a = cx.releve;
  if (!a) return `<section class="card acc-carte acc-d-meteo" data-acc-meteo>${tete}<p class="muted">${esc(cx.erreur || 'Premier relevé en cours…')}</p></section>`;
  const p = prevision();
  const auj = p?.jours?.[0];
  const ext = extremesDuJour(cx.serie_24h);
  const int = cx.wc_code && cx.interieur;
  return `<section class="card acc-carte acc-d-meteo" data-acc-meteo>${tete}
    <div class="mt-acc">
      <div class="acc-gros">${virgule(a.temp)}<small> °C</small></div>
      <div class="mt-acc-cote">
        ${p ? `<span class="mt-acc-temps">${picto(p.code, p.jour)}<span>${esc(temps(p.code)[0])}</span></span>` : ''}
        <span class="small muted">Ressenti ${virgule(a.ressenti)} °C · ${a.hum ?? '–'} %</span>
      </div>
    </div>
    ${int ? `<p class="small">${P_MAISON}Intérieur <b>${virgule(int.temp)} °C</b>${int.hum != null ? ` · ${int.hum} %` : ''}</p>` : ''}
    <p class="small">Vent ${virgule(a.vent, 0)} km/h ${esc(cardinal(a.dir))}${a.rafale ? `, rafales ${virgule(a.rafale, 0)} km/h` : ''}${a.pluieJour ? ` · pluie ${virgule(a.pluieJour)} mm` : ''}</p>
    ${auj ? `<p class="small muted">Aujourd'hui ${virgule(ext ? Math.min(ext.min, auj.min) : auj.min, 0)}° / ${virgule(ext ? Math.max(ext.max, auj.max) : auj.max, 0)}°${auj.pp ? ` · pluie ${auj.pp} %` : ''}</p>` : ''}
    <p class="small muted acc-pied">${esc(ageReleve(a.t))}</p>
  </section>`;
}

// --- Écran Météo -----------------------------------------------------------------------
function ecranLiaison() {
  return `<section class="card mt-carte">
    <h3 class="mt-titre">${ICO} Relier la station météo</h3>
    <p class="small">Tribu affichera les mesures de ta station (température, humidité, vent, pluie, pression), leurs courbes et la prévision des 7 jours.</p>
    <ol class="small mt-etapes">
      <li>Crée un compte gratuit sur <b>wunderground.com</b>, puis ajoute ta station (My Profile › My Devices › Add New Device). Note son <b>Station ID</b> et sa <b>Station Key</b>.</li>
      <li>Dans la page de réglage de la console (mode AP, http://192.168.1.1), coche <b>Wunderground</b> et saisis ce Station ID et cette Station Key.</li>
      <li>Une fois les mesures visibles sur Weather Underground, ouvre <b>My Profile › API Keys</b> et génère une clé.</li>
      <li>Colle ci-dessous le Station ID et la clé API. La clé est gardée chiffrée sur le serveur, jamais affichée ni partagée.</li></ol>
    <a class="btn soft block" href="https://www.wunderground.com/member/api-keys" target="_blank" rel="noopener">${ICON.ext} Ouvrir mes clés API</a>
    <form class="stack" data-form="meteo-lier" style="margin-top:12px">
      <label class="field"><span>Station ID Weather Underground</span><input class="input" name="station" autocomplete="off" autocapitalize="characters" spellcheck="false" required placeholder="ex. IVIMIN1"></label>
      <label class="field"><span>Clé API Weather Underground</span><input class="input" name="cle" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>
      <label class="field"><span>Code Weathercloud (facultatif, pour l'intérieur)</span><input class="input" name="wc" inputmode="numeric" autocomplete="off" placeholder="10 chiffres, dans l'adresse de la page de ta station"></label>
      <button class="btn primary block">Relier la station</button></form>
    <p class="muted small">Weather Underground ne transmet pas l'intérieur : la température et l'humidité de la console viennent de Weathercloud, si tu donnes le code de ta station (sa page doit être publique).</p>
  </section>`;
}

const PERIODES = [['24h', '24 h'], ['7j', '7 jours'], ['30j', '30 jours'], ['1an', '1 an']];
const MESURES = [['temp', 'Température'], ['hum', 'Humidité'], ['vent', 'Vent'], ['pluie', 'Pluie'], ['pression', 'Pression']];
const UNITES = { temp: '°C', hum: '%', vent: 'km/h', pluie: 'mm', pression: 'hPa' };

// Courbe en SVG : lignes (et bande min-max facultative) ; barres pour la pluie. Les étiquettes sont en HTML autour.
function graphique({ lignes = [], bande = null, barres = null, t0, t1, unite, titre }) {
  const W = 300, H = 120;
  const vals = [...lignes.flatMap((l) => l.pts.map((p) => p[1])), ...(bande ? bande.flatMap((p) => [p[1], p[2]]) : []), ...(barres ? barres.map((b) => b[1]) : [])].filter((v) => v != null);
  if (!vals.length) return '<p class="small muted mt-vide">Pas encore de données pour cette période.</p>';
  let min = barres ? 0 : Math.min(...vals), max = Math.max(...vals);
  if (max - min < (unite === 'hPa' ? 4 : 2)) { const m = (max + min) / 2; min = barres ? 0 : m - (unite === 'hPa' ? 2 : 1); max = barres ? Math.max(1, max) : m + (unite === 'hPa' ? 2 : 1); }
  const pad = (max - min) * 0.08;
  if (!barres) min -= pad;
  max += pad;
  const x = (t) => ((t - t0) / Math.max(1, t1 - t0)) * W;
  const y = (v) => H - ((v - min) / (max - min)) * H;
  const chemin = (pts) => {
    let d = '', ouvert = false, avant = null;
    for (const [t, v] of pts) {
      if (v == null) { ouvert = false; continue; }
      const trou = avant != null && t - avant > (t1 - t0) / 12;
      d += `${!ouvert || trou ? 'M' : 'L'}${x(t).toFixed(1)} ${y(v).toFixed(1)} `;
      ouvert = true; avant = t;
    }
    return d;
  };
  const zero = unite === '°C' && min < 0 && max > 0 ? `<line class="mt-zero" x1="0" x2="${W}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}"/>` : '';
  const l = barres ? (W / Math.max(1, barres.length)) : 0;
  const svg = `<svg class="mt-graph" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(titre)}">
    ${[0.25, 0.5, 0.75].map((f) => `<line class="mt-grille" x1="0" x2="${W}" y1="${H * f}" y2="${H * f}"/>`).join('')}${zero}
    ${bande ? `<path class="mt-bande" d="${bande.filter((p) => p[1] != null && p[2] != null).map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)} ${y(p[2]).toFixed(1)}`).join(' ')} ${bande.filter((p) => p[1] != null && p[2] != null).reverse().map((p) => `L${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join(' ')} Z"/>` : ''}
    ${barres ? barres.map(([, v, et], i) => (v ? `<rect class="mt-barre" x="${(i * l + l * 0.15).toFixed(1)}" width="${(l * 0.7).toFixed(1)}" y="${y(v).toFixed(1)}" height="${(H - y(v)).toFixed(1)}"><title>${esc(et)}</title></rect>` : '')).join('') : ''}
    ${lignes.map((li) => `<path class="mt-ligne ${li.classe || ''}" d="${chemin(li.pts)}"/>`).join('')}
  </svg>`;
  return `<div class="mt-graph-cadre"><div class="mt-graph-y small muted"><span>${virgule(max, unite === 'hPa' || unite === '%' ? 0 : 1)}</span><span>${virgule(min, unite === 'hPa' || unite === '%' ? 0 : 1)}</span></div>${svg}</div>`;
}

function blocHistorique() {
  const { periode, mesure } = vue;
  const u = UNITES[mesure];
  const maintenant = Date.now();
  const fmtH = (t) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const fmtJ = (t) => new Date(t).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric' });
  const fmtM = (t) => new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  let g = '', resume = '', axe = [];
  if (periode === '24h' || periode === '7j') {
    const s = (periode === '24h' ? cx.serie_24h : cx.serie_7j) || [];
    const t1 = maintenant, t0 = maintenant - (periode === '24h' ? 24 : 168) * 3600e3;
    const l = s.filter((p) => p.t >= t0);
    axe = periode === '24h' ? [t0, t0 + 6 * 3600e3, t0 + 12 * 3600e3, t0 + 18 * 3600e3, t1].map(fmtH) : [0, 2, 4, 6].map((i) => fmtJ(t0 + i * 24 * 3600e3)).concat(['Auj.']);
    if (mesure === 'pluie') {
      // Une barre par heure (24 h) ou par jour (7 jours), à sa place même sans mesure.
      const parT = new Map(pluieParTranche(l, periode === '24h' ? 'heure' : 'jour').map((x) => [x.t, x.mm]));
      const d1 = new Date(t1);
      const cases = periode === '24h'
        ? Array.from({ length: 24 }, (_, i) => new Date(d1.getFullYear(), d1.getMonth(), d1.getDate(), d1.getHours() - 23 + i).getTime())
        : Array.from({ length: 7 }, (_, i) => new Date(d1.getFullYear(), d1.getMonth(), d1.getDate() - 6 + i).getTime());
      const b = cases.map((t) => ({ t, mm: parT.get(t) ?? null }));
      if (periode === '7j') axe = cases.filter((_, i) => i % 2 === 0).map(fmtJ);
      g = graphique({ barres: b.map((x) => [x.t, x.mm, `${periode === '24h' ? fmtH(x.t) : fmtJ(x.t)} : ${virgule(x.mm ?? 0)} mm`]), t0, t1, unite: u, titre: `Pluie, ${periode}` });
      const tot = b.reduce((t, x) => t + (x.mm || 0), 0);
      resume = `Total <b>${virgule(tot)} mm</b>`;
    } else {
      const champ = { temp: 'temp', hum: 'hum', vent: 'vent', pression: 'pression' }[mesure];
      const lignes = [{ pts: l.map((p) => [p.t, p[champ]]) }];
      if (mesure === 'vent') lignes.push({ pts: l.map((p) => [p.t, p.rafale]), classe: 'secondaire' });
      g = graphique({ lignes, bande: mesure === 'temp' && periode === '7j' ? l.map((p) => [p.t, p.tmin, p.tmax]) : null, t0, t1, unite: u, titre: `${MESURES.find((m) => m[0] === mesure)[1]}, ${periode}` });
      const v = l.map((p) => (mesure === 'temp' ? [p.tmin ?? p.temp, p.tmax ?? p.temp] : mesure === 'vent' ? [p.vent, p.rafale ?? p.vent] : [p[champ], p[champ]])).filter((x) => x[0] != null);
      if (v.length) {
        const mn = Math.min(...v.map((x) => x[0])), mx = Math.max(...v.map((x) => x[1]));
        const iMx = l.find((p) => (mesure === 'temp' ? (p.tmax ?? p.temp) : mesure === 'vent' ? (p.rafale ?? p.vent) : p[champ]) === mx);
        resume = mesure === 'vent' ? `Rafale max <b>${virgule(mx, 0)} km/h</b>${iMx ? ` (${periode === '24h' ? fmtH(iMx.t) : fmtJ(iMx.t)})` : ''} · <span class="mt-legende"><i></i>moyen</span> <span class="mt-legende secondaire"><i></i>rafales</span>`
          : `Min <b>${virgule(mn, u === '°C' ? 1 : 0)} ${u}</b> · max <b>${virgule(mx, u === '°C' ? 1 : 0)} ${u}</b>`;
      }
    }
  } else {
    const n = periode === '30j' ? 30 : 365;
    const t1 = new Date(); const d0 = addDays(new Date(t1.getFullYear(), t1.getMonth(), t1.getDate()), -(n - 1));
    const l = jours.filter((j) => j.jour >= isoDate(d0)).map((j) => ({ ...j, t: isoToDate(j.jour).getTime() + 12 * 3600e3 }));
    const t0 = d0.getTime(), tf = t0 + n * 864e5;
    axe = periode === '30j' ? [0, 10, 20, 29].map((i) => fmtM(t0 + i * 864e5)) : [0, 3, 6, 9, 12].map((i) => new Date(d0.getFullYear(), d0.getMonth() + i, 1).toLocaleDateString('fr-FR', { month: 'short' }));
    const debut = jours[0]?.jour;
    const note = debut && debut > isoDate(d0) ? `<p class="small muted">Historique enregistré depuis le ${esc(isoToDate(debut).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }))}.</p>` : '';
    if (mesure === 'pluie') {
      // Sur un an : cumul par semaine, plus lisible que 365 barres.
      let b = l.map((j) => [j.t, j.pluie, `${fmtM(j.t)} : ${virgule(j.pluie)} mm`]);
      if (n === 365) {
        const sem = new Map();
        for (const j of l) { const k = Math.floor((j.t - t0) / (7 * 864e5)); sem.set(k, (sem.get(k) || 0) + (j.pluie || 0)); }
        b = Array.from({ length: 53 }, (_, k) => [t0 + k * 7 * 864e5, sem.has(k) ? Math.round(sem.get(k) * 10) / 10 : null, `Semaine du ${fmtM(t0 + k * 7 * 864e5)} : ${virgule(sem.get(k) || 0)} mm`]);
      } else {
        const parJour = new Map(l.map((j) => [j.jour, j]));
        b = Array.from({ length: n }, (_, i) => { const iso = isoDate(addDays(d0, i)); const j = parJour.get(iso); return [isoToDate(iso).getTime(), j?.pluie ?? null, `${fmtM(isoToDate(iso).getTime())} : ${virgule(j?.pluie ?? 0)} mm`]; });
      }
      g = graphique({ barres: b, t0, t1: tf, unite: u, titre: `Pluie, ${periode}` });
      resume = `Total <b>${virgule(l.reduce((t, j) => t + (j.pluie || 0), 0))} mm</b> · ${l.filter((j) => j.pluie >= 1).length} jours de pluie`;
    } else {
      const [a, b] = { temp: ['tmin', 'tmax'], hum: ['hmin', 'hmax'], vent: ['vent_max', 'rafale_max'], pression: ['pmin', 'pmax'] }[mesure];
      const lignes = mesure === 'vent' ? [{ pts: l.map((j) => [j.t, j[a]]) }, { pts: l.map((j) => [j.t, j[b]]), classe: 'secondaire' }]
        : [{ pts: l.map((j) => [j.t, j[a]]), classe: 'bas' }, { pts: l.map((j) => [j.t, j[b]]), classe: 'haut' }];
      g = graphique({ lignes, bande: mesure === 'vent' ? null : l.map((j) => [j.t, j[a], j[b]]), t0, t1: tf, unite: u, titre: `${MESURES.find((m) => m[0] === mesure)[1]}, ${periode}` });
      const mins = l.map((j) => j[a]).filter((v) => v != null), maxs = l.map((j) => j[b]).filter((v) => v != null);
      if (mins.length) {
        const jMin = l.find((j) => j[a] === Math.min(...mins)), jMax = l.find((j) => j[b] === Math.max(...maxs));
        resume = mesure === 'vent' ? `Rafale max <b>${virgule(Math.max(...maxs), 0)} km/h</b> le ${esc(fmtM(jMax.t))} · <span class="mt-legende"><i></i>vent max</span> <span class="mt-legende secondaire"><i></i>rafales</span>`
          : `Min <b>${virgule(Math.min(...mins), u === '°C' ? 1 : 0)} ${u}</b> le ${esc(fmtM(jMin.t))} · max <b>${virgule(Math.max(...maxs), u === '°C' ? 1 : 0)} ${u}</b> le ${esc(fmtM(jMax.t))}`;
      }
    }
    resume += note;
  }
  return `<section class="card mt-carte mt-histo">
    <h3 class="mt-titre">Historique</h3>
    <div class="chips mt-chips" role="group" aria-label="Période">${PERIODES.map(([k, t]) => `<button type="button" class="chip" data-act="meteo-periode" data-v="${k}" aria-pressed="${periode === k}">${t}</button>`).join('')}</div>
    <div class="chips mt-chips" role="group" aria-label="Mesure">${MESURES.map(([k, t]) => `<button type="button" class="chip" data-act="meteo-mesure" data-v="${k}" aria-pressed="${mesure === k}">${t}</button>`).join('')}</div>
    ${g}
    <div class="mt-axe small muted">${axe.map((x) => `<span>${esc(x)}</span>`).join('')}</div>
    ${resume ? `<p class="small">${resume}</p>` : ''}
  </section>`;
}

function rendu() {
  if (!cx) return ecranLiaison();
  programmer();
  setTimeout(() => { if (affiche()) { rafraichir(false); chargerPrevision(false); } }, 0);
  const a = cx.releve;
  const err = cx.erreur ? `<p class="mt-erreur small">${esc(cx.erreur)}</p>` : '';
  if (!a) return `<section class="card mt-carte"><p>Station reliée. Premier relevé en cours…</p>${err}<button class="btn small" data-act="meteo-actualiser">Actualiser</button></section>${reglages()}`;
  const p = prevision();
  const ext = extremesDuJour(cx.serie_24h);
  const tp = tendancePression(cx.serie_24h, Date.now());
  const int = cx.interieur;
  const fmtHeure = (t) => `${new Date(t).getHours()} h`;

  const maintenant = `<section class="card mt-carte mt-maintenant">
    <div class="mt-m-haut">
      <div><div class="mt-gros">${virgule(a.temp)}<small> °C</small></div>
        <div class="small">Ressenti <b>${virgule(a.ressenti)} °C</b>${ext ? ` · <span class="muted">min ${virgule(ext.min)}° · max ${virgule(ext.max)}°</span>` : ''}</div></div>
      ${p ? `<div class="mt-m-temps">${picto(p.code, p.jour)}<span class="small">${esc(temps(p.code)[0])}</span></div>` : ''}
    </div>
    <p class="small muted mt-pied">${esc(ageReleve(a.t))}${cx.quartier ? ` · ${esc(cx.quartier)}` : ''}</p>${err}
  </section>`;

  const tuile = (cls, ico, titre, valeur, detail) => `<section class="card mt-tuile ${cls}"><h3>${ico}${esc(titre)}</h3><div class="mt-val">${valeur}</div>${detail ? `<p class="small muted">${detail}</p>` : ''}</section>`;
  const tuiles = `<div class="mt-tuiles">
    ${cx.wc_code ? tuile('mt-t-int', P_MAISON, 'Intérieur', int ? `${virgule(int.temp)}<small> °C</small>` : '–', int ? `Humidité ${int.hum ?? '–'} %` : esc(cx.erreur_wc || 'Lecture en cours…')) : ''}
    ${tuile('mt-t-hum', P_HUMIDITE, 'Humidité', `${a.hum ?? '–'}<small> %</small>`, 'Extérieur')}
    ${tuile('mt-t-vent', `<span class="mt-rose">${P_VENT(a.dir)}</span>`, 'Vent', `${virgule(a.vent, 0)}<small> km/h</small>`, `${a.dir != null ? `De ${esc(cardinal(a.dir))} (${Math.round(a.dir)}°)` : ''}${a.rafale != null ? ` · rafales ${virgule(a.rafale, 0)} km/h` : ''}`)}
    ${tuile('mt-t-pluie', P_GOUTTE, 'Pluie', `${virgule(a.pluieJour ?? 0)}<small> mm</small>`, `Aujourd'hui · ${a.pluieInt ? `${virgule(a.pluieInt)} mm/h en ce moment` : 'pas de pluie en ce moment'}`)}
    ${tuile('mt-t-pression', P_JAUGE, 'Pression', `${virgule(a.pression, 0)}<small> hPa</small>`, tp ? `${tp.sens === 'hausse' ? 'En hausse' : tp.sens === 'baisse' ? 'En baisse' : 'Stable'} · ${tp.delta > 0 ? '+' : ''}${virgule(tp.delta)} hPa en 3 h` : '')}
  </div>`;

  const heures = p?.heures?.length ? `<section class="card mt-carte"><h3 class="mt-titre">Prochaines heures</h3>
    <div class="mt-heures">${p.heures.map((h, i) => `<div class="mt-heure"><span class="small muted">${i === 0 ? 'Maint.' : fmtHeure(h.t)}</span>${picto(h.code, h.jour)}<b>${virgule(h.temp, 0)}°</b><span class="small mt-pp">${h.pp ? `${h.pp} %` : ''}</span></div>`).join('')}</div></section>` : '';

  const jsem = p?.jours?.length ? `<section class="card mt-carte"><h3 class="mt-titre">7 jours</h3>
    <div class="mt-jours">${p.jours.map((j, i) => {
      const nom = i === 0 ? 'Aujourd\'hui' : i === 1 ? 'Demain' : isoToDate(j.date).toLocaleDateString('fr-FR', { weekday: 'long' });
      return `<div class="mt-jour"><span class="mt-jour-nom">${esc(nom.charAt(0).toUpperCase() + nom.slice(1))}</span>${picto(j.code, true)}
        <span class="mt-jour-temps small muted">${esc(temps(j.code)[0])}${j.rafale >= 50 ? ` · rafales ${virgule(j.rafale, 0)} km/h` : ''}</span>
        <span class="mt-jour-mm small">${j.mm >= 0.5 ? `${virgule(j.mm, j.mm >= 10 ? 0 : 1)} mm` : ''}</span>
        <span class="mt-jour-t"><span class="muted">${virgule(j.min, 0)}°</span> <b>${virgule(j.max, 0)}°</b></span></div>`;
    }).join('')}</div>
    <p class="small muted">Prévisions <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a> (modèles Météo-France), mises à jour toutes les 30 min.</p></section>` : '';

  return `<div class="mt">
    <div class="mt-col">${maintenant}${tuiles}</div>
    <div class="mt-col">${heures}${jsem}</div>
    ${blocHistorique()}
    ${reglages()}
  </div>`;
}

function reglages() {
  return `<section class="card mt-carte mt-reglages">
    <h3 class="mt-titre">Station</h3>
    <p class="small">Weather Underground : <b>${esc(cx.station)}</b>${cx.updated_at ? ` · <span class="muted">mise à jour ${esc(new Date(cx.updated_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }))}</span>` : ''}</p>
    <form class="row" data-form="meteo-wc"><label class="field grow"><span>Code Weathercloud (intérieur)</span>
      <input class="input" name="wc" inputmode="numeric" autocomplete="off" value="${esc(cx.wc_code || '')}" placeholder="vide = pas d'intérieur"></label>
      <button class="btn">Enregistrer</button></form>
    ${cx.erreur_wc ? `<p class="mt-erreur small">${esc(cx.erreur_wc)}</p>` : ''}
    <div class="row"><button class="btn small" data-act="meteo-actualiser">Actualiser</button><span class="grow"></span><button class="btn small" data-act="meteo-delier">Délier la station</button></div>
    <p class="muted small">Mesures relues toutes les 2 min environ, courbes toutes les 15 min. L'intérieur vient de Weathercloud (service non officiel, peut s'interrompre sans prévenir).</p>
  </section>`;
}

Modules.register({
  id: 'meteo',
  onglet: 'plus',
  segment: 'Météo',
  ordre: 6,
  icone: ICO,
  description: 'Station météo : mesures, courbes et prévisions',
  libelle: 'Météo',
  tables: { meteo_connexions: 'meteo_connexions' },
  charger,
  rendu,
  actions: {
    'meteo-actualiser': () => { toast('Actualisation…'); rafraichir(true); chargerPrevision(true); },
    'meteo-periode': (b) => { vue = { ...vue, periode: b.dataset.v }; render(); },
    'meteo-mesure': (b) => { vue = { ...vue, mesure: b.dataset.v }; render(); },
    'meteo-delier': async () => {
      if (!(await confirmSheet('Délier la station ? La clé et tout l\'historique enregistré seront effacés.', 'Délier'))) return;
      try { await Foyer.invoke('meteo', { action: 'delier' }); cx = null; jours = []; prev = null; enregistrer(); render(); toast('Station déliée'); } catch (e) { fail(e); }
    },
  },
  expose: { carteAccueil, tendancePression, extremesDuJour, pluieParTranche, cardinal, lirePrevision, urlPrevision, ageReleve, temps },
});

// Formulaires de l'écran (liaison, code Weathercloud).
document.addEventListener('submit', async (e) => {
  const f = e.target;
  if (f.dataset?.form === 'meteo-lier') {
    e.preventDefault();
    const btn = $('button', f);
    btn.disabled = true; btn.textContent = 'Vérification auprès de Weather Underground…';
    try {
      const r = await Foyer.invoke('meteo', { action: 'lier', station: f.station.value.trim(), cle: f.cle.value.trim(), wc: f.wc.value.trim() });
      cx = r.cx; enregistrer();
      toast('Station reliée');
      await charger(true, {}); render();
    } catch (err) { btn.disabled = false; btn.textContent = 'Relier la station'; toast(err.message); }
  }
  if (f.dataset?.form === 'meteo-wc') {
    e.preventDefault();
    try {
      const r = await Foyer.invoke('meteo', { action: 'reglages', wc: f.wc.value.trim() });
      cx = { ...cx, ...r.cx }; enregistrer(); render(); toast('Enregistré');
    } catch (err) { toast(err.message); }
  }
});
