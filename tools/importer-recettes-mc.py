"""Charge (ou met à jour) le catalogue de recettes Monsieur Cuisine dans Supabase (table mc_catalogue).

Les recettes sont à usage personnel : elles ne sont JAMAIS dans ce dépôt. Elles viennent de l'archive
« recettes-mc-pour-tribu » (fichiers recettes_01.json … recettes_13.json).

À lancer sur l'ordinateur, APRÈS la migration supabase/migrations/2026-12-20_recettes-mc.sql :
  SUPABASE_URL=https://svugddkrptqpjmywhorb.supabase.co SUPABASE_SERVICE_KEY=<clé service_role> \
    python3 tools/importer-recettes-mc.py ~/Downloads/recettes-mc-pour-tribu

La clé « service_role » se trouve dans Supabase › Project Settings › API. Ne la collez jamais dans l'appli ni dans le dépôt.
Le script peut être relancé sans risque : une recette déjà présente est remplacée par sa nouvelle version."""
import glob, json, os, sys, urllib.error, urllib.request

if len(sys.argv) != 2 or not os.path.isdir(sys.argv[1]):
    sys.exit("Indiquez le dossier de l'archive : python3 tools/importer-recettes-mc.py <dossier recettes-mc-pour-tribu>")
url = os.environ['SUPABASE_URL'].rstrip('/') + '/rest/v1/mc_catalogue?on_conflict=id'
key = os.environ['SUPABASE_SERVICE_KEY']
fichiers = sorted(glob.glob(os.path.join(sys.argv[1], 'recettes_*.json')))
if not fichiers:
    sys.exit('Aucun fichier recettes_*.json dans ce dossier.')
n = 0
for p in fichiers:
    with open(p, encoding='utf-8') as f:
        rows = json.load(f)
    for i in range(0, len(rows), 100):
        lot = rows[i:i + 100]
        req = urllib.request.Request(url, data=json.dumps(lot).encode(), method='POST', headers={
            'apikey': key, 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json',
            'Prefer': 'resolution=merge-duplicates,return=minimal'})
        try:
            urllib.request.urlopen(req).read()
        except urllib.error.HTTPError as e:
            sys.exit(f'Refus de Supabase ({e.code}) : {e.read().decode(errors="replace")[:400]}')
        n += len(lot)
    print(os.path.basename(p), 'ok', n)
print(n, 'recettes chargées')
