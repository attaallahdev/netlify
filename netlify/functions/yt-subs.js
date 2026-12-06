
exports.handler = async (event) => {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS"
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers, body: "" };
  }

  const videoId = event.queryStringParameters?.v;
  if (!videoId) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing video ID" }) };
  }

  const fetchTracksWithClient = async (clientName, clientVersion) => {
    try {
      const playerRes = await fetch("https://www.youtube.com/youtubei/v1/player", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept-Language": "de-DE,de;q=0.9,en;q=0.8"
        },
        body: JSON.stringify({
          videoId,
          context: {
            client: { clientName, clientVersion, hl: "de", gl: "DE" }
          }
        })
      });
      if (!playerRes.ok) return [];
      const data = await playerRes.json();
      return data?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    } catch {
      return [];
    }
  };

  const fetchTracksFromHtml = async () => {
    try {
      const htmlRes = await fetch(`https://www.youtube.com/watch?v=${videoId}&hl=de&bpctr=9999999999&has_verified=1`, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          "Accept-Language": "de-DE,de;q=0.9"
        }
      });
      const html = await htmlRes.text();
      const m = html.match(/"captionTracks":(\[.*?\])/);
      return m ? JSON.parse(m[1]) : [];
    } catch {
      return [];
    }
  };

  try {
    // 1. استخراج مسارات الترجمة من YouTube عبر 3 محاولات متتابعة
    let tracks = await fetchTracksWithClient("ANDROID", "19.09.37");
    if (!tracks.length) tracks = await fetchTracksWithClient("IOS", "19.09.3");
    if (!tracks.length) tracks = await fetchTracksFromHtml();

    if (!tracks.length) {
      return { statusCode: 200, headers, body: JSON.stringify({ subtitles: [] }) };
    }

    const pickTrack = (lang) =>
      tracks.find(t => t.languageCode?.startsWith(lang) && t.kind !== "asr") ||
      tracks.find(t => t.languageCode?.startsWith(lang));

    const deTrack = pickTrack("de") || tracks[0];
    if (!deTrack?.baseUrl) {
      return { statusCode: 200, headers, body: JSON.stringify({ subtitles: [] }) };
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
      } catch {
        return [];
      }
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

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ subtitles })
    };
  } catch (e) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: e.message })
    };
  }
};
