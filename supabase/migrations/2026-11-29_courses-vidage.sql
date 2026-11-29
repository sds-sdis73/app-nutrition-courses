-- Tribu : vidage de la liste de courses (bouton « Vider la liste », et automatiquement chaque dimanche à 18 h).
-- Idempotente : peut être rejouée sans risque. Aucune donnée existante n'est modifiée.
-- Une ligne par foyer : date du dernier vidage et articles Monsieur Cuisine masqués depuis (leurs identifiants mc_courses.mc_id),
-- partagée entre les téléphones du foyer pour que le vidage du dimanche ne soit fait qu'une fois.
create table if not exists public.courses_vidages (
  foyer_id uuid primary key default mon_foyer() references public.foyers(id) on delete cascade,
  vide_le timestamptz not null default now(),
  mc_ids text[] not null default '{}',
  par uuid default auth.uid(),
  updated_at timestamptz not null default now()
);
alter table public.courses_vidages enable row level security;
drop policy if exists "foyer" on public.courses_vidages;
create policy "foyer" on public.courses_vidages for all to authenticated
  using (foyer_id = (select mon_foyer())) with check (foyer_id = (select mon_foyer()));
