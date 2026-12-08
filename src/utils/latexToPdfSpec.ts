import {
  ConversionWarning,
  PdfBlockNode,
  PdfFontFamily,
  PdfInlineNode,
  PdfListStyleSpec,
  PdfMargins,
  PdfPageSize,
  PdfSectionRuleSpec,
  PdfSectionStyleSpec,
  PdfSizeToken,
  PdfSpecConversionResult,
  PdfTemplateSpec,
  PdfTypographyScale,
} from "../types";
import { analyzeTemplate, BUILTIN_LIST_KEYS, canonicalizeTags } from "./templateParser";
import { buildLexicon, Lexicon, matchGroup, readArgs, skipFiller } from "./latexScan";

/* ---------- Scale tables (standard LaTeX article pt sizes) ---------- */

const SCALE_10PT: PdfTypographyScale = {
  huge: 24.88,
  hugeSmall: 20.74,
  large2: 17.28,
  large1: 14.4,
  large: 12.0,
  normal: 10.0,
  small: 9.0,
  footnote: 8.0,
};

const SCALE_11PT: PdfTypographyScale = {
  huge: 24.88,
  hugeSmall: 20.74,
  large2: 17.28,
  large1: 14.4,
  large: 12.0,
  normal: 10.95,
  small: 10.0,
  footnote: 9.0,
};

const SCALE_12PT: PdfTypographyScale = {
  huge: 24.88,
  hugeSmall: 24.88,
  large2: 20.74,
  large1: 17.28,
  large: 14.4,
  normal: 12.0,
  small: 10.95,
  footnote: 10.0,
};

function scaleForBaseSize(baseSizePt: number): PdfTypographyScale {
  if (baseSizePt >= 12) return { ...SCALE_12PT };
  if (baseSizePt >= 11) return { ...SCALE_11PT };
  return { ...SCALE_10PT };
}

/* ---------- Colors & Units ---------- */

const NAMED_COLORS: Record<string, string> = {
  black: "#000000",
  white: "#FFFFFF",
  blue: "#0000FF",
  navy: "#000080",
  darkblue: "#00008B",
  royalblue: "#4169E1",
  midnightblue: "#191970",
  teal: "#008080",
  cyan: "#008B8B",
  red: "#FF0000",
  darkred: "#8B0000",
  green: "#008000",
  darkgreen: "#006400",
  gray: "#808080",
  darkgray: "#404040",
  lightgray: "#C0C0C0",
  purple: "#800080",
  magenta: "#FF00FF",
  orange: "#FFA500",
  brown: "#A52A2A",
};

function resolveColor(raw: string | undefined, fallback = "#000000"): string {
  if (!raw) return fallback;
  const clean = raw.trim().toLowerCase();
  if (NAMED_COLORS[clean]) return NAMED_COLORS[clean];
  if (/^#[0-9a-f]{6}$/i.test(clean)) return clean.toUpperCase();
  if (/^[0-9a-f]{6}$/i.test(clean)) return `#${clean.toUpperCase()}`;
  return fallback;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function parseDimensionPt(raw: string | undefined, baseSizePt = 11): number | null {
  if (!raw) return null;
  const m = /^\s*([+-]?\d+(?:\.\d+)?|\.\d+)\s*(pt|bp|in|cm|mm|em|ex|pc|sp)?\s*$/i.exec(raw);
  if (!m) return null;
  const val = parseFloat(m[1]);
  if (Number.isNaN(val)) return null;
  const unit = (m[2] || "pt").toLowerCase();
  switch (unit) {
    case "pt":
    case "bp":
      return round2(val);
    case "in":
      return round2(val * 72);
    case "cm":
      return round2((val * 72) / 2.54);
    case "mm":
      return round2((val * 72) / 25.4);
    case "em":
      return round2(val * baseSizePt);
    case "ex":
      return round2(val * baseSizePt * 0.45);
    case "pc":
      return round2(val * 12);
    case "sp":
      return round2(val / 65536);
    default:
      return round2(val);
  }
}

/* ---------- Comment stripping & line helpers ---------- */

function stripLatexComments(src: string): string {
  const lines = src.split("\n");
  return lines
    .map((line) => {
      for (let i = 0; i < line.length; i++) {
        if (line[i] === "\\") {
          i++;
          continue;
        }
        if (line[i] === "%") {
          // If the comment is at the end of a macro definition line, TeX ignores the newline too.
          return line.slice(0, i);
        }
      }
      return line;
    })
    .join("\n");
}

function findPatternLine(src: string, regex: RegExp): number | undefined {
  const lines = src.split("\n");
  for (let idx = 0; idx < lines.length; idx++) {
    const line = stripLatexComments(lines[idx]);
    if (regex.test(line)) return idx + 1;
  }
  return undefined;
}

/* ---------- Preamble extraction ---------- */

const STANDARD_CLASSES = new Set([
  "article",
  "report",
  "book",
  "letter",
  "extarticle",
  "memoir",
  "scrartcl",
]);

interface PreambleInfo {
  pageSize: PdfPageSize;
  baseSizePt: number;
  margins: PdfMargins;
  fontFamily: PdfFontFamily;
  paragraphGapPt: number;
  linkColor: string;
  ruleColor: string;
  sectionStyle: PdfSectionStyleSpec;
  listStyle: PdfListStyleSpec;
  docClass: string;
  headerMeta: {
    name?: string;
    title?: string;
    email?: string;
    phone?: string;
    website?: string;
    linkedin?: string;
    github?: string;
    address?: string;
  };
  warnings: ConversionWarning[];
}

function parseKeyValues(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  let i = 0;
  while (i < raw.length) {
    while (i < raw.length && (raw[i] === "," || /\s/.test(raw[i]))) i++;
    if (i >= raw.length) break;
    const keyStart = i;
    while (i < raw.length && raw[i] !== "=" && raw[i] !== ",") i++;
    const key = raw.slice(keyStart, i).trim().toLowerCase();
    if (raw[i] === "=") {
      i++;
      while (i < raw.length && /\s/.test(raw[i])) i++;
      let val = "";
      if (raw[i] === "{") {
        const end = matchGroup(raw, i);
        val = raw.slice(i + 1, end - 1).trim();
        i = end;
      } else {
        const valStart = i;
        while (i < raw.length && raw[i] !== ",") i++;
        val = raw.slice(valStart, i).trim();
      }
      if (key) result[key] = val;
    } else {
      if (key) result[key] = "true";
    }
  }
  return result;
}

const SIZE_CMD_MAP: Record<string, PdfSizeToken> = {
  Huge: "huge",
  huge: "hugeSmall",
  LARGE: "large2",
  Large: "large1",
  large: "large",
  normalsize: "normal",
  small: "small",
  footnotesize: "footnote",
  scriptsize: "footnote",
  tiny: "footnote",
};

function collectHeadingCmds(lex: Lexicon): Set<string> {
  const cmds = new Set(lex.headingCmds);
  for (const [name, info] of lex.macros) {
    if (
      info.args === 1 &&
      !/\\(?:item|begin|end)\b/.test(info.body) &&
      (/section|heading/i.test(name) || /\\(?:hrule|titlerule)\b/.test(info.body))
    ) {
      cmds.add(name);
    }
  }
  return cmds;
}

function parseSectionFormatTokens(
  code: string,
  baseSizePt: number
): {
  headingSize?: PdfSizeToken;
  bold?: boolean;
  smallCaps?: boolean;
  uppercase?: boolean;
  align?: "left" | "center";
  spaceBeforePt?: number;
  spaceAfterPt?: number;
  hasRule?: boolean;
  ruleThicknessPt?: number;
  ruleColor?: string;
} {
  const out: ReturnType<typeof parseSectionFormatTokens> = {};
  for (const [cmd, token] of Object.entries(SIZE_CMD_MAP)) {
    if (new RegExp(`\\\\${cmd}\\b`).test(code)) {
      out.headingSize = token;
      break;
    }
  }
  if (/\\(?:bfseries|textbf)\b/.test(code)) out.bold = true;
  if (/\\(?:scshape|textsc)\b/.test(code)) out.smallCaps = true;
  if (/\\(?:uppercase|MakeUppercase)\b/.test(code)) out.uppercase = true;
  if (/\\centering\b/.test(code)) out.align = "center";
  else if (/\\raggedright\b/.test(code)) out.align = "left";

  if (/\\(?:titlerule|hrule|rule)\b/.test(code)) {
    out.hasRule = true;
    const ruleMatch = /\\rule\s*\{[^}]*\}\s*\{([^}]+)\}/.exec(code);
    if (ruleMatch) {
      const th = parseDimensionPt(ruleMatch[1], baseSizePt);
      if (th !== null && th > 0) out.ruleThicknessPt = th;
    }
    const titleruleMatch = /\\titlerule\s*\[([^\]]+)\]/.exec(code);
    if (titleruleMatch) {
      const th = parseDimensionPt(titleruleMatch[1], baseSizePt);
      if (th !== null && th > 0) out.ruleThicknessPt = th;
    }
  }

  const colorMatch = /\\color\s*\{([^}]+)\}/.exec(code);
  if (colorMatch) {
    out.ruleColor = resolveColor(colorMatch[1]);
  }

  const vspaceMatches = [...code.matchAll(/\\vspace\*?\s*\{([^}]+)\}/g)];
  if (vspaceMatches.length > 0) {
    const first = parseDimensionPt(vspaceMatches[0][1], baseSizePt);
    if (first !== null && first >= 0) out.spaceBeforePt = first;
    if (vspaceMatches.length > 1) {
      const last = parseDimensionPt(vspaceMatches[vspaceMatches.length - 1][1], baseSizePt);
      if (last !== null && last >= 0) out.spaceAfterPt = last;
    }
  }

  return out;
}

function extractPreambleInfo(rawSrc: string, cleanSrc: string, lex: Lexicon, headingCmds: Set<string>): PreambleInfo {
  const warnings: ConversionWarning[] = [];
  const docBeginIdx = cleanSrc.indexOf("\\begin{document}");
  const preamble = docBeginIdx >= 0 ? cleanSrc.slice(0, docBeginIdx) : cleanSrc;
  const body = docBeginIdx >= 0 ? cleanSrc.slice(docBeginIdx) : cleanSrc;

  // 1. Document class
  let pageSize: PdfPageSize = "letter";
  let baseSizePt = 10;
  let docClass = "article";
  const docClassMatch = /\\documentclass(?:\s*\[([^\]]*)\])?\s*\{([^}]+)\}/.exec(preamble);
  if (docClassMatch) {
    const opts = (docClassMatch[1] || "").split(",").map((s) => s.trim().toLowerCase());
    docClass = docClassMatch[2].trim();
    if (opts.includes("a4paper")) pageSize = "a4";
    else if (opts.includes("letterpaper")) pageSize = "letter";
    if (opts.includes("11pt")) baseSizePt = 11;
    else if (opts.includes("12pt")) baseSizePt = 12;
    else if (opts.includes("10pt")) baseSizePt = 10;

    if (!STANDARD_CLASSES.has(docClass.toLowerCase())) {
      warnings.push({
        code: "EXTERNAL_CLASS",
        message: `External document class "${docClass}" styling is approximated using standard layout rules.`,
        line: findPatternLine(rawSrc, /\\documentclass/),
      });
    }
  }

  // 2. Unsupported / approximated package & command warnings
  const tikzLine = findPatternLine(rawSrc, /\\usepackage(?:\[[^\]]*\])?\{[^}]*tikz[^}]*\}|\\begin\{tikzpicture\}/);
  if (tikzLine !== undefined) {
    warnings.push({
      code: "UNSUPPORTED_TIKZ",
      message: "TikZ graphics are not supported in the Built-in PDF engine and will be omitted.",
      line: tikzLine,
    });
  }
  const faLine = findPatternLine(rawSrc, /\\usepackage(?:\[[^\]]*\])?\{[^}]*fontawesome[^}]*\}|\\faIcon\b|\\fa[A-Z][a-zA-Z]+/);
  if (faLine !== undefined) {
    warnings.push({
      code: "APPROXIMATED_FONTAWESOME",
      message: "FontAwesome icons are omitted or approximated in the Built-in PDF engine.",
      line: faLine,
    });
  }
  const multicolLine = findPatternLine(rawSrc, /\\usepackage(?:\[[^\]]*\])?\{[^}]*multicol[^}]*\}|\\begin\{multicols\*?\}/);
  if (multicolLine !== undefined) {
    warnings.push({
      code: "APPROXIMATED_MULTICOL",
      message: "Multi-column layouts (multicol) are linearized into single-column blocks.",
      line: multicolLine,
    });
  }
  const tabularxLine = findPatternLine(rawSrc, /\\usepackage(?:\[[^\]]*\])?\{[^}]*tabularx[^}]*\}|\\begin\{tabularx\}/);
  if (tabularxLine !== undefined) {
    warnings.push({
      code: "APPROXIMATED_TABULARX",
      message: "tabularx tables are approximated as split rows or sequential paragraphs.",
      line: tabularxLine,
    });
  }
  const graphicsLine = findPatternLine(rawSrc, /\\includegraphics\b/);
  if (graphicsLine !== undefined) {
    warnings.push({
      code: "UNSUPPORTED_GRAPHICS",
      message: "Embedded images (\\includegraphics) are not supported in the Built-in PDF engine.",
      line: graphicsLine,
    });
  }

  // 3. Margins
  const margins: PdfMargins = { top: 72, right: 72, bottom: 72, left: 72 };
  const fullpageMatch = /\\usepackage(?:\s*\[([^\]]*)\])?\s*\{fullpage\}/.exec(preamble);
  if (fullpageMatch) {
    const opts = (fullpageMatch[1] || "").toLowerCase();
    const fpMargin = opts.includes("cm") ? round2((1.5 * 72) / 2.54) : 72;
    margins.top = fpMargin;
    margins.right = fpMargin;
    margins.bottom = fpMargin;
    margins.left = fpMargin;
  }

  const applyGeometry = (kv: Record<string, string>) => {
    if (kv.a4paper) pageSize = "a4";
    if (kv.letterpaper) pageSize = "letter";
    const all = parseDimensionPt(kv.margin, baseSizePt);
    if (all !== null && all > 0) {
      margins.top = all;
      margins.right = all;
      margins.bottom = all;
      margins.left = all;
    }
    const h = parseDimensionPt(kv.hmargin, baseSizePt);
    if (h !== null && h > 0) {
      margins.left = h;
      margins.right = h;
    }
    const v = parseDimensionPt(kv.vmargin, baseSizePt);
    if (v !== null && v > 0) {
      margins.top = v;
      margins.bottom = v;
    }
    const top = parseDimensionPt(kv.top, baseSizePt);
    const right = parseDimensionPt(kv.right ?? kv.outer, baseSizePt);
    const bottom = parseDimensionPt(kv.bottom, baseSizePt);
    const left = parseDimensionPt(kv.left ?? kv.inner, baseSizePt);
    if (top !== null && top > 0) margins.top = top;
    if (right !== null && right > 0) margins.right = right;
    if (bottom !== null && bottom > 0) margins.bottom = bottom;
    if (left !== null && left > 0) margins.left = left;
  };

  for (const m of cleanSrc.matchAll(/\\usepackage\s*\[([^\]]*)\]\s*\{geometry\}/g)) {
    applyGeometry(parseKeyValues(m[1]));
  }
  for (const m of cleanSrc.matchAll(/\\(?:new)?geometry\s*\{([^}]*)\}/g)) {
    applyGeometry(parseKeyValues(m[1]));
  }

  // \addtolength offsets (e.g. modern.tex: fullpage + oddsidemargin/textwidth/topmargin/textheight)
  let oddSideDelta = 0;
  let topMarginDelta = 0;
  let textWidthDelta = 0;
  let textHeightDelta = 0;
  for (const m of cleanSrc.matchAll(/\\addtolength\s*\{\s*\\([a-zA-Z]+)\s*\}\s*\{([^}]+)\}/g)) {
    const dim = parseDimensionPt(m[2], baseSizePt);
    if (dim === null) continue;
    if (m[1] === "oddsidemargin") oddSideDelta += dim;
    else if (m[1] === "topmargin") topMarginDelta += dim;
    else if (m[1] === "textwidth") textWidthDelta += dim;
    else if (m[1] === "textheight") textHeightDelta += dim;
  }
  if (oddSideDelta !== 0 || topMarginDelta !== 0 || textWidthDelta !== 0 || textHeightDelta !== 0) {
    margins.left = Math.max(12, round2(margins.left + oddSideDelta));
    margins.right = Math.max(12, round2(margins.right - textWidthDelta - oddSideDelta));
    margins.top = Math.max(12, round2(margins.top + topMarginDelta));
    margins.bottom = Math.max(12, round2(margins.bottom - textHeightDelta - topMarginDelta));
  }

  // 4. Font family
  let fontFamily: PdfFontFamily = "serif";
  const sansDefault =
    /\\renewcommand\*?\s*\{\s*\\familydefault\s*\}\s*\{\s*\\sfdefault\s*\}/.test(preamble) ||
    /\\usepackage(?:\[[^\]]*\])?\{(?:helvet|tgheros|roboto|lato|sourcesanspro|opensans|inter|raleway|carlito)\}/.test(
      preamble
    );
  const bodySfCount = (body.match(/\\(?:textsf|sffamily)\b/g) || []).length;
  const bodyRmCount = (body.match(/\\(?:textrm|rmfamily|scshape|textsc)\b/g) || []).length;
  if (sansDefault || (bodySfCount > 0 && bodySfCount > bodyRmCount && /^[\s\S]{0,120}\\sffamily\b/.test(body))) {
    fontFamily = "sans";
  }

  // 5. Paragraph gap (\parskip)
  let paragraphGapPt = 0;
  const parskipMatch = /\\setlength\s*\{\s*\\parskip\s*\}\s*\{([^}]+)\}|\\parskip\s*=?\s*([\d.]+\s*(?:pt|em|in|cm|mm))/.exec(
    cleanSrc
  );
  if (parskipMatch) {
    const gap = parseDimensionPt(parskipMatch[1] || parskipMatch[2], baseSizePt);
    if (gap !== null && gap >= 0) paragraphGapPt = gap;
  }

  // 6. Link color (hyperref / hypersetup)
  let linkColor = "#000000";
  let colorLinks: boolean | undefined;
  let hideLinks = false;
  let explicitUrlColor: string | undefined;
  let explicitLinkColor: string | undefined;

  for (const m of cleanSrc.matchAll(/\\usepackage\s*\[([^\]]*)\]\s*\{hyperref\}/g)) {
    const kv = parseKeyValues(m[1]);
    if (kv.hidelinks === "true") hideLinks = true;
    if (kv.colorlinks === "true") colorLinks = true;
    else if (kv.colorlinks === "false") colorLinks = false;
    if (kv.urlcolor) explicitUrlColor = resolveColor(kv.urlcolor);
    if (kv.linkcolor) explicitLinkColor = resolveColor(kv.linkcolor);
  }
  for (const m of cleanSrc.matchAll(/\\hypersetup\s*\{([^}]*)\}/g)) {
    const kv = parseKeyValues(m[1]);
    if (kv.hidelinks === "true") hideLinks = true;
    if (kv.colorlinks === "true") colorLinks = true;
    else if (kv.colorlinks === "false") colorLinks = false;
    if (kv.urlcolor) explicitUrlColor = resolveColor(kv.urlcolor);
    if (kv.linkcolor) explicitLinkColor = resolveColor(kv.linkcolor);
  }

  if (hideLinks || colorLinks === false) {
    linkColor = "#000000";
  } else if (colorLinks === true) {
    linkColor = explicitUrlColor ?? explicitLinkColor ?? "#0000FF";
  } else {
    linkColor = "#000000";
  }

  // 7. Section style
  let ruleColor = "#000000";
  const ruleSpec: PdfSectionRuleSpec = {
    enabled: false,
    thicknessPt: 0.4,
    spaceBeforePt: 2,
    spaceAfterPt: 4,
  };
  const sectionStyle: PdfSectionStyleSpec = {
    headingSize: "large",
    bold: true,
    smallCaps: false,
    uppercase: false,
    align: "left",
    spaceBeforePt: 8,
    spaceAfterPt: 4,
    rule: ruleSpec,
  };

  // Parse \titleformat{\section}{format}{label}{sep}{before}[after]
  const tfIdx = preamble.search(/\\titleformat\*?\s*\{\s*\\section\s*\}/);
  if (tfIdx >= 0) {
    const cmdEnd = preamble.indexOf("}", tfIdx) + 1;
    const { args, end: afterArgs } = readArgs(preamble, cmdEnd, 4, preamble.length);
    let afterCode = "";
    const optStart = skipFiller(preamble, afterArgs, preamble.length);
    if (preamble[optStart] === "[") {
      const optEnd = matchGroup(preamble, optStart, preamble.length);
      afterCode = preamble.slice(optStart + 1, optEnd - 1);
    }
    const formatArg = args[0] ? preamble.slice(args[0].start, args[0].end) : "";
    const beforeArg = args[3] ? preamble.slice(args[3].start, args[3].end) : "";

    const fmt = parseSectionFormatTokens(formatArg, baseSizePt);
    const bef = parseSectionFormatTokens(beforeArg, baseSizePt);
    const aft = parseSectionFormatTokens(afterCode, baseSizePt);

    sectionStyle.headingSize = fmt.headingSize ?? bef.headingSize ?? "large";
    sectionStyle.bold = Boolean(fmt.bold || bef.bold);
    sectionStyle.smallCaps = Boolean(fmt.smallCaps || bef.smallCaps);
    sectionStyle.uppercase = Boolean(fmt.uppercase || bef.uppercase);
    sectionStyle.align = fmt.align ?? "left";
    if (fmt.spaceBeforePt !== undefined && fmt.spaceBeforePt > 0) sectionStyle.spaceBeforePt = fmt.spaceBeforePt;
    if (aft.hasRule || bef.hasRule || fmt.hasRule) {
      ruleSpec.enabled = true;
      ruleSpec.thicknessPt = aft.ruleThicknessPt ?? bef.ruleThicknessPt ?? fmt.ruleThicknessPt ?? 0.4;
      if (aft.ruleColor) ruleColor = aft.ruleColor;
    } else {
      ruleSpec.enabled = false;
    }
  }

  // Parse \titlespacing{\section}{left}{before}{after}
  const tsIdx = preamble.search(/\\titlespacing\*?\s*\{\s*\\section\s*\}/);
  if (tsIdx >= 0) {
    const cmdEnd = preamble.indexOf("}", tsIdx) + 1;
    const { args } = readArgs(preamble, cmdEnd, 3, preamble.length);
    if (args[1]) {
      const sb = parseDimensionPt(preamble.slice(args[1].start, args[1].end), baseSizePt);
      if (sb !== null && sb >= 0) sectionStyle.spaceBeforePt = sb;
    }
    if (args[2]) {
      const sa = parseDimensionPt(preamble.slice(args[2].start, args[2].end), baseSizePt);
      if (sa !== null && sa >= 0) sectionStyle.spaceAfterPt = sa;
    }
  }

  // Parse custom heading macro like \newcommand{\resumesection}[1]{...}
  for (const name of headingCmds) {
    const info = lex.macros.get(name);
    if (!info) continue;
    const parsed = parseSectionFormatTokens(info.body, baseSizePt);
    if (parsed.headingSize) sectionStyle.headingSize = parsed.headingSize;
    sectionStyle.bold = Boolean(parsed.bold);
    sectionStyle.smallCaps = Boolean(parsed.smallCaps);
    sectionStyle.uppercase = Boolean(parsed.uppercase);
    if (parsed.align) sectionStyle.align = parsed.align;
    if (parsed.spaceBeforePt !== undefined) sectionStyle.spaceBeforePt = parsed.spaceBeforePt;
    if (parsed.spaceAfterPt !== undefined) sectionStyle.spaceAfterPt = parsed.spaceAfterPt;
    if (parsed.hasRule) {
      ruleSpec.enabled = true;
      if (parsed.ruleThicknessPt) ruleSpec.thicknessPt = parsed.ruleThicknessPt;
      // Extract \vspace before & after \hrule/\titlerule
      const ruleSplit = info.body.split(/\\(?:hrule|titlerule|rule(?:\s*\{[^}]*\}\s*\{[^}]*\})?)/);
      if (ruleSplit.length >= 2) {
        const beforeRuleMatch = [...ruleSplit[0].matchAll(/\\vspace\*?\s*\{([^}]+)\}/g)].pop();
        if (beforeRuleMatch) {
          const bPt = parseDimensionPt(beforeRuleMatch[1], baseSizePt);
          if (bPt !== null && bPt >= 0) ruleSpec.spaceBeforePt = bPt;
        }
        const afterRuleMatch = /\\vspace\*?\s*\{([^}]+)\}/.exec(ruleSplit[1]);
        if (afterRuleMatch) {
          const aPt = parseDimensionPt(afterRuleMatch[1], baseSizePt);
          if (aPt !== null && aPt >= 0) {
            ruleSpec.spaceAfterPt = aPt;
            sectionStyle.spaceAfterPt = aPt;
          }
        }
      }
    }
  }

  // Awesome-CV / moderncv \cvsection default rule
  if (tfIdx < 0 && headingCmds.size === 0 && /\\cvsection\b/.test(body)) {
    ruleSpec.enabled = true;
    sectionStyle.headingSize = "large";
    sectionStyle.bold = true;
  }

  // 8. List style
  const listStyle: PdfListStyleSpec = {
    bulletChar: "•",
    indentPt: 15,
    bulletGapPt: 5,
    itemGapPt: 1,
    topSepPt: 1,
  };
  for (const m of cleanSrc.matchAll(/\\begin\s*\{itemize\}\s*\[([^\]]*)\]/g)) {
    const kv = parseKeyValues(m[1]);
    if (kv.label === "") continue; // structural wrapper list, not a bullet list
    if (kv.leftmargin) {
      const lm = parseDimensionPt(kv.leftmargin, baseSizePt);
      if (lm !== null && lm > 0) listStyle.indentPt = lm;
    }
    if (kv.topsep) {
      const ts = parseDimensionPt(kv.topsep, baseSizePt);
      if (ts !== null && ts >= 0) listStyle.topSepPt = ts;
    }
    if (kv.itemsep) {
      const isep = parseDimensionPt(kv.itemsep, baseSizePt);
      if (isep !== null && isep >= 0) listStyle.itemGapPt = isep;
    }
    if (kv.noitemsep === "true") {
      listStyle.itemGapPt = 1;
    }
  }

  // 9. Header metadata macros (for \makecvheader / awesome-cv / moderncv)
  const headerMeta: PreambleInfo["headerMeta"] = {};
  const nameIdx = cleanSrc.search(/\\name\s*\{/);
  if (nameIdx >= 0) {
    const { args } = readArgs(cleanSrc, nameIdx + 5, 2);
    if (args.length === 2) {
      headerMeta.name = `${cleanSrc.slice(args[0].start, args[0].end).trim()} ${cleanSrc
        .slice(args[1].start, args[1].end)
        .trim()}`.trim();
    } else if (args.length === 1) {
      headerMeta.name = cleanSrc.slice(args[0].start, args[0].end).trim();
    }
  }
  const simpleHeaderCmd = (cmd: string): string | undefined => {
    const idx = cleanSrc.search(new RegExp(`\\\\${cmd}\\s*\\{`));
    if (idx < 0) return undefined;
    const { args } = readArgs(cleanSrc, idx + cmd.length + 1, 1);
    return args[0] ? cleanSrc.slice(args[0].start, args[0].end).trim() : undefined;
  };
  const socialCmd = (kind: string): string | undefined => {
    const m = new RegExp(`\\\\social\\s*\\[\\s*${kind}\\s*\\]\\s*\\{`).exec(cleanSrc);
    if (!m) return undefined;
    const { args } = readArgs(cleanSrc, m.index + m[0].length - 1, 1);
    return args[0] ? cleanSrc.slice(args[0].start, args[0].end).trim() : undefined;
  };
  headerMeta.title = simpleHeaderCmd("position") ?? simpleHeaderCmd("title");
  headerMeta.email = simpleHeaderCmd("email");
  headerMeta.phone = simpleHeaderCmd("mobile") ?? simpleHeaderCmd("phone");
  headerMeta.website = simpleHeaderCmd("homepage");
  headerMeta.linkedin = simpleHeaderCmd("linkedin") ?? socialCmd("linkedin");
  headerMeta.github = simpleHeaderCmd("github") ?? socialCmd("github");
  headerMeta.address = simpleHeaderCmd("address");

  return {
    pageSize,
    baseSizePt,
    margins,
    fontFamily,
    paragraphGapPt,
    linkColor,
    ruleColor,
    sectionStyle,
    listStyle,
    docClass,
    headerMeta,
    warnings,
  };
}

/* ---------- Mustache sentinel tokenization ---------- */

type SentinelTag =
  | { kind: "var"; key: string; mode?: "url" | "absurl" }
  | { kind: "open"; key: string; inverted: boolean }
  | { kind: "close"; key: string };

const SENTINEL_OPEN = "\uE000";
const SENTINEL_CLOSE = "\uE001";
const makeSentinelRe = () => new RegExp(`${SENTINEL_OPEN}(\\d+)${SENTINEL_CLOSE}`, "g");
const MUSTACHE_RE = /\{\{([#^/]?)([a-zA-Z0-9_]+)(?::(url|absurl))?\}\}/g;

function sentinelizeTags(src: string): { text: string; tags: SentinelTag[] } {
  const tags: SentinelTag[] = [];
  const canonical = canonicalizeTags(src);
  const text = canonical.replace(MUSTACHE_RE, (_m, prefix: string, key: string, mode?: string) => {
    const id = tags.length;
    if (prefix === "#" || prefix === "^") {
      tags.push({ kind: "open", key, inverted: prefix === "^" });
    } else if (prefix === "/") {
      tags.push({ kind: "close", key });
    } else {
      tags.push({ kind: "var", key, mode: mode as "url" | "absurl" | undefined });
    }
    return `${SENTINEL_OPEN}${id}${SENTINEL_CLOSE}`;
  });
  return { text, tags };
}

/* ---------- Macro expansion ---------- */

function expandUserMacros(body: string, lex: Lexicon, headingCmds: Set<string>): string {
  // Expand user-defined macros EXCEPT headingCmds (which we parse as section headings).
  // Also expand listStart/listEnd/bulletMacros so custom itemize wrappers unify with standard itemize.
  let out = body;
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    let i = 0;
    let next = "";
    while (i < out.length) {
      if (out[i] === "\\") {
        let j = i + 1;
        while (j < out.length && /[a-zA-Z@]/.test(out[j])) j++;
        const name = out.slice(i + 1, j);
        if (name && !headingCmds.has(name) && lex.macros.has(name)) {
          const info = lex.macros.get(name)!;
          // Skip definitions if any leaked into body
          if (out.slice(Math.max(0, i - 15), i).includes("newcommand")) {
            next += out[i];
            i++;
            continue;
          }
          const { args, end } = readArgs(out, j, info.args, out.length, info.optional);
          if (args.length === info.args) {
            let expanded = info.body;
            for (let a = 0; a < info.args; a++) {
              const argVal = out.slice(args[a].start, args[a].end);
              expanded = expanded.replace(new RegExp(`#${a + 1}(?![0-9])`, "g"), (_m, offset: number, whole: string) => {
                const before = whole.slice(0, offset);
                if (/(?:^|[^\\])(?:\\\\)*\\[a-zA-Z]+$/.test(before) && /^[a-zA-Z@\uE000]/.test(argVal)) {
                  return ` ${argVal}`;
                }
                return argVal;
              });
            }
            next += expanded;
            i = end;
            changed = true;
            continue;
          }
        }
      }
      next += out[i];
      i++;
    }
    out = next;
    if (!changed) break;
  }
  return out;
}

/* ---------- TeX punctuation & math decoding ---------- */

const ACCENT_MARKS: Record<string, string> = {
  "'": "\u0301",
  "`": "\u0300",
  "^": "\u0302",
  '"': "\u0308",
  "~": "\u0303",
  "=": "\u0304",
  ".": "\u0307",
  c: "\u0327",
};

const MATH_SYMBOLS: Record<string, string> = {
  sim: "~",
  approx: "≈",
  times: "×",
  rightarrow: "→",
  to: "→",
  leftarrow: "←",
  pm: "±",
  cdot: "·",
  bullet: "•",
  vert: "|",
  mid: "|",
  geq: "≥",
  leq: "≤",
  ge: "≥",
  le: "≤",
  circ: "°",
  star: "*",
  infty: "∞",
  ast: "*",
  diamond: "◇",
  Rightarrow: "⇒",
  uparrow: "↑",
  downarrow: "↓",
};

const TEXT_SYMBOL_CMDS: Record<string, string> = {
  textbar: "|",
  textbullet: "•",
  bullet: "•",
  cdot: "·",
  cdotp: "·",
  vert: "|",
  textendash: "–",
  textemdash: "—",
  ldots: "…",
  dots: "…",
  textasciitilde: "~",
  textless: "<",
  textgreater: ">",
  textbackslash: "\\",
  slash: "/",
  LaTeX: "LaTeX",
  TeX: "TeX",
  space: " ",
  quad: " ",
  qquad: " ",
  enspace: " ",
  thinspace: " ",
};

function decodePlainTexChunk(raw: string): string {
  return raw
    .replace(/\\([`'^"~=.c])\s*(?:\{([a-zA-Z])\}|([a-zA-Z]))/g, (_m, accent: string, a?: string, b?: string) =>
      ((a || b || "") + ACCENT_MARKS[accent]).normalize("NFC")
    )
    .replace(/\\([&%$#_{}])/g, "$1")
    .replace(/\\[-@/]/g, "")
    .replace(/\\[ ,;:!]/g, " ")
    .replace(/~/g, " ")
    .replace(/---/g, "—")
    .replace(/--/g, "–")
    .replace(/``|''/g, '"')
    .replace(/\s+/g, " ");
}

function decodeMathChunk(inner: string): string {
  return inner
    .replace(/\\([a-zA-Z]+)\s*/g, (_m, name: string) => MATH_SYMBOLS[name] ?? "")
    .replace(/\\(.)/g, "$1")
    .replace(/[{}^_]/g, "")
    .trim();
}

/* ---------- Inline parser ---------- */

interface InlineStyle {
  bold?: boolean;
  italic?: boolean;
  smallCaps?: boolean;
  underline?: boolean;
  uppercase?: boolean;
  fontSize?: PdfSizeToken;
  color?: string;
}

function applyStyle<T extends Record<string, unknown>>(obj: T, style: InlineStyle): T {
  const res: Record<string, unknown> = { ...obj };
  if (style.bold) res.bold = true;
  if (style.italic) res.italic = true;
  if (style.smallCaps) res.smallCaps = true;
  if (style.underline) res.underline = true;
  if (style.uppercase) res.uppercase = true;
  if (style.fontSize) res.fontSize = style.fontSize;
  if (style.color) res.color = style.color;
  return res as T;
}

function sameInlineStyle(a: Extract<PdfInlineNode, { type: "text" }>, b: Extract<PdfInlineNode, { type: "text" }>): boolean {
  return (
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    Boolean(a.smallCaps) === Boolean(b.smallCaps) &&
    Boolean(a.underline) === Boolean(b.underline) &&
    Boolean(a.uppercase) === Boolean(b.uppercase) &&
    a.fontSize === b.fontSize &&
    a.color === b.color
  );
}

function mergeAdjacentTextNodes(nodes: PdfInlineNode[]): PdfInlineNode[] {
  const out: PdfInlineNode[] = [];
  for (const n of nodes) {
    if (n.type === "text") {
      if (!n.value) continue;
      const prev = out[out.length - 1];
      if (prev && prev.type === "text" && sameInlineStyle(prev, n)) {
        prev.value = (prev.value + n.value).replace(/ {2,}/g, " ");
      } else {
        out.push({ ...n });
      }
    } else if (n.type === "inline_cond") {
      const children = mergeAdjacentTextNodes(n.children);
      if (children.length > 0) out.push({ ...n, children });
    } else if (n.type === "link") {
      out.push({
        ...n,
        url: mergeAdjacentTextNodes(n.url),
        label: mergeAdjacentTextNodes(n.label),
      });
    } else {
      out.push(n);
    }
  }
  return out;
}

function trimEdgeSpaces(nodes: PdfInlineNode[]): PdfInlineNode[] {
  const merged = mergeAdjacentTextNodes(nodes);
  while (merged.length > 0 && merged[0].type === "text") {
    const trimmed = merged[0].value.replace(/^\s+/, "");
    if (!trimmed) merged.shift();
    else {
      merged[0] = { ...merged[0], value: trimmed };
      break;
    }
  }
  while (merged.length > 0 && merged[merged.length - 1].type === "text") {
    const last = merged[merged.length - 1] as Extract<PdfInlineNode, { type: "text" }>;
    const trimmed = last.value.replace(/\s+$/, "");
    if (!trimmed) merged.pop();
    else {
      merged[merged.length - 1] = { ...last, value: trimmed };
      break;
    }
  }
  return merged;
}

function parseUrlInline(raw: string, tags: SentinelTag[]): PdfInlineNode[] {
  const nodes: PdfInlineNode[] = [];
  // Strip hard-coded http(s):// directly before a var sentinel
  const cleaned = raw.trim().replace(new RegExp(`^https?:\\/\\/(?=${SENTINEL_OPEN}\\d+${SENTINEL_CLOSE})`, "i"), "");
  let last = 0;
  const re = makeSentinelRe();
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    if (m.index > last) {
      const lit = cleaned.slice(last, m.index).replace(/\\([%#&_])/g, "$1");
      if (lit) nodes.push({ type: "text", value: lit });
    }
    const tag = tags[Number(m[1])];
    if (tag?.kind === "var") {
      const isAtStart = m.index === 0;
      nodes.push({
        type: "var",
        key: tag.key,
        mode: isAtStart ? "absurl" : "url",
      });
    }
    last = m.index + m[0].length;
  }
  if (last < cleaned.length) {
    const lit = cleaned.slice(last).replace(/\\([%#&_])/g, "$1");
    if (lit) nodes.push({ type: "text", value: lit });
  }
  return nodes;
}

function parseInlineRuns(
  src: string,
  tags: SentinelTag[],
  baseStyle: InlineStyle = {},
  baseSizePt = 11
): PdfInlineNode[] {
  interface Frame {
    key: string | null;
    inverted: boolean;
    children: PdfInlineNode[];
  }
  const root: Frame = { key: null, inverted: false, children: [] };
  const stack: Frame[] = [root];
  const top = () => stack[stack.length - 1];

  const pushText = (rawText: string, style: InlineStyle) => {
    if (!rawText) return;
    top().children.push(applyStyle({ type: "text", value: rawText }, style));
  };

  const walk = (s: string, inheritedStyle: InlineStyle) => {
    const localStyle: InlineStyle = { ...inheritedStyle };
    let i = 0;
    let textStart = 0;

    const flushPlain = (endIdx: number) => {
      if (endIdx > textStart) {
        const decoded = decodePlainTexChunk(s.slice(textStart, endIdx));
        pushText(decoded, localStyle);
      }
    };

    while (i < s.length) {
      const c = s[i];

      // Sentinel tag
      if (c === SENTINEL_OPEN) {
        const closeIdx = s.indexOf(SENTINEL_CLOSE, i + 1);
        if (closeIdx > i) {
          flushPlain(i);
          const tag = tags[Number(s.slice(i + 1, closeIdx))];
          if (tag) {
            if (tag.kind === "var") {
              top().children.push(
                applyStyle({ type: "var", key: tag.key, ...(tag.mode ? { mode: tag.mode } : {}) }, localStyle)
              );
            } else if (tag.kind === "open") {
              stack.push({ key: tag.key, inverted: tag.inverted, children: [] });
            } else if (tag.kind === "close") {
              const depth = stack.map((f) => f.key).lastIndexOf(tag.key);
              if (depth > 0) {
                while (stack.length - 1 > depth) {
                  const unclosed = stack.pop()!;
                  top().children.push(...unclosed.children);
                }
                const closed = stack.pop()!;
                top().children.push({
                  type: "inline_cond",
                  key: closed.key!,
                  ...(closed.inverted ? { inverted: true } : {}),
                  children: mergeAdjacentTextNodes(closed.children),
                });
              }
            }
          }
          i = closeIdx + 1;
          textStart = i;
          continue;
        }
      }

      // Brace group
      if (c === "{") {
        flushPlain(i);
        const close = matchGroup(s, i);
        walk(s.slice(i + 1, close - 1), { ...localStyle });
        i = close;
        textStart = i;
        continue;
      }

      // Stray closing brace never prints literally in LaTeX (escaped \} is handled below)
      if (c === "}") {
        flushPlain(i);
        i++;
        textStart = i;
        continue;
      }

      // Inline math $...$
      if (c === "$") {
        flushPlain(i);
        const display = s[i + 1] === "$";
        const openLen = display ? 2 : 1;
        let j = i + openLen;
        while (j < s.length && !(s[j] === "$" && s[j - 1] !== "\\")) j++;
        const decoded = decodeMathChunk(s.slice(i + openLen, j));
        if (decoded) pushText(decoded, localStyle);
        i = Math.min(s.length, j + openLen);
        textStart = i;
        continue;
      }

      // Backslash command
      if (c === "\\") {
        const nextChar = s[i + 1];
        if (nextChar === undefined) break;
        // Escaped punctuation or accent stays in plain chunk for decodePlainTexChunk
        if ("&%$#_{} ,;:!-@/".includes(nextChar) || ACCENT_MARKS[nextChar] !== undefined) {
          if (ACCENT_MARKS[nextChar] !== undefined) {
            let j = i + 2;
            if (s[j] === "{") j = matchGroup(s, j);
            else if (s[j] && /[a-zA-Z]/.test(s[j])) j++;
            i = j;
            continue;
          }
          i += 2;
          continue;
        }
        if (nextChar === "\\") {
          flushPlain(i);
          top().children.push({ type: "line_break" });
          let j = i + 2;
          if (s[j] === "*") j++;
          const k = skipFiller(s, j);
          i = s[k] === "[" ? matchGroup(s, k) : j;
          textStart = i;
          continue;
        }
        if (!/[a-zA-Z]/.test(nextChar)) {
          flushPlain(i);
          i += 2;
          textStart = i;
          continue;
        }

        flushPlain(i);
        let j = i + 1;
        while (j < s.length && /[a-zA-Z]/.test(s[j])) j++;
        const cmd = s.slice(i + 1, j);
        if (s[j] === "*") j++;

        // Handle commands
        if (cmd === "href") {
          const { args, end } = readArgs(s, j, 2);
          if (args.length === 2) {
            const urlNodes = parseUrlInline(s.slice(args[0].start, args[0].end), tags);
            const labelNodes = trimEdgeSpaces(parseInlineRuns(s.slice(args[1].start, args[1].end), tags, localStyle, baseSizePt));
            top().children.push({
              type: "link",
              url: urlNodes,
              label: labelNodes,
              ...(localStyle.bold ? { bold: true } : {}),
              ...(localStyle.italic ? { italic: true } : {}),
              ...(localStyle.underline ? { underline: true } : {}),
              ...(localStyle.fontSize ? { fontSize: localStyle.fontSize } : {}),
            });
            i = end;
            textStart = i;
            continue;
          }
        } else if (cmd === "url") {
          const { args, end } = readArgs(s, j, 1);
          if (args.length === 1) {
            const rawUrl = s.slice(args[0].start, args[0].end);
            const urlNodes = parseUrlInline(rawUrl, tags);
            const labelNodes = trimEdgeSpaces(parseInlineRuns(rawUrl, tags, localStyle, baseSizePt));
            top().children.push({
              type: "link",
              url: urlNodes,
              label: labelNodes,
              ...(localStyle.bold ? { bold: true } : {}),
              ...(localStyle.italic ? { italic: true } : {}),
              ...(localStyle.underline ? { underline: true } : {}),
              ...(localStyle.fontSize ? { fontSize: localStyle.fontSize } : {}),
            });
            i = end;
            textStart = i;
            continue;
          }
        } else if (
          cmd === "textbf" ||
          cmd === "textit" ||
          cmd === "emph" ||
          cmd === "textsl" ||
          cmd === "textsc" ||
          cmd === "underline" ||
          cmd === "uline" ||
          cmd === "uppercase" ||
          cmd === "MakeUppercase" ||
          cmd === "textsf" ||
          cmd === "textrm" ||
          cmd === "textup" ||
          cmd === "textmd" ||
          cmd === "texttt" ||
          cmd === "mbox"
        ) {
          const { args, end } = readArgs(s, j, 1);
          if (args.length === 1) {
            const childStyle: InlineStyle = { ...localStyle };
            if (cmd === "textbf") childStyle.bold = true;
            else if (cmd === "textit" || cmd === "emph" || cmd === "textsl") childStyle.italic = true;
            else if (cmd === "textsc") childStyle.smallCaps = true;
            else if (cmd === "underline" || cmd === "uline") childStyle.underline = true;
            else if (cmd === "uppercase" || cmd === "MakeUppercase") childStyle.uppercase = true;
            walk(s.slice(args[0].start, args[0].end), childStyle);
            i = end;
            textStart = i;
            continue;
          }
        } else if (cmd === "textcolor") {
          const { args, end } = readArgs(s, j, 2);
          if (args.length === 2) {
            const cHex = resolveColor(s.slice(args[0].start, args[0].end));
            walk(s.slice(args[1].start, args[1].end), { ...localStyle, color: cHex });
            i = end;
            textStart = i;
            continue;
          }
        } else if (cmd === "color") {
          const { args, end } = readArgs(s, j, 1);
          if (args.length === 1) {
            localStyle.color = resolveColor(s.slice(args[0].start, args[0].end));
            i = end;
            textStart = i;
            continue;
          }
        } else if (cmd === "bfseries") {
          localStyle.bold = true;
        } else if (cmd === "itshape" || cmd === "slshape") {
          localStyle.italic = true;
        } else if (cmd === "scshape") {
          localStyle.smallCaps = true;
        } else if (SIZE_CMD_MAP[cmd]) {
          localStyle.fontSize = SIZE_CMD_MAP[cmd];
        } else if (TEXT_SYMBOL_CMDS[cmd] !== undefined) {
          // Consume empty {} after command like \textbar{}
          let after = j;
          const f = skipFiller(s, after);
          if (s[f] === "{" && s[f + 1] === "}") after = f + 2;
          pushText(TEXT_SYMBOL_CMDS[cmd], localStyle);
          i = after;
          textStart = i;
          continue;
        } else if (cmd === "vspace" || cmd === "hspace" || cmd === "faIcon" || cmd === "raisebox" || cmd === "phantom") {
          const { end } = readArgs(s, j, 1);
          i = end;
          textStart = i;
          continue;
        } else if (cmd === "noindent" || cmd === "centering" || cmd === "raggedright" || cmd === "raggedleft" || cmd === "newline") {
          if (cmd === "newline") top().children.push({ type: "line_break" });
        } else if (cmd === "par") {
          top().children.push({ type: "line_break" });
        } else {
          // Unknown command: skip optional/1 brace arg if it's a decorative icon like \faEnvelope
          if (/^fa[A-Z]/.test(cmd)) {
            i = j;
            textStart = i;
            continue;
          }
        }

        // Control word swallows following spaces/tabs
        let k = j;
        if (s[k] === "{" && s[k + 1] === "}") k += 2;
        while (k < s.length && (s[k] === " " || s[k] === "\t")) k++;
        i = k;
        textStart = i;
        continue;
      }

      i++;
    }
    flushPlain(s.length);
  };

  walk(src, baseStyle);

  // Dissolve any unclosed inline frames
  while (stack.length > 1) {
    const unclosed = stack.pop()!;
    top().children.push(...unclosed.children);
  }

  return mergeAdjacentTextNodes(root.children);
}

/* ---------- Block parser ---------- */

function classifyHeadingKey(headingText: string): string {
  const h = headingText.toLowerCase().replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
  if (/^(?:(?:professional|career|executive|personal)\s+)?(?:summary|profile|objective|overview|statement)$|^about(?: me)?$/.test(h)) {
    return "summary";
  }
  if (/\bprojects?\b|\bportfolio\b/.test(h)) return "projects";
  if (/experience|employment|work history|career history|professional background|internships?\b|positions?\b/.test(h)) {
    return "experience";
  }
  if (/education|academic background|academics|qualifications|schooling/.test(h)) return "education";
  if (/skills|competenc|technolog|expertise|proficienc|toolbox|tools/.test(h)) return "skills";
  return h.replace(/\s+/g, "_") || "section";
}

function headingPlainText(nodes: PdfInlineNode[]): string {
  return nodes
    .map((n) => {
      if (n.type === "text") return n.value;
      if (n.type === "var") return n.key;
      if (n.type === "inline_cond") return headingPlainText(n.children);
      return "";
    })
    .join("")
    .trim();
}

/** Splits a raw inline LaTeX chunk on top-level `\hfill` (even if inside an inline conditional). */
function splitOnHfill(
  chunk: string,
  tags: SentinelTag[],
  baseSizePt: number
): { hasHfill: boolean; left: PdfInlineNode[]; right: PdfInlineNode[] } {
  // Find \hfill at brace depth 0 (or inside an open sentinel block)
  let hfillIdx = -1;
  let depth = 0;
  for (let i = 0; i < chunk.length; i++) {
    if (chunk[i] === "\\") {
      if (depth === 0 && /^\\hfill\b/.test(chunk.slice(i))) {
        hfillIdx = i;
        break;
      }
      i++;
      continue;
    }
    if (chunk[i] === "{") depth++;
    else if (chunk[i] === "}") depth = Math.max(0, depth - 1);
  }
  if (hfillIdx < 0) {
    return { hasHfill: false, left: trimEdgeSpaces(parseInlineRuns(chunk, tags, {}, baseSizePt)), right: [] };
  }

  let leftRaw = chunk.slice(0, hfillIdx);
  // In TeX, \hfill is a control word and swallows following whitespace
  let rightRaw = chunk.slice(hfillIdx + "\\hfill".length).replace(/^[ \t]+/, "");

  // Check if any sentinel open tag in leftRaw isn't closed before hfillIdx (e.g. {{#location}} \hfill {{location}}{{/location}})
  const openInLeft: number[] = [];
  for (const m of leftRaw.matchAll(makeSentinelRe())) {
    const idx = Number(m[1]);
    const tag = tags[idx];
    if (tag?.kind === "open") openInLeft.push(idx);
    else if (tag?.kind === "close") {
      for (let k = openInLeft.length - 1; k >= 0; k--) {
        if (tags[openInLeft[k]].kind === "open" && tags[openInLeft[k]].key === tag.key) {
          openInLeft.splice(k, 1);
          break;
        }
      }
    }
  }
  if (openInLeft.length > 0) {
    // Move the unclosed open tag(s) from the tail of leftRaw to the start of rightRaw
    // (only if there is nothing between the unclosed open tag and \hfill except whitespace)
    for (let k = openInLeft.length - 1; k >= 0; k--) {
      const openIdx = openInLeft[k];
      const sentinel = `${SENTINEL_OPEN}${openIdx}${SENTINEL_CLOSE}`;
      const pos = leftRaw.lastIndexOf(sentinel);
      if (pos >= 0 && /^\s*$/.test(leftRaw.slice(pos + sentinel.length))) {
        leftRaw = leftRaw.slice(0, pos);
        rightRaw = sentinel + rightRaw;
      } else {
        // Close it on left and reopen on right
        const closeTag: SentinelTag = { kind: "close", key: (tags[openIdx] as { key: string }).key };
        const closeId = tags.length;
        tags.push(closeTag);
        leftRaw += `${SENTINEL_OPEN}${closeId}${SENTINEL_CLOSE}`;
        rightRaw = `${sentinel}${rightRaw}`;
      }
    }
  }

  const left = trimEdgeSpaces(parseInlineRuns(leftRaw, tags, {}, baseSizePt));
  const right = trimEdgeSpaces(parseInlineRuns(rightRaw, tags, {}, baseSizePt));
  return { hasHfill: true, left, right };
}

function collectLeafFontSizes(runs: PdfInlineNode[], out: Array<PdfSizeToken | undefined>): void {
  for (const r of runs) {
    if (r.type === "line_break") continue;
    if (r.type === "inline_cond") {
      collectLeafFontSizes(r.children, out);
    } else {
      out.push(r.fontSize);
    }
  }
}

function inferParagraphFontSize(runs: PdfInlineNode[]): PdfSizeToken | undefined {
  const sizes: Array<PdfSizeToken | undefined> = [];
  collectLeafFontSizes(runs, sizes);
  if (sizes.length > 0 && sizes[0] && sizes.every((s) => s === sizes[0])) {
    return sizes[0];
  }
  return undefined;
}

function splitParagraphOnLineBreaks(para: Extract<PdfBlockNode, { type: "paragraph" }>): PdfBlockNode[] {
  const hasBreak = para.runs.some((r) => r.type === "line_break");
  if (!hasBreak) return [para];

  const groups: PdfInlineNode[][] = [[]];
  for (const r of para.runs) {
    if (r.type === "line_break") {
      groups.push([]);
    } else {
      groups[groups.length - 1].push(r);
    }
  }
  const out: PdfBlockNode[] = [];
  const cleanedGroups = groups.map(trimEdgeSpaces).filter((g) => g.length > 0);
  for (let idx = 0; idx < cleanedGroups.length; idx++) {
    const runs = cleanedGroups[idx];
    const fs = inferParagraphFontSize(runs) ?? para.fontSize;
    out.push({
      type: "paragraph",
      ...(para.align ? { align: para.align } : {}),
      ...(fs ? { fontSize: fs } : {}),
      ...(idx === cleanedGroups.length - 1 && para.spaceAfterPt !== undefined ? { spaceAfterPt: para.spaceAfterPt } : {}),
      runs,
    });
  }
  return out;
}

function parseLineAsBlocks(
  lineChunk: string,
  tags: SentinelTag[],
  baseSizePt: number,
  align?: "left" | "center" | "right"
): PdfBlockNode[] {
  let raw = lineChunk.trim();
  if (!raw) return [];

  // Check trailing \vspace{...}
  let spaceAfterPt: number | undefined;
  const vspaceTrail = /\\vspace\*?\s*\{([^}]+)\}\s*$/.exec(raw);
  if (vspaceTrail) {
    const pt = parseDimensionPt(vspaceTrail[1], baseSizePt);
    if (pt !== null && pt > 0) spaceAfterPt = pt;
    raw = raw.slice(0, vspaceTrail.index).trim();
  }
  // Remove trailing \\
  raw = raw.replace(/\\\\\*?(?:\s*\[[^\]]*\])?\s*$/, "").trim();
  if (!raw) return [];

  // If the entire line is wrapped in a single sentinel conditional (e.g. {{#title}}...{{/title}})
  const openM = new RegExp(`^${SENTINEL_OPEN}(\\d+)${SENTINEL_CLOSE}`).exec(raw);
  const closeM = new RegExp(`${SENTINEL_OPEN}(\\d+)${SENTINEL_CLOSE}$`).exec(raw);
  if (openM && closeM && openM[1] !== closeM[1]) {
    const oTag = tags[Number(openM[1])];
    const cTag = tags[Number(closeM[1])];
    if (oTag?.kind === "open" && cTag?.kind === "close" && oTag.key === cTag.key) {
      const inner = raw.slice(openM[0].length, raw.length - closeM[0].length);
      let depth = 1;
      let closedEarly = false;
      for (const m of inner.matchAll(makeSentinelRe())) {
        const t = tags[Number(m[1])];
        if (t?.kind === "open" && t.key === oTag.key) depth++;
        else if (t?.kind === "close" && t.key === oTag.key) {
          depth--;
          if (depth === 0) {
            closedEarly = true;
            break;
          }
        }
      }
      if (!closedEarly) {
        // Strip leading \\ inside {{#details}}\\...{{/details}}
        const innerCleaned = inner.replace(/^\s*\\\\\*?(?:\s*\[[^\]]*\])?\s*/, "");
        const innerBlocks = parseLineAsBlocks(innerCleaned, tags, baseSizePt, align);
        if (innerBlocks.length === 0) return [];
        if (spaceAfterPt !== undefined) {
          const last = innerBlocks[innerBlocks.length - 1];
          if (last.type === "paragraph" || last.type === "split_row") {
            last.spaceAfterPt = spaceAfterPt;
          }
        }
        return [
          {
            type: "conditional",
            key: oTag.key,
            ...(oTag.inverted ? { inverted: true } : {}),
            children: innerBlocks,
          },
        ];
      }
    }
  }

  const { hasHfill, left, right } = splitOnHfill(raw, tags, baseSizePt);
  if (hasHfill) {
    if (left.length === 0 && right.length === 0) return [];
    const node: PdfBlockNode = {
      type: "split_row",
      left,
      ...(right.length > 0 ? { right } : {}),
      ...(spaceAfterPt !== undefined ? { spaceAfterPt } : {}),
    };
    const fs = inferParagraphFontSize([...left, ...right]);
    if (fs) node.fontSize = fs;
    return [node];
  }

  if (left.length === 0) return [];
  const fs = inferParagraphFontSize(left);
  const para: Extract<PdfBlockNode, { type: "paragraph" }> = {
    type: "paragraph",
    ...(align ? { align } : {}),
    ...(fs ? { fontSize: fs } : {}),
    ...(spaceAfterPt !== undefined ? { spaceAfterPt } : {}),
    runs: left,
  };
  return splitParagraphOnLineBreaks(para);
}

/** Splits a raw LaTeX text chunk into lines separated by top-level `\\` or blank lines, respecting braces and conditional line blocks. */
function splitLinesTopLevel(src: string, tags?: SentinelTag[]): string[] {
  const lines: string[] = [];
  let start = 0;
  let depth = 0;
  let sentinelDepth = 0;

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (tags && c === SENTINEL_OPEN) {
      const closeIdx = src.indexOf(SENTINEL_CLOSE, i + 1);
      if (closeIdx > i) {
        const tag = tags[Number(src.slice(i + 1, closeIdx))];
        if (tag?.kind === "open") {
          // If {{#cond}} starts on a new line after previous content and immediately begins with \\, split BEFORE {{#cond}}
          if (
            depth === 0 &&
            sentinelDepth === 0 &&
            i > start &&
            /^\s*\\\\/.test(src.slice(closeIdx + 1)) &&
            !/^\s*$/.test(src.slice(start, i))
          ) {
            lines.push(src.slice(start, i));
            start = i;
          }
          sentinelDepth++;
        } else if (tag?.kind === "close") {
          sentinelDepth = Math.max(0, sentinelDepth - 1);
          // If closing a line-level conditional that had \\ inside it, split AFTER {{/cond}}
          if (
            depth === 0 &&
            sentinelDepth === 0 &&
            /\\\\/.test(src.slice(start, i)) &&
            /\S/.test(src.slice(closeIdx + 1))
          ) {
            lines.push(src.slice(start, closeIdx + 1));
            start = closeIdx + 1;
          }
        }
        i = closeIdx;
        continue;
      }
    }
    if (c === "{") {
      depth++;
      continue;
    }
    if (c === "}") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0 && sentinelDepth === 0 && c === "\\" && src[i + 1] === "\\") {
      let j = i + 2;
      if (src[j] === "*") j++;
      const k = skipFiller(src, j);
      if (src[k] === "[") j = matchGroup(src, k);
      const after = skipFiller(src, j);
      const vs = /^\\vspace\*?\s*\{[^}]+\}/.exec(src.slice(after));
      if (vs) j = after + vs[0].length;
      lines.push(src.slice(start, j));
      start = j;
      i = j - 1;
      continue;
    }
    if (depth === 0 && sentinelDepth === 0 && c === "\n") {
      let j = i + 1;
      while (j < src.length && (src[j] === " " || src[j] === "\t" || src[j] === "\r")) j++;
      if (src[j] === "\n") {
        lines.push(src.slice(start, i));
        start = j + 1;
        i = j;
      }
    }
  }
  if (start < src.length) lines.push(src.slice(start));
  return lines;
}

function parseInlineBlockSegment(
  src: string,
  tags: SentinelTag[],
  baseSizePt: number,
  align?: "left" | "center" | "right"
): PdfBlockNode[] {
  const blocks: PdfBlockNode[] = [];
  const rawLines = splitLinesTopLevel(src, tags);
  for (const line of rawLines) {
    blocks.push(...parseLineAsBlocks(line, tags, baseSizePt, align));
  }
  return blocks;
}

function parseTabularToBlocks(
  envBody: string,
  colSpec: string,
  tags: SentinelTag[],
  baseSizePt: number
): PdfBlockNode[] {
  const blocks: PdfBlockNode[] = [];
  const rows = splitLinesTopLevel(envBody);
  const isTwoCol =
    /\\extracolsep/.test(colSpec) ||
    colSpec.replace(/@\{[^}]*\}/g, "").replace(/[^lrcpX]/g, "").length === 2;

  for (const row of rows) {
    const cleanRow = row.replace(/\\\\\*?(?:\s*\[[^\]]*\])?\s*$/, "").trim();
    if (!cleanRow || /^\\hline\b/.test(cleanRow)) continue;
    // Split on top-level `&`
    const cells: string[] = [];
    let start = 0;
    let depth = 0;
    for (let i = 0; i < cleanRow.length; i++) {
      if (cleanRow[i] === "\\" && cleanRow[i + 1] === "&") {
        i++;
        continue;
      }
      if (cleanRow[i] === "{") depth++;
      else if (cleanRow[i] === "}") depth = Math.max(0, depth - 1);
      else if (depth === 0 && cleanRow[i] === "&") {
        cells.push(cleanRow.slice(start, i));
        start = i + 1;
      }
    }
    cells.push(cleanRow.slice(start));

    if (isTwoCol && cells.length === 2) {
      const left = trimEdgeSpaces(parseInlineRuns(cells[0], tags, {}, baseSizePt));
      const right = trimEdgeSpaces(parseInlineRuns(cells[1], tags, {}, baseSizePt));
      if (left.length > 0 || right.length > 0) {
        const fs = inferParagraphFontSize([...left, ...right]);
        blocks.push({
          type: "split_row",
          ...(fs ? { fontSize: fs } : {}),
          left,
          ...(right.length > 0 ? { right } : {}),
        });
      }
    } else {
      const joined = cells.map((c) => c.trim()).filter(Boolean).join(" ");
      blocks.push(...parseLineAsBlocks(joined, tags, baseSizePt));
    }
  }
  return blocks;
}

function unwrapSizeItemWrapper(envBody: string): { body: string; fontSize?: PdfSizeToken } {
  let body = envBody.trim();
  let fontSize: PdfSizeToken | undefined;

  for (let pass = 0; pass < 3; pass++) {
    const cmdMatch = /^\\([a-zA-Z]+)\s*\{/.exec(body);
    if (cmdMatch && SIZE_CMD_MAP[cmdMatch[1]]) {
      const openIdx = body.indexOf("{", cmdMatch[1].length);
      if (matchGroup(body, openIdx) === body.length) {
        fontSize = fontSize ?? SIZE_CMD_MAP[cmdMatch[1]];
        body = body.slice(openIdx + 1, body.length - 1).trim();
        continue;
      }
    }
    if (body.startsWith("{") && matchGroup(body, 0) === body.length) {
      const inner = body.slice(1, -1).trim();
      const declMatch = /^\\([a-zA-Z]+)\b\s*/.exec(inner);
      if (declMatch && SIZE_CMD_MAP[declMatch[1]]) {
        fontSize = fontSize ?? SIZE_CMD_MAP[declMatch[1]];
        body = inner.slice(declMatch[0].length).trim();
        continue;
      }
    }
    break;
  }

  return { body, fontSize };
}

function stripStructuralListItems(envBody: string): string {
  let out = "";
  let envDepth = 0;
  let i = 0;
  while (i < envBody.length) {
    if (envBody[i] === "\\") {
      const slice = envBody.slice(i);
      const beginMatch = /^\\begin\s*\{[^}]+\}/.exec(slice);
      if (beginMatch) {
        envDepth++;
        out += beginMatch[0];
        i += beginMatch[0].length;
        continue;
      }
      const endMatch = /^\\end\s*\{[^}]+\}/.exec(slice);
      if (endMatch) {
        envDepth = Math.max(0, envDepth - 1);
        out += endMatch[0];
        i += endMatch[0].length;
        continue;
      }
      if (envDepth === 0 && /^\\item\b/.test(slice)) {
        let after = i + 5;
        const optStart = skipFiller(envBody, after);
        if (envBody[optStart] === "[") after = matchGroup(envBody, optStart);
        const bodyStart = skipFiller(envBody, after);
        if (envBody[bodyStart] === "{") {
          const close = matchGroup(envBody, bodyStart);
          out += envBody.slice(bodyStart + 1, close - 1);
          i = close;
          continue;
        }
        i = after;
        continue;
      }
    }
    out += envBody[i];
    i++;
  }
  return out;
}

function applyFallbackFontSize(blocks: PdfBlockNode[], fontSize: PdfSizeToken | undefined): PdfBlockNode[] {
  if (!fontSize) return blocks;
  return blocks.map((b) => {
    if (b.type === "paragraph" || b.type === "split_row" || b.type === "bullets") {
      return b.fontSize ? b : { ...b, fontSize };
    }
    if (b.type === "conditional") {
      return { ...b, children: applyFallbackFontSize(b.children, fontSize) };
    }
    return b;
  });
}

function splitItemizeItems(envBody: string): string[] {
  const items: string[] = [];
  let braceDepth = 0;
  let envDepth = 0;
  let currentStart = -1;
  for (let i = 0; i < envBody.length; i++) {
    const c = envBody[i];
    if (c === "{") {
      braceDepth++;
      continue;
    }
    if (c === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      continue;
    }
    if (c === "\\") {
      const slice = envBody.slice(i);
      const beginMatch = /^\\begin\s*\{[^}]+\}/.exec(slice);
      if (beginMatch) {
        envDepth++;
        i += beginMatch[0].length - 1;
        continue;
      }
      const endMatch = /^\\end\s*\{[^}]+\}/.exec(slice);
      if (endMatch) {
        envDepth = Math.max(0, envDepth - 1);
        i += endMatch[0].length - 1;
        continue;
      }
      if (braceDepth === 0 && envDepth === 0 && /^\\item\b/.test(slice)) {
        if (currentStart >= 0) items.push(envBody.slice(currentStart, i));
        let after = i + 5;
        const k = skipFiller(envBody, after);
        if (envBody[k] === "[") after = matchGroup(envBody, k);
        currentStart = after;
        i = after - 1;
      }
    }
  }
  if (currentStart >= 0) items.push(envBody.slice(currentStart));
  return items;
}

function parseBodyBlocks(
  src: string,
  tags: SentinelTag[],
  lex: Lexicon,
  headingCmds: Set<string>,
  preamble: PreambleInfo
): { blocks: PdfBlockNode[]; handledCount: number; totalCount: number } {
  let handledCount = 0;
  let totalCount = 0;

  const parseRange = (chunk: string, align?: "left" | "center" | "right"): PdfBlockNode[] => {
    const blocks: PdfBlockNode[] = [];
    let i = 0;
    let inlineStart = 0;

    const flushInline = (endIdx: number) => {
      if (endIdx > inlineStart) {
        const slice = chunk.slice(inlineStart, endIdx);
        const parsed = parseInlineBlockSegment(slice, tags, preamble.baseSizePt, align);
        if (parsed.length > 0) {
          handledCount += parsed.length;
          totalCount += parsed.length;
          blocks.push(...parsed);
        }
      }
    };

    const findMatchingEndEnv = (from: number, envName: string): { bodyEnd: number; afterEnd: number } | null => {
      let depth = 1;
      let pos = from;
      const openRe = new RegExp(`\\\\begin\\s*\\{\\s*${envName.replace("*", "\\*")}\\s*\\}`, "g");
      const closeRe = new RegExp(`\\\\end\\s*\\{\\s*${envName.replace("*", "\\*")}\\s*\\}`, "g");
      while (pos < chunk.length) {
        openRe.lastIndex = pos;
        closeRe.lastIndex = pos;
        const mOpen = openRe.exec(chunk);
        const mClose = closeRe.exec(chunk);
        if (!mClose) return null;
        if (mOpen && mOpen.index < mClose.index) {
          depth++;
          pos = mOpen.index + mOpen[0].length;
        } else {
          depth--;
          if (depth === 0) {
            return { bodyEnd: mClose.index, afterEnd: mClose.index + mClose[0].length };
          }
          pos = mClose.index + mClose[0].length;
        }
      }
      return null;
    };

    const findMatchingCloseSentinel = (from: number, key: string): { innerEnd: number; afterClose: number } | null => {
      let depth = 1;
      const re = makeSentinelRe();
      re.lastIndex = from;
      let m: RegExpExecArray | null;
      while ((m = re.exec(chunk)) !== null) {
        const tag = tags[Number(m[1])];
        if (!tag) continue;
        if (tag.kind === "open" && tag.key === key) depth++;
        else if (tag.kind === "close" && tag.key === key) {
          depth--;
          if (depth === 0) return { innerEnd: m.index, afterClose: m.index + m[0].length };
        }
      }
      return null;
    };

    while (i < chunk.length) {
      const c = chunk[i];

      // Top-level mustache block {{#key}}...{{/key}}
      if (c === SENTINEL_OPEN) {
        const closeIdx = chunk.indexOf(SENTINEL_CLOSE, i + 1);
        if (closeIdx > i) {
          const tag = tags[Number(chunk.slice(i + 1, closeIdx))];
          if (tag?.kind === "open") {
            const match = findMatchingCloseSentinel(closeIdx + 1, tag.key);
            if (match) {
              const inner = chunk.slice(closeIdx + 1, match.innerEnd);
              // Decide if this sentinel is block-level or inline-level:
              // It is block-level if it's a known list/section key, or contains \section / \begin{itemize} / \begin{center} / multiple lines.
              const isStructuralBlock =
                (BUILTIN_LIST_KEYS as string[]).includes(tag.key) ||
                tag.key === "items" ||
                tag.key === "highlights" ||
                tag.key === "summary" ||
                /\\(?:[a-zA-Z]*section\*?|begin\{)/.test(inner) ||
                /\\\\|\n\s*\n/.test(inner.replace(makeSentinelRe(), ""));

              if (isStructuralBlock) {
                flushInline(i);
                const innerBlocks = parseRange(inner, align);
                handledCount++;
                totalCount++;

                // Unwrap {{#highlights}} when its sole child is a bullets block
                if (tag.key === "highlights" && innerBlocks.length === 1 && innerBlocks[0].type === "bullets") {
                  blocks.push(innerBlocks[0]);
                } else if (tag.key === "items") {
                  // Extract trailing spacer as itemSpacingPt marker if present
                  blocks.push({
                    type: "conditional",
                    key: "__items__",
                    children: innerBlocks,
                  });
                } else {
                  blocks.push({
                    type: "conditional",
                    key: tag.key,
                    ...(tag.inverted ? { inverted: true } : {}),
                    children: innerBlocks,
                  });
                }
                i = match.afterClose;
                inlineStart = i;
                continue;
              }
            }
          }
        }
      }

      if (c === "\\") {
        // Environment \begin{env}
        if (/^\\begin\s*\{/.test(chunk.slice(i))) {
          const braceStart = chunk.indexOf("{", i);
          const braceEnd = matchGroup(chunk, braceStart);
          const env = chunk.slice(braceStart + 1, braceEnd - 1).trim();
          let afterEnvArgs = braceEnd;
          let optArg = "";
          let colSpec = "";
          if (env === "tabular" || env === "tabular*" || env === "tabularx") {
            if (env === "tabular*" || env === "tabularx") {
              const { end } = readArgs(chunk, afterEnvArgs, 1);
              afterEnvArgs = end;
            }
            const o = skipFiller(chunk, afterEnvArgs);
            if (chunk[o] === "[") afterEnvArgs = matchGroup(chunk, o);
            const { args, end } = readArgs(chunk, afterEnvArgs, 1);
            if (args[0]) colSpec = chunk.slice(args[0].start, args[0].end);
            afterEnvArgs = end;
          } else {
            const o = skipFiller(chunk, afterEnvArgs);
            if (chunk[o] === "[") {
              const oEnd = matchGroup(chunk, o);
              optArg = chunk.slice(o + 1, oEnd - 1);
              afterEnvArgs = oEnd;
            }
          }

          const endMatch = findMatchingEndEnv(afterEnvArgs, env);
          if (endMatch) {
            flushInline(i);
            const envBody = chunk.slice(afterEnvArgs, endMatch.bodyEnd);
            totalCount++;

            if (env === "center") {
              const headerLines = parseRange(envBody, "center");
              handledCount++;
              blocks.push({
                type: "header",
                align: "center",
                lines: headerLines,
              });
            } else if (env === "tabular" || env === "tabular*" || env === "tabularx") {
              handledCount++;
              blocks.push(...parseTabularToBlocks(envBody, colSpec, tags, preamble.baseSizePt));
            } else if (env === "cventries" || env === "multicols" || env === "multicols*" || env === "minipage") {
              handledCount++;
              blocks.push(...parseRange(envBody, align));
            } else if (lex.listEnvs.has(env) || env === "itemize" || env === "enumerate" || env === "cvitems") {
              const kv = parseKeyValues(optArg);
              const { body: unwrappedBody, fontSize: listWrapperFontSize } = unwrapSizeItemWrapper(envBody);
              const isStructuralList =
                kv.label === "" || /\\begin\s*\{tabular/.test(unwrappedBody) || /\\begin\s*\{itemize/.test(unwrappedBody);
              if (isStructuralList) {
                handledCount++;
                const cleaned = stripStructuralListItems(unwrappedBody);
                const parsed = applyFallbackFontSize(parseRange(cleaned, align), listWrapperFontSize);
                blocks.push(...parsed);
              } else if (new RegExp(`${SENTINEL_OPEN}\\d+${SENTINEL_CLOSE}`).test(unwrappedBody)) {
                handledCount++;
                let openTagKey: string | undefined;
                let hasBulletVar = false;
                for (const m of unwrappedBody.matchAll(makeSentinelRe())) {
                  const t = tags[Number(m[1])];
                  if (t?.kind === "open" && !openTagKey) {
                    openTagKey = t.key;
                  } else if (t?.kind === "var" && (t.key === "bullet" || t.key === ".")) {
                    hasBulletVar = true;
                  }
                }
                if (openTagKey === "items" || (openTagKey !== "bullets" && !hasBulletVar)) {
                  // Repeating section items wrapped inside \begin{itemize}{{#items}}\item ...{{/items}}\end{itemize}
                  const strippedItems = unwrappedBody.replace(makeSentinelRe(), (full, idStr: string) => {
                    const t = tags[Number(idStr)];
                    if (t && (t.kind === "open" || t.kind === "close") && t.key === "items") return "";
                    return full;
                  });
                  const rawItems = splitItemizeItems(strippedItems);
                  const staticItems = rawItems
                    .map((it) => trimEdgeSpaces(parseInlineRuns(it, tags, {}, preamble.baseSizePt)))
                    .filter((runs) => runs.length > 0);
                  if (staticItems.length > 0) {
                    const bulletNode: PdfBlockNode = {
                      type: "bullets",
                      ...(listWrapperFontSize ? { fontSize: listWrapperFontSize } : {}),
                      staticItems,
                    };
                    if (openTagKey === "items") {
                      blocks.push({ type: "conditional", key: "__items__", children: [bulletNode] });
                    } else {
                      blocks.push(bulletNode);
                    }
                  }
                } else {
                  blocks.push({
                    type: "bullets",
                    sourceKey: openTagKey || "bullets",
                    ...(listWrapperFontSize ? { fontSize: listWrapperFontSize } : {}),
                  });
                }
              } else {
                // Static bullet list
                handledCount++;
                const rawItems = splitItemizeItems(unwrappedBody);
                const staticItems = rawItems
                  .map((it) => trimEdgeSpaces(parseInlineRuns(it, tags, {}, preamble.baseSizePt)))
                  .filter((runs) => runs.length > 0);
                if (staticItems.length > 0) {
                  blocks.push({
                    type: "bullets",
                    ...(listWrapperFontSize ? { fontSize: listWrapperFontSize } : {}),
                    staticItems,
                  });
                }
              }
            } else {
              // Unknown environment: still parse its body
              blocks.push(...parseRange(envBody, align));
            }

            i = endMatch.afterEnd;
            inlineStart = i;
            continue;
          }
        }

        // Command inspection
        let j = i + 1;
        while (j < chunk.length && /[a-zA-Z]/.test(chunk[j])) j++;
        const cmd = chunk.slice(i + 1, j);
        if (chunk[j] === "*") j++;

        // Section heading command
        if (cmd === "section" || cmd === "subsection" || cmd === "cvsection" || headingCmds.has(cmd)) {
          const { args, end } = readArgs(chunk, j, 1, chunk.length, true);
          if (args.length === 1) {
            flushInline(i);
            totalCount++;
            handledCount++;
            const content = trimEdgeSpaces(parseInlineRuns(chunk.slice(args[0].start, args[0].end), tags, {}, preamble.baseSizePt));
            blocks.push({ type: "heading", content });
            i = end;
            inlineStart = i;
            continue;
          }
        }

        // \cventry{pos}{org}{loc}{date}{desc}
        if (cmd === "cventry") {
          const { args, end } = readArgs(chunk, j, 5);
          if (args.length >= 4) {
            flushInline(i);
            totalCount++;
            handledCount++;
            const pos = trimEdgeSpaces(parseInlineRuns(chunk.slice(args[0].start, args[0].end), tags, { bold: true }, preamble.baseSizePt));
            const org = trimEdgeSpaces(parseInlineRuns(chunk.slice(args[1].start, args[1].end), tags, { italic: true }, preamble.baseSizePt));
            const loc = trimEdgeSpaces(parseInlineRuns(chunk.slice(args[2].start, args[2].end), tags, {}, preamble.baseSizePt));
            const dates = trimEdgeSpaces(parseInlineRuns(chunk.slice(args[3].start, args[3].end), tags, {}, preamble.baseSizePt));
            blocks.push({
              type: "split_row",
              left: pos,
              ...(dates.length > 0 ? { right: dates } : {}),
            });
            if (org.length > 0 || loc.length > 0) {
              blocks.push({
                type: "split_row",
                left: org,
                ...(loc.length > 0 ? { right: loc } : {}),
              });
            }
            if (args[4]) {
              const desc = chunk.slice(args[4].start, args[4].end).trim();
              if (desc) blocks.push(...parseRange(desc, align));
            }
            i = end;
            inlineStart = i;
            continue;
          }
        }

        // \makecvheader / \maketitle
        if (cmd === "makecvheader" || cmd === "maketitle") {
          flushInline(i);
          totalCount++;
          handledCount++;
          const parseMetaRuns = (rawVal: string, style: InlineStyle): PdfInlineNode[] => {
            const { text: metaSent, tags: metaTags } = sentinelizeTags(rawVal);
            return trimEdgeSpaces(parseInlineRuns(metaSent, metaTags, style, preamble.baseSizePt));
          };
          const headerLines: PdfBlockNode[] = [];
          if (preamble.headerMeta.name) {
            const nameRuns = parseMetaRuns(preamble.headerMeta.name, { bold: true, fontSize: "huge" });
            if (nameRuns.length > 0) {
              headerLines.push({
                type: "paragraph",
                align: "center",
                fontSize: "huge",
                runs: nameRuns,
              });
            }
          }
          if (preamble.headerMeta.title) {
            const titleRuns = parseMetaRuns(preamble.headerMeta.title, { italic: true, fontSize: "large" });
            if (titleRuns.length > 0) {
              headerLines.push({
                type: "paragraph",
                align: "center",
                fontSize: "large",
                runs: titleRuns,
              });
            }
          }
          const contactFields = [
            preamble.headerMeta.address,
            preamble.headerMeta.phone,
            preamble.headerMeta.email,
            preamble.headerMeta.website,
            preamble.headerMeta.linkedin,
            preamble.headerMeta.github,
          ].filter(Boolean) as string[];
          if (contactFields.length > 0) {
            const contactRuns: PdfInlineNode[] = [];
            for (const rawField of contactFields) {
              const partRuns = parseMetaRuns(rawField, { fontSize: "small" });
              if (partRuns.length === 0) continue;
              if (contactRuns.length > 0) {
                contactRuns.push({ type: "text", value: " | ", fontSize: "small" });
              }
              contactRuns.push(...partRuns);
            }
            if (contactRuns.length > 0) {
              headerLines.push({
                type: "paragraph",
                align: "center",
                fontSize: "small",
                runs: mergeAdjacentTextNodes(contactRuns),
              });
            }
          }
          if (headerLines.length > 0) {
            blocks.push({ type: "header", align: "center", lines: headerLines });
          }
          i = j;
          inlineStart = i;
          continue;
        }

        // Explicit \hrule or \rule{width}{height} outside section headings
        if (cmd === "hrule" || cmd === "rule") {
          flushInline(i);
          totalCount++;
          handledCount++;
          let thicknessPt = 0.4;
          let end = j;
          if (cmd === "rule") {
            const rArgs = readArgs(chunk, j, 2);
            end = rArgs.end;
            if (rArgs.args[1]) {
              const th = parseDimensionPt(chunk.slice(rArgs.args[1].start, rArgs.args[1].end), preamble.baseSizePt);
              if (th !== null && th > 0) thicknessPt = th;
            }
          }
          blocks.push({ type: "rule", thicknessPt });
          i = end;
          inlineStart = i;
          continue;
        }

        // Standalone \vspace{...} at block boundary (only when preceding inline chunk is empty/whitespace)
        if (cmd === "vspace") {
          const { args, end } = readArgs(chunk, j, 1);
          if (/^\s*$/.test(chunk.slice(inlineStart, i))) {
            const pt = args[0] ? parseDimensionPt(chunk.slice(args[0].start, args[0].end), preamble.baseSizePt) : null;
            if (pt !== null && pt > 0) {
              blocks.push({ type: "spacer", heightPt: pt });
            }
            i = end;
            inlineStart = i;
            continue;
          }
        }

        // Non-visual layout commands at block boundaries
        if (
          cmd === "pagestyle" ||
          cmd === "thispagestyle" ||
          cmd === "raggedbottom" ||
          cmd === "raggedright" ||
          cmd === "setlength" ||
          cmd === "addtolength" ||
          cmd === "input" ||
          cmd === "pdfgentounicode" ||
          cmd === "name" ||
          cmd === "usepackage" ||
          cmd === "hypersetup" ||
          cmd === "urlstyle" ||
          cmd === "renewcommand" ||
          cmd === "newcommand"
        ) {
          flushInline(i);
          let end = j;
          if (cmd === "setlength" || cmd === "addtolength" || cmd === "name") {
            end = readArgs(chunk, j, 2).end;
          } else if (
            cmd === "pagestyle" ||
            cmd === "thispagestyle" ||
            cmd === "input" ||
            cmd === "hypersetup" ||
            cmd === "urlstyle"
          ) {
            end = readArgs(chunk, j, 1).end;
          } else if (cmd === "pdfgentounicode") {
            const eqMatch = /^\s*=\s*\d+/.exec(chunk.slice(j));
            if (eqMatch) end = j + eqMatch[0].length;
          }
          i = end;
          inlineStart = i;
          continue;
        }
      }

      i++;
    }

    flushInline(chunk.length);
    return blocks;
  };

  const blocks = parseRange(src);
  return { blocks, handledCount, totalCount };
}

/* ---------- Post-processing into PdfTemplateSpec blocks ---------- */

function unwrapItemsAndItemSpacing(body: PdfBlockNode[]): { body: PdfBlockNode[]; itemSpacingPt?: number } {
  const out: PdfBlockNode[] = [];
  let itemSpacingPt: number | undefined;

  for (const b of body) {
    if (b.type === "conditional" && b.key === "__items__") {
      const inner = [...b.children];
      // Trailing spacer in {{#items}} becomes itemSpacingPt
      const last = inner[inner.length - 1];
      if (last && last.type === "spacer") {
        itemSpacingPt = last.heightPt;
        inner.pop();
      } else if (
        last &&
        (last.type === "paragraph" || last.type === "split_row" || last.type === "bullets") &&
        "spaceAfterPt" in last &&
        typeof last.spaceAfterPt === "number"
      ) {
        itemSpacingPt = last.spaceAfterPt;
      }
      out.push(...inner);
    } else {
      out.push(b);
    }
  }

  return { body: out, ...(itemSpacingPt !== undefined ? { itemSpacingPt } : {}) };
}

function organizeTopLevelBlocks(
  rawBlocks: PdfBlockNode[],
  listSectionKeys: Set<string>,
  hasMustacheTags: boolean
): PdfBlockNode[] {
  const result: PdfBlockNode[] = [];
  let headerLines: PdfBlockNode[] = [];
  let explicitHeader: Extract<PdfBlockNode, { type: "header" }> | null = null;
  let seenSection = false;

  const flushHeader = () => {
    if (explicitHeader) {
      result.push(explicitHeader);
      explicitHeader = null;
    } else if (headerLines.length > 0) {
      result.push({
        type: "header",
        align: "left",
        lines: headerLines,
      });
      headerLines = [];
    }
  };

  // For non-parameterized .tex files, group runs starting at a `heading` into `section` blocks.
  let currentStaticSection: Extract<PdfBlockNode, { type: "section" }> | null = null;
  const flushStaticSection = () => {
    if (currentStaticSection) {
      result.push(currentStaticSection);
      currentStaticSection = null;
    }
  };

  for (const block of rawBlocks) {
    // Parameterized section wrapper: conditional block that is a list section or contains a heading
    if (block.type === "conditional") {
      const hasHeading = block.children.some((c) => c.type === "heading");
      const isList = listSectionKeys.has(block.key) || (BUILTIN_LIST_KEYS as string[]).includes(block.key);

      if (isList || hasHeading) {
        if (!seenSection) {
          seenSection = true;
          flushHeader();
        }
        flushStaticSection();

        const { body, itemSpacingPt } = unwrapItemsAndItemSpacing(block.children);
        const sectionNode: Extract<PdfBlockNode, { type: "section" }> = {
          type: "section",
          key: block.key,
          ...(isList ? { repeatItems: true } : { conditionalKey: block.key }),
          ...(itemSpacingPt !== undefined ? { itemSpacingPt } : {}),
          body,
        };
        result.push(sectionNode);
        continue;
      }
    }

    if (block.type === "header") {
      if (!seenSection) {
        if (explicitHeader) {
          explicitHeader.lines.push(...block.lines);
        } else {
          explicitHeader = block;
        }
        continue;
      }
    }

    if (block.type === "heading") {
      if (!seenSection) {
        seenSection = true;
        flushHeader();
      }
      flushStaticSection();
      const headingStr = headingPlainText(block.content);
      const secKey = classifyHeadingKey(headingStr);
      currentStaticSection = {
        type: "section",
        key: secKey,
        repeatItems: false,
        body: [block],
      };
      continue;
    }

    if (!seenSection) {
      // Drop standalone small spacers right before first section, keep content in header
      if (block.type !== "spacer") headerLines.push(block);
      continue;
    }

    if (currentStaticSection) {
      currentStaticSection.body.push(block);
    } else if (!hasMustacheTags) {
      result.push(block);
    } else {
      result.push(block);
    }
  }

  if (!seenSection) flushHeader();
  flushStaticSection();

  return result;
}

/* ---------- Public API ---------- */

export function latexToPdfSpec(texSource: string): PdfSpecConversionResult {
  const trimmed = texSource.trim();
  if (!trimmed) {
    return {
      spec: {
        version: 1,
        page: { size: "letter", margins: { top: 72, right: 72, bottom: 72, left: 72 } },
        typography: {
          fontFamily: "serif",
          baseSizePt: 10,
          lineHeight: 1.2,
          paragraphGapPt: 0,
          scale: { ...SCALE_10PT },
        },
        colors: { text: "#000000", link: "#000000", rule: "#000000" },
        sectionStyle: {
          headingSize: "large",
          bold: true,
          smallCaps: false,
          uppercase: false,
          align: "left",
          spaceBeforePt: 8,
          spaceAfterPt: 4,
          rule: { enabled: false, thicknessPt: 0.4, spaceBeforePt: 2, spaceAfterPt: 4 },
        },
        listStyle: { bulletChar: "•", indentPt: 15, bulletGapPt: 5, itemGapPt: 1, topSepPt: 1 },
        blocks: [],
      },
      warnings: [],
      coverage: 0,
    };
  }

  const cleanSrc = stripLatexComments(texSource);
  const lex = buildLexicon(cleanSrc);
  const headingCmds = collectHeadingCmds(lex);
  const preamble = extractPreambleInfo(texSource, cleanSrc, lex, headingCmds);
  const analysis = analyzeTemplate(texSource);
  const listSectionKeys = new Set(analysis.sections.map((s) => s.key));

  // Extract document body
  const docOpen = cleanSrc.indexOf("\\begin{document}");
  const bodyStart = docOpen >= 0 ? docOpen + "\\begin{document}".length : 0;
  const docClose = cleanSrc.indexOf("\\end{document}", bodyStart);
  const rawBody = docClose >= 0 ? cleanSrc.slice(bodyStart, docClose) : cleanSrc.slice(bodyStart);

  const hasMustacheTags = /\{\{[^}]+\}\}/.test(rawBody);
  const { text: sentinelized, tags } = sentinelizeTags(rawBody);
  const expanded = expandUserMacros(sentinelized, lex, headingCmds);
  const { blocks: parsedBlocks, handledCount, totalCount } = parseBodyBlocks(expanded, tags, lex, headingCmds, preamble);
  const blocks = organizeTopLevelBlocks(parsedBlocks, listSectionKeys, hasMustacheTags);

  // Compute coverage 0..100 integer
  let coverage = 0;
  if (blocks.length > 0) {
    const basePct = totalCount > 0 ? Math.round((handledCount / totalCount) * 100) : 100;
    const warningPenalty = preamble.warnings.reduce((acc, w) => {
      if (w.code === "UNSUPPORTED_TIKZ" || w.code === "UNSUPPORTED_GRAPHICS") return acc + 15;
      if (w.code === "EXTERNAL_CLASS") return acc + 12;
      return acc + 8;
    }, 0);
    coverage = Math.max(0, Math.min(100, basePct - warningPenalty));
  }

  const spec: PdfTemplateSpec = {
    version: 1,
    page: {
      size: preamble.pageSize,
      margins: preamble.margins,
    },
    typography: {
      fontFamily: preamble.fontFamily,
      baseSizePt: preamble.baseSizePt,
      lineHeight: preamble.baseSizePt >= 11 ? 1.22 : 1.2,
      paragraphGapPt: preamble.paragraphGapPt,
      scale: scaleForBaseSize(preamble.baseSizePt),
    },
    colors: {
      text: "#000000",
      link: preamble.linkColor,
      rule: preamble.ruleColor,
    },
    sectionStyle: preamble.sectionStyle,
    listStyle: preamble.listStyle,
    blocks,
  };

  return {
    spec,
    warnings: preamble.warnings,
    coverage,
  };
}
