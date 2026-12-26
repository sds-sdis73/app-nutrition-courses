-- Tribu : module « Robot » (robot aspirateur Dreame du foyer, piloté par le nuage Dreamehome).
-- Idempotente : peut être rejouée sans risque. Aucune donnée existante n'est modifiée.
--
-- robot_connexions : le robot relié, son dernier état et sa carte, mis en cache par la fonction robot ; lisible par le foyer.
-- robot_secrets    : jetons Dreamehome chiffrés par la fonction robot (jamais le mot de passe) ; AUCUNE règle d'accès : seul le serveur les lit.
-- robot_programmes : nettoyages enregistrés par le foyer (pièces, zones, un mode par pièce), avec ou sans horaire.

create table if not exists public.robot_connexions (
  foyer_id uuid primary key references public.foyers(id) on delete cascade,
  did text not null,
  robot jsonb not null,
  nom text not null,
  modele text not null,
  version text,
  statut text not null default 'ok' check (statut in ('ok', 'reconnexion')),
  appareils jsonb not null default '[]',
  lie_par uuid,
  etat jsonb,
  etat_le timestamptz,
  details jsonb,
  details_le timestamptz,
  carte jsonb,
  carte_le timestamptz,
  suivi jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- suivi : dates du dernier ménage de chaque pièce, tenues par la fonction robot (ligne utile si la table existait déjà).
alter table public.robot_connexions add column if not exists suivi jsonb;
alter table public.robot_connexions enable row level security;
drop policy if exists "foyer_lecture" on public.robot_connexions;
create policy "foyer_lecture" on public.robot_connexions for select to authenticated using (foyer_id = (select mon_foyer()));

create table if not exists public.robot_secrets (
  foyer_id uuid primary key references public.foyers(id) on delete cascade,
  data text not null,
  updated_at timestamptz not null default now()
);
alter table public.robot_secrets enable row level security;

create table if not exists public.robot_programmes (
  id uuid primary key default gen_random_uuid(),
  foyer_id uuid not null default mon_foyer() references public.foyers(id) on delete cascade,
  user_id uuid default auth.uid(),
  nom text not null check (char_length(nom) between 1 and 40),
  nettoyage jsonb not null,
  actif boolean not null default false,
  heure text check (heure is null or heure ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  jours smallint[] not null default '{}' check (jours <@ array[0,1,2,3,4,5,6]::smallint[]),
  dernier_le timestamptz,
  dernier_resultat text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists robot_programmes_foyer on public.robot_programmes (foyer_id);
alter table public.robot_programmes enable row level security;
drop policy if exists "foyer" on public.robot_programmes;
create policy "foyer" on public.robot_programmes for all to authenticated
  using (foyer_id = (select mon_foyer())) with check (foyer_id = (select mon_foyer()));

-- Clé partagée entre pg_cron et la fonction, pour que seule la tâche planifiée puisse lancer les programmes.
insert into public.config_app (key, value) values ('robot_cron_key', encode(extensions.gen_random_bytes(24), 'hex')) on conflict (key) do nothing;

-- Toutes les 5 minutes : programmes dus et alertes. Rien n'est appelé tant qu'aucun robot n'est relié.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'robot-programmes';
    perform cron.schedule('robot-programmes', '*/5 * * * *', $cron$
      select net.http_post(
        url := 'https://svugddkrptqpjmywhorb.supabase.co/functions/v1/robot',
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InN2dWdkZGtycHRxcGpteXdob3JiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTI5MjU5NDgsImV4cCI6MjEwODUwMTk0OH0.63RETgf7rbVMquGV-7ooY3qn-Qf31uVCA3ZBfqBvFcI', 'x-cron-key', (select value from public.config_app where key = 'robot_cron_key')),
        timeout_milliseconds := 120000,
        body := '{"action":"cron"}'::jsonb)
      where exists (select 1 from public.robot_connexions where statut = 'ok')
    $cron$);
  end if;
end $$;
