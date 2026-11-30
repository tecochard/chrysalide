# Chrysalide pour Linux

Application Tauri 2 hors ligne avec un moteur de morphing en Rust et un détecteur MediaPipe embarqué.

## Télécharger et installer

Ouvre la page de la [dernière version](https://github.com/tecochard/chrysalide/releases/latest). En bas, dans **Assets**, télécharge le fichier qui correspond à ton système :

| Système (x86-64) | Fichier à télécharger | Commande d’installation |
| --- | --- | --- |
| Debian / Ubuntu | `Chrysalide_…_amd64.deb` | `sudo apt install ./Chrysalide_0.1.0_amd64.deb` |
| Arch Linux | `chrysalide-…-x86_64.pkg.tar.zst` | `sudo pacman -U ./chrysalide-0.1.0-1-x86_64.pkg.tar.zst` |

Ouvre un terminal dans le dossier de téléchargement et lance la commande en utilisant le nom exact du fichier téléchargé. Ensuite, lance **Chrysalide** depuis le menu des applications.

Pas besoin de télécharger les archives **Source code**. Aucun installateur Windows ou macOS n’est disponible pour le moment.

## Bibliothèque

Un seul fichier par compte Linux : `${XDG_DATA_HOME:-$HOME/.local/share}/fr.chrysalide.app/atelier.sqlite3`. Il contient les originaux, repères, PNG et recettes. Ce fichier n’est pas chiffré par l’application.

- Dans **Chenilles → ⋯**, **Exporter la bibliothèque** crée une sauvegarde SQLite complète. **Importer une bibliothèque** la fusionne avec les données déjà présentes, sans modifier le fichier source.
- Dans **Papillons → ⋯**, on peut exporter ou importer une collection, ou importer un seul papillon. Dans la fiche d’un papillon, **Exporter ce papillon** crée un fichier `.chrysalide` réimportable. Ces exports contiennent les rendus, les recettes et les photos originales utilisées, mais pas les chenilles sans lien. Pour partager uniquement le rendu, utilise **Télécharger le PNG**.
- L’import réutilise les chenilles dont les originaux et les repères sont identiques, et ignore les papillons dont le rendu et la recette sont déjà présents. Le bilan indique les ajouts et les doublons. Rien n’est écrasé.

## Compiler

### Prototype Web / PWA

La bibliothèque Web reste dans IndexedDB, dans le profil du navigateur. Aucun portrait n’est envoyé au serveur. Après la mise en cache du premier chargement, le site fonctionne hors ligne. Dans **Chenilles**, exporte régulièrement une sauvegarde `.sqlite3` : vider les données du site efface la bibliothèque du navigateur, pas le fichier téléchargé.

Web et Desktop utilisent le même format SQLite pour les sauvegardes de bibliothèque (`.sqlite3`), les collections et les papillons individuels (`.chrysalide`). Les transferts Web sont limités à 256 Mio par fichier.

Pour construire et tester le site depuis la racine du dépôt (Rust et Node.js installés) :

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
npm ci
npm run build:web
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist-web
```

Ouvre <http://127.0.0.1:8080/>. Pour le partager, héberge `dist-web/` à la racine d’un site HTTPS. L’installation est proposée par les navigateurs compatibles. Le mode dossier local n’est pas encore pris en charge.

### Déployer le Web sur Façade

Crée une application [statique construite par Docker](https://github.com/Sigma-studios/facade#static-sites) sur Façade. Depuis une CLI déjà connectée, remplace `chrysalide.example.com` par le domaine du site :

```sh
facade app create chrysalide --git https://github.com/tecochard/chrysalide --branch main \
  --static . --dockerfile web/Dockerfile --domain chrysalide.example.com
```

Dans GitHub, crée l’environnement **production** (Settings → Environments), et limite-le à la branche `main` :

| Type | Nom | Valeur |
| --- | --- | --- |
| Variable | `FACADE_SERVER` | URL HTTPS de l’API Façade, sans `/api` (ex. `https://facade.example.com`) |
| Secret | `FACADE_TOKEN` | Jeton API Façade non limité à la lecture, créé par un compte dédié qui a accès à cette application |
| Variable facultative | `FACADE_APP` | Nom de l’application si différent de `chrysalide` |

Le workflow [Deploy web to Facade](.github/workflows/deploy-web.yml) se lance à chaque push sur `main`, y compris après une fusion. Il peut aussi être lancé manuellement sur `main`. Il demande à Façade de construire et servir le commit exact, puis attend la fin du déploiement. Laisse l’auto-déploiement natif de Façade désactivé pour éviter un second déclenchement. L’API Façade doit être joignable depuis GitHub Actions avec un certificat HTTPS valide.

### Desktop Linux

Préparer Rust stable, Node.js (22 ou plus récent), npm, `pkg-config`, `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev` et les outils de compilation Linux. Depuis la racine du dépôt :

```sh
npm ci
npm run assets
npm run tauri -- build --bundles deb
```

Le paquet Debian/Ubuntu est dans `target/release/bundle/deb/`. Les tests du moteur et des transferts SQLite ne nécessitent pas WebKit : `cargo test --release --no-default-features --locked`.

## MediaPipe

`npm run assets` télécharge le modèle officiel Face Landmarker `float16/1`, vérifie son empreinte SHA-256 et le garde en cache hors Git. Le modèle est ensuite embarqué pour une utilisation hors ligne. Le dépôt ne contient ni le modèle binaire ni les installateurs.

Voir [les mentions tierces](licenses/THIRD-PARTY.md) et [la licence Apache 2.0](licenses/Apache-2.0.txt). Les builds Linux livrent ces fichiers dans `/usr/share/doc/chrysalide/`.
