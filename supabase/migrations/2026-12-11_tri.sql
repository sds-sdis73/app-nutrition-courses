-- Tri de Tribu (décembre 2026) : suppression DÉFINITIVE des données des blocs retirés de l'appli.
-- Messages, photos et gazette, agendas reliés, carnet de la famille, widget, suivi nutritionnel (journal, eau,
-- activités, bilans, pesées), compagnon, scan, recettes maison, planning et liste Miam, batch.
--
-- ORDRE À RESPECTER
--   1. Déployer d'abord la nouvelle version de l'appli ET les fonctions send-reminders et supprimer-compte
--      (sinon l'ancienne version et l'ancienne fonction liraient des tables disparues).
--   2. Coller ce fichier dans Supabase › SQL Editor, puis « Run ».
--   3. Dans Storage : vider puis supprimer les buckets « famille » et « photos-recettes » (Supabase refuse
--      l'effacement des fichiers en SQL ; le tableau de bord le fait proprement).
--   4. Dans Edge Functions : supprimer agenda-ics, agenda-synchro, messages-notifier et import-recipe.
--
-- Tout se fait dans une transaction : si une étape échoue (dépendance imprévue), RIEN n'est supprimé.
-- Rien n'est sauvegardé avant : décision d'Antoine (« supprimer tout de suite »).
-- Gardé : courses_ajouts, liens_produits, placards, reglages, foyer_*, mensurations, forme_*, evenements,
-- agenda_couleurs, taches, listes, liste_elements, envies*, notif_*, push_abonnements, rappels_envoyes,
-- config_app, compte_preferences, mc_*, courses_modifs, courses_vidages, energie_*.

begin;

-- 1) Tâche planifiée de la synchronisation des agendas reliés (absente : rien à faire).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'agenda-synchro';
  end if;
end $$;

-- 2) Tables. Un seul DROP par bloc : Postgres gère l'ordre entre tables d'un même bloc.
--    Pas de CASCADE : si une table gardée dépendait encore d'une de celles-ci, la transaction s'arrête.
drop table if exists public.messages_reactions, public.messages_lus, public.messages_famille;
drop table if exists public.photos_gazettes, public.photos_famille, public.photos_albums;
drop table if exists public.agenda_caldav_liens, public.agenda_caldav_secrets, public.agenda_caldav, public.agenda_abonnements, public.agenda_export;
drop table if exists public.carnet_rdv, public.carnet_vaccins, public.carnet_echeances, public.carnet_depenses, public.carnet_abonnements,
  public.carnet_categories, public.carnet_contacts;
drop table if exists public.resume_jour, public.pesees, public.journal, public.hydratation, public.activites, public.bilans;
drop table if exists public.gains, public.compagnons;
drop table if exists public.historique_scans, public.aliments_favoris, public.produits_perso;
drop table if exists public.planning_repas, public.restes, public.courses_coches, public.recettes;

-- 3) Fonction SQL du compagnon (toutes ses signatures).
do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p where p.proname = 'gagner' and p.pronamespace = 'public'::regnamespace loop
    execute format('drop function %s', f);
  end loop;
end $$;

commit;

-- 4) Règles d'accès aux fichiers du bucket « famille » (photos et messages), hors transaction :
--    une erreur ici (droits sur storage.objects) est sans conséquence, les données sont déjà supprimées.
drop policy if exists "famille_lecture" on storage.objects;
drop policy if exists "famille_ajout" on storage.objects;
drop policy if exists "famille_modif" on storage.objects;
drop policy if exists "famille_suppr" on storage.objects;

-- 5) Vérification (lecture seule) : doit renvoyer 0 ligne.
select table_name from information_schema.tables
where table_schema = 'public' and table_name in (
  'messages_famille', 'messages_lus', 'messages_reactions', 'photos_albums', 'photos_famille', 'photos_gazettes',
  'agenda_abonnements', 'agenda_caldav', 'agenda_caldav_liens', 'agenda_caldav_secrets', 'agenda_export',
  'carnet_rdv', 'carnet_vaccins', 'carnet_echeances', 'carnet_categories', 'carnet_depenses', 'carnet_abonnements', 'carnet_contacts',
  'journal', 'hydratation', 'activites', 'bilans', 'pesees', 'resume_jour', 'compagnons', 'gains',
  'historique_scans', 'aliments_favoris', 'produits_perso', 'recettes', 'planning_repas', 'restes', 'courses_coches');
