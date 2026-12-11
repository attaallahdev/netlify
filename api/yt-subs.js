// api/yt-subs.js — Vercel Serverless Function (Node.js runtime)
export default async function handler(req, res) {
  // تفعيل CORS والتخزين المؤقت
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

    // 1. المحاولة الأولى: عميل InnerTube الحديث (Desktop Web Client)
    try {
      const itRes = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          "X-YouTube-Client-Name": "1",
          "X-YouTube-Client-Version": "2.20240614.00.00"
        },
        body: JSON.stringify({
          videoId: videoId,
          context: {
            client: {
              clientName: "WEB",
              clientVersion: "2.20240614.00.00",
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
      console.warn("InnerTube WEB failed:", e.message);
    }

    // 2. المحاولة الثانية: عميل InnerTube IOS (أقل تشديداً من خوادم يوتيوب)
    if (!captionTracks.length) {
      try {
        const iosRes = await fetch("https://www.youtube.com/youtubei/v1/player", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X; en_US)"
          },
          body: JSON.stringify({
            videoId: videoId,
            context: {
              client: {
                clientName: "IOS",
                clientVersion: "19.29.1",
                hl: langReq,
                gl: "DE"
              }
            }
          })
        });
        if (iosRes.ok) {
          const iosData = await iosRes.json();
          captionTracks = iosData?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
        }
      } catch (e) {
        console.warn("InnerTube IOS failed:", e.message);
      }
    }

    // 3. المحاولة الثالثة: الزحف المباشر لصفحة الفيديو مع تجاوز جدار حماية الكوكيز (Consent Bypass)
    if (!captionTracks.length) {
      try {
        const pageRes = await fetch(`https://www.youtube.com/watch?v=${videoId}&hl=${langReq}`, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            "Accept-Language": "de-DE,de;q=0.9,ar;q=0.8,en;q=0.7",
            "Cookie": "SOCS=CAESEwgDEgk0ODE3Nzk3MjQaAmVuIAEaBgiA_LyaBg; CONSENT=YES+cb.20210328-17-p0.en+FX+478"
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

    // إذا لم يتم العثور على أي شريط ترجمة
    if (!captionTracks.length) {
      return res.status(404).json({ error: "no_captions", message: "لا تتوفر ترجمة مسجلة لهذا الفيديو على يوتيوب." });
    }

    // فرز وتحديد المسار الأنسب بمرونة عالية:
    // 1. ألماني يدوي -> 2. ألماني ASR -> 3. يبدأ بـ de -> 4. المسار العربي إذا كان متوفراً -> 5. أول مسار متوفر في الفيديو
    let selectedTrack = captionTracks.find(t => (t.languageCode === langReq || t.languageCode === "de-DE") && t.kind !== "asr")
      || captionTracks.find(t => t.languageCode === langReq || t.languageCode === "de-DE")
      || captionTracks.find(t => (t.languageCode || "").startsWith(langReq))
      || captionTracks.find(t => t.languageCode === "ar" || (t.languageCode || "").startsWith("ar"))
      || captionTracks[0];

    let targetUrl = selectedTrack.baseUrl;
    const isAsr = selectedTrack.kind === "asr";

    let subs = [];

    // محاولة الجلب بصيغة json3 لدعم أوقات الكلمات (الكاريوكي)
    try {
      const json3Url = targetUrl.includes("fmt=") ? targetUrl : `${targetUrl}&fmt=json3`;
      const json3Res = await fetch(json3Url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
        }
      });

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

    // البديل المباشر: قراءة ملف XML التقليدي في حال فشل json3
    if (!subs.length) {
      try {
        const xmlRes = await fetch(targetUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
          }
        });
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
      } catch (e) {
        console.warn("XML fallback failed:", e.message);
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
