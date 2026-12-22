/**
 * MediaLoop OS — Tavily Web Search Helper ($0 Free Tier: 1,000 basic searches/month)
 * Keeps live web research working on Gemini API Free Tier without requiring Google Cloud Billing.
 * Secret: `env.TAVILY_API_KEY` (stored strictly in Cloudflare Worker Secrets).
 */

export async function tavilySearch(env, query, opts = {}) {
  const apiKey = String(env?.TAVILY_API_KEY || "").trim();
  if (!apiKey) {
    return { ok: false, results: [], error: "TAVILY_API_KEY is not configured" };
  }
  const cleanQuery = String(query || "").replace(/\s+/g, " ").trim().slice(0, 380);
  if (!cleanQuery) {
    return { ok: false, results: [], error: "empty query" };
  }

  const maxResults = Math.max(1, Math.min(10, Number(opts.maxResults) || 6));
  const days = Math.max(1, Math.min(365, Number(opts.days) || 30));
  const payload = {
    query: cleanQuery,
    search_depth: "basic",
    max_results: maxResults,
    topic: "general",
    days,
    include_answer: false,
    ...(opts.includeImages ? { include_images: true } : {}),
  };
  if (Array.isArray(opts.includeDomains) && opts.includeDomains.length) {
    payload.include_domains = opts.includeDomains;
  }
  if (Array.isArray(opts.excludeDomains) && opts.excludeDomains.length) {
    payload.exclude_domains = opts.excludeDomains;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(opts.timeoutMs) || 9500);

  try {
    const resp = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      signal: controller.signal,
      body: JSON.stringify(payload),
    });
    clearTimeout(timer);
    if (!resp.ok) {
      return { ok: false, results: [], error: `Tavily HTTP ${resp.status}` };
    }
    const data = await resp.json().catch(() => ({}));
    const raw = Array.isArray(data?.results) ? data.results : [];
    const results = raw
      .map((r) => ({
        title: String(r?.title || "").replace(/\s+/g, " ").trim().slice(0, 180),
        url: String(r?.url || "").trim(),
        content: String(r?.content || "").replace(/\s+/g, " ").trim().slice(0, 360),
      }))
      .filter((r) => /^https?:\/\//i.test(r.url) && r.title);
    const rawImages = Array.isArray(data?.images) ? data.images : [];
    const images = rawImages
      .map((item) => (typeof item === "string" ? item : String(item?.url || "")).trim())
      .filter((u) => /^https?:\/\//i.test(u));
    return {
      ok: results.length > 0 || images.length > 0,
      results,
      images,
      error: results.length || images.length ? "" : "Tavily returned 0 results",
    };
  } catch (e) {
    clearTimeout(timer);
    return { ok: false, results: [], error: `Tavily: ${String(e?.message || "timeout").slice(0, 60)}` };
  }
}
