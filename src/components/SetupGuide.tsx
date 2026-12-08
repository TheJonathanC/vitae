import React, { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/tauri";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/api/shell";
import { useDialog } from "../hooks/useDialog";
import { SetupDiagnostics, TexInstallProgress, TexStatus } from "../types";
import {
  SetupState,
  SetupStep,
  canResumeSetup,
  loadSetupState,
  markSetupInterrupted,
  parseSetupDiagnostics,
  resetSetupState,
  saveSetupState,
} from "../utils/setupState";
import { IconCheck, IconX } from "./Icons";

export type SetupCloseOutcome = "completed" | "deferred" | "builtin" | "in_progress";

export interface SetupGuideProps {
  onClose(outcome?: SetupCloseOutcome): void;
  initialState?: SetupState;
  onSwitchToBuiltin?: () => void;
}

type InstallState = "idle" | "installing" | "failed";

function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault();
        open(href).catch((err) => console.error("Failed to open URL in browser:", err));
      }}
    >
      {children}
    </a>
  );
}

function CommandBlock({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard
      ?.writeText(command)
      .then(() => setCopied(true))
      .catch(() => setCopied(false));
  };
  return (
    <div className="command-row">
      <pre className="command-block">{command}</pre>
      <button type="button" className="btn btn-small" onClick={copy}>
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function SetupGuide({ onClose, initialState, onSwitchToBuiltin }: SetupGuideProps) {
  const [bootState] = useState<SetupState>(() => initialState ?? loadSetupState());
  const resumable = canResumeSetup(bootState);

  const [showResumeBanner, setShowResumeBanner] = useState<boolean>(resumable);
  const [currentStep, setCurrentStep] = useState<SetupStep>(() => (resumable ? bootState.step : 0));
  const [status, setStatus] = useState<TexStatus | null>(null);
  const [diagnostics, setDiagnostics] = useState<SetupDiagnostics | null>(() =>
    resumable ? bootState.lastDiagnostics ?? null : null
  );
  const [installState, setInstallState] = useState<InstallState>(() =>
    resumable && bootState.lastDiagnostics ? "failed" : "idle"
  );
  const [manualExpanded, setManualExpanded] = useState<boolean>(() =>
    Boolean(resumable && (bootState.lastDiagnostics || bootState.windowsMethod === "manual"))
  );
  const [progress, setProgress] = useState("");
  const [installError, setInstallError] = useState<string | null>(() =>
    resumable && bootState.lastDiagnostics ? bootState.lastDiagnostics.probable_cause : null
  );
  const [smallInstall, setSmallInstall] = useState(false);
  const [checkMessage, setCheckMessage] = useState<string | null>(null);
  const [probeIssue, setProbeIssue] = useState<{ error: string; binaryPath?: string | null } | null>(
    null
  );
  const [checking, setChecking] = useState(false);
  const [usedAuto, setUsedAuto] = useState<boolean>(bootState.windowsMethod === "auto");

  const installing = installState === "installing";
  const lastStep: SetupStep = 2;

  const completeAndClose = () => {
    const current = loadSetupState();
    saveSetupState({
      ...current,
      status: "completed",
      step: lastStep,
      windowsMethod:
        current.windowsMethod ??
        (platform === "windows" ? (usedAuto ? "auto" : "manual") : undefined),
      lastDiagnostics: null,
      enginePreference: current.enginePreference === "builtin" ? "auto" : current.enginePreference,
    });
    onClose("completed");
  };

  const deferSetup = (step: SetupStep, diag: SetupDiagnostics | null) => {
    const current = loadSetupState();
    saveSetupState({
      ...current,
      status: "deferred",
      step,
      lastDiagnostics: diag,
    });
    onClose("deferred");
  };

  const handleUseBuiltin = () => {
    const current = loadSetupState();
    saveSetupState({
      ...current,
      status: "builtin_only",
      step: currentStep,
      windowsMethod: "builtin",
      lastDiagnostics: diagnostics,
      enginePreference: "builtin",
    });
    onSwitchToBuiltin?.();
    onClose("builtin");
  };

  const handleDismiss = () => {
    if (installing) return;
    if (currentStep === lastStep && installed) {
      completeAndClose();
      return;
    }
    if (currentStep >= 1 || diagnostics != null) {
      markSetupInterrupted(currentStep, diagnostics);
      onClose("in_progress");
      return;
    }
    deferSetup(0, null);
  };

  const dialogRef = useDialog<HTMLDivElement>(handleDismiss);

  useEffect(() => {
    invoke<TexStatus>("get_tex_status")
      .then((next) => {
        setStatus(next);
        if (next && !next.installed && next.probe_error) {
          setProbeIssue({ error: next.probe_error, binaryPath: next.binary_path });
        }
      })
      .catch((err) => console.error("Failed to read LaTeX status:", err));
  }, []);

  const userAgent = navigator.userAgent.toLowerCase();
  const platform =
    status?.platform ??
    (userAgent.includes("win") ? "windows" : userAgent.includes("mac") ? "macos" : "linux");
  const installed = status?.installed === true;

  const handleStartOver = () => {
    resetSetupState();
    setShowResumeBanner(false);
    setCurrentStep(0);
    setDiagnostics(null);
    setInstallError(null);
    setInstallState("idle");
    setManualExpanded(false);
    setCheckMessage(null);
    setProbeIssue(null);
    setUsedAuto(false);
  };

  const handleContinueResume = () => {
    setShowResumeBanner(false);
    setCurrentStep(bootState.step);
  };

  const installMiktex = async () => {
    setInstallState("installing");
    setInstallError(null);
    setDiagnostics(null);
    setCheckMessage(null);
    setProbeIssue(null);
    setUsedAuto(true);
    setProgress("Starting…");

    const current = loadSetupState();
    saveSetupState({
      ...current,
      status: "in_progress",
      step: 1,
      windowsMethod: "auto",
      lastDiagnostics: null,
    });

    const unlisten = await listen<TexInstallProgress>("tex-install-progress", (event) =>
      setProgress(event.payload.message)
    ).catch(() => null);
    try {
      await invoke("install_miktex", { packageSet: smallInstall ? "essential" : "basic" });
      const nextStatus = await invoke<TexStatus>("get_tex_status");
      setStatus(nextStatus);
      if (nextStatus.installed) {
        setInstallState("idle");
        setDiagnostics(null);
        saveSetupState({
          ...loadSetupState(),
          status: "in_progress",
          step: lastStep,
          windowsMethod: "auto",
          lastDiagnostics: null,
        });
        setCurrentStep(lastStep);
      } else {
        const diag: SetupDiagnostics = {
          phase: "verify",
          exit_code: null,
          command: "pdflatex --version",
          raw_output: nextStatus.probe_error ?? "",
          probable_cause: nextStatus.probe_error
            ? `MiKTeX installed, but LaTeX could not run: ${nextStatus.probe_error}`
            : "MiKTeX installation finished, but pdflatex was not detected yet.",
          solutions: [
            "Click Check again after MiKTeX finishes updating its database.",
            "Open MiKTeX Console -> Updates or run initexmf --dump, or use the manual MiKTeX steps below.",
          ],
          can_retry_auto: true,
        };
        setDiagnostics(diag);
        setInstallError(diag.probable_cause);
        setInstallState("failed");
        setManualExpanded(true);
        if (nextStatus.probe_error) {
          setProbeIssue({ error: nextStatus.probe_error, binaryPath: nextStatus.binary_path });
        }
        markSetupInterrupted(1, diag);
      }
    } catch (err) {
      const parsed = parseSetupDiagnostics(err);
      setDiagnostics(parsed);
      setInstallError(parsed.probable_cause);
      setInstallState("failed");
      setManualExpanded(true);
      markSetupInterrupted(1, parsed);
    } finally {
      unlisten?.();
    }
  };

  const checkAgain = async () => {
    setChecking(true);
    setCheckMessage(null);
    setProbeIssue(null);
    setInstallError(null);
    setDiagnostics(null);
    setInstallState("idle");
    try {
      const next = await invoke<TexStatus>("get_tex_status");
      setStatus(next);
      if (next.installed) {
        saveSetupState({
          ...loadSetupState(),
          status: "in_progress",
          step: lastStep,
          lastDiagnostics: null,
        });
        setCurrentStep(lastStep);
      } else if (next.probe_error) {
        setProbeIssue({ error: next.probe_error, binaryPath: next.binary_path });
        setCheckMessage(
          next.binary_path
            ? `Detected ${next.binary_path}, but it failed verification: ${next.probe_error}`
            : next.probe_error
        );
      } else {
        setCheckMessage("LaTeX still isn't detected. Finish the installation, then check again.");
      }
    } catch (err) {
      setCheckMessage(`Couldn't check: ${err}`);
    } finally {
      setChecking(false);
    }
  };

  const checkAgainButton = (
    <button type="button" className="btn" onClick={checkAgain} disabled={checking || installing}>
      {checking ? "Checking…" : "Check again"}
    </button>
  );

  const steps = [
    {
      title: "Vitae needs LaTeX",
      content: (
        <>
          <p>
            Vitae builds your resume right on your computer — everything is processed locally, so your
            resume and personal details are never uploaded anywhere.
          </p>
          <p>
            <strong>New to Windows SmartScreen or LaTeX?</strong> Seeing a Windows Defender SmartScreen
            prompt the first time you open a newly installed desktop app is normal; clicking{" "}
            <em>More info → Run anyway</em> lets Vitae run locally.
          </p>
          <p>
            Full LaTeX templates use <strong>LaTeX</strong> (MiKTeX on Windows), or you can skip LaTeX
            for now and use Vitae&apos;s <strong>Built-in PDF</strong> engine immediately with no extra
            downloads. You can switch anytime in Settings.
          </p>
          <div className="setup-actions">
            <button type="button" className="btn" onClick={handleUseBuiltin}>
              Use Built-in PDF instead
            </button>
          </div>
        </>
      ),
    },
    {
      title: "Install LaTeX",
      content: (
        <>
          {platform === "windows" && (
            <div className="setup-paths">
              <p className="muted">
                Choose whichever path works best on your PC — you can switch or finish later anytime.
              </p>

              <section className="setup-path-card" aria-labelledby="setup-win-auto">
                <h3 id="setup-win-auto">Option 1: Automatic MiKTeX install</h3>
                <p>
                  Vitae can download and install <strong>MiKTeX</strong> for your Windows account only, so
                  administrator rights aren&apos;t required.
                </p>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={smallInstall}
                    disabled={installing}
                    onChange={(e) => setSmallInstall(e.target.checked)}
                  />
                  Smaller install: essentials only, extra packages download when a template needs them
                </label>
                <div className="setup-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={installMiktex}
                    disabled={installing}
                  >
                    {installState === "failed"
                      ? "Try again"
                      : installing
                        ? "Installing…"
                        : "Install MiKTeX"}
                  </button>
                  {checkAgainButton}
                </div>
                {installing && (
                  <div className="install-progress" role="status">
                    <div className="progress-bar" aria-hidden="true">
                      <span />
                    </div>
                    <p>{progress}</p>
                    <p className="muted">Keep Vitae open until this finishes.</p>
                  </div>
                )}
                {installState === "failed" && diagnostics && (
                  <div className="setup-error setup-diagnostics" role="alert">
                    <p className="setup-diagnostics-cause">
                      <strong>Automatic install couldn&apos;t finish:</strong>{" "}
                      {diagnostics.probable_cause || installError}
                    </p>
                    {diagnostics.solutions.length > 0 && (
                      <ol className="setup-diagnostics-solutions">
                        {diagnostics.solutions.map((solution, idx) => (
                          <li key={idx}>{solution}</li>
                        ))}
                      </ol>
                    )}
                    {diagnostics.raw_output && (
                      <details className="setup-diagnostics-raw">
                        <summary>Installer output &amp; technical details</summary>
                        {diagnostics.command && (
                          <p className="muted">
                            Command: <code>{diagnostics.command}</code>
                            {diagnostics.exit_code !== null ? ` (exit ${diagnostics.exit_code})` : ""}
                          </p>
                        )}
                        <pre>{diagnostics.raw_output}</pre>
                      </details>
                    )}
                    <p className="muted">
                      The manual MiKTeX steps are expanded right below so you can finish without getting
                      stuck.
                    </p>
                  </div>
                )}
              </section>

              <details
                className="setup-path-card setup-manual-card"
                open={manualExpanded}
                onToggle={(e) => setManualExpanded(e.currentTarget.open)}
              >
                <summary className="setup-path-summary">
                  Option 2: Manual MiKTeX install (Reliable)
                </summary>
                <div className="setup-manual-body">
                  <p>
                    Prefer the standard MiKTeX installer? Follow these steps, then use the Check again button above:
                  </p>
                  <ol className="steps-list">
                    <li>
                      Download the installer from{" "}
                      <ExternalLink href="https://miktex.org/download">miktex.org/download</ExternalLink>.
                    </li>
                    <li>Run the installer and install for yourself (or for all users).</li>
                    <li>
                      When prompted for <em>Install missing packages on-the-fly</em>, set it to{" "}
                      <strong>Yes</strong>.
                    </li>
                    <li>Return here and click the Check again button.</li>
                  </ol>
                </div>
              </details>

              <section className="setup-path-card" aria-labelledby="setup-win-builtin">
                <h3 id="setup-win-builtin">Option 3: Skip LaTeX &amp; use Built-in PDF</h3>
                <p>
                  Start building right away with working previews and PDF exports using Vitae&apos;s
                  Built-in PDF engine. You can enable LaTeX anytime in Settings.
                </p>
                <div className="setup-actions">
                  <button type="button" className="btn" onClick={handleUseBuiltin} disabled={installing}>
                    Skip LaTeX &amp; use Built-in PDF
                  </button>
                </div>
              </section>
            </div>
          )}

          {platform === "macos" && (
            <>
              <p>Install a TeX distribution, then come back and choose Check again:</p>
              <ul className="option-list">
                <li>
                  <strong>BasicTeX</strong> (about 100 MB, recommended). Vitae adds the packages it needs.{" "}
                  <ExternalLink href="https://www.tug.org/mactex/morepackages.html">
                    Download BasicTeX
                  </ExternalLink>
                </li>
                <li>
                  <strong>MacTeX</strong> (about 4 to 5 GB). Everything included.{" "}
                  <ExternalLink href="https://www.tug.org/mactex/">Download MacTeX</ExternalLink>
                </li>
              </ul>
              <p className="muted">Or, if you use Homebrew, run this in Terminal:</p>
              <CommandBlock command="brew install --cask basictex" />
              <div className="setup-actions">
                {checkAgainButton}
                <button type="button" className="btn" onClick={handleUseBuiltin} disabled={installing}>
                  Skip LaTeX &amp; use Built-in PDF
                </button>
              </div>
            </>
          )}

          {platform === "linux" && (
            <>
              <p>
                Run this in a terminal
                {status?.linux_command ? ` (detected: ${status.linux_command.manager})` : ""}, then
                choose Check again:
              </p>
              <CommandBlock
                command={
                  status?.linux_command?.command ??
                  `# Ubuntu or Debian\nsudo apt-get install texlive-latex-base texlive-latex-extra texlive-fonts-recommended\n\n# Fedora\nsudo dnf install texlive-scheme-medium\n\n# Arch Linux\nsudo pacman -S texlive-core texlive-latexextra`
                }
              />
              <div className="setup-actions">
                {checkAgainButton}
                <button type="button" className="btn" onClick={handleUseBuiltin} disabled={installing}>
                  Skip LaTeX &amp; use Built-in PDF
                </button>
              </div>
            </>
          )}

          {probeIssue && (
            <div className="setup-error setup-probe-error" role="status">
              <p>
                <strong>LaTeX was found but could not run:</strong> {probeIssue.error}
              </p>
              {probeIssue.binaryPath && (
                <p className="muted">
                  Binary path: <code>{probeIssue.binaryPath}</code>
                </p>
              )}
            </div>
          )}

          {checkMessage && !probeIssue && (
            <p className="muted" role="status">
              {checkMessage}
            </p>
          )}
        </>
      ),
    },
    {
      title: "You're all set",
      content: (
        <>
          <p>
            <IconCheck size={16} /> LaTeX is installed{status?.kind === "miktex" ? " (MiKTeX)" : ""}.
            There&apos;s no need to restart Vitae.
          </p>
          {status?.binary_path && (
            <p className="muted">
              Detected compiler: <code>{status.binary_path}</code>
            </p>
          )}
          <p>
            The preview now updates as you type, and <strong>Export PDF</strong> saves a copy you can
            send. If a template needs extra packages, Vitae installs them for you. You can review and
            remove them under <strong>Settings → LaTeX &amp; Packages</strong>.
          </p>
        </>
      ),
    },
  ];

  const isLast = currentStep === lastStep;

  return (
    <div className="dialog-backdrop">
      <div
        ref={dialogRef}
        className="dialog dialog-setup"
        role="dialog"
        aria-modal="true"
        aria-labelledby="setup-guide-title"
        tabIndex={-1}
      >
        <div className="dialog-head">
          <h2 id="setup-guide-title">{steps[currentStep].title}</h2>
          <span className="step-count">
            Step {currentStep + 1} of {steps.length}
          </span>
          <button
            type="button"
            className="icon-button"
            onClick={handleDismiss}
            aria-label="Close"
            disabled={installing}
          >
            <IconX size={18} />
          </button>
        </div>
        <div className="dialog-body prose">
          {showResumeBanner && (
            <div className="setup-resume-banner" role="region" aria-label="Resume setup">
              <p>
                <strong>Welcome back</strong> — setup was paused at Step {bootState.step + 1}.
              </p>
              <div className="setup-actions">
                <button type="button" className="btn btn-primary btn-small" onClick={handleContinueResume}>
                  Continue from Step {bootState.step + 1}
                </button>
                <button type="button" className="btn btn-small" onClick={handleStartOver}>
                  Start over
                </button>
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => deferSetup(bootState.step, diagnostics)}
                >
                  Finish later
                </button>
                <button type="button" className="btn btn-small" onClick={handleUseBuiltin}>
                  Use Built-in PDF instead
                </button>
              </div>
            </div>
          )}
          {steps[currentStep].content}
        </div>
        <div className="dialog-foot">
          {currentStep > 0 ? (
            <>
              <button
                type="button"
                onClick={() => setCurrentStep((currentStep - 1) as SetupStep)}
                className="btn"
                disabled={installing}
              >
                Back
              </button>
              {!isLast && !showResumeBanner && (
                <button
                  type="button"
                  onClick={() => deferSetup(currentStep, diagnostics)}
                  className="btn"
                  disabled={installing}
                >
                  Finish later
                </button>
              )}
            </>
          ) : (
            <button
              type="button"
              onClick={() => deferSetup(0, null)}
              className="btn"
            >
              Not now
            </button>
          )}
          {isLast ? (
            <button type="button" onClick={completeAndClose} className="btn btn-primary">
              Done
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                const nextStep: SetupStep = 1;
                const current = loadSetupState();
                saveSetupState({
                  ...current,
                  status: "in_progress",
                  step: nextStep,
                });
                setCurrentStep(nextStep);
              }}
              className="btn btn-primary"
              disabled={currentStep === 1 && !installed}
              title={currentStep === 1 && !installed ? "Install LaTeX first" : undefined}
            >
              Next
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default SetupGuide;
