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

const FEHLT_ANFANG = "Zu dieser E-Mail und Telefonnummer gibt es kein Ergebnis";
export const QUIZ_FEHLT = `${FEHLT_ANFANG} aus dem Sichtbarkeits-Check. Vielleicht hat sie im Test eine andere Adresse angegeben. Macht sie den Test noch, steht das Ergebnis danach hier.`;
export const istOffen = (t) => String(t || "").startsWith(FEHLT_ANFANG);

export const isCheckLead = (f) => /^version: sc-/m.test(f?.quiz_profil || "");

/* ---------- Briefing: Gesprächseinstieg für Sophia, steht über den Antworten ---------- */
const ORT = { gross: "Großstadt", mittel: "Mittelstadt", klein: "Kleinstadt", land: "auf dem Land" };
const RAUM = { studio_eigen: "eigenes Studio", studios_vhs: "in Studios oder an der VHS", miete: "gemietete Räume", neben: "nebenberuflich" };
const VOLL = { voll: "Kurse fast immer voll", gut: "Kurse meistens gut besucht", schwankt: "Kurse schwanken stark", leer: "Kurse oft zu leer" };
const ZIEL = { voll: "Du möchtest 2027 deine Kurse voll bekommen", verdienen: "Du möchtest 2027 mehr pro Stunde verdienen", leben: "Du möchtest 2027 entspannt von Yoga leben können", nische: "Du möchtest dir 2027 eine Spezialisierung aufbauen" };
const EINSTIEG = { voll: "Welcher Kurs macht dir gerade am meisten Sorgen?", verdienen: "Wo stehst du heute, und wo willst du hin?", leben: "Was fehlt dir heute noch dafür?", nische: "Was reizt dich daran am meisten?" };
const FRAUENKURS = { schwanger: "Schwangeren- oder Rückbildungsyoga", frauen: "Yoga zu Zyklus, Hormonen oder Wechseljahren" };
const gross = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const liste = (a, map) => (a || "").split(",").filter((k) => Object.hasOwn(map, k)).map((k) => map[k]);

/** Aufhänger und Einstiegsfrage: der erste Widerspruch in ihren Antworten gilt, sonst ihr Ziel. */
function aufhaenger(a) {
  const ziel = Object.hasOwn(ZIEL, a.q12 || "") ? ZIEL[a.q12] : "";
  const frage = (mitZiel, ohneZiel) => (ziel ? `${ziel}${mitZiel}` : ohneZiel);
  const format = ["mehrere", "eins", "ja"].includes(a.q10);
  if (["fast_nur", "ueberwiegend"].includes(a.q9) && ["nein", "geplant"].includes(a.q10)) {
    const wer = a.q9 === "fast_nur" ? "Fast nur Frauen" : "Überwiegend Frauen", schon = liste(a.q3, FRAUENKURS);
    const vor = ", und zu dir kommen vor allem Frauen. ", vorOhne = "Zu dir kommen vor allem Frauen. ";
    if (schon.length) {
      const q = `Du gibst auch schon ${schon.join(" und ")}. Was fehlt dir noch, um daraus deinen Schwerpunkt zu machen?`;
      return [`${wer} in den Kursen und sie gibt schon ${schon.join(" und ")}, sieht darin aber noch kein eigenes Format.`, frage(vor + q, vorOhne + q)];
    }
    const q = a.q10 === "geplant" ? "Was hat dich bisher davon abgehalten, etwas Eigenes für sie anzubieten?"
      : a.q13 === "ueberlege" ? "Du überlegst auch schon, dich zu spezialisieren. Was hält dich noch zurück?"
      : a.q13 === "ja" ? "Du hast auch schon erste Schritte Richtung Spezialisierung gemacht. Was hast du bisher ausprobiert?"
      : "Welche Themen bringen sie mit, zum Beispiel Zyklus, Schwangerschaft oder Wechseljahre?";
    return [`${wer} in den Kursen, aber ${a.q10 === "geplant" ? "noch kein eigenes Format für sie. Hat es vor." : "die Kurse sind für alle."}${a.q10 === "nein" && a.q13 === "ueberlege" ? " Überlegt, sich zu spezialisieren." : ""}`, frage(vor + q, vorOhne + q)];
  }
  if (a.q12 === "voll" && ["versuch", "nichts", "unsicher"].includes(a.q6)) {
    const wie = { versuch: "probiert ohne festen Plan aus", nichts: "weiß nicht, woher die nächsten Teilnehmerinnen kommen", unsicher: "ist unsicher, ob in 6 Monaten genug Teilnehmerinnen da sind" }[a.q6];
    return [`Will volle Kurse, ${wie}.`, `${ziel}. Woher kommen deine Teilnehmerinnen im Moment, und worauf davon kannst du dich verlassen?`];
  }
  if (a.q12 === "verdienen" && ["voll", "gut"].includes(a.q4)) return ["Kurse sind gut besucht, trotzdem bleibt ihr zu wenig pro Stunde. Es fehlen also nicht Teilnehmerinnen, sondern ein höherer Preis oder ein besonderes Angebot.", `${ziel}, und deine Kurse sind schon gut besucht. Was müsste sich ändern, damit eine Stunde mehr bringt?`];
  if (a.q13 === "ueberlege" && !format) return ["Überlegt, sich zu spezialisieren, hat aber noch nicht angefangen.", a.q12 === "nische" ? `${ziel} und überlegst noch. Was hält dich zurück?` : frage(", und du überlegst gerade, dich zu spezialisieren. Was hält dich noch zurück?", "Du überlegst gerade, dich zu spezialisieren. Was hält dich noch zurück?")];
  if (!ziel) return null;
  const kurse = liste(a.q3, FRAUENKURS);
  const stand = kurse.length ? `Gibt schon ${kurse.join(" und ")}. Darauf aufbauen.` : format ? "Hat schon ein eigenes Format. Darauf aufbauen." : ["leer", "schwankt"].includes(a.q4) ? `${VOLL[a.q4]}.` : "Ihr Ziel für 2027.";
  return [stand, `${ziel}. ${EINSTIEG[a.q12]}`];
}

/** Kleines Geschenk im Gespräch: ein Schritt zur schwächsten Säule. */
function tipp(schwach, a) {
  if (schwach === "gefunden") return { nein: "Google-Profil anlegen, sie hat noch keins.", unklar: "Nachsehen, ob es ein Google-Profil gibt, sie weiß es nicht." }[a.q7] || "Google-Profil vervollständigen: Kurszeiten, Fotos, Kategorie Yoga.";
  if (schwach === "vertrauen") return `Fünf Teilnehmerinnen persönlich um eine Google-Bewertung bitten${{ keine: ", sie hat noch keine", unklar: ", sie weiß nicht, ob sie welche hat" }[a.q8] || ""}.`;
  if (schwach === "erwaehnt") return "Eine Praxis in der Nähe ansprechen, etwa Hebamme, Physiotherapie oder Frauenärztin.";
  return "";
}

function briefing(a, schwach, { thema, frage } = {}) {
  const ort = liste(a.q1, ORT), raum = liste(a.q2, RAUM), stil = liste(a.q3, FRAGEN.q3[1]);
  const wer = [gross([...raum, ...ort].join(", ")), stil.join(", "), Object.hasOwn(VOLL, a.q4 || "") ? VOLL[a.q4] : ""].filter(Boolean).join(". ");
  const h = aufhaenger(a), t = tipp(schwach, a), kurz = (s) => String(s || "").replace(/\s+/g, " ").trim();
  return [
    wer && `Wer: ${wer}.`,
    a.q12 && `Ziel 2027: ${own(FRAGEN.q12[1], a.q12)}`,
    h && `Aufhänger: ${h[0]}`,
    h && `Einstieg: „${h[1]}“`,
    t && `Tipp zum Mitgeben: ${t}`,
    kurz(thema) && `Wunschthema: ${kurz(thema)}`,
    kurz(frage) && `Ihre Frage vorab: ${kurz(frage)}`,
  ].filter(Boolean);
}

/** Text fuer Calls.quiz_ergebnis: oben das Briefing, darunter alle Antworten. `buchung` = { thema, frage } aus dem Terminformular. */
export function quizText(f, buchung) {
  if (!isCheckLead(f)) return "";
  const out = [];
  const m = String(f.quiz_punkte || "").match(/^(\d+) \| schwaechste=(\w*) \| (.*)$/);
  const antworten = Object.fromEntries(String(f.quiz_antworten || "").split("\n").map((l) => l.match(/^(q\d+): (.+)$/)).filter(Boolean).map((x) => [x[1], x[2]]));
  if (Object.keys(antworten).length) out.push("BRIEFING", ...briefing(antworten, m?.[2], buchung), "", "ALLE ANTWORTEN");
  for (const [id, [frage, optionen]] of Object.entries(FRAGEN)) {
    if (antworten[id]) out.push(`${frage}: ${antworten[id].split(",").map((k) => own(optionen, k)).join(", ")}`);
  }
  if (m) {
    out.push("", `Score: ${m[1]} von 100`);
    out.push(m[3].split(" ").map((s) => s.replace(/^([a-z]+)(\d+)$/, (_, k, n) => `${own(SAEULEN, k)} ${n}/25`)).join(" · "));
    if (m[2]) out.push(`Schwächste Säule: ${own(SAEULEN, m[2])}`);
  }
  return out.join("\n").trim();
}
