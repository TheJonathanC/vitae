import { describe, it, expect } from "vitest";
import { BUILTIN_TEMPLATES } from "../templatePresets";
import { latexToPdfSpec } from "../latexToPdfSpec";
import { PdfBlockNode, PdfTemplateSpec } from "../../types";

function sectionKeys(blocks: PdfBlockNode[]): string[] {
  return blocks
    .filter((b): b is Extract<PdfBlockNode, { type: "section" }> => b.type === "section")
    .map((b) => b.key);
}

describe("Built-in template PdfTemplateSpec parity", () => {
  it("attaches valid PdfTemplateSpec JSON to all BUILTIN_TEMPLATES", () => {
    expect(BUILTIN_TEMPLATES.length).toBe(3);
    for (const tpl of BUILTIN_TEMPLATES) {
      expect(typeof tpl.pdf_spec).toBe("string");
      const parsed = JSON.parse(tpl.pdf_spec!) as PdfTemplateSpec;
      expect(parsed.version).toBe(1);
      expect(parsed.page).toBeDefined();
      expect(parsed.typography).toBeDefined();
      expect(parsed.colors).toBeDefined();
      expect(parsed.sectionStyle).toBeDefined();
      expect(parsed.listStyle).toBeDefined();
      expect(Array.isArray(parsed.blocks)).toBe(true);
    }
  });

  it.each([
    ["template-modern", ["summary", "experience", "education", "projects", "skills", "customSections"]],
    ["template-classic", ["summary", "education", "experience", "projects", "skills", "customSections"]],
    ["template-minimal", ["summary", "experience", "education", "projects", "skills", "customSections"]],
  ])("%s latexToPdfSpec matches preset pdf_spec invariants", (templateId, expectedSections) => {
    const tpl = BUILTIN_TEMPLATES.find((t) => t.id === templateId)!;
    expect(tpl).toBeDefined();

    const specJson = JSON.parse(tpl.pdf_spec!) as PdfTemplateSpec;
    const { spec: converted, warnings } = latexToPdfSpec(tpl.content);

    expect(warnings).toEqual([]);
    expect(converted.blocks.length).toBeGreaterThan(0);
    expect(sectionKeys(converted.blocks)).toEqual(expectedSections);

    expect(converted.version).toBe(specJson.version);
    expect(converted.page.size).toBe(specJson.page.size);
    expect(converted.page.margins.top).toBeCloseTo(specJson.page.margins.top, 1);
    expect(converted.page.margins.right).toBeCloseTo(specJson.page.margins.right, 1);
    expect(converted.page.margins.bottom).toBeCloseTo(specJson.page.margins.bottom, 1);
    expect(converted.page.margins.left).toBeCloseTo(specJson.page.margins.left, 1);

    expect(converted.typography.fontFamily).toBe(specJson.typography.fontFamily);
    expect(converted.typography.baseSizePt).toBe(specJson.typography.baseSizePt);
    expect(converted.typography.paragraphGapPt).toBe(specJson.typography.paragraphGapPt);

    expect(converted.colors.link).toBe(specJson.colors.link);
    expect(converted.sectionStyle.smallCaps).toBe(specJson.sectionStyle.smallCaps);
    expect(converted.sectionStyle.uppercase).toBe(specJson.sectionStyle.uppercase);
    expect(converted.sectionStyle.rule.enabled).toBe(specJson.sectionStyle.rule.enabled);

    // Once pdf-engine populates *.pdfspec.json blocks, verify block-level structural parity
    if (specJson.blocks.length > 0) {
      expect(sectionKeys(specJson.blocks)).toEqual(sectionKeys(converted.blocks));
      const specHeader = specJson.blocks.find((b) => b.type === "header");
      const convHeader = converted.blocks.find((b) => b.type === "header");
      expect(specHeader?.type).toBe("header");
      expect(convHeader?.type).toBe("header");
      if (specHeader?.type === "header" && convHeader?.type === "header") {
        expect(convHeader.align).toBe(specHeader.align);
      }
    }
  });
});
