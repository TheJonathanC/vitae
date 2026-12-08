import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { execSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { BUILTIN_TEMPLATES } from "../templatePresets";
import { getDefaultResumeData, renderTemplate } from "../templateEngine";
import { checkPdfText, summarizeAts } from "../ats";
import { extractPdfText } from "../pdfRenderer";

vi.mock("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url", async () => {
  const { pathToFileURL } = await import("url");
  const { resolve } = await import("path");
  return {
    default: pathToFileURL(
      resolve("node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs")
    ).href,
  };
});

const TEMPLATE_KEYS = [
  { id: "template-modern", key: "modern", hasLinks: true },
  { id: "template-classic", key: "classic", hasLinks: false },
  { id: "template-minimal", key: "minimal", hasLinks: true },
] as const;

const VCVARS64_PATH =
  "C:\\Program Files (x86)\\Microsoft Visual Studio\\2019\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat";

function hasPdflatex(): boolean {
  try {
    execSync("pdflatex --version", { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function runCargoParityCompile(outDir: string, resumeDataJson: string): void {
  const env = {
    ...process.env,
    VITAE_PARITY_OUT_DIR: outDir,
    VITAE_PARITY_RESUME_DATA_JSON: resumeDataJson,
  };
  const baseArgs =
    "--manifest-path src-tauri/Cargo.toml --test builtin_pdf_parity compile_builtin_pdfs_for_parity";
  const execCargo = (offline: boolean) => {
    const cargoCmd = offline
      ? `cargo test --offline ${baseArgs}`
      : `cargo test ${baseArgs}`;
    if (process.platform === "win32" && fs.existsSync(VCVARS64_PATH)) {
      execSync(`call "${VCVARS64_PATH}" && ${cargoCmd}`, {
        stdio: "pipe",
        shell: "cmd.exe",
        env,
      });
    } else {
      execSync(cargoCmd, {
        stdio: "pipe",
        env,
      });
    }
  };

  if (process.env.CI) {
    execCargo(false);
    return;
  }

  try {
    execCargo(true);
  } catch {
    execCargo(false);
  }
}

async function extractLinkAnnotations(base64: string): Promise<string[]> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

  const pdf = await getDocument({ data: bytes, isEvalSupported: false }).promise;
  try {
    const urls: string[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const annots = await page.getAnnotations();
      for (const a of annots as Array<{ subtype?: string; url?: string }>) {
        if (a.subtype === "Link" && a.url) {
          urls.push(a.url);
        }
      }
      page.cleanup();
    }
    return urls;
  } finally {
    await pdf.destroy();
  }
}

describe("Built-in Rust PDF engine ATS & pdflatex parity", () => {
  const data = getDefaultResumeData("Alex Morgan");
  const pdflatexAvailable = hasPdflatex();
  let parityDir = "";

  beforeAll(() => {
    parityDir = fs.mkdtempSync(path.join(os.tmpdir(), "vitae-builtin-parity-"));
    runCargoParityCompile(parityDir, JSON.stringify(data));
  }, 120000);

  afterAll(() => {
    if (parityDir) {
      fs.rmSync(parityDir, { recursive: true, force: true });
    }
  });

  for (const { id, key, hasLinks } of TEMPLATE_KEYS) {
    it(`${key} built-in PDF achieves ATS Ready, zero ligatures, clickable URIs, and page-count parity`, async () => {
      const pdfBytes = fs.readFileSync(path.join(parityDir, `${key}.pdf`));
      expect(pdfBytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");

      const base64 = pdfBytes.toString("base64");
      const { text, pages } = await extractPdfText(base64);

      expect(text).not.toMatch(/[\uFB00-\uFB06]/);
      expect(text).toContain("Alex Morgan");

      const findings = checkPdfText(text, pages, {
        name: data.personal.name,
        email: data.personal.email,
      });
      const summary = summarizeAts(findings);
      const problems = findings
        .filter((f) => f.status !== "pass")
        .map((f) => `${f.id}: ${f.detail}`);

      expect(problems, `extracted text:\n${text.slice(0, 600)}`).toEqual([]);
      expect(summary.verdict).toBe("Ready");

      if (hasLinks) {
        const rawPdf = pdfBytes.toString("latin1");
        expect(rawPdf).toContain("/URI");
        const urls = await extractLinkAnnotations(base64);
        expect(urls.length).toBeGreaterThanOrEqual(2);
        expect(urls.some((u) => u.startsWith("https://"))).toBe(true);
      }

      if (pdflatexAvailable) {
        const tpl = BUILTIN_TEMPLATES.find((t) => t.id === id);
        expect(tpl).toBeDefined();
        const source = renderTemplate(tpl!.content, data);
        const texDir = fs.mkdtempSync(path.join(os.tmpdir(), `vitae-tex-${key}-`));
        try {
          const texPath = path.join(texDir, "resume.tex");
          fs.writeFileSync(texPath, source);
          execSync(
            `pdflatex -interaction=nonstopmode -halt-on-error -output-directory=${texDir} ${texPath}`,
            { stdio: "pipe" }
          );
          const texBase64 = fs
            .readFileSync(path.join(texDir, "resume.pdf"))
            .toString("base64");
          const texResult = await extractPdfText(texBase64);
          expect(pages).toBe(texResult.pages);
        } finally {
          fs.rmSync(texDir, { recursive: true, force: true });
        }
      }
    }, 60000);
  }
});
