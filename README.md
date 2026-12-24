# DISSONANCE — paroles & accords

Le carnet de chansons de DISSONANCE. Les paroles, les accords au bon endroit, la
transposition en un clic, les setlists de répèt' et de concert. Ça marche sur
téléphone, ça s'installe comme une app, et **ça fonctionne sans réseau** — parce
que les caves de répétition n'ont jamais eu de 4G.

👉 **[Ouvrir le carnet](https://niclaeysthomas-ctrl.github.io/carnet-accords/)**

## Pour les copains du groupe

1. Ouvre le lien ci-dessus sur ton téléphone.
2. Menu du navigateur → **« Ajouter à l'écran d'accueil »**. Voilà, c'est une app.
3. Écris tes chansons. Elles restent sur ton téléphone, personne d'autre n'y touche.
4. Pour en envoyer une : menu **⋯** → **Partager un lien**. La chanson entière
   tient dans l'adresse — celui qui clique l'ajoute à son carnet d'un bouton.
   Pas de compte, pas d'inscription, rien.

> **Important :** envoyer le lien de l'app ne partage *pas* tes chansons. Elles
> restent sur ton téléphone. Pour que tout le groupe les voie, il faut les
> mettre dans le répertoire commun — c'est expliqué dans l'app, onglet
> **Mode d'emploi → Partager au groupe**.

## Écrire une chanson

Quatre règles, et c'est tout :

```
## Couplet 1
[Am]Le texte va comme ça, [F]l'accord tombe sur la syllabe
[C]où tu le places dans la [G]ligne

## Refrain
> doucement, voix seule la première fois
[F]Refrain [C]refrain [G]refrain

## Pont
Am  F  C  G
```

| Syntaxe | Effet |
|---|---|
| `[Am]` | Un accord, collé à la syllabe où il tombe |
| `## Refrain` | Un titre de partie |
| `> doucement` | Une indication pour le groupe (nuance, arrangement) |
| `Am  F  C  G` | Une ligne d'accords seuls — reconnue toute seule |

**Déjà écrite ailleurs ?** Ne retape rien : l'éditeur sait lire le format
courant — les accords sur une ligne, les paroles en dessous — et replacer
chaque accord sur sa syllabe (bouton *Coller une feuille*, ou simplement
coller dans la zone de texte).

L'aide est aussi dans l'app, en haut de l'écran : **Mode d'emploi**. Elle a deux
onglets — *Écrire une chanson* pour la syntaxe, et *Partager au groupe* pour
savoir qui voit quoi. Tout ce qui est expliqué ici est là-bas aussi, pour que
personne n'ait besoin de passer par GitHub.

## Ce qu'il y a dedans

- **Transposition** à la volée (− / +), sans toucher au texte ; « Figer » dans le
  menu ⋯ réécrit les accords pour de bon.
- **Capo** : bascule entre les accords qui *sonnent* et ceux que tu *plaques*.
- **Diagrammes de guitare** calculés pour n'importe quel accord, positions
  ouvertes quand elles existent, barrés sinon. **Clique un accord** dans les
  paroles : jusqu'à trois façons de le plaquer, et les notes en clair.
- **Défilement automatique** à vitesse réglable, pour jouer sans lâcher
  l'instrument.
- **Métronome** au tempo de la chanson.
- **Setlists** ordonnées, avec précédent / suivant pendant le concert,
  **minutage** du set, notes de la soirée, partage par lien, et **impression**
  en classeur (page de garde + un morceau par page).
- **Pistes audio** : enregistrement au micro (décompte de 4 temps, clic du
  métronome en option, vumètre), import de fichiers, étiquettes, repères posés
  dans la prise, lecture ralentie **sans changer la hauteur**.
- **Version de référence** par chanson, déposée dans [`audio/`](audio/) :
  tout le groupe l'entend dans l'app, et peut la garder hors-ligne.
- **Studio multipiste** : plusieurs voies sur une même ligne de temps, avec
  muet / solo / volume / panoramique, vumètres et calage au centième de seconde.
  Pour chacune : forme d'onde, zoom, sélection, boucle A/B, **coupes et fondus**
  avec annuler/refaire, extraction en nouvelle piste — sans jamais abîmer
  l'original.
- **Grille des mesures** au tempo de la chanson, avec aimantation et métronome :
  on choisit « 2 mesures », pas « 5,1 s ».
- **Transposition** : une instru dans la mauvaise tonalité se remonte ou se
  descend de douze demi-tons, **sans que la durée bouge**.
- **Calage du tempo** : on choisit un passage, on dit combien de mesures il
  devrait faire, et l'instru se cale — **sans que la hauteur bouge**.
- **Effets** par voie : égaliseur trois bandes, compression et réverbe, tous
  natifs — et ils partent tels quels dans le mixage.
- **Mixage** : toutes les voies en un seul fichier, volumes, panoramiques,
  muets et solos compris — et il prévient plutôt que de corriger en douce.
- **Sorties compressées** : ~11 fois plus légères qu'un WAV, au prix d'un
  encodage en temps réel. Décochable dans ⚙.
- **Projet de studio gardé** : l'arrangement — voies, montages, décalages,
  console, grille — se rouvre tel qu'on l'a laissé.
- **Overdub et comping** : enregistrer au micro par-dessus les voies qui jouent,
  décompte d'une mesure, latence rattrapée (mesurable en quatre clics) — et en
  boucle, chaque tour devient un passage dont on garde le meilleur bout.
- **Lien de l'instru** sur la chanson, et glisser-déposer du fichier audio
  directement sur le panneau des pistes.
- **Accordeur** intégré : il écoute la corde et dit de combien tu es à côté,
  en standard, drop D, drop C ou DADGAD. Toucher une pastille de corde fixe
  la cible, pour les accordages qui partent de loin.
- **Mode scène** : paroles en grand, écran qui ne s'éteint pas.
- **Impression** propre en A4 pour les pupitres.
- **Hors-ligne** complet, et **export / import** en `.json` pour les sauvegardes.

## Le répertoire du groupe

Les chansons communes vivent dans [`repertoire.json`](repertoire.json), versionné
ici. Elles apparaissent dans l'app sous l'onglet **Répertoire du groupe**, en
lecture seule — chacun peut en faire sa copie pour la bidouiller dans son coin.

Trois façons d'en ajouter une :

- depuis l'app : menu **⋯** → **Proposer au répertoire du groupe** (ça ouvre une
  issue GitHub toute remplie, il n'y a plus qu'à envoyer) ;
- directement sur GitHub : éditer `repertoire.json` dans le navigateur et faire
  une pull request ;
- en local : modifier le fichier et pousser.

Le format d'une entrée :

```json
{
  "id": "un-identifiant-unique",
  "titre": "Le titre",
  "auteur": "Qui l'a écrite",
  "cle": "Am",
  "bpm": "92",
  "capo": 0,
  "tags": ["concert", "nouvelle"],
  "contenu": "## Couplet 1\n[Am]Les paroles avec les [F]accords"
}
```

Attention aux `\n` : dans du JSON, les retours à la ligne s'écrivent comme ça.

## Et les pistes audio ?

Au même endroit, en pire : dans le navigateur (IndexedDB), et **pas dans
l'export `.json`** — ce sont des fichiers, pas du texte. Pour garder une prise,
il faut l'exporter une par une (menu ⋯ de la piste). Compter ~1 Mo la minute.

## Travailler une instru

**Ce que tu fais là reste.** L'arrangement est gardé tout seul : tu fermes, tu
reviens, tout est là — les voies, les montages, les décalages, la console, la
grille. Le panneau des pistes affiche le résumé et un bouton **🎛 Studio** qui
rouvre le projet directement.

Trois choses distinctes, et ça évite bien des malentendus : une **piste** est un
fichier audio, jouable partout dans l'app ; un **projet** est un arrangement ;
et **Enregistrer** est le pont entre les deux. Un montage ne s'écrit jamais sur
la piste elle-même — sinon le lecteur du bas, celui qui sert en cave, jouerait
une autre version que le studio.

**Ton refrain en boucle, d'un clic.** Les parties de ta chanson — les
`## Refrain` de tes paroles — se posent sur la ligne de temps : tête de lecture
au bon endroit, **+ Poser une partie**, choisis-la. Elle s'affiche en trait vert
nommé sur chaque voie, et **cliquer son nom la met en boucle** et lance la
lecture. C'est le seul endroit où cette app bat un vrai logiciel de studio :
aucun autre ne lit tes paroles.

**Pour que ça sonne.** Le bouton **≋** d'une voie ouvre cinq réglages : grave,
médium, aigu, **compression** et **réverbe**. La compression est une simple
dose — c'est elle qui fait tenir une voix en place, et c'est le plus grand écart
audible entre un enregistrement et une maquette. Tout s'entend tout de suite et
part tel quel dans le mixage.

**Une instru dans la mauvaise tonalité ?** Menu de la voie → **Transposer…**,
puis − ou + par demi-ton. La hauteur bouge, **la durée ne bouge pas** — donc tes
coupes, tes décalages et tes passages de prises restent valables. Une nouvelle
piste est créée et la voie bascule dessus ; l'originale reste dans la chanson.

**Pas le bon tempo ?** Menu de la voie → **Caler le tempo…**. Choisis un passage
sur l'onde, dis combien de mesures il devrait faire, et tout se cale — la durée
change, la hauteur non. Tes coupes, tes repères et tes passages de prises
suivent automatiquement.

Compte une dizaine de secondes par minute de son. Et sache que le procédé se
tient bien jusqu'à quatre ou cinq demi-tons : au-delà, la matière se dédouble un
peu sur les attaques.

Le menu **⋯** du studio sert à sortir le travail : **Mixer toutes les voies en
une piste** rend l'ensemble en un seul fichier — volumes, panoramiques, muets et
solos compris, et seulement le passage choisi s'il y en a un. Si le résultat
sature, l'app te dit de combien et te demande s'il faut le ramener sous 1 ;
si tu refuses, elle te dit combien d'échantillons sont écrêtés. Elle ne touche
jamais à ton niveau sans demander.

On y trouve aussi **repartir de zéro** : l'arrangement part, les pistes restent.

Le studio s'ouvre depuis le menu **⋯** d'une piste, ou depuis le bouton 🎛 du
lecteur. **+ Ajouter une voie** empile les autres pistes de la chanson sur la
même ligne de temps : l'instru en dessous, la voix au-dessus. Chaque voie a son
**M** (muette), son **S** (n'écouter que celle-là), son volume, son panoramique,
et ses **◀ ▶** qui la calent au centième de seconde — c'est ce qui fait tomber
une voix juste sur une instru.

La voie qu'on touche devient la voie **active** : c'est elle que tout le reste
travaille.

**Enregistrer par-dessus.** `⏺` lance une prise pendant que les voies jouent —
avec la grille, un décompte d'une mesure la précède. **Mets un casque** : sinon
le micro réenregistre l'instru, et tu te retrouves avec elle deux fois, un peu
décalée.

Ce que tu entends sort déjà en retard, donc tu joues en retard : `⚙` règle la
latence à rattraper, et *Mesurer la latence* la trouve toute seule en envoyant
quatre clics et en regardant où ils reviennent dans l'enregistrement. La prise
devient une piste de la chanson et une voie calée au bon endroit ; `◀ ▶`
rattrapent le reste au centième de seconde.

**Plusieurs fois de suite, puis on choisit.** Avec `🔁` et un passage choisi,
`⏺` tourne en boucle : tu chantes cinq fois, et tu obtiens une voie *Prises (5)*.
`◀ Passage 2 / 5 ▶` choisit celui qu'on regarde, **Tout** le met sur toute la
boucle, et **Prendre ici** ne le met que sur le morceau sélectionné sur l'onde —
le début du passage 3, la fin du passage 1. Les numéros peints sur l'onde disent
d'où vient chaque bout, `↶` défait tout, et **Enregistrer** aplatit le résultat
en une piste.

Les passages ne sont pas cinq fichiers : c'est un seul enregistrement dont on
prend des tranches. Dix prises ne coûtent pas dix fois plus de mémoire.

**La grille, d'abord.** `⊞ Grille` trace les temps et les mesures au tempo de la
chanson (corrigeable sur place). **Commence par *Caler la mesure 1*** : elle pose
le premier temps sous la tête de lecture, parce qu'un morceau démarre rarement
pile à 0:00 — et une grille mal calée est pire que pas de grille. Ensuite 🧲
aimante tes gestes sur le temps, et la sélection se lit en mesures. `♩ clic`
donne le métronome pendant la lecture. `⇄` fait glisser les voies pour les caler
au lieu de choisir un passage.

| Bouton | Ce qu'il fait |
|---|---|
| **✂ Couper** | Le passage choisi disparaît, le reste se recolle |
| **Garder** | Il ne reste que le passage choisi |
| **Fondu ↗ / ↘** | Le son monte depuis le silence, ou y redescend, sur le passage choisi |
| **↶ / ↷** | Annuler, refaire (aussi ⌘Z et ⇧⌘Z) |
| **Extraire** | Le passage choisi devient une nouvelle piste |
| **Enregistrer** | Le montage de la voie active devient une nouvelle piste |

Rien de tout ça ne touche au fichier : le montage est une liste de segments qui
pointent vers lui, donc annuler est gratuit et l'originale reste dans la liste.
Les deux sorties se font **au volume d'origine** : les curseurs de la console
servent à s'écouter, pas à graver un niveau.
Tant que le montage n'est pas enregistré, le bandeau orange le dit et fermer
demande confirmation. Les **repères** disparaissent dès qu'un montage commence —
ils sont posés sur l'originale, donc faux dès la première coupe.

Pour l'instru elle-même : colle son lien dans l'éditeur de la chanson (champ
*Lien de l'instru*) — le bouton `♫ instru` l'ouvrira — et **dépose le fichier
audio** sur le panneau des pistes quand tu l'as. L'app ne télécharge rien
depuis YouTube : une page servie par GitHub Pages n'a pas accès au flux audio
d'une vidéo, et ce n'est pas ce que le site autorise.

**Le poids :** les sorties du studio sont compressées par défaut — environ
1 Mo la minute au lieu de 10. En échange l'encodeur tourne **en temps réel** :
une maquette de trois minutes demande trois minutes, page ouverte. La case
*Compresser ce qui sort du studio* (⚙ dans le studio) permet de revenir au WAV,
immédiat et sans perte.

Le format suit le navigateur : **mp4/AAC** depuis un iPhone, lisible partout ;
**webm/Opus** depuis Chrome, que les vieux Safari ne lisent pas. Pour un fichier
à envoyer au groupe depuis un ordinateur, décoche la compression.

Les réglages affichent le total gardé sur l'appareil ; vide ce qui ne sert plus.

## Où sont mes chansons ?

Dans le navigateur de ton téléphone (`localStorage`), pas sur un serveur. Donc :

- personne d'autre ne les voit tant que tu ne partages pas ;
- si tu vides les données du navigateur, elles partent avec ;
- **exporte de temps en temps** : Réglages → *Exporter tout (.json)*.

## Faire tourner l'app en local

Aucune dépendance, aucun build. Un serveur statique suffit :

```bash
python3 -m http.server 8000
```

Puis `http://localhost:8000`. (En `file://` le service worker ne se lance pas,
le reste fonctionne.)

## Sous le capot

HTML, CSS et JavaScript, sans framework ni dépendance — pour que ça soit encore
réparable dans cinq ans.

| Fichier | Rôle |
|---|---|
| `chords.js` | Lecture des accords, transposition, calcul des diagrammes |
| `app.js` | Données, sauvegarde, analyse du texte, rendu, partage |
| `views.js` | Routeur, bibliothèque, écran de lecture, défilement, métronome |
| `views2.js` | Éditeur, setlists, réglages, aide, import |
| `audio.js` | Pistes : stockage IndexedDB, enregistrement micro, formats |
| `views3.js` | Panneau des pistes, enregistreur, lecteur, fiche d'accord |
| `studio.js` | Le studio : décodage, forme d'onde, sélection, boucle, export WAV |
| `accordeur.js` | Détection de hauteur et écran de l'accordeur |
| `conversion.js` | Lecture des feuilles d'accords à l'ancienne, tonalité devinée |
| `boot.js` | Démarrage, répertoire du groupe, service worker |
| `repertoire.json` | Le répertoire partagé |
| `audio/` | Les versions de référence du groupe |

## Mettre l'app à jour

Les fichiers sont appelés avec un `?v=` dans `index.html`, et `sw.js` porte le
même numéro. **Les deux doivent rester synchronisés** : c'est ce qui fait que
le groupe reçoit vraiment la nouvelle version au lieu de garder l'ancienne en
cache. Un changement de code = on monte le numéro aux deux endroits.

## La suite

Ce qui est prévu, et dans quel ordre : [ROADMAP.md](ROADMAP.md) — enregistrement
audio, pistes attachées aux chansons, accordeur, mode scène.

## Licence

MIT — voir [LICENSE](LICENSE). Le code est libre ; les chansons que vous y
mettez restent les vôtres.
