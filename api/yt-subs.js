export const config = {
  maxDuration: 60, // السماح لـ Vercel بالانتظار حتى انتهاء التفريغ الصوتي
};

export default async function handler(req, res) {
  const { v, gsk } = req.query;
  if (!v) return res.status(400).json({ error: "Missing video id" });

  res.setHeader("Access-Control-Allow-Origin", "*");

  // ---------------------------------------------------------
  // المحاولة 1: جلب الترجمة الرسمية/التلقائية من يوتيوب مباشرة
  // ---------------------------------------------------------
  try {
    const ytRes = await fetch(`https://www.youtube.com/watch?v=${v}`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        "Accept-Language": "de-DE,de;q=0.9,en;q=0.8",
        "Cookie": "CONSENT=YES+cb.20210328-17-p0.en+FX+417;"
      }
    });
    const html = await ytRes.text();
    const match = html.match(/"captionTracks":\s*(\[.*?\])/);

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
  } catch (e) {
    console.warn("YouTube direct captions failed:", e.message);
  }

  // ---------------------------------------------------------
  // المحاولة 2 (طريقة Miraa الحقيقية): سحب الصوت وتفريغه بـ Whisper AI
  // ---------------------------------------------------------
  if (!gsk || !gsk.startsWith("gsk_")) {
    return res.status(404).json({ 
      error: "الفيديو لا يملك ترجمة مدمجة. لتفعيل التفريغ الصوتي بالذكاء الاصطناعي (مثل Miraa)، أضف مفتاح Groq (gsk_...) في إعدادات ⚙️ Config." 
    });
  }

  try {
    // 1. استخراج رابط الصوت المباشر الخفيف باستخدام واجهة Piped / Cobalt
    let audioUrl = null;
    
    // تجربة Piped API المفتوحة للحصول على مسار الصوت M4A/Opus
    const pipedInstances = [
      "https://pipedapi.kavin.rocks",
      "https://pipedapi.tokhmi.xyz",
      "https://api-piped.mha.fi"
    ];
    for (const inst of pipedInstances) {
      try {
        const pRes = await fetch(`${inst}/streams/${v}`);
        if (pRes.ok) {
          const pData = await pRes.json();
          const audioStream = (pData.audioStreams || []).sort((a, b) => a.bitrate - b.bitrate)[0];
          if (audioStream?.url) {
            audioUrl = audioStream.url;
            break;
          }
        }
      } catch {}
    }

    if (!audioUrl) {
      throw new Error("تعذر سحب مسار الصوت من خوادم البث حالياً.");
    }

    // 2. تحميل جزء من الصوت أو الملف الصوتي الخفيف (بحد أقصى 24 ميجابايت لحدود Groq)
    const audioRes = await fetch(audioUrl);
    if (!audioRes.ok) throw new Error("فشل تحميل ملف الصوت للمعالجة.");
    const audioBuffer = await audioRes.arrayBuffer();

    // 3. إرسال الصوت إلى نموذج Whisper-large-v3 في Groq
    const formData = new FormData();
    const blob = new Blob([audioBuffer], { type: "audio/mp4" });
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
      throw new Error(groqData?.error?.message || "خطأ في تفريغ الصوت عبر Groq Whisper");
    }

    // 4. تحويل مقاطع Whisper الزمنية إلى نفس تنسيق موقعك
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
