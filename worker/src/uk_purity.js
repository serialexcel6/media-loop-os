/**
 * MediaLoop OS — Brand-Agnostic Language Purity Guard (Worker JS, 100% English)
 * Injects English literary-purity instructions plus private brand rules synced from Drive (`01-BRAND/Language Rules`).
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
    s.includes("ukrainian")
  );
}

export function ukrainianPurityRule(lang, brandRules = []) {
  const rules = Array.isArray(brandRules)
    ? brandRules.filter((r) => r && typeof r === "object" && r.wrong && r.right)
    : [];
  const isUk = isUkrainianLang(lang);
  if (!isUk && rules.length === 0) return "";

  const lines = [
    "LANGUAGE LITERARY PURITY & STYLE GUARD (MANDATORY — ZERO TOLERANCE):",
  ];
  if (isUk) {
    lines.push(
      "- Write EXCLUSIVELY in modern literary Ukrainian (2019 standard orthography), natural live cadence, consistent direct 2nd-person singular address (gender-neutral; never mix informal and formal address).",
      "- STRICTLY FORBID Russianisms, surzhyk, syntactic calques, and bureaucratic active participles."
    );
  } else {
    lines.push(
      `- Write EXCLUSIVELY in clean, natural, idiomatic ${String(lang || "target language")} with consistent tone and zero calques.`
    );
  }
  if (rules.length > 0) {
    lines.push("- MANDATORY BRAND REPLACEMENTS (NEVER use the left-hand phrase; replace with the right-hand phrase):");
    for (const r of rules.slice(0, 45)) {
      lines.push(`  * ${r.wrong} -> ${r.right}`);
    }
  }
  return lines.join("\n");
}
