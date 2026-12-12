
export const config = {
  maxDuration: 60,
};

export default async function handler(req, res) {
  const { v, gsk } = req.query;
  if (!v) return res.status(400).json({ error: "Missing video id" });
  res.setHeader("Access-Control-Allow-Origin", "*");

  const RAPID_KEY = process.env.RAPIDAPI_KEY;

  try {
    // 1. محاولة جلب الترجمة الجاهزة من يوتيوب أولاً (الأسرع)
    try {
      const ytPage = await fetch(`https://www.youtube.com/watch?v=${v}&hl=de`, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          "Cookie": "CONSENT=YES+cb.20210328-17-p0.en+FX+417;"
        }
      });
      const html = await ytPage.text();
      const match = html.match(/"captionTracks":(\[.*?\])/);
      if (match) {
        const tracks = JSON.parse(match[1]);
        const track = tracks.find(t => t.languageCode === "de") || tracks[0];
        if (track?.baseUrl) {
          const xmlRes = await fetch(track.baseUrl);
          const xml = await xmlRes.text();
          const regex = /<text start="([\d\.]+)" dur="([\d\.]+)".*?>(.*?)<\/text>/g;
          const subtitles = [];
          let m, idx = 0;
          while ((m = regex.exec(xml)) !== null) {
            const start = parseFloat(m[1]);
            const duration = parseFloat(m[2]);
            const text = m[3].replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\n/g, " ").trim();
            if (text) {
              subtitles.push({
                index: idx++,
                start: Math.round(start),
                duration: Math.max(2, Math.round(duration)),
                timeLabel: `${Math.floor(start / 60)}:${String(Math.floor(start % 60)).padStart(2, "0")}`,
                de: text, ar: "", fr: "", en: "", es: ""
              });
            }
          }
          if (subtitles.length > 0) {
            return res.status(200).json({ source: "youtube_captions", subtitles });
          }
        }
      }
    } catch {}

    // 2. سحب الصوت عبر RapidAPI (youtube-mp36) + تفريغه عبر Groq Whisper (مبدأ Miraa)
    if (!gsk || !gsk.startsWith("gsk_")) {
      return res.status(400).json({
        error: "يجب إدخال مفتاح Groq (gsk_...) في ⚙️ Config لتفعيل التفريغ الصوتي مثل Miraa."
      });
    }

    if (!RAPID_KEY) {
      return res.status(400).json({
        error: "يرجى إضافة RAPIDAPI_KEY في إعدادات Environment Variables داخل Vercel."
      });
    }

    let mp3Link = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      const rapidRes = await fetch(`https://youtube-mp36.p.rapidapi.com/dl?id=${v}`, {
        method: "GET",
        headers: {
          "x-rapidapi-key": RAPID_KEY,
          "x-rapidapi-host": "youtube-mp36.p.rapidapi.com"
        }
      });
      const rapidData = await rapidRes.json();

      if (rapidData.status === "ok" && rapidData.link) {
        mp3Link = rapidData.link;
        break;
      } else if (rapidData.status === "processing") {
        await new Promise(r => setTimeout(r, 2000));
      } else {
        throw new Error(rapidData.msg || "فشل استخراج ملف الصوت من RapidAPI.");
      }
    }

    if (!mp3Link) {
      throw new Error("استغرق تحويل الصوت وقتاً طويلاً، يرجى المحاولة مرة أخرى.");
    }

    const audioRes = await fetch(mp3Link);
    if (!audioRes.ok) throw new Error("تعذر تحميل ملف الـ MP3 المستخرج.");
    const arrayBuffer = await audioRes.arrayBuffer();

    const maxBytes = 24 * 1024 * 1024;
    const safeBuffer = arrayBuffer.byteLength > maxBytes ? arrayBuffer.slice(0, maxBytes) : arrayBuffer;

    const formData = new FormData();
    const blob = new Blob([safeBuffer], { type: "audio/mpeg" });
    formData.append("file", blob, "audio.mp3");
    formData.append("model", "whisper-large-v3-turbo");
    formData.append("response_format", "verbose_json");
    formData.append("language", "de");

    const groqRes = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST",
      headers: { "Authorization": `Bearer ${gsk}` },
      body: formData
    });

    const groqData = await groqRes.json();
    if (!groqRes.ok) {
      throw new Error(groqData?.error?.message || "خطأ من Groq Whisper أثناء التفريغ.");
    }

    const subtitles = (groqData.segments || []).map((seg, idx) => ({
      index: idx,
      start: Math.round(seg.start),
      duration: Math.max(2, Math.round(seg.end - seg.start)),
      timeLabel: `${Math.floor(seg.start / 60)}:${String(Math.floor(seg.start % 60)).padStart(2, "0")}`,
      de: (seg.text || "").trim(),
      ar: "", fr: "", en: "", es: ""
    })).filter(s => s.de);

    return res.status(200).json({ source: "miraa_whisper_engine", subtitles });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
/*export const config = {
  maxDuration: 60,
};

// 1. دالة ذكية لاستخراج الترجمة التلقائية أو الرسمية من صفحة الـ Embed/Watch
async function fetchYouTubeCaptions(videoId) {
  // محاولة عبر صفحة الـ Watch مباشرة + Innertube WEB Client (غالباً يتجاوز حظر الصوت)
  try {
    const pageRes = await fetch(`https://www.youtube.com/watch?v=${videoId}&hl=de`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept-Language": "de-DE,de;q=0.9,en;q=0.8",
        "Cookie": "CONSENT=YES+cb.20210328-17-p0.en+FX+417;"
      }
    });
    const html = await pageRes.text();
    const match = html.match(/"captionTracks":(\[.*?\])/);
    if (match) {
      const tracks = JSON.parse(match[1]);
      if (tracks.length > 0) return tracks;
    }
  } catch (e) {}

  // محاولة ثانية عبر عميل Android/TVHTML5 الذي يتجاوز حظر الداتا سنتر غالباً
  try {
    const res = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        videoId,
        context: {
          client: {
            clientName: "TVHTML5_SIMPLY_EMBEDDED_PLAYER",
            clientVersion: "2.0",
            hl: "de",
            gl: "DE"
          },
          thirdParty: { embedUrl: "https://www.youtube.com" }
        }
      })
    });
    const data = await res.json();
    const tracks = data?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    if (tracks?.length > 0) return tracks;
  } catch (e) {}

  return [];
}

// 2. دالة استخراج الصوت عبر واجهات السحب الحديثة (إذا لم توجد ترجمة)
async function fetchAudioStreamUrl(videoId) {
  const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;

  // المحاولة أ: TVHTML5_SIMPLY_EMBEDDED_PLAYER (لا يُحظر غالباً من Datacenter IPs)
  try {
    const res = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0) AppleWebKit/537.36"
      },
      body: JSON.stringify({
        videoId,
        context: {
          client: {
            clientName: "TVHTML5_SIMPLY_EMBEDDED_PLAYER",
            clientVersion: "2.0",
            hl: "de"
          },
          thirdParty: { embedUrl: "https://www.youtube.com" }
        }
      })
    });
    const data = await res.json();
    const formats = data?.streamingData?.adaptiveFormats || [];
    const audio = formats
      .filter(f => f.mimeType?.includes("audio/mp4") && f.url)
      .sort((a, b) => (a.bitrate || 0) - (b.bitrate || 0))[0];
    if (audio?.url) return audio.url;
  } catch {}

  // المحاولة ب: Cobalt API (v10 الصيغة الصحيحة المعتمدة)
  try {
    const cob = await fetch("https://api.cobalt.tools/", {
      method: "POST",
      headers: {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "User-Agent": "DeutschMaster/1.0"
      },
      body: JSON.stringify({
        url: ytUrl,
        downloadMode: "audio",
        audioFormat: "mp3",
        audioBitrate: "64"
      })
    });
    const cobJson = await cob.json();
    if (cobJson?.url) return cobJson.url;
  } catch {}

  // المحاولة ج: y2mate / loader.to fallback API
  try {
    const ldr = await fetch(`https://ab.cococococ.com/ajax/download.php?copyright=0&format=mp3&url=${encodeURIComponent(ytUrl)}&api=dfcb6d76f2f6a9894gjkege8a4ab232222`);
    const ldrJson = await ldr.json();
    if (ldrJson?.id) {
      // انتظار ثانية لجلب رابط التحميل
      for (let i = 0; i < 6; i++) {
        await new Promise(r => setTimeout(r, 1500));
        const pRes = await fetch(`https://p.oceansaver.in/ajax/progress.php?id=${ldrJson.id}`);
        const pJson = await pRes.json();
        if (pJson?.download_url) return pJson.download_url;
      }
    }
  } catch {}

  return null;
}

export default async function handler(req, res) {
  const { v, gsk } = req.query;
  if (!v) return res.status(400).json({ error: "Missing video id" });
  res.setHeader("Access-Control-Allow-Origin", "*");

  try {
    // 1. محاولة جلب نصوص يوتيوب أولاً (الأسرع)
    const tracks = await fetchYouTubeCaptions(v);
    if (tracks.length > 0) {
      const track = tracks.find(t => t.languageCode === "de") || tracks[0];
      if (track?.baseUrl) {
        const xmlRes = await fetch(track.baseUrl);
        if (xmlRes.ok) {
          const xml = await xmlRes.text();
          const regex = /<text start="([\d\.]+)" dur="([\d\.]+)".*?>(.*?)<\/text>/g;
          const subtitles = [];
          let m, idx = 0;
          while ((m = regex.exec(xml)) !== null) {
            const start = parseFloat(m[1]);
            const duration = parseFloat(m[2]);
            const text = m[3].replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\n/g, " ").trim();
            if (text) {
              subtitles.push({
                index: idx++,
                start: Math.round(start),
                duration: Math.max(2, Math.round(duration)),
                timeLabel: `${Math.floor(start / 60)}:${String(Math.floor(start % 60)).padStart(2, "0")}`,
                de: text, ar: "", fr: "", en: "", es: ""
              });
            }
          }
          if (subtitles.length > 0) {
            return res.status(200).json({ source: "youtube_captions", subtitles });
          }
        }
      }
    }

    // 2. إذا لم توجد نصوص -> سحب الصوت وتفريغه عبر Groq Whisper (مبدأ Miraa)
    if (!gsk || !gsk.startsWith("gsk_")) {
      return res.status(404).json({
        error: "الفيديو لا يملك ترجمة مدمجة. لتفريغ الصوت مثل Miraa، تأكد من إدخال مفتاح Groq (gsk_...) في ⚙️ Config."
      });
    }

    const audioUrl = await fetchAudioStreamUrl(v);
    if (!audioUrl) {
      throw new Error("خوادم يوتيوب تحظر حالياً سحب الصوت من استضافة Vercel. جرب فيديو يحتوي على ترجمة تلقائية أو استخدم النسخ اليدوي.");
    }

    const audioRes = await fetch(audioUrl);
    if (!audioRes.ok) throw new Error("فشل تحميل ملف الصوت للتفريغ.");
    const arrayBuffer = await audioRes.arrayBuffer();

    const maxBytes = 24 * 1024 * 1024;
    const safeBuffer = arrayBuffer.byteLength > maxBytes ? arrayBuffer.slice(0, maxBytes) : arrayBuffer;

    const formData = new FormData();
    const blob = new Blob([safeBuffer], { type: "audio/mpeg" });
    formData.append("file", blob, "audio.mp3");
    formData.append("model", "whisper-large-v3-turbo");
    formData.append("response_format", "verbose_json");
    formData.append("language", "de");

    const groqRes = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST",
      headers: { "Authorization": `Bearer ${gsk}` },
      body: formData
    });

    const groqData = await groqRes.json();
    if (!groqRes.ok) {
      throw new Error(groqData?.error?.message || "خطأ من Groq Whisper أثناء التفريغ.");
    }

    const subtitles = (groqData.segments || []).map((seg, idx) => ({
      index: idx,
      start: Math.round(seg.start),
      duration: Math.max(2, Math.round(seg.end - seg.start)),
      timeLabel: `${Math.floor(seg.start / 60)}:${String(Math.floor(seg.start % 60)).padStart(2, "0")}`,
      de: (seg.text || "").trim(),
      ar: "", fr: "", en: "", es: ""
    })).filter(s => s.de);

    return res.status(200).json({ source: "whisper_ai", subtitles });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
*/
