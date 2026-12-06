
// api/yt-subs.js
export default async function handler(request) {
  const url = new URL(request.url);
  const videoId = url.searchParams.get("v");

  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS"
  };

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers });
  }

  if (!videoId) {
    return new Response(JSON.stringify({ error: "Missing video ID" }), { status: 400, headers });
  }

  const fetchTracksWithClient = async (clientName, clientVersion) => {
    try {
      const playerRes = await fetch("https://www.youtube.com/youtubei/v1/player", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept-Language": "de-DE,de;q=0.9" },
        body: JSON.stringify({ videoId, context: { client: { clientName, clientVersion, hl: "de", gl: "DE" } } })
      });
      if (!playerRes.ok) return [];
      const data = await playerRes.json();
      return data?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    } catch { return []; }
  };

  try {
    let tracks = await fetchTracksWithClient("ANDROID", "19.09.37");
    if (!tracks.length) tracks = await fetchTracksWithClient("IOS", "19.09.3");

    if (!tracks.length) {
      return new Response(JSON.stringify({ subtitles: [] }), { status: 200, headers });
    }

    const pickTrack = (lang) =>
      tracks.find(t => t.languageCode?.startsWith(lang) && t.kind !== "asr") ||
      tracks.find(t => t.languageCode?.startsWith(lang));

    const deTrack = pickTrack("de") || tracks[0];
    if (!deTrack?.baseUrl) {
      return new Response(JSON.stringify({ subtitles: [] }), { status: 200, headers });
    }

    const fetchJson3 = async (track) => {
      if (!track?.baseUrl) return [];
      try {
        const cleanUrl = track.baseUrl.replace(/\\u0026/g, "&");
        const r = await fetch(cleanUrl + "&fmt=json3");
        const j = await r.json();
        return (j.events || [])
          .filter(e => e.segs)
          .map(e => ({
            start: (e.tStartMs || 0) / 1000,
            dur: Math.max(1.5, (e.dDurationMs || 3000) / 1000),
            txt: e.segs.map(s => s.utf8 || "").join("").replace(/\n/g, " ").replace(/\s+/g, " ").trim()
          }))
          .filter(x => x.txt);
      } catch { return []; }
    };

    const deLines = await fetchJson3(deTrack);
    const [arLines, frLines, enLines, esLines] = await Promise.all([
      fetchJson3(pickTrack("ar")),
      fetchJson3(pickTrack("fr")),
      fetchJson3(pickTrack("en")),
      fetchJson3(pickTrack("es"))
    ]);

    const matchNearest = (arr, t) => arr.find(x => Math.abs(x.start - t) < 2.2)?.txt || "";

    const subtitles = deLines.map((d, i) => ({
      index: i,
      start: d.start,
      duration: d.dur,
      timeLabel: `${Math.floor(d.start / 60)}:${String(Math.floor(d.start % 60)).padStart(2, "0")}`,
      de: d.txt,
      ar: matchNearest(arLines, d.start),
      fr: matchNearest(frLines, d.start),
      en: matchNearest(enLines, d.start),
      es: matchNearest(esLines, d.start)
    }));

    return new Response(JSON.stringify({ subtitles }), { status: 200, headers });
  } catch (e) {
    return new Response(JSON.stringify({ error: e.message }), { status: 500, headers });
  }
}
