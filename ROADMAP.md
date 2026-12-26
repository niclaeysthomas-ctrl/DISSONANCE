# Feuille de route — le carnet de DISSONANCE

L'idée : que chaque étape soit utilisable le jour où elle sort, et qu'aucune
n'oblige à tout refaire derrière. On avance dans l'ordre, on s'arrête quand
ça suffit.

---

## ✅ Étape 0 — Les bases (en ligne)

Ce qui marche déjà : paroles avec accords à la syllabe, parties et indications
scéniques, transposition et capo à l'affichage, diagrammes de guitare calculés,
défilement automatique, métronome, setlists ordonnées, impression A4, partage
par lien, répertoire commun versionné, hors-ligne complet, installable.

---

## ✅ Étape 1 — S'enregistrer dans l'app

*En ligne.* Le navigateur sait enregistrer le micro, on n'a eu besoin de personne.

- Bouton **micro** sur une chanson : décompte de 4 temps, vumètre, puis ça tourne.
- Plusieurs prises par chanson, datées, renommables, supprimables.
- Lecteur : lecture / pause, position, **vitesse ralentie** sans changer la
  hauteur (pour repiquer un passage).
- Enregistrer **avec le métronome** dans le casque.
- Tout reste sur l'appareil (IndexedDB) : ça marche hors-ligne, rien n'est
  envoyé nulle part.

**À savoir :** environ **1 Mo par minute**. Le navigateur accepte facilement
plusieurs centaines de Mo — soit des heures de prises. Mais comme les paroles :
c'est sur ton téléphone, donc à exporter de temps en temps.

---

## ✅ Étape 2 — Importer et ranger l'audio

*En ligne.*

- Déposer un fichier existant (`.m4a`, `.mp3`, `.wav`) depuis le téléphone ou
  l'ordi : la maquette du studio, un enregistrement de répète.
- Étiqueter chaque piste : *idée · maquette · répète · live · référence*.
- Un lecteur qui **reste en bas de l'écran** pendant qu'on lit les paroles.
- Des **repères** calés sur les parties : sauter directement au refrain.

---

## ✅ Étape 3 — Faire circuler l'audio, sans serveur

*En ligne.* L'export d'une piste en fichier, et la **version de référence**
déposée dans `audio/` : elle s'affiche en tête des pistes de la chanson, se lit
en ligne, et le bouton ⤓ la range sur l'appareil pour la cave de répète.

- **Exporter une prise** en fichier : ça part dans la conversation du groupe.
- **Version de référence dans le dépôt** : une ou deux par chanson, en format
  léger, commitées comme les paroles. Tout le monde les a dans l'app, même
  hors-ligne, et les corrections suivent.

**Les limites, franchement :** le dépôt est public, donc une référence déposée
là est écoutable par n'importe qui. Et il y a un plafond (~1 Go en tout). Donc
oui pour les versions abouties qu'on assume, non pour les brouillons.

---

## ☁️ Étape 4 — La vraie synchronisation (seulement si besoin)

Pour que les prises de chacun arrivent automatiquement chez les autres, il faut
un endroit où les déposer. C'est la seule étape qui demande un compte et un peu
d'argent.

- **Stockage privé** (Cloudflare R2, Supabase) : chacun enregistre, tout le
  monde reçoit. Quelques euros par mois à notre échelle, et un accès privé —
  plus rien de public.
- **Ou rien** : on reste au fichier envoyé à la main.

Mon conseil : ne pas y toucher avant d'avoir vécu avec les étapes 1 à 3, qui
sont maintenant toutes en ligne. Il y a de bonnes chances que ça suffise.

---

## 🎸 Étape 5 — Le confort de musicien

Premier lot en ligne :

- ✅ **Accordeur** intégré. Détection par autocorrélation, avec le garde-fou
  qui compte : on retient la période la plus courte parmi les sommets
  équivalents, sinon l'octave du dessous est lue à la place de la note.
  Juste au cent près sur les six cordes à vide.
- ✅ **Mode scène** : plus que les paroles, en grand, l'écran qui reste allumé
  (Wake Lock) et une barre flottante pour le défilement.
- ✅ **Partage d'une setlist** par lien : elle part avec ses chansons et son
  ordre.

- ✅ **Minutage de setlist** : la durée se saisit sur la chanson, ou se devine
  d'après la plus longue prise. Le total le dit quand il est incomplet —
  « au moins 42 min · 2 sans durée » vaut mieux qu'un chiffre faux.
- ✅ **Qui fait quoi** : une ligne sur la chanson, visible sous le titre et sur
  le papier.
- ✅ **Impression d'une setlist** : page de garde avec l'ordre et le minutage,
  puis un morceau par page.
- **Qui fait quoi** : voix, solos, chœurs, notés sur la chanson.
- **Historique** : revoir une version précédente d'un texte.
- **Minutage fin** : le temps de parole entre les morceaux, pour caler un set
  sur la durée imposée par la salle.
- **Export PDF** du répertoire entier (la setlist, elle, s'imprime déjà).

---

## 🎛 Étape 6 — Le studio

Travailler l'audio dans l'app, sans logiciel à côté. Chaque lot est utilisable
le jour où il sort ; rien n'oblige à refaire le précédent.

### ✅ 6.1 — L'instru entre dans la chanson

*En ligne.* L'app ne télécharge pas et ne téléchargera pas une vidéo : une page
servie par GitHub Pages n'a pas accès au flux audio de YouTube (pas d'URL
publique, pas d'en-têtes CORS), et ce serait contraire aux conditions du site.
Donc on sépare les deux gestes :

- **Lien de l'instru** sur la chanson : un bouton `♫ instru` dans la barre et
  une ligne dans le panneau des pistes. Le lien ouvre la page, rien de plus.
- **Le fichier**, lui, se dépose : glisser-déposer sur le panneau des pistes,
  ou le bouton « Importer un fichier ». C'est là que commence le travail.
- Étiquette **instru** à côté de *idée · maquette · répète · live · référence*.
- **Boucle** sur le lecteur du bas, pour jouer par-dessus sans relancer.

### ✅ 6.2 — La forme d'onde et la sélection

*En ligne.* La brique qui débloque tout le reste : sans sélection, pas de coupe
et pas de montage. Écrit à la main en canvas, sans bibliothèque, pour que le
hors-ligne reste entier.

- **Onde dessinée** depuis un résumé min/max précalculé (une valeur par tranche
  de 256 échantillons) : 4 minutes s'affichent sans relire 10 millions de
  valeurs à chaque image. Zoomé serré, on relit les vrais échantillons.
- **Sélection** au doigt ou à la souris, **zoom** à deux doigts ou ctrl+molette,
  **aperçu** en haut avec la fenêtre visible, qu'on déplace.
- **Lecture de la sélection**, en **boucle A/B** si on veut.
- **Repères** posés à la tête de lecture, nommés d'après les parties (`## Refrain`).
- **Extraire** un passage : ça crée une **nouvelle piste** à côté. Le fichier
  d'origine n'est jamais modifié — c'est ce qui rend l'erreur sans gravité.

**Ce qu'il faut savoir :** un extrait est écrit en WAV, soit environ
**10 Mo par minute** (contre 1 Mo pour une prise au micro). Toutes les apps du
même domaine partagent un seul quota d'environ 1 Go : extraire, oui, mais en
gardant un œil sur le poids total affiché dans les réglages.

### ✅ 6.3 — Les coupes, non destructives

*En ligne.* Le montage est une **liste de segments** qui pointent vers la piste
décodée : `{ début, fin, fondu }`. Couper, c'est réécrire la liste — le fichier
n'est jamais modifié, et l'annulation ne coûte rien puisqu'il suffit de rejouer
une liste précédente.

- **Couper** : le passage choisi disparaît, le reste se recolle.
- **Garder** : il ne reste que le passage choisi.
- **Fondu ↗ / ↘** : le son monte depuis le silence, ou y redescend, exactement
  sur le passage choisi. Un passage porte l'un ou l'autre, pas les deux.
- **↶ / ↷** et ⌘Z / ⇧⌘Z, sans limite de profondeur : l'historique ne stocke que
  des listes de nombres.
- Le bandeau dit ce qui a disparu — « Monté : 0:06 sur 0:08 · 2,0 s enlevées ·
  1 fondu » — et prévient tant que ce n'est **pas encore enregistré**. Fermer
  sans enregistrer demande confirmation.
- **Enregistrer** : ce qu'on entend devient une nouvelle piste. **Extraire**
  reste le raccourci pour sortir un seul passage sans toucher au montage. Dans
  les deux cas l'originale reste dans la liste.

**Deux choix assumés.** Le montage vit le temps de la séance : il n'est pas
rangé sur la piste, parce que le lecteur du bas, lui, jouerait toujours le
fichier d'origine — deux vérités pour une même piste, c'est le genre de piège
qu'on regrette. Et les **repères disparaissent dès qu'un montage commence** :
ils sont posés sur l'originale, donc faux dès la première coupe. On les repose
sur la piste enregistrée.

**Ce que ça coûte en mémoire.** Tant que rien n'est monté, l'app ne garde qu'un
tampon. À la première coupe elle en tient deux : la source et le rendu, soit
~21 Mo par minute de stéréo chacun. Sur une piste de dix minutes, c'est lourd
pour un téléphone — travailler sur un extrait plutôt que sur l'album entier.

### ✅ 6.4a — Le multipiste et la console

*En ligne.* Plusieurs **voies** empilées sur une ligne de temps commune.

- **+ Ajouter une voie** : n'importe quelle piste de la chanson. Chacune garde
  son propre montage ; couper sur l'une ne touche pas les autres.
- **M** (muette), **S** (n'écouter que celle-là), **volume**, **panoramique** —
  en direct sur le graphe audio, sans relancer la lecture.
- **Décalage** : ◀ ▶ au centième de seconde, « caler le début sur la tête de
  lecture », « remettre au début ». C'est ce qui aligne une voix sur une instru.
- La voie **active** est celle qu'on touche ; c'est elle que Couper, Garder,
  les fondus, Extraire et Enregistrer travaillent. Son nom est rappelé dans le
  bandeau orange.

**Le changement de moteur.** Jusqu'ici le montage était rendu dans un tampon
pour être écouté — une copie de plus par voie, soit ~21 Mo par minute de
stéréo. Au-delà de deux voies c'était intenable. Désormais **rien n'est rendu
pour écouter** : chaque segment est programmé comme sa propre source Web Audio,
à son instant, avec sa rampe de fondu. Une voie ne coûte plus que sa source
décodée. Le rendu en tampon ne sert plus qu'à l'export.

Effet de bord heureux : la **boucle A/B** est devenue exacte. Les itérations
sont posées à l'avance sur l'horloge audio — mesuré sur une grille de 2,000 s,
sans dérive ni trou — au lieu d'être relancées par un minuteur.

### ✅ 6.4b — L'overdub

*En ligne.* **⏺** enregistre une prise pendant que les voies jouent. Avec la
grille, un **décompte d'une mesure** précède la prise ; la lecture démarre pile
à la fin du décompte, posée sur l'horloge audio.

Le vrai problème n'est pas de capter le micro, c'est le **retard**. Ce qu'on
entend sort déjà en retard, donc on joue en retard, donc la prise tombe trop
tard. Le studio la remonte de la latence réglée.

**La mesure.** ⚙ → *Mesurer la latence* enregistre vraiment, **par le même
chemin qu'une prise**, pendant que quatre clics sortent à des instants connus :
l'écart entre l'instant d'émission et l'endroit où le clic se retrouve dans
l'enregistrement est exactement ce qu'il faut rattraper. C'était la bonne forme
plutôt que de sonder le micro à la minuterie — les minuteurs sont bridés dès que
la page passe en arrière-plan, et surtout ça ne mesurerait pas le décalage
propre de l'enregistreur, qui compte autant que l'air entre le haut-parleur et
le micro.

En boucle fermée (sortie renvoyée directement dans l'entrée), la mesure donne
**70 ms, sur 4 clics, avec 0 ms d'écart entre eux** : c'est le temps de
l'encodeur seul. Sur un appareil réel s'y ajoutent la sortie, l'air et l'entrée.

**Vérification de bout en bout :** un transitoire situé à 3,889 s de l'instru,
réenregistré puis reposé par le studio, retombe à 3,890 s. **1 ms d'écart.**

- La prise devient une **vraie piste** de la chanson, en format compressé
  (~0,8 Mo la minute, pas 10), et une voie calée au bon endroit.
- Si la prise devait commencer avant zéro, son début est **rogné** plutôt que
  de mentir sur son calage.
- Le niveau d'entrée est affiché pendant la prise, et ◀ ▶ rattrapent au
  centième de seconde ce que la mesure n'a pas pris.

**Au casque.** Sans casque, le micro réenregistre ce qui joue : on se retrouve
avec l'instru deux fois, un peu décalée. C'est dit dans les réglages.

**Pas encore fait :** s'entendre soi-même pendant la prise.

### ✅ 6.4c — Le comping

*En ligne.* Avec 🔁 et un passage choisi, **⏺ tourne en boucle** : on chante
cinq fois d'affilée, puis on choisit.

L'astuce qui rend tout simple : on ne fait **pas** cinq enregistrements. On en
fait **un seul**, et les passages n'en sont que des tranches. Le passage k
commence à `preRoll + latence + k·L` dans la source — le décompte, le retard,
et k tours de boucle. Dix prises ne coûtent donc pas dix fois plus de mémoire,
et surtout : **un comp n'est rien d'autre qu'un montage** sur cette source. La
lecture, le dessin, l'annulation et l'export marchaient déjà.

- **◀ Passage 2 / 5 ▶** choisit, sans rien changer — écouter un passage ne doit
  pas détruire l'assemblage en cours.
- **Tout** met le passage choisi sur toute la boucle.
- **Prendre ici** ne le met que sur le morceau choisi sur l'onde. C'est le
  comping : le début du passage 3, la fin du passage 1.
- Les **numéros peints sur l'onde** disent d'où vient chaque bout.
- Tout passe par ↶, et **Enregistrer** aplatit le comp en une piste.

La longueur ne bouge jamais : on remplace un morceau par le même morceau d'une
autre prise. C'est ce qui garantit qu'un comp reste calé sur la boucle.

**Vérifié avec un micro qui monte en fréquence**, pour que chaque passage soit
reconnaissable à l'oreille de la machine : trois passages à 336, 434 et 536 Hz ;
un comp « passage 3 puis passage 1 » aplati donne **exactement 2,500 s**, avec
536 Hz sur la première moitié et 384 Hz sur la seconde — soit précisément la
seconde moitié du passage 1. Et en boucle fermée, les trois passages tombent au
même échantillon près : **0 ms d'écart** entre leurs transitoires.

### ✅ 6.5 — La grille, les mètres et le confort

*En ligne.* La ligne de temps parlait en secondes ; un musicien pense en
mesures. Le `bpm` de la chanson était déjà saisi — il sert maintenant à autre
chose qu'au métronome.

- **⊞ Grille** : les temps et les mesures tracés sous l'onde, une règle numérotée
  au-dessus. Le tempo et le nombre de temps par mesure se corrigent sur place
  (une instru trouvée ailleurs n'est pas au tempo de la chanson).
- **Caler la mesure 1** pose le premier temps sous la tête de lecture. À faire
  en premier : un morceau commence rarement pile à 0:00, et une grille mal calée
  est pire que pas de grille.
- **🧲 Aimant** : la sélection, la tête de lecture et le calage des voies
  tombent sur le temps. La durée choisie se lit alors « 2,5 s · 1 mesure ».
- **♩ Clic** pendant la lecture, posé sur l'horloge audio comme les segments —
  mesuré à 0,625 s d'écart exact à 96 bpm, sans flottement.
- **⇄** : glisser une voie pour la caler, au lieu de choisir un passage. Le
  début de la voie s'aimante sur le temps.
- **Vumètres** par voie et sur la sortie, et **témoin de saturation**.
- **Dupliquer une voie** : la source décodée est partagée, donc une voie en
  double ne coûte pas un octet de plus.
- La vue **suit la tête de lecture** quand on est zoomé, par pages.
- Le **poids des pistes** de la chanson est affiché en haut du studio.

**Une limite assumée.** Le témoin de saturation regarde une fenêtre d'analyse
par image : un transitoire très court peut lui échapper. Le contrôle exact est
fait **à l'export**, où chaque échantillon passe sous les yeux — le message dit
alors combien ont été écrêtés.

**Et un choix à connaître.** *Extraire* et *Enregistrer* sortent le son **au
volume d'origine** : les curseurs de la console servent à s'écouter, pas à
graver un niveau. Sinon, rejouer le fichier obtenu avec le même curseur
l'atténuerait deux fois. C'est le mixage (6.6) qui prendra les faders en compte.

### ✅ 6.6 — Le projet qui se rouvre

*En ligne.* Jusqu'ici l'arrangement mourait avec la séance : on pouvait monter
cinq passages, fermer, et tout perdre. C'était le dernier gros manque.

**La décision, d'abord.** Un montage ne va PAS sur la piste. Le ranger là
donnerait deux vérités pour un même morceau, puisque le lecteur du bas, lui,
jouerait toujours le fichier d'origine — et c'est ce lecteur qui sert en cave.
Donc trois objets distincts, et c'est tout :

| | |
|---|---|
| une **piste** | un fichier audio, jouable partout dans l'app |
| un **projet** | un arrangement : voies, montages, décalages, console, grille |
| **Enregistrer** | le pont : le projet produit une piste |

- **Une chanson a au plus un projet.** Ouvrir le studio le rouvre ; si on y
  entre par une piste qui n'y est pas, elle est ajoutée comme voie.
- **Rien à enregistrer à la main** : chaque changement part tout seul, un peu
  plus tard pour ne pas écrire dix fois pendant un glissement. La confirmation
  de fermeture a donc disparu — elle n'avait plus rien de vrai.
- Le panneau des pistes affiche le résumé (**🎛 Projet de studio : 2 voies ·
  1 montée**) et un bouton **Studio** qui ouvre sans passer par une piste.
- **Repartir de zéro** efface l'arrangement ; les pistes restent.
- Une piste supprimée entre-temps est **signalée**, pas devinée : le reste du
  projet s'ouvre et un message dit combien de voies manquent.

Ce qui est stocké n'est que des nombres et des renvois vers les pistes —
quelques kilo-octets, jamais d'audio en double — dans un nouveau magasin
IndexedDB à côté des prises.

**La migration.** La base passe en version 2. Éprouvée sur une vraie base v1 :
la prise, son blob, ses repères et l'index par chanson sont intacts après la
montée de version.

**Deux défauts trouvés en chemin, et le second comptait.** Une sauvegarde
différée pouvait réécrire le projet juste après sa suppression — le minuteur
est maintenant coupé avant d'effacer. Surtout, l'aide d'accès à la base
renvoyait **l'objet de requête** au lieu de `undefined` quand l'enregistrement
n'existait pas : toute absence ressemblait à une présence. Le défaut était là
depuis le début, sur les pistes comme sur les projets.

### ✅ 6.7 — Le mixage

*En ligne.* **Mixer toutes les voies en une piste** (menu ⋯). Le graphe est
reconstruit à l'identique dans un `OfflineAudioContext` — mêmes volumes, mêmes
panoramiques, mêmes muets et solos, mêmes décalages, mêmes montages, mêmes
fondus — puis rendu plus vite que le temps réel.

Un seul chemin de code pose les segments, pour le direct comme pour le rendu :
c'est la seule façon d'être sûr que le fichier sonne comme ce qu'on a entendu.
Avec un passage choisi, le mixage ne couvre que ce passage.

**La saturation est posée en question, jamais corrigée en douce.** Si la crête
dépasse 1, l'app dit de combien et demande s'il faut la ramener sous 1. Si on
refuse, le fichier part écrêté — et le message dit exactement combien
d'échantillons l'ont été. Toucher à son niveau sans demander, ou livrer un
fichier abîmé sans le dire, sont deux façons de perdre sa confiance.

**Vérifié en mesurant le fichier produit :** deux voies, la seconde décalée de
100 ms, à 50 % de volume et à droite toute. Dans le mixage rendu, la corrélation
retrouve un décalage de **100 ms exactement** et un rapport de niveau de 0,53
pour 0,50 demandés. Voie coupée : le canal gauche tombe à **zéro**. Saturation
forcée à quatre voies : question posée avec la crête réelle (2,53), refus →
3902 échantillons écrêtés annoncés, acceptation → crête à **0,990**.

### ✅ 6.7b — La compression des sorties

*En ligne.* Un WAV pèse ~10,6 Mo la minute ; une maquette de trois minutes
mangeait 32 Mo d'un quota d'environ 1 Go partagé avec toutes les autres apps.
Les sorties du studio — extraits, montages, mixages — sont maintenant
compressées : **×11,8 mesuré**, 1,4 Mo tombent à 120 Ko.

**Le chemin que j'ai écarté.** Je t'avais annoncé WebCodecs comme le plus
propre. Il ne tient pas à l'examen : `AudioEncoder` ne rend que des paquets
bruts, sans conteneur. Il aurait fallu écrire un muxer **par plateforme** — Ogg
pour l'Opus, que Safari ne lit pas, et MP4 pour l'AAC. Beaucoup de code fragile,
difficile à vérifier, pour gagner de l'attente.

**Ce qui est fait à la place :** le même encodeur que les prises
(`MediaRecorder`), donc un format que l'app sait forcément relire. Le tampon
rendu est rejoué dans un contexte dont la seule sortie est l'enregistreur —
compresser ne fait donc aucun bruit.

**Le prix, assumé et affiché :** l'encodeur travaille **en temps réel**. Trois
minutes de maquette demandent trois minutes, page ouverte, avec l'avancement à
l'écran. Une case à cocher dans ⚙ permet de revenir au WAV, immédiat et sans
perte — et c'est le bon choix pour un fichier à envoyer au groupe depuis un
ordinateur, puisque le format suit le navigateur : mp4/AAC depuis un iPhone
(lisible partout), webm/Opus depuis Chrome (que les vieux Safari ignorent).

**Mesuré contre le WAV du même mixage :** corrélation **0,9995**, RMS identique
à 0,2 % près, **×11,8** sur la taille. Et le fichier compressé se recharge comme
voie du studio et se lit dans le lecteur du bas.

**Un défaut corrigé, un autre assumé.** La source partait avant que
l'enregistreur ne tourne vraiment : **58 ms de musique étaient coupées à la
fin**. Elle ne démarre plus qu'au signal de l'enregistreur — rien n'est perdu,
au prix de **~70 ms de silence en tête**. Perdre du silence au début vaut mieux
que perdre la fin d'un accord.

### ✅ 6.7c — La transposition

*En ligne.* **Transposer une voie** (menu de la voie) : changer la hauteur
**sans toucher à la durée**, pour qu'une instru trouvée dans la mauvaise
tonalité tombe sur la tienne. De −12 à +12 demi-tons.

**J'avais annoncé une dépendance ; elle n'était pas nécessaire.** SoundTouchJS
est conçu pour le temps réel — AudioWorklet, flux, latence. Ici le besoin est
un traitement **hors ligne**, une fois, sur un tampon entier. Toute cette
machinerie était superflue, et l'algorithme tient en une centaine de lignes.

**Comment ça marche, en deux temps.** On ÉTIRE le son d'un facteur p sans
toucher à sa hauteur, puis on le relit p fois plus vite : la durée revient à
l'identique, la hauteur a été multipliée par p. Le second temps est confié au
moteur audio (`playbackRate`), qui rééchantillonne mieux que ce qu'on écrirait
ici. Le premier est un **WSOLA** : on découpe en fenêtres qui se recouvrent de
moitié, et pour chacune on cherche, dans une petite tolérance, l'endroit qui
*ressemble* le plus à ce qu'on vient d'écrire. C'est cette recherche de
ressemblance qui évite les clics — sans elle on recollerait des morceaux d'onde
en opposition de phase.

**La durée constante n'est pas un détail :** c'est elle qui fait que le montage,
les décalages et les passages de prises restent valables après transposition.
Vérifié : une coupe faite avant la transposition est toujours là après.

**Mesuré, sur un sinus puis sur de la musique :**

| Épreuve | Attendu | Obtenu |
|---|---|---|
| 220 Hz, +12 demi-tons | 440 Hz | **440,0 Hz** |
| 220 Hz, −5 demi-tons | 164,8 Hz | **164,7 Hz** |
| 220 Hz stéréo, −2 demi-tons | 196,0 Hz | **196,00 Hz, 0 cent d'écart** |
| instru de blues, −2 demi-tons | ×0,8909 | **×0,8894, soit 3 cents** |
| durée, dans tous les cas | inchangée | **0 ms d'écart** |

L'amplitude est conservée au millième près (crête et RMS identiques) : la
normalisation par la somme des fenêtres fait son travail.

**Le coût :** ~11 s pour une minute de stéréo, écriture du fichier comprise.
Une instru de trois minutes demande donc une demi-minute.

**La limite, franchement :** WSOLA sur de la musique polyphonique se tient bien
jusqu'à quatre ou cinq demi-tons. Au-delà, la matière se dédouble sur les
attaques — c'est le procédé qui s'entend, et c'est dit dans la fenêtre.

### ✅ 6.7d — Le calage du tempo

*En ligne.* **Caler le tempo…** dans le menu d'une voie : changer la **durée**
sans toucher à la hauteur, pour qu'une instru enregistrée à un autre tempo
tombe sur la grille. C'est le même WSOLA que la transposition, sans le second
temps — on ne relit pas plus vite, donc la hauteur reste où elle est.

**L'interface est le vrai sujet.** Demander « étire de 0,958 » n'a aucun sens
pour un musicien. Deux façons de le dire :

1. **Par la sélection**, la bonne : on choisit un passage sur l'onde et on dit
   **combien de mesures il devrait faire**. Le facteur se déduit de la grille.
2. **Par les bpm**, quand on les connaît : « cette voie est à 92, la grille est
   à 96 ».

La fenêtre refuse tant que la grille est éteinte — c'est elle qui dit quel
tempo viser.

**Ce qui doit suivre quand la durée change**, et qui suit : les temps du
montage, les bornes des passages de prises, et les repères de la piste. Le
décalage de la voie, lui, ne bouge pas — c'est une position sur la ligne de
temps, pas dans la source.

**Mesuré :** sinus de 6,000 s à 219,67 Hz, passage de 2,000 s déclaré comme
1 mesure à 96 bpm. Obtenu : facteur **×1,2500**, durée **7,500 s**, hauteur
**220,00 Hz — inchangée**, repère déplacé de 2,000 à **2,500 s**, et la coupe
faite avant l'étirement toujours en place, mise à l'échelle.

### ✅ 6.8 — Les effets

*En ligne.* Ce qui séparait un enregistrement d'une maquette. Tout est natif —
rien à embarquer, et la réverbe est **fabriquée en code** plutôt que chargée,
donc rien de plus à mettre en cache pour la cave.

Le bouton **≋** de chaque voie ouvre cinq réglages :

| Réglage | Ce que ça fait |
|---|---|
| **Grave** | plateau sous 120 Hz, −12 à +12 dB |
| **Médium** | cloche autour de 1 kHz |
| **Aigu** | plateau au-dessus de 6 kHz |
| **Compression** | une seule « dose » : seuil de −6 à −30 dB, rapport de 1 à 6 |
| **Réverbe** | un envoi vers une réverbe unique, partagée |

La chaîne : `segments → grave → médium → aigu → compresseur → rattrapage →
volume → panoramique → sonde → sortie`, avec l'envoi de réverbe **après le
volume** — baisser une voie baisse aussi sa réverbe, comme sur une console.

**Une dose, pas un seuil et un rapport.** On fait de la musique, pas du réglage
d'ingénieur. Et le **rattrapage est calculé, pas deviné** : ce qu'un signal de
référence à −6 dB perd en traversant le compresseur, on le lui redonne.

**Le mixage monte la même chaîne**, dans son contexte hors ligne. C'est la
seule façon d'être sûr que le fichier porte les effets qu'on a entendus.

**Mesuré sur le fichier rendu, pas à l'oreille :**

| Épreuve | Attendu | Obtenu |
|---|---|---|
| grave −12 dB, à 60 Hz | ≈ −12 | **−11,1 dB** |
| rien demandé à 1 kHz | 0 | **0,0 dB** |
| aigu +12 dB, à 9 kHz | ≈ +12 | **+10,2 dB** |
| réverbe, après une salve | une queue | **0,095 puis 0,016 puis 0** |
| sans réverbe, après la salve | silence | **0 exactement** |
| compression à fond, écart fort/faible | réduit | **20,0 dB → 9,3 dB** |

Le compresseur ne fait pas que raboter : sur cette épreuve, le passage faible
**monte de 12 dB** pendant que le fort ne bouge que de 1,5. C'est ce qu'on lui
demande.

Les écarts de 1 à 2 dB sur l'égaliseur sont la forme normale d'un filtre en
plateau, pas une erreur : le gain n'atteint sa pleine valeur qu'au-delà de la
fréquence de coupure.

**Un défaut sérieux corrigé au passage.** Le studio était en `z-index: 70` et
les fenêtres en `60` : **toutes les fenêtres ouvertes depuis le studio étaient
posées derrière un fond opaque**, donc invisibles. Les menus de voie, les
réglages de prise, la transposition, le calage de tempo, le mixage. Le défaut
datait de l'étape 6.2 et je ne l'avais jamais vu parce que je pilotais ces
fenêtres en JavaScript — ce qui se moque de la visibilité. Leçon retenue : un
bouton cliqué par programme n'est pas un bouton vu.

### ✅ 6.9 — Les parties de la chanson dans le studio

*En ligne.* Le carnet connaît tes parties — les « ## Refrain » de tes paroles.
Le studio ne les connaissait pas. Maintenant si.

- Pose la tête de lecture, **+ Poser une partie**, choisis-la dans la liste des
  parties **de cette chanson**. Elle s'aimante sur le temps si la grille est là.
- Elle apparaît en pastille, et en **trait vert nommé sur chaque voie** — on
  voit où commence le refrain même zoomé à fond.
- **Un clic sur son nom la met en boucle** : sélection posée de son début à la
  partie suivante, boucle activée, lecture lancée. Un seul geste.
- Les parties posées voyagent avec le projet.

C'est le seul endroit où cette app peut être meilleure qu'un vrai logiciel de
studio, pas seulement plus légère : **aucun autre ne lit tes paroles**.

### 6.10 — Le reste du confort

Normalisation, gain, fondu enchaîné, clic calé sur le bpm de la chanson,
repères importés des `## Couplet` d'un coup.

### Ce qu'on ne fera pas

**Séparer la voix de l'instru** (le Splitter de BandLab, le Stem Splitter de
Soundtrap) tourne sur un réseau de neurones, côté serveur. Pareil pour le
mastering automatique et les plugins. Une PWA hors-ligne ne fait pas ça : si
c'est nécessaire un jour, ce sera un service extérieur, pas le carnet.

---

## ✅ Hors étapes — ce qui lève les freins du quotidien

- ✅ **Coller une feuille d'accords** écrite à l'ancienne : les accords sur une
  ligne, les paroles en dessous. C'est le format de tout ce que le groupe a
  déjà, et le retaper était le vrai frein à l'adoption.
- ✅ **Taper le tempo** : quatre frappes en rythme remplissent le bpm.
- ✅ **Deviner la tonalité** d'après les accords employés.
- ✅ **Le répertoire du groupe peut être chiffré.** Le dépôt qui sert l'app
  est public : y déposer des paroles en clair, c'est les publier. Un mot de
  passe vérifié en JavaScript n'y changerait rien — il suffit de demander le
  fichier directement. L'app sait donc lire un `repertoire.json` **chiffré**
  (AES-GCM, clé dérivée d'une phrase par PBKDF2, le tout en Web Crypto, sans
  dépendance) et les réglages savent en fabriquer un. Ce qui protège est la
  **phrase**, pas le code : qui télécharge le fichier peut essayer des mots de
  passe hors ligne, sans limite.
- ✅ **Un lien de chanson sait mettre à jour.** Recevoir deux fois la même
  chanson corrigée créait deux chansons du même nom. L'import reconnaît
  maintenant le titre, voit que le texte diffère, et laisse choisir :
  mettre à jour celle du carnet, ou garder les deux. La mise à jour garde
  l'**id** — donc les prises, le projet de studio, le favori et la
  transposition — et un champ vide dans le lien n'efface jamais celui
  qu'on a rempli soi-même.
- ✅ **Un refrain qui revient se pose deux fois.** Les paroles disent déjà
  combien de fois une partie se chante — « ## Refrain » y figure deux fois.
  Le studio n'en proposait qu'un seul exemplaire à poser sur la ligne de
  temps : le deuxième refrain était impossible à placer. Il affiche
  maintenant « Refrain 2/2 » et ne disparaît qu'une fois tous posés.

Restent les suggestions non faites, par ordre d'utilité : **sauvegarde
complète en .zip** (audio compris) avec rappel quand elle date, **capo
suggéré** pour tomber sur des accords ouverts, **historique et corbeille**,
**poser les accords au doigt** dans l'aperçu, **défilement calé sur la durée**,
et un **échappement** pour qu'une ligne de paroles ne soit jamais prise pour
une grille.

## Ce qu'il faudra trancher en chemin

1. **Le dépôt reste-t-il public ?** Aujourd'hui oui, c'est ce qui rend Pages
   gratuit. Un dépôt privé est possible, mais il faut alors héberger l'app
   ailleurs.
2. **Les prises doivent-elles se synchroniser**, ou l'envoi à la main suffit ?
   C'est la question qui décide de l'étape 4.
3. **Qui tient le répertoire** et valide ce qui y entre.
