import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import {
  DELAI_ACTUEL_S, DELAI_INTERIEUR_S, DELAI_SERIES_S, WC, cleValide, lireActuel, lireInterieur, lireJours, lireSerie,
  messageErreur, perime, stationValide, urlWU, wcValide,
} from "./regles.js";

// Module « Météo » : la station du foyer (Weather Underground) et, en complément, l'intérieur (Weathercloud).
//   { action: "lier", station, cle, wc? } → vérifie la station par une vraie lecture, garde la clé chiffrée, puis lit tout ;
//   { action: "lire", force? }             → relevé actuel (2 min), intérieur (5 min), courbes et résumés quotidiens (15 min),
//                                             mis en cache dans meteo_connexions pour que tous les appareils du foyer partagent les mêmes lectures ;
//   { action: "reglages", wc }             → change le code Weathercloud (vide = pas d'intérieur) ;
//   { action: "delier" }                   → oublie la clé et efface les données du foyer.
// La clé n'est jamais renvoyée à l'appli : elle reste chiffrée dans meteo_secrets, table sans règle d'accès.
// Prérequis : migration 2026-12-18_meteo.sql.

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// Clé chiffrée au repos (AES-GCM), clé de chiffrement dérivée de la clé de service du projet.
let cleRepos: CryptoKey | null = null;
async function cleChiffrement(): Promise<CryptoKey> {
  if (cleRepos) return cleRepos;
  const base = await crypto.subtle.importKey("raw", enc.encode(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!), "HKDF", false, ["deriveKey"]);
  cleRepos = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode("tribu-meteo-v1"), info: enc.encode("meteo_secrets") }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  return cleRepos;
}
async function sceller(texte: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await cleChiffrement(), enc.encode(texte)));
  return `${b64(iv)}.${b64(ct)}`;
}
async function ouvrir(s: string) {
  const [iv, ct] = s.split(".");
  return dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await cleChiffrement(), unb64(ct)));
}

class ErreurApi extends Error { constructor(public statut: number) { super(messageErreur(statut)); } }
async function lireWU(type: string, station: string, cle: string) {
  const r = await fetch(urlWU(type, station, cle), { headers: { Accept: "application/json", "Accept-Encoding": "gzip" }, signal: AbortSignal.timeout(15000) });
  // 204 : station inconnue ou sans relevé récent.
  if (!r.ok || r.status === 204) throw new ErreurApi(r.status);
  return await r.json();
}
async function lireWC(code: string) {
  const r = await fetch(`${WC}?code=${encodeURIComponent(code)}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "X-Requested-With": "XMLHttpRequest", Accept: "application/json" },
    body: "",
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`Weathercloud ${r.status}`);
  return lireInterieur(await r.json());
}

const COLONNES = "station, wc_code, lat, lon, quartier, releve, releve_le, interieur, interieur_le, serie_24h, serie_7j, series_le, erreur, erreur_wc, updated_at";

// deno-lint-ignore no-explicit-any
type Admin = any;
// Met à jour ce qui est périmé (ou tout, si force) et renvoie la ligne du foyer.
// deno-lint-ignore no-explicit-any
async function actualiser(admin: Admin, foyerId: string, cx: any, cle: string, force: boolean) {
  const maintenant = new Date().toISOString();
  // deno-lint-ignore no-explicit-any
  const maj: Record<string, any> = { updated_at: maintenant };
  try {
    if (force || perime(cx.releve_le, DELAI_ACTUEL_S)) {
      const a = lireActuel(await lireWU("actuel", cx.station, cle));
      if (!a) throw new ErreurApi(204);
      Object.assign(maj, { releve: a, releve_le: maintenant, erreur: null });
      if (a.lat != null && a.lon != null) Object.assign(maj, { lat: a.lat, lon: a.lon });
      if (a.quartier) maj.quartier = a.quartier;
    }
    if (force || perime(cx.series_le, DELAI_SERIES_S)) {
      const [j24, j7, jj] = await Promise.all([lireWU("24h", cx.station, cle), lireWU("7j", cx.station, cle), lireWU("jours", cx.station, cle)]);
      Object.assign(maj, { serie_24h: lireSerie(j24), serie_7j: lireSerie(j7), series_le: maintenant });
      const jours = lireJours(jj);
      if (jours.length) {
        const { error } = await admin.from("meteo_jours").upsert(jours.map((x) => ({ foyer_id: foyerId, ...x })));
        if (error) throw error;
      }
    }
  } catch (e) {
    // Les dernières valeurs restent affichées ; l'erreur est notée pour l'écran.
    maj.erreur = e instanceof ErreurApi ? e.message : "Lecture de la station impossible pour le moment.";
    if (!(e instanceof ErreurApi)) console.error("meteo", e);
  }
  if (cx.wc_code && (force || perime(cx.interieur_le, DELAI_INTERIEUR_S))) {
    try {
      const i = await lireWC(cx.wc_code);
      Object.assign(maj, i ? { interieur: i, interieur_le: maintenant, erreur_wc: null } : { interieur_le: maintenant, erreur_wc: "Weathercloud ne donne pas l'intérieur de cette station (page publique ou capteur intérieur à vérifier)." });
    } catch (e) {
      console.warn("meteo weathercloud", e);
      Object.assign(maj, { interieur_le: maintenant, erreur_wc: "Weathercloud ne répond pas pour le moment." });
    }
  }
  const { data, error } = await admin.from("meteo_connexions").update(maj).eq("foyer_id", foyerId).select(COLONNES).single();
  if (error) throw error;
  return data;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Méthode non autorisée" }, 405);
  const url = Deno.env.get("SUPABASE_URL")!;
  const asUser = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const { data: { user } } = await asUser.auth.getUser();
  if (!user) return json({ error: "Connexion requise" }, 401);
  let body: { action?: string; station?: string; cle?: string; wc?: string; force?: boolean } = {};
  try { body = await req.json(); } catch { return json({ error: "Requête invalide" }, 400); }

  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: compte } = await admin.from("foyer_comptes").select("foyer_id").eq("user_id", user.id).maybeSingle();
  const foyerId = compte?.foyer_id;
  if (!foyerId) return json({ error: "Aucun foyer" }, 403);

  try {
    if (body.action === "lier") {
      const station = String(body.station ?? "").trim().toUpperCase();
      const cle = String(body.cle ?? "").trim();
      const wc = String(body.wc ?? "").trim();
      if (!stationValide(station)) return json({ error: "Identifiant de station invalide (ex. IVIMIN1)." }, 400);
      if (!cleValide(cle)) return json({ error: "Clé API invalide : copie-la en entier depuis wunderground.com › My Profile › API Keys." }, 400);
      if (wc && !wcValide(wc)) return json({ error: "Le code Weathercloud compte 9 ou 10 chiffres (il figure dans l'adresse de la page de ta station)." }, 400);
      // Vérification par une vraie lecture avant d'enregistrer quoi que ce soit.
      const a = lireActuel(await lireWU("actuel", station, cle));
      if (!a) throw new ErreurApi(204);
      const { error: e1 } = await admin.from("meteo_secrets").upsert({ foyer_id: foyerId, data: await sceller(cle), updated_at: new Date().toISOString() });
      if (e1) throw e1;
      const { error: e2 } = await admin.from("meteo_connexions").upsert({
        foyer_id: foyerId, station, wc_code: wc || null, lie_par: user.id, lat: a.lat, lon: a.lon, quartier: a.quartier,
        releve: null, releve_le: null, interieur: null, interieur_le: null, serie_24h: null, serie_7j: null, series_le: null, erreur: null, erreur_wc: null,
        updated_at: new Date().toISOString(),
      });
      if (e2) throw e2;
      const { data: cx } = await admin.from("meteo_connexions").select(COLONNES).eq("foyer_id", foyerId).single();
      return json({ ok: true, cx: await actualiser(admin, foyerId, cx, cle, true) });
    }

    if (body.action === "lire") {
      const { data: cx } = await admin.from("meteo_connexions").select(COLONNES).eq("foyer_id", foyerId).maybeSingle();
      const { data: sec } = await admin.from("meteo_secrets").select("data").eq("foyer_id", foyerId).maybeSingle();
      if (!cx || !sec) return json({ error: "Station non reliée" }, 404);
      // « Actualiser » à la main : au plus une lecture complète par minute.
      const force = !!body.force && perime(cx.releve_le, 60);
      const aFaire = force || perime(cx.releve_le, DELAI_ACTUEL_S) || perime(cx.series_le, DELAI_SERIES_S) || (cx.wc_code && perime(cx.interieur_le, DELAI_INTERIEUR_S));
      if (!aFaire) return json({ ok: true, cx, deja: true });
      return json({ ok: true, cx: await actualiser(admin, foyerId, cx, await ouvrir(sec.data), force) });
    }

    if (body.action === "reglages") {
      const wc = String(body.wc ?? "").trim();
      if (wc && !wcValide(wc)) return json({ error: "Le code Weathercloud compte 9 ou 10 chiffres (il figure dans l'adresse de la page de ta station)." }, 400);
      const { data: cx, error } = await admin.from("meteo_connexions")
        .update({ wc_code: wc || null, interieur: null, interieur_le: null, erreur_wc: null, updated_at: new Date().toISOString() })
        .eq("foyer_id", foyerId).select(COLONNES).maybeSingle();
      if (error) throw error;
      if (!cx) return json({ error: "Station non reliée" }, 404);
      const { data: sec } = await admin.from("meteo_secrets").select("data").eq("foyer_id", foyerId).maybeSingle();
      return json({ ok: true, cx: sec && wc ? await actualiser(admin, foyerId, cx, await ouvrir(sec.data), false) : cx });
    }

    if (body.action === "delier") {
      for (const t of ["meteo_secrets", "meteo_jours", "meteo_connexions"]) await admin.from(t).delete().eq("foyer_id", foyerId);
      return json({ ok: true });
    }
    return json({ error: "Action inconnue" }, 400);
  } catch (e) {
    if (e instanceof ErreurApi) return json({ error: e.message, statut: e.statut }, 400);
    console.error("meteo", e);
    return json({ error: "Opération impossible pour le moment." }, 500);
  }
});
