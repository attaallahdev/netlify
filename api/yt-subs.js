export const config = {
  maxDuration: 60,
};

// دالة استخراج مسار الصوت أو الترجمة عبر بروتوكول يوتيوب الداخلي (InnerTube)
async function getYouTubeDataViaInnerTube(videoId) {
  const clients = [
    {
      clientName: "IOS",
      clientVersion: "19.29.1",
      userAgent: "com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X;)"
    },
    {
      clientName: "ANDROID_VR",
      clientVersion: "1.56.21",
      userAgent: "com.google.android.apps.youtube.vr.oculus/1.56.21 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip"
    },
    {
      clientName: "ANDROID",
      clientVersion: "19.09.37",
      userAgent: "com.google.android.youtube/19.09.37 (Linux; U; Android 11) gzip"
    }
  ];

  for (const c of clients) {
    try {
      const res = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": c.userAgent
        },
        body: JSON.stringify({
          videoId: videoId,
          context: {
            client: {
              clientName: c.clientName,
              clientVersion: c.clientVersion,
              hl: "de",
              gl: "DE"
            }
          }
        })
      });

      if (!res.ok) continue;
      const data = await res.json();

      // 1. فحص وجود ترجمة رسمية أو تلقائية في الفيديو
      const captionTracks = data?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
      
      // 2. استخراج رابط الصوت المباشر الخفيف (m4a)
      const formats = data?.streamingData?.adaptiveFormats || [];
      const audioFormats = formats
        .filter(f => f.mimeType && f.mimeType.includes("audio/mp4") && f.url)
        .sort((a, b) => (a.bitrate || 0) - (b.bitrate || 0)); // نأخذ أقل جودة صوت لصغر الحجم وسرعة المعالجة

      if (captionTracks.length > 0 || audioFormats.length > 0) {
        return {
          captionTracks,
          audioUrl: audioFormats[0]?.url || null,
          userAgent: c.userAgent
        };
      }
    } catch (e) {}
  }
  return { captionTracks: [], audioUrl: null };
}

export default async function handler(req, res) {
  const { v, gsk } = req.query;
  if (!v) return res.status(400).json({ error: "Missing video id" });

  res.setHeader("Access-Control-Allow-Origin", "*");

  try {
    const ytData = await getYouTubeDataViaInnerTube(v);

    // ---------------------------------------------------------
    // المحاولة 1: إذا وجدنا ترجمة نصية في InnerTube نجلبها فوراً
    // ---------------------------------------------------------
    if (ytData.captionTracks.length > 0) {
      const track = ytData.captionTracks.find(t => t.languageCode === "de") || ytData.captionTracks[0];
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
            const text = m[3]
              .replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\n/g, " ").trim();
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

    // ---------------------------------------------------------
    // المحاولة 2 (طريقة Miraa الحقيقية): سحب الصوت المباشر وتفريغه عبر Whisper AI
    // ---------------------------------------------------------
    if (!gsk || !gsk.startsWith("gsk_")) {
      return res.status(404).json({ 
        error: "الفيديو لا يملك ترجمة مدمجة. لتفريغ الصوت تلقائياً مثل Miraa، أدخل مفتاح Groq (gsk_...) في الإعدادات." 
      });
    }

    if (!ytData.audioUrl) {
      // محاولة أخيرة عبر Cobalt API (أحدث خدمة مفتوحة لسحب صوت يوتيوب)
      try {
        const cobRes = await fetch("https://api.cobalt.tools/", {
          method: "POST",
          headers: {
            "Accept": "application/json",
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            url: `https://www.youtube.com/watch?v=${v}`,
            downloadMode: "audio",
            audioFormat: "mp3",
            audioBitrate: "64"
          })
        });
        const cobData = await cobRes.json();
        if (cobData?.url) ytData.audioUrl = cobData.url;
      } catch {}
    }

    if (!ytData.audioUrl) {
      throw new Error("حماية يوتيوب تمنع حالياً سحب البث من هذا الخادم (IP). جرب فيديو آخر أو الصق النص يدوياً.");
    }

    // تحميل ملف الصوت (مع التحقق من عدم تجاوز حد 25 ميجابايت لـ Groq)
    const audioRes = await fetch(ytData.audioUrl, {
      headers: ytData.userAgent ? { "User-Agent": ytData.userAgent } : {}
    });
    if (!audioRes.ok) throw new Error("فشل تحميل مسار الصوت من يوتيوب.");

    const arrayBuffer = await audioRes.arrayBuffer();
    // Groq يرفض الملفات الأكبر من 25MB، نقطع البايتات إذا كان الفيديو طويلاً جداً ليبقى ضمن الحد المسموح
    const maxBytes = 24 * 1024 * 1024;
    const safeBuffer = arrayBuffer.byteLength > maxBytes ? arrayBuffer.slice(0, maxBytes) : arrayBuffer;

    const formData = new FormData();
    const blob = new Blob([safeBuffer], { type: "audio/mp4" });
    formData.append("file", blob, "audio.m4a");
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
      throw new Error(groqData?.error?.message || "خطأ أثناء تفريغ الصوت عبر Groq Whisper.");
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
