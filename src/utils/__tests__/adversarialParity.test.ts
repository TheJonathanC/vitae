import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { latexToPdfSpec } from "../latexToPdfSpec";
import { analyzeLatexImport, buildLatexImport } from "../latexImport";
import { parseSetupDiagnostics } from "../setupState";
import { PdfBlockNode, PdfInlineNode } from "../../types";

const templateTex = (name: string) =>
  fs.readFileSync(path.resolve(__dirname, "../../../src-tauri/templates", `${name}.tex`), "utf8");

const fixtureTex = (name: string) =>
  fs.readFileSync(path.join(__dirname, "fixtures", `${name}.tex`), "utf8");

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

function collectLinks(blocks: PdfBlockNode[]): Extract<PdfInlineNode, { type: "link" }>[] {
  return collectInlines(blocks).filter(
    (n): n is Extract<PdfInlineNode, { type: "link" }> => n.type === "link"
  );
}

describe("Adversarial Parity & Boundary Regression Checks", () => {
  it("handles empty .tex and minimal empty document cleanly", () => {
    const empty = latexToPdfSpec("");
    expect(empty.spec.version).toBe(1);
    expect(empty.spec.blocks).toEqual([]);
    expect(empty.coverage).toBe(0);
    expect(empty.warnings).toEqual([]);

    const emptyDoc = latexToPdfSpec("\\documentclass{article}\n\\begin{document}\n\\end{document}");
    expect(emptyDoc.spec.version).toBe(1);
    expect(emptyDoc.spec.blocks).toEqual([]);
    expect(emptyDoc.coverage).toBe(0);
    expect(emptyDoc.warnings).toEqual([]);
  });

  it("strips https:// and http:// prefixes before {{var}} in link.url and decodes TeX symbols", () => {
    const tex = `
\\documentclass{article}
\\begin{document}
\\href{https://{{linkedin}}}{{{linkedin}}}
\\href{http://{{website}}}{Website}
\\url{https://{{github}}}
\\section{Summary \\& Highlights}
A -- B --- C $|$ D $\\cdot$ E 100\\% \\& \\$50 \\#1 \\_x
\\end{document}`;
    const { spec } = latexToPdfSpec(tex);
    const links = collectLinks(spec.blocks);
    expect(links.length).toBe(3);
    for (const link of links) {
      expect(link.url).toHaveLength(1);
      expect(link.url[0]).toMatchObject({ type: "var", mode: "absurl" });
    }

    const summary = spec.blocks.find((b) => b.type === "section");
    const sJson = JSON.stringify(summary);
    expect(sJson).toContain("Summary & Highlights");
    expect(sJson).toContain("A – B — C | D · E 100% & $50 #1 _x");
  });

  it("emits warnings with line numbers for tikz, fontawesome, and multicol", () => {
    const tex = `
\\documentclass{article}
\\usepackage{tikz}
\\usepackage{fontawesome}
\\usepackage{multicol}
\\begin{document}
\\begin{multicols}{2}
\\faEnvelope\\ hello
\\end{multicols}
\\begin{tikzpicture}\\draw (0,0)--(1,1);\\end{tikzpicture}
\\end{document}`;
    const { warnings, coverage } = latexToPdfSpec(tex);
    expect(warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining(["UNSUPPORTED_TIKZ", "APPROXIMATED_FONTAWESOME", "APPROXIMATED_MULTICOL"])
    );
    expect(warnings.every((w) => typeof w.line === "number" && w.line > 0)).toBe(true);
    expect(coverage).toBeLessThan(80);
  });

  it("preserves macro argument leading words when preceded by a control word (subheading-macros.tex)", () => {
    const raw = fixtureTex("subheading-macros");
    const { spec } = latexToPdfSpec(raw);
    const serialized = JSON.stringify(spec.blocks);

    expect(serialized).toContain("Harbor Analytics Inc.");
    expect(serialized).toContain("Northfield University");
    expect(serialized).toContain("Bachelor of Science in Computer Science, Minor in Mathematics");
    expect(serialized).toContain("Associate's in Liberal Arts");

    // Imported flow: verify no stray "}}" and no __items__ leftovers
    const plan = analyzeLatexImport(raw);
    const imp = buildLatexImport(raw, plan);
    const imported = latexToPdfSpec(imp.templateContent);
    const importedJson = JSON.stringify(imported.spec.blocks);
    expect(importedJson).not.toContain('"}}"');
    expect(importedJson).not.toContain("__items__");

    const skills = imported.spec.blocks.find((b) => b.type === "section" && b.key === "skills");
    expect(skills).toBeDefined();
    expect(JSON.stringify(skills)).toContain('"key":"category"');
    expect(JSON.stringify(skills)).toContain('"key":"skills"');
  });

  it("preserves {{location}} inline_cond across \\hfill in modern.tex and minimal.tex", () => {
    for (const name of ["modern", "minimal"]) {
      const { spec } = latexToPdfSpec(templateTex(name));
      const exp = spec.blocks.find((b) => b.type === "section" && b.key === "experience");
      expect(exp?.type).toBe("section");
      if (exp?.type === "section") {
        const companyRow = exp.body.filter((b) => b.type === "split_row")[1];
        expect(companyRow?.type).toBe("split_row");
        if (companyRow?.type === "split_row") {
          expect(companyRow.right?.[0]).toMatchObject({
            type: "inline_cond",
            key: "location",
          });
        }
      }
    }
  });

  it("converts imported cventry-class.tex \\name{{{name}}}{} as a var node without literal {{name}}", () => {
    const raw = fixtureTex("cventry-class");
    const plan = analyzeLatexImport(raw);
    const imp = buildLatexImport(raw, plan);
    const { spec } = latexToPdfSpec(imp.templateContent);

    const header = spec.blocks[0];
    expect(header.type).toBe("header");
    const headerJson = JSON.stringify(header);
    expect(headerJson).not.toContain("{{name}}");
    expect(headerJson).not.toContain("__items__");
    expect(collectInlines([header])).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "var", key: "name" })])
    );
  });

  it("converts imported handwritten.tex Publications itemize with field placeholders intact", () => {
    const raw = fixtureTex("handwritten");
    const plan = analyzeLatexImport(raw);
    const imp = buildLatexImport(raw, plan);
    const { spec } = latexToPdfSpec(imp.templateContent);

    const specJson = JSON.stringify(spec.blocks);
    expect(specJson).not.toContain("__items__");

    const pubs = spec.blocks.find((b) => b.type === "section" && b.key === "publications");
    expect(pubs?.type).toBe("section");
    if (pubs?.type === "section") {
      expect(pubs.repeatItems).toBe(true);
      const bullets = pubs.body.find((b) => b.type === "bullets");
      expect(bullets?.type).toBe("bullets");
      if (bullets?.type === "bullets") {
        expect(bullets.sourceKey).toBeUndefined();
        expect(bullets.staticItems).toBeDefined();
        const itemJson = JSON.stringify(bullets.staticItems);
        expect(itemJson).toContain('"key":"title"');
        expect(itemJson).toContain('"key":"subtitle"');
        expect(itemJson).toContain('"key":"dates"');
      }
    }
  });

  it("round-trips Rust SetupDiagnostics JSON through parseSetupDiagnostics", () => {
    const rustSerialized = JSON.stringify({
      phase: "download",
      exit_code: 1,
      command: "miktexsetup_standalone.exe download",
      raw_output: "curl: (6) Could not resolve host",
      probable_cause: "Vitae couldn't reach the MiKTeX download servers.",
      solutions: ["Check internet", "Use manual install"],
      can_retry_auto: true,
    });

    const parsedDirect = parseSetupDiagnostics(rustSerialized);
    expect(parsedDirect.phase).toBe("download");
    expect(parsedDirect.exit_code).toBe(1);
    expect(parsedDirect.can_retry_auto).toBe(true);
    expect(parsedDirect.solutions).toEqual(["Check internet", "Use manual install"]);

    const parsedWrapped = parseSetupDiagnostics(new Error(`invoke failed: ${rustSerialized}`));
    expect(parsedWrapped).toEqual(parsedDirect);

    const parsedFallback = parseSetupDiagnostics("Plain string error");
    expect(parsedFallback.probable_cause).toBe("Plain string error");
    expect(parsedFallback.can_retry_auto).toBe(true);
  });
});
