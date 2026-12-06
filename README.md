# Ma collection Pokémon

Application web, installable sur téléphone, pour cataloguer une collection Pokémon (cartes, cartes gradées, produits scellés) et suivre sa valeur dans le temps.

- **Cartes** : recherche dans la base TCGdex (en français), confirmation par l'image officielle, prix de tendance Cardmarket relevé automatiquement chaque jour.
- **Scellé** : recherche en français dans le catalogue Cardmarket (≈ 4 500 produits : ETB, displays, tri-packs, Pokébox…), prix de tendance Cardmarket relevé chaque jour.
- **Gradées, cartes absentes de TCGdex, produits introuvables** : valeur saisie à la main, avec un historique daté.
- **Accueil** : valeur totale, répartition en anneau (par catégorie, extension ou type), courbe d'évolution.
- Ajout, modification et suppression, photo personnelle, import CSV, export CSV et sauvegarde JSON.

Coût : 0 € (GitHub Pages, GitHub Actions et l'offre gratuite de Supabase).

## Installation (une seule fois)

### 1. Base de données Supabase
1. Dans ton projet Supabase : **SQL Editor > New query**, colle tout le contenu de `supabase/schema.sql`, puis **Run**.
2. **Project Settings > API** (ou **API Keys**) : note l'**URL du projet** et la clé **anon** / **publishable**. Ces deux valeurs vont dans `config.js`.
3. Note aussi la clé **service_role** / **secret**. Elle ne doit **jamais** aller dans le code ni dans une conversation : elle sert uniquement à l'étape 2.3.

### 2. GitHub
1. **Settings > Pages** : Source « Deploy from a branch », branche `main`, dossier `/ (root)`. L'adresse de l'application s'affiche au bout d'une minute (`https://<pseudo>.github.io/<dépôt>/`).
2. **Settings > Secrets and variables > Actions > New repository secret** : crée `SUPABASE_URL` (l'URL du projet).
3. Crée de la même façon `SUPABASE_SERVICE_ROLE_KEY` (la clé service_role / secret).
4. **Actions > Relevé quotidien des prix > Run workflow** pour un premier essai. Ensuite, le relevé tourne seul chaque matin.

### 3. Compte et sécurité
1. Dans Supabase, **Authentication > URL Configuration** : mets l'adresse GitHub Pages dans « Site URL ».
2. Ouvre l'application, clique sur « Créer mon compte », valide l'e-mail reçu, puis connecte-toi.
3. Ensuite, **Authentication > Sign In / Providers** : désactive « Allow new users to sign up ». Personne d'autre ne pourra créer de compte.

### 4. Sur le téléphone
Ouvre l'adresse dans Chrome, menu ⋮ > **Ajouter à l'écran d'accueil**.

## Import d'une liste
Onglet **Données** : un modèle CSV vide est téléchargeable. Avec la colonne `tcgdex_id` (par ex. `sv03.5-173`), le nom, l'extension, l'image et le prix sont complétés automatiquement. `import-test.csv` contient les 18 éléments de test.

## À savoir sur les prix
- La valeur d'une carte est le **prix de tendance Cardmarket** fourni par TCGdex, pour la variante choisie (normale, reverse, holo). À notre connaissance, le guide de prix Cardmarket mélange les langues et ne distingue pas l'état : c'est une référence de marché, pas le prix de vente de ta carte précise. Une valeur manuelle saisie le même jour l'emporte.
- Scellé : prix de tendance du guide de prix public Cardmarket. Il ne distingue pas la langue du produit : un produit FR peut se vendre plus ou moins cher que l'indication.
- Le relevé n'enregistre une ligne que si le prix a changé, pour garder la base légère.
- GitHub désactive les tâches planifiées d'un dépôt public après 60 jours sans activité ; le relevé crée un commit vide tous les 45 jours pour l'éviter.
- Supabase met en pause les projets gratuits inactifs ; le relevé quotidien devrait suffire à l'en empêcher.

## Structure
| Fichier | Rôle |
|---|---|
| `index.html`, `styles.css`, `app.js`, `chart.js` | L'application |
| `prix.js` | Choix du prix Cardmarket selon la variante (partagé) |
| `config.js` | URL et clé publique Supabase |
| `supabase/schema.sql` | Tables, règles d'accès, historique |
| `scripts/update-prices.js`, `.github/workflows/prix.yml` | Relevé quotidien des prix |
| `scripts/build-sealed.js`, `data/scelle.json` | Catalogue Cardmarket du scellé, reconstruit chaque jour (fichiers publics Cardmarket) |
| `data/noms-pokemon.json` | Noms de Pokémon anglais → français (PokéAPI), pour la recherche |
| `sw.js`, `manifest.webmanifest`, `icon.svg` | Installation sur téléphone |
