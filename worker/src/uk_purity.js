/**
 * MediaLoop OS — Brand-Agnostic Ukrainian Literary Purity Guard (Worker JS)
 * Activated strictly when the active brand's language is Ukrainian (uk / Ukrainian).
 */

export function isUkrainianLang(lang) {
  const s = String(lang || "").trim().toLowerCase();
  if (!s) return false;
  return (
    s === "uk" ||
    s === "ua" ||
    s === "ukr" ||
    s === "uk-ua" ||
    s === "ukrainian" ||
    s.includes("ukrainian") ||
    s.startsWith("українськ")
  );
}

export function ukrainianPurityRule(lang) {
  if (!isUkrainianLang(lang)) return "";
  return [
    "UKRAINIAN LITERARY PURITY & ANTI-RUSSISM GUARD (MANDATORY — ZERO TOLERANCE):",
    "- Write EXCLUSIVELY in modern literary Ukrainian (правопис 2019), natural live cadence, consistent direct «ти» (present/imperative/infinitive, 100% gender-neutral; NEVER jump between «ти» and «ви»).",
    "- STRICTLY FORBID Russianisms, surzhyk, Russian calques, and active participles (-учий/-ючий).",
    "- NEVER use -> ALWAYS replace with:",
    "  * «тупик / тупиковий» -> «глухий кут / безвихідь / безвихідний»",
    "  * «самообман» -> «самоомана» | «точка окупності» -> «точка беззбитковості»",
    "  * «самовладдя» (самоконтроль) -> «самовладання» | «навик» -> «навичка» | «без єдиного» -> «без жодного»",
    "  * «приймати участь / рішення» -> «брати участь / ухвалювати рішення»",
    "  * «на протязі» (час) -> «протягом / упродовж» | «слідуючий» -> «наступний»",
    "  * «являється» -> «є / становить» | «співпадати» -> «збігатися» | «даний» -> «цей»",
    "  * «виключення» (exception) -> «виняток» | «вірне рішення» -> «правильне рішення»",
    "  * «по причині» -> «через» | «по крайній мірі» -> «принаймні» | «в кінці кінців» -> «зрештою»",
    "  * «не дивлячись на» (попри) -> «попри / незважаючи на» | «так як» -> «оскільки / бо»",
    "  * «самий кращий / головний» -> «найкращий / найголовніший» | «на даний момент» -> «наразі / нині»",
    "  * «задавати питання» -> «ставити запитання» | «робити вигляд» -> «удавати» | «приводити до» -> «призводити до»",
    "  * «оточуючий / існуючий / бувший» -> «люди навколо / наявний / колишній» | «відношення» -> «ставлення»",
    "  * «попередити біль / конфлікт / проблему» -> «запобігти / уникнути»",
  ].join("\n");
}
