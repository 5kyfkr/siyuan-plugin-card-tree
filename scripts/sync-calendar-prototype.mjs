// Keep the double-clickable HTML self-contained while sharing the preview calendar.
import {readFile, writeFile} from "node:fs/promises";

const file = new URL("../calendar-prototype.html", import.meta.url);
let html = await readFile(file, "utf8");
for (const source of ["preview/calendar.css", "src/calendar-prototype.js"]) {
    const start = `/* BEGIN ${source} */`;
    const end = `/* END ${source} */`;
    const from = html.indexOf(start);
    const to = html.indexOf(end);
    if (from < 0 || to < from) throw new Error(`Missing template markers for ${source}`);
    const content = await readFile(new URL("../" + source, import.meta.url), "utf8");
    html = html.slice(0, from + start.length) + "\n" + content.trimEnd() + "\n" + html.slice(to);
}
const css = await readFile(new URL("../preview/calendar.css", import.meta.url), "utf8");
const cssStart = "/* BEGIN preview/calendar.css */";
const cssEnd = "/* END preview/calendar.css */";
const sourceCss = await readFile(new URL("../src/index.css", import.meta.url), "utf8");
const sourceStart = sourceCss.indexOf(cssStart);
const sourceEnd = sourceCss.indexOf(cssEnd);
if (sourceStart < 0 || sourceEnd < sourceStart) throw new Error("Missing calendar styles in src/index.css");
const sourceCalendarCss = sourceCss.slice(sourceStart + cssStart.length, sourceEnd).trim();
if (sourceCalendarCss !== css.trim()) throw new Error("src/index.css and preview/calendar.css have drifted");
const from = html.indexOf(cssStart);
const to = html.indexOf(cssEnd);
if (from < 0 || to < from) throw new Error("Missing calendar style markers in calendar-prototype.html");
html = html.slice(0, from + cssStart.length) + "\n" + css + html.slice(to);
await writeFile(file, html);
