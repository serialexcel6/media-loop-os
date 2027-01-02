// Keep the same policy at both delivery boundaries (core/captions.py).
const token = /https?:\/\/[^\s<>]+|(?<![\p{L}\p{N}_&/])#([\p{L}\p{N}_]+)/giu;
const noise = /^(?:(?:yt|youtube)?shorts?(?:video|feed|viral|ua)?|(?:ig|insta|instagram)?reels?(?:instagram|video)?|shortsyoutube|reelsig|reelsua|tiktok(?:viral|video|ua|ukraine)?|youtube|instagram|facebook|threads|twitter|reelsviral|tiktoktrend|viralreels|fyp(?:age)?|foryou(?:page)?|viral(?:video)?|explore(?:page)?|trending|trend|tag\d+|\u0448\u043e\u0440\u0442\u0441|\u0440\u0456\u043b\u0441|\u0440\u0438\u043b\u0441)$/iu;
const compact = s => s.toLowerCase().replaceAll("_","");
export function caption(platform, format, body, script={}) {
  const limit = ["story", "stories"].includes(format) ? 0 : ({instagram:4,tiktok:5,youtube:3})[platform] || 0;
  const max = platform==="youtube" && format!=="description" ? 0 : limit;
  const tags = new Map();
  function add(tag) {
    const key=compact(tag);
    if (!key || noise.test(key) || !/\p{L}/u.test(tag) || tag.length>50 || tags.has(key)) return;
    tags.set(key,"#"+tag);
  }
  const text=String(body||"").normalize("NFC").replace(token,(all,tag,i,source)=>{
    if (!tag || /^\d+$/.test(tag)) return all;
    if (noise.test(compact(tag))) return "";
    // Keep words that carry meaning inside a sentence.
    if (source.slice(i+all.length).replace(/#[\p{L}\p{N}_]+/gu,"").trim()) return tag;
    add(tag);
    return "";
  }).replace(/[ \t]+/g," ").replace(/ +(?=[\n.,!?])/g,"").trim();
  if (!text || !max) return text;
  const own=script?.[platform+"_hashtags"];
  // Older scripts copied the TikTok list to the shared hashtags field.
  const shared = script?.hashtags;
  const copied = platform !== "tiktok" && JSON.stringify(shared) === JSON.stringify(script?.tiktok_hashtags);
  const raw = own ?? (copied ? [] : shared) ?? [];
  const inline=tags.size===1 && !String(body).trim().includes("\n");
  if (!tags.size) for (const item of Array.isArray(raw)?raw:[raw]) {
    if (typeof item!=="string" || (/\s/.test(item.trim()) && !item.includes("#"))) continue;
    for (const part of item.normalize("NFC").split(/[\s,]+/)) {
      if (/^#?[\p{L}\p{N}_]+$/u.test(part)) add(part.replace(/^#/,""));
    }
  }
  const words=compact(text).replace(/[^\p{L}\p{N}]/gu,"");
  const rank = key => words.includes(key) ? key.length : 0;
  const tail=[...tags.keys()].sort((a,b)=>rank(b)-rank(a)).slice(0,max).map(k=>tags.get(k));
  return tail.length ? text+(inline?" ":"\n\n")+tail.join(" ") : text;
}
