import { t, fmtNum } from "./i18n.js";
import { escapeHtml } from "./telegram.js";
import { PLATFORMS, FORMAT_LABELS } from "./calendar/base.js";

export function buildAnalyticsKeyboard(activeTab = "overview", lang = "en") {
  const tabBtn = (key, label) => ({
    text: activeTab === key ? `• ${label} •` : label,
    callback_data: `analytics_tab:${key}`,
  });
  return {
    inline_keyboard: [
      [
        tabBtn("overview", t(lang, "an_tab_overview")),
        tabBtn("youtube", "📺 YT"),
        tabBtn("tiktok", "🎵 TT"),
      ],
      [tabBtn("results", t(lang, "results_tab")), tabBtn("quality", t(lang, "an_quality"))],
      ...(["quality","tiktok"].includes(activeTab) ? [[{ text:t(lang,"tts_title"), callback_data:"tts:list0" }]] : []),
      [
        tabBtn("instagram", "📸 IG"),
        tabBtn("telegram", "💬 TG"),
        tabBtn("x", "𝕏 X"),
        tabBtn("threads", "🧵 TH"),
      ],
      [
        { text: t(lang, "an_btn_sync"), callback_data: "analytics_sync:all" },
        { text: t(lang, "an_btn_council"), callback_data: "council_hub:open" },
      ],
      [
        { text: t(lang, "an_btn_comp"), callback_data: "comp_open:dashboard" },
        { text: t(lang, "an_btn_breakouts"), callback_data: "comp_breakouts:run" },
      ],
    ],
  };
}

// Lifetime counters grow with age. Keep younger and older posts separate
// and exclude the highlighted post from its comparison baseline.
export async function resultsReport(env, brand, lang) {
  const heading = "<b>" + t(lang, "results_tab") + "</b>";
  let rows;
  try {
    const response = await env.DB.prepare(`
      SELECT a.platform, l.format, a.views, substr(a.title,1,100) AS title,
        CASE WHEN datetime(a.published_at)>datetime('now','-7 days') THEN '2–6' ELSE '7–29' END AS age
      FROM analytics_videos a JOIN analytics_slot_links l ON l.analytics_id=a.id
      WHERE a.brand_slug=? AND a.platform IN ('youtube','instagram','threads','telegram','tiktok')
        AND coalesce(l.source,'')!='yt_l1_crosspost'
        AND typeof(a.views) IN ('integer','real') AND a.views>=0
        AND datetime(a.published_at)>datetime('now','-30 days')
        AND datetime(a.published_at)<=datetime('now','-2 days')
      ORDER BY a.views DESC, a.id DESC`).bind(brand).all();
    if (!Array.isArray(response.results)) throw new Error("missing results");
    rows = response.results;
  } catch {
    return heading + "\n" + t(lang, "cal_links_unavailable");
  }

  const groups = new Map();
  for (const row of rows) {
    if (!PLATFORMS[row.platform].formats.includes(row.format)) continue;
    if (row.format === "stories" || (row.platform === "youtube" && row.format === "post")) continue;
    const key = [row.platform, row.format, row.age].join("/");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const cards = [];
  const small = [];
  for (const group of groups.values()) {
    const [best, ...others] = group;
    const label = PLATFORMS[best.platform].short + " · " + FORMAT_LABELS[best.format] + " · " + best.age;
    if (others.length < 3) {
      small.push(label + " (" + group.length + "/4)");
      continue;
    }
    const mid = Math.floor(others.length / 2);
    const median = (others[mid].views + others[Math.floor((others.length - 1) / 2)].views) / 2;
    const title = Array.from((best.title || "").replace(/\s+/g, " ").trim());
    const card = ["<b>" + label + "</b> · " + group.length,
      t(lang, "results_stats", { top: fmtNum(lang, best.views), median: fmtNum(lang, median) })];
    if (title.length && median > 0 && best.views >= median * 1.5 && best.views > others[0].views) {
      const sample = title.slice(0, 60).join("") + (title.length > 60 ? "…" : "");
      card.push(t(lang, "results_try", { title: escapeHtml(sample) }));
    }
    cards.push(card.join("\n"));
  }
  const blocks = [heading, t(lang, "results_help")];
  if (!groups.size) blocks.push(t(lang, "results_empty"));
  if (small.length) blocks.push(t(lang, "results_small") + "\n" + small.join("\n"));
  for (const card of cards) {
    if (blocks.join("\n\n").length + card.length > 3900) {
      blocks.push("…");
      break;
    }
    blocks.push(card);
  }
  return blocks.join("\n\n");
}
