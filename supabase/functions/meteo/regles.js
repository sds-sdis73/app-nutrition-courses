// Règles pures du module « Météo » (sans accès réseau), utilisées par la fonction meteo
// et vérifiées par les tests unitaires (tests/unit/meteo.test.js).
//
// Sources :
//  • Weather Underground, API « PWS » réservée aux contributeurs (clé gratuite du propriétaire de la station), unités métriques :
//      /observations/current      → observations[0] : humidity, winddir, lat, lon, metric { temp, heatIndex, windChill, windSpeed, windGust, pressure, precipRate, precipTotal }
//      /observations/all/1day     → observations[] toutes les 5 min environ : metric { tempAvg, tempHigh, tempLow, windspeedAvg, windgustHigh, pressureMax, pressureMin, precipRate, precipTotal }, humidityAvg, winddirAvg
//      /observations/hourly/7day  → même forme, une par heure
//      /dailysummary/7day         → summaries[] : un résumé par jour (obsTimeLocal, humidityHigh/Low, metric { tempHigh, tempLow, tempAvg, windspeedHigh, windgustHigh, precipTotal, pressureMax, pressureMin })
//    Weather Underground ne renvoie plus l'intérieur depuis 2018.
//  • Weathercloud (API privée, non officielle) : POST https://app.weathercloud.net/device/values?code=<10 chiffres>
//      → { epoch, tempin, humin, … } ; utilisé seulement pour la température et l'humidité intérieures.

export const WU = 'https://api.weather.com/v2/pws';
export const WC = 'https://app.weathercloud.net/device/values';
export const DELAI_ACTUEL_S = 120;   // relevé actuel : une lecture toutes les 2 min au plus, tous appareils confondus
export const DELAI_INTERIEUR_S = 300; // Weathercloud : toutes les 5 min au plus
export const DELAI_SERIES_S = 900;    // courbes 24 h / 7 jours et résumés quotidiens : toutes les 15 min au plus

export const stationValide = (s) => /^[A-Za-z0-9]{3,24}$/.test(String(s || '').trim());
export const cleValide = (s) => /^[A-Za-z0-9]{16,64}$/.test(String(s || '').trim());
export const wcValide = (s) => /^[0-9]{9,10}$/.test(String(s || '').trim());

const CHEMINS = { actuel: 'observations/current', '24h': 'observations/all/1day', '7j': 'observations/hourly/7day', jours: 'dailysummary/7day' };
export function urlWU(type, station, cle) {
  const q = new URLSearchParams({ stationId: station, format: 'json', units: 'm', numericPrecision: 'decimal', apiKey: cle });
  return `${WU}/${CHEMINS[type]}?${q}`;
}

const nb = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null));
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const instant = (o) => (nb(o?.epoch) != null ? nb(o.epoch) * 1000 : (o?.obsTimeUtc ? Date.parse(o.obsTimeUtc) : null));

// Température ressentie : refroidissement éolien par temps froid et venté, indice de chaleur par forte chaleur, sinon la température.
export function ressenti(temp, vent, windChill, heatIndex) {
  if (temp == null) return null;
  if (temp <= 10 && (vent ?? 0) > 4.8) return windChill ?? temp;
  if (temp >= 27) return heatIndex ?? temp;
  return temp;
}

// Relevé actuel → { t, temp, ressenti, hum, vent, rafale, dir, pluieInt, pluieJour, pression, lat, lon, quartier } ou null.
export function lireActuel(json) {
  const o = json?.observations?.[0];
  if (!o) return null;
  const m = o.metric || {};
  const temp = nb(m.temp), vent = nb(m.windSpeed);
  return {
    t: instant(o),
    temp: r1(temp),
    ressenti: r1(ressenti(temp, vent, nb(m.windChill), nb(m.heatIndex))),
    hum: nb(o.humidity),
    vent: r1(vent),
    rafale: r1(nb(m.windGust)),
    dir: nb(o.winddir),
    pluieInt: r1(nb(m.precipRate)),
    pluieJour: r1(nb(m.precipTotal)),
    pression: r1(nb(m.pressure)),
    lat: nb(o.lat),
    lon: nb(o.lon),
    quartier: o.neighborhood ? String(o.neighborhood).slice(0, 80) : null,
  };
}

// Série (24 h ou 7 jours) → [{ t, temp, tmin, tmax, hum, vent, rafale, dir, pluie, pluieInt, pression }], du plus ancien au plus récent.
// pluie = cumul depuis minuit (precipTotal) ; pression = moyenne du max et du min de l'intervalle.
export function lireSerie(json) {
  const l = Array.isArray(json?.observations) ? json.observations : [];
  return l.map((o) => {
    const m = o.metric || {};
    const pmax = nb(m.pressureMax), pmin = nb(m.pressureMin);
    return {
      t: instant(o),
      temp: r1(nb(m.tempAvg)),
      tmin: r1(nb(m.tempLow)),
      tmax: r1(nb(m.tempHigh)),
      hum: nb(o.humidityAvg),
      vent: r1(nb(m.windspeedAvg)),
      rafale: r1(nb(m.windgustHigh)),
      dir: nb(o.winddirAvg),
      pluie: r1(nb(m.precipTotal)),
      pluieInt: r1(nb(m.precipRate)),
      pression: pmax != null && pmin != null ? r1((pmax + pmin) / 2) : r1(pmax ?? pmin),
    };
  }).filter((x) => x.t != null).sort((a, b) => a.t - b.t);
}

// Résumés quotidiens → lignes de meteo_jours (jour = date locale de la station).
export function lireJours(json) {
  const l = Array.isArray(json?.summaries) ? json.summaries : [];
  const out = new Map();
  for (const s of l) {
    const jour = String(s.obsTimeLocal || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(jour)) continue;
    const m = s.metric || {};
    out.set(jour, {
      jour,
      tmin: r1(nb(m.tempLow)), tmax: r1(nb(m.tempHigh)), tmoy: r1(nb(m.tempAvg)),
      hmin: nb(s.humidityLow) == null ? null : Math.round(nb(s.humidityLow)),
      hmax: nb(s.humidityHigh) == null ? null : Math.round(nb(s.humidityHigh)),
      vent_max: r1(nb(m.windspeedHigh)), rafale_max: r1(nb(m.windgustHigh)),
      pluie: r1(nb(m.precipTotal)),
      pmin: r1(nb(m.pressureMin)), pmax: r1(nb(m.pressureMax)),
    });
  }
  return [...out.values()].sort((a, b) => a.jour.localeCompare(b.jour));
}

// Weathercloud → { t, temp, hum } de l'intérieur, ou null si absent ou incohérent.
export function lireInterieur(json) {
  if (!json || typeof json !== 'object') return null;
  const temp = nb(json.tempin), hum = nb(json.humin);
  if (temp == null && hum == null) return null;
  if (temp != null && (temp < -40 || temp > 70)) return null;
  return { t: nb(json.epoch) != null ? nb(json.epoch) * 1000 : null, temp: r1(temp), hum: hum != null && hum >= 0 && hum <= 100 ? Math.round(hum) : null };
}

export const perime = (iso, delaiS, maintenant = Date.now()) => !iso || maintenant - Date.parse(iso) > delaiS * 1000;

// Message en français pour un statut HTTP de Weather Underground.
export function messageErreur(statut) {
  if (statut === 401 || statut === 403) return 'Clé API refusée par Weather Underground : vérifie-la sur wunderground.com › My Profile › API Keys.';
  if (statut === 204 || statut === 404) return 'Station introuvable, ou aucun relevé récent : vérifie l\'identifiant et que la console envoie bien vers Weather Underground.';
  if (statut === 429) return 'Trop de lectures auprès de Weather Underground pour le moment : réessaie dans quelques minutes.';
  if (statut >= 500) return 'Weather Underground ne répond pas pour le moment.';
  return `Lecture impossible (code ${statut}).`;
}
