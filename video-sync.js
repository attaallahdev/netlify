/* ============================================================
   DeutschMaster — REAL SYNC MODULE (video-sync.js)
   يُحمَّل بعد السكربت الأصلي فيستبدل دوال الفيديو تلقائياً.
   التوقيت مصدره يوتيوب فقط — الذكاء الاصطناعي يترجم ولا يختلق.
   ============================================================ */

/* تنظيف السجل القديم من النصوص المختلقة */
try { videoHistory = videoHistory.filter(v => v.realTiming); localStorage.setItem("dm_vid_history_v1", JSON.stringify(videoHistory)); } catch (e) {}

let vidTranslateToken = 0, lastUserScrollTs = 0;
["wheel", "touchmove"].forEach(ev => window.addEventListener(ev, () => lastUserScrollTs = Date.now(), { passive: true }));
const fmtTime = s => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

async function gtxTranslateBatch(lines, tl) {
  try {
    const res = await fetch(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=de&tl=${tl}&dt=t&q=${encodeURIComponent(lines.join("\n"))}`);
    if (res.ok) {
      const data = await res.json();
      const out = (data[0] || []).map(x => x?.[0] || "").join("").split("\n").map(s => s.trim());
      if (out.length === lines.length && out.every(Boolean)) return out;
    }
  } catch (e) {}
  const out = []; for (const l of lines) out.push(await gtxTranslate(l, tl)); return out;
}

function buildWordTimes(s) {
  if (!Array.isArray(s.words) || s.words.length < 3) return null;
  const segs = s.words.map(w => ({ t: w.t, len: (w.w || "").length }));
  const total = segs.reduce((a, x) => a + x.len, 0) || 1, deLen = (s.de || "").length || 1;
  const times = []; let charIdx = 0, si = 0, acc = 0;
  for (const tok of (s.de || "").split(/\s+/)) {
    const target = (charIdx / deLen) * total;
    while (si < segs.length - 1 && acc + segs[si].len <= target) { acc += segs[si].len; si++; }
    times.push(segs[si].t); charIdx += tok.length + 1;
  }
  return times;
}

function updateCardTranslations(i) {
  if (vidSubDisplay !== "both") return;
  const s = currentVideoData?.subtitles?.[i]; if (!s) return;
  const slot = document.querySelector(`#vsub-${i} .trans-slot`); if (!slot) return;
  slot.innerHTML = ""; slot.appendChild(makeTransNode(s.fr, s.en, s.ar, s.es, true));
}

async function translateSubtitlesInBackground() {
  const my = ++vidTranslateToken, data = currentVideoData;
  const subs = data?.subtitles || [];
  const need = subs.filter(s => !s.ar || !s.fr || !s.en || !s.es);
  if (!need.length) return;
  const chunks = []; let cur = [], len = 0;
  for (const s of need) {
    const L = (s.de || "").length;
    if (cur.length >= 12 || len + L > 900) { chunks.push(cur); cur = []; len = 0; }
    cur.push(s); len += L;
  }
  if (cur.length) chunks.push(cur);
  let done = 0;
  for (const ch of chunks) {
    if (my !== vidTranslateToken || currentVideoData !== data) return;
    const lines = ch.map(s => s.de);
    const [ar, fr, en, es] = await Promise.all([
      gtxTranslateBatch(lines, "ar"), gtxTranslateBatch(lines, "fr"),
      gtxTranslateBatch(lines, "en"), gtxTranslateBatch(lines, "es")
    ]);
    ch.forEach((s, i) => { s.ar = s.ar || ar[i] || ""; s.fr = s.fr || fr[i] || ""; s.en = s.en || en[i] || ""; s.es = s.es || es[i] || ""; updateCardTranslations(s.index); });
    done += ch.length; showStatus(`⏳ ترجمة ${done}/${need.length} جملة...`);
  }
  if (my === vidTranslateToken) { showStatus("✅ اكتملت الترجمة بتوقيتات حقيقية."); setTimeout(() => showStatus(""), 2500); saveVideoToHistory(data); }
}

function buildFallbackKeyPoints() {
  const subs = currentVideoData?.subtitles || [];
  if (!subs.length) { currentVideoData.keyPoints = []; return; }
  const n = Math.min(6, subs.length), pts = [];
  for (let i = 0; i < n; i++) { const s = subs[Math.floor(i * subs.length / n)]; pts.push({ time: s.timeLabel, seconds: s.start, summary: (s.de || "").slice(0, 70) }); }
  currentVideoData.keyPoints = pts;
}

async function generateSummaryFromRealSubs() {
  const data = currentVideoData;
  if (!getApiKey() || !data?.subtitles?.length) return;
  try {
    const transcript = data.subtitles.map(s => `[${s.index}] ${s.de}`).join("\n").slice(0, 12000);
    const res = await callSmartEngine(`Transcription RÉELLE d'une vidéo allemande:\n${transcript}\nRésume fidèlement UNIQUEMENT d'après ce texte. JSON: {"summary":"ملخص بالعربية ثم résumé en français","keyPoints":[{"index":N,"summary":"..."}]} (5-7 keyPoints, "index" = numéro du segment entre crochets).`);
    if (currentVideoData !== data) return;
    if (res?.summary) data.summaryAi = res.summary;
    const kp = (res?.keyPoints || []).map(k => { const s = data.subtitles[k.index]; return s ? { time: s.timeLabel, seconds: s.start, summary: k.summary } : null; }).filter(Boolean);
    if (kp.length) data.keyPoints = kp;
    saveVideoToHistory(data);
  } catch (e) {}
}

function saveVideoToHistory(vid) {
  if (!vid?.videoId) return;
  videoHistory = videoHistory.filter(x => x.videoId !== vid.videoId);
  videoHistory.unshift({ ...vid });
  if (videoHistory.length > 25) videoHistory.length = 25;
  const persist = () => { try { localStorage.setItem("dm_vid_history_v1", JSON.stringify(videoHistory)); return true; } catch (e) { return false; } };
  if (!persist()) {
    videoHistory.forEach((v, i) => { if (i > 4) { v.subtitles = []; v.summaryAi = ""; v.keyPoints = []; } else if (v.subtitles) v.subtitles = v.subtitles.map(({ words, ...r }) => r); });
    persist();
  }
  renderVideoHistory();
}

function renderVideoHistory() {
  const sec = document.getElementById("vid-history-section"), box = document.getElementById("vid-history-list"); box.innerHTML = ""; sec.classList.toggle("hidden", !videoHistory.length);
  videoHistory.forEach((v, idx) => {
    const d = document.createElement("div"); d.className = "doc-card";
    const thUrl = v.thumbnailUrl || `https://img.youtube.com/vi/${v.videoId}/mqdefault.jpg`;
    d.innerHTML = `<div style="display:flex;align-items:center;gap:10px;flex:1;overflow:hidden"><img src="${escapeHtml(thUrl)}" style="width:86px;height:52px;border-radius:10px;object-fit:cover;flex-shrink:0" /><div style="overflow:hidden"><strong style="font-size:13px">${escapeHtml(v.title)}</strong><div style="font-size:11px;color:var(--muted)">${v.subtitles?.length || 0} phrases</div></div></div>`;
    const del = document.createElement("button"); del.className = "icon-btn"; del.textContent = "🗑️";
    del.onclick = e => { e.stopPropagation(); videoHistory.splice(idx, 1); localStorage.setItem("dm_vid_history_v1", JSON.stringify(videoHistory)); renderVideoHistory(); };
    d.appendChild(del);
    d.onclick = () => { if (v.subtitles?.length) { currentVideoData = { ...v }; openVideoPlayer(); translateSubtitlesInBackground(); } else { document.getElementById("yt-url-input").value = `https://www.youtube.com/watch?v=${v.videoId}`; importYouTubeVideo(); } };
    box.appendChild(d);
  });
}

async function importYouTubeVideo() {
  showError("");
  const url = document.getElementById("yt-url-input").value.trim(), vidId = extractYtId(url);
  if (!vidId) { showError("Lien YouTube invalide."); return; }
  showStatus("⏳ جلب الترجمة الأصلية من يوتيوب (توقيت حقيقي)...");
  let title = "Vidéo YouTube", thumb = `https://img.youtube.com/vi/${vidId}/hqdefault.jpg`;
  try { const oe = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent("https://www.youtube.com/watch?v=" + vidId)}&format=json`); if (oe.ok) { const d = await oe.json(); title = d.title || title; thumb = d.thumbnail_url || thumb; } } catch (e) {}
  let subs = [], source = "none", errInfo = "";
  try {
    const r = await fetch(`/api/yt-subs?v=${vidId}&lang=de`);
    const d = await r.json();
    if (r.ok && Array.isArray(d.subtitles) && d.subtitles.length) { subs = d.subtitles; source = d.kind === "asr" ? "auto" : "official"; }
    else errInfo = d?.message || d?.error || `HTTP ${r.status}`;
  } catch (e) { errInfo = e.message; }
  currentVideoData = { videoId: vidId, title, thumbnailUrl: thumb, summaryAi: "", keyPoints: [], subtitles: subs, subsSource: source, realTiming: subs.length > 0 };
  buildFallbackKeyPoints();
  saveVideoToHistory(currentVideoData);
  openVideoPlayer();
  showStatus("");
  if (subs.length) { translateSubtitlesInBackground(); generateSummaryFromRealSubs(); }
  else {
    showError("⚠️ " + (errInfo || "لا توجد ترجمة لهذا الفيديو") + " — في يوتيوب افتح «Afficher la transcription»، انسخ النص بالتوقيتات والصقه هنا.");
    document.getElementById("vid-paste-sub-backdrop").classList.add("open");
  }
}

function createYtPlayer() {
  const mount = document.getElementById("yt-player-mount");
  mount.innerHTML = `<div id="yt-iframe-target"></div>`;
  if (window.YT?.Player) {
    try { ytPlayer?.destroy?.(); } catch (e) {}
    ytPlayer = new YT.Player("yt-iframe-target", {
      videoId: currentVideoData.videoId,
      playerVars: { autoplay: 1, playsinline: 1, rel: 0, origin: location.origin },
      events: {
        onReady: e => { try { e.target.unloadModule?.("captions"); } catch (er) {} try { e.target.setOption?.("captions", "track", {}); } catch (er) {} try { e.target.playVideo(); } catch (er) {} },
        onStateChange: e => { document.getElementById("vid-play-btn").textContent = e.data === 1 ? "⏸" : "▶"; }
      }
    });
  } else {
    window.onYouTubeIframeAPIReady = () => createYtPlayer();
    mount.innerHTML = `<iframe src="https://www.youtube.com/embed/${currentVideoData.videoId}?autoplay=1&enablejsapi=1&playsinline=1&rel=0" allow="autoplay; encrypted-media" allowfullscreen></iframe>`;
  }
}

function openVideoPlayer() {
  document.getElementById("video-feed-view").classList.add("hidden");
  document.getElementById("video-player-view").classList.remove("hidden");
  document.getElementById("vid-title-bar").textContent = currentVideoData.title;
  vidActiveSubIdx = 0; vidRepeatDone = 0;
  createYtPlayer(); renderVideoSubtitles(); startYtSyncTimer();
}

function exitVideoPlayer() {
  clearInterval(ytSyncInt); vidTranslateToken++;
  try { ytPlayer?.stopVideo?.(); ytPlayer?.destroy?.(); ytPlayer = null; } catch (e) {}
  document.getElementById("video-player-view").classList.add("hidden");
  document.getElementById("video-feed-view").classList.remove("hidden");
  renderVideoHistory();
}

function setActiveCue(idx) {
  const prev = document.getElementById("vsub-" + vidActiveSubIdx);
  prev?.classList.remove("active");
  prev?.querySelectorAll(".karaoke-word.spoken").forEach(w => w.classList.remove("spoken"));
  vidActiveSubIdx = idx;
  const subs = currentVideoData.subtitles || [];
  document.getElementById("vid-sub-counter").textContent = subs.length ? `${idx + 1}/${subs.length}` : "0/0";
  const el = document.getElementById("vsub-" + idx);
  el?.classList.add("active");
  if (blindMode && subs[idx]) renderBlindCard(subs[idx]);
  if (el && Date.now() - lastUserScrollTs > 4000) el.scrollIntoView({ behavior: "smooth", block: "center" });
}

function startYtSyncTimer() {
  clearInterval(ytSyncInt);
  ytSyncInt = setInterval(() => {
    if (!ytPlayer?.getCurrentTime || !currentVideoData) return;
    const cur = ytPlayer.getCurrentTime(), dur = ytPlayer.getDuration ? ytPlayer.getDuration() : 0;
    document.getElementById("vid-time-txt").textContent = fmtTime(cur);
    document.getElementById("vid-progress-fill").style.width = dur ? `${Math.min(100, (cur / dur) * 100)}%` : "0%";
    const subs = currentVideoData.subtitles || [];
    if (!subs.length) return;
    let idx = -1;
    for (let i = 0; i < subs.length; i++) {
      const next = subs[i + 1] ? subs[i + 1].start : (subs[i].start + (subs[i].duration || 5));
      if (cur >= subs[i].start && cur < next) { idx = i; break; }
    }
    if (idx === -1 && cur >= subs[subs.length - 1].start) idx = subs.length - 1;
    if (idx === -1) return;
    if (idx !== vidActiveSubIdx) {
      const lim = vidRepeatTarget === "INF" ? Infinity : (parseInt(vidRepeatTarget) || 1);
      if (idx < vidActiveSubIdx || idx > vidActiveSubIdx + 1) vidRepeatDone = 0;
      else if (lim > 1 && vidRepeatDone + 1 < lim) { vidRepeatDone++; try { ytPlayer.seekTo(subs[vidActiveSubIdx].start, true); } catch (e) {} return; }
      vidRepeatDone = 0;
      setActiveCue(idx);
    }
    if (document.getElementById("chk-karaoke")?.checked) {
      const s = subs[vidActiveSubIdx];
      const words = document.querySelectorAll(`#vsub-${vidActiveSubIdx} .karaoke-word`);
      if (!words.length) return;
      if (words[0].dataset.t !== undefined) words.forEach(w => w.classList.toggle("spoken", cur >= parseFloat(w.dataset.t)));
      else { const upto = Math.floor(Math.max(0, Math.min(1, (cur - s.start) / Math.max(0.5, s.duration || 4))) * words.length); words.forEach((w, wi) => w.classList.toggle("spoken", wi < upto)); }
    }
  }, 120);
}

function renderVideoSubtitles() {
  if (!currentVideoData) return;
  const box = document.getElementById("video-subs-container"); box.innerHTML = "";
  const subs = currentVideoData.subtitles || [];
  document.getElementById("vid-sub-counter").textContent = subs.length ? `${vidActiveSubIdx + 1}/${subs.length}` : "0/0";
  if (!subs.length) {
    box.innerHTML = `<div class="card" style="text-align:center;color:var(--muted)">لا توجد ترجمة لهذا الفيديو بعد.<br><small>في يوتيوب: «Afficher la transcription» → انسخ الكل بالتوقيتات → الصق هنا.</small><br><button class="dock-icon-btn" style="margin-top:10px" onclick="document.getElementById('vid-paste-sub-backdrop').classList.add('open')">📋 لصق النص مع التوقيتات</button></div>`;
    return;
  }
  const src = currentVideoData.subsSource;
  const badge = src === "official" ? "✅ Sous-titres officiels YouTube — timing réel" : src === "auto" ? "✅ Sous-titres auto YouTube — timing réel" : src === "pasted-timed" ? "📋 Transcription collée — timing réel" : src === "pasted-approx" ? "⚠️ Timing approximatif (texte sans horodatage)" : "";
  if (badge) { const b = document.createElement("div"); b.style.cssText = "font-size:11.5px;font-weight:700;color:var(--muted);text-align:center;margin-bottom:8px"; b.textContent = badge; box.appendChild(b); }
  if (blindMode && subs[vidActiveSubIdx]) renderBlindCard(subs[vidActiveSubIdx]);
  if (vidSubDisplay === "hide") return;
  subs.forEach((s, idx) => {
    const card = document.createElement("div");
    card.className = "sub-card" + (idx === vidActiveSubIdx ? " active" : ""); card.id = "vsub-" + idx;
    card.innerHTML = `<div style="display:flex;justify-content:space-between;font-size:11px;color:var(--muted);font-weight:700;margin-bottom:4px"><span>⏱️ ${s.timeLabel || fmtTime(s.start)}</span><span>🔊</span></div>`;
    const deWrap = document.createElement("div"); deWrap.style.cssText = "font-size:16px;font-weight:700;line-height:1.5";
    const wt = buildWordTimes(s);
    (s.de || "").split(/\s+/).forEach((tok, ti) => {
      const sp = document.createElement("span"); sp.className = "karaoke-word"; sp.textContent = tok + " ";
      if (wt) sp.dataset.t = wt[ti];
      const cw = tok.replace(/^[«"'(„]+|[.,!?;:»"')“]+$/g, "");
      sp.onclick = e => { e.stopPropagation(); try { ytPlayer?.pauseVideo?.(); } catch (er) {} openWordSheet({ w: cw, ex: s.de, exAr: s.ar, exFr: s.fr, exEn: s.en, exEs: s.es }, true); };
      deWrap.appendChild(sp);
    });
    card.appendChild(deWrap);
    if (vidSubDisplay === "both") {
      const slot = document.createElement("div"); slot.className = "trans-slot";
      slot.style.cssText = "margin-top:6px;font-size:13px;color:var(--muted)";
      if (s.fr || s.en || s.ar || s.es) slot.appendChild(makeTransNode(s.fr, s.en, s.ar, s.es, true));
      card.appendChild(slot);
    }
    card.onclick = () => {
      vidActiveSubIdx = idx; vidRepeatDone = 0; renderVideoSubtitles();
      if (ytPlayer?.seekTo) { cancelSpeechSafe(); ytPlayer.seekTo(s.start, true); ytPlayer.playVideo(); }
      else speakAll4LanguagesWithLoop(s.de, s);
    };
    box.appendChild(card);
  });
}

function parseTimedText(raw) {
  const out = [];
  const srtRe = /(\d{1,2}):(\d{2}):(\d{2})[.,](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[.,](\d{1,3})/;
  const blocks = raw.split(/\r?\n\r?\n+/); let isSrt = false;
  for (const b of blocks) {
    const m = b.match(srtRe);
    if (m) {
      isSrt = true;
      const start = +m[1] * 3600 + +m[2] * 60 + +m[3] + (+m[4] || 0) / 1000;
      const end = +m[5] * 3600 + +m[6] * 60 + +m[7] + (+m[8] || 0) / 1000;
      const text = b.split(/\r?\n/).filter(l => !srtRe.test(l) && !/^\d+$/.test(l.trim()) && !/^WEBVTT/i.test(l)).join(" ").trim();
      if (text) out.push({ start, duration: Math.max(0.8, end - start), de: text });
    }
  }
  if (isSrt && out.length) return out;
  const tsRe = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
  const inlineRe = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s+(.*)$/;
  const secOf = m => m[3] !== undefined ? +m[1] * 3600 + +m[2] * 60 + +m[3] : +m[1] * 60 + +m[2];
  let pending = null;
  for (let l of raw.split(/\r?\n/).map(x => x.trim()).filter(Boolean)) {
    if (/^WEBVTT/i.test(l) || /^\d+$/.test(l)) continue;
    l = l.replace(/^\[(\d{1,2}:\d{2}(?::\d{2})?)\]/, "$1");
    const t = l.match(tsRe);
    if (t) { pending = secOf(t); continue; }
    const inl = l.match(inlineRe);
    if (inl && inl[4].trim()) { out.push({ start: secOf(inl), de: inl[4].trim() }); pending = null; continue; }
    if (pending !== null) { out.push({ start: pending, de: l }); pending = null; }
    else out.push({ start: null, de: l });
  }
  return out;
}

function applyPastedVideoSubs() {
  const raw = document.getElementById("vid-paste-sub-txt").value.trim();
  if (!raw || !currentVideoData) return;
  const parsed = parseTimedText(raw);
  if (!parsed.length) { showError("لم يتم التعرف على أي نص."); return; }
  const anyTiming = parsed.some(p => p.start !== null);
  let subs;
  if (anyTiming) {
    let last = 0;
    subs = parsed.map(p => { const start = p.start !== null ? p.start : last; last = start + (p.duration || 3); return { ...p, start }; });
    subs.sort((a, b) => a.start - b.start);
    subs.forEach((s, i) => { s.duration = s.duration || Math.min(8, Math.max(1.2, (subs[i + 1]?.start ?? s.start + 4) - s.start)); });
  } else {
    subs = parsed.map((p, i) => ({ start: i * 5, duration: 5, de: p.de }));
  }
  subs.forEach((s, i) => { s.index = i; s.timeLabel = fmtTime(s.start); s.ar = ""; s.fr = ""; s.en = ""; s.es = ""; });
  currentVideoData.subtitles = subs;
  currentVideoData.subsSource = anyTiming ? "pasted-timed" : "pasted-approx";
  currentVideoData.realTiming = anyTiming;
  buildFallbackKeyPoints();
  vidActiveSubIdx = 0; vidRepeatDone = 0;
  closeModal("vid-paste-sub-backdrop");
  renderVideoSubtitles();
  saveVideoToHistory(currentVideoData);
  showError(anyTiming ? "" : "⚠️ النص بدون توقيتات — المزامنة تقريبية. الصق نصاً يحتوي توقيتات (0:02 ...) لدقة كاملة.");
  translateSubtitlesInBackground();
}
