-- Tribu : envoi des repas de la semaine vers la liste de courses (bouton « Envoyer vers les courses » de l'écran Repas).
-- Idempotente. Ajoute à courses_vidages (migration 2026-11-29_courses-vidage.sql) la copie des ingrédients des repas envoyés,
-- partagée entre les téléphones du foyer et remise à zéro à chaque vidage de la liste (bouton, ou dimanche à 18 h).
alter table public.courses_vidages add column if not exists envois jsonb not null default '[]'::jsonb;
