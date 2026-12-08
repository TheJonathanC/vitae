import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import BuildDetails from "../BuildDetails";

describe("BuildDetails component", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });
  });

  it("renders rich error cards with title, severity pill, numbered suggestions, copy button, and log excerpt", async () => {
    render(
      <BuildDetails
        result={{
          kind: "failed",
          errors: [
            {
              line: 14,
              severity: "error",
              code: "missing_package",
              title: "Missing LaTeX package: moderncv.sty",
              message: "LaTeX could not find moderncv.sty while compiling your template.",
              suggestions: [
                "Install the missing package with `mpm --install=moderncv` and rebuild.",
                "Or switch to the Built-in PDF engine to skip LaTeX packages.",
              ],
              raw_excerpt: "! LaTeX Error: File `moderncv.sty' not found.\nl.14 \\documentclass{moderncv}",
              action: "retry_clean",
            },
          ],
          warnings: [
            {
              line: 32,
              severity: "warning",
              title: "Line overflow",
              message: "Overfull \\hbox (4.2pt too wide) in paragraph.",
            },
          ],
        }}
        onClose={vi.fn()}
        onOpenSource={vi.fn()}
      />
    );

    expect(
      screen.getByRole("region", { name: "Why the PDF couldn't be built" })
    ).toBeInTheDocument();
    expect(screen.getByText("Error")).toBeInTheDocument();
    expect(screen.getByText("Missing LaTeX package: moderncv.sty")).toBeInTheDocument();
    expect(screen.getByText("Line 14")).toBeInTheDocument();
    expect(
      screen.getByText("LaTeX could not find moderncv.sty while compiling your template.")
    ).toBeInTheDocument();

    expect(screen.getByText("How to fix")).toBeInTheDocument();
    expect(screen.getByText("mpm --install=moderncv")).toBeInTheDocument();

    // Copy button only appears on the suggestion with a CLI command / code snippet
    const copyButtons = screen.getAllByRole("button", { name: /copy command/i });
    expect(copyButtons).toHaveLength(1);
    fireEvent.click(copyButtons[0]);

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("mpm --install=moderncv");
    await waitFor(() => {
      expect(screen.getByText("Copied")).toBeInTheDocument();
    });

    // Collapsible log excerpt
    const summary = screen.getByText("Compiler log excerpt");
    const details = summary.closest("details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    fireEvent.click(summary);
    expect(screen.getByText(/File `moderncv\.sty' not found/)).toBeInTheDocument();

    // Warning card
    expect(screen.getByText("Warning")).toBeInTheDocument();
    expect(screen.getByText("Line overflow")).toBeInTheDocument();
    expect(screen.getByText("Line 32")).toBeInTheDocument();
  });

  it("falls back to Line X or Build issue when title is missing", () => {
    render(
      <BuildDetails
        result={{
          kind: "ok",
          warnings: [
            { line: 8, message: "Underfull hbox", severity: "warning" },
            { line: null, message: "General warning", severity: "warning" },
          ],
        }}
        onClose={vi.fn()}
        onOpenSource={vi.fn()}
      />
    );

    expect(screen.getByRole("region", { name: "Built with warnings" })).toBeInTheDocument();
    expect(screen.getAllByText("Line 8").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Build issue")).toBeInTheDocument();
  });

  it("gates action buttons cleanly and fires callbacks", () => {
    const onClose = vi.fn();
    const onOpenSource = vi.fn();
    const onRetryClean = vi.fn();
    const onOpenSetup = vi.fn();
    const onSwitchBuiltin = vi.fn();

    render(
      <BuildDetails
        result={{
          kind: "failed",
          errors: [
            {
              line: 5,
              severity: "error",
              message: "Missing binary or stale aux file",
              action: "open_setup",
            },
            {
              line: null,
              severity: "error",
              message: "Auxiliary files may be corrupted",
              action: "retry_clean",
            },
          ],
          warnings: [],
        }}
        onClose={onClose}
        onOpenSource={onOpenSource}
        onRetryClean={onRetryClean}
        onOpenSetup={onOpenSetup}
        onSwitchBuiltin={onSwitchBuiltin}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Open LaTeX source" }));
    expect(onOpenSource).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Clean rebuild" }));
    expect(onRetryClean).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Open LaTeX setup" }));
    expect(onOpenSetup).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Switch to Built-in PDF" }));
    expect(onSwitchBuiltin).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Close details" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("hides gated action buttons when matching callbacks or actions are absent", () => {
    render(
      <BuildDetails
        result={{
          kind: "failed",
          errors: [
            {
              line: null,
              severity: "error",
              message: "Compilation failed",
              action: "retry_clean",
            },
          ],
          warnings: [],
        }}
        onClose={vi.fn()}
        onOpenSource={vi.fn()}
      />
    );

    expect(screen.queryByRole("button", { name: "Clean rebuild" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open LaTeX setup" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Switch to Built-in PDF" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open LaTeX source" })).not.toBeInTheDocument();
  });

  it("renders fatal string error with Switch to Built-in PDF when provided", () => {
    const onSwitchBuiltin = vi.fn();

    render(
      <BuildDetails
        result={{
          kind: "error",
          message: "pdflatex exited unexpectedly",
        }}
        onClose={vi.fn()}
        onOpenSource={vi.fn()}
        onSwitchBuiltin={onSwitchBuiltin}
      />
    );

    expect(screen.getByText("pdflatex exited unexpectedly")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Switch to Built-in PDF" }));
    expect(onSwitchBuiltin).toHaveBeenCalledTimes(1);
  });
});
