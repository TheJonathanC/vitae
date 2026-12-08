import React, { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/tauri";
import { useDialog } from "../hooks/useDialog";
import {
  PdfBlockNode,
  PdfSpecConversionResult,
  PdfTemplateSpec,
  Template,
  TexStatus,
} from "../types";
import { latexToPdfSpec } from "../utils/latexToPdfSpec";
import { IconCheck, IconX } from "./Icons";

export interface TemplateConverterModalProps {
  template: Template;
  onSaved: () => void;
  onClose: () => void;
  latexInstalled?: boolean;
  onPreviewEngine?: (engine: "builtin" | "latex") => void;
}

type ParsedSpecResult =
  | { ok: true; spec: PdfTemplateSpec }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePdfTemplateSpec(jsonText: string): ParsedSpecResult {
  try {
    const raw: unknown = JSON.parse(jsonText);
    if (!isRecord(raw)) {
      return { ok: false, error: "PDF spec must be a JSON object." };
    }
    if (raw.version !== 1) {
      return { ok: false, error: 'PDF spec "version" must be 1.' };
    }
    if (!isRecord(raw.page) || !isRecord(raw.page.margins)) {
      return { ok: false, error: 'PDF spec must define "page" and "page.margins".' };
    }
    if (!isRecord(raw.typography)) {
      return { ok: false, error: 'PDF spec must define "typography".' };
    }
    if (!Array.isArray(raw.blocks)) {
      return { ok: false, error: 'PDF spec must define a "blocks" array.' };
    }
    return { ok: true, spec: raw as unknown as PdfTemplateSpec };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Invalid JSON syntax.",
    };
  }
}

function countSections(blocks: PdfBlockNode[]): string[] {
  const keys: string[] = [];
  for (const block of blocks) {
    if (block.type === "section") {
      keys.push(block.key);
    } else if (block.type === "conditional") {
      keys.push(...countSections(block.children));
    }
  }
  return keys;
}

function summarizeBlocks(blocks: PdfBlockNode[]): string {
  if (blocks.length === 0) return "No blocks";
  const counts = new Map<string, number>();
  for (const block of blocks) {
    counts.set(block.type, (counts.get(block.type) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([type, count]) => `${count} ${type}${count === 1 ? "" : "s"}`)
    .join(", ");
}

function formatInitialSpec(
  savedSpec: string | null | undefined,
  fallback: PdfTemplateSpec
): { json: string; fromSaved: boolean } {
  if (savedSpec && savedSpec.trim()) {
    const parsed = parsePdfTemplateSpec(savedSpec);
    if (parsed.ok) {
      return { json: JSON.stringify(parsed.spec, null, 2), fromSaved: true };
    }
    return { json: savedSpec, fromSaved: true };
  }
  return { json: JSON.stringify(fallback, null, 2), fromSaved: false };
}

export const TemplateConverterModal: React.FC<TemplateConverterModalProps> = ({
  template,
  onSaved,
  onClose,
  latexInstalled,
  onPreviewEngine,
}) => {
  const dialogRef = useDialog<HTMLDivElement>(onClose);

  const [conversion, setConversion] = useState<PdfSpecConversionResult>(() =>
    latexToPdfSpec(template.content)
  );
  const initial = useMemo(
    () => formatInitialSpec(template.pdf_spec, conversion.spec),
    // Initialize from props once per template change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [template.id]
  );

  const [specJson, setSpecJson] = useState<string>(initial.json);
  const [usingSavedSpec, setUsingSavedSpec] = useState<boolean>(initial.fromSaved);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [detectedLatex, setDetectedLatex] = useState<boolean>(Boolean(latexInstalled));
  const [previewEngine, setPreviewEngine] = useState<"builtin" | "latex">("builtin");

  useEffect(() => {
    const fresh = latexToPdfSpec(template.content);
    setConversion(fresh);
    const nextInit = formatInitialSpec(template.pdf_spec, fresh.spec);
    setSpecJson(nextInit.json);
    setUsingSavedSpec(nextInit.fromSaved);
    setSaveError(null);
  }, [template.id, template.content, template.pdf_spec]);

  useEffect(() => {
    if (latexInstalled !== undefined) {
      setDetectedLatex(latexInstalled);
      return;
    }
    let cancelled = false;
    invoke<TexStatus>("get_tex_status")
      .then((status) => {
        if (!cancelled) {
          setDetectedLatex(Boolean(status?.installed));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDetectedLatex(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [latexInstalled]);

  const parsedSpec = useMemo(() => parsePdfTemplateSpec(specJson), [specJson]);
  const summarySpec = parsedSpec.ok ? parsedSpec.spec : conversion.spec;
  const sectionKeys = useMemo(
    () => countSections(summarySpec.blocks),
    [summarySpec.blocks]
  );
  const blockSummary = useMemo(
    () => summarizeBlocks(summarySpec.blocks),
    [summarySpec.blocks]
  );

  const handleReconvert = () => {
    const fresh = latexToPdfSpec(template.content);
    setConversion(fresh);
    setSpecJson(JSON.stringify(fresh.spec, null, 2));
    setUsingSavedSpec(false);
    setSaveError(null);
  };

  const handleSave = async () => {
    if (!parsedSpec.ok) {
      setSaveError(parsedSpec.error);
      return;
    }

    setIsSaving(true);
    setSaveError(null);
    try {
      await invoke("update_template_pdf_spec", {
        id: template.id,
        pdfSpec: JSON.stringify(parsedSpec.spec),
      });
      onSaved();
      onClose();
    } catch (err) {
      setSaveError(`Could not save PDF spec: ${err}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handlePreviewToggle = (next: "builtin" | "latex") => {
    setPreviewEngine(next);
    onPreviewEngine?.(next);
  };

  const coverageTone =
    conversion.coverage >= 80
      ? "high"
      : conversion.coverage >= 40
        ? "medium"
        : "low";

  return (
    <div
      className="dialog-backdrop"
      data-testid="template-converter-modal"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="dialog dialog-wide dialog-converter"
        role="dialog"
        aria-modal="true"
        aria-labelledby="template-converter-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog-head">
          <h2 id="template-converter-title">
            Convert / Compare PDF layout — {template.name}
          </h2>
          <span
            className={`converter-coverage converter-coverage-${coverageTone}`}
            data-testid="converter-coverage-badge"
          >
            {conversion.coverage}% coverage
          </span>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Close"
          >
            <IconX size={18} />
          </button>
        </div>

        <div className="dialog-body converter-body">
          <div className="converter-toolbar">
            <span className="converter-status-pill">
              {usingSavedSpec ? (
                <>
                  <IconCheck size={14} />
                  Saved PDF spec
                </>
              ) : (
                "Converted from LaTeX"
              )}
            </span>

            {detectedLatex && (
              <div
                className="segmented converter-preview-toggle"
                role="group"
                aria-label="Preview engine"
              >
                <button
                  type="button"
                  className={previewEngine === "builtin" ? "active" : ""}
                  aria-pressed={previewEngine === "builtin"}
                  onClick={() => handlePreviewToggle("builtin")}
                >
                  Built-in PDF
                </button>
                <button
                  type="button"
                  className={previewEngine === "latex" ? "active" : ""}
                  aria-pressed={previewEngine === "latex"}
                  onClick={() => handlePreviewToggle("latex")}
                >
                  LaTeX preview
                </button>
              </div>
            )}
          </div>

          {detectedLatex && (
            <p className="muted converter-preview-note" data-testid="converter-preview-note">
              {previewEngine === "builtin"
                ? "Comparing Built-in PDF layout spec generated for the native Rust PDF renderer."
                : "Comparing against the original LaTeX template source compiled by pdflatex/xelatex."}
            </p>
          )}

          {conversion.warnings.length > 0 ? (
            <div className="converter-warnings" data-testid="converter-warnings">
              <h3>Conversion warnings ({conversion.warnings.length})</h3>
              <ul>
                {conversion.warnings.map((warning, idx) => (
                  <li key={`${warning.code}-${idx}`}>
                    <span className="tag">{warning.code}</span>
                    {warning.line != null && (
                      <span className="converter-warning-line">Line {warning.line}: </span>
                    )}
                    <span>{warning.message}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="muted converter-no-warnings" data-testid="converter-no-warnings">
              No conversion warnings.
            </p>
          )}

          <div className="converter-panes">
            <section className="converter-pane" aria-label="LaTeX template source">
              <h3>LaTeX source (.tex)</h3>
              <pre className="template-source converter-source">{template.content}</pre>
            </section>

            <section className="converter-pane" aria-label="Converted PDF template spec">
              <h3>Converted PdfTemplateSpec</h3>
              <dl className="converter-summary" data-testid="converter-spec-summary">
                <div>
                  <dt>Page size</dt>
                  <dd>
                    {summarySpec.page.size === "a4"
                      ? "A4 (595.28 × 841.89 pt)"
                      : "Letter (612 × 792 pt)"}
                  </dd>
                </div>
                <div>
                  <dt>Margins (pt)</dt>
                  <dd>
                    Top {summarySpec.page.margins.top} · Right{" "}
                    {summarySpec.page.margins.right} · Bottom{" "}
                    {summarySpec.page.margins.bottom} · Left{" "}
                    {summarySpec.page.margins.left}
                  </dd>
                </div>
                <div>
                  <dt>Font family</dt>
                  <dd>
                    {summarySpec.typography.fontFamily === "sans" ? "Sans" : "Serif"} (
                    {summarySpec.typography.baseSizePt} pt)
                  </dd>
                </div>
                <div>
                  <dt>Sections</dt>
                  <dd>
                    {sectionKeys.length}
                    {sectionKeys.length > 0 ? ` (${sectionKeys.join(", ")})` : ""}
                  </dd>
                </div>
                <div>
                  <dt>Blocks</dt>
                  <dd>
                    {summarySpec.blocks.length} total ({blockSummary})
                  </dd>
                </div>
              </dl>

              <label className="converter-json-label" htmlFor="converter-spec-json">
                PdfTemplateSpec JSON
              </label>
              <textarea
                id="converter-spec-json"
                className="code-textarea converter-json"
                rows={14}
                value={specJson}
                onChange={(e) => {
                  setSpecJson(e.target.value);
                  setSaveError(null);
                }}
                spellCheck={false}
              />
              {!parsedSpec.ok && (
                <p className="form-error" role="alert">
                  {parsedSpec.error}
                </p>
              )}
            </section>
          </div>

          {saveError && (
            <p className="form-error" role="alert">
              {saveError}
            </p>
          )}
        </div>

        <div className="dialog-foot">
          <button
            type="button"
            className="btn"
            onClick={handleReconvert}
            disabled={isSaving}
          >
            Re-convert from LaTeX
          </button>
          <div className="dialog-foot-note" />
          <button type="button" className="btn" onClick={onClose} disabled={isSaving}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleSave}
            disabled={isSaving || !parsedSpec.ok}
          >
            {isSaving ? "Saving…" : "Save PDF Spec"}
          </button>
        </div>
      </div>
    </div>
  );
};

export default TemplateConverterModal;
