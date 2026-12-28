// Quiz-Antworten eines Leads (Sichtbarkeits-Check, quiz_version sc-*) -> lesbarer Text fuer Sophia am Call (Calls.quiz_ergebnis).
// Fragen und Antworten stehen im Quiz-Repo in quiz-data.js. Aendert sich dort eine Option, hier mitziehen.
// Enthaelt auch die Kuerzel der ersten Fassung (sc-2027-1), weil es damit schon Leads gibt.
// Unbekannte Kuerzel werden unveraendert gezeigt, es geht also nie etwas verloren.
const FRAGEN = {
  q12: ["Wichtigstes Ziel für 2027", { voll: "Kurse endlich voll bekommen", verdienen: "Mehr pro Stunde verdienen", leben: "Entspannt von Yoga leben können", nische: "Neues Wissen aneignen und eine Spezialisierung aufbauen" }],
  q13: ["Schon Schritte Richtung Nische", { ja: "Ja", ueberlege: "Überlegt gerade", nein: "Nein, bisher nicht" }],
  q10: ["Eigene Kursformate für Frauen", { mehrere: "Ja, mehrere Formate", eins: "Ja, ein Format", geplant: "Noch nicht, hat es aber vor", nein: "Nein, Kurse sind für alle", ja: "Ja, ein Kurs für eine bestimmte Zielgruppe" }],
  q9: ["Frauenanteil in den Kursen", { fast_nur: "Fast nur Frauen", ueberwiegend: "Überwiegend Frauen", gemischt: "Etwa die Hälfte", wenige: "Eher wenige Frauen" }],
  q1: ["Unterrichtet wo", { gross: "Großstadt", mittel: "Mittelstadt", klein: "Kleinstadt", land: "Auf dem Land" }],
  q2: ["Unterrichtet wie", { studio_eigen: "Eigenes Studio", studios_vhs: "In Studios oder an der VHS", miete: "Selbstständig in gemieteten Räumen", neben: "Nebenberuflich" }],
  q3: ["Unterrichtet was", { hatha: "Hatha", vinyasa: "Vinyasa oder Flow", yin: "Yin oder Restorative", schwanger: "Schwangeren- oder Rückbildungsyoga", ruecken: "Rücken- oder Gesundheitsyoga", frauen: "Zyklus, Hormone oder Wechseljahre", andere: "Anderes" }],
  q4: ["Kursauslastung", { voll: "Fast immer voll", gut: "Meistens gut besucht", schwankt: "Schwankt stark", leer: "Oft zu leer" }],
  q5: ["Neue Teilnehmerinnen kommen über", { empfehlung: "Empfehlungen", google: "Google", instagram: "Instagram", flyer: "Flyer oder Aushänge", studio: "Studio oder VHS", unklar: "Weiß sie nicht genau" }],
  q6: ["Genug Teilnehmerinnen in 6 Monaten", { plan: "Fester Plan, weiß, was wirkt", versuch: "Probiert aus, ohne festen Plan", laeuft: "Tut nicht viel, Kurse füllen sich von selbst", nichts: "Tut nicht viel, weiß nicht, woher die nächsten kommen", sicher: "Ist sehr sicher", meist: "Ist eher sicher", unsicher: "Ist eher unsicher", zufall: "Überlässt es dem Zufall" }],
  q7: ["Eigenes Google-Profil", { ja: "Ja", nein: "Nein", unklar: "Weiß sie nicht" }],
  q8: ["Google-Bewertungen", { unter10: "Ja, unter 10", ueber10: "Ja, über 10", keine: "Noch keine", viele: "Ja, viele", paar: "Ein paar", unklar: "Weiß sie nicht genau" }],
  q11: ["Empfehlungen durch andere Anbieter", { regelmaessig: "Ja, regelmäßig", abundzu: "Kommt vor", selten: "Eher selten", nein: "Gar nicht" }],
};
const SAEULEN = { gefunden: "Gefunden werden", vertrauen: "Vertrauen beweisen", erwaehnt: "Erwähnt werden", spezial: "Spezialisierung" };
const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : k);

export const QUIZ_FEHLT = "Zu dieser E-Mail und Telefonnummer gibt es kein Ergebnis aus dem Sichtbarkeits-Check. Vielleicht hat sie im Test eine andere Adresse angegeben.";

export const isCheckLead = (f) => /^version: sc-/m.test(f?.quiz_profil || "");

export function quizText(f) {
  if (!isCheckLead(f)) return "";
  const out = [];
  const m = String(f.quiz_punkte || "").match(/^(\d+) \| schwaechste=(\w*) \| (.*)$/);
  if (m) {
    out.push(`Score: ${m[1]} von 100`);
    out.push(m[3].split(" ").map((s) => s.replace(/^([a-z]+)(\d+)$/, (_, k, n) => `${own(SAEULEN, k)} ${n}/25`)).join(" · "));
    if (m[2]) out.push(`Schwächste Säule: ${own(SAEULEN, m[2])}`);
    out.push("");
  }
  const antworten = Object.fromEntries(String(f.quiz_antworten || "").split("\n").map((l) => l.match(/^(q\d+): (.+)$/)).filter(Boolean).map((x) => [x[1], x[2]]));
  for (const [id, [frage, optionen]] of Object.entries(FRAGEN)) {
    if (antworten[id]) out.push(`${frage}: ${antworten[id].split(",").map((k) => own(optionen, k)).join(", ")}`);
  }
  return out.join("\n").trim();
}
