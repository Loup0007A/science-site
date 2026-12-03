# Nexploria

Laboratoire de science interactive : 100 simulations (fractales, chaos, ondes, automates…) qui tournent dans le navigateur, sans framework ni dépendance externe.

Site en ligne : <https://nexploria-2.netlify.app/>

## Structure

| Fichier | Rôle |
| --- | --- |
| `index.html` | Page d'accueil : contenu, styles, et un petit chargeur de script inline. Sert aussi de gabarit aux pages générées |
| `experience/*.html`, `categorie/*.html` | Une page par expérience et par catégorie — **générées**, voir ci-dessous |
| `js/app.js` | Interface : thème, recherche, filtres, aperçus, modale, routage `/experience/…` et `/categorie/…` |
| `js/exp-1.js` … `js/exp-5.js` | Les 100 expériences, en 5 lots chargés en parallèle après `app.js` |
| `404.html`, `js/404.js` | Page « introuvable » |
| `fonts/` | Polices auto-hébergées (Syne, Instrument Sans, IBM Plex Mono — licence SIL OFL) |
| `_redirects` | Sert `/experience/mon-slug` par `experience/mon-slug.html` (idem catégories) ; le reste → 404 — **généré** |
| `_headers` | En-têtes de sécurité (CSP, COOP, X-Frame-Options…) — **généré**, voir ci-dessous |
| `scripts/build-pages.mjs` | Génère les pages d'expérience et de catégorie, et `_redirects` |
| `scripts/build-headers.mjs` | Génère `_headers` |
| `netlify.toml` | Lance les deux scripts à chaque déploiement Netlify |

## Ajouter une expérience

1. Ajoutez la carte dans `index.html` (copiez une carte existante) : `data-id`, `data-cats`, et un lien `href="/experience/mon-slug"`. Le slug sert d'URL.
2. Définissez `EXPS.monId = { tag, title, hint, info, preview(c, g) {…}, setup(canvas, ctx, add) {…} }` dans l'un des fichiers `js/exp-*.js`.
3. Dans les boucles d'animation, utilisez `raf = expRAF(loop)` (et `expInterval` au lieu de `setInterval`) : la boucle s'arrête d'elle-même à la fermeture.
4. Lancez `node scripts/build-pages.mjs` pour créer sa page, puis ajoutez l'URL dans `sitemap.xml`.

`info` accepte uniquement `<strong>`, `<em>`, `<b>`, `<i>`, `<br>`, `<sub>`, `<sup>`, `<code>`, `<small>` (sans attributs) : tout le reste est affiché comme du texte.

## Pages d'expérience et de catégorie (référencement)

Chaque adresse `/experience/…` et `/categorie/…` a sa propre page HTML, générée à partir de `index.html` : titre, description, **balise canonique vers elle-même**, Open Graph, données structurées (fil d'Ariane, `LearningResource` / `CollectionPage`) et contenu visible (l'expérience est ouverte dès le HTML, avec son explication et ses expériences liées). Sans cela, Google voyait une copie de l'accueil et classait ces pages en « Autre page avec balise canonique correcte ».

Après toute modification de `index.html`, `js/app.js` (catégories, descriptions, expériences liées) ou `js/exp-*.js` (titre, explication) :

```sh
node scripts/build-pages.mjs          # régénère experience/, categorie/ et _redirects
node scripts/build-pages.mjs --check  # vérifie qu'ils sont à jour
```

Netlify le relance à chaque déploiement ; les pages générées sont aussi versionnées, le site fonctionne donc même sans étape de build. Les valeurs « accueil » de `js/app.js` (`DEFAULT_DESC`…) doivent rester identiques à celles de `index.html` : le script s'arrête sinon.

## Sécurité (CSP stricte + Trusted Types)

La CSP n'autorise que les scripts inline dont l'empreinte SHA-256 figure dans `_headers` ; ceux-ci chargent ensuite `js/*.js` grâce à `'strict-dynamic'`. Les fichiers `js/*.js` peuvent donc être modifiés librement.

Si vous modifiez un `<script>` **inline** d'une page HTML, régénérez les en-têtes :

```sh
node scripts/build-headers.mjs          # réécrit _headers
node scripts/build-headers.mjs --check  # vérifie qu'il est à jour
```

Netlify le fait automatiquement à chaque déploiement (voir `netlify.toml`).

N'ajoutez pas de gestionnaires inline (`onclick="…"`) ni de scripts tiers : ils seraient bloqués par la CSP. Toute insertion de HTML doit passer par `setRichText()` (politique Trusted Types `nexploria`).

## Newsletter

Le formulaire utilise Netlify Forms. Activez la détection des formulaires dans l'interface Netlify (section *Forms*) pour recevoir les inscriptions ; sinon le formulaire affiche un message d'erreur au lieu de faire semblant d'enregistrer l'adresse.
