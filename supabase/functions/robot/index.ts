import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import {
  bilanSemaine, cartographier, CLES_ETAT, CLES_REGLAGES, COMMANDES, DELAI_CARTE_S, DELAI_ETAT_S, ErreurRobot, heureBilan, MODELES, NUAGE, Nuage,
  commander, ecritureCalme, ecritureInterdits, ecritureNom, ecritureReglage, enTache, lancer, lireEtat, lireProgrammesRobot,
  lireReglages, lireUsure, modificationCarte, modifierCarte, nouveautes, perime, piloter, programmeDu,
  suiviDelai, suiviDepart, suiviEtat, suiviFin, suiviOublier, suiviPieces, validerNettoyage,
} from "./regles.js";

// Module « Robot » : le robot Dreame du foyer, piloté par le nuage Dreamehome (accès non officiel, voir regles.js).
//   { action: "lier", email, mdp }         → se connecte une fois à Dreamehome ; le mot de passe n'est JAMAIS gardé ni journalisé ;
//   { action: "choisir", did }             → si le compte a plusieurs robots, celui à piloter ;
//   { action: "lire", force? }             → état (8 s de cache partagé par le foyer) ;
//   { action: "reglages" }                 → réglages, usure des pièces, programmes gardés dans le robot ;
//   { action: "regler", cle, valeur } · { action: "calme", actif, debut, fin } ;
//   { action: "carte", force? }            → carte, pièces, position ; { action: "etages" } · { action: "etage", id } ;
//   { action: "lancer", nettoyage }        → pièces (un mode par pièce), zones ou tout le logement ;
//   { action: "commande", nom, arg? }      → pause, reprendre, arrêter, base… ;
//   { action: "interdits", … } · { action: "nommer", id, nom } · { action: "historique" } ;
//   { action: "couper", id, trait } · { action: "reunir", ids } · { action: "ordre", ids } · { action: "supprimerCarte", id } ;
//   { action: "cartographier" } · { action: "carteNouvelle", garder } → refaire la carte, puis la garder ou la jeter ;
//   { action: "delai", id, jours }         → au bout de combien de jours une pièce est signalée en retard ;
//   { action: "manuel", sens }             → un petit déplacement (début, avant, arrière, gauche, droite, stop) ;
//   { action: "delier" }                   → oublie le compte et efface les données du foyer ;
//   { action: "cron" }                     → toutes les 5 min (pg_cron, en-tête x-cron-key) : programmes dus et alertes.
// Tous les membres du foyer ont les mêmes droits. Les jetons restent chiffrés dans robot_secrets, table sans règle d'accès.
// Prérequis : migration 2026-12-26_robot.sql.

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-key", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const maintenant = () => new Date().toISOString();

// Jetons chiffrés au repos (AES-GCM), clé dérivée de la clé de service du projet.
let cleRepos: CryptoKey | null = null;
async function cleChiffrement(): Promise<CryptoKey> {
  if (cleRepos) return cleRepos;
  const base = await crypto.subtle.importKey("raw", enc.encode(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!), "HKDF", false, ["deriveKey"]);
  cleRepos = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode("tribu-robot-v1"), info: enc.encode("robot_secrets") }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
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
const COLONNES = "nom, modele, version, statut, appareils, etat, etat_le, details, details_le, carte_le, suivi, updated_at";

async function enregistrer(admin: Tout, foyerId: string, maj: Record<string, unknown>) {
  const { data, error } = await admin.from("robot_connexions").update({ ...maj, updated_at: maintenant() }).eq("foyer_id", foyerId).select(COLONNES).single();
  if (error) throw error;
  return data;
}

// Ouvre la liaison du foyer : la ligne robot_connexions, le robot et le client du nuage.
async function liaison(admin: Tout, foyerId: string) {
  const [{ data: cx }, { data: sec }] = await Promise.all([
    admin.from("robot_connexions").select(`${COLONNES}, did, robot`).eq("foyer_id", foyerId).maybeSingle(),
    admin.from("robot_secrets").select("data").eq("foyer_id", foyerId).maybeSingle(),
  ]);
  if (!cx || !sec) throw new ErreurRobot("Le robot n'est pas encore relié.", "absent");
  if (cx.statut === "reconnexion") throw new ErreurRobot("La liaison avec Dreamehome a expiré : reconnecte le compte dans Tribu.", "auth");
  const nuage = new Nuage({
    base: Deno.env.get("DREAME_URL") || NUAGE, // autre adresse : seulement pour les essais avec un faux nuage
    jetons: await ouvrir(sec.data),
    auRenouvellement: async (j: unknown) => { await admin.from("robot_secrets").update({ data: await sceller(j), updated_at: maintenant() }).eq("foyer_id", foyerId); },
    relire: async () => { const { data } = await admin.from("robot_secrets").select("data").eq("foyer_id", foyerId).maybeSingle(); return data ? await ouvrir(data.data) : null; },
  });
  return { cx, robot: cx.robot as Tout, nuage };
}

// Relit l'état et dépose les notifications (nouvelle erreur, bac à vider, ménage terminé).
// « direct » interroge le robot lui-même ; sinon, les dernières valeurs gardées par le nuage, que le robot met à jour seul.
async function actualiser(admin: Tout, foyerId: string, l: Tout, direct = false) {
  let p = await l.nuage.cache(l.robot, CLES_ETAT);
  if (direct || p["2.1"] == null) {
    try { p = { ...p, ...await l.nuage.lire(l.robot, CLES_ETAT) }; } catch (e) { if ((e as ErreurRobot).type === "auth") throw e; }
  }
  if (p["2.1"] == null) throw new ErreurRobot("Le robot ne répond pas : vérifie qu'il est allumé et connecté au Wi-Fi.", "reseau");
  const etat = lireEtat(p);
  const nouv = nouveautes(l.cx.etat, etat);
  const suivi = await suivre(l, etat);
  const cx = await enregistrer(admin, foyerId, { etat, etat_le: maintenant(), ...(suivi !== l.cx.suivi ? { suivi } : {}) });
  if (nouv.length) await notifier(admin, foyerId, nouv);
  return cx;
}

// Suivi par pièce : ce que le robot nettoie, puis le résultat lu dans son historique. Un échec ici ne gêne pas la lecture de l'état.
async function suivre(l: Tout, etat: Tout) {
  const { suivi, besoin } = suiviEtat(l.cx.suivi, etat);
  try {
    if (besoin === "pieces") { const c = await l.nuage.carte(l.robot); return c ? suiviPieces(suivi, c, etat.global) : suivi; }
    if (besoin === "historique") return suiviFin(suivi, await l.nuage.historique(l.robot));
  } catch (e) { if ((e as ErreurRobot).type === "auth") throw e; }
  return suivi;
}
// Lance un nettoyage et note ce qui est en cours.
async function demarrer(admin: Tout, foyerId: string, l: Tout, demande: Tout) {
  const n = validerNettoyage(demande);
  const carte = (await carteGardee(admin, foyerId))?.carte;
  const r = await lancer(l.nuage, l.robot, n, { carteConnue: carte });
  l.cx.suivi = suiviDepart(l.cx.suivi, n, carte);
  await enregistrer(admin, foyerId, { suivi: l.cx.suivi });
  return r;
}

// Dépose dans la file commune puis demande un envoi tout de suite (sinon l'alerte attendrait le prochain passage horaire).
// L'identifiant contient la tranche de 30 minutes : deux lectures simultanées ne préviennent qu'une fois.
async function notifier(admin: Tout, foyerId: string, l: { cle: string; type: string; titre: string; corps: string }[]) {
  const tranche = Math.floor(Date.now() / 1800e3);
  const { error } = await admin.from("notif_file").upsert(l.map((n) => ({
    id: `robot:${foyerId}:${n.cle}:${tranche}`, foyer_id: foyerId, type: n.type, titre: n.titre, corps: n.corps, url: "./#robot", expire_a: new Date(Date.now() + 12 * 3600e3).toISOString(),
  })), { onConflict: "id", ignoreDuplicates: true });
  if (error) { console.error("robot notif", error.message); return; }
  const cle = Deno.env.get("SUPABASE_ANON_KEY")!;
  await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/send-reminders`, { method: "POST", headers: { Authorization: `Bearer ${cle}`, apikey: cle, "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(20000) })
    .then((r) => r.body?.cancel()).catch(() => { /* l'envoi horaire prendra le relais */ });
}

async function details(admin: Tout, foyerId: string, l: Tout) {
  let p = await l.nuage.cache(l.robot, CLES_REGLAGES);
  try { p = { ...p, ...await l.nuage.lire(l.robot, CLES_REGLAGES) }; } catch (e) { if ((e as ErreurRobot).type === "auth") throw e; }
  const d = { ...lireReglages(p), usure: lireUsure(p), programmes: lireProgrammesRobot(p["8.2"]) };
  return { p, cx: await enregistrer(admin, foyerId, { details: d, details_le: maintenant() }) };
}

async function rafraichirCarte(admin: Tout, foyerId: string, l: Tout) {
  const carte = await l.nuage.carte(l.robot);
  if (!carte) throw new ErreurRobot("La carte du robot n'est pas disponible pour le moment.", "reseau");
  await enregistrer(admin, foyerId, { carte, carte_le: maintenant() });
  return carte;
}
const carteGardee = async (admin: Tout, foyerId: string) => (await admin.from("robot_connexions").select("carte, carte_le").eq("foyer_id", foyerId).maybeSingle()).data;

async function toutEffacer(admin: Tout, foyerId: string) {
  for (const t of ["robot_secrets", "robot_connexions"]) { const { error } = await admin.from(t).delete().eq("foyer_id", foyerId); if (error) throw error; }
}

const messageDe = (e: unknown) => (e instanceof ErreurRobot ? e.message : "Opération impossible pour le moment.");
async function expiree(admin: Tout, foyerId: string, e: unknown) {
  if (!(e instanceof ErreurRobot) || e.type !== "auth") return;
  const { data } = await admin.from("robot_connexions").update({ statut: "reconnexion", updated_at: maintenant() }).eq("foyer_id", foyerId).eq("statut", "ok").select("foyer_id");
  if (data?.length) await notifier(admin, foyerId, [{ cle: "auth", type: "robot_alerte", titre: "Robot : compte à reconnecter", corps: "Les programmes sont suspendus. Ouvre Plus › Électroménager › Robot." }]);
}

// Pièce coupée ou réunie : son numéro ne désigne plus la même surface. Les programmes horaires qui l'utilisent sont mis en pause.
async function suspendre(admin: Tout, foyerId: string, ids: number[]) {
  const { data } = await admin.from("robot_programmes").select("id, nom, nettoyage").eq("foyer_id", foyerId).eq("actif", true);
  const l = (data ?? []).filter((p: Tout) => p.nettoyage?.type === "pieces" && p.nettoyage.pieces.some((x: Tout) => ids.includes(x.id)));
  if (l.length) {
    const { error } = await admin.from("robot_programmes").update({ actif: false }).in("id", l.map((p: Tout) => p.id));
    if (error) throw error;
  }
  return l.map((p: Tout) => p.nom);
}

// Toutes les 5 minutes : programmes dus, puis surveillance de l'état pour les alertes.
async function tache(admin: Tout) {
  const { data: liees } = await admin.from("robot_connexions").select("foyer_id").eq("statut", "ok");
  const { data: progs } = await admin.from("robot_programmes").select("*").eq("actif", true);
  let lances = 0;
  for (const { foyer_id: f } of liees ?? []) {
    let l: Tout;
    try { l = await liaison(admin, f); } catch (e) { await expiree(admin, f, e); continue; }
    for (const pr of (progs ?? []).filter((x: Tout) => x.foyer_id === f && programmeDu(x))) {
      // Réservation : si deux passages se croisent, un seul obtient la ligne.
      const avant = new Date(Date.now() - 20 * 60e3).toISOString();
      const { data: pris } = await admin.from("robot_programmes").update({ dernier_le: maintenant() }).eq("id", pr.id).or(`dernier_le.is.null,dernier_le.lt.${avant}`).select("id");
      if (!pris?.length) continue;
      let resultat = "Lancé", ok = true;
      try {
        const r = await demarrer(admin, f, l, pr.nettoyage);
        if (!r.confirme) resultat = "Envoyé, sans confirmation du robot";
        lances++;
      } catch (e) { ok = false; resultat = messageDe(e); await expiree(admin, f, e); }
      await admin.from("robot_programmes").update({ dernier_resultat: resultat }).eq("id", pr.id);
      if (!ok || resultat !== "Lancé") await notifier(admin, f, [{ cle: `prog${pr.id}`, type: "robot_alerte", titre: `Robot : « ${pr.nom} »${ok ? "" : " n'a pas démarré"}`, corps: resultat }]);
    }
    try {
      const cx = await actualiser(admin, f, l);
      const bilan = heureBilan() && bilanSemaine(cx.suivi, (await carteGardee(admin, f))?.carte);
      if (bilan) await notifier(admin, f, [bilan]);
    } catch (e) { await expiree(admin, f, e); }
  }
  return lances;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Méthode non autorisée" }, 405);
  // deno-lint-ignore no-explicit-any
  let body: Record<string, any> = {};
  try { body = await req.json(); } catch { return json({ error: "Requête invalide" }, 400); }
  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  if (body.action === "cron") {
    const { data: k } = await admin.from("config_app").select("value").eq("key", "robot_cron_key").maybeSingle();
    if (!k?.value || req.headers.get("x-cron-key") !== k.value) return json({ error: "Clé de tâche planifiée invalide" }, 401);
    try { return json({ ok: true, lances: await tache(admin) }); } catch (e) { console.error("robot cron", e); return json({ error: "Échec" }, 500); }
  }

  const asUser = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const { data: { user } } = await asUser.auth.getUser();
  if (!user) return json({ error: "Connexion requise" }, 401);
  const { data: compte } = await admin.from("foyer_comptes").select("foyer_id").eq("user_id", user.id).maybeSingle();
  const f = compte?.foyer_id;
  if (!f) return json({ error: "Aucun foyer" }, 403);

  try {
    if (body.action === "lier") {
      const email = String(body.email ?? "").trim(), mdp = String(body.mdp ?? "");
      if (!/^\S+@\S+\.\S+$/.test(email) || !mdp) return json({ error: "Saisis l'e-mail et le mot de passe de ton compte Dreamehome." }, 400);
      const nuage = new Nuage({ base: Deno.env.get("DREAME_URL") || NUAGE });
      const jetons = await nuage.connexion(email, mdp);
      const robots = (await nuage.appareils()).filter((a) => /^dreame\.vacuum\./.test(a.modele));
      if (!robots.length) return json({ error: "Connexion réussie, mais aucun robot aspirateur sur ce compte. Est-ce bien le compte qui pilote le robot ?" }, 400);
      const choix = robots.find((a) => MODELES.includes(a.modele)) ?? robots[0];
      const { error: e1 } = await admin.from("robot_connexions").upsert({
        foyer_id: f, did: choix.did, robot: choix, nom: choix.nom, modele: choix.modele, version: choix.version, statut: "ok", lie_par: user.id,
        appareils: robots.map((a) => ({ did: a.did, nom: a.nom, modele: a.modele })), etat: null, etat_le: null, details: null, details_le: null, carte: null, carte_le: null, updated_at: maintenant(),
      });
      if (e1) throw e1;
      const { error: e2 } = await admin.from("robot_secrets").upsert({ foyer_id: f, data: await sceller(jetons), updated_at: maintenant() });
      if (e2) throw e2;
      const l = await liaison(admin, f);
      let cx = l.cx;
      try { cx = await actualiser(admin, f, l, true); } catch { /* robot éteint : la liaison est faite, l'état viendra */ }
      const { did: _d, robot: _r, ...visible } = cx;
      return json({ ok: true, cx: visible, connu: MODELES.includes(choix.modele) });
    }
    if (body.action === "delier") { await toutEffacer(admin, f); return json({ ok: true }); }

    const l = await liaison(admin, f);
    const { nuage, robot } = l;
    const visible = () => { const { did: _d, robot: _r, ...v } = l.cx; return v; };

    switch (body.action) {
      case "choisir": {
        const a = (await nuage.appareils()).find((x) => x.did === String(body.did) && /^dreame\.vacuum\./.test(x.modele));
        if (!a) return json({ error: "Robot introuvable sur ce compte." }, 404);
        return json({ ok: true, cx: await enregistrer(admin, f, { did: a.did, robot: a, nom: a.nom, modele: a.modele, version: a.version, etat: null, etat_le: null, details: null, details_le: null, carte: null, carte_le: null, suivi: null }) });
      }
      case "lire":
        if (!perime(l.cx.etat_le, body.force ? 2 : DELAI_ETAT_S)) return json({ ok: true, cx: visible() });
        return json({ ok: true, cx: await actualiser(admin, f, l, !!body.force) });
      case "reglages": return json({ ok: true, cx: (await details(admin, f, l)).cx });
      case "regler":
      case "calme": {
        const p = await nuage.lire(robot, ["4.50", "5.1", "5.2", "5.3", "5.4", "4.7", "4.17", "4.11", "4.12", "4.23", "4.27", "15.1"]);
        await nuage.ecrire(robot, body.action === "calme" ? ecritureCalme(body as Tout, p) : ecritureReglage(String(body.cle), body.valeur, p));
        return json({ ok: true, cx: (await details(admin, f, l)).cx });
      }
      case "carte": {
        const g = await carteGardee(admin, f);
        if (g?.carte && !perime(g.carte_le, body.force ? 5 : DELAI_CARTE_S)) return json({ ok: true, carte: g.carte, carte_le: g.carte_le });
        try { return json({ ok: true, carte: await rafraichirCarte(admin, f, l), carte_le: maintenant() }); } catch (e) {
          if (!g?.carte || (e as ErreurRobot).type === "auth") throw e;
          return json({ ok: true, carte: g.carte, carte_le: g.carte_le, ancienne: true });
        }
      }
      case "etages": return json({ ok: true, etages: (await nuage.cartes(robot)).map((c: Tout) => ({ id: c.id, nom: c.nom, courante: c.courante, pieces: c.pieces.length })) });
      case "lancer": {
        const r = await demarrer(admin, f, l, body.nettoyage);
        return json({ ok: true, ...r });
      }
      case "commande": {
        const nom = String(body.nom);
        if (!Object.hasOwn(COMMANDES, nom) && !["usure", "effacer", "programmeRobot"].includes(nom)) return json({ error: "Commande inconnue" }, 400);
        const r = await commander(nuage, robot, nom, body.arg);
        if (nom === "usure" || nom === "programmeRobot") return json({ ok: true, ...r, cx: (await details(admin, f, l)).cx });
        return json({ ok: true, ...r });
      }
      case "delai": {
        const c = (await carteGardee(admin, f))?.carte;
        if (!c) return json({ error: "La carte du robot n'a pas encore été lue." }, 409);
        return json({ ok: true, cx: await enregistrer(admin, f, { suivi: suiviDelai(l.cx.suivi, c, body.id, body.jours) }) });
      }
      case "cartographier": return json({ ok: true, ...await cartographier(nuage, robot) });
      case "manuel": await piloter(nuage, robot, String(body.sens)); return json({ ok: true });
      case "etage":
      case "couper":
      case "reunir":
      case "ordre":
      case "supprimerCarte":
      case "carteNouvelle":
      case "interdits":
      case "nommer": {
        if (enTache(await nuage.lire(robot, ["4.7", "4.17"]))) return json({ error: "La carte ne se modifie pas pendant un nettoyage." }, 409);
        let suspendus: string[] = [], suivi = l.cx.suivi;
        if (["couper", "reunir", "ordre"].includes(body.action)) {
          const c = await rafraichirCarte(admin, f, l);
          const m = modificationCarte(body.action, body, c);
          // Mise en pause d'abord : si le robot répond trop tard, aucun programme ne part sur la mauvaise pièce.
          if (m.touchees) suspendus = await suspendre(admin, f, m.touchees);
          await modifierCarte(nuage, robot, m);
          if (m.touchees) suivi = suiviOublier(suivi, c.id, m.touchees);
        } else if (body.action === "carteNouvelle") {
          const c = await rafraichirCarte(admin, f, l);
          if (!c.nouvelle) return json({ error: "Le robot n'attend plus de réponse sur sa carte." }, 409);
          const plusieurs = Number((await nuage.lire(robot, ["6.7"]))["6.7"]) === 1;
          const ancienne = plusieurs && body.garder ? (await nuage.cartes(robot)).find((x: Tout) => x.courante) : null;
          await nuage.majCarte(robot, !body.garder ? { cw: 0 } : plusieurs ? { cw: 1, ...(ancienne ? { mapid: ancienne.id } : {}) } : { cw: 5 });
          if (body.garder) suivi = suiviOublier(suivi, ancienne?.id ?? c.id);
        } else if (body.action === "supprimerCarte") {
          const cartes = await nuage.cartes(robot);
          const c = cartes.find((x: Tout) => x.id === Number(body.id));
          if (!c) return json({ error: "Carte introuvable." }, 404);
          if (c.courante && cartes.length > 1) return json({ error: "Change d'abord d'étage : c'est la carte utilisée." }, 409);
          await nuage.majCarte(robot, { cm: {}, mapid: c.id });
          const cx = await enregistrer(admin, f, { suivi: suiviOublier(suivi, c.id), ...(c.courante ? { carte: null, carte_le: null } : {}) });
          return json({ ok: true, cx, videe: !!c.courante });
        } else if (body.action === "etage") {
          const c = (await nuage.cartes(robot)).find((x: Tout) => x.id === Number(body.id));
          if (!c) return json({ error: "Carte introuvable." }, 404);
          await nuage.majCarte(robot, { sm: {}, mapid: c.id });
        } else if (body.action === "interdits") await nuage.majCarte(robot, ecritureInterdits(body as Tout));
        else await nuage.majCarte(robot, ecritureNom(await rafraichirCarte(admin, f, l), body.id, body.nom));
        await new Promise((r) => setTimeout(r, 2500)); // le robot met un instant à redéposer sa carte
        const cx = suivi !== l.cx.suivi ? { cx: await enregistrer(admin, f, { suivi }) } : {};
        return json({ ok: true, ...cx, carte: await rafraichirCarte(admin, f, l), carte_le: maintenant(), suspendus });
      }
      case "historique": return json({ ok: true, historique: await nuage.historique(robot) });
    }
    return json({ error: "Action inconnue" }, 400);
  } catch (e) {
    if (e instanceof ErreurRobot) {
      await expiree(admin, f, e);
      return json({ error: e.message, type: e.type }, e.type === "absent" ? 404 : 400);
    }
    console.error("robot", body.action, (e as Error)?.message ?? e);
    return json({ error: "Opération impossible pour le moment." }, 500);
  }
});
