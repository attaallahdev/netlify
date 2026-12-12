import { YoutubeTranscript } from 'youtube-transcript';

export default async function handler(req, res) {
  const { v } = req.query;
  if (!v) return res.status(400).json({ error: "Missing video id" });

  try {
    // جلب الترجمة الألمانية الفعلية المنطوقة
    const transcript = await YoutubeTranscript.fetchTranscript(v, { lang: 'de' })
      .catch(() => YoutubeTranscript.fetchTranscript(v)); // محاولة بأي لغة إذا لم تكن 'de' صريحة

    if (!transcript || !transcript.length) {
      return res.status(404).json({ error: "No transcript found" });
    }

    const subtitles = transcript.map((item, index) => ({
      index,
      start: Math.round(item.offset / 1000),
      duration: Math.round(item.duration / 1000) || 4,
      timeLabel: `${Math.floor(item.offset / 60000)}:${String(Math.floor((item.offset % 60000) / 1000)).padStart(2, "0")}`,
      de: item.text.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"'),
      ar: "",
      fr: "",
      en: "",
      es: ""
    }));

    return res.status(200).json({ subtitles });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}
