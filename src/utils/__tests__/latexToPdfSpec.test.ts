import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { latexToPdfSpec } from "../latexToPdfSpec";
import { buildLatexImport } from "../latexImport";
import { PdfBlockNode, PdfInlineNode } from "../../types";

const templateTex = (name: string) =>
  fs.readFileSync(path.resolve(__dirname, "../../../src-tauri/templates", `${name}.tex`), "utf8");

const fixtureTex = (name: string) =>
  fs.readFileSync(path.join(__dirname, "fixtures", `${name}.tex`), "utf8");

function flattenInlineText(nodes: PdfInlineNode[]): string {
  return nodes
    .map((n) => {
      if (n.type === "text") return n.value;
      if (n.type === "var") return `{{${n.key}${n.mode ? `:${n.mode}` : ""}}}`;
      if (n.type === "link") return flattenInlineText(n.label);
      if (n.type === "inline_cond") return flattenInlineText(n.children);
      return " ";
    })
    .join("");
}

function collectBlocks(blocks: PdfBlockNode[]): PdfBlockNode[] {
  const out: PdfBlockNode[] = [];
  for (const b of blocks) {
    out.push(b);
    if (b.type === "header") out.push(...collectBlocks(b.lines));
    else if (b.type === "section") out.push(...collectBlocks(b.body));
    else if (b.type === "conditional") out.push(...collectBlocks(b.children));
  }
  return out;
}

function collectInlines(blocks: PdfBlockNode[]): PdfInlineNode[] {
  const out: PdfInlineNode[] = [];
  const walkInline = (nodes: PdfInlineNode[]) => {
    for (const n of nodes) {
      out.push(n);
      if (n.type === "inline_cond") walkInline(n.children);
      else if (n.type === "link") {
        walkInline(n.url);
        walkInline(n.label);
      }
    }
  };
  for (const b of collectBlocks(blocks)) {
    if (b.type === "heading") walkInline(b.content);
    else if (b.type === "paragraph") walkInline(b.runs);
    else if (b.type === "split_row") {
      walkInline(b.left);
      if (b.right) walkInline(b.right);
    } else if (b.type === "bullets" && b.staticItems) {
      for (const item of b.staticItems) walkInline(item);
    }
  }
  return out;
}

describe("latexToPdfSpec", () => {
  it("converts modern.tex accurately", () => {
    const res = latexToPdfSpec(templateTex("modern"));
    const { spec, warnings, coverage } = res;

    expect(spec.version).toBe(1);
    expect(spec.page.size).toBe("a4");
    expect(spec.page.margins).toEqual({ top: 36, right: 36, bottom: 36, left: 36 });
    expect(spec.typography.fontFamily).toBe("serif");
    expect(spec.typography.baseSizePt).toBe(11);
    expect(spec.typography.paragraphGapPt).toBe(0);
    expect(spec.colors.link).toBe("#0000FF");
    expect(spec.sectionStyle).toMatchObject({
      headingSize: "large",
      bold: false,
      smallCaps: true,
      uppercase: false,
      rule: { enabled: true },
    });
    expect(warnings).toEqual([]);
    expect(coverage).toBeGreaterThanOrEqual(85);

    const header = spec.blocks[0];
    expect(header.type).toBe("header");
    if (header.type === "header") {
      expect(header.align).toBe("center");
      expect(header.lines.length).toBeGreaterThanOrEqual(3);
    }

    const sections = spec.blocks.filter(
      (b): b is Extract<PdfBlockNode, { type: "section" }> => b.type === "section"
    );
    expect(sections.map((s) => s.key)).toEqual([
      "summary",
      "experience",
      "education",
      "projects",
      "skills",
      "customSections",
    ]);

    const exp = sections.find((s) => s.key === "experience")!;
    expect(exp.repeatItems).toBe(true);
    expect(exp.itemSpacingPt).toBe(4);
    expect(exp.body.some((b) => b.type === "split_row")).toBe(true);
    expect(exp.body.some((b) => b.type === "bullets" && b.sourceKey === "bullets")).toBe(true);

    // Ensure inline_cond for location on split_row right side is preserved
    const expSplitRows = exp.body.filter(
      (b): b is Extract<PdfBlockNode, { type: "split_row" }> => b.type === "split_row"
    );
    const companyRow = expSplitRows[1];
    expect(companyRow?.right).toEqual([
      { type: "inline_cond", key: "location", children: [{ type: "var", key: "location" }] },
    ]);

    // Section rules live on sectionStyle.rule, not standalone rule blocks
    expect(collectBlocks(spec.blocks).some((b) => b.type === "rule")).toBe(false);

    // Link url strips https:// directly before {{linkedin}} and {{github}} with mode: "absurl"
    const links = collectInlines(spec.blocks).filter(
      (n): n is Extract<PdfInlineNode, { type: "link" }> => n.type === "link"
    );
    const linkedinLink = links.find((l) =>
      l.url.some((u) => u.type === "var" && u.key === "linkedin")
    );
    expect(linkedinLink).toBeDefined();
    expect(linkedinLink!.url).toEqual([{ type: "var", key: "linkedin", mode: "absurl" }]);

    const emailLink = links.find((l) => l.url.some((u) => u.type === "var" && u.key === "email"));
    expect(emailLink).toBeDefined();
    expect(emailLink!.url).toEqual([
      { type: "text", value: "mailto:" },
      { type: "var", key: "email", mode: "url" },
    ]);
  });

  it("converts classic.tex accurately", () => {
    const { spec, warnings, coverage } = latexToPdfSpec(templateTex("classic"));

    expect(spec.page.size).toBe("letter");
    expect(spec.page.margins).toEqual({ top: 54, right: 54, bottom: 54, left: 54 });
    expect(spec.typography.fontFamily).toBe("serif");
    expect(spec.typography.baseSizePt).toBe(10);
    expect(spec.colors.link).toBe("#000000");
    expect(spec.sectionStyle).toMatchObject({
      headingSize: "large",
      bold: true,
      smallCaps: true,
      spaceBeforePt: 10,
      spaceAfterPt: 5,
      rule: { enabled: true },
    });
    expect(warnings).toEqual([]);
    expect(coverage).toBeGreaterThanOrEqual(85);

    const sections = spec.blocks.filter(
      (b): b is Extract<PdfBlockNode, { type: "section" }> => b.type === "section"
    );
    expect(sections.map((s) => s.key)).toEqual([
      "summary",
      "education",
      "experience",
      "projects",
      "skills",
      "customSections",
    ]);

    const allText = collectInlines(spec.blocks)
      .filter((n): n is Extract<PdfInlineNode, { type: "text" }> => n.type === "text")
      .map((n) => n.value)
      .join(" ");
    expect(allText).toContain("·");
    expect(allText).toContain("—");
    expect(allText).toContain("–");
    expect(allText).toContain("Skills & Competencies");
  });

  it("converts minimal.tex accurately", () => {
    const { spec, warnings, coverage } = latexToPdfSpec(templateTex("minimal"));

    expect(spec.page.size).toBe("letter");
    expect(spec.page.margins).toEqual({ top: 43.2, right: 43.2, bottom: 43.2, left: 43.2 });
    expect(spec.typography.fontFamily).toBe("serif");
    expect(spec.typography.baseSizePt).toBe(10);
    expect(spec.typography.paragraphGapPt).toBe(4);
    expect(spec.colors.link).toBe("#0000FF");
    expect(spec.sectionStyle).toMatchObject({
      headingSize: "large",
      bold: true,
      uppercase: true,
      spaceBeforePt: 6,
      spaceAfterPt: 4,
      rule: { enabled: true, thicknessPt: 0.4, spaceBeforePt: 2, spaceAfterPt: 4 },
    });
    expect(warnings).toEqual([]);
    expect(coverage).toBeGreaterThanOrEqual(85);

    const header = spec.blocks[0];
    expect(header.type).toBe("header");
    if (header.type === "header") {
      expect(header.align).toBe("left");
    }

    const exp = spec.blocks.find(
      (b): b is Extract<PdfBlockNode, { type: "section" }> => b.type === "section" && b.key === "experience"
    );
    expect(exp?.itemSpacingPt).toBe(2);

    const allText = collectInlines(spec.blocks)
      .filter((n): n is Extract<PdfInlineNode, { type: "text" }> => n.type === "text")
      .map((n) => n.value)
      .join(" ");
    expect(allText).toContain("|");
  });

  it("converts subheading-macros.tex with macro expansion and tabular* split rows", () => {
    const { spec, warnings, coverage } = latexToPdfSpec(fixtureTex("subheading-macros"));

    expect(spec.page.size).toBe("letter");
    expect(spec.typography.baseSizePt).toBe(11);
    expect(spec.colors.link).toBe("#000000");
    expect(spec.sectionStyle.smallCaps).toBe(true);
    expect(spec.sectionStyle.rule.enabled).toBe(true);
    expect(warnings).toEqual([]);
    expect(coverage).toBeGreaterThanOrEqual(85);

    const header = spec.blocks[0];
    expect(header.type).toBe("header");
    if (header.type === "header") {
      const headerText = header.lines
        .map((l) => (l.type === "paragraph" ? flattenInlineText(l.runs) : ""))
        .join("\n");
      expect(headerText).toContain("Priya Raman");
      expect(headerText).toContain("415-555-0182 | priya.raman@example.com");
    }

    const sections = spec.blocks.filter(
      (b): b is Extract<PdfBlockNode, { type: "section" }> => b.type === "section"
    );
    expect(sections.map((s) => s.key)).toEqual(["education", "experience", "projects", "skills"]);

    const exp = sections.find((s) => s.key === "experience")!;
    const splitRows = exp.body.filter(
      (b): b is Extract<PdfBlockNode, { type: "split_row" }> => b.type === "split_row"
    );
    expect(splitRows.length).toBeGreaterThanOrEqual(4);
    expect(flattenInlineText(splitRows[0].left)).toBe("Software Engineer");
    expect(flattenInlineText(splitRows[0].right ?? [])).toBe("June 2021 – Present");
    // \textit{\small#3} must not swallow first word into \smallHarbor
    expect(flattenInlineText(splitRows[1].left)).toBe("Harbor Analytics Inc.");
    expect(flattenInlineText(splitRows[1].right ?? [])).toBe("Seattle, WA");

    const bullets = exp.body.filter(
      (b): b is Extract<PdfBlockNode, { type: "bullets" }> => b.type === "bullets"
    );
    expect(bullets.length).toBe(2);
    expect(bullets[0].staticItems?.length).toBe(3);
    expect(flattenInlineText(bullets[0].staticItems![1])).toContain("35%");

    const skills = sections.find((s) => s.key === "skills")!;
    expect(skills.body.some((b) => b.type === "bullets")).toBe(false);
    expect(skills.body.filter((b) => b.type === "paragraph").length).toBe(3);
  });

  it("converts cventry-class.tex with external class warning and cvitems", () => {
    const { spec, warnings, coverage } = latexToPdfSpec(fixtureTex("cventry-class"));

    expect(spec.page.size).toBe("a4");
    expect(spec.typography.baseSizePt).toBe(11);
    expect(warnings.some((w) => w.code === "EXTERNAL_CLASS" && w.message.includes("awesome-cv"))).toBe(
      true
    );
    expect(coverage).toBeGreaterThan(50);

    const header = spec.blocks[0];
    expect(header.type).toBe("header");
    if (header.type === "header") {
      const headerText = header.lines
        .map((l) => (l.type === "paragraph" ? flattenInlineText(l.runs) : ""))
        .join(" ");
      expect(headerText).toContain("Marta Kowalska");
    }

    const sections = spec.blocks.filter(
      (b): b is Extract<PdfBlockNode, { type: "section" }> => b.type === "section"
    );
    expect(sections.map((s) => s.key)).toEqual(["experience", "education", "honors_awards"]);

    const exp = sections[0];
    expect(exp.body.some((b) => b.type === "split_row")).toBe(true);
    const expBullets = exp.body.filter(
      (b): b is Extract<PdfBlockNode, { type: "bullets" }> => b.type === "bullets"
    );
    expect(expBullets[0].staticItems?.length).toBe(2);
    expect(flattenInlineText(expBullets[0].staticItems![1])).toContain("28%");
  });

  it("converts handwritten.tex cleanly", () => {
    const { spec, warnings, coverage } = latexToPdfSpec(fixtureTex("handwritten"));

    expect(spec.page.margins).toEqual({ top: 50.4, right: 50.4, bottom: 50.4, left: 50.4 });
    expect(spec.sectionStyle.rule.enabled).toBe(false);
    expect(warnings).toEqual([]);
    expect(coverage).toBeGreaterThanOrEqual(85);

    const header = spec.blocks[0];
    expect(header.type).toBe("header");
    if (header.type === "header") {
      const headerText = header.lines
        .map((l) => (l.type === "paragraph" ? flattenInlineText(l.runs) : ""))
        .join("\n");
      expect(headerText).toContain("Daniel Okafor");
      expect(headerText).toContain("Austin, TX | (512) 555-0147");
    }

    const sections = spec.blocks.filter(
      (b): b is Extract<PdfBlockNode, { type: "section" }> => b.type === "section"
    );
    expect(sections.map((s) => s.key)).toEqual(["summary", "experience", "publications", "interests"]);

    const pubs = sections.find((s) => s.key === "publications")!;
    const pubBullets = pubs.body.find(
      (b): b is Extract<PdfBlockNode, { type: "bullets" }> => b.type === "bullets"
    );
    expect(pubBullets?.staticItems?.length).toBe(2);
    expect(flattenInlineText(pubBullets!.staticItems![0])).toContain("—");
  });

  it("detects sans-serif fonts, explicit rules, TeX punctuation, and unsupported package warnings", () => {
    const tex = `
\\documentclass[12pt,letterpaper]{article}
\\usepackage{helvet}
\\renewcommand{\\familydefault}{\\sfdefault}
\\usepackage{tikz}
\\usepackage{fontawesome5}
\\usepackage{multicol}
\\usepackage{tabularx}
\\begin{document}
\\section{Test \\& Demo}
\\hrule
\`\`Quoted'' ~ \\$100 \\#1 50\\% \\_var\\_ -- ---
\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}
\\end{document}
`;
    const { spec, warnings, coverage } = latexToPdfSpec(tex);

    expect(spec.typography.fontFamily).toBe("sans");
    expect(spec.typography.baseSizePt).toBe(12);
    expect(warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining([
        "UNSUPPORTED_TIKZ",
        "APPROXIMATED_FONTAWESOME",
        "APPROXIMATED_MULTICOL",
        "APPROXIMATED_TABULARX",
      ])
    );
    expect(warnings.every((w) => typeof w.line === "number" && w.line > 0)).toBe(true);
    expect(coverage).toBeLessThan(80);

    const blocks = collectBlocks(spec.blocks);
    expect(blocks.some((b) => b.type === "rule")).toBe(true);

    const allText = collectInlines(spec.blocks)
      .filter((n): n is Extract<PdfInlineNode, { type: "text" }> => n.type === "text")
      .map((n) => n.value)
      .join(" ");
    expect(allText).toContain('"Quoted"');
    expect(allText).toContain("$100");
    expect(allText).toContain("#1");
    expect(allText).toContain("50%");
    expect(allText).toContain("_var_");
    expect(allText).toContain("–");
    expect(allText).toContain("—");
  });

  it("handles empty input gracefully", () => {
    const res = latexToPdfSpec("   ");
    expect(res.coverage).toBe(0);
    expect(res.spec.blocks).toEqual([]);
    expect(res.warnings).toEqual([]);
  });

  it("preserves buildLatexImport round-trips for subheading-macros, cventry-class, and handwritten fixtures", () => {
    // 1. subheading-macros.tex after buildLatexImport: no \smallCompany loss & no literal "}}" in Skills
    const subImported = buildLatexImport(fixtureTex("subheading-macros")).templateContent;
    const subSpec = latexToPdfSpec(subImported).spec;
    const subAllText = collectInlines(subSpec.blocks)
      .filter((n): n is Extract<PdfInlineNode, { type: "text" }> => n.type === "text")
      .map((n) => n.value);
    expect(subAllText.some((v) => v.includes("}}"))).toBe(false);

    const subSkills = subSpec.blocks.find(
      (b): b is Extract<PdfBlockNode, { type: "section" }> => b.type === "section" && b.key === "skills"
    )!;
    expect(subSkills.repeatItems).toBe(true);
    const skillParas = subSkills.body.filter(
      (b): b is Extract<PdfBlockNode, { type: "paragraph" }> => b.type === "paragraph"
    );
    expect(skillParas.length).toBe(1);
    expect(skillParas[0].fontSize).toBe("small");
    expect(flattenInlineText(skillParas[0].runs)).toContain("{{category}}: {{skills}}");

    // 2. cventry-class.tex after buildLatexImport: preamble \name{{{name}}}{} emits var("name"), not literal "{{name}}"
    const cvImported = buildLatexImport(fixtureTex("cventry-class")).templateContent;
    const cvSpec = latexToPdfSpec(cvImported).spec;
    const cvHeader = cvSpec.blocks[0];
    expect(cvHeader.type).toBe("header");
    if (cvHeader.type === "header") {
      const headerInlines = collectInlines([cvHeader]);
      expect(headerInlines.some((n) => n.type === "var" && n.key === "name")).toBe(true);
      expect(headerInlines.some((n) => n.type === "text" && n.value.includes("{{name}}"))).toBe(false);
    }

    // 3. handwritten.tex after buildLatexImport: itemized {{#items}} keeps title/subtitle/dates fields
    const hwImported = buildLatexImport(fixtureTex("handwritten")).templateContent;
    const hwSpec = latexToPdfSpec(hwImported).spec;
    const hwPubs = hwSpec.blocks.find(
      (b): b is Extract<PdfBlockNode, { type: "section" }> => b.type === "section" && b.key === "publications"
    )!;
    expect(hwPubs.repeatItems).toBe(true);
    const pubBullets = hwPubs.body.find(
      (b): b is Extract<PdfBlockNode, { type: "bullets" }> => b.type === "bullets"
    );
    expect(pubBullets).toBeDefined();
    expect(pubBullets!.staticItems?.length).toBe(1);
    const pubItemText = flattenInlineText(pubBullets!.staticItems![0]);
    expect(pubItemText).toContain("{{title}}");
    expect(pubItemText).toContain("{{subtitle}}");
    expect(pubItemText).toContain("{{dates}}");
  });
});
