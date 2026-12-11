// build.mjs — يُنفَّذ تلقائياً على Vercel: يحقن وحدة المزامنة في index.html دون أي تعديل يدوي
import { mkdirSync, copyFileSync, readFileSync, writeFileSync, existsSync } from "fs";

if (!existsSync("index.html")) throw new Error("index.html غير موجود في جذر المشروع!");
if (!existsSync("video-sync.js")) throw new Error("video-sync.js غير موجود في جذر المشروع!");

mkdirSync("public", { recursive: true });
let html = readFileSync("index.html", "utf8");
if (!html.includes("</body>")) throw new Error("index.html لا يحتوي </body>");
if (!html.includes("video-sync.js")) {
  html = html.replace("</body>", '  <script src="video-sync.js"></script>\n</body>');
}
writeFileSync("public/index.html", html);
copyFileSync("video-sync.js", "public/video-sync.js");
console.log("✅ DeutschMaster build OK — REAL SYNC module injected.");
