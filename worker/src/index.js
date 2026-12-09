// Fetches the current public Snapchat stories of a fixed set of accounts and
// returns them as JSON for the story player page.

const ACCOUNTS = ["trendnews24", "saudi.panther"];
const UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const ALLOWED_ORIGINS = ["https://musalah.github.io"];
const CACHE_SECONDS = 60;
const MAX_AGE_MS = 2 * 24 * 3600 * 1000; // drop snaps older than two days

// The JSON object (or array) that starts at text[start], read by matching brackets outside strings.
function jsonAt(text, start) {
  let depth = 0, inStr = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (c === "\\") i++; else if (c === '"') inStr = false; }
    else if (c === '"') inStr = true;
    else if (c === "{" || c === "[") depth++;
    else if ((c === "}" || c === "]") && --depth === 0) return JSON.parse(text.slice(start, i + 1));
  }
  throw new Error("unterminated JSON");
}

// A snap id ends in two 8-character base64 timestamps (ms) and "AAAAAA"; the second is when it was posted.
function postedAt(id) {
  try {
    const bytes = atob(id.slice(-14, -6).replace(/-/g, "+").replace(/_/g, "/"));
    return Math.round([...bytes].reduce((n, ch) => n * 256 + ch.charCodeAt(0), 0) / 1000);
  } catch { return 0; }
}

// Since Dec 2026 the page is a Next.js app-router page: its data is streamed in self.__next_f.push chunks.
function fromFlight(html, username) {
  const chunks = [...html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)].map(m => JSON.parse(m[1])).join("");
  const p = chunks.indexOf('"publicProfile":');
  const profile = p < 0 ? {} : jsonAt(chunks, p + '"publicProfile":'.length);
  const st = chunks.indexOf('"playback":{"kind":"story"');
  const items = st < 0 ? [] : jsonAt(chunks, st + '"playback":'.length).sequence?.items ?? [];
  if (p < 0 && st < 0) throw new Error(`${username}: no story data in page`);
  return {
    profile,
    snaps: items.map(s => ({ v: s.kind === "video", ts: postedAt(s.id), id: s.id, m: s.src })),
  };
}

// Before Dec 2026: one __NEXT_DATA__ blob.
function fromNextData(json) {
  const pp = JSON.parse(json).props?.pageProps ?? {};
  return {
    profile: pp.userProfile?.publicProfileInfo ?? {},
    snaps: (pp.story?.snapList ?? []).map(s => ({
      v: s.snapMediaType === 1,
      ts: Number(s.timestampInSec?.value ?? s.timestampInSec) || 0,
      id: s.snapId?.value ?? s.snapUrls?.mediaUrl,
      m: s.snapUrls?.mediaUrl,
      ...(s.isSponsored ? { ad: 1 } : {}), // always null so far; OCR in scan-snaps.py does the real work
    })),
  };
}

async function fetchAccount(username) {
  const res = await fetch(`https://www.snapchat.com/@${username}`, {
    headers: { "User-Agent": UA, "Accept-Language": "ar,en;q=0.8" },
    cf: { cacheTtl: CACHE_SECONDS, cacheEverything: true },
  });
  if (!res.ok) throw new Error(`${username}: HTTP ${res.status}`);
  const html = await res.text();
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  const { profile, snaps } = m ? fromNextData(m[1]) : fromFlight(html, username);
  return {
    u: profile.username ?? username,
    t: profile.title ?? username,
    p: profile.profilePictureUrl ?? "",
    snaps: snaps
      .filter(s => s.m && (!s.ts || s.ts * 1000 > Date.now() - MAX_AGE_MS))
      .sort((a, b) => a.ts - b.ts), // oldest first, like Snapchat
  };
}

function corsHeaders(request) {
  const origin = request.headers.get("Origin") ?? "";
  const allowed = ALLOWED_ORIGINS.includes(origin) || /^https?:\/\/localhost(:\d+)?$/.test(origin);
  return allowed ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : { Vary: "Origin" };
}

export default {
  async fetch(request) {
    const cors = corsHeaders(request);
    if (request.method === "OPTIONS") return new Response(null, { headers: { ...cors, "Access-Control-Allow-Methods": "GET" } });
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: cors });

    const results = await Promise.allSettled(ACCOUNTS.map(fetchAccount));
    const accounts = results.filter(r => r.status === "fulfilled").map(r => r.value);
    const errors = results.filter(r => r.status === "rejected").map(r => String(r.reason?.message ?? r.reason));
    const status = accounts.length ? 200 : 502;
    return Response.json(
      { accounts, errors, fetchedAt: Math.floor(Date.now() / 1000) },
      { status, headers: { ...cors, "Cache-Control": `public, max-age=${CACHE_SECONDS}` } },
    );
  },
};
