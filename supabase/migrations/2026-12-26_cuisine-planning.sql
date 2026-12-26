-- Tribu : planning des repas fait dans Tribu (inscrit aussi dans le planning Monsieur Cuisine) et recettes du catalogue
-- Monsieur Cuisine ajoutées à mc_catalogue. Idempotente : peut être rejouée sans risque. Aucune donnée existante n'est modifiée.
--
-- repas_prevus       : les repas choisis dans Tribu (jour, midi ou soir, portions) et leur état d'inscription dans Monsieur Cuisine.
-- mc_catalogue_file  : file de lecture des recettes du catalogue Monsieur Cuisine (fonction serveur seulement).
-- mc_catalogue_etat  : avancement de cette lecture (fonction serveur seulement).

-- 1. Planning du foyer --------------------------------------------------------------------------------------------
create table if not exists public.repas_prevus (
  id             uuid primary key default gen_random_uuid(),
  foyer_id       uuid not null default mon_foyer() references public.foyers(id) on delete cascade,
  date           date not null,
  moment         text not null check (moment in ('midi', 'soir')),
  portions       numeric not null default 4 check (portions > 0 and portions <= 50),
  recette_id     text references public.mc_catalogue(id) on delete set null,  -- recette du catalogue de Tribu
  recette_mc_id  bigint,                 -- numéro de la recette dans Monsieur Cuisine (connu après envoi pour les recettes de sites)
  titre          text not null,
  image          text,
  duree_min      integer,
  mc_planning_id text,                   -- entrée correspondante du planning Monsieur Cuisine
  etat           text not null default 'a_inscrire' check (etat in ('a_inscrire', 'inscrit', 'a_retirer', 'erreur')),
  erreur         text,
  essais         integer not null default 0,
  cree_par       uuid default auth.uid(),
  cree_le        timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists repas_prevus_date on public.repas_prevus (foyer_id, date);
create unique index if not exists repas_prevus_mc on public.repas_prevus (foyer_id, mc_planning_id) where mc_planning_id is not null;
alter table public.repas_prevus enable row level security;
drop policy if exists "foyer" on public.repas_prevus;
create policy "foyer" on public.repas_prevus for all to authenticated
  using (foyer_id = (select mon_foyer())) with check (foyer_id = (select mon_foyer()));
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'repas_prevus') then
    alter publication supabase_realtime add table public.repas_prevus;
  end if;
end $$;

-- Un seul passage à la fois par foyer (sinon deux téléphones inscriraient deux fois le même repas).
alter table public.mc_connexions add column if not exists planning_verrou timestamptz;

-- 2. Recettes du catalogue Monsieur Cuisine ------------------------------------------------------------------------
alter table public.mc_catalogue add column if not exists mc_id bigint;            -- numéro Monsieur Cuisine (recettes de ce catalogue seulement)
alter table public.mc_catalogue add column if not exists unite_portion text;      -- « portions », « morceaux »… (null : portions)
alter table public.mc_catalogue add column if not exists deduits boolean not null default false; -- ingrédients relus dans les étapes
create unique index if not exists mc_catalogue_mc_id on public.mc_catalogue (mc_id) where mc_id is not null;
create index if not exists mc_catalogue_source on public.mc_catalogue (source, score desc nulls last);

create table if not exists public.mc_catalogue_file (
  mc_id      bigint primary key,
  modifie_le text not null,              -- date de modification annoncée par la liste
  traite     text,                       -- date de modification de la version enregistrée
  essais     integer not null default 0,
  erreur     text,
  candidats  jsonb not null default '[]',-- [[identifiant d'ingrédient, nom possible], …] relevés dans les étapes
  updated_at timestamptz not null default now(),
  a_faire    boolean generated always as (traite is distinct from modifie_le and essais < 3) stored
);
create index if not exists mc_catalogue_file_a_faire on public.mc_catalogue_file (mc_id desc) where a_faire;
alter table public.mc_catalogue_file enable row level security;

create table if not exists public.mc_catalogue_etat (
  id         integer primary key default 1 check (id = 1),
  page       integer not null default 0, -- dernière page de la liste lue (0 : liste terminée ou pas commencée)
  pages      integer,
  liste_le   timestamptz,                -- dernière lecture complète de la liste
  nommes_le  timestamptz,                -- dernier passage de mc_catalogue_nommer()
  verrou_le  timestamptz,
  erreur     text,
  updated_at timestamptz not null default now()
);
alter table public.mc_catalogue_etat enable row level security;
insert into public.mc_catalogue_etat (id) values (1) on conflict (id) do nothing;

-- Monsieur Cuisine ne donne souvent que le numéro d'un ingrédient, sans son nom. Le même numéro revient dans beaucoup de
-- recettes : le nom relevé le plus souvent dans les étapes est retenu. ingredients = [[nom, quantité, unité, numéro], …].
create or replace function public.mc_catalogue_nommer() returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  with votes as (
    select c->>0 as sid, lower(c->>1) as nom, sum(1.0 / greatest(1, (c->>2)::numeric)) as poids
    from mc_catalogue_file f, jsonb_array_elements(f.candidats) c
    group by 1, 2
  ), noms as (
    select distinct on (sid) sid, nom from votes order by sid, poids desc, length(nom), nom
  ), neufs as (
    select r.id, jsonb_agg(case when i->>3 is not null and d.nom is not null then jsonb_set(i, '{0}', to_jsonb(d.nom)) else i end order by o) as ing
    from mc_catalogue r, jsonb_array_elements(r.ingredients) with ordinality x(i, o) left join noms d on d.sid = i->>3
    where r.mc_id is not null and not r.deduits
    group by r.id
  )
  update mc_catalogue r set ingredients = neufs.ing from neufs where neufs.id = r.id and r.ingredients is distinct from neufs.ing;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.mc_catalogue_nommer() from public, anon, authenticated;
grant execute on function public.mc_catalogue_nommer() to service_role;

-- Lecture du catalogue en arrière-plan : toutes les 2 minutes tant qu'il reste des recettes à lire, puis une fois par semaine.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'monsieur-cuisine-catalogue';
    perform cron.schedule('monsieur-cuisine-catalogue', '*/2 * * * *', $cron$
      select net.http_post(
        url := 'https://svugddkrptqpjmywhorb.supabase.co/functions/v1/monsieur-cuisine',
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InN2dWdkZGtycHRxcGpteXdob3JiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTI5MjU5NDgsImV4cCI6MjEwODUwMTk0OH0.63RETgf7rbVMquGV-7ooY3qn-Qf31uVCA3ZBfqBvFcI', 'x-cron-key', (select value from public.config_app where key = 'mc_cron_key')),
        timeout_milliseconds := 100000,
        body := '{"action":"cron-catalogue"}'::jsonb)
      where exists (select 1 from public.mc_catalogue_file where a_faire)
         or exists (select 1 from public.mc_catalogue_etat e where e.liste_le is null or e.page > 0 or e.liste_le < now() - interval '7 days'
              or e.nommes_le is null or e.nommes_le < e.updated_at)
    $cron$);
  end if;
end $$;
