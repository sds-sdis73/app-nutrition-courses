-- Tribu : module « Électroménager » (four Electrolux et lave-vaisselle LG du foyer, par les accès officiels des deux marques).
-- Idempotente : peut être rejouée sans risque. Aucune donnée existante n'est modifiée.
--
-- electro_appareils : un appareil par marque, ce qu'il sait faire (fonctions) et son dernier état, écrits par la fonction electromenager ; lisibles par le foyer.
-- electro_secrets   : jetons et numéro d'appareil chiffrés par la fonction ; AUCUNE règle d'accès : seul le serveur les lit.

create table if not exists public.electro_appareils (
  foyer_id uuid not null references public.foyers(id) on delete cascade,
  marque text not null check (marque in ('electrolux', 'lg')),
  nom text not null,
  modele text not null default '',
  commandes text[] not null default '{}',
  fonctions jsonb not null default '{}',
  statut text not null default 'ok' check (statut in ('ok', 'reconnexion')),
  etat jsonb,
  etat_le timestamptz,
  lie_par uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (foyer_id, marque)
);
alter table public.electro_appareils add column if not exists fonctions jsonb not null default '{}';
alter table public.electro_appareils enable row level security;
drop policy if exists "foyer_lecture" on public.electro_appareils;
create policy "foyer_lecture" on public.electro_appareils for select to authenticated using (foyer_id = (select mon_foyer()));

create table if not exists public.electro_secrets (
  foyer_id uuid not null references public.foyers(id) on delete cascade,
  marque text not null check (marque in ('electrolux', 'lg')),
  data text not null,
  updated_at timestamptz not null default now(),
  primary key (foyer_id, marque)
);
alter table public.electro_secrets enable row level security;

-- Clé partagée entre pg_cron et la fonction, pour que seule la tâche planifiée puisse lancer la surveillance.
insert into public.config_app (key, value) values ('electro_cron_key', encode(extensions.gen_random_bytes(24), 'hex')) on conflict (key) do nothing;

-- Toutes les 5 minutes : alertes de fin et d'erreur. Rien n'est appelé tant qu'aucun appareil n'est relié.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'electromenager';
    perform cron.schedule('electromenager', '*/5 * * * *', $cron$
      select net.http_post(
        url := 'https://svugddkrptqpjmywhorb.supabase.co/functions/v1/electromenager',
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InN2dWdkZGtycHRxcGpteXdob3JiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTI5MjU5NDgsImV4cCI6MjEwODUwMTk0OH0.63RETgf7rbVMquGV-7ooY3qn-Qf31uVCA3ZBfqBvFcI', 'x-cron-key', (select value from public.config_app where key = 'electro_cron_key')),
        timeout_milliseconds := 60000,
        body := '{"action":"cron"}'::jsonb)
      where exists (select 1 from public.electro_appareils where statut = 'ok')
    $cron$);
  end if;
end $$;
