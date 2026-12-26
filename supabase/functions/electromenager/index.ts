import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { DELAI_ETAT_S, Electrolux, ELECTROLUX, ErreurElectro, fusionner, LG, MARQUES, nouveautes, obtenu, perime, ThinQ } from "./regles.js";

// Module « Électroménager » : four Electrolux et lave-vaisselle LG du foyer, par les accès officiels des deux marques (voir regles.js).
//   { action: "lier", marque: "electrolux", cle, jeton } → clé d'API et jeton de renouvellement du portail Electrolux ;
//   { action: "lier", marque: "lg", jeton }              → jeton personnel ThinQ ;
//   { action: "lire", force? }                           → état des appareils reliés (cache partagé par le foyer) ;
//   { action: "commande", marque, nom }                  → STOP (four, lave-vaisselle) ou START (lave-vaisselle seulement) ;
//   { action: "delier", marque }                         → oublie les jetons et l'appareil ;
//   { action: "cron" }                                   → toutes les 5 min (pg_cron, en-tête x-cron-key) : alertes de fin et d'erreur.
// Tous les membres du foyer ont les mêmes droits. Jetons et numéros d'appareil restent chiffrés dans electro_secrets, table sans règle d'accès.
// Prérequis : migration 2026-12-26_electromenager.sql.

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-key", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const maintenant = () => new Date().toISOString();
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Jetons chiffrés au repos (AES-GCM), clé dérivée de la clé de service du projet.
let cleRepos: CryptoKey | null = null;
async function cleChiffrement(): Promise<CryptoKey> {
  if (cleRepos) return cleRepos;
  const base = await crypto.subtle.importKey("raw", enc.encode(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!), "HKDF", false, ["deriveKey"]);
  cleRepos = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode("tribu-electro-v1"), info: enc.encode("electro_secrets") }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  return cleRepos;
}
async function sceller(objet: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await cleChiffrement(), enc.encode(JSON.stringify(objet))));
  return `${b64(iv)}.${b64(ct)}`;
}
async function ouvrir(s: string) {
  const [iv, ct] = s.split(".");
  return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await cleChiffrement(), unb64(ct))));
}

// deno-lint-ignore no-explicit-any
type Tout = any;
type Marque = "electrolux" | "lg";
const COLONNES = "marque, nom, modele, commandes, statut, etat, etat_le";

async function secret(admin: Tout, foyerId: string, marque: Marque) {
  const { data, error } = await admin.from("electro_secrets").select("data").eq("foyer_id", foyerId).eq("marque", marque).maybeSingle();
  if (error) throw error;
  return data ? await ouvrir(data.data) : null;
}
async function garderSecret(admin: Tout, foyerId: string, marque: Marque, contenu: unknown) {
  const { error } = await admin.from("electro_secrets").upsert({ foyer_id: foyerId, marque, data: await sceller(contenu), updated_at: maintenant() });
  if (error) throw error;
}
async function enregistrer(admin: Tout, foyerId: string, marque: Marque, maj: Record<string, unknown>) {
  const { data, error } = await admin.from("electro_appareils").update({ ...maj, updated_at: maintenant() }).eq("foyer_id", foyerId).eq("marque", marque).select(COLONNES).single();
  if (error) throw error;
  return data;
}

// Le client de la marque et l'appareil relié.
async function liaison(admin: Tout, foyerId: string, ligne: Tout) {
  const marque = ligne.marque as Marque;
  const s = await secret(admin, foyerId, marque);
  if (!s) throw new ErreurElectro("Cet appareil n'est pas relié.", "absent");
  const client = marque === "lg" ? new ThinQ({ jetons: s.jetons, base: Deno.env.get("LG_URL") || LG }) : new Electrolux({
    jetons: s.jetons,
    base: Deno.env.get("ELECTROLUX_URL") || ELECTROLUX, // autre adresse : seulement pour les essais avec un faux service
    auRenouvellement: (jetons: unknown) => garderSecret(admin, foyerId, marque, { ...s, jetons }),
    relire: async () => (await secret(admin, foyerId, marque))?.jetons ?? null,
  });
  return { ligne, marque, client: client as Tout, appareil: { ...s.appareil, commandes: ligne.commandes } };
}

// Relit un appareil ; « silencieux » après une commande de Tribu : la personne sait déjà que l'appareil s'arrête.
async function actualiser(admin: Tout, foyerId: string, l: Tout, silencieux = false) {
  const etat = fusionner(l.marque, l.ligne.etat, await l.client.lire(l.appareil));
  const nouv = silencieux ? [] : nouveautes(l.marque, l.ligne.etat, etat);
  l.ligne = await enregistrer(admin, foyerId, l.marque, { etat, etat_le: maintenant() });
  if (nouv.length) await notifier(admin, foyerId, l.marque, nouv);
  return l.ligne;
}

// Dépose dans la file commune puis demande un envoi tout de suite.
// L'identifiant contient la tranche de 30 minutes : deux lectures simultanées ne préviennent qu'une fois.
async function notifier(admin: Tout, foyerId: string, marque: Marque, l: { cle: string; type: string; titre: string; corps: string }[]) {
  const tranche = Math.floor(Date.now() / 1800e3);
  const { error } = await admin.from("notif_file").upsert(l.map((n) => ({
    id: `electro:${foyerId}:${marque}:${n.cle}:${tranche}`, foyer_id: foyerId, type: n.type, titre: n.titre, corps: n.corps, url: "./#electromenager", expire_a: new Date(Date.now() + 3 * 3600e3).toISOString(),
  })), { onConflict: "id", ignoreDuplicates: true });
  if (error) { console.error("electro notif", error.message); return; }
  const cle = Deno.env.get("SUPABASE_ANON_KEY")!;
  await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/send-reminders`, { method: "POST", headers: { Authorization: `Bearer ${cle}`, apikey: cle, "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(20000) })
    .then((r) => r.body?.cancel()).catch(() => { /* l'envoi horaire prendra le relais */ });
}

async function expiree(admin: Tout, foyerId: string, marque: Marque, e: unknown) {
  if (!(e instanceof ErreurElectro) || e.type !== "auth") return;
  const { data } = await admin.from("electro_appareils").update({ statut: "reconnexion", updated_at: maintenant() }).eq("foyer_id", foyerId).eq("marque", marque).eq("statut", "ok").select("marque");
  if (data?.length) await notifier(admin, foyerId, marque, [{ cle: "auth", type: "electro_alerte", titre: `${MARQUES[marque].nom} : appareil à relier de nouveau`, corps: "Les alertes sont suspendues. Ouvre Plus › Électroménager." }]);
}

// Lit une ligne si son état est trop vieux ; un échec ne bloque pas l'autre appareil.
async function relire(admin: Tout, foyerId: string, ligne: Tout, delai: number) {
  if (ligne.statut !== "ok" || !perime(ligne.etat_le, delai)) return ligne;
  try { return await actualiser(admin, foyerId, await liaison(admin, foyerId, ligne)); } catch (e) {
    await expiree(admin, foyerId, ligne.marque, e);
    if (!(e instanceof ErreurElectro)) console.error("electro lire", ligne.marque, (e as Error)?.message ?? e);
    return { ...ligne, ...((e as ErreurElectro).type === "auth" ? { statut: "reconnexion" } : {}), erreur: e instanceof ErreurElectro ? e.message : "Lecture impossible pour le moment." };
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Méthode non autorisée" }, 405);
  let body: Tout = {};
  try { body = await req.json(); } catch { return json({ error: "Requête invalide" }, 400); }
  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  if (body?.action === "cron") {
    const { data: k } = await admin.from("config_app").select("value").eq("key", "electro_cron_key").maybeSingle();
    if (!k?.value || req.headers.get("x-cron-key") !== k.value) return json({ error: "Clé de tâche planifiée invalide" }, 401);
    const { data } = await admin.from("electro_appareils").select(`foyer_id, ${COLONNES}`).eq("statut", "ok");
    await Promise.all((data ?? []).map(({ foyer_id: f, ...ligne }: Tout) => relire(admin, f, ligne, DELAI_ETAT_S)));
    return json({ ok: true, lus: data?.length ?? 0 });
  }

  const asUser = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const { data: { user } } = await asUser.auth.getUser();
  if (!user) return json({ error: "Connexion requise" }, 401);
  const { data: compte } = await admin.from("foyer_comptes").select("foyer_id").eq("user_id", user.id).maybeSingle();
  const f = compte?.foyer_id;
  if (!f) return json({ error: "Aucun foyer" }, 403);

  const lignes = async () => {
    const { data, error } = await admin.from("electro_appareils").select(COLONNES).eq("foyer_id", f).order("marque");
    if (error) throw error;
    return data as Tout[];
  };
  if (body?.action === "lire") {
    try { return json({ ok: true, appareils: await Promise.all((await lignes()).map((l) => relire(admin, f, l, body.force ? 3 : DELAI_ETAT_S))) }); } catch (e) {
      console.error("electro lire", (e as Error)?.message ?? e);
      return json({ error: "Opération impossible pour le moment." }, 500);
    }
  }

  const marque = body?.marque as Marque;
  if (!Object.hasOwn(MARQUES, String(marque))) return json({ error: "Marque inconnue" }, 400);
  try {
    if (body.action === "lier") {
      const jeton = String(body.jeton ?? "").trim(), cle = String(body.cle ?? "").trim();
      if (!jeton || (marque === "electrolux" && !cle)) return json({ error: "Colle les codes demandés." }, 400);
      if (/[^\x21-\x7e]/.test(jeton + cle)) return json({ error: "Le code collé contient un espace ou un caractère inattendu : copie-le de nouveau." }, 400);
      let client: Tout;
      if (marque === "lg") client = new ThinQ({ jetons: { jeton, client: `thinq-open-${crypto.randomUUID()}` }, base: Deno.env.get("LG_URL") || LG });
      else client = new Electrolux({ jetons: { cle, renouvellement: jeton, acces: null, expire: 0 }, base: Deno.env.get("ELECTROLUX_URL") || ELECTROLUX });
      let appareil: Tout;
      try { appareil = await client.trouver(); } catch (e) {
        if ((e as ErreurElectro).type !== "auth") throw e;
        return json({ error: marque === "lg" ? "LG refuse ce jeton. Vérifie qu'il est copié en entier et que toutes les autorisations sont cochées." : "Electrolux refuse ces codes. Vérifie la clé d'API, et crée un nouveau jeton : chaque jeton de renouvellement ne sert qu'une fois.", type: "identifiants" }, 400);
      }
      if (!appareil) return json({ error: `Connexion réussie, mais aucun ${MARQUES[marque].appareil} sur ce compte ${MARQUES[marque].nom}.` }, 400);
      const { nom, modele, commandes, ...prive } = appareil;
      const { error } = await admin.from("electro_appareils").upsert({ foyer_id: f, marque, nom, modele, commandes, statut: "ok", etat: null, etat_le: null, lie_par: user.id, updated_at: maintenant() });
      if (error) throw error;
      await garderSecret(admin, f, marque, { jetons: client.jetons, appareil: prive });
      const ligne = (await lignes()).find((x) => x.marque === marque);
      return json({ ok: true, appareil: await relire(admin, f, ligne, 0) });
    }
    if (body.action === "delier") {
      for (const t of ["electro_secrets", "electro_appareils"]) { const { error } = await admin.from(t).delete().eq("foyer_id", f).eq("marque", marque); if (error) throw error; }
      return json({ ok: true });
    }
    if (body.action === "commande") {
      const nom = String(body.nom);
      if (nom !== "STOP" && !(nom === "START" && marque === "lg")) return json({ error: "Commande refusée." }, 400);
      const ligne = (await lignes()).find((x) => x.marque === marque);
      if (!ligne) return json({ error: "Cet appareil n'est pas relié." }, 404);
      const l = await liaison(admin, f, ligne);
      // État relu juste avant : il désigne la bonne cavité du four et évite de démarrer porte ouverte. Un arrêt part même si cette lecture échoue.
      try { await actualiser(admin, f, l); } catch (e) { if (nom === "START" || (e as ErreurElectro).type === "auth") throw e; }
      if (nom === "START") {
        if (l.ligne.etat.porte === "ouverte") return json({ error: "La porte du lave-vaisselle est ouverte." }, 409);
        if (l.ligne.etat.distance === false) return json({ error: "Le démarrage à distance n'est pas activé sur le lave-vaisselle." }, 409);
      }
      let incertain = false;
      try { await l.client.commander(l.appareil, nom, l.ligne.etat); } catch (e) {
        // Jamais renvoyée seule : elle a pu passer. On relit l'état pour le savoir.
        if ((e as ErreurElectro).type !== "incertain") throw e;
        incertain = true;
      }
      for (const ms of [2500, 4000]) {
        await pause(ms);
        try { await actualiser(admin, f, l, true); } catch { continue; }
        if (obtenu(nom, l.ligne.etat)) return json({ ok: true, confirme: true, appareil: l.ligne });
      }
      return json({ ok: true, confirme: false, incertain, appareil: l.ligne });
    }
    return json({ error: "Action inconnue" }, 400);
  } catch (e) {
    if (e instanceof ErreurElectro) {
      if (body.action !== "lier") await expiree(admin, f, marque, e);
      return json({ error: e.message, type: e.type }, e.type === "absent" ? 404 : 400);
    }
    console.error("electro", body.action, (e as Error)?.message ?? e);
    return json({ error: "Opération impossible pour le moment." }, 500);
  }
});
