# Duel de tanks

Un jeu de tank en 3D, à la première personne, et de quoi comprendre les réseaux de neurones : on les entraîne, on les compresse, et on voit tout de suite l'effet sur le tank.

## Jouer en ligne

Rien à télécharger :

- [Le jeu](https://toxis31.github.io/tank-game/)
- [L'entraînement d'une IA](https://toxis31.github.io/tank-game/Entrainement.html)
- [Le cours sur les réseaux de neurones](https://toxis31.github.io/tank-game/Cours.html)

La touche V (bouton « Vue » sur téléphone) passe de la tourelle à une vue de derrière le tank.

Le terrain se choisit dans le menu : petites arènes, village, usine ou grande plaine. Avec les tirs réalistes, l'obus retombe avec la distance : on lève la visée jusqu'à ce que le cercle, qui montre le point de chute, soit sur la cible.

Sur téléphone, les pages s'adaptent : manette tactile pour le jeu (contre un bot, votre IA ou un autre joueur en réseau), onglets pour l'entraînement.

## Jouer à deux sur le même réseau

Chacun sur son appareil, PC ou téléphone, reliés à la même box ou au même Wi-Fi. Deux joueurs par partie.

**Depuis la page en ligne, rien à installer.** Dans le menu, choisissez l'adversaire « En réseau », puis « Créer une partie » : un code et un QR code s'affichent. L'autre joueur scanne le QR code, ou choisit lui aussi « En réseau » et tape le code. Celui qui crée la partie choisit le terrain et les règles.

Il faut Internet pour se trouver : le service public PeerJS met les deux appareils en relation, et voit pour cela le code de la partie et leurs adresses techniques sur le réseau. La partie elle-même passe ensuite directement par le Wi-Fi, d'un appareil à l'autre. Certains Wi-Fi publics ou « invités » isolent les appareils entre eux : dans ce cas, la connexion échoue.

**Sans Internet, depuis un PC avec Python 3.** Téléchargez le dossier, puis double-cliquez sur `jouer-en-reseau.bat`. Si Windows demande une autorisation, acceptez pour les réseaux privés (ou publics, si votre Wi-Fi est réglé sur « Public »). Le jeu s'ouvre sur le PC, et une adresse du type `http://192.168.1.23:8123` s'affiche : l'autre joueur l'ouvre sur son PC ou son téléphone. Aucun service extérieur n'est utilisé. Le premier arrivé choisit le terrain et les règles. Laissez la fenêtre ouverte pendant la partie.

## Lancer sur son PC

Téléchargez le dossier, puis double-cliquez sur une page. Aucun serveur, aucune installation, aucune connexion (sauf pour jouer en réseau) : chaque fichier contient tout ce qu'il lui faut.

| Fichier | Contenu |
|---|---|
| `Tank.html` | Le jeu : à deux sur le même écran ou en réseau, contre un bot (4 niveaux) ou contre votre IA |
| `Entrainement.html` | 16 arènes où un réseau apprend à jouer, réglages modifiables en direct. Le mode automatique entraîne seul une IA qui gagne 9 manches sur 10 contre le bot expert (environ 30 min, règles arcade). En règles réalistes, la meilleure obtenue en gagne 7 sur 10, et le résultat varie d'un entraînement à l'autre |
| `version-realiste/Tank-realiste.html` | Le même jeu avec des graphismes, une conduite, des tirs et des bruitages réalistes |
| `Cours.html` | Les paramètres d'un réseau, un par un, et leur effet sur la façon de jouer : taille, entraînement, quantification, puce et roofline, style de jeu |

Il faut un navigateur récent (Edge, Chrome ou Firefox). Votre IA et vos essais sont gardés dans ce navigateur, sur votre PC.

## Organisation

```
Tank.html, Entrainement.html, Cours.html   pages prêtes à l'emploi, produites par construire.py
index.html, .nojekyll                      entrée du site en ligne (GitHub Pages)
construire.py                              assemble ces pages à partir de src
jouer-en-reseau.bat, reseau.py             partie en réseau sans Internet, servie par un PC
src/                                       le code
  sim.js, bot.js                           règles du jeu, bots
  cartes.js                                grands terrains, dessinés en texte : on peut en ajouter
  conduite.js                              conduite et tirs réalistes, chute de l'obus
  nn.c                                     calculs du réseau de neurones, en C
  nn-wasm.js                               nn.c compilé en WebAssembly (fichier produit)
  noyau.js, layers.js, net.js              couches du réseau, qui appellent le C
  auto.js                                  recette du mode automatique
  trainer.js, cours-worker.js              entraînements, en arrière-plan
  view3d.js, hud.js, arena2d.js            affichage
  touch.js                                 commandes tactiles
  reseau.js                                partie en réseau, vue du jeu
  liaison.js, qr.js                        liaison directe entre deux appareils, QR code d'invitation
version-python/                            version d'origine, tout en JavaScript, servie par Python
```

## Modifier

Changez un fichier de `src`, puis relancez :

```
py construire.py
```

Après une modification de `nn.c`, il faut aussi le recompiler. Le compilateur s'installe une seule fois :

```
py -m pip install ziglang
py construire.py --c
```

## Pourquoi du C ?

Le profil de la première version montrait que 85 à 95 % du temps d'entraînement passait dans les multiplications du réseau. Seule cette partie est donc en C, compilée en WebAssembly avec les instructions SIMD du processeur :

- toutes les couches se ramènent à un produit de matrices, calculé par blocs de 4 × 8 qui tiennent dans les registres ;
- les poids sont recopiés par panneaux pour rester dans le cache ;
- une seconde variante utilise les multiplications-additions fusionnées (FMA) si le navigateur les accepte.

Mesures sur un portable (Core i5-8265U), avant et après :

| | Version Python | Cette version |
|---|---|---|
| Cours, réseau par défaut, 20 epochs | 28 s | 3 s |
| Cours, LeNet2 | 82 s | 6 s |
| Cours, MLP | 93 s | 3 s |
| Cours, MINICNN | 123 s | 8 s |
| Entraînement par récompenses | 650 décisions/s | 5 200 décisions/s |
| Entraînement par imitation | 610 décisions/s | 4 300 décisions/s |
| Jeu 3D, objets dessinés par image | 70 | 18 |

## Version Python

`version-python` contient la version d'origine, inchangée. Elle se lance avec `version-python/lancer.bat` (Python 3 nécessaire) et s'ouvre sur `http://127.0.0.1:8000`, accessible uniquement depuis votre PC.

## Bibliothèque utilisée

[three.js](https://threejs.org), licence MIT (`src/vendor/three-LICENSE.txt`).
