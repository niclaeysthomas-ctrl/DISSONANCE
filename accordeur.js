/* accordeur.js — détection de hauteur par autocorrélation, et l'écran qui va avec.
   Le micro ne sort pas d'ici : rien n'est enregistré, rien n'est envoyé. */
(function () {
  'use strict';
  var K = window.Carnet;
  var Vues = window.Vues = window.Vues || {};

  var LA = 440;
  var NOMS = ['Do', 'Do♯', 'Ré', 'Ré♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'];

  // Les accordages proposés. Chaque suite va de la 6e corde (la plus grave)
  // à la 1re, en numéros MIDI. Le reste — noms des notes, fréquences, écarts
  // au standard — se déduit de ces six nombres, donc en ajouter un autre
  // tient sur une ligne.
  var ACCORDAGES = [
    { id: 'standard', nom: 'Standard', notes: [40, 45, 50, 55, 59, 64] },  // Mi La Ré Sol Si Mi
    { id: 'dropd', nom: 'Drop D', notes: [38, 45, 50, 55, 59, 64] },       // Ré La Ré Sol Si Mi
    { id: 'dropc', nom: 'Drop C', notes: [36, 43, 48, 53, 57, 62] },       // Do Sol Do Fa La Ré
    { id: 'dadgad', nom: 'DADGAD', notes: [38, 45, 50, 55, 57, 62] }       // Ré La Ré Sol La Ré
  ];

  function freqDe(midi) { return LA * Math.pow(2, (midi - 69) / 12); }
  function nomDe(midi) { return NOMS[((midi % 12) + 12) % 12]; }

  ACCORDAGES.forEach(function (a) {
    a.cordes = a.notes.map(function (m, i) {
      return { nom: nomDe(m), midi: m, grave: i === 0, aigu: i === a.notes.length - 1 };
    });
    a.suite = a.cordes.map(function (c) { return c.nom; }).join(' ');
  });

  function parId(id) {
    for (var i = 0; i < ACCORDAGES.length; i++) if (ACCORDAGES[i].id === id) return ACCORDAGES[i];
    return ACCORDAGES[0];
  }

  // L'accordage visé. CORDES suit : analyser() lit la variable à chaque appel,
  // donc changer d'accordage en cours d'écoute se voit tout de suite.
  var actuel = ACCORDAGES[0];
  var CORDES = actuel.cordes;

  // 55 Hz au bornage, soit une lecture sûre jusque vers 58 Hz — le sommet de
  // corrélation doit avoir un voisin de chaque côté, donc la toute dernière
  // période de la fenêtre ne compte pas. 58 Hz, c'est un ton sous le Do grave
  // d'un drop C : une corde qu'on descend trop bas reste lue au lieu
  // d'afficher « — » au pire moment. Plus bas, 2048 échantillons ne
  // contiennent plus assez de périodes pour que l'autocorrélation tienne.
  var FMIN = 55, FMAX = 1100;

  /** Autocorrélation bornée aux fréquences d'une guitare : FMIN à FMAX. */
  function detecter(buf, sr) {
    var n = buf.length, i, somme = 0;
    for (i = 0; i < n; i++) somme += buf[i] * buf[i];
    var rms = Math.sqrt(somme / n);
    if (rms < 0.008) return { freq: -1, force: rms };   // silence : on ne devine pas

    var lagMin = Math.floor(sr / FMAX), lagMax = Math.min(n - 2, Math.ceil(sr / FMIN));
    var meilleur = -1, meilleurVal = 0, c = new Float32Array(lagMax + 2);

    for (var lag = lagMin; lag <= lagMax; lag++) {
      var s = 0, norme1 = 0, norme2 = 0;
      for (i = 0; i + lag < n; i++) {
        s += buf[i] * buf[i + lag];
        norme1 += buf[i] * buf[i];
        norme2 += buf[i + lag] * buf[i + lag];
      }
      // Corrélation normalisée : une note forte ne gagne pas contre une note juste.
      c[lag] = (norme1 && norme2) ? s / Math.sqrt(norme1 * norme2) : 0;
    }

    // La corrélation culmine autant à une période qu'à deux ou trois : prendre
    // le plus haut sommet, c'est s'exposer à lire l'octave en dessous. On
    // relève donc tous les sommets, puis on garde LE PREMIER qui approche le
    // meilleur — la période la plus courte, donc la vraie.
    var sommets = [];
    for (var l = lagMin + 1; l < lagMax; l++) {
      if (c[l] > c[l - 1] && c[l] >= c[l + 1]) sommets.push(l);
    }
    if (!sommets.length) return { freq: -1, force: rms };
    sommets.forEach(function (l) { if (c[l] > meilleurVal) meilleurVal = c[l]; });
    if (meilleurVal < 0.5) return { freq: -1, force: rms };
    var seuil = meilleurVal * 0.88;
    for (var k = 0; k < sommets.length; k++) {
      if (c[sommets[k]] >= seuil) { meilleur = sommets[k]; break; }
    }
    if (meilleur < 0) return { freq: -1, force: rms };

    // Interpolation parabolique : la vraie période tombe entre deux échantillons.
    var x1 = c[meilleur - 1] || 0, x2 = c[meilleur], x3 = c[meilleur + 1] || 0;
    var a = (x1 + x3 - 2 * x2) / 2, b = (x3 - x1) / 2;
    var periode = a ? meilleur - b / (2 * a) : meilleur;
    return { freq: sr / periode, force: rms, nettete: meilleurVal };
  }

  /** Fréquence → note, octave, écart au demi-ton, corde visée et écart à ELLE.
      fixee : indice d'une corde choisie à la main, qui court-circuite la
      reconnaissance automatique. */
  function analyser(freq, fixee) {
    var midi = 69 + 12 * Math.log2(freq / LA);
    var rond = Math.round(midi);
    var cents = Math.round((midi - rond) * 100);
    var corde = null, ecartMin = 99;
    CORDES.forEach(function (c, i) {
      var d = Math.abs(rond - c.midi);
      if (d < ecartMin) { ecartMin = d; corde = i; }
    });
    // Au-delà de deux demi-tons, deviner la corde visée revient à se tromper
    // de corde : en drop C, un Mi grave encore à sa hauteur d'origine est plus
    // près du Sol de la 5e que du Do qu'on vise. On s'abstient, et on laisse
    // la pastille fixée à la main trancher.
    if (ecartMin > 2) corde = null;
    if (fixee !== null && fixee !== undefined) corde = fixee;
    return {
      nom: nomDe(rond),
      octave: Math.floor(rond / 12) - 1,
      cents: cents,
      corde: corde,
      // En drop D, un Mi grave est juste au demi-ton près mais faux de 200
      // cents par rapport à la cible. C'est cet écart-là qui compte.
      ecart: corde === null ? null : Math.round((midi - CORDES[corde].midi) * 100)
    };
  }


  /* ------------------------------------------------------------- l'écran */

  var moteur = { ctx: null, flux: null, analyse: null, tampon: null, raf: 0, source: null };

  function arreter() {
    cancelAnimationFrame(moteur.raf);
    if (moteur.flux) moteur.flux.getTracks().forEach(function (p) { p.stop(); });
    if (moteur.ctx && moteur.ctx.state !== 'closed') { try { moteur.ctx.close(); } catch (e) {} }
    moteur.ctx = null; moteur.flux = null; moteur.analyse = null; moteur.source = null;
  }

  // sourceFactory sert aux essais : on peut brancher autre chose que le micro.
  function demarrer(sourceFactory) {
    var p = sourceFactory
      ? Promise.resolve(null)
      : navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        });
    return p.then(function (flux) {
      moteur.flux = flux;
      moteur.ctx = new (window.AudioContext || window.webkitAudioContext)();
      moteur.analyse = moteur.ctx.createAnalyser();
      moteur.analyse.fftSize = 2048;
      moteur.tampon = new Float32Array(moteur.analyse.fftSize);
      moteur.source = sourceFactory ? sourceFactory(moteur.ctx) : moteur.ctx.createMediaStreamSource(flux);
      moteur.source.connect(moteur.analyse);
      return moteur;
    });
  }

  function mesurer() {
    if (!moteur.analyse) return null;
    moteur.analyse.getFloatTimeDomainData(moteur.tampon);
    var d = detecter(moteur.tampon, moteur.ctx.sampleRate);
    if (d.freq < 0) return null;
    var a = analyser(d.freq, fixee);
    a.freq = d.freq;
    return a;
  }

  // Sous 100 Hz la décimale se lit encore ; au-dessus elle n'apporte rien et
  // élargit la pastille, qui doit tenir à six de front sur un téléphone.
  function hz(f) {
    return String(f < 100 ? Math.round(f * 10) / 10 : Math.round(f)).replace('.', ',') + ' Hz';
  }

  // La corde qu'on accorde, quand on l'a désignée du doigt. null = c'est la
  // note entendue qui décide.
  var fixee = null;

  var RANGS = ['6e', '5e', '4e', '3e', '2e', '1re'];

  function rangCordes() {
    return CORDES.map(function (c, i) {
      return '<button type="button" class="corde' + (i === fixee ? ' fixee' : '') +
        '" data-c="' + i + '">' + c.nom +
        '<small>' + (c.grave ? 'grave' : c.aigu ? 'aiguë' : '&nbsp;') + '</small>' +
        '<em>' + hz(freqDe(c.midi)) + '</em></button>';
    }).join('');
  }

  /** « d'un ton », « de 2 tons »… à partir d'un écart en demi-tons. */
  function tons(demi) {
    var t = Math.abs(demi) / 2;
    if (t === 0.5) return 'd’un demi-ton';
    if (t === 1) return 'd’un ton';
    return 'de ' + String(t).replace('.', ',') + (t < 2 ? ' ton' : ' tons');
  }

  function enumerer(mots) {
    if (mots.length < 2) return mots[0] || '';
    return mots.slice(0, -1).join(', ') + ' et ' + mots[mots.length - 1];
  }

  /** Ce qu'il y a à faire pour passer du standard à l'accordage choisi.
      Déduit des six nombres, donc toujours d'accord avec eux. */
  function conseil() {
    if (fixee !== null) {
      return 'Tu accordes la ' + RANGS[fixee] + ' corde : ' + CORDES[fixee].nom + ', ' +
        hz(freqDe(CORDES[fixee].midi)) + '. Touche-la encore pour revenir en automatique.';
    }
    var base = ACCORDAGES[0].notes, groupes = {}, bouge = 0;
    actuel.notes.forEach(function (m, i) {
      var d = m - base[i];
      if (!d) return;
      (groupes[d] = groupes[d] || []).push('la ' + RANGS[i]);
      bouge++;
    });
    var ecarts = Object.keys(groupes);
    if (!ecarts.length) {
      return 'Les six cordes à vide, de la plus grave à la plus aiguë. ' +
        'Touche une pastille pour n’accorder que cette corde-là.';
    }
    var bouts = ecarts.sort(function (a, b) { return a - b; }).map(function (d) {
      var g = groupes[d], n = g.length;
      // Énumérer cinq cordes sur six n'apprend rien : « les 5 autres » suffit.
      var qui = (n >= 4 && ecarts.length > 1) ? 'les ' + n + ' autres' : enumerer(g);
      var verbe = +d < 0 ? (n > 1 ? 'descendent' : 'descend') : (n > 1 ? 'montent' : 'monte');
      return qui + ' ' + verbe + ' ' + tons(+d);
    });
    var phrase = (bouge === 6 ? 'Les six cordes bougent : ' :
      bouge === 1 ? 'Une seule corde bouge : ' : bouge + ' cordes bougent : ') +
      enumerer(bouts) + '.';
    phrase += bouge === 6
      ? ' Le manche se détend en route : refais un tour complet, les cordes se décalent entre elles.'
      : (bouge === 5 ? ' La dernière ne bouge pas.' : ' Les ' + (6 - bouge) + ' autres ne bougent pas.');
    return phrase;
  }

  /** L'accordage retenu la dernière fois, s'il est encore connu. */
  function memorise() {
    var r = window.Carnet && Carnet.state && Carnet.state.reglages;
    return parId(r && r.accordage);
  }

  Vues.accordeur = function () {
    var app = document.getElementById('app');
    actuel = memorise();
    CORDES = actuel.cordes;
    app.innerHTML = '<h1 class="h1">Accordeur</h1>' +
      '<div class="acc">' +
      '<div class="acc-note" id="acc-note">—</div>' +
      '<div class="acc-sous" id="acc-sous">Joue une corde, à vide.</div>' +
      '<div class="jauge"><span class="j-zone"></span><i class="j-aig" id="j-aig"></i>' +
      '<span class="j-g">♭</span><span class="j-d">♯</span></div>' +
      '<div class="tunings" id="tunings">' + ACCORDAGES.map(function (a) {
        return '<button type="button" class="tun' + (a.id === actuel.id ? ' actif' : '') +
          '" data-t="' + a.id + '">' + a.nom + '<small>' + a.suite + '</small></button>';
      }).join('') + '</div>' +
      '<div class="cordes" id="cordes">' + rangCordes() + '</div>' +
      '<p class="aide centre" id="acc-conseil">' + conseil() + '</p>' +
      '<p class="aide centre" id="acc-etat">Le micro reste sur l’appareil : rien n’est enregistré.</p>' +
      '<p class="centre"><button class="btn primaire" id="acc-go">Activer le micro</button></p>' +
      '</div>';

    document.getElementById('tunings').onclick = function (e) {
      var b = e.target.closest('[data-t]');
      if (!b) return;
      actuel = parId(b.dataset.t);
      CORDES = actuel.cordes;
      fixee = null;              // la corde fixée ne veut plus rien dire ailleurs
      var r = window.Carnet && Carnet.state && Carnet.state.reglages;
      if (r) { r.accordage = actuel.id; Carnet.save(); }
      document.querySelectorAll('#tunings .tun').forEach(function (x) {
        x.className = 'tun' + (x.dataset.t === actuel.id ? ' actif' : '');
      });
      rafraichir();
    };

    // Toucher une corde, c'est dire « c'est celle-là que j'accorde » — seul
    // moyen fiable quand la corde part de trop loin, en drop C par exemple.
    document.getElementById('cordes').onclick = function (e) {
      var el = e.target.closest('[data-c]');
      if (!el) return;
      var i = +el.dataset.c;
      fixee = (fixee === i) ? null : i;
      rafraichir();
    };

    function rafraichir() {
      document.getElementById('cordes').innerHTML = rangCordes();
      document.getElementById('acc-conseil').innerHTML = conseil();
    }

    var bouton = document.getElementById('acc-go');
    bouton.onclick = function () {
      bouton.disabled = true;
      bouton.textContent = 'Écoute…';
      demarrer().then(function () {
        bouton.remove();
        boucle();
      }).catch(function () {
        document.getElementById('acc-etat').innerHTML =
          '<b>Micro refusé.</b> Autorise-le dans les réglages du site, puis recharge.';
        bouton.disabled = false;
        bouton.textContent = 'Réessayer';
      });
    };

    var dernier = 0;
    function boucle() {
      moteur.raf = requestAnimationFrame(boucle);
      var t = performance.now();
      if (t - dernier < 60) return;        // ~16 mesures par seconde, ça suffit
      dernier = t;
      peindre(mesurer());
    }
  };

  function peindre(a) {
    var note = document.getElementById('acc-note');
    if (!note) { arreter(); return; }
    var sous = document.getElementById('acc-sous');
    var aig = document.getElementById('j-aig');

    if (!a) {
      note.textContent = '—';
      note.className = 'acc-note';
      sous.textContent = 'Joue une corde, à vide.';
      aig.style.left = '50%';
      aig.className = 'j-aig';
      document.querySelectorAll('.corde').forEach(function (c, i) {
        c.className = 'corde' + (i === fixee ? ' fixee' : '');
      });
      return;
    }

    // Hors de toute corde de l'accordage (note frettée, ou 6e encore au Mi
    // alors qu'on vise un drop C) : on lit le demi-ton le plus proche, mais
    // sans jamais afficher le vert — un Mi parfaitement juste reste une
    // mauvaise nouvelle quand c'est un Do qu'on attend.
    var hors = a.corde === null;
    var ecart = hors ? a.cents : a.ecart;
    var juste = !hors && Math.abs(ecart) <= 5;
    var mot;
    if (hors) {
      mot = (Math.abs(a.cents) <= 5 ? 'pile sur le demi-ton'
        : (a.cents < 0 ? 'trop bas de ' : 'trop haut de ') + Math.abs(a.cents) + ' cents') +
        ' · aucune corde à vide ici';
    } else if (juste) {
      mot = 'c’est juste';
    } else if (Math.abs(ecart) <= 55) {
      mot = (ecart < 0 ? 'trop bas de ' : 'trop haut de ') + Math.abs(ecart) + ' cents';
    } else {
      var dt = Math.round(Math.abs(ecart) / 50) / 2;
      mot = (ecart > 0 ? 'descends' : 'monte') + ' vers le ' + CORDES[a.corde].nom +
        ' (' + RANGS[a.corde] + ' corde)' +
        ' · ' + String(dt).replace('.', ',') + ' demi-ton' + (dt >= 2 ? 's' : '');
    }
    note.textContent = a.nom;
    note.className = 'acc-note' + (juste ? ' juste' : '');
    sous.textContent = Math.round(a.freq) + ' Hz · ' + mot;
    aig.style.left = (50 + Math.max(-50, Math.min(50, ecart))) + '%';
    aig.className = 'j-aig' + (juste ? ' juste' : '');

    document.querySelectorAll('.corde').forEach(function (c, i) {
      c.className = 'corde' + (i === fixee ? ' fixee' : '') +
        (a.corde === i ? (juste ? ' visee juste' : ' visee') : '');
    });
  }

  window.Accordeur = {
    detecter: detecter, analyser: analyser, demarrer: demarrer,
    arreter: arreter, mesurer: mesurer, freqDe: freqDe, ACCORDAGES: ACCORDAGES,
    get CORDES() { return CORDES; },
    get accordage() { return actuel; }
  };
})();
