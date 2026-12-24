/* studio.js — le studio : plusieurs voies, la forme d'onde, le montage.

   Deux principes tiennent tout le fichier :

   1. Rien n'est jamais écrit dans un fichier. Une voie garde sa source décodée
      et un MONTAGE — une liste de segments { d, f, fin, fout } qui pointent
      dedans. Couper, c'est réécrire la liste ; annuler, c'est en rejouer une
      précédente.
   2. Le montage n'est jamais rendu en mémoire pour être écouté. On programme
      chaque segment comme sa propre source Web Audio au bon instant. C'est ce
      qui permet d'empiler des voies sans multiplier les tampons : une seule
      copie décodée par voie, et rien d'autre. */
(function () {
  'use strict';

  var K = window.Carnet, P = window.Pistes;
  var esc = K.esc, toast = K.toast;

  var SEUIL_CLIC = 0.02;    // en deçà, un glissement est un clic, pas une sélection
  var BUCKET = 256;         // échantillons résumés par pic précalculé
  var VUE_MIN = 0.05;       // on ne zoome pas plus serré que 50 ms à l'écran
  var NUDGE = 0.01;         // le pas de calage fin : 10 ms
  var AVANCE = 0.06;        // on programme toujours un peu en avance sur l'horloge

  function possible() {
    return !!(window.AudioContext || window.webkitAudioContext);
  }

  /* ------------------------------------------------------------- décodage */

  // decodeAudioData en version rappel : c'est la seule forme que tous les
  // Safari connaissent, et elle vide l'ArrayBuffer qu'on lui donne.
  function decoder(ctx, ab) {
    return new Promise(function (res, rej) {
      var p;
      try { p = ctx.decodeAudioData(ab, res, rej); } catch (e) { rej(e); return; }
      if (p && p.then) p.then(res, rej);
    });
  }

  function octetsDe(piste) {
    if (piste.blob) return piste.blob.arrayBuffer();
    if (piste.url) {
      return fetch(piste.url, { cache: 'force-cache' }).then(function (r) {
        if (!r.ok) throw new Error('introuvable');
        return r.arrayBuffer();
      });
    }
    return Promise.reject(new Error('rien à lire'));
  }

  /** Résumé min/max du signal, un couple par tranche de BUCKET échantillons.
      C'est ce qui permet de dessiner 4 minutes sans relire 10 millions de
      valeurs à chaque image. */
  function resumer(buf) {
    var n = buf.length, nc = buf.numberOfChannels;
    var nb = Math.ceil(n / BUCKET);
    var bas = new Float32Array(nb), haut = new Float32Array(nb);
    var canaux = [];
    for (var c = 0; c < nc; c++) canaux.push(buf.getChannelData(c));
    for (var b = 0; b < nb; b++) {
      var d = b * BUCKET, f = Math.min(n, d + BUCKET);
      var lo = 0, hi = 0;
      for (var i = d; i < f; i++) {
        var v = canaux[0][i];
        for (var c2 = 1; c2 < nc; c2++) v += canaux[c2][i];
        v /= nc;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      bas[b] = lo; haut[b] = hi;
    }
    return { bas: bas, haut: haut, nb: nb, canaux: canaux, nc: nc };
  }

  /* ------------------------------------------------------------- export WAV */

  /** Un AudioBuffer en WAV 16 bits. Pas d'encodeur à embarquer : le WAV,
      c'est un en-tête de 44 octets et les échantillons à la suite. */
  function versWav(buf, bilan) {
    var sr = buf.sampleRate;
    var nc = Math.min(2, buf.numberOfChannels);
    var n = buf.length;
    var taille = 44 + n * nc * 2;
    var ab = new ArrayBuffer(taille);
    var v = new DataView(ab);

    function txt(pos, s) { for (var i = 0; i < s.length; i++) v.setUint8(pos + i, s.charCodeAt(i)); }
    txt(0, 'RIFF');
    v.setUint32(4, taille - 8, true);
    txt(8, 'WAVE');
    txt(12, 'fmt ');
    v.setUint32(16, 16, true);          // taille du bloc fmt
    v.setUint16(20, 1, true);           // PCM
    v.setUint16(22, nc, true);
    v.setUint32(24, sr, true);
    v.setUint32(28, sr * nc * 2, true); // octets par seconde
    v.setUint16(32, nc * 2, true);      // octets par trame
    v.setUint16(34, 16, true);          // bits par échantillon
    txt(36, 'data');
    v.setUint32(40, n * nc * 2, true);

    var canaux = [];
    for (var c = 0; c < nc; c++) canaux.push(buf.getChannelData(c));
    var pos = 44, ecretes = 0;
    for (var i = 0; i < n; i++) {
      for (var k = 0; k < nc; k++) {
        var s = canaux[k][i];
        // Ici la mesure est exacte : on voit passer chaque échantillon,
        // contrairement au vumètre qui n'en regarde qu'une fenêtre par image.
        if (s > 1) { s = 1; ecretes++; } else if (s < -1) { s = -1; ecretes++; }
        v.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        pos += 2;
      }
    }
    if (bilan) bilan.ecretes = ecretes;
    return new Blob([ab], { type: 'audio/wav' });
  }

  /* ------------------------------------------------------------- les effets

     Ce qui sépare un enregistrement d'une maquette. Tout est natif : rien à
     embarquer, et la réverbe est fabriquée en code plutôt que chargée.

     La chaîne d'une voie, dans l'ordre :

       segments → grave → médium → aigu → compresseur → rattrapage
                → volume → panoramique → sonde → sortie
                                              ↘ envoi → réverbe → sortie

     L'envoi part APRÈS le volume : baisser une voie baisse aussi sa réverbe,
     comme sur une vraie console. Et la réverbe est unique, partagée par toutes
     les voies — une convolution par voie coûterait cher pour rien. */

  var EFFETS_NEUTRES = { grave: 0, medium: 0, aigu: 0, compression: 0, reverbe: 0 };

  function effetsDe(v) {
    var e = v.effets || {};
    return {
      grave: e.grave || 0, medium: e.medium || 0, aigu: e.aigu || 0,
      compression: e.compression || 0, reverbe: e.reverbe || 0
    };
  }

  function effetsActifs(v) {
    var e = effetsDe(v);
    return !!(e.grave || e.medium || e.aigu || e.compression || e.reverbe);
  }

  /** Une réverbe fabriquée : du bruit qui décroît. Pas de fichier à charger,
      donc rien de plus à mettre en cache pour la cave. */
  function fabriquerReverb(ctx, duree, decroissance) {
    var n = Math.max(1, Math.round(ctx.sampleRate * duree));
    var ir = ctx.createBuffer(2, n, ctx.sampleRate);
    for (var c = 0; c < 2; c++) {
      var d = ir.getChannelData(c);
      for (var i = 0; i < n; i++) {
        var t = 1 - i / n;
        d[i] = (Math.random() * 2 - 1) * Math.pow(t, decroissance);
      }
    }
    return ir;
  }

  /** Monte la chaîne d'une voie dans un contexte donné, et renvoie ses nœuds.
      Le direct et le mixage appellent la même fonction : c'est ce qui garantit
      que le fichier rendu porte exactement les effets qu'on a entendus. */
  function monterChaine(ctx, sortie, reverb) {
    var n = {};
    n.eqG = ctx.createBiquadFilter(); n.eqG.type = 'lowshelf'; n.eqG.frequency.value = 120;
    n.eqM = ctx.createBiquadFilter(); n.eqM.type = 'peaking'; n.eqM.frequency.value = 1000; n.eqM.Q.value = 0.8;
    n.eqA = ctx.createBiquadFilter(); n.eqA.type = 'highshelf'; n.eqA.frequency.value = 6000;
    n.comp = ctx.createDynamicsCompressor();
    n.comp.knee.value = 24; n.comp.attack.value = 0.006; n.comp.release.value = 0.18;
    n.rattrapage = ctx.createGain();
    n.gain = ctx.createGain();
    try { n.pano = ctx.createStereoPanner(); } catch (e) { n.pano = null; }
    n.sonde = ctx.createAnalyser();
    n.sonde.fftSize = 2048;
    n.envoi = ctx.createGain();
    n.envoi.gain.value = 0;

    n.eqG.connect(n.eqM); n.eqM.connect(n.eqA); n.eqA.connect(n.comp);
    n.comp.connect(n.rattrapage); n.rattrapage.connect(n.gain);
    var apresVolume = n.gain;
    if (n.pano) { n.gain.connect(n.pano); apresVolume = n.pano; }
    apresVolume.connect(n.sonde);
    n.sonde.connect(sortie);
    if (reverb) { apresVolume.connect(n.envoi); n.envoi.connect(reverb); }
    n.entree = n.eqG;
    return n;
  }

  /** Les réglages portés sur les nœuds. Une seule « dose » de compression
      plutôt que seuil et ratio séparés : on fait de la musique, pas du
      réglage d'ingénieur. */
  function appliquerEffets(n, e, volume, pan) {
    n.eqG.gain.value = e.grave;
    n.eqM.gain.value = e.medium;
    n.eqA.gain.value = e.aigu;
    // Une dose musicale, pas un limiteur : seuil de −6 à −30 dB, rapport de
    // 1 à 6. Au-delà on n'entend plus que la compression.
    var d = Math.max(0, Math.min(1, e.compression));
    var seuil = -6 - 24 * d;
    var rapport = 1 + 5 * d;
    n.comp.threshold.value = seuil;
    n.comp.ratio.value = rapport;
    // Rattrapage calculé, pas deviné : ce qu'un signal de référence à −6 dB
    // perd en passant dans le compresseur, on le lui redonne.
    var perte = Math.max(0, -6 - seuil) * (1 - 1 / rapport);
    n.rattrapage.gain.value = Math.pow(10, perte / 20);
    n.envoi.gain.value = Math.max(0, Math.min(1, e.reverbe)) * 0.7;
    n.gain.gain.value = volume;
    if (n.pano) n.pano.pan.value = pan;
  }

  function majEffets(v) {
    if (!v || !v.chaine) return;
    appliquerEffets(v.chaine, effetsDe(v), gainVoulu(v), v.pan);
  }

  /* ------------------------------------------------------- la transposition

     Changer la hauteur sans changer la durée, pour qu'une instru trouvée dans
     la mauvaise tonalité tombe enfin sur la bonne.

     Le principe tient en deux temps : on ÉTIRE le son d'un facteur p sans
     toucher à sa hauteur, puis on le relit p fois plus vite. La durée revient
     à l'identique et la hauteur a été multipliée par p. Le second temps est
     confié au moteur audio (`playbackRate`), qui rééchantillonne mieux que ce
     qu'on écrirait ici ; le premier est l'algorithme ci-dessous.

     WSOLA : on découpe en fenêtres qui se recouvrent de moitié, et pour chaque
     fenêtre on cherche, dans une petite tolérance, l'endroit qui RESSEMBLE le
     plus à ce qu'on vient d'écrire. C'est cette recherche de ressemblance qui
     évite les clics : sans elle, on recollerait des morceaux d'onde en
     opposition de phase. */

  var FEN = 2048;               // fenêtre d'analyse (~46 ms à 44,1 kHz)
  var TOL = 512;                // tolérance de recherche, de part et d'autre

  /** Le décalage, autour de `centre`, qui fait le mieux ressembler le signal
      à `ref`. Recherche grossière au pas de 4, puis affinage. */
  function meilleurDecalage(x, ref, centre, L) {
    function score(p) {
      var s = 0;
      for (var i = 0; i < L; i += 4) s += x[p + i] * ref[i];
      return s;
    }
    var best = -Infinity, d0 = 0, d;
    for (d = -TOL; d <= TOL; d += 4) {
      var p = centre + d;
      if (p < 0 || p + L >= x.length) continue;
      var v = score(p);
      if (v > best) { best = v; d0 = d; }
    }
    for (d = d0 - 3; d <= d0 + 3; d++) {
      var p2 = centre + d;
      if (p2 < 0 || p2 + L >= x.length) continue;
      var v2 = score(p2);
      if (v2 > best) { best = v2; d0 = d; }
    }
    return d0;
  }

  /** Étire un canal d'un facteur alpha, hauteur inchangée. */
  function etirerCanal(x, alpha) {
    var Hs = FEN >> 1;                             // saut de synthèse
    var Ha = Math.max(1, Math.round(Hs / alpha));  // saut d'analyse
    var n = Math.ceil(x.length * alpha) + FEN;
    var y = new Float32Array(n);
    var poids = new Float32Array(n);
    var fen = new Float32Array(FEN);
    for (var i = 0; i < FEN; i++) fen[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (FEN - 1));

    var ref = new Float32Array(Hs);
    var posA = 0, posS = 0, premiere = true;
    while (posA + FEN + TOL < x.length && posS + FEN < n) {
      var d = premiere ? 0 : meilleurDecalage(x, ref, posA, Hs);
      premiere = false;
      var p = posA + d;
      if (p < 0) p = 0;
      for (var k = 0; k < FEN; k++) {
        y[posS + k] += x[p + k] * fen[k];
        poids[posS + k] += fen[k];
      }
      // Ce qu'on attend au prochain recouvrement : la suite immédiate du
      // morceau qu'on vient de poser.
      for (var r = 0; r < Hs; r++) ref[r] = x[p + Hs + r] || 0;
      posA += Ha;
      posS += Hs;
    }
    // La somme des fenêtres de Hann à recouvrement de moitié vaut 1, sauf aux
    // bords : on divise par le poids réel pour ne pas creuser le début.
    for (var j = 0; j < n; j++) if (poids[j] > 0.001) y[j] /= poids[j];
    return { data: y, longueur: Math.min(n, Math.round(x.length * alpha)) };
  }

  /** Étire un tampon d'un facteur alpha : la DURÉE change, la hauteur non.
      C'est le même WSOLA que la transposition, sans le second temps — on ne
      relit pas plus vite, donc la hauteur reste où elle est. */
  function etirerTemps(buf, alpha, surAvancement) {
    var nc = buf.numberOfChannels, sr = buf.sampleRate;
    var canaux = [];
    return new Promise(function (res, rej) {
      var c = 0;
      function suite() {
        if (c >= nc) { res(canaux); return; }
        try { canaux.push(etirerCanal(buf.getChannelData(c), alpha)); }
        catch (e) { rej(e); return; }
        c++;
        if (surAvancement) surAvancement(c / nc);
        setTimeout(suite, 0);
      }
      suite();
    }).then(function (sorties) {
      var long = sorties[0].longueur;
      var out = S.ctx.createBuffer(nc, long, sr);
      for (var k = 0; k < nc; k++) out.getChannelData(k).set(sorties[k].data.subarray(0, long));
      return out;
    });
  }

  /** Transpose un tampon de `demiTons`, à durée constante. Rend la main entre
      les canaux pour que l'écran ne se fige pas. */
  function transposer(buf, demiTons, surAvancement) {
    var p = Math.pow(2, demiTons / 12);
    var nc = buf.numberOfChannels, sr = buf.sampleRate;
    var canaux = [];
    return new Promise(function (res, rej) {
      var c = 0;
      function suite() {
        if (c >= nc) { res(canaux); return; }
        try {
          canaux.push(etirerCanal(buf.getChannelData(c), p));
        } catch (e) { rej(e); return; }
        c++;
        if (surAvancement) surAvancement(c / nc * 0.8);
        setTimeout(suite, 0);
      }
      suite();
    }).then(function (sorties) {
      // Le tampon étiré, puis relu p fois plus vite : la durée revient, la
      // hauteur a bougé.
      var long = sorties[0].longueur;
      var etire = S.ctx.createBuffer(nc, long, sr);
      for (var k = 0; k < nc; k++) etire.getChannelData(k).set(sorties[k].data.subarray(0, long));
      var oc = new OfflineAudioContext(nc, buf.length, sr);
      var src = oc.createBufferSource();
      src.buffer = etire;
      src.playbackRate.value = p;
      src.connect(oc.destination);
      src.start();
      if (surAvancement) surAvancement(0.9);
      return rendreHorsLigne(oc);
    });
  }

  /* ------------------------------------------------------------- la sortie

     Un WAV pèse ~10,6 Mo la minute ; une maquette de trois minutes mange 32 Mo
     d'un quota d'environ 1 Go partagé avec toutes les autres apps du domaine.
     On compresse donc les sorties, par le même encodeur que les prises — donc
     dans un format que l'app sait forcément relire.

     Le prix : l'encodeur tourne en TEMPS RÉEL. Trois minutes de maquette
     demandent trois minutes. C'est assumé : WebCodecs irait plus vite, mais il
     ne rend que des paquets bruts, et il faudrait écrire un conteneur par
     plateforme — Ogg pour l'Opus que Safari ne lit pas, MP4 pour l'AAC.
     Beaucoup de code fragile pour gagner de l'attente. */

  function compressionPossible() {
    return typeof MediaRecorder !== 'undefined' &&
      typeof AudioContext !== 'undefined' &&
      !!(AudioContext.prototype && AudioContext.prototype.createMediaStreamDestination);
  }

  /** Rejoue le tampon dans un contexte live dont la seule sortie est
      l'enregistreur : rien ne va vers les haut-parleurs, donc compresser ne
      fait aucun bruit. */
  function encoderFlux(buf, surAvancement) {
    return new Promise(function (res, rej) {
      var ctx;
      try { ctx = new (window.AudioContext || window.webkitAudioContext)(); }
      catch (e) { rej(e); return; }
      var fini = false;
      var minuteur = 0;
      function nettoyer() {
        clearInterval(minuteur);
        if (ctx && ctx.state !== 'closed') { try { ctx.close(); } catch (e) {} }
      }
      try {
        var dest = ctx.createMediaStreamDestination();
        var src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(dest);
        var mime = P.formatDispo();
        var mr = new MediaRecorder(dest.stream, mime ? { mimeType: mime } : undefined);
        var morceaux = [];
        mr.ondataavailable = function (e) { if (e.data && e.data.size) morceaux.push(e.data); };
        mr.onstop = function () {
          if (fini) return;
          fini = true;
          var type = mr.mimeType || mime || 'audio/webm';
          nettoyer();
          res(new Blob(morceaux, { type: type }));
        };
        mr.onerror = function () { if (!fini) { fini = true; nettoyer(); rej(new Error('encodeur')); } };
        var t0 = ctx.currentTime;
        // La source ne part QUE lorsque l'enregistreur tourne vraiment :
        // la lancer avant mangeait les premières dizaines de millisecondes.
        mr.onstart = function () {
          t0 = ctx.currentTime;
          src.start();
        };
        mr.start(1000);
        // Et on laisse de la queue : l'encodeur travaille par paquets, le
        // dernier ne part qu'après la fin du son.
        src.onended = function () {
          setTimeout(function () { try { mr.stop(); } catch (e) {} }, 500);
        };
        if (surAvancement) {
          minuteur = setInterval(function () {
            if (fini) return;
            surAvancement(Math.min(1, (ctx.currentTime - t0) / Math.max(0.1, buf.duration)));
          }, 250);
        }
        // Garde-fou : si l'encodeur ne rend jamais la main, on ne reste pas
        // bloqué pour toujours.
        setTimeout(function () {
          if (!fini) { try { mr.stop(); } catch (e) {} }
        }, (buf.duration + 10) * 1000);
      } catch (e) {
        nettoyer();
        rej(e);
      }
    });
  }

  /** Le fichier d'une sortie : compressé si on peut et si on veut, sinon le
      WAV d'origine. Dans les deux cas on dit ce qui a été fait. */
  function fabriquerFichier(buf) {
    if (!S.compresser || !compressionPossible()) {
      var bilan = {};
      var blob = versWav(buf, bilan);
      return Promise.resolve({ blob: blob, ecretes: bilan.ecretes || 0, compresse: false });
    }
    var ecretes = 0;
    for (var c = 0; c < buf.numberOfChannels; c++) {
      var d = buf.getChannelData(c);
      for (var i = 0; i < d.length; i++) if (d[i] > 1 || d[i] < -1) ecretes++;
    }
    etat('Compression… 0 % · reste sur la page');
    return encoderFlux(buf, function (p) {
      etat('Compression… ' + Math.round(p * 100) + ' % · reste sur la page');
    }).then(function (blob) {
      etat('');
      return { blob: blob, ecretes: ecretes, compresse: true };
    }).catch(function () {
      etat('');
      toast('Compression impossible — le fichier part en WAV.');
      var b2 = {};
      return { blob: versWav(buf, b2), ecretes: b2.ecretes || 0, compresse: false };
    });
  }

  /* ------------------------------------------------------------- l'état */

  var S = {
    el: null, ctx: null, master: null, chanson: null, parties: [], apres: null,
    voies: [], actif: 0,
    vue: { debut: 0, duree: 1 },
    sel: { a: null, b: null },
    tete: 0, boucle: false,
    joue: false, t0ctx: 0, t0lig: 0, armeVirt: 0, noeuds: [],
    hist: [], futur: [],
    // La grille : un tempo, un nombre de temps par mesure, et surtout une
    // ORIGINE — le premier temps de la mesure 1 tombe rarement à 0:00.
    grille: { on: false, bpm: 100, temps: 4, origine: 0, aimant: true },
    metro: false, mode: 'choisir', poids: '', compresser: true,
    // Les parties de la chanson posées sur la ligne de temps : [{nom, t}].
    sections: [],
    // La prise : le micro, la latence mesurée, et le décompte.
    flux: null, micSrc: null, micAnalyse: null, micTampon: null,
    prise: null, enr: false, latence: 0, decompte: true,
    analyse: null, tampon: null,
    raf: 0, ro: null, W: 0, H: 0, Wm: 0, Hm: 0, Wr: 0, Hr: 0
  };

  function voie() { return S.voies[S.actif] || null; }

  /* ------------------------------------------------------------- le projet

     Un projet, c'est l'arrangement : quelles voies, quels montages, quels
     décalages, quelle console, quelle grille. Que des nombres et des renvois
     vers les pistes — quelques kilo-octets, jamais d'audio en double.

     Il est volontairement SÉPARÉ des pistes. Ranger un montage sur la piste
     elle-même donnerait deux vérités pour un même morceau : le lecteur du bas,
     lui, jouerait toujours le fichier d'origine. Une piste reste un fichier ;
     un projet reste un arrangement ; « Enregistrer » est le pont entre les
     deux. */

  function etatProjet() {
    return {
      chansonId: S.chanson.id,
      maj: Date.now(),
      grille: {
        on: S.grille.on, bpm: S.grille.bpm, temps: S.grille.temps,
        origine: S.grille.origine, aimant: S.grille.aimant
      },
      latence: S.latence,
      decompte: S.decompte,
      compresser: S.compresser,
      actif: S.actif,
      sections: S.sections.map(function (x) { return { nom: x.nom, t: x.t }; }),
      voies: S.voies.map(function (v) {
        return {
          pisteId: v.piste.id,
          nom: v.nom,
          // Deux renseignements que le montage seul ne donne pas : s'il
          // s'écarte de la source, et s'il est déjà ressorti en piste.
          monte: modifie(v),
          enregistre: !!v.enregistre,
          montage: v.montage.map(function (g) {
            return { d: g.d, f: g.f, fin: !!g.fin, fout: !!g.fout };
          }),
          offset: v.offset, vol: v.vol, pan: v.pan,
          muet: !!v.muet, solo: !!v.solo,
          effets: effetsDe(v),
          prises: v.prises ? {
            n: v.prises.n, L: v.prises.L,
            debut: v.prises.debut.slice(), choix: v.prises.choix
          } : null
        };
      })
    };
  }

  var minuteurProjet = 0;

  /** Rien à enregistrer à la main : chaque changement part tout seul, un peu
      plus tard pour ne pas écrire dix fois pendant un glissement. */
  function marquerProjet() {
    if (!S.projetPret || !S.chanson) return;
    clearTimeout(minuteurProjet);
    minuteurProjet = setTimeout(enregistrerProjet, 700);
  }

  /** Couper la sauvegarde automatique AVANT d'effacer : sinon un
      enregistrement différé, parti juste avant, réécrit le projet qu'on vient
      de supprimer. */
  function arreterSauvegardeProjet() {
    clearTimeout(minuteurProjet);
    S.projetPret = false;
  }

  function enregistrerProjet() {
    clearTimeout(minuteurProjet);
    if (!S.projetPret || !S.chanson || !S.voies.length) return;
    P.ecrireProjet(etatProjet()).catch(function () {
      // On ne détruit rien et on ne se tait pas : le quota est partagé avec
      // toutes les autres apps du domaine.
      if (!S.projetPlaint) {
        S.projetPlaint = true;
        toast('Le projet n’a pas pu être gardé — espace saturé ? Sors ton travail en piste.');
      }
    });
  }

  /** Recharge un projet : les voies dans l'ordre, avec leurs montages. Une
      piste effacée entre-temps est signalée, pas devinée. */
  function chargerProjet(projet, pisteDemandee) {
    var perdues = [];
    return projet.voies.reduce(function (chaine, pv) {
      return chaine.then(function () {
        return P.obtenir(pv.pisteId).then(function (piste) {
          if (!piste) { perdues.push(pv.nom || 'une voie'); return null; }
          return chargerVoie(piste).then(function (v) {
            if (pv.nom) v.nom = pv.nom;
            if (pv.montage && pv.montage.length) v.montage = pv.montage;
            v.offset = pv.offset || 0;
            v.vol = typeof pv.vol === 'number' ? pv.vol : 1;
            v.pan = typeof pv.pan === 'number' ? pv.pan : 0;
            v.muet = !!pv.muet; v.solo = !!pv.solo;
            if (pv.effets) v.effets = Object.assign({}, EFFETS_NEUTRES, pv.effets);
            if (typeof pv.enregistre === 'boolean') v.enregistre = pv.enregistre;
            if (pv.prises) v.prises = pv.prises;
            return v;
          }).catch(function () { perdues.push(pv.nom || 'une voie'); return null; });
        });
      });
    }, Promise.resolve()).then(function () {
      if (projet.grille) {
        S.grille = {
          on: !!projet.grille.on,
          bpm: projet.grille.bpm || S.grille.bpm,
          temps: projet.grille.temps || 4,
          origine: projet.grille.origine || 0,
          aimant: projet.grille.aimant !== false
        };
      }
      if (typeof projet.latence === 'number') S.latence = projet.latence;
      if (typeof projet.decompte === 'boolean') S.decompte = projet.decompte;
      if (typeof projet.compresser === 'boolean') S.compresser = projet.compresser;
      if (typeof projet.actif === 'number') S.actif = Math.max(0, Math.min(S.voies.length - 1, projet.actif));
      if (Array.isArray(projet.sections)) S.sections = projet.sections.slice();
      majGains();
      // La piste par laquelle on est entré rejoint le projet si elle n'y est pas.
      if (!pisteDemandee) {
        toast('Projet rouvert — ' + S.voies.length + ' voie' + (S.voies.length > 1 ? 's' : '') + '.');
        return perdues;
      }
      var deja = S.voies.some(function (v) { return v.piste.id === pisteDemandee.id; });
      if (!deja) {
        return chargerVoie(pisteDemandee).then(function () {
          toast('Projet rouvert, et « ' + (pisteDemandee.nom || 'la piste') + ' » ajoutée.');
          return perdues;
        });
      }
      toast('Projet rouvert — ' + S.voies.length + ' voie' + (S.voies.length > 1 ? 's' : '') + '.');
      return perdues;
    }).then(function (p) {
      if (p && p.length) {
        toast(p.length + ' voie' + (p.length > 1 ? 's' : '') +
          ' manquante' + (p.length > 1 ? 's' : '') + ' : la piste a été supprimée depuis.');
      }
      if (!S.voies.length && pisteDemandee) return chargerVoie(pisteDemandee);
    });
  }

  /* ------------------------------------------------------------- les parties

     Le carnet connaît les parties de la chanson — « ## Refrain » dans les
     paroles. Le studio ne les connaissait pas. Les poser sur la ligne de temps,
     c'est ce qu'aucun logiciel de studio ne peut faire : aucun ne lit tes
     paroles. */

  function sectionsTriees() {
    return S.sections.slice().sort(function (a, b) { return a.t - b.t; });
  }

  /** La tranche qu'occupe une partie : de son début à la suivante, ou à la fin. */
  function etendueSection(i) {
    var l = sectionsTriees();
    var a = l[i].t;
    var b = (i + 1 < l.length) ? l[i + 1].t : dureeTotale();
    return [a, Math.max(a + 0.05, b)];
  }

  function poserSection(nom) {
    S.sections.push({ nom: nom, t: aimanter(S.tete) });
    majSections();
    dessinerTout();
    marquerProjet();
    toast('« ' + nom +' » posé à ' + P.mmss(S.tete) + '.');
  }

  function feuilleSections() {
    // Un refrain se chante deux fois. Les paroles le disent déjà — « ## Refrain »
    // y figure deux fois — donc on en propose deux à poser, pas un seul. Filtrer
    // par nom ne laissait poser que le premier : le deuxième refrain d'une
    // chanson devenait impossible à placer sur la ligne de temps.
    var poses = {};
    S.sections.forEach(function (x) { poses[x.nom] = (poses[x.nom] || 0) + 1; });
    var fois = {}, ordre = [];
    S.parties.forEach(function (n) {
      if (!(n in fois)) { fois[n] = 0; ordre.push(n); }
      fois[n]++;
    });
    var libres = ordre.filter(function (n) { return (poses[n] || 0) < fois[n]; });
    var f = document.createElement('div');
    f.className = 'feuille';
    f.innerHTML = '<div class="voile"></div><div class="menu">' +
      '<p class="mt">Poser une partie à ' + P.mmss(S.tete) + '</p>' +
      (libres.length
        ? libres.map(function (n) {
            return '<button data-p="' + esc(n) + '">' + esc(n) +
              (fois[n] > 1 ? ' <i>' + ((poses[n] || 0) + 1) + '/' + fois[n] + '</i>' : '') +
              '</button>';
          }).join('')
        : '<p class="enr-txt">' + (S.parties.length
            ? 'Toutes les parties de la chanson sont déjà posées.'
            : 'Cette chanson n’a pas de parties. Écris « ## Refrain » dans les paroles.') + '</p>') +
      '<button data-p="" class="annuler">Annuler</button></div>';
    document.body.appendChild(f);
    var fermerF = function () { f.remove(); };
    f.querySelector('.voile').onclick = fermerF;
    f.querySelectorAll('[data-p]').forEach(function (b) {
      b.onclick = function () { var n = b.dataset.p; fermerF(); if (n) poserSection(n); };
    });
  }

  /** Le geste qui justifie tout : un clic sur « Refrain » et il tourne. */
  function boucler(i) {
    var z = etendueSection(i);
    S.sel = { a: z[0], b: z[1] };
    S.boucle = true;
    var b = document.getElementById('st-boucle');
    if (b) b.classList.add('actif');
    majInfos();
    lancer(z[0]);
    toast('« ' + sectionsTriees()[i].nom + ' » en boucle.');
  }

  function majSections() {
    var z = document.getElementById('st-sections');
    if (!z) return;
    var l = sectionsTriees();
    z.innerHTML = l.map(function (x, i) {
      return '<span class="sec"><button data-sb="' + i + '" title="Boucler cette partie">' +
        esc(x.nom) + ' <i>' + P.mmss(x.t) + '</i></button>' +
        '<button class="sec-x" data-sx="' + i + '" aria-label="Enlever">×</button></span>';
    }).join('') +
      '<button class="sec-plus" id="st-sec-plus">+ Poser une partie</button>';
    z.querySelectorAll('[data-sb]').forEach(function (b) {
      b.onclick = function () { boucler(+b.dataset.sb); };
    });
    z.querySelectorAll('[data-sx]').forEach(function (b) {
      b.onclick = function () {
        var x = sectionsTriees()[+b.dataset.sx];
        S.sections = S.sections.filter(function (y) { return y !== x; });
        majSections();
        dessinerTout();
        marquerProjet();
      };
    });
    document.getElementById('st-sec-plus').onclick = feuilleSections;
  }

  /* ------------------------------------------------------------- la grille */

  function pasTemps() { return 60 / Math.max(20, Math.min(300, S.grille.bpm)); }

  /** Le numéro de temps (relatif à l'origine) à l'instant t. */
  function tempsA(t) { return (t - S.grille.origine) / pasTemps(); }
  function instantDuTemps(n) { return S.grille.origine + n * pasTemps(); }

  /** Aimante un instant sur le temps le plus proche. Sans grille, ou aimant
      coupé, l'instant ne bouge pas. */
  function aimanter(t) {
    if (!S.grille.on || !S.grille.aimant) return t;
    return Math.max(0, instantDuTemps(Math.round(tempsA(t))));
  }

  /** « 8 temps · 2 mesures », pour dire une durée dans l'unité du musicien. */
  function enTemps(duree) {
    if (!S.grille.on) return '';
    var n = duree / pasTemps();
    var arrondi = Math.round(n * 10) / 10;
    var txt = String(arrondi).replace('.', ',') + ' temps';
    if (Math.abs(n - Math.round(n)) < 0.05 && Math.round(n) % S.grille.temps === 0 && Math.round(n) > 0) {
      var mes = Math.round(n) / S.grille.temps;
      txt = mes + ' mesure' + (mes > 1 ? 's' : '');
    }
    return txt;
  }

  /* ------------------------------------------------------------- le montage

     d et f sont des temps DANS LA SOURCE ; fin/fout disent que le segment
     monte depuis le silence ou y redescend. Le temps « local » d'une voie est
     celui de son montage, avant décalage ; le temps « ligne » est celui de la
     ligne de temps partagée : ligne = local + voie.offset. */

  function dureeVoie(v) {
    return v.montage.reduce(function (n, g) { return n + (g.f - g.d); }, 0);
  }

  function finVoie(v) { return v.offset + dureeVoie(v); }

  function dureeTotale() {
    var m = 0;
    S.voies.forEach(function (v) { m = Math.max(m, finVoie(v)); });
    return Math.max(0.5, m);
  }

  function identite(v) {
    var m = v.montage;
    return m.length === 1 && m[0].d === 0 && !m[0].fin && !m[0].fout &&
      Math.abs(m[0].f - v.source.duration) < 1e-6;
  }

  function modifie(v) { return !!v && !identite(v); }

  /** Parcourt la tranche locale [l0, l1] d'une voie et appelle le visiteur sur
      chaque morceau de segment rencontré, avec ses temps source, ses temps
      locaux, et les deux bouts de la rampe de fondu. */
  function parcourir(v, l0, l1, visiteur) {
    var pos = 0;
    for (var i = 0; i < v.montage.length; i++) {
      var g = v.montage[i], len = g.f - g.d;
      if (len <= 0) continue;
      var a = Math.max(l0, pos), b = Math.min(l1, pos + len);
      if (b > a) {
        visiteur(g, g.d + (a - pos), g.d + (b - pos), a, b, (a - pos) / len, (b - pos) / len);
      }
      pos += len;
      if (pos >= l1) break;
    }
  }

  /** Coupe la liste à l'instant local t, sans rien supprimer. */
  function decouperA(m, t) {
    var out = [], pos = 0;
    m.forEach(function (g) {
      var len = g.f - g.d;
      if (t > pos + 1e-6 && t < pos + len - 1e-6) {
        var c = g.d + (t - pos);
        out.push({ d: g.d, f: c, fin: g.fin, fout: false });
        out.push({ d: c, f: g.f, fin: false, fout: g.fout });
      } else {
        out.push(g);
      }
      pos += len;
    });
    return out;
  }

  /** Indices des segments entièrement compris dans la tranche locale [a, b]. */
  function dedans(m, a, b) {
    var out = [], pos = 0;
    m.forEach(function (g, i) {
      var len = g.f - g.d;
      if (pos >= a - 1e-6 && pos + len <= b + 1e-6) out.push(i);
      pos += len;
    });
    return out;
  }

  // Le gain du fondu à la fraction f du segment.
  function gainA(g, f) {
    if (g.fin) return f;
    if (g.fout) return 1 - f;
    return 1;
  }

  /** Rend une tranche locale en un tampon — pour l'export seulement, jamais
      pour écouter : à l'écoute, les segments sont programmés un par un. */
  function rendreVoie(v, l0, l1) {
    var sr = v.source.sampleRate, nc = v.source.numberOfChannels;
    var morceaux = [], total = 0;
    parcourir(v, l0, l1, function (g, s0, s1, lD, lF, f0, f1) {
      var i0 = Math.max(0, Math.round(s0 * sr));
      var i1 = Math.min(v.source.length, Math.round(s1 * sr));
      var n = Math.max(0, i1 - i0);
      if (!n) return;
      total += n;
      morceaux.push({ i0: i0, n: n, g0: gainA(g, f0), g1: gainA(g, f1) });
    });
    var out = S.ctx.createBuffer(nc, Math.max(1, total), sr);
    for (var c = 0; c < nc; c++) {
      var src = v.source.getChannelData(c), dst = out.getChannelData(c);
      var pos = 0;
      for (var k = 0; k < morceaux.length; k++) {
        var b = morceaux[k];
        for (var i = 0; i < b.n; i++) {
          var r = b.n > 1 ? i / (b.n - 1) : 0;
          dst[pos + i] = src[b.i0 + i] * (b.g0 + (b.g1 - b.g0) * r);
        }
        pos += b.n;
      }
    }
    return out;
  }

  /* ------------------------------------------------------------- historique */

  function appliquer(v, m, garderSelection) {
    if (!m.length) { toast('Il ne resterait rien de la voie.'); return false; }
    arreterLecture();
    S.hist.push({ v: v, montage: v.montage });
    S.futur = [];
    v.montage = m;
    v.enregistre = false;
    recadrer(garderSelection);
    return true;
  }

  function annuler() {
    if (!S.hist.length) return;
    arreterLecture();
    var e = S.hist.pop();
    S.futur.push({ v: e.v, montage: e.v.montage });
    e.v.montage = e.montage;
    if (identite(e.v)) e.v.enregistre = true;
    var i = S.voies.indexOf(e.v);
    if (i >= 0) S.actif = i;
    recadrer(false);
  }

  function refaire() {
    if (!S.futur.length) return;
    arreterLecture();
    var e = S.futur.pop();
    S.hist.push({ v: e.v, montage: e.v.montage });
    e.v.montage = e.montage;
    e.v.enregistre = false;
    var i = S.voies.indexOf(e.v);
    if (i >= 0) S.actif = i;
    recadrer(false);
  }

  /** Après tout changement de durée : la vue, la sélection et la tête doivent
      repasser dans les bornes, et l'écran se refaire. */
  function recadrer(garderSelection) {
    var total = dureeTotale();
    if (S.vue.duree > total || S.vue.debut + S.vue.duree > total + 0.01) {
      S.vue = { debut: 0, duree: total };
    }
    if (!garderSelection) S.sel = { a: null, b: null };
    else if (S.sel.a !== null) {
      S.sel.a = Math.max(0, Math.min(total, S.sel.a));
      S.sel.b = Math.max(0, Math.min(total, S.sel.b));
    }
    S.tete = Math.max(0, Math.min(total, S.tete));
    majBouton();
    majVoies();
    majInfos();
    majReperes();
    majSections();
    marquerProjet();
  }

  /* ------------------------------------------------------------- opérations */

  /** La sélection, ramenée au temps local de la voie active. */
  function selLocale(v) {
    var z = bornes();
    if (!z || !v) return null;
    var d = dureeVoie(v);
    var a = Math.max(0, Math.min(d, z[0] - v.offset));
    var b = Math.max(0, Math.min(d, z[1] - v.offset));
    return (b - a) < SEUIL_CLIC ? null : [a, b];
  }

  function couper() {
    var v = voie(); if (!v) return;
    var z = selLocale(v);
    if (!z) { toast('Choisis un passage sur la voie « ' + v.nom + ' ».'); return; }
    var m = decouperA(decouperA(v.montage, z[0]), z[1]);
    var ix = dedans(m, z[0], z[1]);
    var reste = m.filter(function (_, i) { return ix.indexOf(i) === -1; });
    if (!reste.length) { toast('Il ne resterait rien : utilise plutôt « Garder ».'); return; }
    S.tete = v.offset + z[0];
    if (appliquer(v, reste, false)) toast('Passage coupé. ↶ pour revenir en arrière.');
  }

  function garder() {
    var v = voie(); if (!v) return;
    var z = selLocale(v);
    if (!z) { toast('Choisis un passage sur la voie « ' + v.nom + ' ».'); return; }
    var m = decouperA(decouperA(v.montage, z[0]), z[1]);
    var ix = dedans(m, z[0], z[1]);
    var reste = m.filter(function (_, i) { return ix.indexOf(i) !== -1; });
    S.tete = v.offset;
    if (appliquer(v, reste, false)) toast('Il ne reste que le passage choisi.');
  }

  function fondu(sens) {
    var v = voie(); if (!v) return;
    var z = selLocale(v);
    if (!z) { toast('Choisis le passage sur lequel le son doit monter ou descendre.'); return; }
    var m = decouperA(decouperA(v.montage, z[0]), z[1]);
    var ix = dedans(m, z[0], z[1]);
    if (!ix.length) { toast('Passage trop court pour un fondu.'); return; }
    m = m.map(function (g, i) {
      if (ix.indexOf(i) === -1) return g;
      // Un passage porte un fondu, d'entrée ou de sortie — pas les deux.
      return { d: g.d, f: g.f, fin: sens === 'in', fout: sens === 'out' };
    });
    if (appliquer(v, m, true)) toast(sens === 'in' ? 'Fondu d’entrée posé.' : 'Fondu de sortie posé.');
  }

  /* ------------------------------------------------------------- la console */

  function gainVoulu(v) {
    var soloActif = S.voies.some(function (x) { return x.solo; });
    if (v.muet || (soloActif && !v.solo)) return 0;
    return v.vol;
  }

  function majGains() {
    S.voies.forEach(function (v) { majEffets(v); });
    marquerProjet();
  }

  function decaler(v, pas) {
    v.offset = Math.max(0, Math.round((v.offset + pas) * 1000) / 1000);
    if (S.joue) lancer(position());
    recadrer(true);
  }

  /* ------------------------------------------------------------- lecture */

  function virtuel() {
    return S.t0lig + (S.ctx.currentTime - S.t0ctx);
  }

  function bornes() {
    if (S.sel.a === null || S.sel.b === null) return null;
    var a = Math.min(S.sel.a, S.sel.b), b = Math.max(S.sel.a, S.sel.b);
    return (b - a) < SEUIL_CLIC ? null : [a, b];
  }

  function position() {
    if (!S.joue || !S.ctx) return S.tete;
    var t = virtuel();
    var z = bornes();
    if (S.boucle && z) {
      var len = z[1] - z[0];
      if (len > 0 && t > z[1]) t = z[0] + ((t - z[0]) % len);
    }
    return Math.max(0, Math.min(dureeTotale(), t));
  }

  /** Programme la tranche de ligne de temps [ligA, ligB] pour qu'elle sorte à
      l'instant `quand` de l'horloge audio. C'est tout le moteur de lecture :
      pas de tampon rendu, juste des segments posés au bon moment. */
  /** Pose les segments de toutes les voies dans un contexte donné. Le direct
      et le mixage passent par ici tous les deux : c'est la seule façon d'être
      sûr que le fichier rendu sonne comme ce qu'on a entendu. */
  function programmerDans(ctx, sortieDe, ligA, ligB, quand, collecter) {
    S.voies.forEach(function (v, i) {
      var cible = sortieDe(v, i);
      if (!cible) return;
      var d = dureeVoie(v);
      var l0 = Math.max(0, ligA - v.offset);
      var l1 = Math.min(d, ligB - v.offset);
      if (l1 <= l0) return;
      parcourir(v, l0, l1, function (g, s0, s1, lD, lF, f0, f1) {
        var duree = s1 - s0;
        if (duree <= 0.0005) return;
        var t = quand + (v.offset + lD - ligA);
        if (t < ctx.currentTime) t = ctx.currentTime;
        var src = ctx.createBufferSource();
        src.buffer = v.source;
        var gA = gainA(g, f0), gB = gainA(g, f1);
        if (gA === 1 && gB === 1) {
          src.connect(cible);
        } else {
          var gn = ctx.createGain();
          gn.gain.setValueAtTime(gA, t);
          gn.gain.linearRampToValueAtTime(gB, t + duree);
          src.connect(gn);
          gn.connect(cible);
        }
        src.start(t, s0, duree);
        if (collecter) collecter(src);
      });
    });
  }

  function programmer(ligA, ligB, quand) {
    programmerDans(S.ctx, function (v) { return v.gain; }, ligA, ligB, quand,
      function (n) { S.noeuds.push(n); });
  }

  /** Le clic, programmé comme le reste : sur l'horloge audio, pas sur un
      minuteur — sinon il flotte et ne sert plus à rien. */
  function programmerClic(ligA, ligB, quand) {
    if (!S.metro || !S.grille.on) return;
    var pas = pasTemps();
    var n0 = Math.ceil(tempsA(ligA) - 1e-6);
    var n1 = Math.floor(tempsA(ligB) + 1e-6);
    for (var n = n0; n <= n1; n++) {
      var t = quand + (instantDuTemps(n) - ligA);
      if (t < S.ctx.currentTime) continue;
      var fort = (((n % S.grille.temps) + S.grille.temps) % S.grille.temps) === 0;
      var o = S.ctx.createOscillator(), g = S.ctx.createGain();
      o.frequency.value = fort ? 1600 : 1000;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(fort ? 0.4 : 0.22, t + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
      o.connect(g); g.connect(S.master);
      o.start(t); o.stop(t + 0.08);
      S.noeuds.push(o);
    }
  }

  function armerPlus(n) {
    var z = bornes();
    if (!z) return;
    var len = z[1] - z[0];
    if (len <= 0) return;
    for (var k = 0; k < n; k++) {
      var quand = S.t0ctx + (S.armeVirt - S.t0lig);
      programmer(z[0], z[1], quand);
      programmerClic(z[0], z[1], quand);
      S.armeVirt += len;
    }
  }

  function lancer(depuis, quand) {
    arreterLecture();
    if (S.ctx.state === 'suspended') S.ctx.resume();
    var z = bornes();
    var debut = depuis;
    if (z && (debut < z[0] || debut >= z[1] - 0.005)) debut = z[0];
    S.t0ctx = quand || (S.ctx.currentTime + AVANCE);
    S.t0lig = debut;
    S.joue = true;
    if (S.boucle && z) {
      programmer(debut, z[1], S.t0ctx);
      programmerClic(debut, z[1], S.t0ctx);
      S.armeVirt = debut + (z[1] - debut);
      armerPlus(4);
    } else {
      var fin = z ? z[1] : dureeTotale();
      programmer(debut, fin, S.t0ctx);
      programmerClic(debut, fin, S.t0ctx);
      S.armeVirt = fin;
    }
    majBouton();
  }

  function arreterLecture() {
    S.noeuds.forEach(function (n) { try { n.stop(); } catch (e) {} });
    S.noeuds = [];
    S.joue = false;
  }

  function razSaturation() {
    S.voies.forEach(function (v) { v.sature = false; });
    S.satureM = false;
  }

  function basculer() {
    if (!S.voies.length) return;
    if (S.joue) { S.tete = position(); arreterLecture(); majBouton(); }
    else lancer(S.tete);
  }

  function placer(t) {
    S.tete = Math.max(0, Math.min(dureeTotale(), aimanter(t)));
    if (S.joue) lancer(S.tete);
  }

  function majBouton() {
    var b = document.getElementById('st-pp');
    if (!b) return;
    b.textContent = S.joue ? '⏸' : '▶';
    b.setAttribute('aria-label', S.joue ? 'Pause' : 'Lecture');
  }

  /* ------------------------------------------------------------- la prise

     Enregistrer par-dessus ce qui joue. Le vrai problème n'est pas de capter
     le micro : c'est que ce qu'on entend sort déjà en retard, donc on joue en
     retard, donc la prise tombe trop tard. On compense avec une latence —
     mesurée si possible, et de toute façon rattrapable au ◀ ▶. */

  function prisePossible() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia &&
      typeof MediaRecorder !== 'undefined');
  }

  /** Le micro n'est jamais branché vers la sortie : ce serait du larsen. Il ne
      va que dans une sonde, pour le niveau et pour la mesure de latence. */
  function ouvrirMicro() {
    if (S.flux) return Promise.resolve(S.flux);
    return navigator.mediaDevices.getUserMedia({
      // Pas de traitement de la voix : on enregistre de la musique.
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    }).then(function (flux) {
      S.flux = flux;
      S.micSrc = S.ctx.createMediaStreamSource(flux);
      S.micAnalyse = S.ctx.createAnalyser();
      S.micAnalyse.fftSize = 256;
      S.micTampon = new Uint8Array(256);
      S.micSrc.connect(S.micAnalyse);
      return flux;
    });
  }

  function fermerMicro() {
    if (S.flux) S.flux.getTracks().forEach(function (t) { t.stop(); });
    S.flux = null; S.micSrc = null; S.micAnalyse = null;
  }

  function creteMicro() {
    if (!S.micAnalyse) return 0;
    S.micAnalyse.getByteTimeDomainData(S.micTampon);
    var c = 0;
    for (var i = 0; i < S.micTampon.length; i++) {
      var v = Math.abs((S.micTampon[i] - 128) / 128);
      if (v > c) c = v;
    }
    return c;
  }

  function clic(quand, fort) {
    var o = S.ctx.createOscillator(), g = S.ctx.createGain();
    o.frequency.value = fort ? 1600 : 1000;
    g.gain.setValueAtTime(0.0001, quand);
    g.gain.exponentialRampToValueAtTime(fort ? 0.5 : 0.3, quand + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, quand + 0.06);
    o.connect(g); g.connect(S.master);
    o.start(quand); o.stop(quand + 0.08);
    return o;
  }

  function nomDePrise() {
    var n = S.voies.filter(function (v) { return /^Prise /.test(v.nom); }).length;
    return 'Prise ' + (n + 1);
  }

  function demarrerPrise() {
    if (S.enr) { arreterPrise(); return; }
    if (!prisePossible()) { toast('Ce navigateur ne sait pas enregistrer le micro.'); return; }
    ouvrirMicro().then(function () {
      var mime = P.formatDispo();
      var mr = new MediaRecorder(S.flux, mime ? { mimeType: mime } : undefined);
      var morceaux = [];
      mr.ondataavailable = function (e) { if (e.data && e.data.size) morceaux.push(e.data); };
      mr.onstart = function () {
        // L'échantillon 0 de la prise correspond à cet instant de l'horloge.
        var tcRec = S.ctx.currentTime;
        var nTemps = (S.grille.on && S.decompte) ? S.grille.temps : 0;
        var pas = pasTemps();
        for (var i = 0; i < nTemps; i++) clic(tcRec + 0.25 + i * pas, i === 0);
        var preRoll = 0.25 + nTemps * pas;
        // En boucle, on ne fait pas plusieurs enregistrements : on en fait un
        // seul, et les passages successifs en seront des tranches.
        var z = bornes();
        var cycle = (S.boucle && z) ? z : null;
        S.prise = {
          mr: mr, tcRec: tcRec, preRoll: preRoll,
          depart: cycle ? cycle[0] : S.tete, cycle: cycle, nTemps: nTemps
        };
        lancer(S.prise.depart, tcRec + preRoll);
      };
      mr.onstop = function () { finirPrise(morceaux, mr.mimeType || mime); };
      mr.start(500);
      S.enr = true;
      majPrise();
    }).catch(function () {
      toast('Micro refusé ou indisponible.');
    });
  }

  function arreterPrise() {
    if (!S.enr || !S.prise) return;
    try { S.prise.mr.stop(); } catch (e) {}
    arreterLecture();
    S.enr = false;
    majPrise();
  }

  function finirPrise(morceaux, mime) {
    var p = S.prise;
    S.prise = null;
    if (!p || !morceaux.length) { toast('Prise vide.'); return; }
    var blob = new Blob(morceaux, { type: mime || 'audio/webm' });
    var nom = p.cycle ? 'Prises' : nomDePrise();
    toast('Prise terminée, décodage…');
    P.dureeDe(blob).then(function (d) {
      return P.ajouter({
        id: K.uid(), chansonId: S.chanson.id, nom: nom, etiquette: 'maquette',
        mime: blob.type || mime || 'audio/webm', taille: blob.size,
        duree: d, date: Date.now(), blob: blob, reperes: []
      });
    }).then(function (piste) {
      return chargerVoie(piste);
    }).then(function (v) {
      if (p.cycle) poserPrisesBouclees(v, p);
      else poserPriseSimple(v, p, nom);
      S.actif = S.voies.indexOf(v);
      recadrer(true);
    }).catch(function () {
      toast('La prise n’a pas pu être relue sur ce navigateur.');
    });
  }

  function poserPriseSimple(v, p, nom) {
    // La prise commence (depart − preRoll) sur la ligne de temps, et tout ce
    // qu'on a joué y est arrivé en retard de la latence : on la remonte.
    var offset = p.depart - p.preRoll - S.latence;
    var rogne = offset < 0 ? -offset : 0;
    v.nom = nom;
    v.offset = Math.max(0, offset);
    // Si la prise devait commencer avant zéro, on en coupe le début plutôt
    // que de mentir sur son calage.
    if (rogne > 0.001) {
      v.montage = [{ d: Math.min(rogne, v.source.duration), f: v.source.duration, fin: false, fout: false }];
      v.enregistre = false;
    }
    toast(nom + ' — ' + P.mmss(v.source.duration) + ', ' + P.poids(v.piste.taille) +
      (S.latence ? ' · recalée de ' + Math.round(S.latence * 1000) + ' ms' : '') +
      '. Ajuste au ◀ ▶ si besoin.');
  }

  /** Un seul enregistrement, découpé en passages. Le passage k commence à
      preRoll + latence + k·L dans la source : preRoll parce que la lecture a
      démarré après le décompte, latence parce que ce qu'on joue arrive en
      retard, et k·L parce que la boucle a tourné k fois.

      Les passages ne sont donc PAS des fichiers : ce sont des tranches de la
      même source. Dix prises ne coûtent pas dix fois plus de mémoire. */
  function poserPrisesBouclees(v, p) {
    var L = p.cycle[1] - p.cycle[0];
    var base = p.preRoll + S.latence;
    var n = Math.floor((v.source.duration - base) / L);
    if (n < 1) {
      // Pas même un passage entier : on retombe sur une prise ordinaire.
      poserPriseSimple(v, p, nomDePrise());
      return;
    }
    var debut = [];
    for (var k = 0; k < n; k++) debut.push(base + k * L);
    v.prises = { n: n, L: L, debut: debut, choix: 0 };
    v.nom = 'Prises (' + n + ')';
    v.offset = p.cycle[0];
    v.montage = [{ d: debut[0], f: debut[0] + L, fin: false, fout: false }];
    v.enregistre = false;
    toast(n + ' passage' + (n > 1 ? 's' : '') + ' de ' + P.mmss(L) +
      ' · ' + P.poids(v.piste.taille) + '. Choisis le meilleur, ou prends un bout de chacun.');
  }

  /** Le numéro de passage d'un segment, retrouvé d'après sa position dans la
      source — c'est ce qui permet d'étiqueter le montage à l'écran. */
  function priseDe(v, g) {
    if (!v.prises) return -1;
    for (var k = 0; k < v.prises.n; k++) {
      // Borne haute STRICTE : un segment qui commence pile à la frontière
      // appartient au passage suivant, pas à celui qui finit là.
      if (g.d >= v.prises.debut[k] - 1e-4 && g.d < v.prises.debut[k] + v.prises.L - 1e-4) return k;
    }
    return -1;
  }

  /** Prendre le passage k sur la tranche locale [x0, x1]. La longueur totale
      ne change pas : on remplace un morceau par le même morceau d'une autre
      prise. C'est tout le comping. */
  function prendreIci(v, k, x0, x1) {
    if (!v.prises || k < 0 || k >= v.prises.n) return;
    var m = decouperA(decouperA(v.montage, x0), x1);
    var avant = [], apres = [], pos = 0;
    m.forEach(function (g) {
      var len = g.f - g.d;
      if (pos + len <= x0 + 1e-6) avant.push(g);
      else if (pos >= x1 - 1e-6) apres.push(g);
      pos += len;
    });
    var d0 = v.prises.debut[k] + x0;
    var neuf = avant.concat([{ d: d0, f: d0 + (x1 - x0), fin: false, fout: false }], apres);
    appliquer(v, neuf, true);
  }

  function choisirPrise(v, k) {
    if (!v.prises) return;
    v.prises.choix = Math.max(0, Math.min(v.prises.n - 1, k));
    majVoies();
  }

  /** Mesure du trajet complet. On enregistre VRAIMENT, par le même chemin
      qu'une prise, pendant que quatre clics sortent à des instants connus :
      l'écart entre l'instant d'émission et l'endroit où le clic se retrouve
      dans l'enregistrement, c'est exactement ce qu'il faut rattraper.

      Sonder le micro en boucle de minuterie serait plus simple, mais les
      minuteurs sont bridés dès que la page passe en arrière-plan — et surtout
      ça ne mesurerait pas le décalage propre de l'enregistreur. */
  function mesurerLatence() {
    if (!prisePossible()) { toast('Pas de micro sur ce navigateur.'); return; }
    var N = 4, T0 = 0.5, PAS = 0.6;
    ouvrirMicro().then(function () {
      majPrise();
      var mime = P.formatDispo();
      var mr = new MediaRecorder(S.flux, mime ? { mimeType: mime } : undefined);
      var morceaux = [];
      var tcRec = 0;
      mr.ondataavailable = function (e) { if (e.data && e.data.size) morceaux.push(e.data); };
      mr.onstart = function () {
        tcRec = S.ctx.currentTime;
        for (var k = 0; k < N; k++) clic(tcRec + T0 + k * PAS, true);
        setTimeout(function () { try { mr.stop(); } catch (e) {} }, (T0 + N * PAS + 0.5) * 1000);
      };
      mr.onstop = function () {
        var blob = new Blob(morceaux, { type: mr.mimeType || mime || 'audio/webm' });
        blob.arrayBuffer()
          .then(function (ab) { return decoder(S.ctx, ab); })
          .then(function (buf) { conclure(buf); })
          .catch(function () { toast('Enregistrement de mesure illisible sur ce navigateur.'); });
      };
      toast('Mesure en cours — laisse le silence pendant trois secondes.');
      mr.start();

      function conclure(buf) {
        var sr = buf.sampleRate, d = buf.getChannelData(0);
        var ecarts = [];
        for (var k = 0; k < N; k++) {
          // On cherche le clic dans sa fenêtre : de son instant théorique
          // jusqu'à 400 ms plus tard.
          var a = Math.max(0, Math.round((T0 + k * PAS - 0.02) * sr));
          var b = Math.min(buf.length, Math.round((T0 + k * PAS + 0.4) * sr));
          var crete = 0, iCrete = -1;
          for (var i = a; i < b; i++) {
            var v = Math.abs(d[i]);
            if (v > crete) { crete = v; iCrete = i; }
          }
          if (crete < 0.05 || iCrete < 0) continue;
          // L'attaque, pas le sommet : on remonte au premier échantillon qui
          // dépasse le tiers de la crête.
          var seuil = crete / 3, iDebut = iCrete;
          while (iDebut > a && Math.abs(d[iDebut - 1]) > seuil) iDebut--;
          ecarts.push(iDebut / sr - (T0 + k * PAS));
        }
        if (ecarts.length < 2) {
          toast('Clic non entendu. Monte le volume, ou saisis la latence à la main.');
          return;
        }
        ecarts.sort(function (x, y) { return x - y; });
        var med = ecarts[Math.floor(ecarts.length / 2)];
        S.latence = Math.max(0, Math.min(0.5, med));
        majPrise();
        toast('Latence mesurée : ' + Math.round(S.latence * 1000) + ' ms, sur ' +
          ecarts.length + ' clics (écart ' +
          Math.round((ecarts[ecarts.length - 1] - ecarts[0]) * 1000) + ' ms).');
      }
    }).catch(function () { toast('Micro refusé ou indisponible.'); });
  }

  function reglagesPrise() {
    var f = document.createElement('div');
    f.className = 'feuille';
    f.innerHTML = '<div class="voile"></div><div class="menu fiche" style="text-align:left">' +
      '<p class="mt">Réglages de prise</p>' +
      '<p class="enr-txt"><b>Au casque.</b> Sans casque, le micro réenregistre ce qui ' +
      'joue : tu te retrouves avec l’instru deux fois, un peu décalée.</p>' +
      '<label class="champ"><span>Latence à rattraper (ms)</span>' +
      '<input type="number" id="pr-lat" min="0" max="500" step="1" value="' +
      Math.round(S.latence * 1000) + '"></label>' +
      '<p class="enr-txt">Ce que tu entends sort déjà en retard, donc tu joues en retard. ' +
      'La prise est remontée d’autant. <b>Mesurer</b> envoie quatre clics et guette leur ' +
      'retour au micro — à faire au haut-parleur, dans le silence.</p>' +
      '<button class="b" data-p="mesurer">Mesurer la latence</button>' +
      '<label class="coche-l"><input type="checkbox" id="pr-dec"' + (S.decompte ? ' checked' : '') +
      '> Décompte d’une mesure avant la prise</label>' +
      '<label class="coche-l"><input type="checkbox" id="pr-comp"' + (S.compresser ? ' checked' : '') +
      (compressionPossible() ? '' : ' disabled') +
      '> Compresser ce qui sort du studio</label>' +
      '<p class="enr-txt">Un WAV pèse ~10,6 Mo la minute, un fichier compressé environ 1. ' +
      'En échange, l’encodeur travaille <b>en temps réel</b> : une maquette de trois minutes ' +
      'demande trois minutes, page ouverte. Il ajoute aussi ~70 ms de silence en tête — sans ' +
      'rien perdre du son.<br>' +
      'Le format est celui du navigateur : <b>mp4/AAC</b> depuis un iPhone, lisible partout ; ' +
      '<b>webm/Opus</b> depuis Chrome, que les vieux Safari ne lisent pas. Pour un fichier à ' +
      'envoyer au groupe depuis un ordinateur, décoche : le WAV s’ouvre chez tout le monde.</p>' +
      '<button class="annuler" data-p="">Fermer</button></div>';
    document.body.appendChild(f);
    var fermerF = function () { f.remove(); };
    f.querySelector('.voile').onclick = fermerF;
    f.querySelector('#pr-lat').oninput = function () {
      var n = parseInt(this.value, 10);
      if (n >= 0 && n <= 500) { S.latence = n / 1000; majPrise(); }
    };
    f.querySelector('#pr-dec').onchange = function () { S.decompte = this.checked; marquerProjet(); };
    f.querySelector('#pr-comp').onchange = function () { S.compresser = this.checked; marquerProjet(); };
    f.querySelectorAll('[data-p]').forEach(function (b) {
      b.onclick = function () {
        if (b.dataset.p === 'mesurer') { fermerF(); mesurerLatence(); }
        else fermerF();
      };
    });
  }

  function majPrise() {
    var b = document.getElementById('st-enr');
    if (b) {
      b.classList.toggle('actif', S.enr);
      b.title = S.enr ? 'Arrêter la prise' : 'Enregistrer une prise';
    }
    var m = document.getElementById('st-mic');
    if (m) m.hidden = !S.enr && !S.flux;
    var el = document.getElementById('studio');
    if (el) el.classList.toggle('enr', S.enr);
  }

  /* ------------------------------------------------------------- ouverture */

  function ouvrir(piste, chanson, parties, apres) {
    if (!possible()) { toast('Ce navigateur n’a pas de moteur audio.'); return; }
    if (S.el) fermer(true);

    S.chanson = chanson; S.parties = parties || []; S.apres = apres || null;
    S.voies = []; S.actif = 0; S.hist = []; S.futur = []; S.sections = [];
    S.sel = { a: null, b: null }; S.tete = 0; S.boucle = false; S.joue = false;
    S.vue = { debut: 0, duree: 1 };

    monter();
    etat('Décodage…');

    S.ctx = new (window.AudioContext || window.webkitAudioContext)();
    S.master = S.ctx.createGain();
    S.analyse = S.ctx.createAnalyser();
    S.analyse.fftSize = 2048;
    S.tampon = new Uint8Array(2048);
    S.master.connect(S.analyse);
    S.analyse.connect(S.ctx.destination);
    // Une seule réverbe pour toutes les voies, alimentée par leurs envois.
    try {
      S.reverb = S.ctx.createConvolver();
      S.reverb.buffer = fabriquerReverb(S.ctx, 1.6, 2.2);
      S.reverb.connect(S.master);
    } catch (e) { S.reverb = null; }

    // La grille part du tempo de la chanson : c'est déjà la bonne valeur dans
    // neuf cas sur dix, et elle reste modifiable ici.
    var bpm = parseInt(chanson.bpm, 10);
    S.grille = {
      on: !!bpm, bpm: bpm && bpm >= 20 && bpm <= 300 ? bpm : 100,
      temps: 4, origine: 0, aimant: true
    };
    S.metro = false; S.mode = 'choisir';
    majGrille();        // la barre a été montée avant que la grille existe

    P.lister(chanson.id).then(function (l) {
      var o = l.reduce(function (n, x) { return n + (x.taille || 0); }, 0);
      S.poids = l.length + ' piste' + (l.length > 1 ? 's' : '') + ' · ' + P.poids(o);
      var z = document.querySelector('.st-nom span');
      if (z) z.textContent = (S.chanson.titre || 'Sans titre') + ' · ' + S.poids;
    });

    S.projetPret = false; S.projetPlaint = false;
    P.lireProjet(chanson.id)
      .catch(function () { return null; })
      .then(function (projet) {
        if (projet && projet.voies && projet.voies.length) return chargerProjet(projet, piste);
        if (!piste) throw new Error('rien à ouvrir');
        return chargerVoie(piste);
      })
      .then(function () {
        etat('');
        S.vue = { debut: 0, duree: dureeTotale() };
        majGrille();
        S.projetPret = true;
        recadrer(false);
        boucleAffichage();
      })
      .catch(function () {
        var webm = !!piste && ((piste.mime || '').indexOf('webm') !== -1 || (piste.mime || '').indexOf('ogg') !== -1);
        etat(webm
          ? 'Ce navigateur ne sait pas décoder le format de cette piste (webm/opus). Exporte-la, reconvertis-la en mp3 ou m4a, et réimporte-la.'
          : 'Piste illisible sur cet appareil.');
      });
  }

  function chargerVoie(piste) {
    return octetsDe(piste)
      .then(function (ab) { return decoder(S.ctx, ab); })
      .then(function (buf) {
        var ch = monterChaine(S.ctx, S.master, S.reverb);
        var v = {
          piste: piste, nom: piste.nom || 'Piste', source: buf,
          pics: resumer(buf),
          montage: [{ d: 0, f: buf.duration, fin: false, fout: false }],
          offset: 0, vol: 1, pan: 0, muet: false, solo: false,
          effets: Object.assign({}, EFFETS_NEUTRES),
          chaine: ch, gain: ch.entree, sonde: ch.sonde, pano: ch.pano,
          tampon: new Uint8Array(2048),
          niveau: 0, sature: false, enregistre: true
        };
        S.voies.push(v);
        majGains();
        return v;
      });
  }

  function ajouterVoie() {
    var dejaLa = S.voies.map(function (v) { return v.piste.id; });
    P.lister(S.chanson.id).then(function (liste) {
      var dispo = liste.filter(function (p) { return dejaLa.indexOf(p.id) === -1; });
      if (!dispo.length) { toast('Toutes les pistes de la chanson sont déjà dans le studio.'); return; }
      var f = document.createElement('div');
      f.className = 'feuille';
      f.innerHTML = '<div class="voile"></div><div class="menu"><p class="mt">Ajouter une voie</p>' +
        dispo.map(function (p) {
          return '<button data-a="' + esc(p.id) + '">' + esc(p.nom) +
            ' <span class="m">' + esc([p.etiquette, P.mmss(p.duree)].filter(Boolean).join(' · ')) + '</span></button>';
        }).join('') +
        '<button data-a="" class="annuler">Annuler</button></div>';
      document.body.appendChild(f);
      var fermerF = function () { f.remove(); };
      f.querySelector('.voile').onclick = fermerF;
      f.querySelectorAll('[data-a]').forEach(function (b) {
        b.onclick = function () {
          var id = b.dataset.a;
          fermerF();
          if (!id) return;
          var p = dispo.filter(function (x) { return x.id === id; })[0];
          if (!p) return;
          toast('Décodage…');
          chargerVoie(p).then(function () {
            S.actif = S.voies.length - 1;
            recadrer(true);
            toast('Voie ajoutée. Cale-la avec ◀ ▶ si besoin.');
          }).catch(function () {
            toast('Cette piste n’est pas décodable sur ce navigateur.');
          });
        };
      });
    });
  }

  function retirerVoie(v) {
    if (S.voies.length <= 1) { toast('Il faut au moins une voie dans le studio.'); return; }
    if (modifie(v) && !v.enregistre &&
        !confirm('« ' + v.nom + ' » porte un montage qui n’est pas sorti en piste. La retirer du projet ?')) return;
    arreterLecture();
    try {
      ['eqG', 'eqM', 'eqA', 'comp', 'rattrapage', 'gain', 'pano', 'sonde', 'envoi'].forEach(function (k) {
        if (v.chaine && v.chaine[k]) v.chaine[k].disconnect();
      });
    } catch (e) {}
    S.voies = S.voies.filter(function (x) { return x !== v; });
    S.hist = S.hist.filter(function (e) { return e.v !== v; });
    S.futur = S.futur.filter(function (e) { return e.v !== v; });
    S.actif = Math.min(S.actif, S.voies.length - 1);
    S.vue = { debut: 0, duree: dureeTotale() };
    recadrer(false);
  }

  function fermer(force) {
    // Plus rien à confirmer : le projet est gardé tout seul, fermer ne perd
    // que la place à l'écran.
    enregistrerProjet();
    if (S.enr) { try { S.prise.mr.stop(); } catch (e) {} S.enr = false; S.prise = null; }
    fermerMicro();
    arreterLecture();
    cancelAnimationFrame(S.raf);
    if (S.ro) { try { S.ro.disconnect(); } catch (e) {} S.ro = null; }
    if (S.ctx && S.ctx.state !== 'closed') { try { S.ctx.close(); } catch (e) {} }
    if (S.el) S.el.remove();
    // On relâche les sources décodées : 21 Mo par minute de stéréo et par voie.
    S.el = null; S.ctx = null; S.master = null; S.voies = []; S.hist = []; S.futur = [];
    S.projetPret = false;
    document.removeEventListener('keydown', clavier);
    if (S.apres) S.apres();
  }

  function etat(msg) {
    var z = document.getElementById('st-etat');
    if (!z) return;
    z.textContent = msg || '';
    z.hidden = !msg;
    var corps = document.getElementById('st-corps');
    if (corps) corps.hidden = !!msg && !S.voies.length;
  }

  /* ------------------------------------------------------------- l'écran */

  function monter() {
    var d = document.createElement('div');
    d.className = 'studio';
    d.id = 'studio';
    d.innerHTML =
      '<header class="st-h">' +
      '<button class="b" id="st-x" aria-label="Fermer le studio">←</button>' +
      '<div class="st-nom"><b>Studio</b>' +
      '<span>' + esc(S.chanson.titre || 'Sans titre') + '</span></div>' +
      '<button class="b" id="st-menu" aria-label="Plus">⋯</button>' +
      '</header>' +
      '<p class="st-etat" id="st-etat" hidden></p>' +
      '<div id="st-corps" hidden>' +
      '<canvas class="st-mini" id="st-mini" height="38"></canvas>' +
      '<div class="st-grille" id="st-grille">' +
      '<button class="b" id="g-on" title="Afficher la grille des mesures">⊞ Grille</button>' +
      '<label class="g-ch">bpm <input type="number" id="g-bpm" min="20" max="300" step="1"></label>' +
      '<label class="g-ch">temps/mes. <input type="number" id="g-temps" min="2" max="12" step="1"></label>' +
      '<button class="b" id="g-caler" title="Le premier temps tombe sur la tête de lecture">Caler la mesure 1</button>' +
      '<button class="b" id="g-aimant" title="Aimanter les gestes sur le temps">🧲</button>' +
      '<button class="b" id="g-metro" title="Clic pendant la lecture">♩ clic</button>' +
      '</div>' +
      '<canvas class="st-regle" id="st-regle" height="18"></canvas>' +
      '<div class="st-sections" id="st-sections"></div>' +
      '<div class="st-voies" id="st-voies"></div>' +
      '<div class="rangee st-ajout"><button class="b" id="st-ajout">+ Ajouter une voie</button></div>' +
      '<div class="st-temps"><span id="st-t">0:00</span><span id="st-sel">aucune sélection</span><span id="st-d">0:00</span></div>' +
      '<p class="st-montage" id="st-montage" hidden></p>' +
      '<div class="st-barre">' +
      '<button class="st-pp" id="st-pp" aria-label="Lecture">▶</button>' +
      '<button class="b st-enr" id="st-enr" title="Enregistrer une prise">⏺</button>' +
      '<button class="b" id="st-enrset" title="Réglages de prise">⚙</button>' +
      '<button class="b" id="st-boucle" title="Boucler la sélection">🔁</button>' +
      '<button class="b" id="st-zm" title="Dézoomer">−</button>' +
      '<button class="b" id="st-zp" title="Zoomer">+</button>' +
      '<button class="b" id="st-tout" title="Voir toute la ligne de temps">tout</button>' +
      '<button class="b" id="st-mode" title="Déplacer les voies au lieu de choisir un passage">⇄</button>' +
      '<div class="grow"></div>' +
      '<div class="st-vu mic" id="st-mic" title="Niveau du micro" hidden><i></i></div>' +
      '<div class="st-vu" id="st-vu" title="Niveau de sortie"><i></i></div>' +
      '<button class="b" id="st-rep" title="Poser un repère">⚑</button>' +
      '</div>' +
      '<div class="st-barre st-montage-barre">' +
      '<button class="b" id="st-couper" title="Enlever le passage choisi">✂ Couper</button>' +
      '<button class="b" id="st-garder" title="Ne garder que le passage choisi">Garder</button>' +
      '<button class="b" id="st-fin" title="Le son monte depuis le silence sur le passage choisi">Fondu ↗</button>' +
      '<button class="b" id="st-fout" title="Le son redescend au silence sur le passage choisi">Fondu ↘</button>' +
      '<button class="b" id="st-annuler" title="Annuler la dernière opération">↶</button>' +
      '<button class="b" id="st-refaire" title="Refaire">↷</button>' +
      '<div class="grow"></div>' +
      '<button class="b" id="st-extr" title="Le passage choisi devient une nouvelle piste">Extraire</button>' +
      '<button class="b primaire" id="st-garderm" title="Le montage de la voie devient une nouvelle piste, au volume d’origine">Enregistrer</button>' +
      '</div>' +
      '<div class="lec-reperes" id="st-reperes"></div>' +
      '<p class="st-aide">Glisse sur une voie pour y choisir un passage — c’est elle que ✂ <b>Couper</b>, ' +
      '<b>Garder</b> et les <b>fondus</b> travaillent. Un appui simple pose la tête de lecture. ' +
      'Deux doigts (ou ctrl + molette) pour zoomer.<br>' +
      'Rien n’est écrit dans les fichiers : tout se défait avec ↶. <b>M</b> coupe une voie, ' +
      '<b>S</b> n’écoute qu’elle, <b>◀ ▶</b> la calent au centième de seconde. ' +
      '<b>Extraire</b> sort le passage choisi en nouvelle piste ; <b>Enregistrer</b> sort le montage ' +
      'de la voie. Les originales restent dans la liste.<br>' +
      'Les deux sortent le son <b>au volume d’origine</b> : les curseurs de la console servent à ' +
      's’écouter, pas à graver un niveau. Le <b>mixage</b> (menu ⋯), lui, les prend en compte — ' +
      'volumes, panoramiques, muets et solos compris — et rend toutes les voies en un seul ' +
      'fichier. Avec un passage choisi, il ne mixe que ce passage.<br>' +
      '<b>⏺</b> enregistre une prise par-dessus ce qui joue — au casque, sinon le micro ' +
      'reprend l’instru. ⚙ règle la latence à rattraper et le décompte.<br>' +
      'Avec 🔁 et un passage choisi, <b>⏺ tourne en boucle</b> : chaque tour devient un ' +
      'passage. On choisit le meilleur avec ◀ ▶, ou on prend un bout à chacun — un passage ' +
      'sur l’onde, puis <b>Prendre ici</b>. Les numéros sur l’onde disent d’où vient chaque ' +
      'bout, et <b>Enregistrer</b> en fait une piste.<br>' +
      'Les <b>parties de ta chanson</b> (les « ## Refrain » des paroles) se posent sur la ligne ' +
      'de temps : pose la tête de lecture, <b>+ Poser une partie</b>, choisis-la. Ensuite un clic ' +
      'sur son nom la met <b>en boucle</b>.<br>' +
      '<b>⊞ Grille</b> pose les mesures au tempo de la chanson. <b>Caler la mesure 1</b> met le ' +
      'premier temps sous la tête de lecture — à faire en premier, une grille mal calée est pire ' +
      'que pas de grille. 🧲 aimante les gestes sur le temps, <b>♩ clic</b> donne le métronome ' +
      'pendant la lecture, et <b>⇄</b> fait glisser les voies au lieu de choisir un passage.</p>' +
      '</div>';
    document.body.appendChild(d);
    S.el = d;

    document.getElementById('st-x').onclick = function () { fermer(); };
    document.getElementById('st-pp').onclick = basculer;
    document.getElementById('st-boucle').onclick = function () {
      S.boucle = !S.boucle;
      this.classList.toggle('actif', S.boucle);
      if (S.joue) lancer(position());
    };
    document.getElementById('st-zm').onclick = function () { zoomer(1 / 1.8, centreVue()); };
    document.getElementById('st-zp').onclick = function () { zoomer(1.8, centreVue()); };
    document.getElementById('st-tout').onclick = function () {
      S.vue = { debut: 0, duree: dureeTotale() };
      dessinerTout();
    };
    document.getElementById('st-menu').onclick = menuStudio;
    document.getElementById('st-enr').onclick = demarrerPrise;
    document.getElementById('st-enrset').onclick = reglagesPrise;
    document.getElementById('st-rep').onclick = poserRepere;
    document.getElementById('st-extr').onclick = extraire;
    document.getElementById('st-mode').onclick = function () {
      S.mode = S.mode === 'choisir' ? 'caler' : 'choisir';
      this.classList.toggle('actif', S.mode === 'caler');
      if (S.el) S.el.classList.toggle('calage', S.mode === 'caler');
      toast(S.mode === 'caler'
        ? 'Glisse une voie pour la caler dans le temps.'
        : 'Glisse pour choisir un passage.');
    };
    brancherGrille();
    document.getElementById('st-ajout').onclick = ajouterVoie;
    document.getElementById('st-couper').onclick = couper;
    document.getElementById('st-garder').onclick = garder;
    document.getElementById('st-fin').onclick = function () { fondu('in'); };
    document.getElementById('st-fout').onclick = function () { fondu('out'); };
    document.getElementById('st-annuler').onclick = annuler;
    document.getElementById('st-refaire').onclick = refaire;
    document.getElementById('st-garderm').onclick = enregistrerMontage;

    brancherMini();
    majSections();
    document.addEventListener('keydown', clavier);

    if (window.ResizeObserver) {
      S.ro = new ResizeObserver(function () { mesurer(); dessinerTout(); });
      S.ro.observe(d);
    }
  }

  function brancherGrille() {
    var on = document.getElementById('g-on');
    var bpm = document.getElementById('g-bpm');
    var temps = document.getElementById('g-temps');
    var aimant = document.getElementById('g-aimant');
    var metro = document.getElementById('g-metro');

    on.onclick = function () {
      S.grille.on = !S.grille.on;
      majGrille();
      dessinerTout();
      majInfos();
    };
    bpm.oninput = function () {
      var n = parseInt(bpm.value, 10);
      if (n >= 20 && n <= 300) { S.grille.bpm = n; dessinerTout(); majInfos(); }
    };
    temps.oninput = function () {
      var n = parseInt(temps.value, 10);
      if (n >= 2 && n <= 12) { S.grille.temps = n; dessinerTout(); majInfos(); }
    };
    document.getElementById('g-caler').onclick = function () {
      // L'origine se pose à la tête de lecture, sans aimantation : c'est elle
      // qui définit la grille, elle ne peut pas s'aligner sur elle-même.
      S.grille.origine = S.tete % pasTemps();
      S.grille.on = true;
      majGrille();
      dessinerTout();
      toast('Mesure 1 calée sur la tête de lecture.');
    };
    aimant.onclick = function () { S.grille.aimant = !S.grille.aimant; majGrille(); };
    metro.onclick = function () {
      S.metro = !S.metro;
      majGrille();
      if (S.joue) lancer(position());
    };
    majGrille();
  }

  function majGrille() {
    marquerProjet();
    var G = S.grille;
    var bpm = document.getElementById('g-bpm');
    var temps = document.getElementById('g-temps');
    if (bpm && document.activeElement !== bpm) bpm.value = G.bpm;
    if (temps && document.activeElement !== temps) temps.value = G.temps;
    [['g-on', G.on], ['g-aimant', G.on && G.aimant], ['g-metro', G.on && S.metro]].forEach(function (p) {
      var b = document.getElementById(p[0]);
      if (b) b.classList.toggle('actif', !!p[1]);
    });
    var z = document.getElementById('st-grille');
    if (z) z.classList.toggle('eteinte', !G.on);
    var r = document.getElementById('st-regle');
    if (r) r.hidden = !G.on;
  }

  function clavier(e) {
    // e.target peut être le document lui-même : pas de .matches() dessus.
    var t = e.target;
    if (!S.el || (t && t.tagName && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.key === 'Escape') { e.preventDefault(); fermer(); }
    else if (e.key === ' ') { e.preventDefault(); basculer(); }
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) refaire(); else annuler();
    }
  }

  /* ------------------------------------------------------------- les voies */

  /** Reconstruit la pile des voies. Appelé aux changements de structure, pas
      à chaque image : le mouvement, lui, se dessine sur les calques. */
  function majVoies() {
    var z = document.getElementById('st-voies');
    if (!z) return;
    z.innerHTML = S.voies.map(function (v, i) {
      var d = dureeVoie(v);
      var meta = [P.mmss(d)];
      if (v.offset > 0.004) meta.push('cale +' + v.offset.toFixed(2).replace('.', ',') + ' s');
      if (modifie(v)) meta.push(v.enregistre ? 'montée' : 'montée, pas encore sortie en piste');
      return '<div class="voie' + (i === S.actif ? ' actif' : '') + '" data-i="' + i + '">' +
        '<div class="voie-h">' +
        '<div class="voie-t"><b class="voie-nom">' + esc(v.nom) + '</b>' +
        '<span class="voie-m">' + esc(meta.join(' · ')) + '</span></div>' +
        '<div class="voie-c">' +
        '<button class="voie-b' + (v.muet ? ' on' : '') + '" data-v="muet" title="Muette">M</button>' +
        '<button class="voie-b' + (v.solo ? ' on solo' : '') + '" data-v="solo" title="N’écouter que celle-ci">S</button>' +
        '<label class="voie-r" title="Volume">🔊<input type="range" data-v="vol" min="0" max="150" value="' +
        Math.round(v.vol * 100) + '"></label>' +
        (v.pano ? '<label class="voie-r" title="Panoramique">↔<input type="range" data-v="pan" min="-100" max="100" value="' +
          Math.round(v.pan * 100) + '"></label>' : '') +
        '<button class="voie-b" data-v="moins" title="Avancer de 10 ms">◀</button>' +
        '<button class="voie-b" data-v="plus" title="Retarder de 10 ms">▶</button>' +
        '<button class="voie-b' + (effetsActifs(v) ? ' on' : '') + '" data-v="fx" ' +
        'title="Effets">≋</button>' +
        '<button class="voie-b" data-v="menu" aria-label="Plus">⋯</button>' +
        '<div class="voie-vu" data-v="vu" title="Niveau — touche pour oublier la saturation"><i></i></div>' +
        '</div></div>' +
        (v.prises ? rangeePrises(v) : '') +
        '<div class="voie-scene">' +
        '<canvas class="voie-onde"></canvas>' +
        '<canvas class="voie-calque"></canvas>' +
        '</div></div>';
    }).join('');

    z.querySelectorAll('.voie').forEach(function (el) {
      var i = +el.dataset.i, v = S.voies[i];
      el.querySelectorAll('[data-v]').forEach(function (b) {
        var a = b.dataset.v;
        if (a === 'vol' || a === 'pan') {
          b.oninput = function () {
            if (a === 'vol') v.vol = +b.value / 100; else v.pan = +b.value / 100;
            majGains();
            if (a === 'vol') dessinerTout();
          };
          // Toucher un curseur ne doit pas ouvrir une sélection en dessous.
          b.onpointerdown = function (e) { e.stopPropagation(); };
        } else {
          b.onclick = function (e) {
            e.stopPropagation();
            if (a === 'vu') { v.sature = false; S.satureM = false; return; }
            S.actif = i;
            if (a === 'muet') { v.muet = !v.muet; majGains(); majVoies(); }
            else if (a === 'solo') { v.solo = !v.solo; majGains(); majVoies(); }
            else if (a === 'moins') decaler(v, -NUDGE);
            else if (a === 'plus') decaler(v, NUDGE);
            else if (a === 'fx') feuilleEffets(v);
            else if (a === 'menu') menuVoie(v);
          };
        }
      });
      el.querySelectorAll('[data-k]').forEach(function (b) {
        b.onclick = function (e) {
          e.stopPropagation();
          S.actif = i;
          var a = b.dataset.k;
          if (a === 'prec') choisirPrise(v, v.prises.choix - 1);
          else if (a === 'suiv') choisirPrise(v, v.prises.choix + 1);
          else if (a === 'tout') {
            prendreIci(v, v.prises.choix, 0, v.prises.L);
            toast('Toute la boucle vient du passage ' + (v.prises.choix + 1) + '.');
          } else if (a === 'ici') {
            var z = selLocale(v);
            if (!z) { toast('Choisis d’abord un passage sur l’onde.'); return; }
            prendreIci(v, v.prises.choix, z[0], z[1]);
            toast('Ce bout vient maintenant du passage ' + (v.prises.choix + 1) + '.');
          }
        };
      });
      el.querySelector('.voie-h').onclick = function () {
        if (S.actif === i) return;
        S.actif = i;
        majActif();
      };
      brancherVoie(el, i);
    });

    mesurer();
    dessinerTout();
    majEtatsBoutons();
  }

  /** Rafraîchit la ligne « 0:08 · cale +2,00 s » d'une voie, sans toucher au
      reste : reconstruire pendant un glissement casserait le geste. */
  function majVoieMeta(i) {
    if (!S.el) return;
    var el = S.el.querySelector('.voie[data-i="' + i + '"]');
    var v = S.voies[i];
    if (!el || !v) return;
    var z = el.querySelector('.voie-m');
    if (!z) return;
    var meta = [P.mmss(dureeVoie(v))];
    if (v.offset > 0.004) meta.push('cale +' + v.offset.toFixed(2).replace('.', ',') + ' s');
    if (modifie(v)) meta.push(v.enregistre ? 'montée' : 'montée, pas encore sortie en piste');
    z.textContent = meta.join(' · ');
  }

  /** Changer de voie active : on bascule une classe, on ne reconstruit pas.
      Reconstruire pendant un glissement remplacerait l'élément sous le doigt. */
  function majActif() {
    if (!S.el) return;
    S.el.querySelectorAll('.voie').forEach(function (el) {
      el.classList.toggle('actif', +el.dataset.i === S.actif);
    });
    dessinerTout();
    majInfos();
    majReperes();
  }

  function rangeePrises(v) {
    return '<div class="voie-prises">' +
      '<button class="voie-b" data-k="prec" title="Passage précédent">◀</button>' +
      '<b>Passage ' + (v.prises.choix + 1) + ' / ' + v.prises.n + '</b>' +
      '<button class="voie-b" data-k="suiv" title="Passage suivant">▶</button>' +
      '<button class="voie-b" data-k="tout" title="Ce passage sur toute la boucle">Tout</button>' +
      '<button class="voie-b" data-k="ici" title="Ce passage sur le morceau choisi sur l’onde">Prendre ici</button>' +
      '<span class="m">« Tout » pour l’écouter en entier, « Prendre ici » pour n’en garder qu’un bout</span>' +
      '</div>';
  }

  function menuStudio() {
    var f = document.createElement('div');
    f.className = 'feuille';
    f.innerHTML = '<div class="voile"></div><div class="menu">' +
      '<p class="mt">Projet de studio</p>' +
      '<button data-s="mixer">Mixer toutes les voies en une piste</button>' +
      '<button data-s="garder">Sortir le montage de la voie en piste</button>' +
      '<button data-s="vider" class="danger">Repartir de zéro</button>' +
      '<button data-s="" class="annuler">Annuler</button></div>';
    document.body.appendChild(f);
    var fermerF = function () { f.remove(); };
    f.querySelector('.voile').onclick = fermerF;
    f.querySelectorAll('[data-s]').forEach(function (b) {
      b.onclick = function () {
        var a = b.dataset.s;
        fermerF();
        if (a === 'mixer') mixer();
        else if (a === 'garder') enregistrerMontage();
        else if (a === 'vider') {
          if (!confirm('Vider le studio ? L’arrangement est perdu — les pistes, elles, restent dans la chanson.')) return;
          arreterSauvegardeProjet();
          P.effacerProjet(S.chanson.id).then(function () {
            toast('Projet vidé. Les pistes sont intactes.');
            fermer(true);
          }).catch(function () {
            toast('Le projet n’a pas pu être effacé.');
          });
        }
      };
    });
  }

  function menuVoie(v) {
    var f = document.createElement('div');
    f.className = 'feuille';
    f.innerHTML = '<div class="voile"></div><div class="menu">' +
      '<p class="mt">' + esc(v.nom) + '</p>' +
      '<button data-m="caler">Caler le début sur la tête de lecture</button>' +
      '<button data-m="doubler">Dupliquer la voie</button>' +
      '<button data-m="transposer">Transposer…</button>' +
      '<button data-m="tempo">Caler le tempo…</button>' +
      '<button data-m="zero">Remettre au début</button>' +
      '<button data-m="retirer" class="danger">Retirer du studio</button>' +
      '<button data-m="" class="annuler">Annuler</button></div>';
    document.body.appendChild(f);
    var fermerF = function () { f.remove(); };
    f.querySelector('.voile').onclick = fermerF;
    f.querySelectorAll('[data-m]').forEach(function (b) {
      b.onclick = function () {
        var a = b.dataset.m;
        fermerF();
        if (a === 'caler') decaler(v, S.tete - v.offset);
        else if (a === 'doubler') doublerVoie(v);
        else if (a === 'transposer') feuilleTransposer(v);
        else if (a === 'tempo') feuilleTempo(v);
        else if (a === 'zero') decaler(v, -v.offset);
        else if (a === 'retirer') retirerVoie(v);
      };
    });
  }

  /** Une copie de la voie : la source décodée et son résumé sont PARTAGÉS
      (ils ne sont jamais modifiés), donc une voie en double ne coûte rien. */
  function doublerVoie(v) {
    var ch = monterChaine(S.ctx, S.master, S.reverb);
    var copie = {
      piste: v.piste, nom: v.nom + ' (copie)', source: v.source, pics: v.pics,
      montage: v.montage.map(function (g) { return { d: g.d, f: g.f, fin: g.fin, fout: g.fout }; }),
      offset: v.offset, vol: v.vol, pan: v.pan, muet: false, solo: false,
      effets: Object.assign({}, effetsDe(v)),
      chaine: ch, gain: ch.entree, sonde: ch.sonde, pano: ch.pano,
      tampon: new Uint8Array(2048),
      niveau: 0, sature: false, enregistre: true,
      prises: v.prises ? { n: v.prises.n, L: v.prises.L, debut: v.prises.debut, choix: v.prises.choix } : null
    };
    S.voies.splice(S.voies.indexOf(v) + 1, 0, copie);
    S.actif = S.voies.indexOf(copie);
    majGains();
    recadrer(true);
    toast('Voie dupliquée — elle ne prend pas de mémoire en plus.');
  }

  function feuilleTransposer(v) {
    var n = 0;
    var f = document.createElement('div');
    f.className = 'feuille';
    f.innerHTML = '<div class="voile"></div><div class="menu fiche" style="text-align:left">' +
      '<p class="mt">Transposer « ' + esc(v.nom) + ' »</p>' +
      '<p class="enr-txt">Change la hauteur <b>sans toucher à la durée</b> : une instru ' +
      'trouvée dans la mauvaise tonalité tombe enfin sur la tienne. Un demi-ton par cran, ' +
      'douze pour une octave.</p>' +
      '<div class="tr-rangee">' +
      '<button class="b" data-t="moins">−</button>' +
      '<b id="tr-val">0 demi-ton</b>' +
      '<button class="b" data-t="plus">+</button>' +
      '</div>' +
      '<p class="enr-txt" id="tr-note">Au-delà de cinq demi-tons, le procédé s’entend : ' +
      'la matière se dédouble légèrement sur les attaques. En deçà, c’est propre.</p>' +
      '<p class="enr-txt">Une <b>nouvelle piste</b> est créée et la voie bascule dessus. ' +
      'L’originale reste dans la chanson.</p>' +
      '<button class="b primaire" data-t="go">Transposer</button>' +
      '<button class="annuler" data-t="">Annuler</button></div>';
    document.body.appendChild(f);
    var fermerF = function () { f.remove(); };
    f.querySelector('.voile').onclick = fermerF;
    function maj() {
      var z = f.querySelector('#tr-val');
      // Le vrai signe moins, pas le trait d'union du clavier.
      z.textContent = (n > 0 ? '+' : (n < 0 ? '−' : '')) + Math.abs(n) +
        ' demi-ton' + (Math.abs(n) > 1 ? 's' : '') +
        (n ? ' · ×' + Math.pow(2, n / 12).toFixed(3).replace('.', ',') : '');
      f.querySelector('[data-t="go"]').disabled = !n;
    }
    maj();
    f.querySelectorAll('[data-t]').forEach(function (b) {
      b.onclick = function () {
        var a = b.dataset.t;
        if (a === 'moins') { n = Math.max(-12, n - 1); maj(); }
        else if (a === 'plus') { n = Math.min(12, n + 1); maj(); }
        else if (a === 'go') { fermerF(); lancerTransposition(v, n); }
        else fermerF();
      };
    });
  }

  /** Caler le tempo d'une voie. Deux façons de dire de combien étirer, et la
      première est la bonne quand on fait de la musique : on choisit un passage
      sur l'onde et on dit combien de mesures il fait. */
  function feuilleEffets(v) {
    var e = effetsDe(v);
    var reglages = [
      { k: 'grave', nom: 'Grave', min: -12, max: 12, pas: 1, unite: ' dB', aide: 'sous 120 Hz' },
      { k: 'medium', nom: 'Médium', min: -12, max: 12, pas: 1, unite: ' dB', aide: 'autour de 1 kHz' },
      { k: 'aigu', nom: 'Aigu', min: -12, max: 12, pas: 1, unite: ' dB', aide: 'au-dessus de 6 kHz' },
      { k: 'compression', nom: 'Compression', min: 0, max: 100, pas: 5, unite: ' %', aide: 'tient la voix en place' },
      { k: 'reverbe', nom: 'Réverbe', min: 0, max: 100, pas: 5, unite: ' %', aide: 'décolle du micro' }
    ];
    var f = document.createElement('div');
    f.className = 'feuille';
    f.innerHTML = '<div class="voile"></div><div class="menu fiche" style="text-align:left">' +
      '<p class="mt">Effets · ' + esc(v.nom) + '</p>' +
      reglages.map(function (r) {
        var val = r.k === 'compression' || r.k === 'reverbe' ? Math.round(e[r.k] * 100) : e[r.k];
        return '<label class="fx-l"><span class="fx-n">' + r.nom +
          ' <i>' + r.aide + '</i></span>' +
          '<input type="range" data-f="' + r.k + '" min="' + r.min + '" max="' + r.max +
          '" step="' + r.pas + '" value="' + val + '">' +
          '<b data-fv="' + r.k + '">' + (val > 0 && r.min < 0 ? '+' : '') + val + r.unite + '</b></label>';
      }).join('') +
      '<p class="enr-txt">Tout s’entend tout de suite, et part tel quel dans le mixage. ' +
      'Le compresseur rattrape un peu de volume tout seul.</p>' +
      '<button class="b" data-f2="raz">Tout remettre à plat</button>' +
      '<button class="annuler" data-f2="">Fermer</button></div>';
    document.body.appendChild(f);
    var fermerF = function () { f.remove(); majVoies(); };
    f.querySelector('.voile').onclick = fermerF;

    function poser(k, brut) {
      var val = (k === 'compression' || k === 'reverbe') ? brut / 100 : brut;
      v.effets = Object.assign({}, effetsDe(v));
      v.effets[k] = val;
      majEffets(v);
      marquerProjet();
      var b = f.querySelector('[data-fv="' + k + '"]');
      var r = reglages.filter(function (x) { return x.k === k; })[0];
      b.textContent = (brut > 0 && r.min < 0 ? '+' : '') + brut + r.unite;
    }
    f.querySelectorAll('[data-f]').forEach(function (i) {
      i.oninput = function () { poser(i.dataset.f, +i.value); };
    });
    f.querySelectorAll('[data-f2]').forEach(function (b) {
      b.onclick = function () {
        if (b.dataset.f2 === 'raz') {
          v.effets = Object.assign({}, EFFETS_NEUTRES);
          majEffets(v);
          marquerProjet();
          f.querySelectorAll('[data-f]').forEach(function (i) {
            i.value = 0;
            var r = reglages.filter(function (x) { return x.k === i.dataset.f; })[0];
            f.querySelector('[data-fv="' + i.dataset.f + '"]').textContent = '0' + r.unite;
          });
          toast('Effets remis à plat.');
          return;
        }
        fermerF();
      };
    });
  }

  function feuilleTempo(v) {
    var sel = selLocale(v);
    var mesures = 4, bpmSource = '', alphaManuel = null;
    var dureeMesure = S.grille.on ? pasTemps() * S.grille.temps : 0;

    function alpha() {
      if (alphaManuel !== null) return alphaManuel;
      if (sel && dureeMesure) return (mesures * dureeMesure) / (sel[1] - sel[0]);
      var n = parseFloat(bpmSource);
      if (n >= 20 && n <= 300 && S.grille.on) return n / S.grille.bpm;
      return 1;
    }

    var f = document.createElement('div');
    f.className = 'feuille';
    f.innerHTML = '<div class="voile"></div><div class="menu fiche" style="text-align:left">' +
      '<p class="mt">Caler le tempo de « ' + esc(v.nom) + ' »</p>' +
      '<p class="enr-txt">Change la <b>durée</b> sans toucher à la hauteur, pour qu’une instru ' +
      'enregistrée à un autre tempo tombe sur ta grille.</p>' +
      (!S.grille.on
        ? '<p class="enr-txt">⚠ Allume d’abord la <b>grille</b> : c’est elle qui dit quel tempo viser.</p>'
        : (sel
          ? '<div class="tr-rangee">' +
            '<button class="b" data-e="moins">−</button>' +
            '<b id="tp-val"></b>' +
            '<button class="b" data-e="plus">+</button>' +
            '</div>' +
            '<p class="enr-txt">Le passage choisi dure <b>' + (sel[1] - sel[0]).toFixed(2).replace('.', ',') +
            ' s</b>. Dis combien de mesures il devrait faire, et tout se cale dessus.</p>'
          : '<label class="champ"><span>Tempo de cette voie (bpm)</span>' +
            '<input type="number" id="tp-bpm" min="20" max="300" step="1" placeholder="92"></label>' +
            '<p class="enr-txt">La grille est à <b>' + S.grille.bpm + ' bpm</b>. Pour viser plus juste, ' +
            'choisis plutôt un passage sur l’onde et dis combien de mesures il fait.</p>')) +
      '<p class="enr-txt" id="tp-res"></p>' +
      '<p class="enr-txt">Une <b>nouvelle piste</b> est créée et la voie bascule dessus, avec son ' +
      'montage recalculé. L’originale reste dans la chanson.</p>' +
      '<button class="b primaire" data-e="go">Étirer</button>' +
      '<button class="annuler" data-e="">Annuler</button></div>';
    document.body.appendChild(f);
    var fermerF = function () { f.remove(); };
    f.querySelector('.voile').onclick = fermerF;

    function maj() {
      var a = alpha();
      var val = f.querySelector('#tp-val');
      if (val) val.textContent = mesures + ' mesure' + (mesures > 1 ? 's' : '');
      var res = f.querySelector('#tp-res');
      var d = dureeVoie(v) * a;
      var ecart = Math.round((a - 1) * 100);
      res.innerHTML = (Math.abs(a - 1) < 0.0005)
        ? 'Rien à changer.'
        : 'Facteur <b>×' + a.toFixed(4).replace('.', ',') + '</b> · la voie passerait de ' +
          P.mmss(dureeVoie(v)) + ' à <b>' + P.mmss(d) + '</b>' +
          (Math.abs(ecart) > 25 ? '<br>⚠ ' + Math.abs(ecart) + ' % d’écart : au-delà de 25 % le procédé s’entend.' : '');
      f.querySelector('[data-e="go"]').disabled = !S.grille.on || Math.abs(a - 1) < 0.0005 || a < 0.5 || a > 2;
    }

    var champ = f.querySelector('#tp-bpm');
    if (champ) champ.oninput = function () { bpmSource = this.value; maj(); };
    f.querySelectorAll('[data-e]').forEach(function (b) {
      b.onclick = function () {
        var a = b.dataset.e;
        if (a === 'moins') { mesures = Math.max(1, mesures - 1); maj(); }
        else if (a === 'plus') { mesures = Math.min(64, mesures + 1); maj(); }
        else if (a === 'go') { fermerF(); lancerEtirement(v, alpha()); }
        else fermerF();
      };
    });
    maj();
  }

  function lancerEtirement(v, a) {
    if (!a || Math.abs(a - 1) < 0.0005) return;
    arreterLecture();
    etat('Étirement… 0 %');
    var base = (v.nom || 'piste').replace(/\s*\(tempo [^)]*\)\s*$/i, '');
    var nom = base + ' (tempo ×' + a.toFixed(3).replace('.', ',') + ')';
    etirerTemps(v.source, a, function (p) {
      etat('Étirement… ' + Math.round(p * 90) + ' %');
    }).then(function (buf) {
      etat('Enregistrement…');
      return fabriquerFichier(buf).then(function (f) {
        return P.ajouter({
          id: K.uid(), chansonId: S.chanson.id, nom: nom,
          etiquette: v.piste.etiquette || 'maquette',
          mime: f.blob.type || 'audio/wav', taille: f.blob.size, duree: buf.duration,
          // Les repères suivent l'étirement, sinon ils pointeraient à côté.
          date: Date.now(), blob: f.blob, venuDe: v.piste.id,
          reperes: (v.piste.reperes || []).map(function (r) {
            return { t: r.t * a, nom: r.nom };
          })
        }).then(function (piste) {
          etat('');
          // La durée change : tout ce qui pointe DANS la source doit suivre.
          var fin = buf.duration;
          v.montage = v.montage.map(function (g) {
            return {
              d: Math.max(0, Math.min(fin, g.d * a)),
              f: Math.max(0, Math.min(fin, g.f * a)),
              fin: g.fin, fout: g.fout
            };
          }).filter(function (g) { return g.f - g.d > 0.0005; });
          if (!v.montage.length) v.montage = [{ d: 0, f: fin, fin: false, fout: false }];
          if (v.prises) {
            v.prises = {
              n: v.prises.n, L: v.prises.L * a, choix: v.prises.choix,
              debut: v.prises.debut.map(function (x) { return x * a; })
            };
          }
          v.piste = piste;
          v.nom = nom;
          v.source = buf;
          v.pics = resumer(buf);
          v.enregistre = true;
          if (S.apres) S.apres();
          recadrer(false);
          toast(nom + ' — ' + P.mmss(buf.duration) + ', ' + P.poids(f.blob.size) +
            '. L’originale reste dans la chanson.');
        });
      });
    }).catch(function () {
      etat('');
      toast('L’étirement n’a pas pu aboutir.');
    });
  }

  function lancerTransposition(v, demiTons) {
    if (!demiTons) return;
    if (typeof OfflineAudioContext === 'undefined') {
      toast('Transposition impossible sur ce navigateur.');
      return;
    }
    arreterLecture();
    etat('Transposition… 0 %');
    var base = (v.nom || 'piste').replace(/\s*\([+−-]?\d+ demi-tons?\)\s*$/i, '');
    var nom = base + ' (' + (demiTons > 0 ? '+' : '−') + Math.abs(demiTons) + ' demi-ton' +
      (Math.abs(demiTons) > 1 ? 's' : '') + ')';
    transposer(v.source, demiTons, function (p) {
      etat('Transposition… ' + Math.round(p * 100) + ' %');
    }).then(function (buf) {
      etat('Enregistrement…');
      return fabriquerFichier(buf).then(function (f) {
        return P.ajouter({
          id: K.uid(), chansonId: S.chanson.id, nom: nom,
          etiquette: v.piste.etiquette || 'maquette',
          mime: f.blob.type || 'audio/wav', taille: f.blob.size, duree: buf.duration,
          date: Date.now(), blob: f.blob, reperes: [], venuDe: v.piste.id
        }).then(function (piste) {
          etat('');
          // La durée n'a pas bougé, donc le montage, les décalages et les
          // passages de prises restent valables tels quels.
          v.piste = piste;
          v.nom = nom;
          v.source = buf;
          v.pics = resumer(buf);
          v.enregistre = true;
          if (S.apres) S.apres();
          recadrer(true);
          toast(nom + ' — ' + P.mmss(buf.duration) + ', ' + P.poids(f.blob.size) +
            '. L’originale reste dans la chanson.');
        });
      });
    }).catch(function () {
      etat('');
      toast('La transposition n’a pas pu aboutir.');
    });
  }

  function majEtatsBoutons() {
    var v = voie();
    var aSel = !!selLocale(v);
    [['st-couper', aSel], ['st-garder', aSel], ['st-fin', aSel], ['st-fout', aSel],
     ['st-annuler', S.hist.length > 0], ['st-refaire', S.futur.length > 0],
     ['st-extr', aSel], ['st-garderm', modifie(v)]].forEach(function (p) {
      var b = document.getElementById(p[0]);
      if (b) b.disabled = !p[1];
    });
  }

  function majInfos() {
    var z = document.getElementById('st-sel');
    if (z) {
      if (S.sel.a === null || S.sel.b === null) z.textContent = 'aucune sélection';
      else {
        var a = Math.min(S.sel.a, S.sel.b), b = Math.max(S.sel.a, S.sel.b);
        var mes = enTemps(b - a);
        z.textContent = P.mmss(a) + ' → ' + P.mmss(b) + '  (' +
          (b - a).toFixed(1).replace('.', ',') + ' s' + (mes ? ' · ' + mes : '') + ')';
      }
    }
    var m = document.getElementById('st-montage');
    var v = voie();
    if (m) {
      if (!modifie(v)) { m.textContent = ''; m.hidden = true; }
      else {
        // On annonce ce qui a disparu, pas le nombre de segments : un fondu
        // découpe la liste sans rien enlever.
        var enleve = v.source.duration - dureeVoie(v);
        var fondus = v.montage.filter(function (g) { return g.fin || g.fout; }).length;
        m.hidden = false;
        m.textContent = v.nom + ' — monté : ' + P.mmss(dureeVoie(v)) + ' sur ' + P.mmss(v.source.duration) +
          (enleve > 0.05 ? ' · ' + enleve.toFixed(1).replace('.', ',') + ' s enlevées' : '') +
          (fondus ? ' · ' + fondus + ' fondu' + (fondus > 1 ? 's' : '') : '') +
          (v.enregistre ? '' : ' · pas encore sorti en piste');
      }
    }
    majEtatsBoutons();
  }

  /* ------------------------------------------------------------- géométrie */

  function mesurer() {
    if (!S.el) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var premiere = S.el.querySelector('.voie-onde');
    if (premiere) {
      var r = premiere.getBoundingClientRect();
      if (r.width > 1) { S.W = Math.round(r.width); S.H = Math.max(1, Math.round(r.height)); }
    }
    S.el.querySelectorAll('.voie-onde, .voie-calque').forEach(function (c) {
      c.width = Math.round(S.W * dpr);
      c.height = Math.round(S.H * dpr);
      c.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
    });
    var regle = document.getElementById('st-regle');
    if (regle && !regle.hidden) {
      var rr = regle.getBoundingClientRect();
      if (rr.width > 1) { S.Wr = Math.round(rr.width); S.Hr = Math.max(1, Math.round(rr.height)); }
      regle.width = Math.round(S.Wr * dpr);
      regle.height = Math.round(S.Hr * dpr);
      regle.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    var mini = document.getElementById('st-mini');
    if (mini) {
      var rm = mini.getBoundingClientRect();
      if (rm.width > 1) { S.Wm = Math.round(rm.width); S.Hm = Math.max(1, Math.round(rm.height)); }
      mini.width = Math.round(S.Wm * dpr);
      mini.height = Math.round(S.Hm * dpr);
      mini.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  function tx(t) { return (t - S.vue.debut) / S.vue.duree * S.W; }
  function xt(x) { return S.vue.debut + x / S.W * S.vue.duree; }
  // Les gestes travaillent en fraction de largeur, jamais en pixels : une
  // mesure ratée (volet replié, onglet caché) fausserait tout le reste.
  function ft(f) { return S.vue.debut + f * S.vue.duree; }
  function centreVue() { return S.vue.debut + S.vue.duree / 2; }

  function zoomer(facteur, ancre) {
    var total = dureeTotale();
    var av = S.vue.duree;
    var ap = Math.max(VUE_MIN, Math.min(total, av / facteur));
    var debut = ancre - (ancre - S.vue.debut) * (ap / av);
    S.vue.duree = ap;
    S.vue.debut = Math.max(0, Math.min(total - ap, debut));
    dessinerTout();
  }

  function couleur(nom) {
    return getComputedStyle(document.documentElement).getPropertyValue(nom).trim();
  }

  /* ------------------------------------------------------------- dessin */

  /** Min/max du signal entendu sur la tranche locale [l0, l1] d'une voie,
      fondus compris. Lu dans le résumé de la source : rien n'est rendu. */
  function picsLocaux(v, l0, l1) {
    var lo = 0, hi = 0, sr = v.source.sampleRate;
    parcourir(v, l0, l1, function (g, s0, s1, lD, lF, f0, f1) {
      var sa = s0 * sr, sb = s1 * sr;
      var a = 0, b = 0;
      if (sb - sa >= BUCKET) {
        var ba = Math.max(0, Math.floor(sa / BUCKET));
        var bb = Math.min(v.pics.nb, Math.ceil(sb / BUCKET));
        for (var k = ba; k < bb; k++) {
          if (v.pics.bas[k] < a) a = v.pics.bas[k];
          if (v.pics.haut[k] > b) b = v.pics.haut[k];
        }
      } else {
        // Zoomé serré : on relit les vrais échantillons, ils sont peu nombreux.
        var ia = Math.max(0, Math.floor(sa)), ib = Math.min(v.source.length, Math.ceil(sb));
        for (var i = ia; i < ib; i++) {
          var val = v.pics.canaux[0][i];
          for (var c = 1; c < v.pics.nc; c++) val += v.pics.canaux[c][i];
          val /= v.pics.nc;
          if (val < a) a = val;
          if (val > b) b = val;
        }
      }
      var gm = Math.max(gainA(g, f0), gainA(g, f1));
      if (a * gm < lo) lo = a * gm;
      if (b * gm > hi) hi = b * gm;
    });
    return [lo, hi];
  }

  function dessinerTout() {
    if (!S.el) return;
    S.el.querySelectorAll('.voie').forEach(function (el) {
      dessinerVoie(S.voies[+el.dataset.i], el.querySelector('.voie-onde'));
    });
    dessinerRegle();
    dessinerMini();
  }

  function dessinerVoie(v, c) {
    if (!v || !c) return;
    var g = c.getContext('2d');
    var W = S.W, H = S.H, mi = H / 2;
    g.clearRect(0, 0, W, H);
    g.fillStyle = couleur('--fond-2') || '#fff';
    g.fillRect(0, 0, W, H);

    dessinerGrille(g, W, H);

    var d = dureeVoie(v);
    var muette = gainVoulu(v) === 0;
    var ampli = Math.min(1.5, Math.max(0.05, v.vol));
    g.fillStyle = muette ? (couleur('--doux') || '#888') : (couleur('--froid') || '#1f5fd0');
    g.globalAlpha = muette ? .45 : 1;
    for (var x = 0; x < W; x++) {
      var l0 = xt(x) - v.offset, l1 = xt(x + 1) - v.offset;
      if (l1 <= 0 || l0 >= d) continue;
      var pk = picsLocaux(v, Math.max(0, l0), Math.min(d, l1));
      var hautVal = Math.max(-1, Math.min(1, pk[1] * ampli));
      var basVal = Math.max(-1, Math.min(1, pk[0] * ampli));
      var y1 = mi - hautVal * (mi - 2), y2 = mi - basVal * (mi - 2);
      g.fillRect(x, y1, 1, Math.max(1, y2 - y1));
    }
    g.globalAlpha = 1;

    dessinerSections(g, W, H);
    dessinerNumerosPrise(g, v, W, H);

    g.strokeStyle = couleur('--trait') || '#ddd';
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, mi + .5); g.lineTo(W, mi + .5); g.stroke();
    // Les bords du contenu : on voit où la voie commence et où elle finit.
    [v.offset, v.offset + d].forEach(function (t) {
      var x = tx(t);
      if (x < -1 || x > W + 1) return;
      g.beginPath(); g.moveTo(Math.round(x) + .5, 0); g.lineTo(Math.round(x) + .5, H); g.stroke();
    });
  }

  /** Les traits de la grille. On s'arrête de dessiner dès que ça devient une
      bouillie : les temps sous 5 px, puis les mesures sous 5 px. */
  function dessinerGrille(g, W, H) {
    if (!S.grille.on) return;
    var pas = pasTemps();
    var pxTemps = pas / S.vue.duree * W;
    if (pxTemps * S.grille.temps < 5) return;
    var n0 = Math.floor(tempsA(S.vue.debut)) - 1;
    var n1 = Math.ceil(tempsA(S.vue.debut + S.vue.duree)) + 1;
    var traitTemps = couleur('--trait') || '#ddd';
    var traitMesure = couleur('--doux') || '#888';
    for (var n = n0; n <= n1; n++) {
      var t = instantDuTemps(n);
      if (t < 0) continue;
      var x = Math.round(tx(t)) + .5;
      if (x < 0 || x > W) continue;
      var mesure = (((n % S.grille.temps) + S.grille.temps) % S.grille.temps) === 0;
      if (!mesure && pxTemps < 5) continue;
      g.strokeStyle = mesure ? traitMesure : traitTemps;
      g.globalAlpha = mesure ? .5 : .3;
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke();
    }
    g.globalAlpha = 1;
  }

  /** La règle : les numéros de mesure, pour savoir où l'on est. */
  function dessinerRegle() {
    var c = document.getElementById('st-regle');
    if (!c || c.hidden || !S.grille.on) return;
    var g = c.getContext('2d');
    var W = S.Wr, H = S.Hr;
    g.clearRect(0, 0, W, H);
    g.fillStyle = couleur('--fond-3') || '#eee';
    g.fillRect(0, 0, W, H);
    var pas = pasTemps() * S.grille.temps;
    var pxMesure = pas / S.vue.duree * W;
    if (pxMesure < 4) return;
    // Un numéro sur 1, sur 2, sur 4… selon la place disponible.
    var saut = 1;
    while (pxMesure * saut < 34) saut *= 2;
    var m0 = Math.floor((S.vue.debut - S.grille.origine) / pas) - 1;
    var m1 = Math.ceil((S.vue.debut + S.vue.duree - S.grille.origine) / pas) + 1;
    g.font = '10px ' + (couleur('--sans') || 'sans-serif');
    g.textBaseline = 'middle';
    for (var m = m0; m <= m1; m++) {
      var t = S.grille.origine + m * pas;
      if (t < 0) continue;
      var x = Math.round(tx(t)) + .5;
      if (x < 0 || x > W) continue;
      g.strokeStyle = couleur('--doux') || '#888';
      g.globalAlpha = .55;
      g.beginPath(); g.moveTo(x, H - 6); g.lineTo(x, H); g.stroke();
      g.globalAlpha = 1;
      if (m % saut === 0 && m >= 0) {
        g.fillStyle = couleur('--doux') || '#888';
        g.fillText(String(m + 1), x + 3, H / 2 - 1);
      }
    }
  }

  /** D'où vient chaque bout : sans ça, un comp est illisible dès qu'on a
      pris trois morceaux à trois passages différents. */
  function dessinerNumerosPrise(g, v, W, H) {
    if (!v.prises) return;
    var pos = 0;
    g.font = '10px ' + (couleur('--sans') || 'sans-serif');
    g.textBaseline = 'top';
    v.montage.forEach(function (seg) {
      var len = seg.f - seg.d;
      var k = priseDe(v, seg);
      var x0 = tx(v.offset + pos), x1 = tx(v.offset + pos + len);
      pos += len;
      if (k < 0 || x1 < 0 || x0 > W) return;
      var large = x1 - x0;
      g.strokeStyle = couleur('--accent') || '#d9431a';
      g.globalAlpha = .5;
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(Math.round(x0) + .5, 0); g.lineTo(Math.round(x0) + .5, H); g.stroke();
      g.globalAlpha = 1;
      if (large > 18) {
        g.fillStyle = couleur('--accent') || '#d9431a';
        g.fillText(String(k + 1), Math.max(2, x0 + 3), 3);
      }
    });
  }

  /** Les parties, en vert, sur toute la hauteur : on voit d'un coup d'œil où
      commence le refrain, même zoomé. */
  function dessinerSections(g, W, H) {
    var l = sectionsTriees();
    if (!l.length) return;
    g.font = '10px ' + (couleur('--sans') || 'sans-serif');
    g.textBaseline = 'top';
    l.forEach(function (x) {
      var px = tx(x.t);
      if (px < -40 || px > W + 1) return;
      g.strokeStyle = couleur('--juste') || '#1a7f37';
      g.globalAlpha = .75;
      g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(Math.round(px) + .5, 0); g.lineTo(Math.round(px) + .5, H); g.stroke();
      g.globalAlpha = 1;
      g.fillStyle = couleur('--juste') || '#1a7f37';
      g.fillText(x.nom, Math.max(2, px + 3), H - 13);
    });
  }

  function dessinerMini() {
    var c = document.getElementById('st-mini');
    var v = voie();
    if (!c || !v) return;
    var g = c.getContext('2d');
    var W = S.Wm, H = S.Hm, mi = H / 2;
    g.clearRect(0, 0, W, H);
    g.fillStyle = couleur('--fond-3') || '#eee';
    g.fillRect(0, 0, W, H);
    g.fillStyle = couleur('--doux') || '#888';
    var total = dureeTotale(), d = dureeVoie(v);
    for (var x = 0; x < W; x++) {
      var l0 = x / W * total - v.offset, l1 = (x + 1) / W * total - v.offset;
      if (l1 <= 0 || l0 >= d) continue;
      var pk = picsLocaux(v, Math.max(0, l0), Math.min(d, l1));
      g.fillRect(x, mi - pk[1] * (mi - 1), 1, Math.max(1, (pk[1] - pk[0]) * (mi - 1)));
    }
    var xa = S.vue.debut / total * W, xb = (S.vue.debut + S.vue.duree) / total * W;
    g.strokeStyle = couleur('--accent') || '#d9431a';
    g.lineWidth = 2;
    g.strokeRect(xa + 1, 1, Math.max(3, xb - xa - 2), H - 2);
  }

  /** Les calques : sélection, repères, tête de lecture. Redessinés à chaque
      image, au-dessus des ondes, qui elles ne bougent pas. */
  function dessinerCalques() {
    if (!S.el) return;
    var p = position();
    var v = voie();
    var sel = bornes();
    S.el.querySelectorAll('.voie').forEach(function (el) {
      var i = +el.dataset.i;
      var c = el.querySelector('.voie-calque');
      if (!c) return;
      var g = c.getContext('2d');
      var W = S.W, H = S.H;
      g.clearRect(0, 0, W, H);

      if (sel) {
        var xa = tx(sel[0]), xb = tx(sel[1]);
        g.fillStyle = couleur('--froid-doux') || 'rgba(31,95,208,.14)';
        g.globalAlpha = i === S.actif ? .55 : .22;
        g.fillRect(xa, 0, Math.max(1, xb - xa), H);
        g.globalAlpha = 1;
        if (i === S.actif) {
          g.strokeStyle = couleur('--froid') || '#1f5fd0';
          g.lineWidth = 1;
          [xa, xb].forEach(function (x) {
            g.beginPath(); g.moveTo(Math.round(x) + .5, 0); g.lineTo(Math.round(x) + .5, H); g.stroke();
          });
        }
      }

      if (i === S.actif && v && !modifie(v)) {
        (v.piste.reperes || []).forEach(function (r) {
          var x = tx(r.t + v.offset);
          if (x < -1 || x > W + 1) return;
          g.strokeStyle = couleur('--juste') || '#1a7f37';
          g.lineWidth = 1;
          g.setLineDash([3, 3]);
          g.beginPath(); g.moveTo(Math.round(x) + .5, 0); g.lineTo(Math.round(x) + .5, H); g.stroke();
          g.setLineDash([]);
        });
      }

      var xp = tx(p);
      if (xp >= 0 && xp <= W) {
        g.strokeStyle = couleur('--accent') || '#d9431a';
        g.lineWidth = 2;
        g.beginPath(); g.moveTo(xp, 0); g.lineTo(xp, H); g.stroke();
      }
    });
  }

  /** Niveau efficace 0 → 1 d'une sonde, et saturation retenue. */
  function lireNiveau(sonde, tampon) {
    sonde.getByteTimeDomainData(tampon);
    var somme = 0, crete = 0;
    for (var i = 0; i < tampon.length; i++) {
      var v = (tampon[i] - 128) / 128;
      somme += v * v;
      var a = Math.abs(v);
      if (a > crete) crete = a;
    }
    return { rms: Math.min(1, Math.sqrt(somme / tampon.length) * 3), crete: crete };
  }

  function majNiveaux() {
    if (!S.el || !S.ctx) return;
    S.el.querySelectorAll('.voie').forEach(function (el) {
      var v = S.voies[+el.dataset.i];
      if (!v || !v.sonde) return;
      var n = lireNiveau(v.sonde, v.tampon);
      v.niveau = Math.max(n.rms, v.niveau * 0.82);
      if (n.crete >= 0.99) v.sature = true;
      var barre = el.querySelector('.voie-vu');
      if (barre) {
        barre.firstChild.style.width = Math.round(v.niveau * 100) + '%';
        barre.classList.toggle('sature', v.sature);
      }
    });
    var mic = document.getElementById('st-mic');
    if (mic && !mic.hidden && S.micAnalyse) {
      var cm = creteMicro();
      S.niveauMic = Math.max(cm, (S.niveauMic || 0) * 0.82);
      mic.firstChild.style.width = Math.round(S.niveauMic * 100) + '%';
      mic.classList.toggle('sature', cm >= 0.99);
    }
    var vu = document.getElementById('st-vu');
    if (vu && S.analyse) {
      var m = lireNiveau(S.analyse, S.tampon);
      S.niveauM = Math.max(m.rms, (S.niveauM || 0) * 0.82);
      if (m.crete >= 0.99) S.satureM = true;
      vu.firstChild.style.width = Math.round(S.niveauM * 100) + '%';
      vu.classList.toggle('sature', !!S.satureM);
    }
  }

  /** Quand on est zoomé, la vue suit la tête de lecture page par page —
      la centrer en continu donne le mal de mer. */
  function suivre(p) {
    var total = dureeTotale();
    if (!S.joue || S.vue.duree >= total - 0.01) return;
    if (p >= S.vue.debut + S.vue.duree * 0.92 || p < S.vue.debut) {
      S.vue.debut = Math.max(0, Math.min(total - S.vue.duree, p - S.vue.duree * 0.08));
      dessinerTout();
    }
  }

  function boucleAffichage() {
    var p0 = position();
    suivre(p0);
    dessinerCalques();
    majNiveaux();
    majTemps();
    if (S.joue) {
      var z = bornes();
      if (S.boucle && z) {
        if (virtuel() > S.armeVirt - 3) armerPlus(4);
      } else if (virtuel() >= (z ? z[1] : dureeTotale()) - 0.01) {
        arreterLecture();
        S.tete = z ? z[0] : 0;
        majBouton();
      }
    }
    S.raf = requestAnimationFrame(boucleAffichage);
  }

  function majTemps() {
    var t = document.getElementById('st-t'), d = document.getElementById('st-d');
    if (!t || !d) return;
    t.textContent = P.mmss(position());
    d.textContent = P.mmss(dureeTotale());
  }

  /* ------------------------------------------------------------- gestes */

  function brancherVoie(el, i) {
    var scene = el.querySelector('.voie-calque');
    if (!scene) return;
    var pointeurs = {}, mode = null, ancreX = 0, ancreT = 0, ecart0 = 0, duree0 = 0;

    // Fraction 0 → 1 de la largeur de la voie.
    function xLocal(e) {
      var r = scene.getBoundingClientRect();
      if (r.width < 1) return 0;
      return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    }

    var offset0 = 0, frac0 = 0;

    scene.addEventListener('pointerdown', function (e) {
      if (!S.voies.length) return;
      try { scene.setPointerCapture(e.pointerId); } catch (err) {}
      pointeurs[e.pointerId] = xLocal(e);
      var n = Object.keys(pointeurs).length;
      if (n === 1 && S.mode === 'caler') {
        if (S.actif !== i) { S.actif = i; majActif(); }
        mode = 'caler';
        frac0 = pointeurs[e.pointerId];
        offset0 = S.voies[i].offset;
        return;
      }
      if (n === 1) {
        // Travailler une voie commence par la toucher.
        if (S.actif !== i) { S.actif = i; majActif(); }
        mode = 'sel';
        ancreT = aimanter(ft(pointeurs[e.pointerId]));
        S.sel = { a: ancreT, b: ancreT };
        majInfos();
      } else if (n === 2) {
        // Deux doigts : on pince pour zoomer, on glisse pour se déplacer.
        mode = 'pince';
        var xs = Object.keys(pointeurs).map(function (k) { return pointeurs[k]; });
        ecart0 = Math.max(0.01, Math.abs(xs[0] - xs[1]));
        ancreX = (xs[0] + xs[1]) / 2;
        ancreT = ft(ancreX);
        duree0 = S.vue.duree;
        S.sel = { a: null, b: null };
        majInfos();
      }
    });

    scene.addEventListener('pointermove', function (e) {
      if (!(e.pointerId in pointeurs)) return;
      pointeurs[e.pointerId] = xLocal(e);
      if (mode === 'caler') {
        var v = S.voies[i];
        if (!v) return;
        var brut = offset0 + (pointeurs[e.pointerId] - frac0) * S.vue.duree;
        // On aimante le DÉBUT de la voie : c'est lui qu'on veut sur un temps.
        v.offset = Math.max(0, aimanter(brut));
        majVoieMeta(i);
        dessinerTout();
        return;
      }
      if (mode === 'sel') {
        S.sel.b = aimanter(ft(pointeurs[e.pointerId]));
        majInfos();
      } else if (mode === 'pince') {
        var xs = Object.keys(pointeurs).map(function (k) { return pointeurs[k]; });
        if (xs.length < 2) return;
        var ecart = Math.max(0.01, Math.abs(xs[0] - xs[1]));
        var centre = (xs[0] + xs[1]) / 2;
        var total = dureeTotale();
        var ap = Math.max(VUE_MIN, Math.min(total, duree0 * (ecart0 / ecart)));
        S.vue.duree = ap;
        S.vue.debut = Math.max(0, Math.min(total - ap, ancreT - centre * ap));
        dessinerTout();
      }
    });

    function relacher(e) {
      if (!(e.pointerId in pointeurs)) return;
      delete pointeurs[e.pointerId];
      if (mode === 'caler') {
        S.voies[i].offset = Math.round(S.voies[i].offset * 1000) / 1000;
        if (S.joue) lancer(position());
        recadrer(true);
      }
      if (mode === 'sel' && S.sel.a !== null && S.sel.b !== null) {
        if (Math.abs(S.sel.b - S.sel.a) < SEUIL_CLIC) {
          // Un appui simple pose la tête de lecture, il n'ouvre pas une sélection.
          var t = S.sel.a;
          S.sel = { a: null, b: null };
          placer(t);
          majInfos();
        } else if (S.joue) {
          lancer(Math.min(S.sel.a, S.sel.b));
        }
      }
      if (!Object.keys(pointeurs).length) mode = null;
    }
    scene.addEventListener('pointerup', relacher);
    scene.addEventListener('pointercancel', relacher);

    scene.addEventListener('wheel', function (e) {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoomer(e.deltaY < 0 ? 1.18 : 1 / 1.18, ft(xLocal(e)));
      } else if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        var total = dureeTotale();
        var large = Math.max(1, scene.getBoundingClientRect().width);
        var pas = e.deltaX / large * S.vue.duree;
        S.vue.debut = Math.max(0, Math.min(total - S.vue.duree, S.vue.debut + pas));
        dessinerTout();
      }
    }, { passive: false });
  }

  function brancherMini() {
    var mini = document.getElementById('st-mini');
    function viser(e) {
      var r = mini.getBoundingClientRect();
      var p = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      var total = dureeTotale();
      S.vue.debut = Math.max(0, Math.min(total - S.vue.duree, p * total - S.vue.duree / 2));
      dessinerTout();
    }
    mini.addEventListener('pointerdown', function (e) {
      try { mini.setPointerCapture(e.pointerId); } catch (err) {}
      mini.dataset.glisse = '1';
      viser(e);
    });
    mini.addEventListener('pointermove', function (e) { if (mini.dataset.glisse) viser(e); });
    mini.addEventListener('pointerup', function () { delete mini.dataset.glisse; });
  }

  /* ------------------------------------------------------------- repères */

  function poserRepere() {
    var v = voie();
    if (!v) return;
    if (v.piste.distante) { toast('Garde-la hors-ligne d’abord : un repère doit se ranger quelque part.'); return; }
    if (modifie(v)) {
      toast('Les repères appartiennent à la piste d’origine. Enregistre le montage, puis pose-les dessus.');
      return;
    }
    var t = position() - v.offset;
    if (t < 0 || t > dureeVoie(v)) { toast('La tête de lecture n’est pas sur « ' + v.nom + ' ».'); return; }
    var deja = (v.piste.reperes || []).length;
    var defaut = S.parties[deja] || ('Repère ' + (deja + 1));
    var nom = prompt('Nom du repère à ' + P.mmss(t), defaut);
    if (nom === null) return;
    var reperes = (v.piste.reperes || []).concat([{ t: t, nom: nom.trim() || defaut }]);
    reperes.sort(function (a, b) { return a.t - b.t; });
    v.piste.reperes = reperes;
    P.maj(v.piste.id, { reperes: reperes }).then(function () { majReperes(); toast('Repère posé.'); });
  }

  function majReperes() {
    var z = document.getElementById('st-reperes');
    if (!z) return;
    var v = voie();
    var r = (v && !modifie(v) && v.piste.reperes) || [];
    z.innerHTML = r.map(function (x, i) {
      return '<button class="rep" data-t="' + (x.t + v.offset) + '" data-i="' + i + '">' +
        esc(x.nom) + ' <span>' + P.mmss(x.t) + '</span></button>';
    }).join('');
    z.querySelectorAll('[data-t]').forEach(function (b) {
      b.onclick = function () { placer(+b.dataset.t); };
    });
  }

  /* ------------------------------------------------------------- sorties */

  function nouvellePiste(v, buf, nom, message) {
    return fabriquerFichier(buf).then(function (f) {
      return P.ajouter({
        id: K.uid(), chansonId: S.chanson.id, nom: nom,
        etiquette: v.piste.etiquette || 'maquette',
        mime: f.blob.type || 'audio/wav', taille: f.blob.size, duree: buf.duration,
        date: Date.now(), blob: f.blob, reperes: [], venuDe: v.piste.id
      }).then(function () {
        toast(message + ' — ' + P.mmss(buf.duration) + ', ' + P.poids(f.blob.size) +
          (f.compresse ? ' (compressé)' : '') +
          (f.ecretes ? '. ⚠ ' + f.ecretes + ' échantillons au-delà de 1 : la source sature.'
                     : '. L’originale est intacte.'));
        if (S.apres) S.apres();
        return true;
      });
    }).catch(function () {
      etat('');
      toast('Enregistrement impossible : espace saturé ?');
      return false;
    });
  }

  /* ------------------------------------------------------------- le mixage */

  // startRendering en version promesse OU rappel : les vieux Safari ne
  // connaissent que le second.
  function rendreHorsLigne(oc) {
    return new Promise(function (res, rej) {
      var p;
      try { p = oc.startRendering(); } catch (e) { rej(e); return; }
      if (p && p.then) { p.then(res, rej); return; }
      oc.oncomplete = function (e) { res(e.renderedBuffer); };
    });
  }

  function creteDe(buf) {
    var c = 0;
    for (var k = 0; k < buf.numberOfChannels; k++) {
      var d = buf.getChannelData(k);
      for (var i = 0; i < d.length; i++) {
        var v = d[i] < 0 ? -d[i] : d[i];
        if (v > c) c = v;
      }
    }
    return c;
  }

  /** Toutes les voies en un seul fichier. Le graphe est reconstruit à
      l'identique dans un contexte hors ligne — mêmes volumes, mêmes
      panoramiques, mêmes muets et solos, mêmes décalages, mêmes fondus — puis
      rendu plus vite que le temps réel. */
  function mixer() {
    if (!S.voies.length) return;
    if (typeof OfflineAudioContext === 'undefined') {
      toast('Ce navigateur ne sait pas rendre un mixage hors ligne.');
      return;
    }
    var z = bornes();
    var a = z ? z[0] : 0;
    var b = z ? z[1] : dureeTotale();
    var duree = b - a;
    if (duree < 0.05) { toast('Rien à mixer.'); return; }

    var sr = S.ctx.sampleRate;
    var oc;
    try {
      oc = new OfflineAudioContext(2, Math.ceil(duree * sr), sr);
    } catch (e) {
      toast('Mixage impossible sur ce navigateur.');
      return;
    }
    var master = oc.createGain();
    master.connect(oc.destination);
    // Même réverbe, mêmes effets, même ordre qu'à l'écoute : c'est la seule
    // façon d'être sûr que le fichier porte ce qu'on a entendu.
    var rev = null;
    try {
      rev = oc.createConvolver();
      rev.buffer = fabriquerReverb(oc, 1.6, 2.2);
      rev.connect(master);
    } catch (e) { rev = null; }
    var chaines = S.voies.map(function (v) {
      var n = monterChaine(oc, master, rev);
      // gainVoulu, donc une voie muette reste muette et un solo reste un solo.
      appliquerEffets(n, effetsDe(v), gainVoulu(v), v.pan);
      return n.entree;
    });

    var muettes = S.voies.filter(function (v) { return gainVoulu(v) === 0; }).length;
    etat('Mixage…');
    programmerDans(oc, function (v, i) { return chaines[i]; }, a, b, 0, null);

    rendreHorsLigne(oc).then(function (buf) {
      etat('');
      var crete = creteDe(buf);
      if (crete > 1.0001) {
        var r = Math.round(crete * 100) / 100;
        if (confirm('Le mixage sature : crête à ' + String(r).replace('.', ',') +
            ' au lieu de 1. Le ramener sous 1 ?\n\nSinon il sera écrêté tel quel.')) {
          var k = 0.99 / crete;
          for (var c = 0; c < buf.numberOfChannels; c++) {
            var d = buf.getChannelData(c);
            for (var i = 0; i < d.length; i++) d[i] *= k;
          }
          toast('Niveau ramené de ' + String(r).replace('.', ',') + ' à 0,99.');
        }
      }
      var nom = 'Mixage' + (z ? ' (' + P.mmss(a) + '–' + P.mmss(b) + ')' : '');
      return fabriquerFichier(buf).then(function (f) {
        return P.ajouter({
          id: K.uid(), chansonId: S.chanson.id, nom: nom, etiquette: 'maquette',
          mime: f.blob.type || 'audio/wav', taille: f.blob.size, duree: buf.duration,
          date: Date.now(), blob: f.blob, reperes: []
        }).then(function () {
          if (S.apres) S.apres();
          toast(nom + ' — ' + S.voies.length + ' voie' + (S.voies.length > 1 ? 's' : '') +
            (muettes ? ' dont ' + muettes + ' muette' + (muettes > 1 ? 's' : '') : '') +
            ' · ' + P.mmss(buf.duration) + ' · ' + P.poids(f.blob.size) +
            (f.compresse ? ' (compressé)' : '') +
            (f.ecretes ? ' · ⚠ ' + f.ecretes + ' échantillons écrêtés' : '') + '.');
          if (f.blob.size > 20 * 1024 * 1024) {
            setTimeout(function () {
              toast('Le mixage pèse ' + P.poids(f.blob.size) + ' : exporte-le et retire-le d’ici.');
            }, 3200);
          }
        });
      });
    }).catch(function () {
      etat('');
      toast('Le mixage n’a pas pu être rendu.');
    });
  }

  function extraire() {
    var v = voie(); if (!v) return;
    var z = selLocale(v);
    if (!z) { toast('Choisis d’abord un passage sur « ' + v.nom + ' ».'); return; }
    var buf = rendreVoie(v, z[0], z[1]);
    var base = (v.nom || 'piste').replace(/\s*\(\d+:\d+.*$/, '');
    nouvellePiste(v, buf, base + ' (' + P.mmss(z[0]) + '–' + P.mmss(z[1]) + ')', 'Passage extrait');
  }

  function enregistrerMontage() {
    var v = voie(); if (!v) return;
    if (!modifie(v)) { toast('Rien n’a été monté sur cette voie.'); return; }
    var buf = rendreVoie(v, 0, dureeVoie(v));
    var base = (v.nom || 'piste').replace(/\s*\(mont[ée]e?\)\s*$/i, '');
    nouvellePiste(v, buf, base + ' (montée)', 'Montage enregistré').then(function (ok) {
      if (ok) { v.enregistre = true; majVoies(); majInfos(); }
    });
  }

  window.Studio = { ouvrir: ouvrir, fermer: fermer, possible: possible, versWav: versWav };
})();
