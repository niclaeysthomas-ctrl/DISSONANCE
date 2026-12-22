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
  function versWav(buf) {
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
    var pos = 44;
    for (var i = 0; i < n; i++) {
      for (var k = 0; k < nc; k++) {
        var s = canaux[k][i];
        if (s > 1) s = 1; else if (s < -1) s = -1;
        v.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        pos += 2;
      }
    }
    return new Blob([ab], { type: 'audio/wav' });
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
    raf: 0, ro: null, W: 0, H: 0, Wm: 0, Hm: 0
  };

  function voie() { return S.voies[S.actif] || null; }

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
    S.voies.forEach(function (v) {
      if (v.gain) v.gain.gain.value = gainVoulu(v);
      if (v.pano) v.pano.pan.value = v.pan;
    });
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
  function programmer(ligA, ligB, quand) {
    S.voies.forEach(function (v) {
      var d = dureeVoie(v);
      var l0 = Math.max(0, ligA - v.offset);
      var l1 = Math.min(d, ligB - v.offset);
      if (l1 <= l0) return;
      parcourir(v, l0, l1, function (g, s0, s1, lD, lF, f0, f1) {
        var duree = s1 - s0;
        if (duree <= 0.0005) return;
        var t = quand + (v.offset + lD - ligA);
        if (t < S.ctx.currentTime) t = S.ctx.currentTime;
        var src = S.ctx.createBufferSource();
        src.buffer = v.source;
        var gA = gainA(g, f0), gB = gainA(g, f1);
        if (gA === 1 && gB === 1) {
          src.connect(v.gain);
        } else {
          var gn = S.ctx.createGain();
          gn.gain.setValueAtTime(gA, t);
          gn.gain.linearRampToValueAtTime(gB, t + duree);
          src.connect(gn);
          gn.connect(v.gain);
        }
        src.start(t, s0, duree);
        S.noeuds.push(src);
      });
    });
  }

  function armerPlus(n) {
    var z = bornes();
    if (!z) return;
    var len = z[1] - z[0];
    if (len <= 0) return;
    for (var k = 0; k < n; k++) {
      programmer(z[0], z[1], S.t0ctx + (S.armeVirt - S.t0lig));
      S.armeVirt += len;
    }
  }

  function lancer(depuis) {
    arreterLecture();
    if (S.ctx.state === 'suspended') S.ctx.resume();
    var z = bornes();
    var debut = depuis;
    if (z && (debut < z[0] || debut >= z[1] - 0.005)) debut = z[0];
    S.t0ctx = S.ctx.currentTime + AVANCE;
    S.t0lig = debut;
    S.joue = true;
    if (S.boucle && z) {
      programmer(debut, z[1], S.t0ctx);
      S.armeVirt = debut + (z[1] - debut);
      armerPlus(4);
    } else {
      var fin = z ? z[1] : dureeTotale();
      programmer(debut, fin, S.t0ctx);
      S.armeVirt = fin;
    }
    majBouton();
  }

  function arreterLecture() {
    S.noeuds.forEach(function (n) { try { n.stop(); } catch (e) {} });
    S.noeuds = [];
    S.joue = false;
  }

  function basculer() {
    if (!S.voies.length) return;
    if (S.joue) { S.tete = position(); arreterLecture(); majBouton(); }
    else lancer(S.tete);
  }

  function placer(t) {
    S.tete = Math.max(0, Math.min(dureeTotale(), t));
    if (S.joue) lancer(S.tete);
  }

  function majBouton() {
    var b = document.getElementById('st-pp');
    if (!b) return;
    b.textContent = S.joue ? '⏸' : '▶';
    b.setAttribute('aria-label', S.joue ? 'Pause' : 'Lecture');
  }

  /* ------------------------------------------------------------- ouverture */

  function ouvrir(piste, chanson, parties, apres) {
    if (!possible()) { toast('Ce navigateur n’a pas de moteur audio.'); return; }
    if (S.el) fermer(true);

    S.chanson = chanson; S.parties = parties || []; S.apres = apres || null;
    S.voies = []; S.actif = 0; S.hist = []; S.futur = [];
    S.sel = { a: null, b: null }; S.tete = 0; S.boucle = false; S.joue = false;
    S.vue = { debut: 0, duree: 1 };

    monter();
    etat('Décodage…');

    S.ctx = new (window.AudioContext || window.webkitAudioContext)();
    S.master = S.ctx.createGain();
    S.master.connect(S.ctx.destination);

    chargerVoie(piste)
      .then(function () {
        etat('');
        S.vue = { debut: 0, duree: dureeTotale() };
        recadrer(false);
        boucleAffichage();
      })
      .catch(function () {
        var webm = (piste.mime || '').indexOf('webm') !== -1 || (piste.mime || '').indexOf('ogg') !== -1;
        etat(webm
          ? 'Ce navigateur ne sait pas décoder le format de cette piste (webm/opus). Exporte-la, reconvertis-la en mp3 ou m4a, et réimporte-la.'
          : 'Piste illisible sur cet appareil.');
      });
  }

  function chargerVoie(piste) {
    return octetsDe(piste)
      .then(function (ab) { return decoder(S.ctx, ab); })
      .then(function (buf) {
        var gain = S.ctx.createGain();
        var pano = null;
        try { pano = S.ctx.createStereoPanner(); } catch (e) { pano = null; }
        if (pano) { gain.connect(pano); pano.connect(S.master); }
        else gain.connect(S.master);
        var v = {
          piste: piste, nom: piste.nom || 'Piste', source: buf,
          pics: resumer(buf),
          montage: [{ d: 0, f: buf.duration, fin: false, fout: false }],
          offset: 0, vol: 1, pan: 0, muet: false, solo: false,
          gain: gain, pano: pano, enregistre: true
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
        !confirm('Le montage de « ' + v.nom + ' » n’est pas enregistré. La retirer quand même ?')) return;
    arreterLecture();
    try { v.gain.disconnect(); if (v.pano) v.pano.disconnect(); } catch (e) {}
    S.voies = S.voies.filter(function (x) { return x !== v; });
    S.hist = S.hist.filter(function (e) { return e.v !== v; });
    S.futur = S.futur.filter(function (e) { return e.v !== v; });
    S.actif = Math.min(S.actif, S.voies.length - 1);
    S.vue = { debut: 0, duree: dureeTotale() };
    recadrer(false);
  }

  function fermer(force) {
    var enAttente = S.voies.filter(function (v) { return modifie(v) && !v.enregistre; });
    if (!force && S.el && enAttente.length &&
        !confirm(enAttente.length > 1
          ? enAttente.length + ' montages ne sont pas enregistrés. Fermer quand même ?'
          : 'Le montage de « ' + enAttente[0].nom + ' » n’est pas enregistré. Fermer quand même ?')) return;
    arreterLecture();
    cancelAnimationFrame(S.raf);
    if (S.ro) { try { S.ro.disconnect(); } catch (e) {} S.ro = null; }
    if (S.ctx && S.ctx.state !== 'closed') { try { S.ctx.close(); } catch (e) {} }
    if (S.el) S.el.remove();
    // On relâche les sources décodées : 21 Mo par minute de stéréo et par voie.
    S.el = null; S.ctx = null; S.master = null; S.voies = []; S.hist = []; S.futur = [];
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
      '</header>' +
      '<p class="st-etat" id="st-etat" hidden></p>' +
      '<div id="st-corps" hidden>' +
      '<canvas class="st-mini" id="st-mini" height="38"></canvas>' +
      '<div class="st-voies" id="st-voies"></div>' +
      '<div class="rangee st-ajout"><button class="b" id="st-ajout">+ Ajouter une voie</button></div>' +
      '<div class="st-temps"><span id="st-t">0:00</span><span id="st-sel">aucune sélection</span><span id="st-d">0:00</span></div>' +
      '<p class="st-montage" id="st-montage" hidden></p>' +
      '<div class="st-barre">' +
      '<button class="st-pp" id="st-pp" aria-label="Lecture">▶</button>' +
      '<button class="b" id="st-boucle" title="Boucler la sélection">🔁</button>' +
      '<button class="b" id="st-zm" title="Dézoomer">−</button>' +
      '<button class="b" id="st-zp" title="Zoomer">+</button>' +
      '<button class="b" id="st-tout" title="Voir toute la ligne de temps">tout</button>' +
      '<div class="grow"></div>' +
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
      '<button class="b primaire" id="st-garderm" title="Le montage de la voie devient une nouvelle piste">Enregistrer</button>' +
      '</div>' +
      '<div class="lec-reperes" id="st-reperes"></div>' +
      '<p class="st-aide">Glisse sur une voie pour y choisir un passage — c’est elle que ✂ <b>Couper</b>, ' +
      '<b>Garder</b> et les <b>fondus</b> travaillent. Un appui simple pose la tête de lecture. ' +
      'Deux doigts (ou ctrl + molette) pour zoomer.<br>' +
      'Rien n’est écrit dans les fichiers : tout se défait avec ↶. <b>M</b> coupe une voie, ' +
      '<b>S</b> n’écoute qu’elle, <b>◀ ▶</b> la calent au centième de seconde. ' +
      '<b>Extraire</b> sort le passage choisi en nouvelle piste ; <b>Enregistrer</b> sort le montage ' +
      'de la voie. Les originales restent dans la liste.</p>' +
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
    document.getElementById('st-rep').onclick = poserRepere;
    document.getElementById('st-extr').onclick = extraire;
    document.getElementById('st-ajout').onclick = ajouterVoie;
    document.getElementById('st-couper').onclick = couper;
    document.getElementById('st-garder').onclick = garder;
    document.getElementById('st-fin').onclick = function () { fondu('in'); };
    document.getElementById('st-fout').onclick = function () { fondu('out'); };
    document.getElementById('st-annuler').onclick = annuler;
    document.getElementById('st-refaire').onclick = refaire;
    document.getElementById('st-garderm').onclick = enregistrerMontage;

    brancherMini();
    document.addEventListener('keydown', clavier);

    if (window.ResizeObserver) {
      S.ro = new ResizeObserver(function () { mesurer(); dessinerTout(); });
      S.ro.observe(d);
    }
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
      if (modifie(v)) meta.push(v.enregistre ? 'montée' : 'montée, pas enregistrée');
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
        '<button class="voie-b" data-v="menu" aria-label="Plus">⋯</button>' +
        '</div></div>' +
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
            S.actif = i;
            if (a === 'muet') { v.muet = !v.muet; majGains(); majVoies(); }
            else if (a === 'solo') { v.solo = !v.solo; majGains(); majVoies(); }
            else if (a === 'moins') decaler(v, -NUDGE);
            else if (a === 'plus') decaler(v, NUDGE);
            else if (a === 'menu') menuVoie(v);
          };
        }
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

  function menuVoie(v) {
    var f = document.createElement('div');
    f.className = 'feuille';
    f.innerHTML = '<div class="voile"></div><div class="menu">' +
      '<p class="mt">' + esc(v.nom) + '</p>' +
      '<button data-m="caler">Caler le début sur la tête de lecture</button>' +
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
        else if (a === 'zero') decaler(v, -v.offset);
        else if (a === 'retirer') retirerVoie(v);
      };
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
        z.textContent = P.mmss(a) + ' → ' + P.mmss(b) + '  (' + (b - a).toFixed(1).replace('.', ',') + ' s)';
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
          (v.enregistre ? '' : ' · pas encore enregistré');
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
    dessinerMini();
  }

  function dessinerVoie(v, c) {
    if (!v || !c) return;
    var g = c.getContext('2d');
    var W = S.W, H = S.H, mi = H / 2;
    g.clearRect(0, 0, W, H);
    g.fillStyle = couleur('--fond-2') || '#fff';
    g.fillRect(0, 0, W, H);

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

  function boucleAffichage() {
    dessinerCalques();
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

    scene.addEventListener('pointerdown', function (e) {
      if (!S.voies.length) return;
      try { scene.setPointerCapture(e.pointerId); } catch (err) {}
      pointeurs[e.pointerId] = xLocal(e);
      var n = Object.keys(pointeurs).length;
      if (n === 1) {
        // Travailler une voie commence par la toucher.
        if (S.actif !== i) { S.actif = i; majActif(); }
        mode = 'sel';
        ancreT = ft(pointeurs[e.pointerId]);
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
      if (mode === 'sel') {
        S.sel.b = ft(pointeurs[e.pointerId]);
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
    var blob = versWav(buf);
    return P.ajouter({
      id: K.uid(), chansonId: S.chanson.id, nom: nom,
      etiquette: v.piste.etiquette || 'maquette',
      mime: 'audio/wav', taille: blob.size, duree: buf.duration,
      date: Date.now(), blob: blob, reperes: [], venuDe: v.piste.id
    }).then(function () {
      toast(message + ' — ' + P.mmss(buf.duration) + ', ' + P.poids(blob.size) + '. L’originale est intacte.');
      if (S.apres) S.apres();
      return true;
    }).catch(function () {
      toast('Enregistrement impossible : espace saturé ?');
      return false;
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
