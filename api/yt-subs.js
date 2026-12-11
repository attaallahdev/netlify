// api/yt-subs.js — Vercel Serverless Function (Node.js runtime)
export default async function handler(req, res) {
  // تفعيل CORS والتخزين المؤقت لـ 24 ساعة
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

    // المسار أ: استخدام واجهة InnerTube الرسمية بعميل ANDROID
    try {
      const itRes = await fetch("https://www.youtube.com/youtubei/v1/player", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "com.google.android.youtube/17.36.4 (Linux; U; Android 12; GB) gzip"
        },
        body: JSON.stringify({
          videoId: videoId,
          context: {
            client: {
              clientName: "ANDROID",
              clientVersion: "17.36.4",
              hl: langReq,
              gl: "DE"
            }
          }
        })
      });
      if (itRes.ok) {
        const itData = await itRes.json();
        captionTracks = itData?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
      }
    } catch (e) {
      console.warn("InnerTube Android failed:", e.message);
    }

    // المسار ب: استخراج captionTracks من صفحة الفيديو المباشرة باستخدام عداد الأقواس المتوازن
    if (!captionTracks.length) {
      try {
        const pageRes = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Accept-Language": "de-DE,de;q=0.9,en;q=0.8"
          }
        });
        if (pageRes.ok) {
          const html = await pageRes.text();
          const marker = '"captionTracks":[';
          const startIdx = html.indexOf(marker);
          if (startIdx !== -1) {
            let depth = 0;
            let endIdx = -1;
            const arrStart = startIdx + marker.length - 1;
            for (let i = arrStart; i < html.length; i++) {
              if (html[i] === '[') depth++;
              else if (html[i] === ']') {
                depth--;
                if (depth === 0) {
                  endIdx = i + 1;
                  break;
                }
              }
            }
            if (endIdx !== -1) {
              const tracksJson = html.substring(arrStart, endIdx);
              captionTracks = JSON.parse(tracksJson);
            }
          }
        }
      } catch (e) {
        console.warn("Watch page extraction failed:", e.message);
      }
    }

    if (!captionTracks.length) {
      return res.status(404).json({ error: "no_captions", message: "لا تتوفر ترجمة مسجلة لهذا الفيديو على يوتيوب." });
    }

    // فرز وتفضيل المسارات: 1. Manual de -> 2. ASR de -> 3. يبدأ بـ de -> 4. أول مسار متاح
    let selectedTrack = captionTracks.find(t => t.languageCode === langReq && t.kind !== "asr")
      || captionTracks.find(t => t.languageCode === langReq)
      || captionTracks.find(t => (t.languageCode || "").startsWith(langReq))
      || captionTracks[0];

    const targetUrl = selectedTrack.baseUrl;
    const isAsr = selectedTrack.kind === "asr";

    // جلب بصيغة json3 للحصول على توقيتات الكلمات بدقة (كاريوكي)
    let subs = [];
    try {
      const json3Res = await fetch(targetUrl + "&fmt=json3");
      if (json3Res.ok) {
        const json3Data = await json3Res.json();
        if (Array.isArray(json3Data.events)) {
          let runningIdx = 0;
          for (const ev of json3Data.events) {
            if (!ev.segs || !ev.segs.length) continue;
            const segText = ev.segs.map(s => s.utf8 || "").join("").replace(/[\n\r]+/g, " ").trim();
            if (!segText || segText === "\n") continue;

            const startSec = (ev.tStartMs || 0) / 1000;
            const durSec = (ev.dDurationMs || 3000) / 1000;

            const words = [];
            for (const s of ev.segs) {
              const wText = (s.utf8 || "").replace(/[\n\r]+/g, " ").trim();
              if (wText) {
                words.push({
                  w: wText,
                  t: startSec + ((s.tOffsetMs || 0) / 1000)
                });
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
    } catch (e) {
      console.warn("json3 parse failed, trying XML fallback:", e.message);
    }

    // البديل: قراءة XML التقليدي
    if (!subs.length) {
      const xmlRes = await fetch(targetUrl);
      const xmlText = await xmlRes.text();
      const regex = /<text\s+start="([\d.]+)"(?:\s+dur="([\d.]+)")?[^>]*>([\s\S]*?)<\/text>/gi;
      let m;
      let rIdx = 0;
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
    }

    if (!subs.length) {
      return res.status(404).json({ error: "no_subtitles_found", message: "تعذر تحليل نصوص الترجمة." });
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

function formatSeconds(sec) {
  const s = Math.floor(sec || 0);
  const m = Math.floor(s / 60);
  const remSec = s % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    const remM = m % 60;
    return `${h}:${String(remM).padStart(2, "0")}:${String(remSec).padStart(2, "0")}`;
  }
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
