-- Tribu : module « Météo » (station du foyer relevée sur Weather Underground, intérieur sur Weathercloud).
-- Idempotente : peut être rejouée sans risque. Aucune donnée existante n'est modifiée.
--
-- meteo_connexions : la station du foyer et les derniers relevés mis en cache par la fonction meteo — lisible par le foyer.
-- meteo_secrets    : la clé API Weather Underground, chiffrée par la fonction meteo ; AUCUNE règle d'accès : seul le serveur la lit.
-- meteo_jours      : résumé de chaque journée (min, max, vent, pluie, pression), écrit par la fonction meteo.
--                    Weather Underground ne donne que les 7 derniers jours : cette table construit l'historique long.

create table if not exists public.meteo_connexions (
  foyer_id uuid primary key references public.foyers(id) on delete cascade,
  station text not null check (station ~ '^[A-Za-z0-9]{3,24}$'),
  wc_code text check (wc_code is null or wc_code ~ '^[0-9]{9,10}$'),
  lat double precision,
  lon double precision,
  quartier text,
  lie_par uuid,
  releve jsonb,
  releve_le timestamptz,
  interieur jsonb,
  interieur_le timestamptz,
  serie_24h jsonb,
  serie_7j jsonb,
  series_le timestamptz,
  erreur text,
  erreur_wc text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.meteo_connexions enable row level security;
drop policy if exists "foyer_lecture" on public.meteo_connexions;
create policy "foyer_lecture" on public.meteo_connexions for select to authenticated using (foyer_id = (select mon_foyer()));

create table if not exists public.meteo_secrets (
  foyer_id uuid primary key references public.foyers(id) on delete cascade,
  data text not null,
  updated_at timestamptz not null default now()
);
alter table public.meteo_secrets enable row level security;

create table if not exists public.meteo_jours (
  foyer_id uuid not null references public.foyers(id) on delete cascade,
  jour date not null,
  tmin numeric(4,1),
  tmax numeric(4,1),
  tmoy numeric(4,1),
  hmin smallint,
  hmax smallint,
  vent_max numeric(5,1),
  rafale_max numeric(5,1),
  pluie numeric(6,1),
  pmin numeric(6,1),
  pmax numeric(6,1),
  primary key (foyer_id, jour)
);
alter table public.meteo_jours enable row level security;
drop policy if exists "foyer" on public.meteo_jours;
create policy "foyer" on public.meteo_jours for select to authenticated using (foyer_id = (select mon_foyer()));
