-- Tribu : module « Recettes » (onglet Cuisine) — catalogue de recettes converties pour Monsieur Cuisine Smart,
-- et liste d'envoi commune au foyer. L'envoi vers le compte Monsieur Cuisine passe par la fonction serveur
-- « monsieur-cuisine » (action « envoyer »), avec la liaison Lidl déjà en place : aucun favori, aucune clé en plus.
-- Idempotente : peut être rejouée sans risque. Aucune donnée existante n'est modifiée.
--
-- ATTENTION : la table mc_recettes existe déjà (copie des recettes du compte Monsieur Cuisine, par foyer).
-- Le catalogue s'appelle donc mc_catalogue. Ne pas exécuter le schema.sql de l'archive d'origine.
--
-- mc_catalogue_acces : les foyers autorisés à voir le catalogue (usage personnel : il n'est pas ouvert à tous les comptes).
-- mc_catalogue       : les recettes relues (chargées par tools/importer-recettes-mc.py, jamais par l'appli).
-- mc_envois          : la liste d'envoi du foyer et l'état de chaque envoi.

-- 1. Foyers autorisés --------------------------------------------------------------------------------------------
create table if not exists public.mc_catalogue_acces (
  foyer_id uuid primary key references public.foyers(id) on delete cascade,
  ajoute_le timestamptz not null default now()
);
alter table public.mc_catalogue_acces enable row level security;
drop policy if exists "foyer_lecture" on public.mc_catalogue_acces;
create policy "foyer_lecture" on public.mc_catalogue_acces for select to authenticated using (foyer_id = (select mon_foyer()));
-- Aucune règle d'écriture : un foyer n'est ajouté que depuis l'éditeur SQL.

-- Le foyer de l'appelant a-t-il accès au catalogue ?
create or replace function public.mc_catalogue_ouvert() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from mc_catalogue_acces a where a.foyer_id = mon_foyer());
$$;
revoke all on function public.mc_catalogue_ouvert() from public, anon;
grant execute on function public.mc_catalogue_ouvert() to authenticated;

-- Accès donné aux foyers dont Monsieur Cuisine est relié aujourd'hui (le vôtre). Pour un autre foyer, à la main :
--   insert into public.mc_catalogue_acces (foyer_id) values ('<identifiant du foyer>') on conflict do nothing;
insert into public.mc_catalogue_acces (foyer_id)
  select foyer_id from public.mc_connexions where statut in ('ok', 'erreur')
  on conflict (foyer_id) do nothing;

-- 2. Catalogue ---------------------------------------------------------------------------------------------------
create table if not exists public.mc_catalogue (
  id          text primary key,
  titre       text not null,
  source      text not null,
  url         text not null,
  image       text,
  note        numeric,
  avis        integer default 0,
  score       numeric,                -- note pondérée (tri par défaut)
  portions    integer,
  prep_min    integer,
  total_min   integer,
  categories  integer[] default '{}', -- identifiants de catégories Monsieur Cuisine
  bebe        boolean default false,
  age_min     integer,                -- en mois, recettes bébé
  age_max     integer,
  ingredients jsonb not null,         -- [[nom, quantité, unité], …]
  etapes      jsonb not null          -- [[titre, consigne, réglage du robot ou null], …]
);
-- Titre simplifié pour la recherche (minuscules, sans accents) : « gateau » trouve « Gâteau ».
alter table public.mc_catalogue add column if not exists recherche text generated always as (
  lower(translate(replace(replace(replace(titre, 'œ', 'oe'), 'Œ', 'oe'), 'æ', 'ae'),
    'àâäáãéèêëíìîïóòôöõúùûüçñÀÂÄÁÃÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÇÑ’',
    'aaaaaeeeeiiiiooooouuuucnAAAAAEEEEIIIIOOOOOUUUUCN'''))) stored;
create index if not exists mc_catalogue_score on public.mc_catalogue (score desc nulls last);
create index if not exists mc_catalogue_bebe on public.mc_catalogue (bebe);
alter table public.mc_catalogue enable row level security;
drop policy if exists "foyers_autorises" on public.mc_catalogue;
create policy "foyers_autorises" on public.mc_catalogue for select to authenticated using ((select mc_catalogue_ouvert()));

-- 3. Liste d'envoi du foyer -------------------------------------------------------------------------------------
create table if not exists public.mc_envois (
  foyer_id    uuid not null default mon_foyer() references public.foyers(id) on delete cascade,
  recette_id  text not null references public.mc_catalogue(id) on delete cascade,
  statut      text not null default 'a_envoyer' check (statut in ('a_envoyer', 'envoi', 'envoyee', 'erreur')),
  mc_id       bigint,                 -- identifiant de la recette créée dans le compte Monsieur Cuisine
  erreur      text,
  ajoutee_par uuid default auth.uid(),
  ajoutee_le  timestamptz not null default now(),
  envoyee_le  timestamptz,
  updated_at  timestamptz not null default now(),
  primary key (foyer_id, recette_id)
);
alter table public.mc_envois enable row level security;
drop policy if exists "foyer" on public.mc_envois;
create policy "foyer" on public.mc_envois for all to authenticated
  using (foyer_id = (select mon_foyer()) and (select mc_catalogue_ouvert()))
  with check (foyer_id = (select mon_foyer()) and (select mc_catalogue_ouvert()));
