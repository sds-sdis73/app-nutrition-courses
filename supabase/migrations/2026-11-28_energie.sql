-- Tribu : module « Énergie » (consommation d'électricité Linky, données Enedis de la veille, via conso.boris.sh).
-- Idempotente : peut être rejouée sans risque. Aucune donnée existante n'est modifiée.
--
-- energie_connexions : la liaison du foyer (numéro de compteur, dernière synchro, prix du kWh) — lisible par le foyer.
-- energie_secrets    : le jeton d'accès, chiffré par la fonction energie ; AUCUNE règle d'accès : seul le serveur le lit.
-- energie_jours      : consommation par jour (Wh), écrite par la fonction energie.
-- energie_courbe     : puissance moyenne par demi-heure (W), heure de Paris, fin de la demi-heure ; 60 jours gardés.

create table if not exists public.energie_connexions (
  foyer_id uuid primary key references public.foyers(id) on delete cascade,
  prm text not null check (prm ~ '^[0-9]{14}$'),
  lie_par uuid,
  synchro_le timestamptz,
  erreur text,
  prix_kwh numeric(6,4) check (prix_kwh is null or (prix_kwh > 0 and prix_kwh < 5)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.energie_connexions enable row level security;
drop policy if exists "foyer_lecture" on public.energie_connexions;
create policy "foyer_lecture" on public.energie_connexions for select to authenticated using (foyer_id = (select mon_foyer()));
-- Le foyer règle lui-même le prix du kWh ; le reste est écrit par la fonction serveur.
drop policy if exists "foyer_prix" on public.energie_connexions;
create policy "foyer_prix" on public.energie_connexions for update to authenticated
  using (foyer_id = (select mon_foyer())) with check (foyer_id = (select mon_foyer()));
revoke update on public.energie_connexions from authenticated;
grant update (prix_kwh, updated_at) on public.energie_connexions to authenticated;

create table if not exists public.energie_secrets (
  foyer_id uuid primary key references public.foyers(id) on delete cascade,
  data text not null,
  updated_at timestamptz not null default now()
);
alter table public.energie_secrets enable row level security;

create table if not exists public.energie_jours (
  foyer_id uuid not null references public.foyers(id) on delete cascade,
  jour date not null,
  wh integer not null check (wh >= 0),
  primary key (foyer_id, jour)
);
alter table public.energie_jours enable row level security;
drop policy if exists "foyer" on public.energie_jours;
create policy "foyer" on public.energie_jours for select to authenticated using (foyer_id = (select mon_foyer()));

create table if not exists public.energie_courbe (
  foyer_id uuid not null references public.foyers(id) on delete cascade,
  instant timestamp not null,
  w integer not null check (w >= 0),
  primary key (foyer_id, instant)
);
alter table public.energie_courbe enable row level security;
drop policy if exists "foyer" on public.energie_courbe;
create policy "foyer" on public.energie_courbe for select to authenticated using (foyer_id = (select mon_foyer()));
