// Колода и текст выступления из одного источника. Числа берутся из talk/data.json (его пишет talk_data.py).
// usage: node build_talk.js <skillDir> <outPptx> <outScriptMd>
const fs = require("fs");
const path = require("path");
const pptxgen = require("pptxgenjs");
const [skillDir, outPptx, outMd] = process.argv.slice(2);
const { applyTheme } = require(path.join(skillDir, "scripts", "apply_theme.js"));
const D = JSON.parse(fs.readFileSync(path.join(__dirname, "data.json"), "utf8"));

const THEME = {
  name: "Schet",
  headFontFace: "Arial",
  bodyFontFace: "Arial",
  colors: {
    dk1: "151B2B", lt1: "FFFFFF", dk2: "5B6475", lt2: "F1F3F8",
    accent1: "E4572E", // гексагон
    accent2: "1F8A7A", // простой
    accent3: "F2B134", // экстраполяция, акцент на тёмном
    accent4: "2E3445", accent5: "9AA3B5", accent6: "C9CFDB",
    hlink: "1F8A7A", folHlink: "5B6475",
  },
};
const H = THEME.colors;
const MONO = "Courier New";
const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE"; // 13.33 x 7.5
pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };
pres.title = "ИИ не отменяет архитектуру. Он выставляет за неё счёт";
const C = pres.SchemeColor;

const PAPER = "F7F8FB", EDGE = "E3E7EF", STRIPE = "F3F5F9";
const BRAND = "4F46E5", TINT = "EEF0FE", CORAL_T = "FDECE6";
const QR = path.join(__dirname, "qr-measured-arch.png");
const CRITIC_TAG = { "Возражение: Claude дорогой и умный": "НЕ ПОКАЗАТЕЛЬНО", "Возражение: код в гексагоне лучше": "НЕ СОГЛАСЕН", "Возражение: окупится на длинной дистанции": "НЕПРАВДА" };
const num = (c) => ({ x: 12.2, y: 6.95, w: 0.6, h: 0.3, fontSize: 10, color: c || H.dk2, align: "right" });
pres.defineSlideMaster({
  title: "DARK_TITLE", background: { color: PAPER },
  objects: [
    { placeholder: { options: { name: "title", type: "title", x: 0.9, y: 1.7, w: 9.6, h: 2.3, fontSize: 44, bold: true, color: C.text1, valign: "top", align: "left", margin: 0 }, text: "" } },
    { placeholder: { options: { name: "body", type: "body", x: 0.9, y: 4.35, w: 9.0, h: 1.5, fontSize: 20, color: C.text2, valign: "top", align: "left", margin: 0 }, text: "" } },
  ],
});
pres.defineSlideMaster({
  title: "CONTENT", background: { color: PAPER },
  objects: [
    { placeholder: { options: { name: "title", type: "title", x: 0.6, y: 0.62, w: 12.1, h: 0.98, fontSize: 28, bold: true, color: C.text1, valign: "top", align: "left", margin: 0 }, text: "" } },
  ],
  slideNumber: num(),
});
pres.defineSlideMaster({
  title: "STATEMENT", background: { color: "FFFFFF" },
  objects: [
    { placeholder: { options: { name: "title", type: "title", x: 1.1, y: 1.5, w: 11.1, h: 3.2, fontSize: 42, bold: true, color: C.text1, valign: "middle", align: "left", margin: 0 }, text: "" } },
    { placeholder: { options: { name: "body", type: "body", x: 1.1, y: 4.9, w: 11.1, h: 1.2, fontSize: 22, color: C.text2, valign: "top", align: "left", margin: 0 }, text: "" } },
  ],
  slideNumber: num(),
});
pres.defineSlideMaster({
  title: "CRITIC", background: { color: "FFFFFF" },
  objects: [
    { placeholder: { options: { name: "title", type: "title", x: 1.6, y: 1.95, w: 10.1, h: 2.7, fontSize: 38, bold: true, color: C.text1, valign: "middle", align: "left", margin: 0 }, text: "" } },
    { placeholder: { options: { name: "body", type: "body", x: 2.5, y: 5.4, w: 9.8, h: 1.2, fontSize: 20, color: C.text2, valign: "top", align: "left", margin: 0 }, text: "" } },
  ],
  slideNumber: num(),
});
pres.defineSlideMaster({
  title: "FINAL", background: { color: PAPER },
  objects: [
    { placeholder: { options: { name: "title", type: "title", x: 0.9, y: 1.05, w: 7.3, h: 0.9, fontSize: 40, bold: true, color: C.text1, valign: "top", align: "left", margin: 0 }, text: "" } },
    { placeholder: { options: { name: "body", type: "body", x: 0.9, y: 2.05, w: 7.3, h: 0.6, fontSize: 22, color: C.text2, valign: "top", align: "left", margin: 0 }, text: "" } },
  ],
});

const CODE = JSON.parse(fs.readFileSync(path.join(__dirname, "code_slides.json"), "utf8"));
// слайды 16 и 19: файлы и строки кода на одно изменение, talk/spread_share.py -> spread_share.json
const SPREAD = JSON.parse(fs.readFileSync(path.join(__dirname, "spread_share.json"), "utf8"));
const script = [];
let curSection = null;
const txt = (s, t, o) => s.addText(t, Object.assign({ isTextBox: true, margin: 0, valign: "top", color: C.text1, fontSize: 18 }, o));
function pill(s, x, y, w, t, fill, color) {
  s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h: 0.42, rectRadius: 0.21, fill: { color: fill }, line: { type: "none" } });
  txt(s, t, { x, y, w, h: 0.42, fontSize: 12, bold: true, align: "center", valign: "middle", color, charSpacing: 2 });
}
function totalLine(s, t) {
  s.addShape(pres.shapes.LINE, { x: 1.0, y: 6.3, w: 11.3, h: 0, line: { color: H.dk2, width: 1, dashType: "dash" } });
  txt(s, t, { x: 1.0, y: 6.42, w: 11.0, h: 0.4, fontFace: MONO, fontSize: 15, bold: true, color: C.accent3 });
  return s;
}
function slide(master, section, title, notes, sub) {
  if (section !== curSection) { pres.addSection({ title: section }); curSection = section; }
  const s = pres.addSlide({ masterName: master, sectionTitle: section });
  if (master === "CRITIC") {
    const tag = CRITIC_TAG[section] || "КРИТИК";
    pill(s, 1.0, 0.95, 0.7 + tag.length * 0.15, tag, C.accent1, C.background1);
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 1.0, y: 1.65, w: 11.3, h: 3.3, rectRadius: 0.3, fill: { color: CORAL_T }, line: { type: "none" } });
    s.addShape(pres.shapes.RIGHT_TRIANGLE, { x: 1.7, y: 4.93, w: 0.6, h: 0.5, flipV: true, fill: { color: CORAL_T }, line: { type: "none" } });
  } else if (master === "CONTENT") {
    txt(s, section.toUpperCase(), { x: 0.6, y: 0.3, w: 12.1, h: 0.26, fontSize: 11, bold: true, color: BRAND, charSpacing: 2 });
  } else if (master === "STATEMENT") {
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 0.5, y: 0.5, w: 12.33, h: 6.3, rectRadius: 0.35, fill: { color: TINT }, line: { type: "none" } });
    txt(s, section.toUpperCase(), { x: 1.1, y: 1.0, w: 11.1, h: 0.3, fontSize: 12, bold: true, color: BRAND, charSpacing: 2 });
  } else if (master === "FINAL") {
    txt(s, section.toUpperCase(), { x: 0.9, y: 0.6, w: 7.2, h: 0.3, fontSize: 12, bold: true, color: BRAND, charSpacing: 2 });
  } else if (master === "DARK_TITLE") {
    [[4.8, "C7CCF3"], [3.5, "AEB5EE"], [2.2, "8F98E6"]].forEach(([d, c]) => s.addShape(pres.shapes.HEXAGON, { x: 11.9 - d / 2, y: 3.75 - (d * 0.87) / 2, w: d, h: d * 0.87, fill: { type: "none" }, line: { color: c, width: 1.5 } }));
  }
  s.addText(title, { placeholder: "title" });
  if (sub) s.addText(sub, { placeholder: "body" });
  s.addNotes(notes);
  script.push({ section, title, notes });
  return s;
}
const card = (s, x, y, w, h, color) => s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, rectRadius: 0.1, fill: { color: color || "FFFFFF" }, line: color ? { type: "none" } : { color: EDGE, width: 0.75 } });
function table(s, rows, o) {
  const head = rows[0].map((t) => ({ text: t, options: { bold: true, color: C.background1, fill: { color: C.text1 } } }));
  const body = rows.slice(1).map((r, i) => r.map((t, j) => ({ text: String(t), options: { color: C.text1, bold: (j === 0 && o.boldFirst !== false) || (o.boldCols || []).includes(j), fill: { color: i % 2 ? STRIPE : "FFFFFF" } } })));
  s.addTable([head, ...body], Object.assign({ fontSize: 15, border: { type: "none" }, margin: [0.07, 0.16, 0.07, 0.16], valign: "middle" }, o));
}
function extrap(s, basis) {
  s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 9.2, y: 6.83, w: 2.85, h: 0.42, rectRadius: 0.06, fill: { color: C.accent3 }, line: { type: "none" } });
  txt(s, "ЭКСТРАПОЛЯЦИЯ, НЕ ЗАМЕР", { x: 9.2, y: 6.83, w: 2.85, h: 0.42, fontSize: 12, bold: true, align: "center", valign: "middle" });
  txt(s, basis, { x: 0.6, y: 6.83, w: 8.4, h: 0.42, fontSize: 12, color: C.text2, valign: "middle" });
}
const foot = (s, t) => txt(s, t, { x: 0.6, y: 6.83, w: 11.4, h: 0.42, fontSize: 12, color: C.text2, valign: "middle" });
function stat(s, x, y, w, h, big, small, dark, bigSize) {
  card(s, x, y, w, h, dark ? C.text1 : undefined);
  txt(s, big, { x: x + 0.3, y: y + 0.12, w: w - 0.6, h: h * 0.5, fontFace: /^[а-яё]/i.test(big) ? undefined : MONO, fontSize: bigSize || 34, bold: true, color: dark ? C.accent3 : C.text1, valign: "middle" });
  txt(s, small, { x: x + 0.3, y: y + h * 0.6, w: w - 0.6, h: h * 0.36, fontSize: 15, color: dark ? C.background1 : C.text2 });
}
function rows(s, items, o) {
  const n = items.length, gap = 0.14, rh = Math.min(1.0, (o.h - gap * (n - 1)) / n);
  items.forEach((t, i) => {
    const y = o.y + i * (rh + gap);
    card(s, o.x, y, o.w, rh);
    txt(s, o.num ? o.num + "." + (i + 1) : String(i + 1).padStart(2, "0"), { x: o.x + 0.3, y, w: 0.6, h: rh, fontFace: MONO, fontSize: 18, bold: true, color: C.accent1, valign: "middle" });
    txt(s, t, { x: o.x + 1.0, y, w: o.w - 1.3, h: rh, fontSize: Math.min(o.fontSize || 20, 20), valign: "middle" });
  });
}
function bullets(s, items, o) {
  if (o.w >= 10) return rows(s, items, o);
  s.addText(items.map((t, i) => ({ text: t, options: { bullet: true, breakLine: i < items.length - 1, paraSpaceAfter: 10 } })),
    Object.assign({ isTextBox: true, margin: 0, valign: "top", color: C.text1, fontSize: 20 }, o));
}
function quote(s, x, y, w, h, t, color) {
  const chat = color === H.accent1 || color === H.accent2;
  if (!chat) {
    card(s, x, y, w, h);
    txt(s, "\u201C", { x: x + 0.3, y: y + 0.05, w: 0.8, h: 0.9, fontSize: 60, bold: true, color: color });
    txt(s, t, { x: x + 1.2, y: y + 0.1, w: w - 1.6, h: h - 0.2, fontSize: 20, italic: true, valign: "middle" });
    return;
  }
  const left = color === H.accent1, bw = w - 2.4, bx = left ? x + 1.0 : x + 1.4, ax = left ? x : x + w - 0.72;
  s.addShape(pres.shapes.OVAL, { x: ax, y: y + (h - 0.72) / 2, w: 0.72, h: 0.72, fill: { color: color }, line: { type: "none" } });
  s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: bx, y, w: bw, h, rectRadius: 0.22, fill: { color: left ? "FBE7E0" : "DDEFEB" }, line: { type: "none" } });
  txt(s, "«" + t + "»", { x: bx + 0.4, y: y + 0.08, w: bw - 0.8, h: h - 0.16, fontSize: 21, valign: "middle" });
}
function receipt(s, x, y, w, title, lines, total, fs = 15) {
  const h = 0.8 + lines.length * 0.5 + 1.0;
  s.addShape(pres.shapes.RECTANGLE, { x, y, w, h, fill: { color: "FFFFFF" }, line: { color: EDGE, width: 0.75 }, shadow: { type: "outer", color: "000000", opacity: 0.12, blur: 8, offset: 3, angle: 90 } });
  const dash = (yy) => s.addShape(pres.shapes.LINE, { x: x + 0.25, y: yy, w: w - 0.5, h: 0, line: { color: H.accent5, width: 1, dashType: "dash" } });
  txt(s, title, { x: x + 0.25, y: y + 0.2, w: w - 0.5, h: 0.35, fontFace: MONO, fontSize: 13, bold: true, color: C.text2 });
  dash(y + 0.65);
  lines.forEach(([k, v], i) => {
    const yy = y + 0.82 + i * 0.5;
    txt(s, k, { x: x + 0.25, y: yy, w: w - 0.5, h: 0.4, fontFace: MONO, fontSize: fs, valign: "middle" });
    txt(s, v, { x: x + 0.25, y: yy, w: w - 0.5, h: 0.4, fontFace: MONO, fontSize: fs, bold: true, align: "right", valign: "middle" });
  });
  const ty = y + 0.82 + lines.length * 0.5 + 0.1;
  dash(ty);
  txt(s, total[0], { x: x + 0.25, y: ty + 0.15, w: w - 0.5, h: 0.5, fontFace: MONO, fontSize: 16, bold: true, valign: "middle" });
  txt(s, total[1], { x: x + 0.25, y: ty + 0.15, w: w - 0.5, h: 0.5, fontFace: MONO, fontSize: 18, bold: true, color: C.accent1, align: "right", valign: "middle" });
}
function verdicts(s, items) {
  items.forEach(([n, lbl, head, note, dark], i) => {
    const y = 1.75 + i * 2.5;
    card(s, 0.6, y, 12.1, 2.3);
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 0.6, y, w: 3.5, h: 2.3, rectRadius: 0.1, fill: { color: dark ? C.text1 : TINT }, line: { type: "none" } });
    txt(s, n, { x: 0.8, y: y + 0.25, w: 3.1, h: 1.0, fontFace: MONO, fontSize: 40, bold: true, align: "center", valign: "middle", color: dark ? C.accent3 : BRAND });
    txt(s, lbl, { x: 0.8, y: y + 1.3, w: 3.1, h: 0.8, fontSize: 13, align: "center", color: dark ? C.background1 : C.text2 });
    txt(s, head, { x: 4.45, y: y + 0.25, w: 7.95, h: 1.1, fontSize: 25, bold: true, valign: "middle" });
    txt(s, note, { x: 4.45, y: y + 1.4, w: 7.95, h: 0.75, fontSize: 16, color: C.text2 });
  });
}
const V3 = [H.accent2, H.accent5, H.accent1];
// Свои подписи точек: [{ title: кусок заголовка графика, labels: [по рядам [по точкам строка|null]], pos, sz }]
const CUSTOM = [], SERFIX = [];
// русское число: ru(n, "файл", "файла", "файлов")
const ru = (n, one, few, many) => { const m10 = n % 10, m100 = n % 100; return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many; };
const nfmt = (x) => Math.round(x).toLocaleString("ru-RU").replace(/\u00A0|\u202F/g, " ");
const xesc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function customLabels(xml, spec) {
  let k = 0;
  const flags = '<c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/>';
  return xml.replace(/<c:ser>[\s\S]*?<\/c:ser>/g, (ser) => {
    const wh = spec.white && spec.white[k];
    const labs = spec.labels[k++];
    if (!labs) return ser;
    const d = labs.map((l, i) => (l == null ? `<c:dLbl><c:idx val="${i}"/><c:delete val="1"/></c:dLbl>`
      : `<c:dLbl><c:idx val="${i}"/><c:tx><c:rich><a:bodyPr/><a:lstStyle/>${l.split("\n").map((x, j) => `<a:p><a:r><a:rPr lang="ru-RU" sz="${(j ? spec.sz2 || spec.sz : spec.sz) * 100}" b="${j ? 0 : 1}"><a:solidFill><a:srgbClr val="${wh ? "FFFFFF" : j ? H.dk2 : H.dk1}"/></a:solidFill><a:latin typeface="+mn-lt"/></a:rPr><a:t>${xesc(x)}</a:t></a:r></a:p>`).join("")}</c:rich></c:tx><c:dLblPos val="${spec.pos}"/>${flags}</c:dLbl>`)).join("");
    return ser.replace("<c:dLbls>", "<c:dLbls>" + d);
  });
}
const chartBase = (o) => Object.assign({
  catAxisLabelColor: H.dk1, catAxisLabelFontSize: 13, catAxisLabelFontFace: "+mn-lt",
  valAxisLabelColor: H.dk2, valAxisLabelFontSize: 12, valAxisLabelFontFace: "+mn-lt",
  valGridLine: { color: "E1E5EC", size: 0.75 }, catGridLine: { style: "none" },
  showLegend: true, legendPos: "b", legendFontSize: 13, legendColor: H.dk1, legendFontFace: "+mn-lt",
  showTitle: true, titleFontSize: 14, titleColor: H.dk2, titleFontFace: "+mn-lt",
}, o);
const barOpts = (o) => chartBase(Object.assign({
  barDir: "col", barGrouping: "clustered", barGapWidthPct: 45,
  showValue: true, dataLabelPosition: "outEnd", dataLabelFontSize: 12, dataLabelColor: H.dk1, dataLabelFontFace: "+mn-lt",
  valAxisHidden: true, valGridLine: { style: "none" },
}, o));
const lineOpts = (o) => chartBase(Object.assign({ lineSize: 3, lineDataSymbolSize: 7 }, o));

// ---------- данные
const f = (x, n = 1) => (x == null ? "нет" : x.toFixed(n).replace(".", ","));
const VAR = ["simple", "free", "hex"];
const VNAME = { simple: "Простой", free: "На выбор агента", hex: "Гексагон" };
const STEPS = D.meta.steps;
const CL = ["opus-medium", "opus-high", "sonnet-medium", "sonnet-high"];
// Qwen4 35B с инструментами: секунды по шагам 00-10 (experiment/pi/results-pi.csv, все попытки шага). В data.json то же время
// округлено до 0,1 минуты, для шагов по 30-60 секунд это слишком грубо, поэтому отношения на слайдах 32 и 38 считаются по секундам.
const QWEN4_TOOLS_SEC = { simple: [186, 35, 66, 95, 45, 33, 105, 101, 153, 118, 144], free: [231, 84, 173, 267, 197, 103, 144, 145, 103, 220, 226], hex: [498, 129, 164, 184, 126, 62, 171, 191, 115, 534, 374] };
// Строки только в файлах кода (.ts/.js/.cjs/.sql, без тестов) после шага 10, вслепую: то же правило, что у числа файлов кода.
// Посчитано по git ls-tree HEAD каждого прогона; README, package.json и tsconfig сюда не входят.
const CODE_LINES = { "opus-medium": { simple: 685, free: 3086, hex: 6166 }, "opus-high": { simple: 863, free: 4286, hex: 7950 },
  "sonnet-medium": { simple: 623, free: 1285, hex: 2448 }, "sonnet-high": { simple: 760, free: 3821, hex: 5410 } };
// Тесты вслепую после шага 10, [файлов, строк] (файлы кода под TEST_RE, git ls-tree HEAD); у остальных прогонов Claude тестов нет.
const TESTS13 = { "opus-medium": { hex: [1, 1199] }, "opus-high": { hex: [6, 2288] } };
const OTHER = ["astra", "astra63", "sol", "qwen", "glm", "inkling", "qwen4l"];
const ALL = [...CL, ...OTHER];
const MONEY = ALL.filter((g) => g !== "inkling" && g !== "qwen4l");
const SHORT = { "opus-medium": "Opus ср.", "opus-high": "Opus выс.", "sonnet-medium": "Sonnet ср.", "sonnet-high": "Sonnet выс.", astra: "GPT 6.2 Astra", astra63: "GPT 6.3 Astra", sol: "GPT 6.2 Sol", qwen: "Qwen 4 Max", glm: "GLM 5.3 Flash", inkling: "Inkling (Strata)", qwen4l: "Qwen4 35B (pi)" };
const blind = (g) => (D.A_claude_blind.groups[g] || D.B_other_blind.groups[g]);
const bv = (g, v) => blind(g).variants[v];
const tv = (g, v) => D.D_tools.runs[g][v];
const RS = D.B_other_blind.ratio_summary_all_groups;
const rb = RS.blind.cost["hex/simple"], rt = RS.tools.cost["hex/simple"], rfb = RS.blind.cost["free/simple"];
const series3 = (groups, fn) => VAR.map((v) => ({ name: VNAME[v], labels: groups.map((g) => SHORT[g]), values: groups.map((g) => fn(g, v)) }));
const cum = (a) => a.reduce((r, x) => (r.push((r.length ? r[r.length - 1] : 0) + x), r), []);
const range = (xs, n = 1) => f(Math.min(...xs), n) + "–" + f(Math.max(...xs), n);
const med = (xs) => { const a = [...xs].sort((p, q) => p - q); const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const clRatio = CL.map((g) => blind(g).ratios.cost["hex/simple"]);
const clOut = CL.map((g) => blind(g).ratios.out["hex/simple"]);
const rbo = RS.blind.out["hex/simple"], rfbo = RS.blind.out["free/simple"], rto = RS.tools.out["hex/simple"];
const E = D.E_human_effort, F = D.F_payback, G = D.G_change_spread;
const PG = MONEY.filter((g) => F.groups[g] && F.groups[g].cost);

// ================================================================ Вступление
slide("DARK_TITLE", "Вступление", "ИИ не отменяет архитектуру.\nОн выставляет за неё счёт",
`Здравствуйте. Меня зовут Стас. Следующие сорок минут я буду рассказывать, как один спор в интернете довёл меня до эксперимента, который разросся гораздо сильнее, чем я планировал.

Сразу договоримся об одном правиле. Где я показываю замер, это замер. Где у меня версия, а не замер, я так и скажу.`,
[{ text: "Стас Выщепан", options: { bold: true, fontSize: 26, color: C.text1, breakLine: true } }, { text: "Независимый эксперт, архитектор программ, спикер, автор статей", options: {} }]);

{
  const s = slide("CONTENT", "Вступление", "Обо мне",
`Пару слов о себе, чтобы было понятно, откуда я это всё рассказываю.

Я восемнадцать лет в ИТ, архитектурой занимаюсь с двенадцатого года. Выступал на Pg Bootcamp, DotNext и TechWeek. Пишу статьи на Хабр про производительность, базы данных и архитектуру без лишней сложности.

Ещё я веду канал «Измеренная архитектура». Код на слайде, в конце покажу ещё раз.

И я сам работаю с агентами каждый день. Код руками я не писал уже два месяца.`);
  rows(s, ["18 лет в ИТ, занимаюсь архитектурой с 2012 года", "Выступаю на Pg Bootcamp, DotNext, TechWeek", "Пишу статьи на хабр про производительность,\nбазы данных и архитектуру без лишней сложности", "Веду канал «Измеренная архитектура»: t.me/measured_arch", "Использую ИИ-агентов, не писал код руками уже 2 месяца"], { x: 0.6, y: 1.8, w: 8.6, h: 4.9, fontSize: 19 });
  card(s, 9.5, 1.8, 3.2, 3.95);
  s.addImage({ path: QR, x: 9.85, y: 2.05, w: 2.5, h: 2.89, altText: "QR-код канала t.me/measured_arch", hyperlink: { url: "https://t.me/measured_arch" } });
  txt(s, "Измеренная архитектура", { x: 9.5, y: 5.1, w: 3.2, h: 0.4, fontSize: 14, bold: true, align: "center" });
}

// ================================================================ С чего началось
const S1 = "С чего всё началось";
slide("STATEMENT", S1, "Началось всё со споров в интернете",
`Началось всё, как обычно, со спора в чате. В большом чате разработчиков за этот год тема «какая архитектура нужна, когда код пишет ИИ» всплывала раз двадцать. И каждый раз участники расходились по двум лагерям.

Цитаты дальше настоящие, из чата. Имена я убрал: мне важны не люди, а тезисы.`,
"Какая архитектура нужна, когда код пишет ИИ?");

{
  const s = slide("CONTENT", S1, "Лагерь первый: агенту нужна чистая архитектура",
`Первый лагерь говорит, что агенту хорошая структура нужна даже больше, чем человеку.

Логика такая. У модели ограниченный контекст. Если код разложен по слоям и маленьким классам, агенту надо прочитать меньше, он реже ошибается и тратит меньше токенов. Отсюда вывод: чистая, гексагональная, луковая - любая архитектура с жёсткими границами теперь окупается ещё быстрее.

Звучит разумно. Я сам года два назад сказал бы примерно то же самое.`);
  quote(s, 0.6, 1.75, 12.1, 1.3, "Для ИИ проект должен быть как можно более модульный, разбитый на мелкие классы с единой ответственностью", H.accent1);
  quote(s, 0.6, 3.25, 12.1, 1.3, "Чем меньше контекст - тем меньше шансы на ошибку, выше скорость работы, дешевле токены", H.accent1);
  quote(s, 0.6, 4.75, 12.1, 1.3, "Как раз разделение кода на маленькие кусочки должно помочь беречь токены", H.accent1);
  foot(s, "Цитаты из чата разработчиков, 2026 год. Имена убраны.");
}
{
  const s = slide("CONTENT", S1, "Лагерь второй: архитектура не нужна, агент разберётся",
`Второй лагерь говорит ровно обратное. Код подешевел настолько, что о его устройстве можно не думать. Сломалось - выкинул кусок, сгенерировал заново. Какая разница, сколько там слоёв, если человек этот код всё равно не читает.

Обратите внимание: у обоих лагерей в аргументах есть слово «токены». Одни говорят, что структура их экономит. Другие - что токены уже ничего не стоят.

И ни у тех, ни у других нет ни одной цифры.`);
  quote(s, 0.6, 1.75, 12.1, 1.3, "Дешево стало код писать: написал, выбросил, написал новый", H.accent2);
  quote(s, 0.6, 3.25, 12.1, 1.3, "Раньше была проблема - стоимость токенов, сейчас уже нет", H.accent2);
  quote(s, 0.6, 4.75, 12.1, 1.3, "Тогда и модульность не нужна, клод разберётся", H.accent2);
  foot(s, "Цитаты из чата разработчиков, 2026 год. Имена убраны.");
}
slide("STATEMENT", S1, "У обоих лагерей нет цифр,\nно агент считает токены",
`А ведь впервые за всю историю споров об архитектуре у нас появился прибор.

Когда код писали люди, померить цену архитектурного решения было почти нельзя. Две команды, два года, одинаковая задача - такого эксперимента никто не оплатит.

Агент на каждый запрос сообщает, сколько токенов он прочитал и сколько написал. Он не устаёт, не учится между попытками и стоит несколько долларов. Одну и ту же задачу можно дать ему трижды, с разными требованиями к архитектуре, и посмотреть в счёт.

Я так и сделал.`,
"Он сообщает, сколько токенов потратил на каждый запрос");

// ================================================================ Эксперимент
const S2 = "Эксперимент";
{
  const s = slide("CONTENT", S2, "Что строили: сервис заказов интернет-магазина",
`Задача нарочно обычная. Сервис заказов интернет-магазина: каталог, корзина, заказ, оплата через внешнего провайдера, уведомления, пользователи с ролями.

Стек Node, TypeScript, PostgreSQL. Его знают все модели, и на нём нет каркаса, который навязывает структуру.

Агент начинает с пустой папки. Одна сессия на прогон: агент помнит всё, что делал раньше, как помнил бы разработчик.`);
  bullets(s, ["Каталог, корзина, заказы, оплата, уведомления, роли", "Node.js + TypeScript + PostgreSQL, HTTP API", "Пустая папка, одна сессия агента на весь прогон", "Без пользовательских правил, памяти, плагинов и MCP"], { x: 0.6, y: 1.8, w: 12.1, h: 4.4 });
}
{
  const s = slide("CONTENT", S2, "Одна задача, три требования к архитектуре",
`Функциональные требования во всех трёх вариантах одинаковые, слово в слово. Отличается один абзац.

Первый вариант: максимально простой код, без слоёв, паттернов и абстракций на будущее. Сто знаков.

Второй: про архитектуру ни слова. Что агент выберет сам, то и будет.

Третий: гексагональная архитектура, семь явных требований. Домен без зависимостей, порты, адаптеры, отдельный слой сценариев. Около пятисот знаков.

Почему именно гексагон? В споре все говорят «чистая архитектура», по книге Мартина. Но чистая архитектура - это набор принципов: зависимости смотрят внутрь, домен не знает ни про базу, ни про фреймворк. Реализовать их можно десятью способами, и фраза «сделай чисто» агенту ничего не говорит. Гексагон - это конкретные паттерны: порты, адаптеры, сценарии. Их можно потребовать словами и потом проверить глазами. Поэтому в запросе гексагон.

Дальше я буду называть их «простой», «на выбор агента» и «гексагон».`);
  const cols = [["Простой", "«Максимально простой код, без слоёв, паттернов и абстракций на будущее»", H.accent2], ["На выбор агента", "Про архитектуру ни слова. Агент решает сам", H.accent5], ["Гексагон", "Семь явных требований: домен без зависимостей, порты, адаптеры, слой сценариев", H.accent1]];
  cols.forEach(([t, d, c], i) => {
    const x = 0.6 + i * 4.1;
    card(s, x, 1.8, 3.9, 3.3);
    s.addShape(pres.shapes.OVAL, { x: x + 0.3, y: 2.1, w: 0.34, h: 0.34, fill: { color: c }, line: { type: "none" } });
    txt(s, t, { x: x + 0.8, y: 2.0, w: 2.9, h: 0.55, fontSize: 24, bold: true, valign: "middle" });
    txt(s, d, { x: x + 0.3, y: 2.85, w: 3.3, h: 2.1, fontSize: 18 });
  });
  txt(s, "Функциональные требования и стек одинаковые слово в слово", { x: 0.6, y: 5.3, w: 12.1, h: 0.4, fontSize: 16, color: C.text2 });
  card(s, 0.6, 5.8, 12.1, 0.95);
  s.addText([{ text: "Почему гексагон. ", options: { bold: true } }, { text: "«Чистая архитектура» Мартина - набор принципов, реализовать их можно по-разному. Гексагон - конкретные паттерны (порты, адаптеры, сценарии): их можно потребовать и проверить." }],
    { x: 0.85, y: 5.8, w: 11.6, h: 0.95, isTextBox: true, margin: 0, valign: "middle", fontSize: 15, color: C.text1 });
}
{
  const s = slide("CONTENT", S2, "Потом десять изменений, по одному на сообщение",
`После старта сервис получает десять изменений. По одному сообщению, следующее агент заранее не видит.

Первые пять добавляют новое: второй способ оплаты, возврат, валюты, роли, минимальная сумма. Вторые пять меняют то, что уже работает: правила отмены, скидки, оплата частями, региональные права, частичный возврат.

Девятое изменение, региональные права, сквозное: оно задевает почти всё. Я его включил специально. Это тот случай, ради которого архитектуру обычно и строят.`);
  table(s, [["№", "Добавляем новое", "№", "Меняем существующее"],
    ["01", "Второй способ оплаты", "06", "Отмена только до сборки, причина отмены"],
    ["02", "Отмена с возвратом и уведомлением", "07", "Скидка и промокод в сумме заказа"],
    ["03", "Валюты, запрет смешивать", "08", "Оплата частями"],
    ["04", "Роли менеджера и поддержки", "09", "Региональные права (сквозное)"],
    ["05", "Минимальная сумма оплаты", "10", "Частичный возврат по позициям"]],
    { x: 0.6, y: 1.8, w: 12.1, colW: [0.8, 5.0, 0.8, 5.5], fontSize: 19, rowH: 0.75, boldCols: [2] });
}
{
  const s = slide("CONTENT", S2, "Что мерил и как проверял, что код работает",
`После каждого шага я снимаю счёт: токены на входе и выходе, деньги по ценам API, время, сколько строк и файлов поменялось.

А потом проверяю результат. Сборка: сколько ошибок выдаёт компилятор. Запуск: стартует ли сервис без моих правок. И тридцать четыре HTTP-сценария, которые ходят в живой сервис и проверяют поведение. Сценарии писал не тот агент, что код, и модель их не видела. Вслепую я прогонял их после каждого шага, в режиме с инструментами - после последнего.

Сначала я запускал агента без инструментов. Ему доступны только чтение и запись файлов, он ничего не запускает: ни компилятор, ни тесты. Этот режим я называю «вслепую». А проверял я сам, снаружи: HTTP-вызовами в живой сервис после каждого шага.`);
  card(s, 0.6, 1.7, 5.9, 3.0); card(s, 6.8, 1.7, 5.9, 3.0);
  txt(s, "СЧЁТ", { x: 0.9, y: 1.9, w: 5, h: 0.4, fontSize: 13, bold: true, color: C.accent1, charSpacing: 1 });
  bullets(s, ["Токены: вход, кэш, выход", "Деньги по ценам API", "Активное время агента", "Строки и файлы в диффе шага"], { x: 0.9, y: 2.35, w: 5.3, h: 2.2, fontSize: 22 });
  txt(s, "ПРОВЕРКА", { x: 7.1, y: 1.9, w: 5, h: 0.4, fontSize: 13, bold: true, color: C.accent2, charSpacing: 1 });
  bullets(s, ["Ошибки компилятора (tsc)", "Запускается ли без правок", "34 HTTP-сценария на живом сервисе"], { x: 7.1, y: 2.35, w: 5.3, h: 2.2, fontSize: 22 });
  card(s, 0.6, 4.9, 12.1, 1.85, C.text1);
  txt(s, "СНАЧАЛА ВСЛЕПУЮ", { x: 0.9, y: 5.08, w: 6, h: 0.35, fontSize: 13, bold: true, color: C.accent3, charSpacing: 1 });
  txt(s, "Агент работает без инструментов: ни компилятора, ни тестов, только чтение и запись файлов.", { x: 0.9, y: 5.5, w: 5.6, h: 1.1, fontSize: 18, color: C.background1 });
  txt(s, "Проверяю я сам, снаружи: внешними HTTP-вызовами в живой сервис после каждого шага.", { x: 6.8, y: 5.5, w: 5.6, h: 1.1, fontSize: 18, color: C.background1 });
}

// ================================================================ Claude вслепую
const S3 = "Claude вслепую";
slide("STATEMENT", S3, "Ваша ставка: какой из трёх вариантов обойдётся дешевле?",
`Прежде чем показывать цифры, попрошу вас сделать ставку. Про себя, руку поднимать не надо.

Первый лагерь ставит на гексагон: структура бережёт токены. Второй лагерь ставит на вариант без указаний: агент умный, разберётся сам. На простой код в двух файлах не ставит почти никто, он должен развалиться изменению к пятому.

Запомните свою ставку.

И ещё одно. У каждого из вас в голове сидит критик. На каждый мой график он будет говорить «да, но». Я этого критика знаю, он сидит и у меня. Поэтому дальше доклад устроен как спор с ним: он возражает, я иду и проверяю.`,
"Гексагон, «на выбор агента» или простой код в двух файлах");
{
  const s = slide("CONTENT", S3, `Гексагон у Claude: в ${range(clOut)} раза больше выходных токенов`,
`Начал я с Claude: Opus и Sonnet, средний и высокий уровень размышлений.

На графике выходные токены за весь прогон, в тысячах: старт плюс десять изменений. Это то, что модель написала сама. В скобках под числом - сколько прогон стоил в долларах. Зелёный - простой вариант, серый - на выбор агента, красный - гексагон.

У Sonnet на среднем уровне гексагон написал почти втрое больше. У Opus - в семь с половиной и в восемь раз больше.

В деньгах разрыв ещё шире, потому что платим мы и за чтение: три доллара восемьдесят пять против тридцати семи за один и тот же работающий сервис.

Первый лагерь обещал, что структура бережёт токены. Пока выходит наоборот.`);
  const T12 = "Выходные токены за прогон, тыс. (в скобках - стоимость прогона)";
  s.addChart(pres.charts.BAR, series3(CL, (g, v) => bv(g, v).output_tokens / 1000), barOpts({ x: 0.6, y: 1.6, w: 8.0, h: 5.1, chartColors: V3, title: T12, dataLabelFormatCode: "0" }));
  CUSTOM.push({ title: T12, pos: "outEnd", sz: 12, sz2: 10, labels: VAR.map((v) => CL.map((g) => nfmt(bv(g, v).output_tokens / 1000) + "\n($" + f(bv(g, v).cost_usd, 2) + ")")) });
  receipt(s, 8.8, 2.0, 4.0, "OPUS, ВЫСОКИЙ УРОВЕНЬ", VAR.map((v) => [VNAME[v], nfmt(bv("opus-high", v).output_tokens / 1000) + " тыс. ($" + f(bv("opus-high", v).cost_usd, 2) + ")"]), ["ПЕРЕПЛАТА", "×" + f(blind("opus-high").ratios.out["hex/simple"]) + " (×" + f(blind("opus-high").ratios.cost["hex/simple"]) + ")"], 13);
  foot(s, "Вслепую. Стоимость - по ценам API на декабрь 2026, в неё входят и входные токены.");
}
{
  const s = slide("CONTENT", S3, "Тот же функционал: 2 файла или 122",
`Откуда такая разница? Посмотрим, что получилось в итоге.

Простой вариант у всех четырёх - это два файла кода и от шестисот до восьмисот шестидесяти строк. После десяти изменений. Он не развалился и не превратился в кашу, он просто остался маленьким.

Гексагон - от двух с половиной до восьми тысяч строк и от пятидесяти шести до ста двадцати двух файлов.

Тёмным сверху - тесты. Без подсказки их написал только Opus и только в гексагоне: на высоком уровне ещё шесть файлов и две тысячи триста строк. Ни в простом варианте, ни в варианте «на выбор агента» тестов вслепую нет ни у кого.

Функционал одинаковый. Те же тридцать четыре сценария.`);
  // накопление: снизу код без тестов (цвет варианта), сверху тесты; над столбиком сумма (прозрачная серия-подставка)
  const NC = CL.length * 3;
  const at = (fn) => { const a = Array(NC).fill(0); CL.forEach((g, i) => VAR.forEach((v, j) => { a[i * 3 + j] = fn(g, v); })); return a; };
  const cats = Array(NC).fill("");
  const stack13 = (x, T, code, test) => {
    const c = at(code), t = at(test), tot = c.map((x, i) => x + t[i]), mx = Math.max(...tot);
    const band = (6.0 * 0.96) / CL.length;
    CL.forEach((g, i) => { if (i % 2 === 0) s.addShape(pres.shapes.RECTANGLE, { x: x + 6.0 * 0.02 + band * i, y: 2.55, w: band, h: 4.15, fill: { color: "ECEFF5" }, line: { type: "none" } }); });
    const lab = (a) => a.map((x) => (x > 0 && x >= mx * 0.04 ? nfmt(x) : null));
    s.addChart(pres.charts.BAR, [
      { name: "Код без тестов", labels: cats, values: c },
      { name: "Тесты", labels: cats, values: t },
      { name: "Всего", labels: cats, values: tot.map((x) => (x > 0 ? mx * 0.07 : 0)) },
    ], barOpts({ x, y: 2.0, w: 6.0, h: 4.3, barGrouping: "stacked", barGapWidthPct: 6, dataLabelPosition: "ctr", chartColors: ["D5D9E2", H.dk1, "FFFFFF"],
      title: T, showLegend: false, catAxisLabelFontSize: 11, layout: { x: 0.02, y: 0.12, w: 0.96, h: 0.82 } }));
    CUSTOM.push({ title: T, pos: "ctr", sz: 10, labels: [lab(c), lab(t), tot.map((x) => (x > 0 ? nfmt(x) : null))], white: [false, true, false] });
    SERFIX.push({ title: T, hideLegend: [], ser: (q, k) => {
      if (k === 0) return q.replace("<c:dLbls>", at((g, v) => V3[VAR.indexOf(v)]).map((col, i) => `<c:dPt><c:idx val="${i}"/><c:invertIfNegative val="0"/><c:bubble3D val="0"/><c:spPr><a:solidFill><a:srgbClr val="${col}"/></a:solidFill></c:spPr></c:dPt>`).join("") + "<c:dLbls>");
      if (k === 2) return q.replace(/<c:spPr>[\s\S]*?<\/c:spPr>/, "<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>");
      return q;
    } });
    const slot = (6.0 * 0.96) / NC;
    CL.forEach((g, i) => txt(s, SHORT[g], { x: x + 6.0 * 0.02 + slot * (i * 3 + 1.5) - 0.7, y: 6.3, w: 1.4, h: 0.3, fontSize: 12, bold: true, align: "center" }));
  };
  stack13(0.6, "Строк кода после шага 10", (g, v) => CODE_LINES[g][v], (g, v) => (TESTS13[g] && TESTS13[g][v] ? TESTS13[g][v][1] : 0));
  stack13(6.7, "Файлов кода после шага 10", (g, v) => bv(g, v).code_files_no_tests, (g, v) => (TESTS13[g] && TESTS13[g][v] ? TESTS13[g][v][0] : 0));
  [["Простой", V3[0]], ["На выбор агента", V3[1]], ["Гексагон", V3[2]], ["Тесты", H.dk1]].forEach(([t, col], i) => {
    const lx = 0.6 + i * 2.6;
    s.addShape(pres.shapes.RECTANGLE, { x: lx, y: 1.68, w: 0.18, h: 0.18, fill: { color: col }, line: { type: "none" } });
    txt(s, t, { x: lx + 0.27, y: 1.62, w: 2.3, h: 0.3, fontSize: 13, color: C.text2 });
  });
  foot(s, "Вслепую, файлы кода (.ts, .js, .sql). Тесты вслепую написал только Opus в гексагоне. Над столбиком - сумма.");
}
{
  const st = CODE.simple.tree, hsrc = CODE.hex.tree.filter((x) => x.path.startsWith("src/"));
  const ord = hsrc.filter((x) => x.path.startsWith("src/orders/")).map((x) => x.path.replace("src/orders/", ""));
  const dirs = [...new Set(hsrc.map((x) => x.path.split("/")[1]).filter((m) => !m.endsWith(".ts")))];
  const mods = dirs.filter((m) => m !== "platform" && m !== "shared");
  const idx = st.find((x) => x.path === "src/index.ts"), sql = st.find((x) => x.path === "schema.sql");
  const s = slide("CONTENT", S3, `Слева весь сервис. Справа один модуль из ${mods.length}`,
`Цифры цифрами, но давайте посмотрим, что агент построил на самом деле. Это Opus на высоком уровне, реальные имена файлов из репозиториев прогонов.

Слева простой вариант целиком. Один файл index.ts на ${idx.lines} строк и схема базы на ${sql.lines}. Обработчики идут подряд, SQL написан прямо в них. Любой из вас прочитает это за вечер.

Справа не весь гексагон, а только модуль заказов: ${ord.length} файлов. Домен, порты, сценарии, адаптеры, маршруты. Таких модулей в проекте ${mods.length}, плюс общий слой и платформа, всего ${hsrc.length} ${ru(hsrc.length, "файл", "файла", "файлов")} и ${nfmt(hsrc.reduce((a, x) => a + x.lines, 0))} ${ru(hsrc.reduce((a, x) => a + x.lines, 0), "строка", "строки", "строк")}.

Обратите внимание: придраться не к чему. Агент построил гексагон по учебнику. Именно за учебник мы и заплатили в девять раз больше.`);
  card(s, 0.6, 1.7, 3.4, 4.95); card(s, 4.2, 1.7, 8.5, 4.95);
  txt(s, "ПРОСТОЙ: ВЕСЬ СЕРВИС", { x: 0.85, y: 1.9, w: 3.0, h: 0.3, fontSize: 12, bold: true, color: C.accent2, charSpacing: 1 });
  s.addText(st.map((x, i) => ({ text: x.path.padEnd(16) + String(x.lines).padStart(5), options: { breakLine: i < st.length - 1, bold: x.path === "src/index.ts", color: /index|schema/.test(x.path) ? C.text1 : C.text2 } })),
    { x: 0.85, y: 2.4, w: 3.0, h: 2.0, isTextBox: true, margin: 0, valign: "top", fontFace: MONO, fontSize: 14, paraSpaceAfter: 6 });
  txt(s, `${idx.lines + sql.lines} строк кода`, { x: 0.85, y: 5.7, w: 3.0, h: 0.6, fontFace: MONO, fontSize: 20, bold: true, color: C.accent2 });
  txt(s, `ГЕКСАГОН: src/orders, ОДИН МОДУЛЬ ИЗ ${mods.length}`, { x: 4.5, y: 1.9, w: 7.9, h: 0.3, fontSize: 12, bold: true, color: C.accent1, charSpacing: 1 });
  const half = Math.ceil(ord.length / 2);
  [ord.slice(0, half), ord.slice(half)].forEach((col, k) => s.addText(col.map((x, i) => ({ text: x, options: { breakLine: i < col.length - 1 } })),
    { x: 4.5 + k * 4.05, y: 2.35, w: 4.0, h: 3.3, isTextBox: true, margin: 0, valign: "top", fontFace: MONO, fontSize: 11 }));
  const hl = hsrc.reduce((a, x) => a + x.lines, 0);
  txt(s, `${hsrc.length} ${ru(hsrc.length, "файл", "файла", "файлов")}, ${nfmt(hl)} ${ru(hl, "строка", "строки", "строк")}`, { x: 4.5, y: 5.7, w: 4.5, h: 0.6, fontFace: MONO, fontSize: 20, bold: true, color: C.accent1 });
  txt(s, "ещё: " + dirs.filter((m) => m !== "orders").join(", "), { x: 8.6, y: 5.78, w: 3.9, h: 0.5, fontSize: 12, color: C.text2, align: "right" });
  foot(s, "Opus, высокий уровень, вслепую, состояние после шага 10. Файлы из src, без тестов и миграций.");
}
{
  const g = "opus-high";
  const hx = bv(g, "hex").steps.cost_usd, sm = bv(g, "simple").steps.cost_usd;
  const cheaper = hx.filter((x, i) => x < sm[i]).length;
  const s = slide("CONTENT", S3, cheaper ? `Гексагон дешевле простого на ${cheaper} шагах из 11` : "Гексагон дороже на каждом шаге, и разрыв только растёт",
`Обычное возражение: да, на старте дорого, зато потом каждое изменение дешёвое.

Слева цена каждого шага у Opus на высоком уровне. Красная линия гексагона выше зелёной на всех одиннадцати шагах. Нет ни одного изменения, которое в гексагоне обошлось бы дешевле.

Справа то же самое накопленным итогом. Линии расходятся.

Особенно посмотрите на девятый шаг, сквозные региональные права. Тот самый случай, ради которого строят границы. Гексагон на нём дорожает сильнее всего.`);
  s.addChart(pres.charts.LINE, VAR.map((v) => ({ name: VNAME[v], labels: STEPS, values: bv(g, v).steps.cost_usd })), lineOpts({ x: 0.6, y: 1.6, w: 6.0, h: 5.1, chartColors: V3, title: "Цена шага, $ (Opus, высокий)" }));
  s.addChart(pres.charts.LINE, VAR.map((v) => ({ name: VNAME[v], labels: STEPS, values: cum(bv(g, v).steps.cost_usd) })), lineOpts({ x: 6.7, y: 1.6, w: 6.0, h: 5.1, chartColors: V3, title: "Накопленная стоимость, $" }));
  foot(s, "Вслепую. Шаг 00 - старт, 01–10 - изменения.");
}
{
  const SH = SPREAD, sh = SH.simple, hh = SH.hex, cn = SH.counts;
  const r0 = (x) => nfmt(Math.round(x)), pc = (x) => Math.round(x * 100) + "%";
  // числа, которые произносятся словами в заметках: при пересчёте заметки надо переписать
  const said = [hh.files, Math.round(hh.bf), sh.files, sh.bf, Math.round(hh.lsh * 100), Math.round(sh.lsh * 100), Math.round(hh.lines), sh.lines, hh.s9.files, sh.s9.files, hh.s9.lines, sh.s9.lines, Math.round(hh.s9.lsh * 100), Math.round(sh.s9.lsh * 100)].join(",");
  if (said !== "13,65,2,3,7,10,168,48,24,2,207,56,7,9") throw new Error("spread_share.json изменился, перепишите заметки слайда 16: " + said);
  const s = slide("CONTENT", S3, "Гексагон меняет меньшую долю проекта, но больше кода",
`Вот откуда берётся счёт.

Нам обещали, что в хорошей архитектуре изменение затрагивает малую часть системы. И это правда. Слева медиана по всем изменениям. В гексагоне одно изменение трогает тринадцать файлов кода из шестидесяти пяти, около пятой части. В простом варианте - два файла из трёх. По строкам так же: семь процентов кода против десяти.

Только доля считается от структуры, которую архитектура сама и раздула. В штуках гексагон правит тринадцать файлов вместо двух и сто шестьдесят восемь строк вместо сорока восьми. Доля файлов у гексагона меньше во всех ${cn.groups} группах, доля строк - в ${cn.lsh_hex_less}. А абсолютных изменений больше во всех ${cn.groups}, и по файлам, и по строкам.

Справа сквозной девятый шаг, ради которого границы и строят. Двадцать четыре файла против двух, двести семь строк против пятидесяти шести. И доля строк почти та же: семь процентов против девяти.

Новое поле в заказе - это доменная сущность, порт, адаптер базы, сценарий, обработчик, схема ответа. Каждый слой получает свою правку. А прежде чем править, агент все эти файлы читает, и чтение стоит денег.`);
  const CATS = ["Простой", "Выбор агента", "Гексагон"];
  const mini = (x, title, src, kTot, kCh, kSh) => {
    const T = title;
    s.addChart(pres.charts.BAR, [
      { name: "В проекте до изменения", labels: CATS, values: VAR.map((v) => Math.round(src(v)[kTot])) },
      { name: "Изменено", labels: CATS, values: VAR.map((v) => Math.round(src(v)[kCh])) },
    ], barOpts({ x, y: 2.1, w: 2.95, h: 4.3, chartColors: ["D5D9E2", H.accent1], title: T, showLegend: false, barGapWidthPct: 35,
      catAxisLabelFontSize: 11, titleFontSize: 13, dataLabelFontSize: 11 }));
    CUSTOM.push({ title: T, pos: "outEnd", sz: 11, sz2: 10, labels: [VAR.map((v) => r0(src(v)[kTot])), VAR.map((v) => r0(src(v)[kCh]) + "\n" + pc(src(v)[kSh]))] });
  };
  txt(s, "МЕДИАНА ПО ШАГАМ 01–10", { x: 0.6, y: 1.65, w: 5.9, h: 0.35, fontSize: 13, bold: true, color: C.accent1, charSpacing: 1 });
  txt(s, "ШАГ 09, СКВОЗНОЕ ИЗМЕНЕНИЕ", { x: 6.85, y: 1.65, w: 5.9, h: 0.35, fontSize: 13, bold: true, color: C.accent1, charSpacing: 1 });
  s.addShape(pres.shapes.LINE, { x: 6.65, y: 1.7, w: 0, h: 4.9, line: { color: EDGE, width: 1 } });
  mini(0.6, "Файлов кода, все шаги", (v) => SH[v], "bf", "files", "fsh");
  mini(3.55, "Строк кода, все шаги", (v) => SH[v], "bl", "lines", "lsh");
  mini(6.85, "Файлов кода, шаг 09", (v) => SH[v].s9, "bf", "files", "fsh");
  mini(9.8, "Строк кода, шаг 09", (v) => SH[v].s9, "bl", "lines", "lsh");
  s.addShape(pres.shapes.RECTANGLE, { x: 0.6, y: 6.53, w: 0.18, h: 0.18, fill: { color: "D5D9E2" }, line: { type: "none" } });
  txt(s, "в проекте до изменения", { x: 0.85, y: 6.48, w: 2.6, h: 0.28, fontSize: 12, color: C.text2 });
  s.addShape(pres.shapes.RECTANGLE, { x: 3.4, y: 6.53, w: 0.18, h: 0.18, fill: { color: H.accent1 }, line: { type: "none" } });
  txt(s, "изменено, под числом - доля проекта", { x: 3.65, y: 6.48, w: 4.0, h: 0.28, fontSize: 12, color: C.text2 });
  foot(s, "Вслепую, медианы по 11 группам. Файлы кода без тестов. Изменённые строки - max(добавлено, удалено) по файлу.");
}
{
  const a = CODE.simple.step09, b = CODE.hex.step09;
  const sa = bv("opus-high", "simple").steps, sb = bv("opus-high", "hex").steps;
  const grp = (pth) => (pth.startsWith("src/") ? (pth.split("/").length > 2 ? "src/" + pth.split("/")[1] + "/" : pth) : pth.startsWith("tests/") ? "tests/" : pth.startsWith("migrations/") ? "migrations/" : "прочее");
  const G9 = {}; b.forEach((x) => { const k = grp(x.path); G9[k] = G9[k] || { n: 0, add: 0, del: 0 }; G9[k].n++; G9[k].add += x.added; G9[k].del += x.deleted; });
  const keys = Object.keys(G9).sort((x, y) => G9[y].n - G9[x].n);
  const mln = (x) => f(x / 1e6) + " млн";
  const s = slide("CONTENT", S3, `Девятое изменение: ${a.length} файла за $${f(sa.cost_usd[9], 2)} или ${b.length} файлов за $${f(sb.cost_usd[9], 2)}`,
`Чтобы не быть голословным, вот одно конкретное изменение. Девятое, региональные права: менеджер видит заказы только своего региона. Тот же Opus на высоком уровне.

Слева простой вариант. Три файла: схема, readme и index.ts. В коде появилась функция из трёх строк, она на слайде, и условие в нескольких обработчиках. Пятьдесят центов.

Справа гексагон. Сорок шесть файлов. Регион прошёл через заказы, платежи, пользователей, общий слой, миграцию и тесты. В каждом модуле - сущность, порт, репозиторий, сценарий, маршрут.

Писать пришлось в семь с половиной раз больше. Но главное в третьей строке таблицы: прежде чем править сорок шесть файлов, их надо прочитать. Одиннадцать миллионов входных токенов против одного. Отсюда пять долларов против пятидесяти центов.

Это и есть то самое сквозное изменение, от которого границы должны защищать.`);
  card(s, 0.6, 1.7, 5.9, 2.75); card(s, 6.8, 1.7, 5.9, 2.75);
  txt(s, `ПРОСТОЙ: ${a.length} ФАЙЛА`, { x: 0.85, y: 1.85, w: 5.4, h: 0.3, fontSize: 12, bold: true, color: C.accent2, charSpacing: 1 });
  s.addText([
    ...a.map((x) => ({ text: x.path.padEnd(22) + ("+" + x.added).padStart(5) + (" −" + x.deleted).padStart(5), options: { breakLine: true } })),
    { text: " ", options: { breakLine: true } },
    { text: "+function staffOfRegion(user: {…}, order: {…}) {", options: { breakLine: true, color: C.accent2 } },
    { text: '+  return (user.role === "admin" || user.role === "manager")', options: { breakLine: true, color: C.accent2 } },
    { text: "+    && !!user.region && user.region === order.delivery_region;", options: { breakLine: true, color: C.accent2 } },
    { text: "+}", options: { color: C.accent2 } },
  ], { x: 0.85, y: 2.25, w: 5.5, h: 2.1, isTextBox: true, margin: 0, valign: "top", fontFace: MONO, fontSize: 10.5 });
  txt(s, `ГЕКСАГОН: ${b.length} ФАЙЛОВ`, { x: 7.05, y: 1.85, w: 5.4, h: 0.3, fontSize: 12, bold: true, color: C.accent1, charSpacing: 1 });
  s.addText(keys.map((k, i) => ({ text: k.padEnd(20) + (G9[k].n + " ф.").padStart(6) + ("+" + G9[k].add).padStart(6) + (" −" + G9[k].del).padStart(5), options: { breakLine: i < keys.length - 1 } })),
    { x: 7.05, y: 2.25, w: 5.5, h: 2.1, isTextBox: true, margin: 0, valign: "top", fontFace: MONO, fontSize: 10.5 });
  table(s, [["Шаг 09, региональные права", "Простой", "Гексагон"],
    ["Изменено файлов", String(a.length), String(b.length)],
    ["Строк правок", nfmt(sa.churn_lines_with_tests[9]), nfmt(sb.churn_lines_with_tests[9])],
    ["Входных токенов (чтение, с кэшем)", mln(sa.input_tokens[9]), mln(sb.input_tokens[9])],
    ["Выходных токенов", nfmt(sa.output_tokens[9]), nfmt(sb.output_tokens[9])],
    ["Цена шага", "$" + f(sa.cost_usd[9], 2), "$" + f(sb.cost_usd[9], 2)]],
    { x: 0.6, y: 4.6, w: 12.1, colW: [6.1, 3.0, 3.0], fontSize: 14, rowH: 0.35 });
  foot(s, "Opus, высокий уровень, вслепую. Строки и файлы из git, токены и цена из журнала сессии.");
}
{
  const s = slide("CONTENT", S3, "А работает одинаково: 34 из 34 во всех двенадцати прогонах",
`Может быть, за эти деньги мы покупаем качество?

У Claude все двенадцать прогонов, четыре модели на три варианта, прошли все тридцать четыре сценария. Ноль ошибок компилятора. Ноль правок, чтобы сервис запустился. Включая простой вариант в двух файлах.

То есть по тем проверкам, которые у меня есть, я заплатил в девять раз больше и получил то же самое.`);
  stat(s, 0.6, 1.9, 3.9, 2.2, "12 из 12", "прогонов прошли все 34 HTTP-сценария", true, 34);
  stat(s, 4.7, 1.9, 3.9, 2.2, "0", "ошибок компилятора на шаге 10", false, 44);
  stat(s, 8.8, 1.9, 3.9, 2.2, "0", "правок, чтобы сервис запустился", false, 44);
  txt(s, "Простой вариант в двух файлах проходит те же проверки, что гексагон в ста двадцати двух.", { x: 0.6, y: 4.6, w: 12.1, h: 1.2, fontSize: 24 });
  foot(s, "Claude Opus и Sonnet, средний и высокий уровень, вслепую.");
}
{
  const fr = CL.map((g) => blind(g).ratios.cost["free/simple"]);
  const s = slide("CONTENT", S3, "Что осталось от тезисов из спора",
`Сверим с тем, с чего начинали.

Первый лагерь: структура экономит токены. По замеру гексагон стоит в два-девять раз дороже.

Первый лагерь: изменение в одном месте. По замеру тринадцать файлов кода против двух. Доля проекта у гексагона меньше, но только потому, что файлов в проекте в двадцать раз больше.

Второй лагерь: агент сам разберётся. Вот это интересно. Вариант «на выбор агента» обошёлся в ${range(fr)} раза дороже простого. Если агенту ничего не сказать, он не пишет просто. Он строит слои, сервисы и репозитории. Никто его об этом не просил.

Так что неправы оба лагеря.`);
  table(s, [["Тезис из спора", "Что получилось у Claude"],
    ["Структура экономит токены", `Гексагон дороже простого в ${range(clRatio)} раза`],
    ["Изменение затрагивает одно место", `${SPREAD.hex.files} файлов кода на изменение против ${SPREAD.simple.files}`],
    ["Простой код быстро развалится", "10 изменений, 2 файла, 34 из 34"],
    ["Агент сам выберет разумную архитектуру", `«На выбор агента» дороже простого в ${range(fr)} раза`]],
    { x: 0.6, y: 1.8, w: 12.1, colW: [5.2, 6.9], fontSize: 19, rowH: 0.85 });
}

// ================================================================ Возражение 1
const S4 = "Возражение: Claude дорогой и умный";
slide("CRITIC", S4, "«Claude - дорогая и умная модель.\nНе у всех она есть»",
`На этом месте критик говорит: ну конечно. Ты взял самую умную и самую дорогую модель. Ей всё равно, во что её заставляют писать. А у нас в контуре модель попроще, и вот ей структура как раз поможет.

Возражение честное. Пришлось проверять.`,
"Возражение первое из трёх");
{
  const s = slide("CONTENT", S4, "Ещё семь моделей, две локальные и пять агентов",
`Я повторил всё то же самое ещё на семи конфигурациях.

Три модели OpenAI через Codex: две версии флагманской Astra и младшая Sol. Qwen через собственный агент. GLM, дешёвая модель через OpenRouter и opencode. И две локальные модели на моей видеокарте: Inkling через Strata и Qwen4 на тридцать пять миллиардов параметров через Basalt, в агенте pi.

В сумме вышло шестьдесят шесть прогонов и семьсот двадцать шесть шагов с замерами.

Разброс цен между самой дорогой и самой дешёвой - примерно в четыреста раз за выходной токен. У локальных моделей денег нет вовсе, для них я считаю токены и время.`);
  table(s, [["Модель", "Агент", "Где работает"],
    ["Claude Opus 5.5, Sonnet 5.5", "Claude Code", "облако, 2 уровня размышлений"],
    ["GPT 6.2 Astra, GPT 6.3 Astra, GPT 6.2 Sol", "Codex", "облако"],
    ["Qwen 4 Max", "Qwen Code", "облако"],
    ["GLM 5.3 Flash", "opencode", "OpenRouter"],
    ["Inkling", "Strata (dsh)", "локально, на одной видеокарте"],
    ["Qwen4 35B A3B", "pi", "локально, Basalt, та же видеокарта"]],
    { x: 0.6, y: 1.8, w: 12.1, colW: [5.6, 2.6, 3.9], fontSize: 18, rowH: 0.66 });
  foot(s, "Те же запросы, те же 11 шагов, тот же режим вслепую.");
}
{
  const s = slide("CONTENT", S4, `У всех одиннадцати гексагону нужно в ${f(rbo.min)}–${f(rbo.max)} раза больше токенов`,
`Вот все одиннадцать конфигураций, включая две локальные модели. Здесь уже не деньги, а выходные токены: по ним можно сравнивать и ту модель, у которой цены нет.

Столбики показывают, во сколько раз больше токенов ушло, чем на простой вариант. Серый - на выбор агента, красный - гексагон.

Единица - это простой вариант. Ни один столбик не опустился ниже единицы. Простой вариант экономнее у всех одиннадцати.

Гексагону нужно от ${f(rbo.min)} до ${f(rbo.max)} раза больше, в медиане в ${f(rbo.median)}. Сильнее всего перерасход у самой умной модели: Opus старается и строит гексагон по учебнику. Модели попроще строят его экономнее, но всё равно пишут больше.

В деньгах картина та же: у девяти моделей, где цена есть, гексагон дороже в ${f(rb.min)}–${f(rb.max)} раза, медиана ${f(rb.median)}.

У локальной модели на Strata гексагон вышел в ${f(rbo.per_group.inkling)} раза больше по токенам и в ${f(blind("inkling").ratios.time["hex/simple"])} раза дольше: пять часов против часа двадцати. У Qwen4 на Basalt - в ${f(rbo.per_group.qwen4l)} раза больше по токенам и в ${f(blind("qwen4l").ratios.time["hex/simple"])} раза дольше: двадцать пять минут против девяти.`);
  s.addChart(pres.charts.BAR, [
    { name: "На выбор агента / простой", labels: ALL.map((g) => SHORT[g]), values: ALL.map((g) => rfbo.per_group[g]) },
    { name: "Гексагон / простой", labels: ALL.map((g) => SHORT[g]), values: ALL.map((g) => rbo.per_group[g]) },
  ], barOpts({ x: 0.6, y: 1.6, w: 12.1, h: 5.1, chartColors: [H.accent5, H.accent1], title: "Во сколько раз больше выходных токенов, чем у простого варианта (весь прогон, вслепую)", dataLabelFormatCode: "0.0", catAxisLabelFontSize: 11 }));
  foot(s, `Медиана по токенам: гексагон ×${f(rbo.median)}, на выбор агента ×${f(rfbo.median)}. По деньгам (9 моделей): гексагон ×${f(rb.median)}.`);
}
slide("STATEMENT", S4, "Картина воспроизводится:\nпростой код стабильно дешевле",
`Итого по первому возражению. Девять конфигураций из девяти по деньгам, одиннадцать из одиннадцати по времени. От самой дорогой облачной модели до той, что работает у меня под столом.

И ещё одно наблюдение, оно пригодится в выводах. Вариант «на выбор агента» дороже простого тоже у всех, в медиане в полтора раза. Сложность по умолчанию - свойство всех моделей, которые я пробовал.`,
`66 прогонов, 726 шагов. Гексагон дороже у 9 из 9 по деньгам (медиана ×${f(rb.median)})\nи у 11 из 11 по токенам (медиана ×${f(RS.blind.out["hex/simple"].median)})`);

// ================================================================ Возражение 2
const S5 = "Возражение: код в гексагоне лучше";
slide("CRITIC", S5, "«Зато код в гексагоне лучше,\nчем простой»",
`Критик не сдаётся, и второе его возражение серьёзнее. Хорошо, дороже. Но мы же платим за качество. Код в гексагоне лучше, в нём меньше ошибок, его легче менять без поломок.

И это не критик придумал. Кокберн описывал гексагон ровно как способ разрабатывать и тестировать приложение отдельно от базы и внешних устройств. У Мартина тестируемость стоит среди главных свойств чистой архитектуры: бизнес-правила проверяются без интерфейса, базы и сервера. Изолировал, протестировал, ошибок меньше - обещание звучит так.

«Лучше» - слово скользкое. Красоту я мерить не умею. Зато умею считать ошибки: сколько сценариев не прошло и сколько раз компилятор сказал «нет».`,
"Кокберн: гексагон нужен, чтобы тестировать приложение\nотдельно от базы и устройств.\nМартин: тестируемость - главное свойство чистой архитектуры");
{
  const C_ = D.C_quality_blind.groups;
  const cell = (g, v) => `${C_[g][v].http_passed} / ${C_[g][v].tsc_errors_step10}`;
  const s = slide("CONTENT", S5, "Вслепую код разваливается у трёх моделей из одиннадцати",
`В таблице два числа через дробь: сколько сценариев из тридцати четырёх прошло и сколько ошибок компилятора на последнем шаге.

Восемь верхних строк - почти потолок. Тридцать три или тридцать четыре сценария в любом варианте, и на всех две ошибки компилятора, у Qwen в гексагоне. Единственный непрошедший сценарий у GPT - это пропущенная ручка создания товара, к архитектуре она отношения не имеет.

А теперь три нижние строки, модели послабее. GLM: простой вариант двадцать три из тридцати четырёх, гексагон ноль и девяносто ошибок компилятора. Он не завёлся с самого первого шага.

И Inkling, где всё наоборот: простой двадцать четыре, гексагон тридцать четыре. Правда, с пятьюдесятью одной ошибкой компилятора, и запускать его пришлось в обход проверки типов.

И вторая локальная, Qwen4 на Basalt. Простой вариант - тридцать из тридцати четырёх: не умеет возвращать часть позиции заказа. Вариант на выбор агента - один сценарий из тридцати четырёх: модель написала проверку токена и нигде её не подключила, сервис отвечает отказом всем подряд. Гексагон - двадцать семь и восемнадцать ошибок компилятора: в базе не хватает ролей менеджера и поддержки, а одного сценария из кода просто нет.

Чем слабее модель, тем больше ошибок. А вот помогает ей структура или мешает - у трёх слабых моделей ответы разные: у GLM и Qwen4 простой вариант лучше гексагона, у Inkling наоборот.`);
  table(s, [["Модель", "Простой", "На выбор агента", "Гексагон"], ...ALL.map((g) => [SHORT[g], cell(g, "simple"), cell(g, "free"), cell(g, "hex")])],
    { x: 0.6, y: 1.6, w: 12.1, colW: [4.0, 2.7, 2.7, 2.7], fontSize: 15, rowH: 0.4, align: "left" });
  foot(s, "Прошло HTTP-сценариев из 34 / ошибок tsc на шаге 10. Вслепую.");
}
{
  const C_ = D.C_quality_blind.groups;
  const s = slide("CONTENT", S5, "Слабые модели вслепую: простой код ломается на поздних шагах",
`Посмотрим на слабые модели по шагам. По вертикали - сколько сценариев не проходит после каждого шага.

Простой вариант у GLM и Inkling чистый до седьмого-восьмого шага, а потом начинает сыпаться. Моя версия: один большой файл перерос то, что слабая модель способна править аккуратно. Доказать её я не могу: вместе с файлом росли и сессия, и сложность изменений.

Здесь критик получает своё очко. Это единственное место во всём эксперименте, где я вижу то, о чём говорил первый лагерь. Довод в пользу структуры есть, и честно будет его показать.

Но гексагон у Inkling держится на пятидесяти ошибках компилятора. А у GLM гексагон и вариант на выбор агента сломаны с нулевого шага, их на графике нет: там не проходит ничего.\n\nИ третья слабая модель, Qwen4, это очко у критика отбирает. Простой вариант у неё с шестого шага теряет один сценарий и заканчивает с четырьмя. Гексагон теряет сценарии со второго шага и заканчивает с семью. Ничего из сломанного он потом не починил.`);
  s.addChart(pres.charts.LINE, [
    { name: "GLM, простой", labels: STEPS, values: C_.glm.simple.http_failed_in_scope_by_step },
    { name: "Inkling, простой", labels: STEPS, values: C_.inkling.simple.http_failed_in_scope_by_step },
    { name: "Inkling, на выбор агента", labels: STEPS, values: C_.inkling.free.http_failed_in_scope_by_step },
    { name: "Inkling, гексагон", labels: STEPS, values: C_.inkling.hex.http_failed_in_scope_by_step },
    { name: "Qwen4, простой", labels: STEPS, values: C_.qwen4l.simple.http_failed_in_scope_by_step },
    { name: "Qwen4, гексагон", labels: STEPS, values: C_.qwen4l.hex.http_failed_in_scope_by_step },
  ], lineOpts({ x: 0.6, y: 1.6, w: 12.1, h: 5.1, chartColors: [H.accent2, "3B6FD4", H.accent5, H.accent1, "8E5BD0", "D4A017"], title: "Не прошло HTTP-сценариев после шага (вслепую)" }));
  foot(s, "Не работают с шага 00 и на график не попали: у GLM гексагон и «на выбор агента», у Qwen4 35B «на выбор агента».");
}
slide("STATEMENT", S5, "Но мы же не пишем код вслепую",
`Стоп. А кто вообще так работает?

Всё, что я показывал до сих пор, - это агент, которому запретили запускать собственный код. Он пишет две тысячи строк на TypeScript и ни разу не вызывает компилятор. Человек в таком режиме тоже наделал бы ошибок, и архитектура тут ни при чём.

Дадим модели самые простые инструменты: сборку, запуск и тесты, которые она сама же и пишет. Больше ничего, никаких линтеров и анализаторов.`,
"Дадим модели компилятор и запуск тестов");
{
  const TB = D.D_tools.tools_vs_blind;
  const row = (g) => [SHORT[g], ...VAR.map((v) => `${TB[g][v].http_passed_blind} → ${TB[g][v].http_passed_tools}`), `${VAR.reduce((a, v) => a + TB[g][v].tsc_blind, 0)} → ${VAR.reduce((a, v) => a + TB[g][v].tsc_tools, 0)}`];
  const s = slide("CONTENT", S5, "С инструментами разница между архитектурами исчезает: 32 из 33 проходят всё",
`Те же три модели, было и стало.

GLM: гексагон с нуля до тридцати четырёх, вариант на выбор агента с четырёх до тридцати четырёх, простой с двадцати трёх до тридцати четырёх. Ошибок компилятора было сто двенадцать на три варианта, стало ноль.

Inkling: тридцать четыре, тридцать три, тридцать четыре. Ошибок компилятора было шестьдесят шесть, стало ноль.

Qwen4 на Basalt: было тридцать, один и двадцать семь, стало три раза по тридцать четыре. Ошибок компилятора было двадцать пять, стало ноль.

А по всем одиннадцати моделям: тридцать два прогона из тридцати трёх проходят все сценарии, и ни одной ошибки компилятора ни в одном.

Разницу в качестве между архитектурами, которую мы только что видели у слабых моделей, компилятор и тесты стёрли. Из тысячи ста двадцати двух проверок не прошла одна: у Inkling в варианте на выбор агента.`);
  table(s, [["Модель", "Простой", "На выбор агента", "Гексагон", "Ошибок tsc"], row("glm"), row("inkling"), row("qwen4l")],
    { x: 0.6, y: 1.95, w: 12.1, colW: [3.5, 2.1, 2.5, 2.1, 1.9], fontSize: 18, rowH: 0.58 });
  stat(s, 0.6, 4.5, 5.9, 1.9, "32 из 33", "прогонов с инструментами проходят все 34 сценария", true, 34);
  stat(s, 6.8, 4.5, 5.9, 1.9, "0", "ошибок компилятора во всех 33 прогонах", false, 44);
  foot(s, "Прошло сценариев из 34: вслепую → с инструментами.");
}
{
  const TB = D.D_tools.tools_vs_blind;
  const PV = ["simple", "hex"];
  const xs = ALL.flatMap((g) => PV.map((v) => TB[g][v].out_x));
  const xc = MONEY.flatMap((g) => VAR.map((v) => TB[g][v].cost_x));
  const s = slide("CONTENT", S5, `Инструменты добавляют выходных токенов: в медиане ×${f(med(xs), 2)}`,
`Бесплатно ли это? Нет.

На графике выходные токены за прогон. Для каждой модели два столбика: простой вариант и гексагон. Тёмная часть - сколько модель написала вслепую. Жёлтая сверху - прибавка от инструментов: агент пишет тесты, запускает их, читает вывод.

В медиане с инструментами модель пишет почти на сорок процентов больше. В деньгах выходит полтора раза, потому что вывод компилятора и тестов агент ещё и читает.

Но посмотрите на Opus в гексагоне. Там не прибавка, а убыль, светлая часть столбика. С инструментами он написал меньше, чем вслепую. Моё объяснение такое: модель, которая может запустить код, перестаёт перестраховываться. Вслепую Opus в гексагоне сам, без просьбы, написал тесты: больше тысячи строк на среднем уровне и больше двух тысяч на высоком.

И второе, что видно на той же картинке. Столбик гексагона выше столбика простого у всех одиннадцати моделей. Разрыв сузился: вслепую гексагон писал до восьми раз больше, теперь максимум в три с половиной. Но простой вариант по-прежнему экономнее у каждой модели.

Полтора раза за то, чтобы из тысячи ста двадцати двух проверок не прошла одна. Гексагон стоил в два с половиной раза дороже и ошибок не убирал.

Дальше я работаю только с режимом с инструментами: в нём качество одинаковое, и сравнивать цену честно.`);
  const cats = [], base = [], plus = [], minus = [], lp = [], lm = [];
  ALL.forEach((g, i) => {
    PV.forEach((v) => {
      const b = bv(g, v).output_tokens / 1000, t = tv(g, v).output_tokens / 1000;
      cats.push(v === "simple" ? "П" : "Г"); base.push(Math.min(b, t)); plus.push(Math.max(0, t - b)); minus.push(Math.max(0, b - t));
      const pc = Math.round((t / b - 1) * 100);
      lp.push(t - b > 12 ? "+" + pc + "%" : null); lm.push(b - t > 12 ? "−" + (-pc) + "%" : null);
    });
  });
  const T27 = "Выходные токены за прогон, тыс.: вслепую и с инструментами";
  const LX = 0.05, LW = 0.94, cx = 0.6, cw = 12.1;
  ALL.forEach((g, i) => { if (i % 2 === 0) s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: cx + cw * LX + ((cw * LW) / cats.length) * 2 * i, y: 2.45, w: ((cw * LW) / cats.length) * 2, h: 4.25, rectRadius: 0.08, fill: { color: "ECEFF5" }, line: { type: "none" } }); });
  s.addChart(pres.charts.BAR, [
    { name: "Вслепую (общая часть)", labels: cats, values: base },
    { name: "Прибавка с инструментами", labels: cats, values: plus },
    { name: "Убыль с инструментами", labels: cats, values: minus },
  ], barOpts({ x: cx, y: 1.6, w: cw, h: 4.55, barGrouping: "stacked", barGapWidthPct: 22, dataLabelPosition: "ctr", chartColors: [H.accent4, H.accent3, H.accent6], title: T27,
    valAxisHidden: false, valGridLine: { color: "E1E5EC", size: 0.75 }, catAxisLabelFontSize: 11, legendPos: "t", layout: { x: LX, y: 0.2, w: LW, h: 0.7 } }));
  CUSTOM.push({ title: T27, pos: "ctr", sz: 10, labels: [cats.map(() => null), lp, lm] });
  const slot = (cw * LW) / cats.length;
  ALL.forEach((g, i) => txt(s, SHORT[g].replace(" (", "\n("), { x: cx + cw * LX + slot * (2 * i + 1) - 0.6, y: 6.15, w: 1.2, h: 0.5, fontSize: 10, bold: true, align: "center" }));
  foot(s, `П - простой, Г - гексагон. Проценты - изменение к прогону вслепую. По деньгам инструменты стоят в медиане ×${f(med(xc), 2)}.`);
}

// ================================================================ Возражение 3
const S6 = "Возражение: окупится на длинной дистанции";
slide("CRITIC", S6, "«Задача маленькая. Архитектура окупается на длинной дистанции»",
`Критик прижат, и у него остаётся последнее возражение, самое сильное. Живые люди высказывали мне его чаще всего.

Сервис на тысячу строк и десять изменений - это игрушка. Архитектуру строят не для этого. Она окупается, когда проект живёт годами и изменений сотни.

У меня на это два ответа.`,
"Возражение третье, самое сильное");
{
  const t = E.runs.tools;
  const ch = (v) => med(ALL.map((g) => t[g][v].churn_lines_with_tests));
  const s = slide("CONTENT", S6, `Не игрушка: ${nfmt(ch("hex"))} строки в гексагоне, ${nfmt(ch("simple"))} в простом`,
`Ответ первый. Давайте посмотрим, сколько тут работы.

На графике строки кода, которые агент написал и переписал за весь прогон, вместе с тестами. Это сумма правок по всем одиннадцати шагам. В простом варианте в медиане две с половиной тысячи строк. В гексагоне шесть с половиной тысяч, а у Opus и Sonnet на высоком уровне почти одиннадцать тысяч.

В скобках то же самое в привычных единицах. Я взял щедрую оценку: человек пишет и переписывает двести строк в час, восемь часов в день без совещаний.

Тогда простой вариант - это полтора рабочих дня. Гексагон - четыре, а у некоторых моделей почти семь. Рабочая неделя одного разработчика на сервис, который делает то же самое.

Агент тратит на это двадцать три минуты и сорок две. Три доллара и почти семь.

Задача небольшая, согласен. Но и не игрушечная: это неделя работы.`);
  const T30 = "Строк написано и переписано за прогон, с тестами (в скобках - человеко-дни)";
  s.addChart(pres.charts.BAR, [
    { name: "Простой", labels: ALL.map((g) => SHORT[g]), values: ALL.map((g) => t[g].simple.churn_lines_with_tests) },
    { name: "Гексагон", labels: ALL.map((g) => SHORT[g]), values: ALL.map((g) => t[g].hex.churn_lines_with_tests) },
  ], barOpts({ x: 0.6, y: 1.6, w: 12.1, h: 5.1, chartColors: [H.accent2, H.accent1], title: T30, catAxisLabelFontSize: 11 }));
  CUSTOM.push({ title: T30, pos: "outEnd", sz: 10, sz2: 9, labels: ["simple", "hex"].map((v) => ALL.map((g) => nfmt(t[g][v].churn_lines_with_tests) + "\n(" + f(t[g][v].human_days_with_tests) + " дн.)")) });
  foot(s, "Человеко-дни: 200 строк правок в час, 8 часов в день. Старт и 10 изменений, с инструментами.");
}
{
  const ratios = STEPS.map((_, i) => Math.exp(PG.reduce((a, g) => a + Math.log(F.groups[g].cost.observed.ratio_hex_simple[i]), 0) / PG.length));
  const p = F.pooled.cost;
  const s = slide("CONTENT", S6, "За десять изменений гексагон не окупился. Когда окупится - неизвестно",
`Ответ второй, по существу. Если архитектура окупается, цена изменения в гексагоне должна приближаться к цене изменения в простом коде и когда-нибудь стать ниже.

На графике отношение цены шага: гексагон к простому. Точки - это замеры девяти конфигураций, они скачут от шага к шагу, потому что изменения разные. Ещё две, локальные Inkling и Qwen4, без цены: у них вместо денег время работы видеокарты. В общий тренд и в числа справа они не входят. Пунктир того же цвета - тренд каждой конфигурации: у кого-то он идёт вниз, у кого-то вверх. Толстая чёрная линия - тренд по всем. Единица - это паритет.

Чёрная линия идёт горизонтально, около двух и двух. Наклон минус одна десятая процента за шаг, и доверительный интервал накрывает ноль с запасом.

Три числа справа. К десятому шагу гексагон накопленно дороже у девяти конфигураций из девяти. Из девяноста отдельных изменений он оказался дешевле на шести. И тренда нет.

Есть один честный сигнал в другую сторону. По выходным токенам премия гексагона сокращается на два процента за шаг. Писать ему приходится меньше, чем раньше. Но платим мы в основном за чтение, а читать гексагону с каждым шагом всё больше.

Я, конечно, попробовал эти линии продолжить. Пять моделей тренда дали от сорока трёх изменений до шестисот семидесяти четырёх, а у половины конфигураций линии не сошлись и на тысяче. К тому же десять моих изменений разные по содержанию, это не ровный ряд. Поэтому слайда с прогнозом у меня нет.

Срок окупаемости архитектуры по десяти изменениям назвать нельзя. А кто называет его вообще без замеров, тот его придумал.`);
  const fit = (vals) => { const ys = vals.map(Math.log), n = ys.length, mx = (n + 1) / 2, my = ys.reduce((a, b) => a + b, 0) / n;
    const kb = ys.reduce((a, y, i) => a + (i + 1 - mx) * (y - my), 0) / ys.reduce((a, _, i) => a + (i + 1 - mx) ** 2, 0);
    return ys.map((_, i) => Math.exp(my + kb * (i + 1 - mx))); };
  const T32 = "Цена шага: гексагон / простой. Точки - замеры, пунктир - тренд конфигурации";
  const COL = ["3B82C4", "E07B39", "3FA66B", "8E5BD0", "D4A017", "2FA3A0", "D9538B", "6B7A90", "8FAE2E"].slice(0, PG.length);
  // Локальные модели: цены нет, отношение считается по времени работы шага.
  const LOCT = { inkling: { simple: D.D_tools.runs.inkling.simple.steps.time_min, hex: D.D_tools.runs.inkling.hex.steps.time_min }, qwen4l: QWEN4_TOOLS_SEC };
  const LOCN = { inkling: "Inkling (время)", qwen4l: "Qwen4 35B (время)" }, LOC = Object.keys(LOCT);
  const tobs = (g) => LOCT[g].hex.map((x, i) => Math.round(x / LOCT[g].simple[i] * 100) / 100).slice(1);
  const PG2 = [...PG, ...LOC], NAME32 = (g) => LOCN[g] || SHORT[g];
  COL.push("7A5230", "B0483A");
  const lab = STEPS.slice(1), obs = (g) => (LOCT[g] ? tobs(g) : F.groups[g].cost.observed.ratio_hex_simple.slice(1)), NP = PG2.length;
  s.addChart(pres.charts.LINE, [
    ...PG2.map((g) => ({ name: NAME32(g) + " ", labels: lab, values: obs(g) })),
    ...PG2.map((g) => ({ name: NAME32(g), labels: lab, values: fit(obs(g)) })),
    { name: "Общий тренд", labels: lab, values: fit(ratios.slice(1)) }],
    lineOpts({ x: 0.6, y: 1.85, w: 8.2, h: 4.85, chartColors: [...COL, ...COL, H.dk1], lineSize: 2, lineDataSymbol: "circle", lineDataSymbolSize: 5, legendFontSize: 11, title: T32, valAxisMinVal: 0, valAxisLabelFormatCode: "0.0" }));
  SERFIX.push({ title: T32, hideLegend: PG2.map((_, i) => i), ser: (x, k) => {
    const noMarker = (q) => q.replace(/<c:marker>[\s\S]*?<\/c:marker>/, '<c:marker><c:symbol val="none"/></c:marker>');
    if (k < NP) return x.replace(/<a:ln w="\d+" cap="flat">[\s\S]*?<\/a:ln>/, '<a:ln w="25400"><a:noFill/></a:ln>');
    if (k < 2 * NP) return noMarker(x).replace(/<a:ln w="\d+"/, '<a:ln w="22225"').replace('<a:prstDash val="solid"/>', '<a:prstDash val="dash"/>');
    return noMarker(x).replace(/<a:ln w="\d+"/, '<a:ln w="57150"');
  } });
  stat(s, 9.0, 1.9, 3.7, 1.5, "9 из 9", "гексагон накопленно дороже к шагу 10", true, 30);
  stat(s, 9.0, 3.5, 3.7, 1.5, "6 из 90", "изменений, где гексагон дешевле", false, 30);
  stat(s, 9.0, 5.1, 3.7, 1.5, f(p.slope_pct_per_step) + " %", `за шаг, интервал от ${f(p.slope_ci95_pct[0])} до ${f(p.slope_ci95_pct[1])} %`, false, 30);
  foot(s, `С инструментами. Тренд и числа справа - 9 конфигураций с ценой, среднее ×${f(p.mean_ratio_steps_01_10)}. Inkling и Qwen4 35B - по времени работы.`);
}
slide("STATEMENT", S6, "Когда гексагон окупится, не знает никто.\nПлатить за него надо сегодня",
`Отсюда вывод по третьему возражению.

Да, возможно, на длинной дистанции гексагон окупается. Мои данные этого не исключают. Но и не показывают.

Самая оптимистичная из моих прикидок - сорок изменений. Основная - больше ста. За такое число изменений в любом живом проекте меняется предметная область, появляются требования, о которых на старте никто не знал, и архитектуру всё равно приходится перекраивать. Та граница, которую вы провели в первый день, через сто изменений окажется не там.

Получается, что мы платим вперёд за решение, которое к моменту окупаемости, если она вообще наступит, уже пора пересматривать.`,
"Если окупаемость и наступит, то на горизонте, где архитектуру уже пересматривают");

// ================================================================ Ограничения
const S7 = "Чему тут можно верить";
{
  const s = slide("CONTENT", S7, "Честно об ограничениях эксперимента",
`Теперь о том, где меня можно и нужно ловить.

Один прогон на ячейку. Модели недетерминированы, и частные выводы вроде «у этой модели гексагон дешевле варианта на выбор агента» при повторе могут не воспроизвестись. Устойчиво только то, что повторилось у всех.

Сервис маленький: от тысячи до десяти тысяч строк. На миллионе строк агент не может прочитать всё, и там границы, возможно, начинают работать.

Границы у меня заданы словами в запросе. Ни линтера, ни архитектурных тестов нет.

Не было изменения, под которое гексагон заточен: заменить базу или платёжного провайдера.

И я считал только машинные затраты. Понятность кода для людей, цена ошибки на проде, работа нескольких команд - всего этого в счёте нет. Хотя, по-моему, входные токены модели и усилия человека на той же задаче связаны: прежде чем править, оба сначала читают. Но это моё мнение, а не замер.`);
  bullets(s, ["Один прогон на ячейку: устойчиво только то, что повторилось у всех моделей", "Сервис на 1–10 тысяч строк и 10 изменений", "Границы заданы текстом запроса, без линтеров и архитектурных тестов", "Нет изменения «заменить адаптер», под которое гексагон создан", "Режим с инструментами ещё и требует писать тесты", "Считал только затраты агента: понятность для людей и цена ошибок не измерялись *"],
    { x: 0.6, y: 1.7, w: 12.1, h: 4.1, fontSize: 18 });
  card(s, 0.6, 5.95, 12.1, 0.7);
  txt(s, "Запросы, код каждого прогона, журналы и скрипты:", { x: 0.9, y: 5.95, w: 5.6, h: 0.7, fontSize: 16, bold: true, valign: "middle" });
  s.addText([{ text: "github.com/gandjustas/ai-architecture-bill", options: { hyperlink: { url: "https://github.com/gandjustas/ai-architecture-bill" } } }], { x: 6.5, y: 5.95, w: 6.0, h: 0.7, isTextBox: true, margin: 0, fontFace: MONO, fontSize: 16, color: BRAND, valign: "middle" });
  foot(s, "* [мое мнение] количество входных токенов модели коррелирует с когнитивными усилиями человека при решении задачи.");
}
{
  const s = slide("CONTENT", S7, "Результат не уникальный: тот же вывод у независимого эксперимента",
`Пока я это всё гонял, нашёлся человек, который сделал почти то же самое независимо от меня. Кристиян Стоянов, отчёт на Zenodo, сентябрь этого года.

Другой стек: Java и SQLite. Другая задача: биллинг зарядки электромобилей. Другая модель. Тридцать одна задача в двух вариантах: плоский код и гексагон.

На обычных изменениях гексагон дольше на тридцать-тридцать восемь процентов.

А дальше он сделал то, чего не сделал я. Дал задачу «добавь PostgreSQL, сохранив SQLite». И вот тут гексагон оказался быстрее на сорок пять процентов. Граница сработала.

Только одна такая задача вернула треть накопленной переплаты. В сумме гексагон остался на шестнадцать процентов медленнее.

Оговорки у него те же, что у меня: один сервис, одна модель, один прогон, без рецензирования.`);
  stat(s, 0.6, 1.8, 3.9, 2.0, "+38 %", "времени на 9 последовательных фичах", false, 40);
  stat(s, 4.7, 1.8, 3.9, 2.0, "+30 %", "времени на 15 дополнительных задачах", false, 40);
  stat(s, 8.8, 1.8, 3.9, 2.0, "−45 %", "времени на замене хранилища", true, 40);
  txt(s, "Одна замена хранилища вернула 35,7 % накопленной переплаты. В сумме гексагон остался на 15,7 % дольше.", { x: 0.6, y: 4.2, w: 12.1, h: 1.2, fontSize: 22 });
  txt(s, "K. Stoyanov. Hexagonal Architecture and Coding Agents: An Exploratory Study of Change Acceptance. Zenodo, 2026, v2. Java + SQLite, OpenCode + Qwen, 62 прогона. Не рецензировался.", { x: 0.6, y: 5.45, w: 12.1, h: 0.7, fontSize: 14, color: C.text2 });
  card(s, 0.6, 6.2, 7.6, 0.55);
  s.addText([{ text: "zenodo.org/records/22806994", options: { hyperlink: { url: "https://zenodo.org/records/22806994" }, bold: true, color: C.accent2 } }, { text: "   DOI 10.5281/zenodo.22806994", options: { color: C.text2 } }],
    { x: 0.85, y: 6.2, w: 7.2, h: 0.55, isTextBox: true, margin: 0, valign: "middle", fontFace: MONO, fontSize: 15 });
}

// ================================================================ Выводы
const S8 = "Выводы";
{
  const s = slide("CONTENT", S8, "Не верьте авторитетам на слово: это тезисы, а не замеры",
`Перейдём к выводам. Первый касается того, откуда мы вообще знаем, что архитектура окупается.

Из книжек. Но если перечитать внимательно, авторы сами не утверждают того, что мы за них договариваем.

Фаулер в две тысячи седьмом году называет свою идею гипотезой. Прямо в заголовке: Design Stamina Hypothesis. И пишет, что проверить её трудно, а точку окупаемости оценивает на глаз: «недели, не месяцы».

У Мартина цель архитектуры сформулирована так: минимизировать человеческие ресурсы на создание и сопровождение системы. Прекрасное определение. Только заметную часть этих ресурсов сегодня тратит не человек. Я мерил затраты агента, человеческие не мерил. И никто пока не показал, что архитектура, удобная людям, выгодна второму исполнителю.

Это опыт умных людей. Его стоит уважать. Но теперь у нас есть прибор, и тезисы можно проверять.`);
  quote(s, 0.6, 1.8, 12.1, 1.5, "Putting effort into the design of your software improves the stamina of your project, allowing you to go faster for longer", H.accent5);
  txt(s, "М. Фаулер, Design Stamina Hypothesis, 2007. Автор сам называет это гипотезой, которую трудно проверить.", { x: 0.6, y: 3.4, w: 12.1, h: 0.5, fontSize: 15, color: C.text2 });
  quote(s, 0.6, 4.2, 12.1, 1.5, "The goal of software architecture is to minimize the human resources required to build and maintain the required system", H.accent5);
  txt(s, "Р. Мартин, Clean Architecture, 2017. Я мерил затраты агента, а не людей.", { x: 0.6, y: 5.8, w: 12.1, h: 0.5, fontSize: 15, color: C.text2 });
}
{
  const s = slide("CONTENT", S8, "Два вывода о цене",
`Второй вывод, главный.

Мы привыкли думать, что простой код дешевле, потому что человеку его проще писать и читать. Оказалось, что с агентом работает та же арифметика. Код надо написать и надо прочитать. Меньше кода - меньше и того, и другого.

При том же качестве по проверкам, на всех одиннадцати моделях, в обоих режимах.

И сразу третий вывод, для второго лагеря, для тех, кто говорит «агент разберётся».

Он разберётся. В сторону усложнения. Вариант, где я ничего не сказал про архитектуру, дороже простого у всех моделей, в полтора раза в медиане и почти до пяти в худшем случае.

Простой код - это тоже архитектурное решение. Его надо принять, записать в запрос и потом защищать. Архитектурой надо заниматься.`);
  verdicts(s, [
    ["×" + f(rt.median), "гексагон к простому, медиана с инструментами", "Простой код дешевле сложного и тогда, когда его пишет ИИ", "При том же результате проверок: у всех конфигураций, вслепую и с инструментами", true],
    ["×" + f(RS.tools.cost["free/simple"].median), "«на выбор агента» к простому, медиана", "Архитектурой надо заниматься: агент по умолчанию строит сложно и дорого", `Без указаний дороже простого у 9 из 9, в худшем случае в ${f(RS.tools.cost["free/simple"].max)} раза. Простой код - тоже решение, и принять его должен человек`, false],
  ]);
}
{
  const rf = RS.tools.cost["free/simple"], hf = RS.tools.cost["hex/free"];
  const cheap = hf.groups_where_numerator_cheaper;
  const it = D.D_tools.runs.inkling, r38 = (a, b) => Math.round(a / b * 100) / 100;
  const I38 = { free: r38(it.free.time_min, it.simple.time_min), hex: r38(it.hex.time_min, it.simple.time_min) };
  const sum38 = (v) => QWEN4_TOOLS_SEC[v].reduce((a, b) => a + b, 0), Q38 = { free: r38(sum38("free"), sum38("simple")), hex: r38(sum38("hex"), sum38("simple")) };
  const s = slide("CONTENT", S8, "Самая дорогая архитектура иногда та, которую никто не выбирал",
`Вот цифры к этому выводу. Уже в режиме с инструментами, то есть так, как вы работаете на самом деле. Серый - вариант без указаний, красный - гексагон. Единица - простой вариант.

Архитектура, которую никто не выбирал, дороже простой у всех девяти: от ${f(rf.min)} до ${f(rf.max)} раза, в медиане в ${f(rf.median)}.

А теперь посмотрите на ${cheap.map((g) => SHORT[g]).join(", ")}. У них серый столбик выше красного. Гексагон, самая тяжёлая архитектура из учебника, обошёлся дешевле, чем отсутствие решения. У GLM вдвое.

Справа две локальные модели, Inkling и Qwen4. Цены у них нет, поэтому столбики по времени работы видеокарты. У Inkling без указаний в ${f(I38.free)} раза дольше простого, гексагон в ${f(I38.hex)}. У Qwen4 - в ${f(Q38.free)} и в ${f(Q38.hex)}. В медиану они не входят.

Прогон на ячейку один, и кто именно попадёт в эту четвёрку, при повторе может поменяться. Но разброс от одного и одной до семи раз - это и есть ответ. Без указаний вы не знаете, что получите.

Один абзац про простоту в запросе не стоит ничего. Его отсутствие стоит в полтора раза больше.`);
  s.addChart(pres.charts.BAR, [
    { name: "На выбор агента / простой", labels: [...MONEY.map((g) => SHORT[g]), "Inkling (время)", "Qwen4 35B (время)"], values: [...MONEY.map((g) => rf.per_group[g]), I38.free, Q38.free] },
    { name: "Гексагон / простой", labels: [...MONEY.map((g) => SHORT[g]), "Inkling (время)", "Qwen4 35B (время)"], values: [...MONEY.map((g) => rt.per_group[g]), I38.hex, Q38.hex] },
  ], barOpts({ x: 0.6, y: 1.85, w: 12.1, h: 4.85, chartColors: [H.accent5, H.accent1], title: "Во сколько раз дороже простого варианта (стоимость прогона, с инструментами)", dataLabelFormatCode: "0.0", catAxisLabelFontSize: 11 }));
  foot(s, `«На выбор агента»: ×${f(rf.min)}–${f(rf.max)}, медиана ×${f(rf.median)}. Гексагон дешевле варианта без указаний у ${cheap.length} из ${hf.n_groups}. Локальные - по времени, вне медианы.`);
}
{
  const s = slide("CONTENT", S8, "Два вывода о том, что делать",
`Четвёртый вывод практический.

Не надо на старте делать «как в лучших домах». Стартовая переплата за гексагон - от 1,2 до четырёх раз, и за десять изменений она не вернулась ни у кого.

Начните с простого. Когда появится настоящая причина для границы - вторая база, второй провайдер, вторая команда, - тогда её и проведите. К этому моменту вы будете знать, где она проходит. На старте агент строил её за минуты. Во что обойдётся поздняя граница, я не мерил. Но и тот, кто строит её заранее, этого не мерил.

И пятый вывод, про качество.

Гексагон стоил в два с половиной раза дороже и на число ошибок не повлиял: у сильных моделей их не было, у слабых они были в любом варианте.

Компилятор и тесты стоили в полтора раза дороже и убрали ошибки у всех, кроме одного сценария на тридцать три прогона, включая модель, у которой до этого не запускалось ничего.

Если у вас есть бюджет на качество, тратьте его на обратную связь для агента, а не на слои.`);
  verdicts(s, [
    ["0 из 9", "конфигураций, где гексагон окупился за 10 изменений", "Начинайте с простого и усложняйте, когда проект этого потребует", "Границу дешевле провести тогда, когда известно, где она проходит: вторая база, второй провайдер, вторая команда", true],
    ["32 из 33", "прогонов с компилятором и тестами проходят все сценарии", "Для качества инструменты важнее архитектуры", "Компилятор и тесты: ×1,45 к цене и ноль ошибок сборки. Гексагон: ×2,4 и те же ошибки", false],
  ]);
}
// ================================================================ Роль архитектора
const S9 = "Роль архитектора";
{
  const s = slide("CONTENT", S9, "1. Задавать ограничения и развивать их вместе с проектом",
`Если код пишет агент, а качество даёт компилятор, чем тогда занят архитектор? У меня получилось четыре пункта, и все про то, чего агент сам не сделает.

Первое. Архитектурные ограничения - это теперь входной параметр. Три моих варианта отличались одним абзацем текста, а счёт отличался в девять раз.

Этот абзац кто-то должен написать. И не один раз. Держите его в репозитории, рядом с кодом, и меняйте тем же коммитом.

На старте пишите то, что агент обойти не может: стек, фреймворк с его ограничениями, как хранятся деньги, с какими системами интегрируемся. И не пишите, какую архитектуру хотели бы видеть. В гексагоне я расписал её на семь пунктов, и это самый дорогой вариант. В простом было одно предложение: без слоёв, паттернов и абстракций на будущее. Это не картинка желаемой архитектуры, а запрет делать лишнее, и без него агент строил слои сам, в полтора раза дороже.

Когда проект вырастет и один файл перестанет помещаться в голову модели, - а мы видели, как на девятом шаге простой вариант у слабых моделей начинает сыпаться, - ограничения надо пересмотреть. Разбить на модули, провести первую границу.

Архитектор - тот, кто замечает этот момент.`);
  rows(s, ["На старте задавайте ограничения, а не структуру на будущее", "Добавляйте и пересматривайте правила по мере развития проекта", "Держите правила в репозитории (AGENTS.md, CLAUDE.md, спеки) и меняйте их тем же коммитом, что и код", "Проводите границу там, где она уже видна, а не там, где может понадобиться"], { x: 0.6, y: 1.8, w: 12.1, h: 4.8, num: 1 });
}
{
  const s = slide("CONTENT", S9, "2. Делать инструменты для агентов",
`Второе. Инструменты в широком смысле.

В моём эксперименте у агента были компилятор и тесты, которые он сам написал. Этого хватило, чтобы убрать ошибки. Но границы гексагона никто не проверял, и держались они на честном слове.

Правило, записанное в документе, агент прочитает и, возможно, выполнит. Правило, нарушение которого ломает сборку, он выполнит всегда.

Статический анализатор, архитектурный тест «домен не импортирует инфраструктуру», проверка схемы базы, линтер на запрещённые зависимости. Раньше писать такое было долго и скучно. Теперь это пишет тот же агент за десять минут.`);
  bullets(s, ["Правило в документе - это просьба. Правило в сборке - это ошибка компиляции", "Статические анализаторы и линтеры на зависимости", "Архитектурные тесты: например «домен не импортирует инфраструктуру»", "Проверки запуска на пустой базе, схемы, контрактов API", "Написать такой инструмент теперь стоит десять минут работы агента"], { x: 0.6, y: 1.8, w: 12.1, h: 4.8, num: 2 });
}
{
  const s = slide("CONTENT", S9, "3. Ускорять цикл «собрал - запустил - проверил - исправил»",
`Третье. Скорость обратной связи.

Агент работает циклами: собрал, запустил, прочитал вывод, исправил. Каждый оборот - это время и токены. Если сборка идёт пять минут, а тесты двадцать, агент будет либо ждать, либо перестанет их запускать.

В моём эксперименте сервис маленький, проверка быстрая, и агент запускал команды десятки раз за прогон.

Архитектурное решение, которое делает проверку быстрой, теперь окупается напрямую. Один процесс вместо десяти. Одна база вместо пяти. Тесты, которым не нужен кластер.

И дайте агенту возможность запустить программу и увидеть, что получилось: результат и логи. А ошибки показывайте все сразу, не по одной на запуск. Каждая спрятанная ошибка - это лишний оборот.`);
  rows(s, ["Архитектура, которая делает проверку быстрой, окупается сразу", "Медленная сборка и тесты - это налог на каждое изменение", "Дайте агенту возможность запустить программу, увидеть результат и логи", "Ускоряйте сборку и запуск, все ошибки отображайте сразу - это ускорит цикл"], { x: 0.6, y: 1.8, w: 12.1, h: 4.8, num: 3 });
}
{
  const s = slide("CONTENT", S9, "4. Считать цену изменения и решать, когда менять архитектуру",
`И четвёртое, ради чего я всё это затеял.

У архитектуры впервые появилась метрика, которая снимается автоматически. Сколько токенов и сколько файлов уходит на типовое изменение.

Если эта цифра растёт от месяца к месяцу, у вас проблема со структурой, и вы узнаете об этом раньше, чем команда начнёт жаловаться. Если вы провели границу и цифра не упала - граница не там.

Решение «пора усложнять» можно теперь принимать по счёту, а не по ощущению. Не надо верить ни Фаулеру, ни мне. Посчитайте у себя.`);
  stat(s, 0.6, 1.9, 5.95, 2.0, "токены на изменение", "растут от месяца к месяцу - проблема в структуре", true, 24);
  stat(s, 6.75, 1.9, 5.95, 2.0, "файлы на изменение", "провели границу, а цифра не упала - граница не там", true, 24);
  txt(s, "У архитектуры впервые есть метрика, которая снимается сама. Решение «пора усложнять» можно принимать по счёту.", { x: 0.6, y: 4.4, w: 12.1, h: 1.6, fontSize: 24 });
}

// ================================================================ А это новое?
const S10 = "А это новое?";
{
  const s = slide("CONTENT", S10, "Мы всегда это знали, но забыли",
`И последнее. Я показал цифры про агентов. Но если отойти на шаг: разве мы всего этого не знали раньше? Знали. Три вещи.

Сложная архитектура на старте. Закон Галла, тысяча девятьсот семьдесят пятый год: сложная система, которая работает, всегда выросла из простой системы, которая работала. Каждый из нас видел проект, где на старте нарисовали двадцать микросервисов и шину, а через год переписывали в монолит. Пользу сложной структуры в маленьких системах не показало ни одно исследование из тех, что я нашёл.

Инструменты. Статический анализ и архитектурные тесты помогали всегда. Но собственный анализатор стоил неделю работы человека, который знает, как устроен компилятор, и у большинства команд правила жили в вики. Теперь проверку пишет агент за минуты. А нужна она стала сильнее: исполнитель, который пишет тысячу строк в минуту, без проверок уедет далеко.

И быстрый цикл. Мы его сознательно разменяли: разрезали систему на сервисы и репозитории, чтобы пятьдесят человек не мешали друг другу, и заплатили тем, что локально ничего не запускается. Для пятидесяти человек размен был разумным. Когда агент пишет за целую команду, медленный цикл оплачивается на каждом изменении, и этот размен пора пересчитать.

Агент ничего тут не изменил. Он сделал цену видимой.`);
  const X = [
    ["1975", "Сложное на старте не работало и у людей", "Закон Галла: работающая сложная система вырастает из работающей простой"],
    ["ВСЕГДА", "Инструменты помогали", "Раньше анализатор стоил неделю человека. Теперь его пишет агент за минуты"],
    ["РАЗМЕН", "Быстрый цикл променяли на масштабирование команд", "Теперь у нас микросервисов больше чем разработчиков, а агент не может запустить код и отладить"],
  ];
  X.forEach(([k, h, d], i) => {
    const x = 0.6 + i * 4.1;
    card(s, x, 1.8, 3.9, 4.6, i === 2 ? C.text1 : undefined);
    txt(s, k, { x: x + 0.3, y: 2.05, w: 3.3, h: 0.5, fontFace: MONO, fontSize: 22, bold: true, color: i === 2 ? C.accent3 : C.accent1 });
    txt(s, h, { x: x + 0.3, y: 2.8, w: 3.3, h: 1.5, fontSize: 22, bold: true, color: i === 2 ? C.background1 : C.text1 });
    txt(s, d, { x: x + 0.3, y: 4.45, w: 3.3, h: 1.7, fontSize: 16, color: i === 2 ? C.accent6 : C.text2 });
  });
}
{
  const s = slide("FINAL", "Заключение", "Спасибо за внимание",
`Вот теперь название доклада должно быть понятно.

Всё, что я сегодня показал, хорошие инженеры знали и раньше. Начинай с простого. Не строй на вырост. Автоматизируй проверки. Держи цикл коротким.

Разница в том, что раньше это были принципы, и с ними можно было спорить. А теперь у каждого архитектурного решения есть цена в долларах, и приходит она в конце месяца.

Не верьте мне на слово. Запросы, скрипты и все семьсот двадцать шесть замеров открыты. Повторите на своём стеке и посмотрите в свой счёт.

На слайде код моего канала «Измеренная архитектура», там будут продолжения.

Спасибо. Давайте вопросы.`,
"Вопросы?");
  card(s, 0.9, 2.95, 6.3, 0.9);
  txt(s, "Проект на GitHub", { x: 1.15, y: 3.02, w: 5.8, h: 0.35, fontSize: 13, bold: true, color: C.text2 });
  s.addText([{ text: "github.com/gandjustas/ai-architecture-bill", options: { hyperlink: { url: "https://github.com/gandjustas/ai-architecture-bill" } } }], { x: 1.15, y: 3.37, w: 5.9, h: 0.4, isTextBox: true, margin: 0, fontFace: MONO, fontSize: 15, color: BRAND, valign: "middle" });
  card(s, 0.9, 4.15, 6.3, 2.75);
  s.addImage({ path: QR, x: 1.1, y: 4.3, w: 2.12, h: 2.45, altText: "QR-код канала t.me/measured_arch", hyperlink: { url: "https://t.me/measured_arch" } });
  txt(s, "Измеренная архитектура", { x: 3.55, y: 4.75, w: 3.5, h: 0.5, fontSize: 20, bold: true });
  txt(s, "t.me/measured_arch", { x: 3.55, y: 5.3, w: 3.5, h: 0.4, fontFace: MONO, fontSize: 15, color: BRAND });
  txt(s, "Канал про архитектуру, которую можно посчитать", { x: 3.55, y: 5.8, w: 3.4, h: 0.8, fontSize: 14, color: C.text2 });
  const x = 8.6, y = 0.9, w = 4.1, h = 5.9;
  s.addShape(pres.shapes.RECTANGLE, { x, y, w, h, fill: { color: C.background1 }, line: { color: EDGE, width: 0.75 }, shadow: { type: "outer", color: "000000", opacity: 0.14, blur: 14, offset: 4, angle: 90 } });
  txt(s, "ИТОГО", { x: x + 0.3, y: y + 0.3, w: w - 0.6, h: 0.45, fontFace: MONO, fontSize: 22, bold: true, align: "center" });
  const dash = (yy) => s.addShape(pres.shapes.LINE, { x: x + 0.3, y: yy, w: w - 0.6, h: 0, line: { color: H.dk2, width: 1, dashType: "dash" } });
  dash(y + 0.95);
  [["прогонов", "66"], ["шагов", "726"], ["HTTP-сценариев", "34"],
    ["гексагон вслепую", `×${f(rb.min)}–${f(rb.max)}`], ["с инструментами", `×${f(rt.min)}–${f(rt.max)}`],
    ["на выбор агента", `×${f(RS.tools.cost["free/simple"].median)}`], ["компилятор и тесты", "×1,45"], ["окупился за 10 шагов", "0 раз"],
  ].forEach(([k, v], i) => {
    const yy = y + 1.15 + i * 0.47;
    txt(s, k, { x: x + 0.3, y: yy, w: w - 0.6, h: 0.35, fontFace: MONO, fontSize: 14 });
    txt(s, v, { x: x + 0.3, y: yy, w: w - 0.6, h: 0.35, fontFace: MONO, fontSize: 14, bold: true, align: "right" });
  });
  dash(y + 5.0);
  txt(s, "Посчитайте у себя",{ x: x + 0.3, y: y + 5.2, w: w - 0.6, h: 0.4, fontFace: MONO, fontSize: 14, bold: true, color: C.accent1, align: "center" });
}

// ================================================================ Запас
{
  const s = slide("CONTENT", "Бонус","Что на самом деле подтверждается исследованиями",
`Чтобы не выплеснуть ребёнка. Что про архитектуру известно из исследований, а не из книжек.

Связность вредит, и это измерено. Диссертация в MIT: в сильно связанных частях системы продуктивность ниже на треть и больше, дефектов втрое больше. Google, тысяча двести проектов: чем выше связность, тем больше кода уходит на исправление ошибок. Но всё это большие живые системы, от пятисот файлов до миллионов строк. И это про связность, а не про названия стилей.

Сравнений «гексагон против слоёв против простого кода» в рецензируемой литературе я не нашёл ни одного.

Про агентов. Лишние инструкции в файлах контекста удорожают работу на двадцать процентов и не повышают успех. Сильным моделям структура кода по успеху почти безразлична, средним помогает.

И опыт OpenAI: миллион строк, написанных агентами. Там границы работают, но их проверяют линтеры, а не совесть агента.`);
  table(s, [["Утверждение", "Чем подтверждено", "Масштаб"],
    ["Сильная связность снижает продуктивность и повышает дефекты", "Sturtevant, MIT, 2013; Cai и др., Google, ICSE 2025", "системы от 500 файлов до 7 млн строк"],
    ["Лишние инструкции агенту стоят денег", "Gloaguen и др., 2026: +20 % стоимости", "бенчмарк на реальных репозиториях"],
    ["Сильным моделям структура почти безразлична", "CodeScene, SonarSource, 2026", "исследования вендоров"],
    ["Границы, которые проверяет линтер, агенту помогают", "OpenAI, Harness Engineering, 2026", "кейс, 1 млн строк"],
    ["Именованный стиль (Clean, Hexagonal) лучше другого", "сравнений нет, только опросы", "-"]],
    { x: 0.6, y: 1.6, w: 12.1, colW: [4.7, 4.5, 2.9], fontSize: 17, rowH: 0.85, boldFirst: false });
}

// ================================================================ сборка
(async () => {
  await pres.writeFile({ fileName: outPptx });
  await applyTheme(outPptx, THEME);
  if (CUSTOM.length) {
    const JSZip = require("jszip");
    const zip = await JSZip.loadAsync(fs.readFileSync(outPptx));
    const done = new Set();
    for (const name of Object.keys(zip.files).filter((n) => /ppt\/charts\/chart\d+\.xml$/.test(n))) {
      const xml = await zip.file(name).async("string");
      const spec = CUSTOM.find((c) => xml.includes(xesc(c.title)));
      if (spec) { zip.file(name, customLabels(xml, spec)); done.add(spec.title); }
      const fx = SERFIX.find((c) => xml.includes(xesc(c.title)));
      if (fx) {
        let k = 0, cur = await zip.file(name).async("string");
        cur = cur.replace(/<c:ser>[\s\S]*?<\/c:ser>/g, (ser) => fx.ser(ser, k++));
        cur = cur.replace(/(<c:legend><c:legendPos val="\w+"\/>)/, "$1" + fx.hideLegend.map((i) => `<c:legendEntry><c:idx val="${i}"/><c:delete val="1"/></c:legendEntry>`).join(""));
        zip.file(name, cur);
      }
    }
    if (done.size !== CUSTOM.length) throw new Error("custom labels: не найден график");
    Object.keys(zip.files).filter((n) => zip.files[n].dir).forEach((n) => { delete zip.files[n]; });
    fs.writeFileSync(outPptx, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
  }
  const WPM = 115;
  const words = (t) => t.split(/\s+/).filter(Boolean).length;
  const total = script.reduce((a, x) => a + words(x.notes), 0);
  const secs = [];
  script.forEach((x, i) => { const l = secs[secs.length - 1]; if (l && l.name === x.section) { l.to = i + 1; l.w += words(x.notes); } else secs.push({ name: x.section, from: i + 1, to: i + 1, w: words(x.notes) }); });
  let md = `# Текст выступления\n\n**«ИИ не отменяет архитектуру. Он выставляет за неё счёт»**\n\nТот же текст лежит в заметках докладчика в презентации. Слайдов: ${script.length}. Объём: ${total} слов, около ${Math.round(total / WPM)} минут при темпе ${WPM} слов в минуту.\n\n## Тайминг по разделам\n\n| Раздел | Слайды | Минут |\n|---|---|---:|\n`;
  secs.forEach((x) => { md += `| ${x.name} | ${x.from === x.to ? x.from : x.from + "–" + x.to} | ${(x.w / WPM).toFixed(1).replace(".", ",")} |\n`; });
  let cur = null;
  script.forEach((x, i) => {
    if (x.section !== cur) { md += `\n## ${x.section}\n`; cur = x.section; }
    md += `\n### Слайд ${i + 1}. ${x.title.replace(/\n/g, " ")}\n\n${x.notes}\n`;
  });
  fs.writeFileSync(outMd, md, "utf8");
  console.log(`slides ${script.length}, words ${total}, minutes ${(total / WPM).toFixed(1)}`);
})();
