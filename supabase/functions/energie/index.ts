import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { API, COURBE_GARDE, aujourdhuiParis, lireCourbe, lireJours, messageErreur, periodes, plusJours, prmsDuJeton } from "./regles.js";

// Module « Énergie » : consommation Linky du foyer (données Enedis de la veille), via conso.boris.sh.
//   { action: "lier", jeton, prm? } → vérifie le jeton par une vraie lecture, le garde chiffré, puis synchronise ;
//   { action: "synchro", force? }    → récupère les jours manquants et la courbe des 7 derniers jours (au plus une fois par heure) ;
//   { action: "delier" }             → oublie le jeton et efface les données du foyer.
// Le jeton n'est jamais renvoyé à l'appli : il reste chiffré dans energie_secrets, table sans règle d'accès.
// Prérequis : migration 2026-11-28_energie.sql.

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// Jeton chiffré au repos (AES-GCM), clé dérivée de la clé de service du projet.
let cleRepos: CryptoKey | null = null;
async function cle(): Promise<CryptoKey> {
  if (cleRepos) return cleRepos;
  const base = await crypto.subtle.importKey("raw", enc.encode(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!), "HKDF", false, ["deriveKey"]);
  cleRepos = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode("tribu-energie-v1"), info: enc.encode("energie_secrets") }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  return cleRepos;
}
async function sceller(texte: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await cle(), enc.encode(texte)));
  return `${b64(iv)}.${b64(ct)}`;
}
async function ouvrir(s: string) {
  const [iv, ct] = s.split(".");
  return dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await cle(), unb64(ct)));
}

class ErreurApi extends Error { constructor(public statut: number) { super(messageErreur(statut)); } }
async function lire(type: string, jeton: string, prm: string, debut: string, fin: string) {
  const q = new URLSearchParams({ pointId: prm, dateDebut: debut, dateFin: fin });
  const r = await fetch(`${API}/${type}?${q}`, { headers: { Authorization: `Bearer ${jeton}`, Accept: "application/json", "User-Agent": "Tribu (appli familiale)" }, signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new ErreurApi(r.status);
  return await r.json();
}

// deno-lint-ignore no-explicit-any
type Admin = any;
async function synchroniser(admin: Admin, foyerId: string, jeton: string, prm: string) {
  const auj = aujourdhuiParis();
  const { data: dernier } = await admin.from("energie_jours").select("jour").eq("foyer_id", foyerId).order("jour", { ascending: false }).limit(1).maybeSingle();
  // On redemande les 3 derniers jours connus : Enedis corrige parfois une valeur après coup.
  const p = periodes(auj, dernier?.jour ? plusJours(dernier.jour, -3) : null);
  let jours = 0, demiHeures = 0;
  if (p.jours) {
    const l = lireJours(await lire("consommation_quotidienne", jeton, prm, p.jours.debut, p.jours.fin));
    if (l.length) { const { error } = await admin.from("energie_jours").upsert(l.map((x) => ({ foyer_id: foyerId, ...x }))); if (error) throw error; }
    jours = l.length;
  }
  try {
    const c = lireCourbe(await lire("courbe_de_charge_consommation", jeton, prm, p.courbe.debut, p.courbe.fin));
    if (c.length) { const { error } = await admin.from("energie_courbe").upsert(c.map((x) => ({ foyer_id: foyerId, ...x }))); if (error) throw error; }
    demiHeures = c.length;
  } catch (e) {
    // La courbe par demi-heure demande un consentement à part chez Enedis : son absence ne bloque pas les jours.
    if (!(e instanceof ErreurApi) || ![403, 404].includes(e.statut)) throw e;
  }
  await admin.from("energie_courbe").delete().eq("foyer_id", foyerId).lt("instant", `${plusJours(auj, -COURBE_GARDE)} 00:00:00`);
  await admin.from("energie_connexions").update({ synchro_le: new Date().toISOString(), erreur: null, updated_at: new Date().toISOString() }).eq("foyer_id", foyerId);
  return { jours, demiHeures };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Méthode non autorisée" }, 405);
  const url = Deno.env.get("SUPABASE_URL")!;
  const asUser = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const { data: { user } } = await asUser.auth.getUser();
  if (!user) return json({ error: "Connexion requise" }, 401);
  let body: { action?: string; jeton?: string; prm?: string; force?: boolean } = {};
  try { body = await req.json(); } catch { return json({ error: "Requête invalide" }, 400); }

  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: compte } = await admin.from("foyer_comptes").select("foyer_id").eq("user_id", user.id).maybeSingle();
  const foyerId = compte?.foyer_id;
  if (!foyerId) return json({ error: "Aucun foyer" }, 403);

  try {
    if (body.action === "lier") {
      const jeton = String(body.jeton ?? "").trim();
      const prms = prmsDuJeton(jeton);
      if (!prms.length) return json({ error: "Ce jeton n'est pas reconnu : copie-le en entier depuis conso.boris.sh." }, 400);
      const prm = body.prm && prms.includes(String(body.prm)) ? String(body.prm) : prms[0];
      // Vérification par une vraie lecture (les 7 derniers jours) avant d'enregistrer quoi que ce soit.
      const auj = aujourdhuiParis();
      await lire("consommation_quotidienne", jeton, prm, plusJours(auj, -7), auj);
      const { error: e1 } = await admin.from("energie_secrets").upsert({ foyer_id: foyerId, data: await sceller(jeton), updated_at: new Date().toISOString() });
      if (e1) throw e1;
      const { error: e2 } = await admin.from("energie_connexions").upsert({ foyer_id: foyerId, prm, lie_par: user.id, erreur: null, updated_at: new Date().toISOString() });
      if (e2) throw e2;
      const r = await synchroniser(admin, foyerId, jeton, prm);
      return json({ ok: true, prm, prms, ...r });
    }

    if (body.action === "synchro") {
      const { data: cx } = await admin.from("energie_connexions").select("prm, synchro_le").eq("foyer_id", foyerId).maybeSingle();
      const { data: sec } = await admin.from("energie_secrets").select("data").eq("foyer_id", foyerId).maybeSingle();
      if (!cx || !sec) return json({ error: "Compteur non relié" }, 404);
      if (!body.force && cx.synchro_le && Date.now() - Date.parse(cx.synchro_le) < 3600e3) return json({ ok: true, deja: true });
      try {
        return json({ ok: true, ...(await synchroniser(admin, foyerId, await ouvrir(sec.data), cx.prm)) });
      } catch (e) {
        const message = e instanceof ErreurApi ? e.message : "Synchronisation impossible pour le moment.";
        await admin.from("energie_connexions").update({ erreur: message, updated_at: new Date().toISOString() }).eq("foyer_id", foyerId);
        throw e;
      }
    }

    if (body.action === "delier") {
      for (const t of ["energie_secrets", "energie_jours", "energie_courbe", "energie_connexions"]) await admin.from(t).delete().eq("foyer_id", foyerId);
      return json({ ok: true });
    }
    return json({ error: "Action inconnue" }, 400);
  } catch (e) {
    if (e instanceof ErreurApi) return json({ error: e.message, statut: e.statut }, e.statut === 401 || e.statut === 403 ? 400 : 502);
    console.error("energie", e);
    return json({ error: "Opération impossible pour le moment." }, 500);
  }
});
