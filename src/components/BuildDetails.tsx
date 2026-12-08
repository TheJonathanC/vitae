import React, { useEffect, useRef, useState } from "react";
import { LatexError, LatexErrorAction } from "../types";
import { IconCheck, IconX } from "./Icons";

export type BuildResult =
  | { kind: "ok"; warnings: LatexError[] }
  | { kind: "failed"; errors: LatexError[]; warnings: LatexError[] }
  | { kind: "error"; message: string };

export interface BuildDetailsProps {
  result: BuildResult;
  onClose: () => void;
  onOpenSource: () => void;
  onRetryClean?: () => void;
  onOpenSetup?: () => void;
  onSwitchBuiltin?: () => void;
}

const CLI_COMMAND_RE =
  /(?:^|\s)((?:sudo\s+)?(?:mpm|initexmf|tlmgr|pdflatex|xelatex|lualatex|miktexsetup\w*|miktex|fmtutil|updmap|apt-get|dnf|pacman|brew)(?:\.exe)?(?:\s+[^\n.;,]+)?)/i;

function extractCopyableCommand(suggestion: string): string | null {
  const backtickMatch = suggestion.match(/`([^`]+)`/);
  if (backtickMatch && backtickMatch[1].trim()) {
    return backtickMatch[1].trim();
  }
  const cliMatch = suggestion.match(CLI_COMMAND_RE);
  if (cliMatch && cliMatch[1].trim()) {
    return cliMatch[1].trim();
  }
  return null;
}

function renderSuggestionContent(suggestion: string): React.ReactNode {
  const parts = suggestion.split(/(`[^`]+`)/g);
  return parts.map((part, index) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code key={index} className="issue-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={index}>{part}</React.Fragment>;
  });
}

function IssueCards({
  issues,
  tone,
  copiedKey,
  onCopy,
}: {
  issues: LatexError[];
  tone: "error" | "warning";
  copiedKey: string | null;
  onCopy: (text: string, key: string) => void;
}) {
  const severityLabel = tone === "error" ? "Error" : "Warning";

  return (
    <ul className={`issue-list issue-${tone}`}>
      {issues.map((issue, idx) => {
        const lineLabel = issue.line ? `Line ${issue.line}` : "General";
        const title =
          issue.title?.trim() || (issue.line ? `Line ${issue.line}` : "Build issue");
        const suggestions = issue.suggestions?.filter((s) => s.trim().length > 0) ?? [];

        return (
          <li key={`${issue.code ?? "issue"}-${issue.line ?? "none"}-${idx}`} className="issue-card">
            <div className="issue-card-head">
              <span className={`issue-severity issue-severity-${tone}`}>{severityLabel}</span>
              <strong className="issue-title">{title}</strong>
              <span className="issue-line">{lineLabel}</span>
            </div>

            <p className="issue-message">{issue.message}</p>

            {suggestions.length > 0 && (
              <div className="issue-suggestions">
                <p className="issue-suggestions-heading">How to fix</p>
                <ol className="issue-suggestions-list">
                  {suggestions.map((suggestion, sIdx) => {
                    const command = extractCopyableCommand(suggestion);
                    const key = `${tone}-${idx}-${sIdx}`;
                    const isCopied = copiedKey === key;

                    return (
                      <li key={key} className="issue-suggestion-item">
                        <span className="issue-suggestion-text">
                          {renderSuggestionContent(suggestion)}
                        </span>
                        {command && (
                          <button
                            type="button"
                            className="btn btn-small issue-copy-btn"
                            onClick={() => onCopy(command, key)}
                            aria-label={`Copy command ${command}`}
                          >
                            {isCopied ? (
                              <>
                                <IconCheck size={12} />
                                Copied
                              </>
                            ) : (
                              "Copy"
                            )}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </div>
            )}

            {issue.raw_excerpt && (
              <details className="issue-excerpt">
                <summary>Compiler log excerpt</summary>
                <pre>{issue.raw_excerpt}</pre>
              </details>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Sheet over the preview listing what went wrong in the last build. */
function BuildDetails({
  result,
  onClose,
  onOpenSource,
  onRetryClean,
  onOpenSetup,
  onSwitchBuiltin,
}: BuildDetailsProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    headingRef.current?.focus();
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopy = (command: string, key: string) => {
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
    }

    const markCopied = () => {
      setCopiedKey(key);
      copyTimerRef.current = setTimeout(() => setCopiedKey(null), 2000);
    };

    if (!navigator.clipboard?.writeText) {
      return;
    }

    try {
      const writeResult = navigator.clipboard.writeText(command);
      if (writeResult && typeof writeResult.then === "function") {
        writeResult.then(markCopied).catch(() => setCopiedKey(null));
      } else {
        markCopied();
      }
    } catch {
      setCopiedKey(null);
    }
  };

  const errors = result.kind === "failed" ? result.errors : [];
  const warnings = result.kind === "error" ? [] : result.warnings;
  const allIssues = [...errors, ...warnings];
  const hasLines = allIssues.some((issue) => Boolean(issue.line));

  const actions = new Set<LatexErrorAction>();
  for (const issue of allIssues) {
    if (issue.action) {
      actions.add(issue.action);
    }
  }

  const showOpenSource = hasLines || actions.has("open_source");
  const showRetryClean = Boolean(onRetryClean) && actions.has("retry_clean");
  const showOpenSetup = Boolean(onOpenSetup) && actions.has("open_setup");
  const showSwitchBuiltin =
    Boolean(onSwitchBuiltin) &&
    (actions.has("switch_builtin") || result.kind === "failed" || result.kind === "error");

  const hasFooterActions =
    showOpenSource || showRetryClean || showOpenSetup || showSwitchBuiltin;

  return (
    <section className="build-details" aria-labelledby="build-details-title">
      <div className="build-details-head">
        <h2 id="build-details-title" tabIndex={-1} ref={headingRef}>
          {result.kind === "ok" ? "Built with warnings" : "Why the PDF couldn't be built"}
        </h2>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close details">
          <IconX size={16} />
        </button>
      </div>

      <div className="build-details-body">
        {result.kind === "error" && (
          <div className="issue-card issue-card-fatal">
            <div className="issue-card-head">
              <span className="issue-severity issue-severity-error">Error</span>
              <strong className="issue-title">Build error</strong>
            </div>
            <p className="build-details-message">{result.message}</p>
          </div>
        )}
        {result.kind === "failed" && errors.length === 0 && (
          <p className="build-details-message">
            LaTeX stopped without reporting an error. Check the LaTeX source for problems.
          </p>
        )}
        {errors.length > 0 && (
          <>
            <h3>Errors</h3>
            <IssueCards
              issues={errors}
              tone="error"
              copiedKey={copiedKey}
              onCopy={handleCopy}
            />
          </>
        )}
        {warnings.length > 0 && (
          <>
            <h3>Warnings</h3>
            <IssueCards
              issues={warnings}
              tone="warning"
              copiedKey={copiedKey}
              onCopy={handleCopy}
            />
          </>
        )}
      </div>

      {hasFooterActions && (
        <div className="build-details-foot">
          <p>
            {hasLines
              ? "Lines with problems are marked in the LaTeX source."
              : "Choose a recovery option below."}
          </p>
          <div className="build-details-actions">
            {showOpenSource && (
              <button type="button" className="btn" onClick={onOpenSource}>
                Open LaTeX source
              </button>
            )}
            {showRetryClean && (
              <button type="button" className="btn" onClick={onRetryClean}>
                Clean rebuild
              </button>
            )}
            {showOpenSetup && (
              <button type="button" className="btn" onClick={onOpenSetup}>
                Open LaTeX setup
              </button>
            )}
            {showSwitchBuiltin && (
              <button type="button" className="btn btn-primary" onClick={onSwitchBuiltin}>
                Switch to Built-in PDF
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export default BuildDetails;
