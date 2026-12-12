export default async function handler(req, res) {
  const { v } = req.query;
  if (!v) return res.status(400).json({ error: "Missing video id" });

  try {
    // 1. جلب كود صفحة الفيديو من يوتيوب مباشرة كمتصفح عادي
    const ytPageRes = await fetch(`https://www.youtube.com/watch?v=${v}`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept-Language": "de-DE,de;q=0.9,en;q=0.8"
      }
    });
    const html = await ytPageRes.text();

    // 2. استخراج مسار ملف الترجمة الرسمي
    const match = html.match(/"captionTracks":\s*(\[.*?\])/);
    if (!match) {
      return res.status(404).json({ error: "No captions found for this video" });
    }

    const tracks = JSON.parse(match[1]);
    const track = tracks.find(t => t.languageCode === "de") || tracks[0];

    // 3. جلب ملف الترجمة الفعلي بصيغة XML
    const xmlRes = await fetch(track.baseUrl);
    const xml = await xmlRes.text();

    // 4. استخراج الجمل وتوقيتها بدقة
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

    res.setHeader("Access-Control-Allow-Origin", "*");
    return res.status(200).json({ subtitles });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
