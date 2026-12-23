"""Brand-agnostic Ukrainian literary purity & anti-Russism/anti-calque guard.

Activated strictly when a brand's configured language is Ukrainian (uk / Ukrainian).
Provides:
1. `ukrainian_purity_prompt_block(lang)` — dense editorial rulebook for LLM prompts.
2. `audit_ukrainian_text(text)` — high-precision regex detector for Russisms & calques.
3. `audit_script_ukrainian(script, lang)` — audits all user-facing fields of a script dict.
"""

from __future__ import annotations

import re
from typing import Any


def is_ukrainian_lang(lang: str | None) -> bool:
    s = str(lang or "").strip().lower()
    if not s:
        return False
    return (
        s in ("uk", "ua", "ukr", "uk-ua", "ukrainian")
        or "ukrainian" in s
        or s.startswith("українськ")
    )


# High-precision (pattern, suggestion, note) rules for common Russisms & Russian calques.
# Patterns use Cyrillic-safe boundaries so legitimate Ukrainian words are never flagged.
_B_START = r"(?<![а-яіїєґА-ЯІЇЄҐ’'])"
_B_END = r"(?![а-яіїєґА-ЯІЇЄҐ’'])"

UK_RUSSISM_RULES: list[tuple[re.Pattern[str], str, str]] = [
    (
        re.compile(rf"{_B_START}тупик(?:а|у|ом|ові|и|ів|ах|овий|ова|ове|ового|ової|овому|овим|ових)?{_B_END}", re.I),
        "глухий кут / безвихідь / безвихідний",
        "русизм «тупик»",
    ),
    (
        re.compile(rf"{_B_START}самообман(?:у|ом|і|ові|и)?{_B_END}", re.I),
        "самоомана / самоомани",
        "калька «самообман»",
    ),
    (
        re.compile(rf"{_B_START}точк(?:а|у|и|ою|і)\s+окупност(?:і|и){_B_END}", re.I),
        "точка беззбитковості / ілюзія окупності",
        "калька «точка окупності»",
    ),
    (
        re.compile(rf"{_B_START}самовладд(?:я|ям|ю|і){_B_END}", re.I),
        "самовладання / самоконтроль",
        "плутанина значень «самовладдя» (самодержавство) замість «самовладання»",
    ),
    (
        re.compile(rf"{_B_START}навик(?:у|ом|ові|и|ів|ах)?{_B_END}", re.I),
        "навичка / навички",
        "суржик «навик» замість «навичка»",
    ),
    (
        re.compile(rf"{_B_START}без\s+єдиного{_B_END}", re.I),
        "без жодного",
        "калька «без єдиного» замість «без жодного»",
    ),
    (
        re.compile(rf"{_B_START}прийм(?:ати|ає|ають|аємо|аєте|ав|ала|али)\s+участ[ьі]{_B_END}", re.I),
        "брати участь",
        "калька «приймати участь»",
    ),
    (
        re.compile(rf"{_B_START}прийм(?:ати|ає|ають|аємо|аєте|ав|ала|али)\s+рішенн[яю]{_B_END}", re.I),
        "ухвалювати рішення",
        "калька «приймати рішення»",
    ),
    (
        re.compile(rf"{_B_START}на\s+протязі{_B_END}", re.I),
        "протягом / упродовж",
        "калька «на протязі» (у значенні часу)",
    ),
    (
        re.compile(rf"{_B_START}слідуюч(?:ий|а|е|і|ого|ої|ому|им|их){_B_END}", re.I),
        "наступний / такий",
        "русизм «слідуючий»",
    ),
    (
        re.compile(rf"{_B_START}являєт(?:ься|ся)|являют(?:ься|ся){_B_END}", re.I),
        "є / становить / виявляється",
        "калька «являється»",
    ),
    (
        re.compile(rf"{_B_START}співпад(?:ати|ає|ають|ало|али|е|уть|іння|інь){_B_END}", re.I),
        "збігатися / збігається / збіг",
        "калька «співпадати»",
    ),
    (
        re.compile(rf"{_B_START}по\s+причині{_B_END}", re.I),
        "через / з огляду на",
        "калька «по причині»",
    ),
    (
        re.compile(rf"{_B_START}по\s+крайній\s+мірі{_B_END}", re.I),
        "принаймні / щонайменше",
        "калька «по крайній мірі»",
    ),
    (
        re.compile(rf"{_B_START}в\s+кінці\s+кінців|у\s+кінці\s+кінців{_B_END}", re.I),
        "зрештою / врешті-решт",
        "калька «в кінці кінців»",
    ),
    (
        re.compile(rf"{_B_START}не\s+дивлячись\s+на\s+(?:те|це|всі|усі|свої|його|її|їх|ваші|наші|страх|біль|втому|ризик|обставини){_B_END}", re.I),
        "попри / незважаючи на",
        "калька «не дивлячись на»",
    ),
    (
        re.compile(rf"{_B_START}сам(?:ий|а|е|і|ого|ої|ому|им|их)\s+(?:кращ|ліпш|гірш|головн|важлив|сильн|слабк|прост|складн|більш|менш|перш|останн|небезпечн|цікав)[а-яіїєґ]*{_B_END}", re.I),
        "найкращий / найголовніший / найважливіший (синтетичний найвищий ступінь)",
        "калька «самий + прикметник»",
    ),
    (
        re.compile(rf"{_B_START}більш\s+(?:кращ|гірш|сильніш|слабш|простіш|складніш|важливіш|точніш|глибш|швидш)[а-яіїєґ]*{_B_END}", re.I),
        "проста форма вищого ступеня (краще / сильніше / глибше)",
        "подвійний ступінь порівняння (калька)",
    ),
    (
        re.compile(rf"{_B_START}на\s+даний\s+момент|на\s+сьогоднішній\s+день{_B_END}", re.I),
        "наразі / нині / сьогодні",
        "канцеляризм-калька",
    ),
    (
        re.compile(rf"{_B_START}так\s+як{_B_END}", re.I),
        "оскільки / бо / тому що",
        "калька «так як» у значенні причини",
    ),
    (
        re.compile(rf"{_B_START}заключаєт(?:ься|ся)\s+[ву]{_B_END}", re.I),
        "полягає в",
        "калька «заключається в»",
    ),
    (
        re.compile(rf"{_B_START}зада(?:вати|ти|є|ють|ємо|єте|в|ла|ли)\s+питанн[яю]{_B_END}", re.I),
        "ставити запитання",
        "калька «задавати питання»",
    ),
    (
        re.compile(rf"{_B_START}міроприємств(?:о|а|і|ом|ами|ах)?{_B_END}", re.I),
        "захід / подія",
        "русизм «міроприємство»",
    ),
    (
        re.compile(rf"{_B_START}получ(?:ати|ає|ають|ити|ив|ила|или|ається|иться){_B_END}", re.I),
        "отримувати / діставати / виходить",
        "суржик «получати»",
    ),
    (
        re.compile(rf"{_B_START}попад(?:ати|ає|ають|атися|ається|аються|еш|ете){_B_END}", re.I),
        "потрапляти / траплятися",
        "русизм «попадати»",
    ),
    (
        re.compile(rf"{_B_START}іменно{_B_END}", re.I),
        "саме",
        "суржик «іменно»",
    ),
    (
        re.compile(rf"{_B_START}бувш(?:ий|а|е|і|ого|ої|ому|им|их){_B_END}", re.I),
        "колишній / колишні",
        "русизм «бувший»",
    ),
    (
        re.compile(rf"{_B_START}оточуюч(?:ий|а|е|і|ого|ої|ому|им|их){_B_END}", re.I),
        "навколишній / люди навколо / оточення",
        "калька активного дієприкметника «оточуючий»",
    ),
    (
        re.compile(rf"{_B_START}існуюч(?:ий|а|е|і|ого|ої|ому|им|их){_B_END}", re.I),
        "наявний / теперішній / чинний",
        "калька активного дієприкметника «існуючий»",
    ),
    (
        re.compile(rf"{_B_START}роб(?:ити|ить|лять|имо|ите|ив|ила|или)\s+вигляд{_B_END}", re.I),
        "удавати / вдавати",
        "калька «робити вигляд»",
    ),
    (
        re.compile(rf"{_B_START}на\s+рахунок\s+(?:того|цього|нього|неї|них|вас|нас|роботи|стосунків|вибору|грошей|часу){_B_END}", re.I),
        "щодо / стосовно",
        "калька «на рахунок»",
    ),
    (
        re.compile(rf"{_B_START}привод(?:ити|ить|ять|имо|ите)\s+до\s+(?:вигорання|стресу|тривоги|втрат|помилок|конфлікт|руйнуван|залежност|виснажен|проблем|криз|ізоляц){_B_END}", re.I),
        "призводити до",
        "калька «приводити до» (замість «призводити до»)",
    ),
    (
        re.compile(rf"{_B_START}виключенн(?:я|ям|ю|і|ях)\s+(?:з\s+правил|із\s+правил){_B_END}", re.I),
        "виняток із правил",
        "калька «виключення з правил»",
    ),
    (
        re.compile(rf"{_B_START}як\s+виключення{_B_END}", re.I),
        "як виняток",
        "калька «як виключення»",
    ),
    (
        re.compile(rf"{_B_START}вірн(?:е|ий|а|і)\s+(?:рішення|вибір|відповідь|крок|шлях){_B_END}", re.I),
        "правильне рішення / правильний вибір / правильна відповідь",
        "калька «вірне рішення» (правильно: правильне)",
    ),
    (
        re.compile(rf"{_B_START}у\s+любій\s+|в\s+любій\s+|в\s+любому\s+випадку|у\s+любому\s+випадку{_B_END}", re.I),
        "у будь-якій / у будь-якому разі",
        "суржик «любий» у значенні «будь-який»",
    ),
    (
        re.compile(rf"{_B_START}обстановк(?:а|у|и|ою|і){_B_END}", re.I),
        "атмосфера / ситуація / обставини",
        "русизм «обстановка»",
    ),
    (
        re.compile(rf"{_B_START}поперед(?:ити|жати|жає|иш|ите)\s+(?:можлив(?:ий|у|і|ого)\s+)?(?:біль|болю|конфлікт|проблем|наслідк|ризик|вигоран|криз|помилк|втрат|удар|розрив|сварк)[а-яіїєґ]*{_B_END}", re.I),
        "запобігти болю / уникнути болю / відвернути конфлікт",
        "калька «попередити біль/проблему» замість «запобігти / уникнути»",
    ),
]


def ukrainian_purity_prompt_block(lang: str | None) -> str:
    """Returns a strict Ukrainian literary-purity rulebook ONLY for Ukrainian-language brands."""
    if not is_ukrainian_lang(lang):
        return ""
    return (
        "\nUKRAINIAN LITERARY PURITY & ANTI-RUSSISM GUARD (MANDATORY — ZERO TOLERANCE):\n"
        "- Write EXCLUSIVELY in modern literary Ukrainian (сучасна літературна українська мова, правопис 2019), natural live cadence, consistent direct «ти» (2nd person singular in present/imperative/infinitive so it stays 100% gender-neutral with ZERO gendered past-tense endings; NEVER mix «ти» and «ви» in the same piece!).\n"
        "- STRICTLY FORBID Russianisms, surzhyk, Russian syntactic calques, and active participles on -учий/-ючий/-ачий/-ячий.\n"
        "- MANDATORY REPLACEMENTS (NEVER use the left-hand word/phrase):\n"
        "  * «тупик / тупиковий» -> «глухий кут / безвихідь / безвихідний»\n"
        "  * «самообман» -> «самоомана»\n"
        "  * «точка окупності» -> «точка беззбитковості» (or «ілюзія окупності»)\n"
        "  * «самовладдя» (for self-control) -> «самовладання» | «навик» -> «навичка» | «без єдиного» -> «без жодного»\n"
        "  * «приймати участь / приймати рішення» -> «брати участь / ухвалювати рішення»\n"
        "  * «на протязі» (time) -> «протягом / упродовж»\n"
        "  * «слідуючий» -> «наступний» | «являється» -> «є / становить» | «співпадати» -> «збігатися»\n"
        "  * «даний» (as 'this') -> «цей» | «виключення» (exception) -> «виняток» | «вірне рішення» -> «правильне рішення»\n"
        "  * «по причині» -> «через» | «по крайній мірі» -> «принаймні» | «в кінці кінців» -> «зрештою»\n"
        "  * «не дивлячись на» (despite) -> «попри / незважаючи на» | «так як» -> «оскільки / бо»\n"
        "  * «самий кращий / головний» -> «найкращий / найголовніший» | «на даний момент / на сьогоднішній день» -> «наразі / нині»\n"
        "  * «задавати питання» -> «ставити запитання» | «робити вигляд» -> «удавати» | «приводити до» (cause) -> «призводити до»\n"
        "  * «оточуючий / існуючий / бувший» -> «навколишній (люди навколо) / наявний / колишній»\n"
        "  * «відношення до когось» -> «ставлення до когось» | «рахувати, що» (think) -> «вважати, що» | «обстановка» -> «атмосфера / обставини»\n"
        "  * «попередити біль / конфлікт / проблему» -> «запобігти болю / уникнути конфлікту» (NEVER use «попередити» to mean prevent!)\n"
        "- Before returning JSON, perform a dedicated final Ukrainian editorial proofread of every title, hook, slide, narration, and caption.\n"
    )


def audit_ukrainian_text(text: str) -> list[dict[str, str]]:
    """Scans Ukrainian text for known Russisms and Russian calques."""
    if not text or not isinstance(text, str):
        return []
    findings: list[dict[str, str]] = []
    seen: set[str] = set()
    for pattern, suggestion, note in UK_RUSSISM_RULES:
        for match in pattern.finditer(text):
            found = match.group(0).strip()
            key = f"{found.lower()}|{suggestion}"
            if key in seen:
                continue
            seen.add(key)
            findings.append({
                "found": found,
                "suggestion": suggestion,
                "note": note,
            })
    return findings


def audit_script_ukrainian(script: dict[str, Any] | None, lang: str | None) -> list[dict[str, str]]:
    """Audits all user-facing Ukrainian text fields in a generated script/carousel dict."""
    if not isinstance(script, dict) or not is_ukrainian_lang(lang):
        return []

    fields: list[tuple[str, str]] = []
    for k in (
        "title",
        "hook",
        "t1_closing",
        "telegram_caption",
        "tiktok_seo_caption",
        "caption",
        "youtube_title",
        "youtube_description",
        "pitch_summary",
        "viewer_value",
    ):
        val = script.get(k)
        if isinstance(val, str) and val.strip():
            fields.append((k, val))

    for idx, kp in enumerate(script.get("key_points") or [], start=1):
        if isinstance(kp, str) and kp.strip():
            fields.append((f"key_points[{idx}]", kp))

    for idx, beat in enumerate(script.get("beats") or [], start=1):
        if not isinstance(beat, dict):
            continue
        for bk in ("narration", "on_screen_text"):
            val = beat.get(bk)
            if isinstance(val, str) and val.strip():
                fields.append((f"beats[{idx}].{bk}", val))

    for list_key in ("carousel_slides", "slides"):
        for idx, sl in enumerate(script.get(list_key) or [], start=1):
            if not isinstance(sl, dict):
                continue
            for sk in ("headline", "title", "body", "text", "subtext", "cta"):
                val = sl.get(sk)
                if isinstance(val, str) and val.strip():
                    fields.append((f"{list_key}[{idx}].{sk}", val))

    all_findings: list[dict[str, str]] = []
    seen_global: set[str] = set()
    for field_name, text in fields:
        for item in audit_ukrainian_text(text):
            gkey = f"{field_name}|{item['found'].lower()}"
            if gkey in seen_global:
                continue
            seen_global.add(gkey)
            all_findings.append({
                "field": field_name,
                "found": item["found"],
                "suggestion": item["suggestion"],
                "note": item["note"],
            })
    return all_findings
