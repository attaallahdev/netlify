// api/yt-subs.js — Vercel Serverless Function
export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Cache-Control", "public, s-maxage=86400, stale-while-revalidate=43200");

  if (req.method === "OPTIONS") return res.status(200).end();

  const videoId = (req.query.v || "").trim();
  const langReq = (req.query.lang || "de").toLowerCase();

  if (!videoId || !/^[\w-]{11}$/.test(videoId)) {
    return res.status(400).json({ error: "invalid_video_id", message: "معرف الفيديو غير صالح." });
  }

  try {
    let captionTracks = [];

    // 1. بروتوكول المشغل المضمن (WEB_EMBEDDED_PLAYER) - يتجاوز حظر الـ IP السحابي لـ Vercel
    try {
      const embedRes = await fetch("https://www.youtube.com/youtubei/v1/player", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
        },
        body: JSON.stringify({
          videoId: videoId,
          context: {
            client: {
              clientName: "WEB_EMBEDDED_PLAYER",
              clientVersion: "1.20240614.00.00",
              hl: langReq,
              gl: "DE"
            },
            thirdParty: {
              embedUrl: "https://www.youtube.com"
            }
          }
        })
      });

      if (embedRes.ok) {
        const d = await embedRes.json();
        captionTracks = d?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
      }
    } catch (e) {
      console.warn("Embedded player fetch failed:", e.message);
    }

    // 2. البديل عبر خوادم Invidious الآمنة لتفادي حظر Vercel
    if (!captionTracks.length) {
      const instances = [
        `https://inv.nadeko.net/api/v1/captions/${videoId}`,
        `https://yewtu.be/api/v1/captions/${videoId}`,
        `https://invidious.jing.rocks/api/v1/captions/${videoId}`
      ];

      for (const instUrl of instances) {
        try {
          const invRes = await fetch(instUrl, { headers: { "Accept": "application/json" }, signal: AbortSignal.timeout(3000) });
          if (invRes.ok) {
            const invData = await invRes.json();
            const list = invData.captions || [];
            if (list.length) {
              const matched = list.find(c => c.languageCode === langReq) || list.find(c => c.languageCode === "de") || list[0];
              if (matched && matched.url) {
                // جلب الـ VTT وتحويله إلى صيغة التطبيق الموحدة
                const vttUrl = matched.url.startsWith("http") ? matched.url : new URL(matched.url, instUrl).href;
                const vttRes = await fetch(vttUrl);
                if (vttRes.ok) {
                  const vttText = await vttRes.text();
                  const subs = parseVttSubtitles(vttText);
                  if (subs.length) {
                    return res.status(200).json({
                      videoId,
                      lang: matched.languageCode || langReq,
                      kind: "manual",
                      realTiming: true,
                      subtitles: subs
                    });
                  }
                }
              }
            }
          }
        } catch {}
      }
    }

    if (!captionTracks.length) {
      return res.status(404).json({ error: "no_captions", message: "لم يتم العثور على ترجمة مسجلة عبر خوادم يوتيوب." });
    }

    // تحديد أنسب مسار لغوي متاح
    let selectedTrack = captionTracks.find(t => (t.languageCode === langReq || t.languageCode === "de-DE") && t.kind !== "asr")
      || captionTracks.find(t => t.languageCode === langReq || t.languageCode === "de-DE")
      || captionTracks.find(t => (t.languageCode || "").startsWith(langReq))
      || captionTracks.find(t => t.languageCode === "ar" || (t.languageCode || "").startsWith("ar"))
      || captionTracks[0];

    const targetUrl = selectedTrack.baseUrl;
    const isAsr = selectedTrack.kind === "asr";
    let subs = [];

    // قراءة توقيتات JSON3 لدعم الكاريوكي
    try {
      const json3Url = targetUrl.includes("fmt=") ? targetUrl : `${targetUrl}&fmt=json3`;
      const jRes = await fetch(json3Url);
      if (jRes.ok) {
        const jData = await jRes.json();
        if (Array.isArray(jData.events)) {
          let runningIdx = 0;
          for (const ev of jData.events) {
            if (!ev.segs || !ev.segs.length) continue;
            const segText = ev.segs.map(s => s.utf8 || "").join("").replace(/[\n\r]+/g, " ").trim();
            if (!segText) continue;

            const startSec = (ev.tStartMs || 0) / 1000;
            const durSec = (ev.dDurationMs || 3000) / 1000;
            const words = [];

            for (const s of ev.segs) {
              const wText = (s.utf8 || "").replace(/[\n\r]+/g, " ").trim();
              if (wText) {
                words.push({ w: wText, t: startSec + ((s.tOffsetMs || 0) / 1000) });
              }
            }

            subs.push({
              index: runningIdx++,
              start: Math.round(startSec * 100) / 100,
              duration: Math.round(durSec * 100) / 100,
              de: segText,
              timeLabel: formatSeconds(startSec),
              words: words.length ? words : null
            });
          }
        }
      }
    } catch {}

    // بديل قراءة XML
    if (!subs.length) {
      try {
        const xmlRes = await fetch(targetUrl);
        const xmlText = await xmlRes.text();
        const regex = /<text\s+start="([\d.]+)"(?:\s+dur="([\d.]+)")?[^>]*>([\s\S]*?)<\/text>/gi;
        let m, rIdx = 0;
        while ((m = regex.exec(xmlText)) !== null) {
          const startSec = parseFloat(m[1]) || 0;
          const durSec = parseFloat(m[2]) || 3;
          const rawTxt = decodeXmlEntities(m[3].replace(/<[^>]+>/g, "").trim());
          if (rawTxt) {
            subs.push({
              index: rIdx++,
              start: Math.round(startSec * 100) / 100,
              duration: Math.round(durSec * 100) / 100,
              de: rawTxt,
              timeLabel: formatSeconds(startSec),
              words: null
            });
          }
        }
      } catch {}
    }

    if (!subs.length) {
      return res.status(404).json({ error: "no_subtitles_found", message: "تعذر تفكيك نصوص الترجمة." });
    }

    return res.status(200).json({
      videoId,
      lang: selectedTrack.languageCode || langReq,
      kind: isAsr ? "asr" : "manual",
      realTiming: true,
      subtitles: subs
    });

  } catch (err) {
    return res.status(500).json({ error: "server_error", message: err.message });
  }
}

function parseVttSubtitles(vttText) {
  const lines = vttText.split(/\r?\n/).map(l => l.trim());
  const res = [];
  let rIdx = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes("-->")) {
      const parts = lines[i].split("-->").map(s => s.trim());
      const start = parseVttTime(parts[0]);
      const end = parseVttTime(parts[1]);
      let txt = "";
      while (i + 1 < lines.length && lines[i + 1] && !lines[i + 1].includes("-->")) {
        txt += (txt ? " " : "") + lines[++i].replace(/<[^>]+>/g, "");
      }
      if (start !== null && txt) {
        res.push({
          index: rIdx++,
          start: Math.round(start * 100) / 100,
          duration: end ? Math.round((end - start) * 100) / 100 : 3.5,
          de: txt.trim(),
          timeLabel: formatSeconds(start),
          words: null
        });
      }
    }
  }
  return res;
}

function parseVttTime(str) {
  const m = str.match(/(?:(\d{1,2}):)?(\d{2}):(\d{2})(?:\.(\d{3}))?/);
  if (!m) return null;
  const h = m[1] ? parseInt(m[1]) : 0;
  const min = parseInt(m[2]);
  const s = parseInt(m[3]);
  const ms = m[4] ? parseInt(m[4]) : 0;
  return h * 3600 + min * 60 + s + (ms / 1000);
}

function formatSeconds(sec) {
  const s = Math.floor(sec || 0);
  const m = Math.floor(s / 60);
  const remSec = s % 60;
  return `${m}:${String(remSec).padStart(2, "0")}`;
}

function decodeXmlEntities(str) {
  return (str || "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
