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
	/* Vorschau in der Moderation (?vorschau=ruhe|abstimmung): keine Geräte-ID, kein Dialog, keine Stimmen. */
	var VORSCHAU_ECHT = /[?&]vorschau\b/.test(location.search);
	var VORSCHAU_ABST = /[?&]vorschau=abstimmung\b/.test(location.search);
	if (VORSCHAU_ECHT) document.documentElement.classList.add("ist-vorschau");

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
		geraet: "Gerätekennung fehlt. Bitte Seite neu laden.",
		zeit_um: "Die Zeit ist um, die Abstimmung ist geschlossen."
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
	function poller(fn, onOk, ms) {
		var fehler = 0;
		function schritt() {
			fn().then(function (d) {
				fehler = 0; setNetz(false); onOk(d);
			}).catch(function (e) {
				fehler++; if (fehler >= 2) setNetz(true);
				if (window.console) console.warn(e);
			}).then(function () {
				setTimeout(schritt, fehler ? Math.min(8000, CFG.pollMs * (1 + fehler)) : (ms || CFG.pollMs));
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

	/* ---------------- Icons je Begriff (Linien-SVG, 48er Raster) ---------------- */
	var IKON = {
		schloss: '<rect x="11" y="21" width="26" height="19" rx="4"/><path d="M16 21v-6a8 8 0 0 1 16 0v6"/><circle cx="24" cy="30" r="2.5"/><path d="M24 32.5v3"/>',
		handy: '<rect x="14" y="6" width="20" height="36" rx="4"/><path d="M21 37h6"/><path d="M18.5 21l4 4 7-8"/>',
		tresor: '<rect x="8" y="9" width="32" height="30" rx="4"/><circle cx="24" cy="24" r="7"/><path d="M24 17v3M24 28v3M17 24h3M28 24h3M12 39v3M36 39v3"/>',
		finger: '<path d="M14 34c-2-4-3-8-3-11a13 13 0 0 1 26 0"/><path d="M19 38c-2-4-3-9-3-14a8 8 0 0 1 16 0c0 4 0 7-1 10"/><path d="M24 24c0 6 1 11 4 16"/><path d="M37 28c0 3-.5 6-1.5 9"/>',
		angel: '<path d="M30 6v20a8 8 0 0 1-16 0v-3"/><path d="M14 23l-4 4M14 23l4 4"/><path d="M30 6h6"/><rect x="20" y="36" width="10" height="6" rx="1.5"/>',
		updates: '<path d="M38 20a14 14 0 0 0-26-4"/><path d="M10 8v8h8"/><path d="M10 28a14 14 0 0 0 26 4"/><path d="M38 40v-8h-8"/>',
		backup: '<ellipse cx="24" cy="12" rx="13" ry="5"/><path d="M11 12v12c0 3 6 5 13 5s13-2 13-5V12"/><path d="M11 24v12c0 3 6 5 13 5s13-2 13-5V24"/>',
		chat: '<path d="M8 12a4 4 0 0 1 4-4h24a4 4 0 0 1 4 4v16a4 4 0 0 1-4 4H20l-8 7v-7a4 4 0 0 1-4-4z"/><rect x="19" y="19" width="10" height="7" rx="1.5"/><path d="M21 19v-2a3 3 0 0 1 6 0v2"/>',
		schild: '<path d="M24 5l15 5v11c0 10-6 17-15 21C15 38 9 31 9 21V10z"/><circle cx="24" cy="20" r="4"/><path d="M17 31c1-4 4-6 7-6s6 2 7 6"/>',
		bildlupe: '<rect x="6" y="8" width="28" height="22" rx="3"/><path d="M6 25l8-7 7 6 4-3 9 8"/><circle cx="33" cy="32" r="7"/><path d="M38 37l5 5"/>',
		kamera: '<path d="M8 16a3 3 0 0 1 3-3h5l3-4h10l3 4h5a3 3 0 0 1 3 3v18a3 3 0 0 1-3 3H11a3 3 0 0 1-3-3z"/><circle cx="24" cy="25" r="7"/><path d="M36 19h.1"/>',
		maske: '<path d="M8 14c5-3 11-4 16-4s11 1 16 4c0 12-6 22-16 24C14 36 8 26 8 14z"/><path d="M15 21c2-2 5-2 7 0M26 21c2-2 5-2 7 0"/><path d="M19 30c3 2 7 2 10 0"/>',
		chip: '<rect x="13" y="13" width="22" height="22" rx="3"/><rect x="19" y="19" width="10" height="10" rx="1"/><path d="M19 6v7M29 6v7M19 35v7M29 35v7M6 19h7M6 29h7M35 19h7M35 29h7"/>',
		laptop: '<rect x="10" y="9" width="28" height="20" rx="2"/><path d="M5 36h38l-3-7H8z"/><path d="M20 16l-3 3 3 3M28 16l3 3-3 3"/>',
		mikro: '<rect x="18" y="5" width="12" height="22" rx="6"/><path d="M11 22a13 13 0 0 0 26 0"/><path d="M24 35v7M17 42h14"/>',
		muenzen: '<ellipse cx="18" cy="14" rx="10" ry="4"/><path d="M8 14v6c0 2 4 4 10 4s10-2 10-4v-6"/><path d="M8 20v6c0 2 4 4 10 4"/><circle cx="31" cy="31" r="10"/><path d="M31 26v10M28 28h5a2 2 0 0 1 0 4h-4a2 2 0 0 0 0 4h5"/>',
		globus: '<circle cx="24" cy="24" r="17"/><path d="M7 24h34M24 7c5 5 7 11 7 17s-2 12-7 17c-5-5-7-11-7-17s2-12 7-17z"/>',
		buch: '<path d="M10 8h20a4 4 0 0 1 4 4v28H14a4 4 0 0 1-4-4z"/><path d="M10 36a4 4 0 0 1 4-4h20"/><path d="M17 15h10M17 21h7"/><path d="M38 12v26"/>',
		ziel: '<circle cx="24" cy="24" r="17"/><circle cx="24" cy="24" r="10"/><circle cx="24" cy="24" r="3"/><path d="M36 12l-9 9M36 12V7M36 12h5"/>',
		ordner: '<path d="M6 14a3 3 0 0 1 3-3h9l4 4h17a3 3 0 0 1 3 3v18a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3z"/><path d="M6 20h36"/>',
		tabs: '<path d="M6 16h10l2-5h8l2 5h14v24H6z"/><path d="M6 16V11h8"/><path d="M15 26l6 6M21 26l-6 6M27 26l6 6M33 26l-6 6"/>',
		kalender: '<rect x="7" y="10" width="34" height="30" rx="3"/><path d="M7 18h34M16 6v8M32 6v8"/><path d="M15 27l4 4 8-8"/><path d="M31 30l5-3"/>',
		wolke: '<path d="M14 36a8 8 0 0 1-1-16 11 11 0 0 1 21-2 8 8 0 0 1 1 18z"/><path d="M24 33v-10M20 27l4-4 4 4"/>',
		tacho: '<path d="M7 32a17 17 0 1 1 34 0"/><path d="M24 32l8-10"/><circle cx="24" cy="32" r="3"/><path d="M12 32h3M33 32h3M24 15v3M15 21l2 2M33 21l-2 2"/>',
		frage: '<path d="M8 12a4 4 0 0 1 4-4h24a4 4 0 0 1 4 4v16a4 4 0 0 1-4 4H20l-8 7v-7a4 4 0 0 1-4-4z"/><path d="M20 15a4 4 0 1 1 5 4c-1 .5-1 1.5-1 2.5"/><path d="M24 26h.1"/>',
		alle: '<rect x="7" y="7" width="14" height="14" rx="3"/><rect x="27" y="7" width="14" height="14" rx="3"/><rect x="7" y="27" width="14" height="14" rx="3"/><rect x="27" y="27" width="14" height="14" rx="3"/>',
		ki: '<path d="M24 6l3 9 9 3-9 3-3 9-3-9-9-3 9-3z"/><path d="M37 28l1.5 4.5L43 34l-4.5 1.5L37 40l-1.5-4.5L31 34l4.5-1.5z"/><path d="M11 30l1 3 3 1-3 1-1 3-1-3-3-1 3-1z"/>'
	};
	var IKON_JE_ID = {
		"passwoerter": "schloss", "zwei-faktor": "handy", "passwortmanager": "tresor", "passkeys": "finger", "phishing": "angel",
		"updates": "updates", "backups": "backup", "messenger": "chat", "quellenschutz": "schild", "bildverifikation": "bildlupe",
		"foto-metadaten": "kamera", "deepfakes": "maske", "ki-eigene-daten": "chip", "lokale-modelle": "laptop", "transkription": "mikro",
		"tokenoptimierung": "muenzen", "geo": "globus", "prompt-sammlung": "buch", "single-source-of-truth": "ziel", "wissensablage": "ordner",
		"tab-chaos": "tabs", "mail-kalender-automatik": "kalender", "cloud-freigaben": "wolke", "eigenes-cockpit": "tacho"
	};
	var IKON_JE_BEREICH = { sicher: "schloss", pruefen: "bildlupe", ki: "ki", ordnung: "ordner", gruppe: "frage" };
	function ikon(name, cls) {
		return '<svg class="' + (cls || "ikon") + '" viewBox="0 0 48 48" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">' + (IKON[name] || IKON.frage) + "</svg>";
	}
	function ikonFuer(k) { return IKON_JE_ID[k.id] || IKON_JE_BEREICH[k.bereich] || "frage"; }

	/* ---------------- Show-Zeit, für alle Ansichten gleich ---------------- */
	var versatz = 0; // Serverzeit minus Gerätezeit, damit Countdown und Auflösung überall gleich laufen
	function zeitAbgleich(d) { if (d && d.jetzt) versatz = Date.parse(d.jetzt) - Date.now(); }
	function serverJetzt() { return Date.now() + versatz; }
	function restSek(ende) { return ende ? (Date.parse(ende) - serverJetzt()) / 1000 : null; }
	var BEWEGUNG = !(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
	/* Zeitplan der Auflösung auf der Bühne. Die Handys warten genauso lange, bevor sie das Ergebnis zeigen. */
	var AUF = { intro: 1400, platz: 1700, vorTrommel: 400, trommel: 2300, tafel: 900 };
	function aufPlaetze(erg) { return Math.min(5, (erg || []).length); }
	function aufTrommel(k) { return AUF.intro + Math.max(0, k - 1) * AUF.platz + AUF.vorTrommel; }
	function aufDauer(erg) { var k = aufPlaetze(erg); return k ? aufTrommel(k) + AUF.trommel + AUF.tafel : 1500; }
	function vibriere(muster) { try { if (navigator.vibrate) navigator.vibrate(muster); } catch (e) { /* egal */ } }

	/* =====================================================================
	 * 1. TEILNEHMENDE
	 * ================================================================== */
	function teilnehmende() {
		var gid = VORSCHAU_ECHT ? null : geraetId();
		var lage = null, kacheln = [], version = 0, offen = {}, signatur = "", bannerSig = "";
		var letzterEndspurt = null, endspurtBis = 0, siegGemeldet = {};
		var pol;

		function sortiert(liste) {
			var g = {};
			liste.forEach(function (k) { (g[k.bereich] = g[k.bereich] || []).push(k); });
			return g;
		}

		var filter = "alle", ersteDarstellung = true, gesehen = null, frisch = {};
		/* Abstimmen in zwei Schritten: Antippen wählt aus (lokal, je Runde gespeichert), Senden zählt. */
		var auswahl = [], auswahlRunde = null, sendetGerade = false, leistenMeldung = "";
		function auswahlSchluessel() { return "jona_auswahl_" + (lage && lage.runde ? lage.runde.id : "x"); }
		function auswahlSpeichern() { try { localStorage.setItem(auswahlSchluessel(), JSON.stringify(auswahl)); } catch (e) { /* egal */ } }
		function auswahlAbgleichen() {
			var rid = lage.phase === "abstimmung" && lage.runde ? lage.runde.id : null;
			if (rid === auswahlRunde) return;
			auswahlRunde = rid; leistenMeldung = "";
			auswahl = (lage.meine_stimmen || []).slice();
			if (rid !== null && !VORSCHAU_ECHT) {
				try { var x = JSON.parse(localStorage.getItem(auswahlSchluessel()) || "null"); if (Array.isArray(x)) auswahl = x; } catch (e) { /* egal */ }
			}
			var gueltig = {}; kacheln.forEach(function (k) { if (!k.besprochen) gueltig[k.id] = true; });
			auswahl = auswahl.filter(function (id) { return gueltig[id]; });
		}
		function maxStimmen() { return (lage.runde && lage.runde.stimmen_pro_person) || lage.stimmen_pro_person; }
		function gleich(a, b) { return a.length === b.length && a.every(function (x) { return b.indexOf(x) !== -1; }); }

		function render() {
			if (!lage) return;
			auswahlAbgleichen();
			var abst = lage.phase === "abstimmung";
			var meine = abst ? auswahl : (lage.meine_stimmen || []);
			var sig = JSON.stringify([version, lage.phase, meine, lage.runde && lage.runde.id, lage.stimmen_pro_person, filter]);
			renderBanner();
			renderLeiste();
			if (sig === signatur) return;
			var einflug = ersteDarstellung || signatur.indexOf('"' + filter + '"]') === -1;
			signatur = sig;
			// Neue Gruppenvorschläge seit der letzten Darstellung bekommen den Glanz
			if (gesehen) kacheln.forEach(function (k) { if (!gesehen[k.id] && k.herkunft === "gruppe") frisch[k.id] = Date.now(); });
			gesehen = {}; kacheln.forEach(function (k) { gesehen[k.id] = true; });
			var wurzel = $("raster-wurzel");
			wurzel.className = (abst ? "abstimmung-an" : "") + (einflug && BEWEGUNG ? " einflug" : "");
			var g = sortiert(kacheln);
			var chips = '<div class="chips" role="tablist">' + [["alle", "Alle"]].concat(BEREICHE).map(function (b) {
				var n = b[0] === "alle" ? kacheln.length : (g[b[0]] || []).length;
				if (!n && b[0] !== "alle" && b[0] !== "gruppe") return "";
				return '<button type="button" role="tab" class="chip c-' + b[0] + (filter === b[0] ? " an" : "") + '" data-filter="' + b[0] + '" aria-selected="' + (filter === b[0]) + '">' +
					ikon(b[0] === "alle" ? "alle" : IKON_JE_BEREICH[b[0]], "chip-ikon") + "<span>" + esc(b[0] === "ki" ? "KI" : b[1]) + "</span><small>" + n + "</small></button>";
			}).join("") + "</div>";
			var liste = [];
			BEREICHE.forEach(function (b) { if (filter === "alle" || filter === b[0]) liste = liste.concat(g[b[0]] || []); });
			var html = chips + '<div class="raster">';
			if (!liste.length) html += '<p class="leer">Noch nichts. Bring oben dein Thema ins Rennen!</p>';
			liste.forEach(function (k, i) {
				var gew = meine.indexOf(k.id) !== -1;
				var neu = frisch[k.id] && Date.now() - frisch[k.id] < 20000;
				var gruppe = k.herkunft === "gruppe";
				var waehlbar = abst && !k.besprochen;
				var cls = "kachel b-" + k.bereich + (gruppe ? " von-gruppe" : "") + (neu ? " neu" : "") + (k.besprochen ? " besprochen" : "") + (gew ? " gewaehlt" : "") + (waehlbar ? " waehlbar" : "");
				html += '<div class="' + cls + '" data-id="' + esc(k.id) + '" style="--i:' + i + '">' +
					'<button type="button" class="kachel-kopf"' + (waehlbar ? ' aria-pressed="' + gew + '" aria-label="' + (gew ? "Auswahl aufheben: " : "Auswählen: ") + esc(k.titel) + '"' : ' aria-haspopup="dialog"') + ">" +
					'<span class="feld">' + ikon(ikonFuer(k)) + "</span>" +
					'<span class="titel">' + esc(k.titel) + "</span></button>" +
					'<div class="kachel-text" hidden>' + erlHtml(k.erlaeuterung) + "</div>" +
					(neu ? '<span class="neu-marke">neu!</span>' : gruppe ? '<span class="neu-marke ruhig">Gruppe</span>' : "") +
					(gew ? '<span class="haken" aria-hidden="true">✓</span>' : "") +
					(waehlbar ? '<span class="pille" aria-hidden="true">' + (gew ? "Gewählt" : "Antippen") + "</span>" : "") +
					'<button type="button" class="kachel-info" data-info="' + esc(k.id) + '" aria-label="Erläuterung zu ' + esc(k.titel) + '"><span>i</span></button>';
				html += "</div>";
			});
			wurzel.innerHTML = html + "</div>";
			ersteDarstellung = false;
		}

		/* Detailkarte: die Kachel zoomt auf */
		function detailAuf(id, quelle) {
			var k = kacheln.filter(function (x) { return x.id === id; })[0];
			if (!k) return;
			var d = $("detail");
			d.innerHTML = '<div class="detail-karte b-' + esc(k.bereich) + (k.herkunft === "gruppe" ? " von-gruppe" : "") + '" role="dialog" aria-modal="true" aria-label="' + esc(k.titel) + '">' +
				'<div class="detail-kopf">' + ikon(ikonFuer(k)) + "<small>" + esc(BEREICH_NAME[k.bereich] || "") + (k.herkunft === "gruppe" ? " · aus der Gruppe" : "") + "</small><h2>" + esc(k.titel) + "</h2></div>" +
				'<div class="detail-text">' + erlHtml(k.erlaeuterung) + "</div>" +
				'<p class="detail-zu">Zum Schließen tippen</p></div>';
			if (quelle && BEWEGUNG) {
				var r = quelle.getBoundingClientRect();
				d.style.setProperty("--ox", Math.round(r.left + r.width / 2) + "px");
				d.style.setProperty("--oy", Math.round(r.top + r.height / 2) + "px");
			}
			d.hidden = false;
			d.classList.remove("auf"); void d.offsetWidth; d.classList.add("auf");
		}
		function detailZu() { $("detail").hidden = true; }
		$("detail").addEventListener("click", detailZu);
		document.addEventListener("keydown", function (evt) { if (evt.key === "Escape") detailZu(); });

		function cdHtml() {
			var r = restSek(lage.countdown_ende);
			if (r === null) return "";
			return '<div class="cd' + (r <= 10 ? " knapp" : "") + '" id="tn-cd">' + (r > 0 ? Math.ceil(r) : "0") + "<small>" + (r > 0 ? "Sekunden" : "Zeit um") + "</small></div>";
		}

		function renderBanner() {
			var b = $("banner");
			var p = lage.phase;
			var meine = lage.meine_stimmen || [];
			var max = (lage.runde && lage.runde.stimmen_pro_person) || lage.stimmen_pro_person;
			var html = "", cls = "banner";
			// Endspurt: Einblendung und Vibration, einmal je Auslösung
			if (p === "abstimmung" && lage.endspurt_seit && lage.endspurt_seit !== letzterEndspurt) {
				var alt = (serverJetzt() - Date.parse(lage.endspurt_seit)) / 1000;
				if (letzterEndspurt !== null || alt < 6) { endspurtBis = Date.now() + 3200; vibriere([120, 80, 120, 80, 220]); }
				letzterEndspurt = lage.endspurt_seit;
			} else if (letzterEndspurt === null) letzterEndspurt = lage.endspurt_seit || "";
			if (p === "abstimmung") {
				var r = restSek(lage.countdown_ende);
				cls = "banner laeuft";
				html = '<div class="reihe"><div><strong>Abstimmung läuft · Runde ' + esc(lage.runde.nr) + "</strong>" +
					(r !== null && r <= 0 ? "Die Zeit ist um. Gleich kommt die Auflösung." :
						"Tippe " + (max === 1 ? "ein Thema" : "bis zu " + max + " Themen") + " an, dann unten auf „Senden“.") +
					"</div>" + cdHtml() + "</div>" +
					(Date.now() < endspurtBis ? '<span class="flash">ENDSPURT!</span>' : "");
			} else if (p === "gestoppt") {
				cls = "banner spannung-h";
				html = '<strong>Abstimmung beendet</strong>Auflösung auf der Leinwand. Schaut nach vorn!<div class="trommel" aria-hidden="true"><i></i><i></i><i></i></div>';
			} else if (p === "ergebnis" && lage.ergebnis) {
				var seit = lage.ergebnis_seit ? (serverJetzt() - Date.parse(lage.ergebnis_seit)) : 1e9;
				if (seit < aufDauer(lage.ergebnis) + 400) {
					cls = "banner spannung-h";
					html = "<strong>Die Auflösung läuft</strong>Auf der Leinwand wird gerade aufgedeckt …<div class=\"trommel\" aria-hidden=\"true\"><i></i><i></i><i></i></div>";
				} else {
					var erg = lage.ergebnis, platz = 0;
					erg.forEach(function (e, i) { if (!platz && meine.indexOf(e.id) !== -1) platz = i + 1; });
					var gross;
					if (platz === 1) gross = "Dein Thema hat gewonnen!";
					else if (platz) gross = "Dein Thema: Platz " + platz;
					else gross = erg.length ? "Gewonnen hat: " + esc(erg[0].titel) : "Keine Stimmen in dieser Runde";
					cls = "banner sieg" + (platz === 1 ? " gewonnen" : "");
					if (platz === 1 && !siegGemeldet[lage.runde.id]) { siegGemeldet[lage.runde.id] = true; vibriere([200, 100, 200, 100, 400]); }
					html = '<div class="gross">' + gross + "</div><strong>Ergebnis Runde " + esc(lage.runde.nr) + "</strong>" +
						(lage.buehne_frei && erg.length ? "Jetzt im Gespräch: " + esc(erg[0].titel) : "") + ergebnisListe(erg, lage.runde.gleichstand);
				}
			} else if (lage.letzte_runde && lage.letzte_runde.ergebnis && lage.letzte_runde.ergebnis.length) {
				html = "<strong>Zuletzt gewählt: " + esc(lage.letzte_runde.ergebnis[0].titel) + "</strong>Die nächste Runde startet die Moderation. Bringt bis dahin noch Themen ins Rennen.";
			}
			// Nur die Countdown-Zahl ändert sich jede Sekunde; der Rest nur bei echtem Wechsel.
			var ohneCd = html.replace(/<div class="cd[^"]*" id="tn-cd">.*?<\/div>/, "CD");
			if (!html) { b.hidden = true; bannerSig = ""; return; }
			b.hidden = false;
			if (ohneCd + cls !== bannerSig) { bannerSig = ohneCd + cls; b.className = cls; b.innerHTML = html; }
			else {
				var cd = $("tn-cd");
				var r2 = restSek(lage.countdown_ende);
				if (cd && r2 !== null) {
					cd.className = "cd" + (r2 <= 10 ? " knapp" : "");
					cd.firstChild.nodeValue = r2 > 0 ? String(Math.ceil(r2)) : "0";
				}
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

		var bestTimer = null;
		function bestaetigen(titel) {
			var el = $("bestaetigung");
			$("bestaetigung-text").textContent = titel;
			el.hidden = true; void el.offsetWidth; el.hidden = false;
			vibriere([60, 40, 120]);
			clearTimeout(bestTimer);
			bestTimer = setTimeout(function () { el.hidden = true; }, 1700);
		}

		$("raster-wurzel").addEventListener("click", function (evt) {
			var chip = evt.target.closest(".chip");
			if (chip) { filter = chip.getAttribute("data-filter"); render(); return; }
			var info = evt.target.closest(".kachel-info");
			if (info) { detailAuf(info.getAttribute("data-info"), info.closest(".kachel")); return; }
			var kopf = evt.target.closest(".kachel-kopf");
			if (!kopf) return;
			var kid = kopf.parentNode.getAttribute("data-id");
			if (kopf.parentNode.classList.contains("waehlbar") && !VORSCHAU_ECHT) waehlen(kid);
			else detailAuf(kid, kopf.parentNode);
		});

		function waehlen(id) {
			var r = restSek(lage.countdown_ende);
			if (r !== null && r <= 0) { leistenMeldung = fehlerText({ fehler: "zeit_um" }); renderLeiste(); return; }
			var max = maxStimmen();
			if (auswahl.indexOf(id) !== -1) { auswahl = auswahl.filter(function (x) { return x !== id; }); vibriere(30); }
			else if (auswahl.length >= max) {
				leistenMeldung = "Du hast schon " + max + " gewählt. Tipp eine Auswahl an, um sie aufzuheben.";
				vibriere([40, 60, 40]); renderLeiste(); return;
			} else { auswahl = auswahl.concat([id]); vibriere(50); }
			leistenMeldung = "";
			auswahlSpeichern();
			render();
		}

		function renderLeiste() {
			var l = $("auswahl-leiste");
			var abst = lage && lage.phase === "abstimmung";
			l.hidden = !abst;
			document.body.classList.toggle("mit-leiste", !!abst);
			if (!abst) return;
			var max = maxStimmen(), gesendet = lage.meine_stimmen || [];
			var titel = {}; kacheln.forEach(function (k) { titel[k.id] = k.titel; });
			var synchron = gleich(auswahl, gesendet);
			var status, scls;
			if (sendetGerade) { status = "Wird gesendet …"; scls = "laeuft"; }
			else if (synchron && gesendet.length) { status = "Gesendet ✓ – du kannst bis zum Stopp ändern und erneut senden"; scls = "gut"; }
			else if (gesendet.length || auswahl.length) { status = "Nicht gesendet"; scls = "offen"; }
			else { status = "Noch nichts gewählt"; scls = ""; }
			var html = '<div class="leiste-kopf"><b>Deine Auswahl</b><span class="zaehler">' + auswahl.length + " von " + max + "</span></div>" +
				'<div class="leiste-chips">' + (auswahl.length ? auswahl.map(function (id) { return "<span>" + esc(titel[id] || id) + "</span>"; }).join("") : '<em>Tippe auf eine Kachel</em>') + "</div>" +
				'<div class="leiste-fuss"><span class="status ' + scls + '" id="leiste-status">' + status + "</span>" +
				'<button type="button" class="btn primaer senden" id="senden"' + ((synchron && gesendet.length) || sendetGerade || VORSCHAU_ECHT || (!auswahl.length && !gesendet.length) ? " disabled" : "") + ">Senden</button></div>" +
				'<div class="meldung fehler" id="stimm-meldung">' + esc(leistenMeldung) + "</div>";
			if (l.getAttribute("data-html") !== html) { l.innerHTML = html; l.setAttribute("data-html", html); }
		}

		$("auswahl-leiste").addEventListener("click", function (evt) { if (evt.target.closest("#senden")) senden(); });

		function senden() {
			if (sendetGerade || VORSCHAU_ECHT) return;
			var gesendet = (lage.meine_stimmen || []).slice(), ziel = auswahl.slice();
			var weg = gesendet.filter(function (id) { return ziel.indexOf(id) === -1; });
			var dazu = ziel.filter(function (id) { return gesendet.indexOf(id) === -1; });
			sendetGerade = true; leistenMeldung = ""; renderLeiste();
			var kette = Promise.resolve(), fehler = null, neuGezaehlt = 0;
			weg.forEach(function (id) {
				kette = kette.then(function () { return rpc("jona_zuruecknehmen", { p_geraet: gid, p_kachel: id }).then(function (r) {
					if (r.ok || !r.fehler) gesendet = gesendet.filter(function (x) { return x !== id; }); else fehler = r;
				}); });
			});
			dazu.forEach(function (id) {
				kette = kette.then(function () { if (fehler) return; return rpc("jona_abstimmen", { p_geraet: gid, p_kachel: id }).then(function (r) {
					if (r.ok || r.fehler === "schon_gestimmt") { gesendet.push(id); neuGezaehlt++; } else fehler = r;
				}); });
			});
			kette.catch(function () { fehler = { fehler: "netz" }; }).then(function () {
				sendetGerade = false;
				lage.meine_stimmen = gesendet;
				if (fehler) { leistenMeldung = fehler.fehler === "netz" ? "Keine Verbindung. Bitte noch einmal senden." : fehlerText(fehler); vibriere(200); }
				else if (neuGezaehlt || weg.length) bestaetigen(ziel.length === 1 ? "1 Thema gezählt" : ziel.length + " Themen gezählt");
				signatur = ""; render();
				pol.jetzt();
			});
		}

		/* Vorschlagsdialog: der erste Spielzug */
		var dlg = $("dialog-vorschlag");
		function dialogAuf() {
			var rest = Math.max(0, 3 - ((lage && lage.meine_vorschlaege) || 0));
			var f = $("vorschlag-felder");
			$("vorschlag-meldung").textContent = "";
			$("vorschlag-meldung").className = "meldung";
			if (!rest) {
				f.innerHTML = "<p>Du hast schon drei Themen ins Rennen gebracht. Danke!</p>";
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
			if (!werte.length) { m.className = "meldung fehler"; m.textContent = "Schreib mindestens ein Thema hinein oder tippe auf „Später“."; return; }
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
				m.className = "meldung gut"; m.textContent = "Danke! " + (ok === 1 ? "Dein Thema ist" : "Deine Themen sind") + " im Rennen und fliegt gerade auf die Leinwand.";
				vibriere([60, 40, 60]);
				setTimeout(dialogZu, 1400);
			});
		});

		var ersterAbruf = true;
		pol = poller(function () { return rpc("jona_lage", { p_geraet: gid, p_version: version }); }, function (d) {
			zeitAbgleich(d);
			if (VORSCHAU_ABST && d.phase !== "abstimmung") {
				d.phase = "abstimmung"; d.countdown_ende = null; d.endspurt_seit = null;
				d.runde = { id: 0, nr: "(Vorschau)", stimmen_pro_person: d.stimmen_pro_person };
			}
			lage = d;
			if (d.kacheln) { kacheln = d.kacheln; version = d.kachel_version; }
			render();
			var b = $("knopf-vorschlagen");
			b.textContent = (d.meine_vorschlaege >= 3) ? "✓ 3 Themen im Rennen" : "＋ Thema ins Rennen";
			if (ersterAbruf && VORSCHAU_ECHT) { ersterAbruf = false; b.disabled = true; }
			if (ersterAbruf) {
				ersterAbruf = false;
				var gesehen = null;
				try { gesehen = localStorage.getItem("jona_dialog_gesehen"); } catch (e) { /* egal */ }
				if (!gesehen && d.meine_vorschlaege === 0 && d.phase !== "abstimmung") dialogAuf();
			}
		});
		// Countdown, Endspurt-Einblendung und Auflösungsende ohne neuen Abruf nachführen
		setInterval(function () { if (lage) renderBanner(); }, 250);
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
	 * 2. BÜHNE: Fernsehquiz-Studio
	 * ================================================================== */
	var show = { gestartet: false, lokal: true, fern: true, laut: 80, pulsAn: false, atmoLokal: true, atmoFern: true, geduckt: false };
	function tonAktiv() { return show.gestartet && show.lokal && show.fern && !!window.Klang; }
	function klang(name) {
		if (!tonAktiv()) return 0;
		try { return window.Klang.spiele(name) || 0; } catch (e) { return 0; }
	}
	/* Atmo (Spannungsteppich) läuft unabhängig von der Phase, sobald die Show gestartet ist.
	 * Bei Trommelwirbel und Gewinnerfanfare setzt er kurz aus (geduckt). */
	function pulsSetzen() {
		var an = tonAktiv() && show.atmoLokal && show.atmoFern && !show.geduckt;
		if (an === show.pulsAn) return;
		show.pulsAn = an;
		try { if (window.Klang) window.Klang.puls(an); } catch (e) { /* egal */ }
	}
	var gedrosselt = {};
	function klangGedrosselt(name, ms) {
		var t = Date.now();
		if (gedrosselt[name] && t - gedrosselt[name] < ms) return;
		gedrosselt[name] = t; klang(name);
	}

	/* Studio-Hintergrund wie in der Thesen-Bühne: Strahlen, Lichtkegel, Studioboden, Funkeln. */
	function studioSvg() {
		var cx = 800, cy = 380, s = '<svg viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs>' +
			'<linearGradient id="kegelverlauf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".6"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>';
		s += '<g class="spin" style="transform-origin:' + cx + 'px ' + cy + 'px">';
		for (var i = 0; i < 24; i++) {
			var a = i * Math.PI / 12, b = a + Math.PI / 24;
			s += '<polygon points="' + cx + "," + cy + " " + (cx + 1800 * Math.cos(a)).toFixed(0) + "," + (cy + 1800 * Math.sin(a)).toFixed(0) + " " + (cx + 1800 * Math.cos(b)).toFixed(0) + "," + (cy + 1800 * Math.sin(b)).toFixed(0) + '" fill="#fff" opacity=".05"/>';
		}
		s += "</g>";
		[[180, 70, -2], [520, 50, -5], [1080, 55, -1], [1420, 75, -7], [800, 45, -4]].forEach(function (k) {
			var x = k[0], w = k[1];
			s += '<polygon class="beam" style="transform-origin:' + x + 'px 0;animation-delay:' + k[2] + 's;animation-duration:' + (7 + (x % 5)) + 's" points="' +
				(x - w / 3) + ",0 " + (x + w / 3) + ",0 " + (x + w * 6) + ",900 " + (x - w * 6) + ',900" fill="url(#kegelverlauf)" opacity=".26"/>';
		});
		s += '<rect y="700" width="1600" height="200" fill="#000" opacity=".22"/><g stroke="#fff" opacity=".13" stroke-width="2">';
		for (var j = -14; j <= 14; j++) s += '<line x1="' + (800 + j * 34) + '" y1="700" x2="' + (800 + j * 300) + '" y2="900"/>';
		[710, 726, 750, 784, 832, 896].forEach(function (y) { s += '<line x1="0" y1="' + y + '" x2="1600" y2="' + y + '"/>'; });
		s += "</g>";
		for (var n = 0; n < 18; n++) {
			var x = (n * 397) % 1600, y = 30 + ((n * 211) % 620), r = 4 + (n % 5) * 2;
			s += '<path class="tw" style="animation-delay:-' + ((n * 0.37) % 2.6).toFixed(2) + 's" d="M' + x + " " + (y - r * 2) + "Q" + x + " " + y + " " + (x + r * 2) + " " + y + "Q" + x + " " + y + " " + x + " " + (y + r * 2) + "Q" + x + " " + y + " " + (x - r * 2) + " " + y + "Q" + x + " " + y + " " + x + " " + (y - r * 2) + 'Z" fill="#fff"/>';
		}
		return s + "</svg>";
	}

	var konfettiLaeuft = false;
	function konfetti() {
		if (!BEWEGUNG) return;
		var cv = $("konfetti"), ctx = cv.getContext("2d");
		var dpr = window.devicePixelRatio || 1;
		var w = cv.width = cv.offsetWidth * dpr;
		var h = cv.height = cv.offsetHeight * dpr;
		var farben = ["#F2C029", "#FFE68A", "#C29A21", "#FFFFFF", "#D45AA0", "#5B8DEB"];
		var teile = [];
		for (var i = 0; i < 260; i++) teile.push({
			x: w / 2 + (Math.random() - 0.5) * w * 0.2, y: h * 0.75, vx: (Math.random() - 0.5) * 26 * dpr, vy: -(14 + Math.random() * 18) * dpr,
			r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3, s: (7 + Math.random() * 11) * dpr, f: farben[i % farben.length]
		});
		var start = performance.now();
		konfettiLaeuft = true;
		function bild(t) {
			ctx.clearRect(0, 0, w, h);
			var alt = t - start;
			teile.forEach(function (p) {
				p.x += p.vx; p.y += p.vy; p.r += p.vr; p.vy += 0.5 * dpr; p.vx *= 0.985;
				if (p.vy > 3 * dpr) p.vy = 3 * dpr + Math.sin(alt / 200 + p.r) * dpr;
				if (alt < 5000 && p.y > h + 20) { p.y = -20; p.x = Math.random() * w; p.vy = 2 * dpr; p.vx = (Math.random() - 0.5) * 3 * dpr; }
				ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.f;
				ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); ctx.restore();
			});
			if (alt < 9000 && konfettiLaeuft) requestAnimationFrame(bild); else { ctx.clearRect(0, 0, w, h); konfettiLaeuft = false; }
		}
		requestAnimationFrame(bild);
	}

	function buehne() {
		$("studio").innerHTML = studioSvg();
		var adresse = (location.origin + location.pathname).replace(/index\.html$/, "");
		var kurz = adresse.replace(/^https?:\/\//, "").replace(/\/$/, "");
		$("buehne-adresse").textContent = kurz;
		$("mini-adresse").textContent = kurz;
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
				new window.QRCode($("mini-qr"), { text: adresse, width: 256, height: 256, colorDark: "#1A1A1A", colorLight: "#FFFFFF", correctLevel: window.QRCode.CorrectLevel.M });
			} else {
				$("qr").innerHTML = '<p class="qr-ersatz">QR-Code konnte nicht geladen werden. Bitte die Adresse abtippen.</p>';
			}
		}
		// Bis zu 3 s auf cdnjs warten, dann die lokale Kopie nehmen.
		(function warte(n) {
			if (window.QRCode || n >= 15) qrZeichnen(); else setTimeout(function () { warte(n + 1); }, 200);
		})(0);

		var tonKnopf = $("b-ton");
		function tonKnopfZeigen() {
			var an = tonAktiv();
			tonKnopf.textContent = !show.fern ? "Ton: aus (Moderation)" : an ? "Ton: an" : "Ton: aus";
			tonKnopf.setAttribute("aria-pressed", an ? "true" : "false");
		}
		function showStarten() {
			show.gestartet = true; show.lokal = true;
			$("start-schicht").hidden = true;
			if (window.Klang) { try { window.Klang.lautstaerke(show.laut / 100); } catch (e) { /* egal */ } }
			klang("stimme");
			tonKnopfZeigen();
			pulsSetzen();
		}
		$("b-start").addEventListener("click", showStarten);
		tonKnopf.addEventListener("click", function () {
			if (!show.gestartet) { showStarten(); return; }
			show.lokal = !show.lokal;
			tonKnopfZeigen();
			pulsSetzen();
			if (show.lokal) klang("stimme");
		});
		tonKnopfZeigen();
		var atmoKnopf = $("b-atmo");
		function atmoKnopfZeigen() {
			var an = show.atmoLokal && show.atmoFern;
			atmoKnopf.textContent = !show.atmoFern ? "Atmo: aus (Moderation)" : an ? "Atmo: an" : "Atmo: aus";
			atmoKnopf.setAttribute("aria-pressed", an ? "true" : "false");
		}
		atmoKnopf.addEventListener("click", function () {
			if (!show.gestartet) { showStarten(); return; }
			show.atmoLokal = !show.atmoLokal;
			atmoKnopfZeigen(); pulsSetzen();
		});
		atmoKnopfZeigen();
		function ducken(ms) {
			show.geduckt = true; pulsSetzen();
			clearTimeout(show.duckTimer);
			show.duckTimer = setTimeout(function () { show.geduckt = false; pulsSetzen(); }, ms);
		}

		var lage = null, phaseVorher = null, kachelCache = [], version = 0;
		var gezeigt = {}, laeuftShow = false;
		var aktion = $("b-aktion");
		aktion.addEventListener("click", function () {
			var was = aktion.getAttribute("data-was");
			var name = { stoppen: "jona_mod_runde_stoppen", zeigen: "jona_mod_ergebnis_zeigen", weiter: "jona_mod_naechste_runde", starten: "jona_mod_runde_starten" }[was];
			if (!name) return;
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

		/* --- Zähler mit Hüpfer --- */
		function hops(el) { el.classList.remove("hops"); void el.offsetWidth; el.classList.add("hops"); }
		var geraeteAlt = null;
		function geraeteZeigen(n) {
			var el = $("b-geraete");
			el.textContent = n;
			$("b-geraete-wort").textContent = n === 1 ? "ist dabei" : "sind dabei";
			if (geraeteAlt !== null && n > geraeteAlt) { hops(el); klangGedrosselt("stimme", 500); }
			geraeteAlt = n;
		}

		/* --- Themen der Gruppe fliegen ein --- */
		var bekannt = null;
		function tickerZeigen() {
			var gruppe = kachelCache.filter(function (k) { return k.herkunft === "gruppe"; });
			$("b-themen").textContent = gruppe.length;
			var neueste = gruppe.slice().sort(function (a, b) { return String(b.erstellt).localeCompare(String(a.erstellt)); }).slice(0, 12);
			var t = $("b-ticker");
			if (!neueste.length) { t.innerHTML = '<span class="leer">Noch keine Vorschläge. Scannt den Code!</span>'; bekannt = bekannt || {}; return; }
			var neu = 0;
			t.innerHTML = neueste.map(function (k) {
				var istNeu = bekannt && !bekannt[k.id];
				if (istNeu) neu++;
				return '<span class="' + (istNeu ? "neu" : "") + '">' + esc(k.titel) + "</span>";
			}).join("");
			bekannt = {};
			gruppe.forEach(function (k) { bekannt[k.id] = true; });
			if (neu) klangGedrosselt("wusch", 1200);
		}

		/* --- Stimmen fliegen als Lichtpunkte auf die Tafel --- */
		var angezeigt = null, unterwegs = 0, zielStimmen = 0;
		function stimmenZeigen(n) {
			zielStimmen = n;
			var el = $("b-stimmen");
			if (angezeigt === null || !BEWEGUNG || $("szene-abst").hidden || n < angezeigt) { angezeigt = n; el.textContent = n; return; }
			var fehlt = n - angezeigt - unterwegs;
			for (var i = 0; i < fehlt; i++) {
				if (i < 12) setTimeout(fliege, i * 140); else { angezeigt++; el.textContent = angezeigt; }
			}
		}
		function fliege() {
			var ziel = $("b-stimmen").getBoundingClientRect();
			if (!ziel.width || !document.body.animate) { angezeigt = zielStimmen; $("b-stimmen").textContent = angezeigt; return; }
			var x0 = window.innerWidth * (0.1 + Math.random() * 0.8), y0 = window.innerHeight + 30;
			var x1 = ziel.left + ziel.width / 2, y1 = ziel.top + ziel.height / 2;
			var mx = (x0 + x1) / 2 + (Math.random() - 0.5) * window.innerWidth * 0.3, my = Math.min(y0, y1) - window.innerHeight * 0.15;
			var l = document.createElement("div");
			l.className = "licht";
			$("flug").appendChild(l);
			unterwegs++;
			var anim = l.animate([
				{ transform: "translate(" + x0 + "px," + y0 + "px) scale(.6)", opacity: 0.4 },
				{ transform: "translate(" + mx + "px," + my + "px) scale(1.5)", opacity: 1, offset: 0.55 },
				{ transform: "translate(" + x1 + "px," + y1 + "px) scale(.5)", opacity: 1 }
			], { duration: 1000 + Math.random() * 500, easing: "cubic-bezier(.3,0,.6,1)" });
			anim.onfinish = function () {
				l.remove(); unterwegs = Math.max(0, unterwegs - 1);
				angezeigt = Math.min(zielStimmen, angezeigt + 1);
				var el = $("b-stimmen"); el.textContent = angezeigt; hops(el);
				var tf = $("stimmen-tafel"); tf.classList.remove("glanz"); void tf.offsetWidth; tf.classList.add("glanz");
				klangGedrosselt("stimme", 120);
			};
		}

		/* --- Live-Balken (nur wenn die Moderation sie zeigt) --- */
		function liveZeigen(d) {
			var el = $("b-live");
			if (!d.balken_sichtbar || !d.zaehlung) {
				if (!el.querySelector(".verdeckt")) el.innerHTML = '<div class="verdeckt"><i></i><i></i><i></i><i></i><i></i><p>Zwischenstand verdeckt<small>Die Auflösung gibt es nach dem Stopp.</small></p></div>';
				return;
			}
			var z = d.zaehlung, ids = Object.keys(z).sort(function (a, b) { return z[b] - z[a]; }).slice(0, 6);
			var max = ids.length ? z[ids[0]] : 1;
			if (!ids.length) { el.innerHTML = '<div class="verdeckt"><p>Noch keine Stimmen</p></div>'; return; }
			var titel = {};
			kachelCache.forEach(function (k) { titel[k.id] = k.titel; });
			var sig = JSON.stringify(ids.map(function (i) { return [i, z[i]]; }));
			if (el.getAttribute("data-sig") === sig) return;
			var neuBau = !el.querySelector(".live-zeile") || el.getAttribute("data-ids") !== ids.join(",");
			if (neuBau) {
				el.innerHTML = ids.map(function (id) {
					return '<div class="live-zeile" data-id="' + esc(id) + '"><div class="spur"><div class="fuell"></div><div class="name">' + esc(titel[id] || id) + '</div></div><span class="zahl"></span></div>';
				}).join("");
				el.setAttribute("data-ids", ids.join(","));
			}
			ids.forEach(function (id) {
				var r = el.querySelector('.live-zeile[data-id="' + id + '"]');
				if (!r) return;
				r.querySelector(".zahl").textContent = z[id];
				var f = r.querySelector(".fuell");
				setTimeout(function () { f.style.width = Math.max(4, Math.round(100 * z[id] / max)) + "%"; }, 30);
			});
			el.setAttribute("data-sig", sig);
		}

		/* --- Countdown --- */
		var cdLetzte = null, cdGong = null;
		function uhrTick() {
			var uhr = $("b-uhr");
			if (!lage || lage.phase !== "abstimmung" || !lage.countdown_ende) { uhr.hidden = true; cdLetzte = null; return; }
			var r = restSek(lage.countdown_ende), sek = Math.max(0, Math.ceil(r));
			uhr.hidden = false;
			$("b-uhr-zahl").textContent = sek > 0 ? sek : "0";
			$("b-uhr-wort").textContent = sek > 0 ? "Sekunden" : "Zeit um";
			uhr.className = "uhr" + (sek <= 0 ? " um" : sek <= 10 ? " knapp" : "");
			if (sek !== cdLetzte) {
				if (sek > 0 && sek <= 10 && cdLetzte !== null) klang("tick");
				if (sek === 0 && cdLetzte !== null && cdGong !== lage.countdown_ende) { cdGong = lage.countdown_ende; klang("gong"); }
				cdLetzte = sek;
			}
			if (sek === 0) { $("b-status").textContent = "Zeit ist um!"; $("b-status").className = "phase-schild"; }
		}
		setInterval(uhrTick, 200);

		/* --- Endspurt --- */
		var endspurtGesehen = null;
		function endspurtPruefen(d) {
			var e = d.phase === "abstimmung" ? d.endspurt_seit : null;
			if (endspurtGesehen === null) { endspurtGesehen = e || ""; return; }
			if (e && e !== endspurtGesehen) {
				endspurtGesehen = e;
				var el = $("endspurt");
				el.hidden = true; void el.offsetWidth; el.hidden = false;
				klang("wusch");
				setTimeout(function () { el.hidden = true; }, 2900);
			}
		}

		function render(d) {
			zeitAbgleich(d);
			lage = d;
			show.fern = d.ton_an !== false;
			if (typeof d.lautstaerke === "number" && d.lautstaerke !== show.laut) {
				show.laut = d.lautstaerke;
				if (show.gestartet && window.Klang) { try { window.Klang.lautstaerke(show.laut / 100); } catch (e) { /* egal */ } }
			}
			tonKnopfZeigen();
			show.atmoFern = d.atmo_an !== false;
			atmoKnopfZeigen(); pulsSetzen();
			if (d.kacheln) { kachelCache = d.kacheln; version = d.kachel_version; }
			geraeteZeigen(d.geraete_gesamt != null ? d.geraete_gesamt : d.geraete);
			tickerZeigen();

			var max = (d.runde && d.runde.stimmen_pro_person) || d.stimmen_pro_person;
			var st = $("b-status");
			$("b-runde").textContent = d.runde ? "Runde " + d.runde.nr : "Begriffe-Raster";
			var lobby = d.phase === "bereit";
			if (phaseVorher && phaseVorher !== d.phase) {
				if (d.phase === "gestoppt") klang("gong");
				if (d.phase === "bereit") klang("wusch");
			}
			pulsSetzen();
			if (d.phase !== phaseVorher && $("start-schicht").hidden === false && phaseVorher && !lobby) $("start-schicht").hidden = true;
			phaseVorher = d.phase;

			$("szene-lobby").hidden = !lobby;
			$("szene-abst").hidden = lobby || d.phase === "ergebnis";
			if (d.phase === "abstimmung") {
				st.className = "phase-schild laeuft";
				var r = restSek(d.countdown_ende);
				st.textContent = r !== null && r <= 0 ? "Zeit ist um!" : "Abstimmung läuft";
				$("abst-titel").innerHTML = "Jetzt abstimmen!<small>" + max + " " + stimmenWort(max) + " pro Person</small>";
				steuerKnopf("stoppen", "Abstimmung stoppen");
			} else if (d.phase === "gestoppt") {
				st.className = "phase-schild"; st.textContent = "Abstimmung geschlossen";
				$("abst-titel").textContent = "Gleich kommt die Auflösung …";
				steuerKnopf("zeigen", "Auflösung starten");
			} else if (d.phase === "ergebnis") {
				st.className = "phase-schild"; st.textContent = d.buehne_frei ? "Bühne frei" : "Die Auflösung";
				steuerKnopf(laeuftShow ? null : "weiter", "Nächste Runde");
			} else {
				st.className = "phase-schild"; st.textContent = "Scannt den Code!";
				steuerKnopf("starten", "Abstimmung starten");
			}
			$("b-stimmende").textContent = d.stimmende ? "von " + d.stimmende + " " + (d.stimmende === 1 ? "Gerät" : "Geräten") : "";
			stimmenZeigen(d.stimmen_gesamt);
			if (d.phase === "abstimmung" || d.phase === "gestoppt") liveZeigen(d);
			endspurtPruefen(d);
			uhrTick();

			if (d.phase === "ergebnis" && d.runde && d.ergebnis) {
				if (!gezeigt[d.runde.id] && !laeuftShow) { gezeigt[d.runde.id] = true; zeigeErgebnis(d); }
				var tf = $("tafel");
				tf.classList.toggle("ist-frei", !!d.buehne_frei);
				$("tafel-frei").hidden = !d.buehne_frei;
				if (d.buehne_frei) konfettiLaeuft = false;
			} else if (!laeuftShow) {
				$("show").hidden = true; $("tafel").hidden = true;
			}
		}

		function zeigeErgebnis(d) {
			var erg = (d.ergebnis || []).slice(0, aufPlaetze(d.ergebnis));
			var show2 = $("show"), bahn = $("balkenbahn"), sp = $("spannung");
			$("tafel").hidden = true;
			// Seite neu geladen, Auflösung längst vorbei: gleich die Tafel
			var seit = d.ergebnis_seit ? serverJetzt() - Date.parse(d.ergebnis_seit) : 0;
			if (erg.length && seit > aufDauer(d.ergebnis) + 2000) { tafelFuellen(d, d.ergebnis); $("tafel").hidden = false; return; }
			laeuftShow = true;
			steuerKnopf(null);
			show2.hidden = false;
			$("show-titel").textContent = "Die Auflösung · Runde " + d.runde.nr;
			$("show-info").textContent = d.stimmen_gesamt + " " + stimmenWort(d.stimmen_gesamt) + " von " + d.stimmende + " " + (d.stimmende === 1 ? "Gerät" : "Geräten");
			sp.textContent = "";
			klang("wusch");
			if (!erg.length) {
				bahn.innerHTML = '<p style="font-size:5vh;text-align:center;font-weight:800">Keine Stimmen in dieser Runde.</p>';
				laeuftShow = false; steuerKnopf("weiter", "Nächste Runde");
				return;
			}
			var max = erg[0].stimmen, k = erg.length;
			bahn.innerHTML = erg.map(function (e, i) {
				return '<div class="bahn b-' + esc(e.bereich) + (i === 0 ? " spitze" : "") + '" data-i="' + i + '">' +
					'<span class="platz">' + (i + 1) + '</span><div class="spur"><div class="fuell" style="--farbe:var(--b-' + esc(e.bereich) + ')"></div><div class="name">' +
					(i === 0 ? "? ? ?" : esc(e.titel)) + '</div></div><span class="anzahl">' + (i === 0 ? "" : e.stimmen) + "</span></div>";
			}).join("");
			var reihen = Array.prototype.slice.call(bahn.querySelectorAll(".bahn"));
			// Von hinten nach vorn: Platz k bis 2, dann Trommelwirbel und Platz 1.
			reihen.slice(1).reverse().forEach(function (r, j) {
				setTimeout(function () {
					r.classList.add("da");
					var e = erg[parseInt(r.getAttribute("data-i"), 10)];
					setTimeout(function () { r.querySelector(".fuell").style.width = Math.max(6, Math.round(100 * e.stimmen / max)) + "%"; }, 150);
					klang("wusch");
				}, AUF.intro + j * AUF.platz);
			});
			var tT = aufTrommel(k);
			setTimeout(function () {
				reihen[0].classList.add("da", "ratet");
				sp.innerHTML = 'Und auf Platz 1<span class="punkt">.</span><span class="punkt" style="animation-delay:.2s">.</span><span class="punkt" style="animation-delay:.4s">.</span>';
				ducken(AUF.trommel + 4500);
				klang("trommel");
				var f = reihen[0].querySelector(".fuell");
				f.style.transition = "width " + (AUF.trommel / 1000) + "s cubic-bezier(.5,0,.5,1)";
				setTimeout(function () { f.style.width = "100%"; }, 60);
			}, tT);
			setTimeout(function () {
				reihen[0].classList.remove("ratet");
				reihen[0].querySelector(".name").textContent = erg[0].titel;
				reihen[0].querySelector(".anzahl").textContent = erg[0].stimmen;
				klang("gewinner");
				tafelFuellen(d, d.ergebnis);
				setTimeout(function () {
					$("show").hidden = true;
					$("tafel").hidden = false;
					konfetti();
					laeuftShow = false;
					steuerKnopf("weiter", "Nächste Runde");
				}, AUF.tafel);
			}, tT + AUF.trommel);
		}

		function tafelFuellen(d, erg) {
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
		}

		var pol = poller(function () { return rpc("jona_lage", { p_geraet: null, p_version: version }); }, render, 1000);
	}

	/* =====================================================================
	 * 3. MODERATION mit Show-Pult
	 * ================================================================== */
	function moderation() {
		var wurzel = $("mod-inhalt");
		var daten = null, version = -1, dirty = {};
		var pol = null, autoStopp = null;
		var vorwahl = 0;
		try { vorwahl = parseInt(localStorage.getItem("jona_countdown") || "0", 10) || 0; } catch (e) { /* egal */ }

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
				'<div class="panel pult"><h2>Show-Pult</h2><div id="m-steuer"></div></div>' +
				'<div class="grid2">' +
				'<div class="panel"><h2>Gewinner und Linkfundus</h2><div id="m-gewinner"><p class="leer">Noch keine Runde ausgewertet.</p></div></div>' +
				'<div class="panel"><h2>Export fürs Handout</h2><textarea class="export" id="m-export" readonly></textarea>' +
				'<div class="knopfzeile"><button type="button" class="btn klein" id="m-kopieren">Kopieren</button>' +
				'<a class="btn klein" href="#buehne" target="_blank" rel="noopener">Bühne in neuem Fenster</a></div></div>' +
				"</div>" +
				'<div class="mod-unten"><div class="panel"><h2>Kacheln</h2><div class="filter">' +
				'<button type="button" class="btn klein primaer" id="m-neu" data-akt="neu">＋ Neue Kachel</button>' +
				'<label style="display:flex;align-items:center;gap:6px"><input type="checkbox" id="m-nur-gruppe"> nur Vorschläge der Gruppe</label>' +
				'</div><div id="m-neu-form" hidden></div><div id="m-liste"></div>' +
				'<details class="ausgeblendet" id="m-aus"><summary>Ausgeblendet (<span id="m-aus-n">0</span>)</summary><div id="m-liste-aus"></div></details></div>' +
				'<aside class="vorschau-panel"><details id="m-vorschau-auf" open><summary>So sehen es die Teilnehmenden</summary>' +
				'<div class="gruppe-knoepfe"><button type="button" class="btn klein an" data-vorschau="ruhe">Vorschau: Ruhe</button>' +
				'<button type="button" class="btn klein" data-vorschau="abstimmung">Vorschau: Abstimmung</button></div>' +
				'<div class="handyrahmen"><iframe id="m-vorschau" title="Vorschau der Teilnehmeransicht" src="./?vorschau=ruhe"></iframe></div>' +
				'<p class="leise">Live wie auf den Handys, ohne Gerätezählung. Die Abstimmungsvorschau ist nur Darstellung, es startet keine Runde.</p></details></aside></div>';
			wurzel.addEventListener("click", klick);
			wurzel.addEventListener("click", function (evt) {
				var v = evt.target.closest("[data-vorschau]");
				if (!v) return;
				Array.prototype.forEach.call(wurzel.querySelectorAll("[data-vorschau]"), function (b) { b.classList.toggle("an", b === v); });
				$("m-vorschau").src = "./?vorschau=" + v.getAttribute("data-vorschau");
			});
			if (window.matchMedia && window.matchMedia("(max-width: 900px)").matches) $("m-vorschau-auf").open = false;
			wurzel.addEventListener("change", function (evt) {
				if (evt.target.id === "m-laut") {
					modRpc("jona_mod_show", { p_aktion: "lautstaerke", p_zahl: parseInt(evt.target.value, 10) }).then(function (r) { meld(r.ok ? "Lautstärke gesetzt." : fehlerText(r), r.ok); pol.jetzt(); });
				}
			});
			wurzel.addEventListener("input", function (evt) {
				var z = evt.target.closest(".zeile[data-id]");
				if (z) { dirty[z.getAttribute("data-id")] = true; z.querySelector(".dirty").hidden = false; }
			});
			$("m-nur-gruppe").addEventListener("change", function () { version = -1; renderListe(); });
			$("m-kopieren").addEventListener("click", function () {
				var t = $("m-export"); t.select();
				if (navigator.clipboard) navigator.clipboard.writeText(t.value); else document.execCommand("copy");
				this.textContent = "Kopiert ✓";
			});
			pol = poller(function () { return rpc("jona_mod_lage", { p_pin: pinHolen() }); }, function (d) {
				if (!d.ok) { $("pin-form").hidden = false; wurzel.hidden = true; return; }
				zeitAbgleich(d);
				daten = d; renderSteuer(); renderGewinner(); renderListe(); renderExport();
			});
			setInterval(uhrTick, 250);
		}

		function kachel(id) { return (daten.kacheln || []).filter(function (k) { return k.id === id; })[0]; }

		function uhrTick() {
			if (!daten) return;
			var el = $("m-uhr");
			var r = daten.phase === "abstimmung" ? restSek(daten.countdown_ende) : null;
			if (el) el.textContent = r === null ? "offen" : r > 0 ? Math.ceil(r) + " s" : "Zeit um";
			// Countdown abgelaufen: Abstimmung selbst stoppen (zwei offene Pulte stören sich nicht, das zweite bekommt keine_abstimmung).
			if (r !== null && r < -1.5 && autoStopp !== daten.countdown_ende) {
				autoStopp = daten.countdown_ende;
				modRpc("jona_mod_runde_stoppen").then(function () { pol.jetzt(); }).catch(function () { autoStopp = null; });
			}
		}

		function knopf(akt, text, extra, an) {
			return '<button type="button" class="btn' + (extra ? " " + extra : "") + (an ? " an" : "") + '" data-akt="' + akt + '"' + (extra && extra.indexOf("dis") !== -1 ? " disabled" : "") + ">" + text + "</button>";
		}

		function renderSteuer() {
			var d = daten, el = $("m-steuer");
			var phaseText = { bereit: "bereit", abstimmung: "Abstimmung läuft", gestoppt: "gestoppt", ergebnis: d.buehne_frei ? "Bühne frei" : "Auflösung" }[d.phase];
			var runde = d.runden.filter(function (r) { return r.id === d.runde_id; })[0];
			var abst = d.phase === "abstimmung";
			var h = '<p><span class="phase ' + d.phase + '">' + phaseText + "</span> " + (runde ? "Runde " + runde.nr : "") + "</p>";
			h += '<div class="zahlen">' +
				'<div class="' + (d.geraete ? "heiss" : "") + '"><b>' + d.geraete + "</b><small>Geräte aktiv</small></div>" +
				"<div><b>" + d.geraete_gesamt + "</b><small>sind dabei (Bühne)</small></div>" +
				'<div class="' + (abst ? "heiss" : "") + '"><b>' + d.stimmen_gesamt + "</b><small>Stimmen</small></div>" +
				"<div><b>" + d.stimmende + "</b><small>Stimmende</small></div>" +
				'<div><b id="m-uhr">–</b><small>Countdown</small></div></div>';
			h += '<div class="gruppe-knoepfe"><span>Stimmen je Person</span>' +
				knopf("n1", "1", "klein" + (d.stimmen_pro_person === 1 ? " primaer" : "") + (abst ? " dis" : "")) +
				knopf("n3", "3", "klein" + (d.stimmen_pro_person === 3 ? " primaer" : "") + (abst ? " dis" : "")) + "</div>";
			h += '<div class="gruppe-knoepfe"><span>' + (abst ? "Countdown jetzt" : "Countdown beim Start") + "</span>" +
				[0, 30, 60, 90].map(function (n) { return '<button type="button" class="btn klein' + (vorwahl === n ? " an" : "") + '" data-akt="cd" data-n="' + n + '">' + (n ? n + " s" : "offen") + "</button>"; }).join("") + "</div>";
			h += '<div class="knopfzeile">';
			if (d.phase === "bereit") h += knopf("starten", "▶ Runde starten", "primaer gross");
			if (abst) h += knopf("endspurt", "⚡ Endspurt", "gross") + knopf("stoppen", "■ Stopp", "primaer gross");
			if (d.phase === "gestoppt") h += knopf("zeigen", "🥁 Auflösung starten", "primaer gross");
			if (d.phase === "ergebnis") h += knopf("buehnefrei", d.buehne_frei ? "Bühne frei ✓" : "Bühne frei", "gross" + (d.buehne_frei ? "" : " primaer"));
			if (d.phase === "gestoppt" || d.phase === "ergebnis") h += knopf("weiter", "Nächste Runde (Gewinner → besprochen)", "gross");
			if (d.phase === "ergebnis") h += knopf("starten", "Neue Runde ohne Markieren", "klein");
			h += "</div>";
			h += '<div class="gruppe-knoepfe"><span>Beamer</span>' +
				knopf("balken", d.balken_sichtbar ? "Balken: sichtbar" : "Balken: verdeckt", "klein", d.balken_sichtbar) +
				knopf("ton", d.ton_an ? "Ton: an" : "Ton: aus", "klein", d.ton_an) +
				knopf("atmo", d.atmo_an ? "Atmo: an" : "Atmo: aus", "klein", d.atmo_an) +
				'<input type="range" id="m-laut" min="0" max="100" step="5" value="' + d.lautstaerke + '" aria-label="Lautstärke Beamer"><span class="leise">' + d.lautstaerke + " %</span></div>";
			h += '<div class="gruppe-knoepfe"><span>Vor dem Seminar</span>' + knopf("reset", "Gerätezähler zurücksetzen", "klein") +
				'<span class="leise">leert nur die Geräteliste, Vorschläge bleiben</span></div>';
			h += '<p class="meldung" id="m-meldung"></p>';
			if (d.phase !== "bereit") {
				var z = d.zaehlung || {};
				var ids = Object.keys(z).sort(function (a, b) { return z[b] - z[a]; });
				h += '<table class="zaehltab">' + (ids.length ? ids.map(function (id) { var k = kachel(id); return "<tr><td>" + esc(k ? k.titel : id) + "</td><td>" + z[id] + "</td></tr>"; }).join("") : '<tr><td class="leer">noch keine Stimmen</td><td></td></tr>') + "</table>";
			}
			var sig = JSON.stringify([d.phase, d.runde_id, d.stimmen_pro_person, d.geraete, d.geraete_gesamt, d.stimmen_gesamt, d.zaehlung, d.balken_sichtbar, d.ton_an, d.atmo_an, d.lautstaerke, d.buehne_frei, vorwahl]);
			if (el.getAttribute("data-sig") !== sig) {
				var meldung = $("m-meldung"), alt = meldung ? [meldung.className, meldung.textContent] : null;
				el.innerHTML = h; el.setAttribute("data-sig", sig);
				if (alt) { $("m-meldung").className = alt[0]; $("m-meldung").textContent = alt[1]; }
				uhrTick();
			}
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
				'<button type="button" class="btn klein" data-akt="' + (k.status === "ausgeblendet" ? "einblenden" : "ausblenden") + '">' + (k.status === "ausgeblendet" ? "wieder einblenden" : "Ausblenden") + "</button>" +
				'<button type="button" class="btn klein" data-akt="' + (k.besprochen ? "offen" : "besprochen") + '">' + (k.besprochen ? "wieder zur Wahl stellen" : "besprochen") + "</button>" +
				'<a class="btn klein" href="javascript:;" data-akt="fundus">Fundus (' + (((daten.fundus || {})[k.id] || []).length) + ")</a>" +
				'</div><div class="fundus-ziel"></div></div>';
		}

		function renderListe() {
			if (!daten || daten.kachel_version === version) return;
			version = daten.kachel_version;
			var nurG = $("m-nur-gruppe").checked;
			var bestand = {};
			Array.prototype.forEach.call(wurzel.querySelectorAll("#m-liste .zeile[data-id], #m-liste-aus .zeile[data-id]"), function (z) { bestand[z.getAttribute("data-id")] = z; });
			var alle = (daten.kacheln || []).filter(function (k) { return !nurG || k.herkunft === "gruppe"; });
			// Aktive oben, ausgeblendete in einem eigenen, einklappbaren Abschnitt darunter.
			[["m-liste", function (k) { return k.status !== "ausgeblendet"; }], ["m-liste-aus", function (k) { return k.status === "ausgeblendet"; }]].forEach(function (teil) {
				var frag = document.createDocumentFragment();
				alle.filter(teil[1]).forEach(function (k) {
					var z = bestand[k.id];
					if (z && dirty[k.id]) { frag.appendChild(z); return; }
					var tmp = document.createElement("div"); tmp.innerHTML = zeileHtml(k);
					frag.appendChild(tmp.firstChild);
				});
				var ziel = $(teil[0]);
				ziel.innerHTML = "";
				ziel.appendChild(frag);
			});
			$("m-aus-n").textContent = $("m-liste-aus").children.length;
			if (!$("m-liste-aus").children.length) $("m-liste-aus").innerHTML = '<p class="leer">Keine ausgeblendeten Kacheln.</p>';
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
			else if (akt === "starten") p = modRpc("jona_mod_runde_starten").then(function (r) {
				if (r.ok && vorwahl) return modRpc("jona_mod_show", { p_aktion: "countdown", p_zahl: vorwahl });
				return r;
			});
			else if (akt === "cd") {
				vorwahl = parseInt(b.getAttribute("data-n"), 10) || 0;
				try { localStorage.setItem("jona_countdown", String(vorwahl)); } catch (e) { /* egal */ }
				if (daten.phase === "abstimmung") p = modRpc("jona_mod_show", { p_aktion: "countdown", p_zahl: vorwahl });
				else { renderSteuer(); return; }
			}
			else if (akt === "endspurt") p = modRpc("jona_mod_show", { p_aktion: "endspurt" });
			else if (akt === "balken") p = modRpc("jona_mod_show", { p_aktion: "balken", p_zahl: daten.balken_sichtbar ? 0 : 1 });
			else if (akt === "ton") p = modRpc("jona_mod_show", { p_aktion: "ton", p_zahl: daten.ton_an ? 0 : 1 });
			else if (akt === "atmo") p = modRpc("jona_mod_show", { p_aktion: "atmo", p_zahl: daten.atmo_an ? 0 : 1 });
			else if (akt === "buehnefrei") p = modRpc("jona_mod_show", { p_aktion: "buehne_frei", p_zahl: daten.buehne_frei ? 0 : 1 });
			else if (akt === "reset") {
				if (!window.confirm("Gerätezähler leeren? Vorschläge und Stimmen bleiben. Offene Handys zählen sich in wenigen Sekunden neu.")) return;
				p = modRpc("jona_mod_geraete_zuruecksetzen");
			}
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
