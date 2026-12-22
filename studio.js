/* studio.js — le studio : forme d'onde, sélection, boucle, extraction.
   Tout se passe sur l'appareil. Le fichier d'origine n'est JAMAIS modifié :
   extraire un passage fabrique une nouvelle piste à côté. */
(function () {
  'use strict';

  var K = window.Carnet, P = window.Pistes;
  var esc = K.esc, toast = K.toast;

  var SEUIL_CLIC = 0.02;    // en deçà, un glissement est un clic, pas une sélection
  var BUCKET = 256;         // échantillons résumés par pic précalculé
  var VUE_MIN = 0.05;       // on ne zoome pas plus serré que 50 ms à l'écran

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

  /** Un morceau d'AudioBuffer en WAV 16 bits. Pas d'encodeur à embarquer :
      le WAV, c'est un en-tête de 44 octets et les échantillons à la suite. */
  function versWav(buf, t0, t1) {
    var sr = buf.sampleRate;
    var nc = Math.min(2, buf.numberOfChannels);
    var i0 = Math.max(0, Math.round(t0 * sr));
    var i1 = Math.min(buf.length, Math.round(t1 * sr));
    var n = Math.max(0, i1 - i0);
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
    for (var i = i0; i < i1; i++) {
      for (var k = 0; k < nc; k++) {
        var s = canaux[k][i];
        if (s > 1) s = 1; else if (s < -1) s = -1;
        v.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        pos += 2;
      }
    }
    return new Blob([ab], { type: 'audio/wav' });
  }

  /* ------------------------------------------------------------- la vue */

  var S = {
    el: null, ctx: null, source: null, buf: null, pics: null, piste: null, chanson: null,
    parties: [], apres: null,
    // Le montage : des segments qui pointent vers la source. Couper, c'est
    // réécrire cette liste — la source, elle, n'est jamais touchée.
    montage: null, hist: [], futur: [], enregistre: true,
    vue: { debut: 0, duree: 1 },
    sel: { a: null, b: null },
    tete: 0, boucle: false,
    src: null, gain: null, t0: 0, depart: 0, joue: false,
    raf: 0, L: 0, W: 0, H: 0, Hm: 0
  };

  function ouvrir(piste, chanson, parties, apres) {
    if (!possible()) { toast('Ce navigateur n’a pas de moteur audio.'); return; }
    if (S.el) fermer(true);

    S.piste = piste; S.chanson = chanson; S.parties = parties || []; S.apres = apres || null;
    S.sel = { a: null, b: null }; S.tete = 0; S.boucle = false; S.joue = false;
    S.montage = null; S.hist = []; S.futur = []; S.enregistre = true;

    monter();
    etat('Décodage…');

    S.ctx = new (window.AudioContext || window.webkitAudioContext)();
    S.gain = S.ctx.createGain();
    S.gain.connect(S.ctx.destination);

    octetsDe(piste)
      .then(function (ab) { return decoder(S.ctx, ab); })
      .then(function (buf) {
        S.source = buf;
        S.montage = [{ d: 0, f: buf.duration, fin: false, fout: false }];
        S.buf = buf;                       // montage à l'identique : pas de copie
        S.vue = { debut: 0, duree: buf.duration };
        etat('Résumé de l’onde…');
        // Un cran de répit pour que « Résumé de l'onde » s'affiche vraiment
        // avant la boucle de calcul, qui bloque le fil principal.
        return new Promise(function (r) { setTimeout(r, 16); });
      })
      .then(function () {
        S.pics = resumer(S.buf);
        etat('');
        mesurer();
        dessinerOnde();
        boucleAffichage();
        majInfos();
        majMontage();
      })
      .catch(function (e) {
        var webm = (piste.mime || '').indexOf('webm') !== -1 || (piste.mime || '').indexOf('ogg') !== -1;
        etat(webm
          ? 'Ce navigateur ne sait pas décoder le format de cette piste (webm/opus). Exporte-la, reconvertis-la en mp3 ou m4a, et réimporte-la.'
          : 'Piste illisible sur cet appareil.');
      });
  }

  function fermer(force) {
    if (!force && S.el && modifie() && !S.enregistre &&
        !confirm('Le montage n’est pas enregistré. Fermer quand même ?')) return;
    arreterLecture();
    cancelAnimationFrame(S.raf);
    if (S.ro) { try { S.ro.disconnect(); } catch (e) {} S.ro = null; }
    if (S.ctx && S.ctx.state !== 'closed') { try { S.ctx.close(); } catch (e) {} }
    if (S.el) S.el.remove();
    // On relâche l'AudioBuffer : 21 Mo par minute de stéréo, on ne le garde pas.
    S.el = null; S.ctx = null; S.buf = null; S.source = null; S.pics = null; S.gain = null;
    S.montage = null; S.hist = []; S.futur = [];
    document.removeEventListener('keydown', clavier);
    if (S.apres) S.apres();
  }

  function etat(msg) {
    var z = document.getElementById('st-etat');
    if (!z) return;
    z.textContent = msg || '';
    z.hidden = !msg;
    var corps = document.getElementById('st-corps');
    if (corps) corps.hidden = !!msg;
  }

  function monter() {
    var d = document.createElement('div');
    d.className = 'studio';
    d.id = 'studio';
    d.innerHTML =
      '<header class="st-h">' +
      '<button class="b" id="st-x" aria-label="Fermer le studio">←</button>' +
      '<div class="st-nom"><b>' + esc(S.piste.nom || 'Piste') + '</b>' +
      '<span>' + esc([S.piste.etiquette, P.mmss(S.piste.duree), P.poids(S.piste.taille)].filter(Boolean).join(' · ')) + '</span></div>' +
      '</header>' +
      '<p class="st-etat" id="st-etat" hidden></p>' +
      '<div id="st-corps" hidden>' +
      '<canvas class="st-mini" id="st-mini" height="38"></canvas>' +
      '<div class="st-scene">' +
      '<canvas class="st-onde" id="st-onde"></canvas>' +
      '<canvas class="st-calque" id="st-calque"></canvas>' +
      '</div>' +
      '<div class="st-temps"><span id="st-t">0:00</span><span id="st-sel">aucune sélection</span><span id="st-d">0:00</span></div>' +
      '<p class="st-montage" id="st-montage" hidden></p>' +
      '<div class="st-barre">' +
      '<button class="st-pp" id="st-pp" aria-label="Lecture">▶</button>' +
      '<button class="b" id="st-boucle" title="Boucler la sélection">🔁</button>' +
      '<button class="b" id="st-zm" title="Dézoomer">−</button>' +
      '<button class="b" id="st-zp" title="Zoomer">+</button>' +
      '<button class="b" id="st-tout" title="Voir toute la piste">tout</button>' +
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
      '<button class="b primaire" id="st-garderm" title="Ce que tu entends devient une nouvelle piste">Enregistrer</button>' +
      '</div>' +
      '<div class="lec-reperes" id="st-reperes"></div>' +
      '<p class="st-aide">Glisse sur l’onde pour choisir un passage. Un appui simple y pose la tête de lecture. ' +
      'Deux doigts (ou ctrl + molette) pour zoomer.<br>' +
      '<b>Couper</b>, <b>Garder</b> et les <b>fondus</b> ne touchent jamais au fichier : ils se défont avec ↶. ' +
      '<b>Extraire</b> sort le passage choisi en nouvelle piste ; <b>Enregistrer</b> sort le montage entier. ' +
      'Dans les deux cas l’originale reste dans la liste.</p>' +
      '</div>';
    document.body.appendChild(d);
    S.el = d;

    document.getElementById('st-x').onclick = function () { fermer(); };
    document.getElementById('st-pp').onclick = basculer;
    document.getElementById('st-boucle').onclick = function () {
      S.boucle = !S.boucle;
      this.classList.toggle('actif', S.boucle);
      if (S.joue) lancer(position(), true);
    };
    document.getElementById('st-zm').onclick = function () { zoomer(1 / 1.8, centreVue()); };
    document.getElementById('st-zp').onclick = function () { zoomer(1.8, centreVue()); };
    document.getElementById('st-tout').onclick = function () {
      S.vue = { debut: 0, duree: S.buf ? S.buf.duration : 1 };
      dessinerOnde();
    };
    document.getElementById('st-rep').onclick = poserRepere;
    document.getElementById('st-extr').onclick = extraire;
    document.getElementById('st-couper').onclick = couper;
    document.getElementById('st-garder').onclick = garder;
    document.getElementById('st-fin').onclick = function () { fondu('in'); };
    document.getElementById('st-fout').onclick = function () { fondu('out'); };
    document.getElementById('st-annuler').onclick = annuler;
    document.getElementById('st-refaire').onclick = refaire;
    document.getElementById('st-garderm').onclick = enregistrerMontage;

    brancherGestes();
    majReperes();
    document.addEventListener('keydown', clavier);

    if (window.ResizeObserver) {
      S.ro = new ResizeObserver(function () { mesurer(); dessinerOnde(); });
      S.ro.observe(d);
    }
  }

  function clavier(e) {
    // e.target peut être le document lui-même : pas de .matches() dessus.
    var t = e.target;
    if (!S.el || (t && t.tagName && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.key === 'Escape') { e.preventDefault(); fermer(); }
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) refaire(); else annuler();
    }
    else if (e.key === ' ') { e.preventDefault(); basculer(); }
  }

  /* ------------------------------------------------------------- géométrie */

  function mesurer() {
    var onde = document.getElementById('st-onde');
    var calque = document.getElementById('st-calque');
    var mini = document.getElementById('st-mini');
    if (!onde) return;
    var r = onde.getBoundingClientRect();
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    S.W = Math.max(1, Math.round(r.width));
    S.H = Math.max(1, Math.round(r.height));
    [onde, calque].forEach(function (c) {
      c.width = Math.round(S.W * dpr);
      c.height = Math.round(S.H * dpr);
      c.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
    });
    if (mini) {
      var rm = mini.getBoundingClientRect();
      S.Wm = Math.max(1, Math.round(rm.width));
      S.Hm = Math.max(1, Math.round(rm.height));
      mini.width = Math.round(S.Wm * dpr);
      mini.height = Math.round(S.Hm * dpr);
      mini.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  function tx(t) { return (t - S.vue.debut) / S.vue.duree * S.W; }
  function xt(x) { return S.vue.debut + x / S.W * S.vue.duree; }
  function centreVue() { return S.vue.debut + S.vue.duree / 2; }

  function zoomer(facteur, ancre) {
    if (!S.buf) return;
    var total = S.buf.duration;
    var av = S.vue.duree;
    var ap = Math.max(VUE_MIN, Math.min(total, av / facteur));
    var debut = ancre - (ancre - S.vue.debut) * (ap / av);
    S.vue.duree = ap;
    S.vue.debut = Math.max(0, Math.min(total - ap, debut));
    dessinerOnde();
  }

  function couleur(nom) {
    return getComputedStyle(document.documentElement).getPropertyValue(nom).trim();
  }

  /* ------------------------------------------------------------- dessin */

  function dessinerOnde() {
    var c = document.getElementById('st-onde');
    if (!c || !S.buf || !S.pics) return;
    var g = c.getContext('2d');
    var W = S.W, H = S.H, mi = H / 2;
    g.clearRect(0, 0, W, H);
    g.fillStyle = couleur('--fond-2') || '#fff';
    g.fillRect(0, 0, W, H);

    var sr = S.buf.sampleRate;
    g.fillStyle = couleur('--froid') || '#1f5fd0';
    for (var x = 0; x < W; x++) {
      var ta = S.vue.debut + x / W * S.vue.duree;
      var tb = S.vue.debut + (x + 1) / W * S.vue.duree;
      var sa = ta * sr, sb = tb * sr;
      var lo = 0, hi = 0;
      if (sb - sa >= BUCKET) {
        var ba = Math.max(0, Math.floor(sa / BUCKET));
        var bb = Math.min(S.pics.nb, Math.ceil(sb / BUCKET));
        for (var b = ba; b < bb; b++) {
          if (S.pics.bas[b] < lo) lo = S.pics.bas[b];
          if (S.pics.haut[b] > hi) hi = S.pics.haut[b];
        }
      } else {
        // Zoomé serré : on relit les vrais échantillons, ils sont peu nombreux.
        var ia = Math.max(0, Math.floor(sa)), ib = Math.min(S.buf.length, Math.ceil(sb));
        for (var i = ia; i < ib; i++) {
          var v = S.pics.canaux[0][i];
          for (var k = 1; k < S.pics.nc; k++) v += S.pics.canaux[k][i];
          v /= S.pics.nc;
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      var y1 = mi - hi * (mi - 2), y2 = mi - lo * (mi - 2);
      g.fillRect(x, y1, 1, Math.max(1, y2 - y1));
    }

    g.strokeStyle = couleur('--trait') || '#ddd';
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, mi + .5); g.lineTo(W, mi + .5); g.stroke();

    dessinerMini();
  }

  function dessinerMini() {
    var c = document.getElementById('st-mini');
    if (!c || !S.pics) return;
    var g = c.getContext('2d');
    var W = S.Wm, H = S.Hm, mi = H / 2;
    g.clearRect(0, 0, W, H);
    g.fillStyle = couleur('--fond-3') || '#eee';
    g.fillRect(0, 0, W, H);
    g.fillStyle = couleur('--doux') || '#888';
    var parPx = S.pics.nb / W;
    for (var x = 0; x < W; x++) {
      var ba = Math.floor(x * parPx), bb = Math.max(ba + 1, Math.floor((x + 1) * parPx));
      var lo = 0, hi = 0;
      for (var b = ba; b < bb && b < S.pics.nb; b++) {
        if (S.pics.bas[b] < lo) lo = S.pics.bas[b];
        if (S.pics.haut[b] > hi) hi = S.pics.haut[b];
      }
      g.fillRect(x, mi - hi * (mi - 1), 1, Math.max(1, (hi - lo) * (mi - 1)));
    }
    // La fenêtre visible, pour savoir où l'on se trouve quand on est zoomé.
    var total = S.buf.duration;
    var xa = S.vue.debut / total * W, xb = (S.vue.debut + S.vue.duree) / total * W;
    g.strokeStyle = couleur('--accent') || '#d9431a';
    g.lineWidth = 2;
    g.strokeRect(xa + 1, 1, Math.max(3, xb - xa - 2), H - 2);
  }

  function dessinerCalque() {
    var c = document.getElementById('st-calque');
    if (!c || !S.buf) return;
    var g = c.getContext('2d');
    var W = S.W, H = S.H;
    g.clearRect(0, 0, W, H);

    if (S.sel.a !== null && S.sel.b !== null) {
      var xa = tx(Math.min(S.sel.a, S.sel.b)), xb = tx(Math.max(S.sel.a, S.sel.b));
      g.fillStyle = couleur('--froid-doux') || 'rgba(31,95,208,.14)';
      g.globalAlpha = .55;
      g.fillRect(xa, 0, Math.max(1, xb - xa), H);
      g.globalAlpha = 1;
      g.strokeStyle = couleur('--froid') || '#1f5fd0';
      g.lineWidth = 1;
      [xa, xb].forEach(function (x) {
        g.beginPath(); g.moveTo(Math.round(x) + .5, 0); g.lineTo(Math.round(x) + .5, H); g.stroke();
      });
    }

    (modifie() ? [] : (S.piste.reperes || [])).forEach(function (r) {
      var x = tx(r.t);
      if (x < -1 || x > W + 1) return;
      g.strokeStyle = couleur('--juste') || '#1a7f37';
      g.lineWidth = 1;
      g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(Math.round(x) + .5, 0); g.lineTo(Math.round(x) + .5, H); g.stroke();
      g.setLineDash([]);
    });

    var xt2 = tx(position());
    if (xt2 >= 0 && xt2 <= W) {
      g.strokeStyle = couleur('--accent') || '#d9431a';
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(xt2, 0); g.lineTo(xt2, H); g.stroke();
    }
  }

  function boucleAffichage() {
    dessinerCalque();
    majTemps();
    S.raf = requestAnimationFrame(boucleAffichage);
  }

  function majTemps() {
    var t = document.getElementById('st-t'), d = document.getElementById('st-d');
    if (!t || !S.buf) return;
    t.textContent = P.mmss(position());
    d.textContent = P.mmss(S.buf.duration);
  }

  function majInfos() {
    var z = document.getElementById('st-sel');
    if (!z) return;
    if (S.sel.a === null || S.sel.b === null) { z.textContent = 'aucune sélection'; return; }
    var a = Math.min(S.sel.a, S.sel.b), b = Math.max(S.sel.a, S.sel.b);
    z.textContent = P.mmss(a) + ' → ' + P.mmss(b) + '  (' + (b - a).toFixed(1).replace('.', ',') + ' s)';
  }

  /* ------------------------------------------------------------- le montage

     Un montage est une liste de segments { d, f, fin, fout } : d et f sont des
     temps DANS LA SOURCE, fin/fout disent que le segment monte depuis le
     silence ou y redescend. Couper un passage, c'est réécrire la liste. La
     source reste intacte, donc annuler ne coûte rien : on rejoue la liste. */

  function dureeMontage(m) {
    return (m || S.montage || []).reduce(function (n, g) { return n + (g.f - g.d); }, 0);
  }

  function identite(m) {
    return m.length === 1 && m[0].d === 0 && !m[0].fin && !m[0].fout &&
      Math.abs(m[0].f - S.source.duration) < 1e-6;
  }

  function modifie() { return S.montage && !identite(S.montage); }

  /** Coupe la liste à l'instant t du montage, sans rien supprimer. */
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

  /** Indices des segments entièrement compris dans [a, b] du montage. */
  function dedans(m, a, b) {
    var out = [], pos = 0;
    m.forEach(function (g, i) {
      var len = g.f - g.d;
      if (pos >= a - 1e-6 && pos + len <= b + 1e-6) out.push(i);
      pos += len;
    });
    return out;
  }

  /** Rend le montage en un seul tampon. À l'identique, on garde la source
      telle quelle : pas de copie, donc pas de mémoire doublée pour rien. */
  function rendre() {
    if (identite(S.montage)) { S.buf = S.source; return; }
    var sr = S.source.sampleRate, nc = S.source.numberOfChannels;
    var total = 0;
    var parts = S.montage.map(function (g) {
      var i0 = Math.max(0, Math.round(g.d * sr));
      var i1 = Math.min(S.source.length, Math.round(g.f * sr));
      var n = Math.max(0, i1 - i0);
      total += n;
      return { i0: i0, n: n, fin: g.fin, fout: g.fout };
    });
    var out = S.ctx.createBuffer(nc, Math.max(1, total), sr);
    for (var c = 0; c < nc; c++) {
      var src = S.source.getChannelData(c), dst = out.getChannelData(c);
      var pos = 0;
      for (var k = 0; k < parts.length; k++) {
        var b = parts[k];
        for (var i = 0; i < b.n; i++) {
          var v = src[b.i0 + i];
          if (b.fin) v *= i / b.n;
          else if (b.fout) v *= 1 - i / b.n;
          dst[pos + i] = v;
        }
        pos += b.n;
      }
    }
    S.buf = out;
  }

  /** Applique un nouveau montage : historique, rendu, onde, et l'écran remis
      d'aplomb (la durée vient de changer sous les pieds de la vue). */
  function appliquer(m, garderSelection) {
    if (!m.length) { toast('Il ne resterait rien de la piste.'); return; }
    arreterLecture();
    S.hist.push(S.montage);
    S.futur = [];
    S.montage = m;
    S.enregistre = false;
    refaireRendu(garderSelection);
  }

  function refaireRendu(garderSelection) {
    rendre();
    S.pics = resumer(S.buf);
    var total = S.buf.duration;
    S.vue = { debut: 0, duree: total };
    if (!garderSelection || S.sel.a === null) S.sel = { a: null, b: null };
    else {
      S.sel.a = Math.max(0, Math.min(total, S.sel.a));
      S.sel.b = Math.max(0, Math.min(total, S.sel.b));
    }
    S.tete = Math.max(0, Math.min(total, S.tete));
    majBouton();
    dessinerOnde();
    majInfos();
    majMontage();
    majReperes();
  }

  function couper() {
    var z = bornes();
    if (!z) { toast('Choisis d’abord le passage à couper.'); return; }
    var m = decouperA(decouperA(S.montage, z[0]), z[1]);
    var ix = dedans(m, z[0], z[1]);
    var reste = m.filter(function (_, i) { return ix.indexOf(i) === -1; });
    if (!reste.length) { toast('Il ne resterait rien : utilise plutôt « Garder ».'); return; }
    S.tete = z[0];
    appliquer(reste, false);
    toast('Passage coupé. ↶ pour revenir en arrière.');
  }

  function garder() {
    var z = bornes();
    if (!z) { toast('Choisis d’abord le passage à garder.'); return; }
    var m = decouperA(decouperA(S.montage, z[0]), z[1]);
    var ix = dedans(m, z[0], z[1]);
    var reste = m.filter(function (_, i) { return ix.indexOf(i) !== -1; });
    S.tete = 0;
    appliquer(reste, false);
    toast('Il ne reste que le passage choisi.');
  }

  function fondu(sens) {
    var z = bornes();
    if (!z) { toast('Choisis le passage sur lequel le son doit monter ou descendre.'); return; }
    var m = decouperA(decouperA(S.montage, z[0]), z[1]);
    var ix = dedans(m, z[0], z[1]);
    if (!ix.length) { toast('Passage trop court pour un fondu.'); return; }
    m = m.map(function (g, i) {
      if (ix.indexOf(i) === -1) return g;
      // Un passage porte un fondu, d'entrée ou de sortie — pas les deux.
      return { d: g.d, f: g.f, fin: sens === 'in', fout: sens === 'out' };
    });
    appliquer(m, true);
    toast(sens === 'in' ? 'Fondu d’entrée posé.' : 'Fondu de sortie posé.');
  }

  function annuler() {
    if (!S.hist.length) return;
    arreterLecture();
    S.futur.push(S.montage);
    S.montage = S.hist.pop();
    S.enregistre = identite(S.montage) ? true : S.enregistre;
    refaireRendu(false);
  }

  function refaire() {
    if (!S.futur.length) return;
    arreterLecture();
    S.hist.push(S.montage);
    S.montage = S.futur.pop();
    S.enregistre = false;
    refaireRendu(false);
  }

  function majMontage() {
    var z = document.getElementById('st-montage');
    if (!z || !S.buf || !S.source) return;
    // On annonce ce qui a disparu, pas le nombre de segments : un fondu
    // découpe la liste sans rien enlever, et « 2 coupes » serait un mensonge.
    var enleve = S.source.duration - S.buf.duration;
    var fondus = S.montage.filter(function (g) { return g.fin || g.fout; }).length;
    if (!modifie()) {
      z.textContent = '';
      z.hidden = true;
    } else {
      z.hidden = false;
      z.textContent = 'Monté : ' + P.mmss(S.buf.duration) + ' sur ' + P.mmss(S.source.duration) +
        (enleve > 0.05 ? ' · ' + enleve.toFixed(1).replace('.', ',') + ' s enlevées' : '') +
        (fondus ? ' · ' + fondus + ' fondu' + (fondus > 1 ? 's' : '') : '') +
        (S.enregistre ? '' : ' · pas encore enregistré');
    }
    var aSel = !!bornes();
    [['st-couper', aSel], ['st-garder', aSel], ['st-fin', aSel], ['st-fout', aSel],
     ['st-annuler', S.hist.length > 0], ['st-refaire', S.futur.length > 0],
     ['st-garderm', modifie()]].forEach(function (p) {
      var b = document.getElementById(p[0]);
      if (b) b.disabled = !p[1];
    });
  }

  /** Le montage entier devient une nouvelle piste. L'originale reste en place. */
  function enregistrerMontage() {
    if (!modifie()) { toast('Rien n’a été monté sur cette piste.'); return; }
    var blob = versWav(S.buf, 0, S.buf.duration);
    var base = (S.piste.nom || 'piste').replace(/\s*\(mont[ée]e?\)\s*$/i, '');
    P.ajouter({
      id: K.uid(), chansonId: S.chanson.id, nom: base + ' (montée)',
      etiquette: S.piste.etiquette || 'maquette',
      mime: 'audio/wav', taille: blob.size, duree: S.buf.duration,
      date: Date.now(), blob: blob, reperes: [], venuDe: S.piste.id
    }).then(function () {
      S.enregistre = true;
      majMontage();
      toast('Montage enregistré — ' + P.mmss(S.buf.duration) + ', ' + P.poids(blob.size) +
        '. L’originale est intacte.');
      if (S.apres) S.apres();
    }).catch(function () {
      toast('Enregistrement impossible : espace saturé ?');
    });
  }

  /* ------------------------------------------------------------- gestes */

  function brancherGestes() {
    var scene = document.getElementById('st-calque');
    var mini = document.getElementById('st-mini');
    var pointeurs = {}, mode = null, ancreX = 0, ancreT = 0, ecart0 = 0, duree0 = 0;

    function xLocal(e, el) {
      var r = (el || scene).getBoundingClientRect();
      return Math.max(0, Math.min(r.width, e.clientX - r.left));
    }

    scene.addEventListener('pointerdown', function (e) {
      if (!S.buf) return;
      try { scene.setPointerCapture(e.pointerId); } catch (err) {}
      pointeurs[e.pointerId] = xLocal(e);
      var n = Object.keys(pointeurs).length;
      if (n === 1) {
        mode = 'sel';
        ancreT = xt(pointeurs[e.pointerId]);
        S.sel = { a: ancreT, b: ancreT };
        majInfos();
        majMontage();
      } else if (n === 2) {
        // Deux doigts : on pince pour zoomer, on glisse pour se déplacer.
        mode = 'pince';
        var xs = Object.keys(pointeurs).map(function (k) { return pointeurs[k]; });
        ecart0 = Math.max(10, Math.abs(xs[0] - xs[1]));
        ancreX = (xs[0] + xs[1]) / 2;
        ancreT = xt(ancreX);
        duree0 = S.vue.duree;
        S.sel = { a: null, b: null };
        majInfos();
        majMontage();
      }
    });

    scene.addEventListener('pointermove', function (e) {
      if (!(e.pointerId in pointeurs)) return;
      pointeurs[e.pointerId] = xLocal(e);
      if (mode === 'sel') {
        S.sel.b = xt(pointeurs[e.pointerId]);
        majInfos();
        majMontage();
      } else if (mode === 'pince') {
        var xs = Object.keys(pointeurs).map(function (k) { return pointeurs[k]; });
        if (xs.length < 2) return;
        var ecart = Math.max(10, Math.abs(xs[0] - xs[1]));
        var centre = (xs[0] + xs[1]) / 2;
        var total = S.buf.duration;
        var ap = Math.max(VUE_MIN, Math.min(total, duree0 * (ecart0 / ecart)));
        S.vue.duree = ap;
        S.vue.debut = Math.max(0, Math.min(total - ap, ancreT - (centre / S.W) * ap));
        dessinerOnde();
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
          majMontage();
        } else if (S.joue) {
          lancer(Math.min(S.sel.a, S.sel.b), true);
        }
      }
      if (!Object.keys(pointeurs).length) mode = null;
    }
    scene.addEventListener('pointerup', relacher);
    scene.addEventListener('pointercancel', relacher);

    scene.addEventListener('wheel', function (e) {
      if (!S.buf) return;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoomer(e.deltaY < 0 ? 1.18 : 1 / 1.18, xt(xLocal(e)));
      } else if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        var total = S.buf.duration;
        var pas = e.deltaX / S.W * S.vue.duree;
        S.vue.debut = Math.max(0, Math.min(total - S.vue.duree, S.vue.debut + pas));
        dessinerOnde();
      }
    }, { passive: false });

    // L'aperçu du haut : on y déplace la fenêtre visible.
    function viserMini(e) {
      if (!S.buf) return;
      var r = mini.getBoundingClientRect();
      var p = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      var total = S.buf.duration;
      S.vue.debut = Math.max(0, Math.min(total - S.vue.duree, p * total - S.vue.duree / 2));
      dessinerOnde();
    }
    mini.addEventListener('pointerdown', function (e) {
      try { mini.setPointerCapture(e.pointerId); } catch (err) {}
      mini.dataset.glisse = '1';
      viserMini(e);
    });
    mini.addEventListener('pointermove', function (e) { if (mini.dataset.glisse) viserMini(e); });
    mini.addEventListener('pointerup', function () { delete mini.dataset.glisse; });
  }

  /* ------------------------------------------------------------- lecture */

  function position() {
    if (!S.joue || !S.ctx) return S.tete;
    var t = S.depart + (S.ctx.currentTime - S.t0);
    if (S.boucle && bornes()) {
      var z = bornes();
      if (t > z[1]) {
        var p = z[1] - z[0];
        t = z[0] + ((t - z[0]) % p);
      }
    }
    if (S.buf && t > S.buf.duration) t = S.buf.duration;
    return t;
  }

  function bornes() {
    if (S.sel.a === null || S.sel.b === null) return null;
    var a = Math.min(S.sel.a, S.sel.b), b = Math.max(S.sel.a, S.sel.b);
    return (b - a) < SEUIL_CLIC ? null : [a, b];
  }

  function placer(t) {
    S.tete = Math.max(0, Math.min(S.buf.duration, t));
    if (S.joue) lancer(S.tete, true);
  }

  function basculer() {
    if (!S.buf) return;
    if (S.joue) { S.tete = position(); arreterLecture(); majBouton(); }
    else { lancer(S.tete, false); }
  }

  function lancer(depuis, garderEtat) {
    if (!S.buf) return;
    arreterLecture();
    if (S.ctx.state === 'suspended') S.ctx.resume();
    var z = bornes();
    var src = S.ctx.createBufferSource();
    src.buffer = S.buf;
    src.connect(S.gain);

    var debut = depuis;
    if (z && (debut < z[0] || debut >= z[1])) debut = z[0];

    if (S.boucle && z) {
      src.loop = true;
      src.loopStart = z[0];
      src.loopEnd = z[1];
      src.start(0, debut);
    } else if (z) {
      src.start(0, debut, z[1] - debut);
    } else {
      src.start(0, debut);
    }
    src.onended = function () {
      if (S.src !== src) return;        // remplacé par une nouvelle lecture
      S.joue = false;
      S.tete = z ? z[0] : 0;
      majBouton();
    };
    S.src = src; S.t0 = S.ctx.currentTime; S.depart = debut; S.joue = true;
    majBouton();
    if (!garderEtat) S.tete = debut;
  }

  function arreterLecture() {
    if (S.src) {
      var s = S.src;
      S.src = null;
      try { s.onended = null; s.stop(); } catch (e) {}
    }
    S.joue = false;
  }

  function majBouton() {
    var b = document.getElementById('st-pp');
    if (!b) return;
    b.textContent = S.joue ? '⏸' : '▶';
    b.setAttribute('aria-label', S.joue ? 'Pause' : 'Lecture');
  }

  /* ------------------------------------------------------------- repères */

  function poserRepere() {
    if (!S.buf) return;
    if (S.piste.distante) { toast('Garde-la hors-ligne d’abord : un repère doit se ranger quelque part.'); return; }
    if (modifie()) {
      toast('Les repères appartiennent à la piste d’origine. Enregistre le montage, puis pose-les dessus.');
      return;
    }
    var t = position();
    var deja = (S.piste.reperes || []).length;
    var defaut = S.parties[deja] || ('Repère ' + (deja + 1));
    var nom = prompt('Nom du repère à ' + P.mmss(t), defaut);
    if (nom === null) return;
    var reperes = (S.piste.reperes || []).concat([{ t: t, nom: nom.trim() || defaut }]);
    reperes.sort(function (a, b) { return a.t - b.t; });
    S.piste.reperes = reperes;
    P.maj(S.piste.id, { reperes: reperes }).then(function () { majReperes(); toast('Repère posé.'); });
  }

  function majReperes() {
    var z = document.getElementById('st-reperes');
    if (!z) return;
    var r = (S.piste && !modifie() && S.piste.reperes) || [];
    z.innerHTML = r.map(function (x, i) {
      return '<button class="rep" data-t="' + x.t + '" data-i="' + i + '">' +
        esc(x.nom) + ' <span>' + P.mmss(x.t) + '</span></button>';
    }).join('');
    z.querySelectorAll('[data-t]').forEach(function (b) {
      b.onclick = function () { placer(+b.dataset.t); };
    });
  }

  /* ------------------------------------------------------------- extraction */

  function extraire() {
    var z = bornes();
    if (!z) { toast('Choisis d’abord un passage sur l’onde.'); return; }
    var duree = z[1] - z[0];
    var blob = versWav(S.buf, z[0], z[1]);
    var base = (S.piste.nom || 'piste').replace(/\s*\(\d+:\d+.*$/, '');
    var nom = base + ' (' + P.mmss(z[0]) + '–' + P.mmss(z[1]) + ')';

    P.ajouter({
      id: K.uid(), chansonId: S.chanson.id, nom: nom,
      etiquette: S.piste.etiquette || 'maquette',
      mime: 'audio/wav', taille: blob.size, duree: duree,
      date: Date.now(), blob: blob, reperes: [],
      venuDe: S.piste.id
    }).then(function () {
      toast('Passage extrait — ' + P.mmss(duree) + ', ' + P.poids(blob.size) + '. L’original est intact.');
      if (S.apres) S.apres();
    }).catch(function () {
      toast('Extraction impossible : espace saturé ?');
    });
  }

  window.Studio = { ouvrir: ouvrir, fermer: fermer, possible: possible, versWav: versWav };
})();
