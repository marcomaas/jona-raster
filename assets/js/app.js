/*
 * Anwendungslogik.
 *
 * Enthaelt nur, was jede Datenfreunde-Anwendung braucht: das Oeffnen des
 * Info-Kastens und die Erkennung des eingebetteten Zustands. Alles Weitere
 * kommt projektspezifisch dazu.
 */

(function () {
	"use strict";

	/* Im Rahmen wird die Kopfzeile ausgeblendet. Damit verschwindet auch der
	 * Info-Knopf darin — deshalb MUSS ein zweiter Weg zum Info-Kasten bestehen,
	 * der im Rahmen sichtbar bleibt (Fusszeile oder Attributionszeile). Sonst
	 * sind Quellen- und Lizenzangaben beim Einbetten unerreichbar, und das ist
	 * bei CC-BY ein Lizenzproblem, kein Schoenheitsfehler. */
	if (window.top !== window) {
		document.documentElement.classList.add("in-frame");
	}

	var info = document.getElementById("info");

	function toggleInfo(evt) {
		if (evt) evt.preventDefault();
		if (info) info.hidden = !info.hidden;
	}

	["button-info", "footer-info"].forEach(function (id) {
		var el = document.getElementById(id);
		if (el) el.addEventListener("click", toggleInfo);
	});

	document.addEventListener("click", function (evt) {
		if (evt.target.closest && evt.target.closest(".overlay-close")) {
			evt.preventDefault();
			if (info) info.hidden = true;
		}
	});

	document.addEventListener("keydown", function (evt) {
		if (evt.key === "Escape" && info) info.hidden = true;
	});
})();
