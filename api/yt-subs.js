export const config = {
  maxDuration: 60,
};

export default async function handler(req, res) {
  const { v, gsk, gem } = req.query;
  if (!v) return res.status(400).json({ error: "Missing video id" });
  res.setHeader("Access-Control-Allow-Origin", "*");

  const RAPID_KEY = process.env.RAPIDAPI_KEY;

  try {
    // -------------------------------------------------------------
    // 1. محاولة جلب الترجمة الجاهزة من يوتيوب بسرعة فائقة مع Timeout
    // -------------------------------------------------------------
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2500);

      const ytPage = await fetch(`https://www.youtube.com/watch?v=${v}&hl=de`, {
        signal: controller.signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          "Cookie": "CONSENT=YES+cb.20210328-17-p0.en+FX+417;"
        }
      });
      clearTimeout(timeoutId);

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
            const text = m[3]
              .replace(/&amp;/g, "&")
              .replace(/&#39;/g, "'")
              .replace(/&quot;/g, '"')
              .replace(/\n/g, " ")
              .trim();
            if (text) {
              subtitles.push({
                index: idx++,
                start: Math.round(start),
                duration: Math.max(2, Math.round(duration)),
                timeLabel: `${Math.floor(start / 60)}:${String(Math.floor(start % 60)).padStart(2, "0")}`,
                de: text,
                ar: "",
                fr: "",
                en: "",
                es: ""
              });
            }
          }
          if (subtitles.length > 0) {
            return res.status(200).json({ source: "youtube_captions", subtitles });
          }
        }
      }
    } catch {}

    // -------------------------------------------------------------
    // 2. التحقق من وجود أحد المفتاحين (Groq أو Google AI Studio)
    // -------------------------------------------------------------
    const hasGroq = gsk && gsk.startsWith("gsk_");
    const hasGemini = gem && gem.trim().length > 10;

    if (!hasGroq && !hasGemini) {
      return res.status(400).json({
        error: "يجب إدخال مفتاح Groq أو Google AI Studio في ⚙️ Config لتفعيل التفريغ الصوتي."
      });
    }

    if (!RAPID_KEY) {
      return res.status(400).json({
        error: "يرجى إضافة RAPIDAPI_KEY في إعدادات Environment Variables داخل Vercel."
      });
    }

    // -------------------------------------------------------------
    // 3. استخراج رابط وتحميل ملف الصوت MP3 عبر RapidAPI
    // -------------------------------------------------------------
    let mp3Link = null;
    for (let attempt = 0; attempt < 8; attempt++) {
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
        await new Promise(r => setTimeout(r, 800));
      } else {
        throw new Error(rapidData.msg || "فشل استخراج مسار الصوت.");
      }
    }

    if (!mp3Link) {
      throw new Error("استغرق تحويل الصوت وقتاً طويلاً، يرجى المحاولة مرة أخرى.");
    }

    const audioRes = await fetch(mp3Link, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Referer": "https://youtube-mp36.p.rapidapi.com/"
      }
    });
    if (!audioRes.ok) throw new Error("تعذر تحميل ملف الـ MP3 المستخرج.");
    const arrayBuffer = await audioRes.arrayBuffer();

    const maxBytes = 18 * 1024 * 1024;
    const safeBuffer = arrayBuffer.byteLength > maxBytes ? arrayBuffer.slice(0, maxBytes) : arrayBuffer;

    // -------------------------------------------------------------
    // 4. أ) التفريغ الصوتي عبر Groq Whisper (في حال وجود مفتاح Groq)
    // -------------------------------------------------------------
    let lastErr = "";
    if (hasGroq) {
      for (const whisperModel of ["whisper-large-v3-turbo", "whisper-large-v3"]) {
        try {
          const formData = new FormData();
          const blob = new Blob([safeBuffer], { type: "audio/mpeg" });
          formData.append("file", blob, "audio.mp3");
          formData.append("model", whisperModel);
          formData.append("response_format", "verbose_json");
          formData.append("language", "de");
          formData.append("temperature", "0.0");

          const groqRes = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
            method: "POST",
            headers: { "Authorization": `Bearer ${gsk}` },
            body: formData
          });

          const groqData = await groqRes.json();
          if (groqRes.ok && Array.isArray(groqData.segments) && groqData.segments.length) {
            const subtitles = groqData.segments.map((seg, idx) => ({
              index: idx,
              start: Math.round(seg.start),
              duration: Math.max(2, Math.round(seg.end - seg.start)),
              timeLabel: `${Math.floor(seg.start / 60)}:${String(Math.floor(seg.start % 60)).padStart(2, "0")}`,
              de: (seg.text || "").trim(),
              ar: "",
              fr: "",
              en: "",
              es: ""
            })).filter(s => s.de);

            return res.status(200).json({ source: `groq_${whisperModel}`, subtitles });
          }
          lastErr = groqData?.error?.message || "خطأ في Groq Whisper";
        } catch (e) {
          lastErr = e.message;
        }
      }
    }

    // -------------------------------------------------------------
    // 4. ب) التفريغ الصوتي عبر Google AI Studio (عند وجود مفتاح Google)
    // -------------------------------------------------------------
    if (hasGemini) {
      const base64Audio = Buffer.from(safeBuffer).toString("base64");
      const geminiAudioModels = [
        "gemini-flash-latest",
        "gemini-3.8-flash",
        "gemini-3.5-transcribe",
        "gemini-flash-lite-latest"
      ];

      const audioPrompt = `Transcribe this German audio file accurately into timestamped segments.
Return STRICT JSON ONLY with this exact structure:
{
  "subtitles": [
    { "start": 0, "duration": 4, "de": "Exact German spoken sentence..." }
  ]
}`;

      for (const gm of geminiAudioModels) {
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${gm}:generateContent?key=${encodeURIComponent(gem.trim())}`;
          const gRes = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{
                role: "user",
                parts: [
                  { text: audioPrompt },
                  { inlineData: { mimeType: "audio/mpeg", data: base64Audio } }
                ]
              }],
              generationConfig: {
                responseMimeType: "application/json",
                temperature: 0.1
              }
            })
          });

          const gData = await gRes.json();
          const rawText = gData?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (gRes.ok && rawText) {
            const parsed = JSON.parse(rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim());
            const segs = Array.isArray(parsed) ? parsed : (parsed.subtitles || []);
            if (segs.length > 0) {
              const subtitles = segs.map((seg, idx) => {
                const st = parseFloat(seg.start ?? idx * 4);
                const dur = parseFloat(seg.duration ?? 4);
                return {
                  index: idx,
                  start: Math.round(st),
                  duration: Math.max(2, Math.round(dur)),
                  timeLabel: `${Math.floor(st / 60)}:${String(Math.floor(st % 60)).padStart(2, "0")}`,
                  de: (seg.de || seg.text || "").trim(),
                  ar: "",
                  fr: "",
                  en: "",
                  es: ""
                };
              }).filter(s => s.de);

              if (subtitles.length) {
                return res.status(200).json({ source: `gemini_${gm}`, subtitles });
              }
            }
          }
          lastErr = gData?.error?.message || `Gemini HTTP ${gRes.status}`;
        } catch (e) {
          lastErr = e.message;
        }
      }
    }

    throw new Error(lastErr || "تعذر تفريغ صوت الفيديو.");
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
