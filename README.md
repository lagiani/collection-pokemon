# Ma collection Pokémon

Application web, installable sur téléphone, pour cataloguer une collection Pokémon (cartes, cartes gradées, produits scellés) et suivre sa valeur dans le temps.

- **Cartes** : recherche dans la base TCGdex (en français), confirmation par l'image officielle, moyenne des ventes Cardmarket sur 30 jours relevée automatiquement chaque jour.
- **Scellé** : recherche en français dans le catalogue Cardmarket (≈ 4 500 produits : ETB, displays, tri-packs, Pokébox…), prix moyen de vente Cardmarket relevé chaque jour (la tendance à défaut).
- **Gradées PSA (anglaises et japonaises)** : prix médian des ventes PSA de la note sur 30 jours (eBay et Fanatics Collect, via PokemonPriceTracker), converti en euros au taux BCE, relevé chaque jour.
- **Autres gradées (PCA, Collect Aura…), cartes absentes de TCGdex, produits introuvables** : valeur saisie à la main, avec un historique daté.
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
4. Facultatif, pour les prix PSA : crée un compte gratuit sur pokemonpricetracker.com, génère une clé d'API et enregistre-la dans le secret `PPT_API_KEY`.
5. **Actions > Relevé quotidien des prix > Run workflow** pour un premier essai. Ensuite, le relevé tourne seul chaque matin.

### 3. Compte et sécurité
1. Dans Supabase, **Authentication > URL Configuration** : mets l'adresse GitHub Pages dans « Site URL ».
2. Ouvre l'application, clique sur « Créer mon compte », valide l'e-mail reçu, puis connecte-toi.
3. Ensuite, **Authentication > Sign In / Providers** : désactive « Allow new users to sign up ». Personne d'autre ne pourra créer de compte.

### 4. Sur le téléphone
Ouvre l'adresse dans Chrome, menu ⋮ > **Ajouter à l'écran d'accueil**.

## Import d'une liste
Onglet **Données** : un modèle CSV vide est téléchargeable. Avec la colonne `tcgdex_id` (par ex. `sv03.5-173`), le nom, l'extension, l'image et le prix sont complétés automatiquement. `import-test.csv` contient les 18 éléments de test.

## À savoir sur les prix
- La valeur d'une carte est la **moyenne des ventes Cardmarket sur 30 jours** fournie par TCGdex (la tendance à défaut), pour la variante choisie (normale, reverse, holo). À notre connaissance, le guide de prix Cardmarket mélange les langues et ne distingue pas l'état : c'est une référence de marché, pas le prix de vente de ta carte précise. Une valeur manuelle saisie le même jour l'emporte.
- Scellé : prix moyen de vente du guide de prix public Cardmarket, la tendance à défaut (le guide public ne publie pas les moyennes 1, 7 et 30 jours du scellé). Il ne distingue pas la langue du produit.
- **Ajustement** : sur chaque élément, un pourcentage (ex. +30 pour une version française plus chère, −20 pour un état abîmé) s'applique au prix relevé automatiquement, jamais aux valeurs manuelles. L'historique garde le prix brut : modifier l'ajustement recalcule toute la courbe. Nécessite le bloc 7 de `supabase/schema.sql`.
- Gradées PSA : marché surtout américain, en dollars ; une carte n'est mise à jour que si sa note compte au moins 3 ventes, dont une dans les 90 derniers jours. Sinon, la dernière valeur est conservée. L'offre gratuite (100 crédits par jour, 2 à 4 par carte) suffit pour une vingtaine de cartes. Pour lier une carte, colle l'adresse de sa page tcgplayer.com dans sa fiche. `import-psa.csv` contient les 8 PSA de la collection.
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
| `scripts/psa.js` | Prix des cartes gradées PSA (PokemonPriceTracker) |
| `scripts/build-sealed.js`, `data/scelle.json` | Catalogue Cardmarket du scellé, reconstruit chaque jour (fichiers publics Cardmarket) |
| `data/noms-pokemon.json` | Noms de Pokémon anglais → français (PokéAPI), pour la recherche |
| `sw.js`, `manifest.webmanifest`, `icon.svg` | Installation sur téléphone |

## Ajouts (décembre 2026)

- **Sets** : coût estimé pour compléter un set (moyenne des ventes 30 jours de chaque carte manquante), cartes manquantes triées par prix, mode « master set » qui compte chaque variante indiquée par TCGdex (normale, holo, reverse). Prix et variantes chargés carte par carte et gardés 12 h sur le téléphone.
- **Accueil** : « Ce qui bouge » (hausses et baisses sur 7 et 30 jours, jamais comparées à une valeur antérieure au changement de méthode de prix du 9 décembre 2026) et résumé des ventes.
- **Ventes** : « Marquer comme vendu » sur la fiche (vente totale ou partielle) ; un objet vendu sort de la valeur et de la courbe à sa date de vente. Filtre « Vendus » dans le catalogue.
- **Frais d'achat** (port, commission) par ligne, inclus dans le coût de revient et la plus-value.
- **Doublons** : filtre du catalogue, cartes détenues en plusieurs exemplaires (même carte, variante et langue).
- **Sauvegarde automatique** : chaque relevé produit une sauvegarde chiffrée (secret `BACKUP_PASSWORD`, 12 caractères au moins), gardée 90 jours dans les « artifacts » du relevé. Restauration : Données → Restaurer une sauvegarde (le zip téléchargé depuis GitHub, avec le mot de passe). Les photos personnelles ne sont pas sauvegardées.
- Nécessite le bloc 8 de `supabase/schema.sql`.

