/* Klang: Quizshow-Effekte, synthetisch über WebAudio, ohne Audiodateien.
   Schichten: Hall (Faltung mit erzeugter Raumantwort), Sub-Bass, Pauke, Blechbläser-Akkorde,
   Becken (Schlag und Swell), Wirbel, Streicher-Spannung, Herzschlag.
   Aufruf: Klang.spiele('trommel'|'wusch'|'quiz'|'gewinner'|'stimme'|'tick'|'auftakt') -> Verzögerung in ms bis zur Auflösung.
           Klang.puls(true|false) startet/stoppt den Spannungsteppich.  Klang.lautstaerke(0..1).
   Nur aus einer Nutzeraktion heraus zuerst aufrufen (Browser-Regel für Audio). */
(function (g) {
  let C = null, OUT = null, HALL = null, TROCKEN = null, NB = null, PULS = null;
  const R = Math.random;

  function raum(c, dauer, abfall) {
    const n = Math.floor(c.sampleRate * dauer), b = c.createBuffer(2, n, c.sampleRate);
    for (let k = 0; k < 2; k++) {
      const d = b.getChannelData(k);
      for (let i = 0; i < n; i++) d[i] = (R() * 2 - 1) * Math.pow(1 - i / n, abfall) * (i < 200 ? i / 200 : 1);
    }
    return b;
  }
  function init() {
    if (C) { if (C.state === 'suspended') C.resume(); return C; }
    const K = g.AudioContext || g.webkitAudioContext; if (!K) return null;
    C = new K();
    const comp = C.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 8; comp.ratio.value = 5; comp.attack.value = 0.004; comp.release.value = 0.25;
    OUT = C.createGain(); OUT.gain.value = 0.9;
    TROCKEN = C.createGain(); TROCKEN.gain.value = 1;
    const conv = C.createConvolver(); conv.buffer = raum(C, 3.4, 3.2);
    const hp = C.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 180;
    HALL = C.createGain(); HALL.gain.value = 0.42;
    HALL.connect(hp).connect(conv).connect(comp);
    TROCKEN.connect(comp); comp.connect(OUT).connect(C.destination);
    const n = C.sampleRate * 3; NB = C.createBuffer(1, n, C.sampleRate);
    const d = NB.getChannelData(0); for (let i = 0; i < n; i++) d[i] = R() * 2 - 1;
    return C;
  }
  function ziel(hall, pan) {
    const gn = C.createGain(); let n = gn;
    if (pan && C.createStereoPanner) { const p = C.createStereoPanner(); p.pan.value = pan; gn.connect(p); n = p; }
    n.connect(TROCKEN);
    if (hall) { const h = C.createGain(); h.gain.value = hall; n.connect(h).connect(HALL); }
    return gn;
  }
  function huelle(gn, t, a, g0, dauer, form) {
    gn.gain.setValueAtTime(0.0001, t);
    if (form === 'swell') { gn.gain.exponentialRampToValueAtTime(g0, t + dauer); gn.gain.exponentialRampToValueAtTime(0.0001, t + dauer + 0.08); return t + dauer + 0.1; }
    gn.gain.linearRampToValueAtTime(g0, t + a);
    gn.gain.exponentialRampToValueAtTime(0.0001, t + a + dauer);
    return t + a + dauer + 0.05;
  }
  function rauschen(t, dauer, o) {
    o = o || {};
    const s = C.createBufferSource(); s.buffer = NB;
    const f = C.createBiquadFilter(); f.type = o.typ || 'bandpass'; f.Q.value = o.q || 0.8;
    f.frequency.setValueAtTime(o.f || 1000, t); if (o.f2) f.frequency.exponentialRampToValueAtTime(o.f2, t + dauer);
    const gn = ziel(o.hall ?? 0.5, o.pan); const ende = huelle(gn, t, o.a || 0.003, o.g || 0.4, dauer, o.form);
    if (o.pan2 !== undefined && gn.context.createStereoPanner) { /* Schwenk über die Hüllkurve */ }
    s.connect(f).connect(gn); s.start(t, R() * 1.5); s.stop(ende);
  }
  function ton(t, fq, dauer, o) {
    o = o || {};
    const os = C.createOscillator(); os.type = o.typ || 'sine';
    os.frequency.setValueAtTime(fq, t); if (o.f2) os.frequency.exponentialRampToValueAtTime(o.f2, t + (o.gl || dauer));
    if (o.det) os.detune.value = o.det;
    let n = os;
    if (o.lp) { const f = C.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = o.lq || 1.2;
      f.frequency.setValueAtTime(o.lp[0], t); f.frequency.exponentialRampToValueAtTime(o.lp[1], t + (o.lpt || 0.12));
      if (o.lp[2]) f.frequency.exponentialRampToValueAtTime(o.lp[2], t + dauer * 0.8);
      os.connect(f); n = f; }
    const gn = ziel(o.hall ?? 0.45, o.pan); const ende = huelle(gn, t, o.a || 0.01, o.g || 0.3, dauer, o.form);
    n.connect(gn); os.start(t); os.stop(ende);
  }
  /* Bausteine */
  const sub = (t, g) => ton(t, 62, 1.8, { f2: 28, gl: 1.2, g: g || 1, hall: 0.1 });
  function pauke(t, fq, g) {
    ton(t, fq * 1.6, 1.6, { f2: fq, gl: 0.06, g: g || 0.8, hall: 0.55 });
    ton(t, fq * 2.4, 0.9, { f2: fq * 1.5, gl: 0.06, g: (g || 0.8) * 0.35, hall: 0.55 });
    rauschen(t, 0.25, { typ: 'lowpass', f: 900, g: (g || 0.8) * 0.5, hall: 0.4 });
  }
  function becken(t, g, lang) {
    rauschen(t, lang || 3.2, { typ: 'highpass', f: 5200, g: g || 0.45, hall: 0.6, q: 0.5 });
    rauschen(t, (lang || 3.2) * 0.7, { f: 9000, q: 0.6, g: (g || 0.45) * 0.6, hall: 0.6 });
  }
  const swell = (t, d, g) => rauschen(t, d, { typ: 'highpass', f: 3000, f2: 9000, g: g || 0.5, form: 'swell', hall: 0.5 });
  function blech(t, noten, dauer, g, hell) {
    noten.forEach((fq, i) => {
      const pan = (i - (noten.length - 1) / 2) * 0.35;
      [-9, 0, 8].forEach(det => ton(t, fq, dauer, { typ: 'sawtooth', det, a: 0.035, g: (g || 0.09), lp: [260, hell || 2600, 1100], lpt: 0.09, hall: 0.55, pan }));
      ton(t, fq / 2, dauer, { typ: 'square', a: 0.03, g: (g || 0.09) * 0.5, lp: [200, 900, 400], hall: 0.4, pan });
    });
  }
  function wirbel(t, dauer, g0, g1) {
    let x = 0;
    while (x < dauer) {
      const p = x / dauer, gg = (g0 || 0.05) + ((g1 || 0.5) - (g0 || 0.05)) * Math.pow(p, 1.7);
      rauschen(t + x, 0.11, { f: 1700 + R() * 700, q: 0.7, g: gg, hall: 0.35, pan: (R() - 0.5) * 0.3 });
      ton(t + x, 190, 0.07, { typ: 'triangle', g: gg * 0.5, hall: 0.2 });
      x += 0.04 - 0.012 * p + R() * 0.005;
    }
    for (let y = 0; y < dauer; y += 0.09) pauke(t + y, 73, 0.08 + 0.35 * Math.pow(y / dauer, 2));
  }
  function streicher(t, dauer, basis) {
    [0, 1, 6, 7].forEach((st, i) => {
      const fq = basis * Math.pow(2, st / 12);
      [-6, 6].forEach(det => ton(t, fq, dauer, { typ: 'sawtooth', det, f2: fq * 1.33, gl: dauer, a: dauer * 0.8, g: 0.035, lp: [500, 3200], lpt: dauer, hall: 0.6, pan: (i - 1.5) * 0.3 }));
    });
  }
  function herzschlag(t, g) { ton(t, 58, 0.25, { f2: 40, g: g || 0.9, hall: 0.15 }); ton(t + 0.22, 52, 0.3, { f2: 36, g: (g || 0.9) * 0.7, hall: 0.15 }); }

  const SFX = {
    trommel(t) { // Wirbel, dann orchestraler Schlag
      const L = 2.3; wirbel(t, L, 0.04, 0.55); swell(t + L - 1.2, 1.2, 0.35);
      const h = t + L; sub(h, 1); pauke(h, 73, 1); becken(h, 0.55);
      blech(h, [146.83, 174.61, 220, 293.66], 2.4, 0.085); return L * 1000;
    },
    wusch(t) { // Sog mit Schwenk, dann Einschlag
      swell(t, 0.55, 0.45);
      rauschen(t, 0.7, { f: 250, f2: 5000, q: 1.6, g: 0.75, a: 0.4, hall: 0.4, pan: -0.6 });
      rauschen(t + 0.3, 0.6, { f: 4500, f2: 300, q: 1.3, g: 0.5, a: 0.05, hall: 0.5, pan: 0.6 });
      const h = t + 0.55; sub(h, 0.9); pauke(h, 82, 0.8); blech(h, [110, 164.81, 220], 0.7, 0.08); return 550;
    },
    quiz(t) { // Spannung steigt, dann dreimal Blech: dam – dam – DAAAM
      streicher(t, 2.0, 146.83); herzschlag(t + 0.1, 0.8); herzschlag(t + 0.95, 0.9); swell(t + 0.8, 1.2, 0.4);
      const h = t + 2.0;
      blech(h, [110, 130.81, 164.81], 0.28, 0.1); pauke(h, 55, 0.7);
      blech(h + 0.36, [110, 130.81, 164.81], 0.28, 0.1); pauke(h + 0.36, 55, 0.7);
      blech(h + 0.72, [103.83, 155.56, 207.65, 311.13], 2.6, 0.1, 3200); pauke(h + 0.72, 52, 1); sub(h + 0.72, 1); becken(h + 0.72, 0.5);
      return 2720;
    },
    gewinner(t) { // Fanfare: Auftakt-Arpeggio, dann Dur-Akkord mit Paukenwirbel
      [261.63, 329.63, 392, 523.25].forEach((fq, i) => blech(t + i * 0.12, [fq], 0.22, 0.11, 3400));
      const h = t + 0.5; blech(h, [130.81, 196, 261.63, 329.63, 392, 523.25], 3.2, 0.075, 3600);
      sub(h, 1); becken(h, 0.6, 4); for (let y = 0; y < 2.4; y += 0.07) pauke(h + y, 65.4, 0.3 * (1 - y / 2.6));
      return 500;
    },
    auftakt(t) { // Showöffnung: Swell, Einschlag, Fanfare
      swell(t, 1.4, 0.5); streicher(t, 1.4, 98);
      const h = t + 1.4; sub(h, 1); pauke(h, 65.4, 1); becken(h, 0.55);
      blech(h, [130.81, 164.81, 196, 261.63], 1.0, 0.09, 3200);
      blech(h + 0.5, [146.83, 185, 220, 293.66], 2.6, 0.085, 3400); return 1400;
    },
    stimme(t) { // Stimme landet: heller, kurzer Glanz
      const f = [659.25, 783.99, 987.77][Math.floor(R() * 3)];
      ton(t, f, 0.5, { typ: 'triangle', g: 0.16, hall: 0.7 }); ton(t + 0.05, f * 1.5, 0.45, { typ: 'sine', g: 0.08, hall: 0.8 });
      rauschen(t, 0.12, { typ: 'highpass', f: 7000, g: 0.08, hall: 0.5 }); return 0;
    },
    tick(t) { ton(t, 1400, 0.06, { typ: 'square', g: 0.08, lp: [3000, 2000], hall: 0.25 }); ton(t, 700, 0.08, { g: 0.2, hall: 0.2 }); return 0; },
    gong(t) { sub(t, 0.9); pauke(t, 49, 1); becken(t, 0.4, 4); blech(t, [65.41, 98, 130.81], 2.8, 0.09, 1600); return 0; }
  };
  function spiele(name) {
    const c = init(); if (!c) return 0;
    if (name === 'zufall') name = ['trommel', 'wusch', 'quiz'][Math.floor(R() * 3)];
    return (SFX[name] || SFX.wusch)(c.currentTime + 0.04);
  }
  function puls(an) {
    const c = init(); if (!c) return;
    if (PULS) { clearInterval(PULS.iv); PULS.dr.forEach(o => { try { o.stop(c.currentTime + 0.6); } catch (e) {} }); PULS = null; }
    if (!an) return;
    const dr = [55, 82.41].map(fq => { const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = fq;
      const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 220; const gn = ziel(0.4);
      gn.gain.setValueAtTime(0.0001, c.currentTime); gn.gain.exponentialRampToValueAtTime(0.05, c.currentTime + 1.5);
      o.connect(f).connect(gn); o.start(); return o; });
    let n = 0; const iv = setInterval(() => { herzschlag(c.currentTime + 0.02, 0.6 + Math.min(0.4, n * 0.02)); n++; }, 860);
    PULS = { iv, dr };
  }
  g.Klang = { init, spiele, puls, lautstaerke: v => { init(); if (OUT) OUT.gain.value = Math.max(0, Math.min(1, v)); } };
})(window);
