/*
 * jona-raster: Begriffe-Raster mit Abstimmung.
 * Drei Ansichten per Hash: (leer) Teilnehmende, #buehne, #moderation.
 * Datenweg: PostgREST-RPCs (siehe supabase/schema.sql), Polling alle 2 s.
 */
(function () {
	"use strict";

	var CFG = window.JONA_CONFIG;
	var BEREICHE = [
		["sicher", "Sicher"], ["pruefen", "Prüfen"], ["ki", "KI souverän nutzen"],
		["ordnung", "Ordnung"], ["gruppe", "Aus der Gruppe"]
	];
	var BEREICH_NAME = {};
	BEREICHE.forEach(function (b) { BEREICH_NAME[b[0]] = b[1]; });

	if (window.top !== window) document.documentElement.classList.add("in-frame");

	/* ---------------- Hilfen ---------------- */
	function $(id) { return document.getElementById(id); }
	function esc(s) {
		return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
			return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
		});
	}
	function erlHtml(text) {
		var z = String(text || "").split(/\n+/).map(function (x) { return x.trim(); }).filter(Boolean);
		if (!z.length) return '<p class="leer">Noch keine Erläuterung.</p>';
		if (z.length === 1) return "<p>" + esc(z[0]) + "</p>";
		return "<ul>" + z.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>";
	}
	function stimmenWort(n) { return n === 1 ? "Stimme" : "Stimmen"; }

	function rpc(name, args) {
		var ctl = window.AbortController ? new AbortController() : null;
		var t = ctl ? setTimeout(function () { ctl.abort(); }, 8000) : null;
		return fetch(CFG.url + "/rest/v1/rpc/" + name, {
			method: "POST",
			headers: { "apikey": CFG.anon, "Authorization": "Bearer " + CFG.anon, "Content-Type": "application/json" },
			body: JSON.stringify(args || {}),
			signal: ctl ? ctl.signal : undefined,
			cache: "no-store"
		}).then(function (r) {
			if (t) clearTimeout(t);
			if (!r.ok) return r.text().then(function (x) { throw new Error("HTTP " + r.status + " " + x.slice(0, 120)); });
			return r.json();
		}, function (e) { if (t) clearTimeout(t); throw e; });
	}

	function geraetId() {
		var k = "jona_geraet";
		var v = null;
		// Layout-Tests rufen ?probe auf: eigene Kennung, damit sie sich wegräumen lassen.
		if (/[?&]probe\b/.test(location.search)) return "probe-" + Math.random().toString(36).slice(2, 12);
		try { v = localStorage.getItem(k); } catch (e) { /* privat */ }
		if (!v || !/^[A-Za-z0-9_-]{8,64}$/.test(v)) {
			var a = new Uint8Array(12);
			(window.crypto || window.msCrypto).getRandomValues(a);
			v = "g" + Array.prototype.map.call(a, function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
			try { localStorage.setItem(k, v); } catch (e) { /* ohne Speicher zählt jede Sitzung neu */ }
		}
		return v;
	}

	var FEHLER = {
		keine_abstimmung: "Die Abstimmung ist gerade nicht offen.",
		keine_stimmen_mehr: "Alle Stimmen dieser Runde sind vergeben. Nehmt eine zurück, um neu zu wählen.",
		schon_gestimmt: "Für dieses Thema habt ihr schon gestimmt.",
		kachel: "Dieses Thema steht in dieser Runde nicht zur Wahl.",
		genug_vorschlaege: "Ihr habt schon drei Themen vorgeschlagen.",
		laenge_titel: "Bitte 3 bis 100 Zeichen.",
		voll: "Die Sammlung ist voll.",
		pin: "PIN falsch.",
		abstimmung_laeuft: "Geht nicht, solange die Abstimmung läuft.",
		geraet: "Gerätekennung fehlt. Bitte Seite neu laden."
	};
	function fehlerText(r) { return (r && FEHLER[r.fehler]) || "Das hat nicht geklappt" + (r && r.fehler ? " (" + r.fehler + ")" : "") + "."; }

	/* ---------------- Info-Kasten ---------------- */
	var info = $("info");
	function toggleInfo(evt) { if (evt) evt.preventDefault(); info.hidden = !info.hidden; }
	["button-info", "footer-info"].forEach(function (id) { var el = $(id); if (el) el.addEventListener("click", toggleInfo); });
	document.addEventListener("click", function (evt) {
		if (evt.target.closest && evt.target.closest(".overlay-close")) { evt.preventDefault(); info.hidden = true; }
	});
	document.addEventListener("keydown", function (evt) { if (evt.key === "Escape") info.hidden = true; });

	/* ---------------- Ansicht wählen ---------------- */
	var ansicht = (location.hash || "").replace("#", "");
	if (ansicht !== "buehne" && ansicht !== "moderation") ansicht = "teilnehmende";
	window.addEventListener("hashchange", function () { location.reload(); });
	["teilnehmende", "buehne", "moderation"].forEach(function (a) { $("ansicht-" + a).hidden = a !== ansicht; });
	if (ansicht === "buehne") document.body.classList.add("ist-buehne");

	/* ---------------- Polling ---------------- */
	function poller(fn, onOk) {
		var fehler = 0;
		function schritt() {
			fn().then(function (d) {
				fehler = 0; setNetz(false); onOk(d);
			}).catch(function (e) {
				fehler++; if (fehler >= 2) setNetz(true);
				if (window.console) console.warn(e);
			}).then(function () {
				setTimeout(schritt, fehler ? Math.min(8000, CFG.pollMs * (1 + fehler)) : CFG.pollMs);
			});
		}
		var o = { jetzt: function () { fn().then(onOk).catch(function () {}); } };
		schritt();
		return o;
	}
	function setNetz(wackelt) {
		var el = $("netz");
		if (!el) return;
		el.className = "netz" + (wackelt ? " wackelt" : "");
		el.textContent = wackelt ? "Verbindung wackelt, versuche es weiter …" : "";
	}

	/* =====================================================================
	 * 1. TEILNEHMENDE
	 * ================================================================== */
	function teilnehmende() {
		var gid = geraetId();
		var lage = null, kacheln = [], version = 0, offen = {}, signatur = "";
		var pol;

		function sortiert(liste) {
			var g = {};
			liste.forEach(function (k) { (g[k.bereich] = g[k.bereich] || []).push(k); });
			return g;
		}

		function render() {
			if (!lage) return;
			var meine = lage.meine_stimmen || [];
			var abst = lage.phase === "abstimmung";
			var sig = JSON.stringify([version, lage.phase, meine, lage.runde && lage.runde.id, lage.stimmen_pro_person, Object.keys(offen)]);
			renderBanner(meine);
			if (sig === signatur) return;
			signatur = sig;
			var g = sortiert(kacheln);
			var html = "";
			BEREICHE.forEach(function (b) {
				var liste = g[b[0]] || [];
				if (!liste.length && b[0] !== "gruppe") return;
				html += '<section class="bereich b-' + b[0] + '"><h3>' + esc(b[1]) + "</h3>";
				if (!liste.length) html += '<p class="leer">Noch nichts. Schlagt oben eigene Themen oder Fragen vor.</p>';
				html += '<div class="raster">';
				liste.forEach(function (k) {
					var gew = meine.indexOf(k.id) !== -1;
					var cls = "kachel b-" + k.bereich + (offen[k.id] ? " offen" : "") + (k.besprochen ? " besprochen" : "") + (gew ? " gewaehlt" : "");
					html += '<div class="' + cls + '" data-id="' + esc(k.id) + '">' +
						'<button type="button" class="kachel-kopf" aria-expanded="' + (offen[k.id] ? "true" : "false") + '"><span>' + esc(k.titel) + '</span><span class="pfeil" aria-hidden="true">▾</span></button>' +
						'<div class="kachel-text">' + erlHtml(k.erlaeuterung) + "</div>";
					if (k.herkunft === "gruppe" && k.bereich !== "gruppe") html += '<div class="marke">aus der Gruppe</div>';
					if (abst && !k.besprochen) {
						html += '<button type="button" class="btn stimm-knopf' + (gew ? "" : " primaer") + '" data-stimme="' + esc(k.id) + '">' +
							(gew ? "✓ Deine Stimme · zurücknehmen" : "Stimme geben") + "</button>";
					}
					html += "</div>";
				});
				html += "</div></section>";
			});
			$("raster-wurzel").innerHTML = html;
		}

		function renderBanner(meine) {
			var b = $("banner");
			var p = lage.phase;
			var max = (lage.runde && lage.runde.stimmen_pro_person) || lage.stimmen_pro_person;
			if (p === "abstimmung") {
				var uebrig = Math.max(0, max - meine.length);
				var punkte = "";
				for (var i = 0; i < max; i++) punkte += '<i class="' + (i < meine.length ? "voll" : "") + '"></i>';
				b.className = "banner laeuft";
				b.innerHTML = "<strong>Abstimmung läuft · Runde " + esc(lage.runde.nr) + "</strong>" +
					(uebrig ? "Noch " + uebrig + " von " + max + " " + stimmenWort(max) + ". Tippt auf „Stimme geben“." :
						"Alle " + max + " " + stimmenWort(max) + " vergeben. Zurücknehmen geht bis zum Stopp.") +
					' <span class="punkte" aria-hidden="true">' + punkte + "</span>" +
					'<div class="meldung fehler" id="stimm-meldung"></div>';
				b.hidden = false;
			} else if (p === "gestoppt") {
				b.className = "banner";
				b.innerHTML = "<strong>Abstimmung beendet</strong>Die Auflösung kommt gleich auf der Leinwand.";
				b.hidden = false;
			} else if (p === "ergebnis" && lage.ergebnis) {
				b.className = "banner";
				b.innerHTML = "<strong>Ergebnis Runde " + esc(lage.runde.nr) + "</strong>" + ergebnisListe(lage.ergebnis, lage.runde.gleichstand);
				b.hidden = false;
			} else if (lage.letzte_runde && lage.letzte_runde.ergebnis && lage.letzte_runde.ergebnis.length) {
				b.className = "banner";
				b.innerHTML = "<strong>Zuletzt gewählt: " + esc(lage.letzte_runde.ergebnis[0].titel) + "</strong>Die nächste Abstimmung startet die Moderation.";
				b.hidden = false;
			} else {
				b.hidden = true;
			}
		}

		function ergebnisListe(erg, gleich) {
			if (!erg || !erg.length) return "<p>Keine Stimmen abgegeben.</p>";
			var max = erg[0].stimmen || 1;
			return (gleich ? "<p>Gleichstand an der Spitze, die Moderation entscheidet.</p>" : "") +
				'<ol class="ergebnisliste">' + erg.slice(0, 8).map(function (e) {
					return "<li><span>" + esc(e.titel) + "</span><span>" + e.stimmen + '</span><span class="balken" style="width:' + Math.round(100 * e.stimmen / max) + '%"></span></li>';
				}).join("") + "</ol>";
		}

		$("raster-wurzel").addEventListener("click", function (evt) {
			var sk = evt.target.closest(".stimm-knopf");
			if (sk) {
				var id = sk.getAttribute("data-stimme");
				var gew = (lage.meine_stimmen || []).indexOf(id) !== -1;
				sk.disabled = true;
				rpc(gew ? "jona_zuruecknehmen" : "jona_abstimmen", { p_geraet: gid, p_kachel: id }).then(function (r) {
					if (!r.ok) { var m = $("stimm-meldung"); if (m) m.textContent = fehlerText(r); sk.disabled = false; }
					else {
						if (gew) lage.meine_stimmen = lage.meine_stimmen.filter(function (x) { return x !== id; });
						else lage.meine_stimmen = (lage.meine_stimmen || []).concat([id]);
						render();
					}
					pol.jetzt();
				}).catch(function () { sk.disabled = false; var m = $("stimm-meldung"); if (m) m.textContent = "Keine Verbindung. Bitte noch einmal tippen."; });
				return;
			}
			var kopf = evt.target.closest(".kachel-kopf");
			if (kopf) {
				var kid = kopf.parentNode.getAttribute("data-id");
				if (offen[kid]) delete offen[kid]; else offen[kid] = true;
				render();
			}
		});

		/* Vorschlagsdialog */
		var dlg = $("dialog-vorschlag");
		function dialogAuf() {
			var rest = Math.max(0, 3 - ((lage && lage.meine_vorschlaege) || 0));
			var f = $("vorschlag-felder");
			$("vorschlag-meldung").textContent = "";
			$("vorschlag-meldung").className = "meldung";
			if (!rest) {
				f.innerHTML = "<p>Ihr habt schon drei Themen vorgeschlagen. Danke!</p>";
				$("vorschlag-senden").hidden = true;
			} else {
				$("vorschlag-senden").hidden = false;
				var h = "";
				for (var i = 0; i < rest; i++) {
					h += '<label for="vf' + i + '">Thema oder Frage ' + (i + 1) + (i ? " (optional)" : "") + '</label>' +
						'<input class="feld-eingabe" id="vf' + i + '" maxlength="100" autocomplete="off" placeholder="' +
						["z. B. Wie schütze ich meine Quellen am Handy?", "z. B. Welche KI darf ich für Recherche nutzen?", "z. B. Was tun nach einem Datenleck?"][i] + '">';
				}
				f.innerHTML = h;
			}
			try { localStorage.setItem("jona_dialog_gesehen", "1"); } catch (e) { /* egal */ }
			if (dlg.showModal) dlg.showModal(); else dlg.setAttribute("open", "");
		}
		function dialogZu() { if (dlg.close) dlg.close(); else dlg.removeAttribute("open"); }
		$("knopf-vorschlagen").addEventListener("click", dialogAuf);
		$("vorschlag-spaeter").addEventListener("click", dialogZu);
		$("vorschlag-form").addEventListener("submit", function (evt) {
			evt.preventDefault();
			var werte = Array.prototype.map.call(document.querySelectorAll("#vorschlag-felder input"), function (i) { return i.value.trim(); })
				.filter(function (v) { return v.length; });
			var m = $("vorschlag-meldung");
			if (!werte.length) { m.className = "meldung fehler"; m.textContent = "Schreibt mindestens ein Thema hinein oder tippt auf „Jetzt nicht“."; return; }
			if (werte.some(function (v) { return v.length < 3; })) { m.className = "meldung fehler"; m.textContent = "Bitte mindestens 3 Zeichen je Thema."; return; }
			$("vorschlag-senden").disabled = true;
			var kette = Promise.resolve(), fehler = null, ok = 0;
			werte.forEach(function (v) {
				kette = kette.then(function () {
					return rpc("jona_vorschlagen", { p_geraet: gid, p_titel: v, p_erlaeuterung: "" }).then(function (r) {
						if (r.ok) ok++; else fehler = r;
					});
				});
			});
			kette.catch(function () { fehler = { fehler: "netz" }; }).then(function () {
				$("vorschlag-senden").disabled = false;
				pol.jetzt();
				if (fehler) { m.className = "meldung fehler"; m.textContent = (ok ? ok + " angekommen. " : "") + (fehler.fehler === "netz" ? "Keine Verbindung, bitte noch einmal." : fehlerText(fehler)); return; }
				m.className = "meldung gut"; m.textContent = "Danke! Eure Themen stehen jetzt bei allen im Raster.";
				setTimeout(dialogZu, 1100);
			});
		});

		var ersterAbruf = true;
		pol = poller(function () { return rpc("jona_lage", { p_geraet: gid, p_version: version }); }, function (d) {
			lage = d;
			if (d.kacheln) { kacheln = d.kacheln; version = d.kachel_version; }
			render();
			var b = $("knopf-vorschlagen");
			b.textContent = (d.meine_vorschlaege >= 3) ? "✓ 3 Themen vorgeschlagen" : "＋ Thema vorschlagen";
			if (ersterAbruf) {
				ersterAbruf = false;
				var gesehen = null;
				try { gesehen = localStorage.getItem("jona_dialog_gesehen"); } catch (e) { /* egal */ }
				if (!gesehen && d.meine_vorschlaege === 0 && d.phase !== "abstimmung") dialogAuf();
			}
		});
	}

	/* =====================================================================
	 * Moderations-PIN (für Moderation und Bühnenknöpfe)
	 * ================================================================== */
	function pinHolen() { try { return sessionStorage.getItem("jona_pin"); } catch (e) { return null; } }
	function pinSetzen(p) { try { sessionStorage.setItem("jona_pin", p); } catch (e) { /* egal */ } }
	function modRpc(name, args) {
		var p = pinHolen();
		if (!p) { p = window.prompt("Moderations-PIN"); if (!p) return Promise.resolve({ ok: false, fehler: "pin" }); }
		var a = { p_pin: p };
		Object.keys(args || {}).forEach(function (k) { a[k] = args[k]; });
		return rpc(name, a).then(function (r) {
			if (r && r.ok === false && r.fehler === "pin") { try { sessionStorage.removeItem("jona_pin"); } catch (e) { /* egal */ } }
			else pinSetzen(p);
			return r;
		});
	}

	/* =====================================================================
	 * 2. BÜHNE
	 * ================================================================== */
	var ton = { an: false, ctx: null };
	function audio() {
		if (!ton.an) return null;
		if (!ton.ctx) { var C = window.AudioContext || window.webkitAudioContext; if (!C) return null; ton.ctx = new C(); }
		if (ton.ctx.state === "suspended") ton.ctx.resume();
		return ton.ctx;
	}
	function piep(freq, dauer, typ, lautst, wann) {
		var c = audio(); if (!c) return;
		var t = c.currentTime + (wann || 0);
		var o = c.createOscillator(), g = c.createGain();
		o.type = typ || "triangle"; o.frequency.value = freq;
		g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(lautst || 0.2, t + 0.02);
		g.gain.exponentialRampToValueAtTime(0.0001, t + dauer);
		o.connect(g); g.connect(c.destination); o.start(t); o.stop(t + dauer + 0.05);
	}
	function trommelwirbel(sek) {
		var c = audio(); if (!c) return;
		var len = Math.floor(c.sampleRate * 0.05), buf = c.createBuffer(1, len, c.sampleRate), d = buf.getChannelData(0);
		for (var i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
		var n = Math.floor(sek / 0.055);
		for (var j = 0; j < n; j++) {
			var s = c.createBufferSource(), g = c.createGain(), f = c.createBiquadFilter();
			f.type = "bandpass"; f.frequency.value = 900; f.Q.value = 0.7;
			s.buffer = buf; g.gain.value = 0.15 + 0.55 * (j / n);
			s.connect(f); f.connect(g); g.connect(c.destination);
			s.start(c.currentTime + j * 0.055 + Math.random() * 0.01);
		}
	}
	function fanfare() {
		[[523, 0], [659, 0.12], [784, 0.24], [1047, 0.4]].forEach(function (x) { piep(x[0], 0.5, "triangle", 0.22, x[1]); });
		[523, 659, 784, 1047].forEach(function (f) { piep(f, 1.4, "sawtooth", 0.05, 0.62); });
	}

	function konfetti() {
		var cv = $("konfetti"), ctx = cv.getContext("2d");
		var w = cv.width = cv.offsetWidth * (window.devicePixelRatio || 1);
		var h = cv.height = cv.offsetHeight * (window.devicePixelRatio || 1);
		var farben = ["#F2C029", "#FFE68A", "#C29A21", "#1A56C4", "#FFFFFF", "#A0336B"];
		var teile = [];
		for (var i = 0; i < 220; i++) teile.push({
			x: Math.random() * w, y: -Math.random() * h * 0.8, vx: (Math.random() - 0.5) * 3, vy: 2 + Math.random() * 4,
			r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3, s: (6 + Math.random() * 10) * (window.devicePixelRatio || 1),
			f: farben[i % farben.length]
		});
		var start = performance.now();
		function bild(t) {
			ctx.clearRect(0, 0, w, h);
			var alt = t - start;
			teile.forEach(function (p) {
				p.x += p.vx; p.y += p.vy; p.r += p.vr; p.vy += 0.03;
				if (alt < 3500 && p.y > h) { p.y = -20; p.vy = 2 + Math.random() * 3; }
				ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.f;
				ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); ctx.restore();
			});
			if (alt < 7000) requestAnimationFrame(bild); else ctx.clearRect(0, 0, w, h);
		}
		requestAnimationFrame(bild);
	}

	function buehne() {
		var adresse = (location.origin + location.pathname).replace(/index\.html$/, "");
		$("buehne-adresse").textContent = adresse.replace(/^https?:\/\//, "").replace(/\/$/, "");
		var qrVersuch = 0;
		function qrZeichnen() {
			if (!window.QRCode && qrVersuch === 0) {
				// cdnjs nicht erreichbar: dieselbe Version aus dem Repository nachladen.
				qrVersuch = 1;
				var s = document.createElement("script");
				s.src = "assets/vendor/qrcode-1.0.0.min.js";
				s.onload = s.onerror = qrZeichnen;
				document.head.appendChild(s);
				return;
			}
			if (window.QRCode) {
				new window.QRCode($("qr"), { text: adresse, width: 512, height: 512, colorDark: "#1A1A1A", colorLight: "#FFFFFF", correctLevel: window.QRCode.CorrectLevel.M });
			} else {
				$("qr").innerHTML = '<p class="qr-ersatz">QR-Code konnte nicht geladen werden. Bitte die Adresse abtippen.</p>';
			}
		}
		// Bis zu 3 s auf cdnjs warten, dann die lokale Kopie nehmen.
		(function warte(n) {
			if (window.QRCode || n >= 15) qrZeichnen(); else setTimeout(function () { warte(n + 1); }, 200);
		})(0);

		$("b-ton").addEventListener("click", function () {
			ton.an = !ton.an;
			this.textContent = ton.an ? "Ton: an" : "Ton: aus";
			this.setAttribute("aria-pressed", ton.an ? "true" : "false");
			if (ton.an) piep(880, 0.15, "sine", 0.15);
		});

		var gezeigt = {}; // runde_id -> true, Animation einmal je Runde und Tab
		var lage = null, laeuftShow = false;
		var aktion = $("b-aktion");
		aktion.addEventListener("click", function () {
			var was = aktion.getAttribute("data-was");
			var name = { stoppen: "jona_mod_runde_stoppen", zeigen: "jona_mod_ergebnis_zeigen", weiter: "jona_mod_naechste_runde", starten: "jona_mod_runde_starten" }[was];
			if (!name) return;
			if (was === "zeigen") audio();
			aktion.disabled = true;
			modRpc(name, was === "weiter" ? { p_gewinner_besprochen: true } : {}).then(function (r) {
				aktion.disabled = false;
				if (!r.ok) alert(fehlerText(r));
				pol.jetzt();
			}).catch(function () { aktion.disabled = false; alert("Keine Verbindung."); });
		});

		function steuerKnopf(was, text) {
			if (!was) { aktion.hidden = true; return; }
			aktion.hidden = false; aktion.setAttribute("data-was", was); aktion.textContent = text;
			aktion.className = "btn klein" + (was === "weiter" ? " primaer" : "");
		}

		function render(d) {
			lage = d;
			$("b-geraete").textContent = d.geraete;
			$("b-stimmen").textContent = d.stimmen_gesamt;
			if (d.kacheln) $("b-themen").textContent = d.kacheln.filter(function (k) { return k.herkunft === "gruppe"; }).length;
			var st = $("b-status");
			var max = (d.runde && d.runde.stimmen_pro_person) || d.stimmen_pro_person;
			if (d.phase === "abstimmung") {
				st.className = "status laeuft";
				st.textContent = "Abstimmung läuft · Runde " + d.runde.nr + " · " + max + " " + stimmenWort(max) + " pro Person";
				steuerKnopf("stoppen", "Abstimmung stoppen");
			} else if (d.phase === "gestoppt") {
				st.className = "status"; st.textContent = "Abstimmung geschlossen · " + d.stimmen_gesamt + " " + stimmenWort(d.stimmen_gesamt);
				steuerKnopf("zeigen", "Ergebnis zeigen");
			} else if (d.phase === "ergebnis") {
				st.className = "status"; st.textContent = "Ergebnis Runde " + (d.runde ? d.runde.nr : "");
				steuerKnopf(laeuftShow ? null : "weiter", "Nächste Runde");
			} else {
				st.className = "status"; st.textContent = "Scannt den Code und schaut euch die Begriffe an";
				steuerKnopf("starten", "Abstimmung starten");
			}

			if (d.phase === "ergebnis" && d.runde && d.ergebnis) {
				if (!gezeigt[d.runde.id] && !laeuftShow) { gezeigt[d.runde.id] = true; zeigeErgebnis(d); }
			} else if (!laeuftShow) {
				$("show").hidden = true; $("tafel").hidden = true;
			}
		}

		function zeigeErgebnis(d) {
			laeuftShow = true;
			var erg = (d.ergebnis || []).slice(0, 8);
			var show = $("show"), bahn = $("balkenbahn"), sp = $("spannung");
			$("tafel").hidden = true;
			show.hidden = false;
			$("show-titel").textContent = "Runde " + d.runde.nr + ": das Ergebnis";
			$("show-info").textContent = d.stimmen_gesamt + " " + stimmenWort(d.stimmen_gesamt) + " von " + d.stimmende + " " + (d.stimmende === 1 ? "Gerät" : "Geräten");
			sp.textContent = "";
			if (!erg.length) {
				bahn.innerHTML = '<p style="font-size:3vw;text-align:center">Keine Stimmen in dieser Runde.</p>';
				laeuftShow = false; steuerKnopf("weiter", "Nächste Runde");
				return;
			}
			var max = erg[0].stimmen;
			bahn.innerHTML = erg.map(function (e, i) {
				return '<div class="bahn b-' + esc(e.bereich) + (i === 0 ? " spitze" : "") + '" data-i="' + i + '">' +
					'<span class="platz">' + (i + 1) + '.</span><div class="spur"><div class="fuell" style="--farbe:var(--b-' + esc(e.bereich) + ')"></div><div class="name">' +
					(i === 0 ? "???" : esc(e.titel)) + '</div></div><span class="anzahl">' + (i === 0 ? "" : e.stimmen) + "</span></div>";
			}).join("");
			var reihen = Array.prototype.slice.call(bahn.querySelectorAll(".bahn"));
			// Von hinten nach vorn aufdecken, Platz 1 zuletzt.
			var schritt = 900, rest = reihen.length - 1;
			reihen.slice(1).reverse().forEach(function (r, j) {
				setTimeout(function () {
					r.classList.add("da");
					var e = erg[parseInt(r.getAttribute("data-i"), 10)];
					setTimeout(function () { r.querySelector(".fuell").style.width = Math.max(6, Math.round(100 * e.stimmen / max)) + "%"; }, 120);
					piep(330 + j * 40, 0.12, "square", 0.08);
				}, 400 + j * schritt);
			});
			var tSpitze = 400 + rest * schritt + 300;
			setTimeout(function () {
				reihen[0].classList.add("da");
				sp.innerHTML = 'Und auf Platz 1<span class="punkt">.</span><span class="punkt" style="animation-delay:.2s">.</span><span class="punkt" style="animation-delay:.4s">.</span>';
				trommelwirbel(2.6);
				var f = reihen[0].querySelector(".fuell");
				f.style.transition = "width 2.6s cubic-bezier(.5,0,.5,1)";
				setTimeout(function () { f.style.width = "100%"; }, 60);
			}, tSpitze);
			setTimeout(function () {
				reihen[0].querySelector(".name").textContent = erg[0].titel;
				reihen[0].querySelector(".anzahl").textContent = erg[0].stimmen;
				fanfare();
				zeigeTafel(d, erg);
			}, tSpitze + 2900);
		}

		function zeigeTafel(d, erg) {
			var e = erg[0];
			$("tafel-runde").textContent = "Runde " + d.runde.nr;
			var bm = $("tafel-bereich");
			bm.textContent = BEREICH_NAME[e.bereich] || "";
			bm.style.setProperty("--farbe", "var(--b-" + e.bereich + ")");
			$("tafel-titel").textContent = e.titel;
			$("tafel-stimmen").textContent = e.stimmen;
			$("tafel-stimmen-wort").textContent = stimmenWort(e.stimmen);
			$("tafel-erl").innerHTML = erlHtml(e.erlaeuterung);
			$("tafel-erl").hidden = !String(e.erlaeuterung || "").trim();
			var gl = $("tafel-gleich");
			if (d.runde.gleichstand) {
				var mit = erg.filter(function (x, i) { return i > 0 && x.stimmen === e.stimmen; }).map(function (x) { return x.titel; });
				gl.hidden = false; gl.textContent = "Gleichstand mit: " + mit.join(", ") + ". Die Moderation entscheidet.";
			} else gl.hidden = true;
			setTimeout(function () {
				$("show").hidden = true;
				$("tafel").hidden = false;
				konfetti();
				laeuftShow = false;
				steuerKnopf("weiter", "Nächste Runde");
			}, 900);
		}

		var pol = poller(function () { return rpc("jona_lage", { p_geraet: null, p_version: 0 }); }, render);
	}

	/* =====================================================================
	 * 3. MODERATION
	 * ================================================================== */
	function moderation() {
		var wurzel = $("mod-inhalt");
		var daten = null, version = -1, dirty = {};
		var pol = null;

		$("pin-form").addEventListener("submit", function (evt) {
			evt.preventDefault();
			var p = $("pin-eingabe").value.trim();
			rpc("jona_mod_lage", { p_pin: p }).then(function (r) {
				if (!r.ok) { $("pin-meldung").className = "meldung fehler"; $("pin-meldung").textContent = fehlerText(r); return; }
				pinSetzen(p); start();
			}).catch(function () { $("pin-meldung").textContent = "Keine Verbindung."; });
		});
		if (pinHolen()) start();

		function start() {
			$("pin-form").hidden = true;
			wurzel.hidden = false;
			wurzel.innerHTML =
				'<div class="grid2">' +
				'<div class="panel"><h2>Runde</h2><div id="m-steuer"></div></div>' +
				'<div class="panel"><h2>Gewinner und Linkfundus</h2><div id="m-gewinner"><p class="leer">Noch keine Runde ausgewertet.</p></div></div>' +
				"</div>" +
				'<div class="panel"><h2>Kacheln</h2><div class="filter">' +
				'<button type="button" class="btn klein primaer" id="m-neu">＋ Neue Kachel</button>' +
				'<label style="display:flex;align-items:center;gap:6px"><input type="checkbox" id="m-nur-gruppe"> nur Vorschläge der Gruppe</label>' +
				'<label style="display:flex;align-items:center;gap:6px"><input type="checkbox" id="m-ausgeblendete" checked> ausgeblendete zeigen</label>' +
				'</div><div id="m-neu-form" hidden></div><div id="m-liste"></div></div>' +
				'<div class="panel"><h2>Export fürs Handout</h2><textarea class="export" id="m-export" readonly></textarea>' +
				'<div class="knopfzeile"><button type="button" class="btn klein" id="m-kopieren">Kopieren</button>' +
				'<a class="btn klein" href="#buehne" target="_blank" rel="noopener">Bühne in neuem Fenster</a></div></div>';
			wurzel.addEventListener("click", klick);
			wurzel.addEventListener("input", function (evt) {
				var z = evt.target.closest(".zeile[data-id]");
				if (z) { dirty[z.getAttribute("data-id")] = true; z.querySelector(".dirty").hidden = false; }
			});
			$("m-nur-gruppe").addEventListener("change", function () { version = -1; renderListe(); });
			$("m-ausgeblendete").addEventListener("change", function () { version = -1; renderListe(); });
			$("m-kopieren").addEventListener("click", function () {
				var t = $("m-export"); t.select();
				if (navigator.clipboard) navigator.clipboard.writeText(t.value); else document.execCommand("copy");
				this.textContent = "Kopiert ✓";
			});
			pol = poller(function () { return rpc("jona_mod_lage", { p_pin: pinHolen() }); }, function (d) {
				if (!d.ok) { $("pin-form").hidden = false; wurzel.hidden = true; return; }
				daten = d; renderSteuer(); renderGewinner(); renderListe(); renderExport();
			});
		}

		function kachel(id) { return (daten.kacheln || []).filter(function (k) { return k.id === id; })[0]; }

		function renderSteuer() {
			var d = daten, el = $("m-steuer");
			var phaseText = { bereit: "bereit", abstimmung: "Abstimmung läuft", gestoppt: "gestoppt", ergebnis: "Ergebnis wird gezeigt" }[d.phase];
			var runde = d.runden.filter(function (r) { return r.id === d.runde_id; })[0];
			var h = '<p><span class="phase ' + d.phase + '">' + phaseText + "</span> " + (runde ? "Runde " + runde.nr : "") +
				" · " + d.geraete + " Geräte aktiv · " + d.stimmen_gesamt + " Stimmen von " + d.stimmende + " Geräten</p>";
			h += '<p>Stimmen je Person: <button type="button" class="btn klein' + (d.stimmen_pro_person === 1 ? " primaer" : "") + '" data-akt="n1"' + (d.phase === "abstimmung" ? " disabled" : "") + '>1</button> ' +
				'<button type="button" class="btn klein' + (d.stimmen_pro_person === 3 ? " primaer" : "") + '" data-akt="n3"' + (d.phase === "abstimmung" ? " disabled" : "") + ">3</button></p>";
			h += '<div class="knopfzeile">';
			if (d.phase === "abstimmung") h += '<button type="button" class="btn primaer" data-akt="stoppen">Abstimmung stoppen</button>';
			else if (d.phase === "gestoppt") h += '<button type="button" class="btn primaer" data-akt="zeigen">Ergebnis zeigen</button>';
			if (d.phase !== "abstimmung") h += '<button type="button" class="btn' + (d.phase === "bereit" ? " primaer" : "") + '" data-akt="starten">Neue Runde starten</button>';
			if (d.phase === "gestoppt" || d.phase === "ergebnis") h += '<button type="button" class="btn" data-akt="weiter">Nächste Runde (Gewinner → besprochen)</button>';
			h += '</div><p class="meldung" id="m-meldung"></p>';
			if (d.phase !== "bereit") {
				var z = d.zaehlung || {};
				var ids = Object.keys(z).sort(function (a, b) { return z[b] - z[a]; });
				h += '<table class="zaehltab">' + (ids.length ? ids.map(function (id) { var k = kachel(id); return "<tr><td>" + esc(k ? k.titel : id) + "</td><td>" + z[id] + "</td></tr>"; }).join("") : '<tr><td class="leer">noch keine Stimmen</td><td></td></tr>') + "</table>";
			}
			var sig = JSON.stringify([d.phase, d.runde_id, d.stimmen_pro_person, d.geraete, d.stimmen_gesamt, d.zaehlung]);
			if (el.getAttribute("data-sig") !== sig) { el.innerHTML = h; el.setAttribute("data-sig", sig); }
		}

		function renderGewinner() {
			var r = daten.runden.filter(function (x) { return x.ergebnis; }).slice(-1)[0];
			var el = $("m-gewinner");
			var sig = JSON.stringify([r && r.id, daten.fundus, r && kachel(r.gewinner_id) && kachel(r.gewinner_id).besprochen]);
			if (el.getAttribute("data-sig") === sig) return;
			el.setAttribute("data-sig", sig);
			if (!r || !r.gewinner_id) { el.innerHTML = '<p class="leer">Noch keine Runde ausgewertet.</p>'; return; }
			var k = kachel(r.gewinner_id) || { titel: r.gewinner_id };
			var links = (daten.fundus || {})[r.gewinner_id] || [];
			el.innerHTML = "<p><strong>Runde " + r.nr + ": " + esc(k.titel) + "</strong> (" + (r.ergebnis[0] ? r.ergebnis[0].stimmen : 0) + " Stimmen" + (r.gleichstand ? ", Gleichstand" : "") + ")" +
				(k.besprochen ? ' <span class="etikett">besprochen</span>' : ' <button type="button" class="btn klein" data-akt="besprochen" data-id="' + esc(r.gewinner_id) + '">als besprochen markieren</button>') + "</p>" +
				(links.length ? '<ol class="fundus">' + links.map(function (l) {
					return '<li><a href="' + esc(l.url) + '" target="_blank" rel="noopener">' + esc(l.titel) + "</a>" + (l.quelle ? " · " + esc(l.quelle) : "") + (l.warum ? "<br><small>" + esc(l.warum) + "</small>" : "") + "</li>";
				}).join("") + "</ol>" : '<p class="leer">Kein Linkfundus zu diesem Begriff.</p>');
		}

		function bereichSelect(wert) {
			return "<select>" + BEREICHE.map(function (b) { return '<option value="' + b[0] + '"' + (b[0] === wert ? " selected" : "") + ">" + esc(b[1]) + "</option>"; }).join("") + "</select>";
		}

		function zeileHtml(k) {
			return '<div class="zeile' + (k.status === "ausgeblendet" ? " aus" : "") + '" data-id="' + esc(k.id) + '">' +
				'<div class="kopfzeile"><input type="text" maxlength="120" value="' + esc(k.titel) + '">' + bereichSelect(k.bereich) + "</div>" +
				'<textarea placeholder="Erläuterung, eine Zeile je Punkt">' + esc(k.erlaeuterung) + "</textarea>" +
				'<div class="kopfzeile">' +
				(k.herkunft === "gruppe" ? '<span class="etikett gruppe">aus der Gruppe</span>' : "") +
				(k.besprochen ? '<span class="etikett">besprochen</span>' : "") +
				(k.status === "ausgeblendet" ? '<span class="etikett">ausgeblendet</span>' : "") +
				'<span class="etikett dirty" hidden>ungespeichert</span>' +
				'<button type="button" class="btn klein primaer" data-akt="speichern">Speichern</button>' +
				'<button type="button" class="btn klein" data-akt="' + (k.status === "ausgeblendet" ? "einblenden" : "ausblenden") + '">' + (k.status === "ausgeblendet" ? "Einblenden" : "Ausblenden") + "</button>" +
				'<button type="button" class="btn klein" data-akt="' + (k.besprochen ? "offen" : "besprochen") + '">' + (k.besprochen ? "wieder zur Wahl stellen" : "besprochen") + "</button>" +
				'<a class="btn klein" href="javascript:;" data-akt="fundus">Fundus (' + (((daten.fundus || {})[k.id] || []).length) + ")</a>" +
				'</div><div class="fundus-ziel"></div></div>';
		}

		function renderListe() {
			if (!daten || daten.kachel_version === version) return;
			version = daten.kachel_version;
			var nurG = $("m-nur-gruppe").checked, ausg = $("m-ausgeblendete").checked;
			var liste = $("m-liste");
			var neu = (daten.kacheln || []).filter(function (k) { return (!nurG || k.herkunft === "gruppe") && (ausg || k.status !== "ausgeblendet"); });
			var bestand = {};
			Array.prototype.forEach.call(liste.querySelectorAll(".zeile[data-id]"), function (z) { bestand[z.getAttribute("data-id")] = z; });
			var frag = document.createDocumentFragment();
			neu.forEach(function (k) {
				var z = bestand[k.id];
				if (z && dirty[k.id]) { frag.appendChild(z); return; }
				var tmp = document.createElement("div"); tmp.innerHTML = zeileHtml(k);
				frag.appendChild(tmp.firstChild);
			});
			liste.innerHTML = "";
			liste.appendChild(frag);
		}

		function renderExport() {
			var vs = (daten.kacheln || []).filter(function (k) { return k.herkunft === "gruppe"; });
			var t = "OFFENE FRAGEN DER GRUPPE (JONA-Starterwoche, 12.12.2026)\n\n";
			t += vs.length ? vs.map(function (k) { return "- " + k.titel + (k.status === "ausgeblendet" ? " [ausgeblendet]" : "") + (k.besprochen ? " [besprochen]" : "") + (k.erlaeuterung ? "\n  " + k.erlaeuterung.replace(/\n/g, " / ") : ""); }).join("\n") : "(keine)";
			t += "\n\nRUNDENERGEBNISSE\n";
			var rs = daten.runden.filter(function (r) { return r.ergebnis; });
			t += rs.length ? rs.map(function (r) {
				return "\nRunde " + r.nr + " (" + r.stimmen_pro_person + " " + stimmenWort(r.stimmen_pro_person) + " je Person)" + (r.gleichstand ? ", Gleichstand" : "") + "\n" +
					(r.ergebnis.length ? r.ergebnis.map(function (e, i) { return "  " + (i + 1) + ". " + e.titel + ": " + e.stimmen; }).join("\n") : "  keine Stimmen");
			}).join("\n") : "(noch keine)";
			var el = $("m-export");
			if (el.value !== t && document.activeElement !== el) el.value = t;
		}

		function meld(text, gut) { var m = $("m-meldung"); if (m) { m.className = "meldung " + (gut ? "gut" : "fehler"); m.textContent = text; } }

		function klick(evt) {
			var b = evt.target.closest("[data-akt]");
			if (!b) return;
			var akt = b.getAttribute("data-akt");
			var zeile = b.closest(".zeile[data-id]");
			var id = zeile ? zeile.getAttribute("data-id") : b.getAttribute("data-id");
			var p;
			if (akt === "n1" || akt === "n3") p = modRpc("jona_mod_stimmen_setzen", { p_n: akt === "n1" ? 1 : 3 });
			else if (akt === "starten") p = modRpc("jona_mod_runde_starten");
			else if (akt === "stoppen") p = modRpc("jona_mod_runde_stoppen");
			else if (akt === "zeigen") p = modRpc("jona_mod_ergebnis_zeigen");
			else if (akt === "weiter") p = modRpc("jona_mod_naechste_runde", { p_gewinner_besprochen: true });
			else if (akt === "besprochen" || akt === "offen") p = modRpc("jona_mod_besprochen", { p_id: id, p_wert: akt === "besprochen" });
			else if (akt === "ausblenden" || akt === "einblenden") p = modRpc("jona_mod_kachel_status", { p_id: id, p_status: akt === "ausblenden" ? "ausgeblendet" : "aktiv" });
			else if (akt === "speichern" || akt === "anlegen") {
				var z = zeile || $("m-neu-form");
				p = modRpc("jona_mod_kachel_speichern", {
					p_id: akt === "anlegen" ? null : id,
					p_titel: z.querySelector("input").value, p_bereich: z.querySelector("select").value, p_erlaeuterung: z.querySelector("textarea").value
				}).then(function (r) {
					if (r.ok) { if (akt === "anlegen") { $("m-neu-form").hidden = true; } else delete dirty[id]; version = -1; }
					return r;
				});
			} else if (akt === "fundus") {
				var ziel = zeile.querySelector(".fundus-ziel");
				var links = (daten.fundus || {})[id] || [];
				ziel.innerHTML = ziel.innerHTML ? "" : (links.length ? '<ol class="fundus">' + links.map(function (l) {
					return '<li><a href="' + esc(l.url) + '" target="_blank" rel="noopener">' + esc(l.titel) + "</a>" + (l.warum ? " · " + esc(l.warum) : "") + "</li>";
				}).join("") + "</ol>" : '<p class="leer">Kein Fundus.</p>');
				return;
			} else if (akt === "neu") {
				var f = $("m-neu-form");
				f.hidden = !f.hidden;
				f.innerHTML = '<div class="zeile"><div class="kopfzeile"><input type="text" maxlength="120" placeholder="Titel">' + bereichSelect("gruppe") + '</div><textarea placeholder="Erläuterung, eine Zeile je Punkt"></textarea><div class="kopfzeile"><button type="button" class="btn klein primaer" data-akt="anlegen">Anlegen</button></div></div>';
				return;
			}
			if (!p) return;
			b.disabled = true;
			p.then(function (r) {
				b.disabled = false;
				if (!r.ok) meld(fehlerText(r)); else meld("Erledigt.", true);
				version = r.ok ? -1 : version;
				pol.jetzt();
			}).catch(function () { b.disabled = false; meld("Keine Verbindung."); });
		}
	}

	if (ansicht === "teilnehmende") teilnehmende();
	else if (ansicht === "buehne") buehne();
	else moderation();
})();
