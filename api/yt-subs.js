export const config = {
  maxDuration: 60,
};

export default async function handler(req, res) {
  const { v, gsk, gem } = req.query;
  if (!v) return res.status(400).json({ error: "Missing video id" });
  res.setHeader("Access-Control-Allow-Origin", "*");

  const RAPID_KEY = process.env.RAPIDAPI_KEY;

  // تحويل صيغة json3 أو xml إلى قائمة جمل منظمة
  const parseTrackData = async (baseUrl) => {
    try {
      const jsonUrl = baseUrl + (baseUrl.includes("?") ? "&" : "?") + "fmt=json3";
      const tRes = await fetch(jsonUrl);
      if (tRes.ok) {
        const txt = await tRes.text();
        if (txt.startsWith("{")) {
          const j = JSON.parse(txt);
          const subs = [];
          let idx = 0;
          for (const ev of (j.events || [])) {
            if (!ev.segs) continue;
            const text = ev.segs.map(s => s.utf8).join("").replace(/\n/g, " ").replace(/\s+/g, " ").trim();
            if (!text) continue;
            const start = (ev.tStartMs || 0) / 1000;
            const duration = (ev.dDurationMs || 3000) / 1000;
            subs.push({
              index: idx++,
              start: Math.round(start),
              duration: Math.max(2, Math.round(duration)),
              timeLabel: `${Math.floor(start / 60)}:${String(Math.floor(start % 60)).padStart(2, "0")}`,
              de: text, ar: "", fr: "", en: "", es: ""
            });
          }
          if (subs.length > 0) return subs;
        }
      }
    } catch {}

    try {
      const xmlRes = await fetch(baseUrl);
      const xml = await xmlRes.text();
      const regex = /<text start="([\d\.]+)" dur="([\d\.]+)".*?>(.*?)<\/text>/g;
      const subtitles = [];
      let m, idx = 0;
      while ((m = regex.exec(xml)) !== null) {
        const start = parseFloat(m[1]);
        const duration = parseFloat(m[2]);
        const text = m[3]
          .replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"')
          .replace(/<[^>]+>/g, "").replace(/\n/g, " ").trim();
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
      return subtitles;
    } catch { return []; }
  };

  // دالة مساعدة لاختبار InnerTube بعدة عملاء (IOS و ANDROID و TV و WEB) بالتوازي لعدم الحظر
  const fetchInnerTubeTracks = async (clientPayload, ua) => {
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 3500);
    try {
      const r = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        signal: ctrl.signal,
        headers: { "Content-Type": "application/json", "User-Agent": ua },
        body: JSON.stringify({ context: { client: clientPayload }, videoId: v })
      });
      clearTimeout(tid);
      if (!r.ok) return null;
      const data = await r.json();
      const tracks = data?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
      if (Array.isArray(tracks) && tracks.length > 0) {
        const track = tracks.find(t => t.languageCode === "de" && t.kind !== "asr")
                   || tracks.find(t => t.languageCode === "de")
                   || tracks.find(t => t.languageCode?.startsWith("de"))
                   || tracks[0];
        if (track?.baseUrl) {
          const subs = await parseTrackData(track.baseUrl);
          if (subs.length > 0) return subs;
        }
      }
    } catch { clearTimeout(tid); }
    return null;
  };

  try {
    // -------------------------------------------------------------
    // المسار 1 (السرعة الفائقة < 0.8 ثانية): تجربة عميل IOS + TV_EMBEDDED + ANDROID
    // -------------------------------------------------------------
    const [iosSubs, tvSubs, andSubs] = await Promise.all([
      fetchInnerTubeTracks(
        { hl: "de", gl: "DE", clientName: "IOS", clientVersion: "19.29.1", deviceMake: "Apple", deviceModel: "iPhone16,2" },
        "com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X;)"
      ),
      fetchInnerTubeTracks(
        { hl: "de", gl: "DE", clientName: "TVHTML5_SIMPLY_EMBEDDED_PLAYER", clientVersion: "2.0" },
        "Mozilla/5.0 (SmartHub; SMART-TV; U; Linux/SmartTV) AppleWebKit/538.1"
      ),
      fetchInnerTubeTracks(
        { hl: "de", gl: "DE", clientName: "ANDROID", clientVersion: "19.29.37", androidSdkVersion: 30 },
        "com.google.android.youtube/19.29.37 (Linux; U; Android 11) gzip"
      )
    ]);

    const instantSubs = iosSubs || tvSubs || andSubs;
    if (instantSubs && instantSubs.length > 0) {
      return res.status(200).json({ source: "innertube_fast", subtitles: instantSubs });
    }

    // -------------------------------------------------------------
    // المسار 2 (الاحتياطي السريع < 1.2 ثانية): صفحة الويب
    // -------------------------------------------------------------
    try {
      const ctrl = new AbortController();
      setTimeout(() => ctrl.abort(), 3000);
      const ytPage = await fetch(`https://www.youtube.com/watch?v=${v}&hl=de`, {
        signal: ctrl.signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          "Accept-Language": "de-DE,de;q=0.9",
          "Cookie": "CONSENT=YES+cb.20210328-17-p0.en+FX+417;"
        }
      });
      const html = await ytPage.text();
      const match = html.match(/"captionTracks":(\[.*?\])/);
      if (match) {
        const tracks = JSON.parse(match[1]);
        const track = tracks.find(t => t.languageCode === "de") || tracks[0];
        if (track?.baseUrl) {
          const subtitles = await parseTrackData(track.baseUrl);
          if (subtitles.length > 0) {
            return res.status(200).json({ source: "youtube_captions", subtitles });
          }
        }
      }
    } catch {}

    // -------------------------------------------------------------
    // المسار 3: التفريغ الصوتي بالذكاء الاصطناعي (في حال عدم وجود ترجمة نهائياً)
    // -------------------------------------------------------------
    const hasGroq = gsk && gsk.startsWith("gsk_");
    const hasGemini = gem && gem.trim().length > 10;

    if (!hasGroq && !hasGemini) {
      return res.status(400).json({
        error: "لا توجد ترجمة مدمجة في هذا الفيديو. أدخل مفتاح Groq أو Google AI Studio لتفريغ الصوت."
      });
    }

    if (!RAPID_KEY) {
      return res.status(400).json({
        error: "يرجى إضافة RAPIDAPI_KEY في إعدادات Vercel."
      });
    }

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
        await new Promise(r => setTimeout(r, 700));
      } else {
        throw new Error(rapidData.msg || "فشل استخراج مسار الصوت.");
      }
    }

    if (!mp3Link) throw new Error("استغرق تحويل الصوت وقتاً طويلاً.");

    const audioRes = await fetch(mp3Link, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Referer": "https://youtube-mp36.p.rapidapi.com/"
      }
    });
    if (!audioRes.ok) throw new Error("تعذر تحميل ملف الـ MP3.");
    const arrayBuffer = await audioRes.arrayBuffer();

    let lastErr = "";

    // أ) التفريغ السريع عبر Groq Whisper
    if (hasGroq) {
      const maxBytesGroq = 10 * 1024 * 1024;
      const safeBuffer = arrayBuffer.byteLength > maxBytesGroq ? arrayBuffer.slice(0, maxBytesGroq) : arrayBuffer;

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
              de: (seg.text || "").trim(), ar: "", fr: "", en: "", es: ""
            })).filter(s => s.de);

            return res.status(200).json({ source: `groq_${whisperModel}`, subtitles });
          }
          lastErr = groqData?.error?.message || "خطأ في Groq Whisper";
        } catch (e) { lastErr = e.message; }
      }
    }

    // ب) التفريغ الصوتي فائق السرعة عبر Google AI Studio (بأحدث نماذج حسابك المخصصة للصوت)
    if (hasGemini) {
      // تقليص الحجم إلى 3.5MB كحد أقصى لضمان الاستجابة في أقل من 4 ثوانٍ دون انتهاء مهلة Vercel
      const maxGeminiBytes = 3.5 * 1024 * 1024;
      const gemBuffer = arrayBuffer.byteLength > maxGeminiBytes ? arrayBuffer.slice(0, maxGeminiBytes) : arrayBuffer;
      const base64Audio = Buffer.from(gemBuffer).toString("base64");

      // إدراج النماذج المتخصصة بالصوت من حسابك في المقدمة
      const geminiAudioModels = [
        "gemini-flash-latest",
        "gemini-3.8-flash",
        "gemini-flash-lite-latest",
        "gemini-transcribe-1",
        "gemini-3.5-transcribe"
      ];


      const audioPrompt = `Transcribe this German audio file into timestamped sentences.
Output STRICT JSON ONLY:
{
  "subtitles": [
    {"start": 0, "duration": 4, "de": "Exact German sentence"}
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
              generationConfig: { responseMimeType: "application/json", temperature: 0.1 }
            })
          });

          const gData = await gRes.json();
          const rawText = gData?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (gRes.ok && rawText) {
            let segs = [];
            try {
              const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
              const parsed = JSON.parse(cleaned);
              segs = Array.isArray(parsed) ? parsed : (parsed.subtitles || parsed.segments || []);
            } catch {
              segs = rawText.split(/(?<=[.!?])\s+|\n+/).filter(Boolean).map((line, i) => ({
                start: i * 4, duration: 4, de: line.trim()
              }));
            }

            if (segs.length > 0) {
              const subtitles = segs.map((seg, idx) => {
                const st = parseFloat(seg.start ?? idx * 4);
                const dur = parseFloat(seg.duration ?? 4);
                return {
                  index: idx,
                  start: Math.round(st),
                  duration: Math.max(2, Math.round(dur)),
                  timeLabel: `${Math.floor(st / 60)}:${String(Math.floor(st % 60)).padStart(2, "0")}`,
                  de: (seg.de || seg.text || "").trim(), ar: "", fr: "", en: "", es: ""
                };
              }).filter(s => s.de);

              if (subtitles.length) {
                return res.status(200).json({ source: `gemini_${gm}`, subtitles });
              }
            }
          }
          lastErr = gData?.error?.message || `Gemini HTTP ${gRes.status}`;
        } catch (e) { lastErr = e.message; }
      }
    }

    throw new Error(lastErr || "تعذر تفريغ صوت الفيديو.");
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
