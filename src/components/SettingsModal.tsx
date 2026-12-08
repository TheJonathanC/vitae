import React, { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/tauri";
import { relaunch } from "@tauri-apps/api/process";
import { open } from "@tauri-apps/api/shell";
import { getVersion } from "@tauri-apps/api/app";
import packageInfo from "../../package.json";
import { EnginePreference, TexStatus, UpdateCheckResponse } from "../types";
import { loadSetupState, saveSetupState } from "../utils/setupState";
import { checkGithubReleases, RELEASES_PAGE_URL } from "../utils/updates";
import { useDialog } from "../hooks/useDialog";
import {
  IconCheck,
  IconDownload,
  IconForm,
  IconSparkles,
  IconTerminal,
  IconX,
} from "./Icons";
import PackageManager from "./PackageManager";
import AiSettings from "./AiSettings";

export type SettingsTabId = "engine" | "latex" | "ai" | "updates";

const TABS: { id: SettingsTabId; label: string; Icon: typeof IconX }[] = [
  { id: "engine", label: "PDF Engine & Editor", Icon: IconForm },
  { id: "latex", label: "LaTeX & Packages", Icon: IconTerminal },
  { id: "ai", label: "AI Assistant", Icon: IconSparkles },
  { id: "updates", label: "Updates & Diagnostics", Icon: IconDownload },
];

export interface SettingsModalProps {
  onClose: () => void;
  currentChannel: string;
  onChannelChange: (newChannel: string) => void;
  initialTab?: SettingsTabId;
  enginePreference?: EnginePreference;
  onEnginePreferenceChange?: (pref: EnginePreference) => void;
  autoCompile?: boolean;
  onAutoCompileChange?: (next: boolean) => void;
  texStatus?: TexStatus | null;
  onRedetectLatex?: () => Promise<TexStatus | null> | void;
  onOpenSetup?: () => void;
}

function SettingsModal({
  onClose,
  currentChannel,
  onChannelChange,
  initialTab = "engine",
  enginePreference,
  onEnginePreferenceChange,
  autoCompile,
  onAutoCompileChange,
  texStatus,
  onRedetectLatex,
  onOpenSetup,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  const [channel, setChannel] = useState<string>(currentChannel);
  const [version, setVersion] = useState<string>(packageInfo.version);
  const [autoCheck, setAutoCheck] = useState<boolean>(() => {
    return localStorage.getItem("vitae_auto_update") !== "false";
  });
  const [uncontrolledEnginePref, setUncontrolledEnginePref] = useState<EnginePreference>(() => {
    return loadSetupState().enginePreference;
  });
  const [uncontrolledAutoCompile, setUncontrolledAutoCompile] = useState<boolean>(() => {
    return localStorage.getItem("vitae_auto_compile") !== "false";
  });
  const [localTexStatus, setLocalTexStatus] = useState<TexStatus | null>(texStatus ?? null);
  const [redetecting, setRedetecting] = useState(false);
  const [latexMessage, setLatexMessage] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [availableUpdate, setAvailableUpdate] = useState<UpdateCheckResponse | null>(null);
  const [installing, setInstalling] = useState(false);
  const [showPackages, setShowPackages] = useState(false);
  const [appDataDir, setAppDataDir] = useState<string | null>(null);
  const [diagnosticsCopied, setDiagnosticsCopied] = useState(false);

  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const fetchedTexRef = useRef(false);
  const fetchedDirRef = useRef(false);
  const dialogRef = useDialog<HTMLDivElement>(onClose);

  const effectiveEnginePref = enginePreference ?? uncontrolledEnginePref;
  const effectiveAutoCompile = autoCompile ?? uncontrolledAutoCompile;

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (texStatus !== undefined) {
      setLocalTexStatus(texStatus);
    }
  }, [texStatus]);

  useEffect(() => {
    getVersion()
      .then((v) => {
        if (v) setVersion(v);
      })
      .catch(() => {
        // Fallback to packageInfo.version
      });
  }, []);

  useEffect(() => {
    if (activeTab === "latex" && texStatus === undefined && !fetchedTexRef.current) {
      fetchedTexRef.current = true;
      invoke<TexStatus>("get_tex_status")
        .then((res) => {
          if (res && typeof res.installed === "boolean") {
            setLocalTexStatus(res);
          }
        })
        .catch(() => {
          // Leave status as null when unavailable
        });
    }
    if (activeTab === "updates" && !fetchedDirRef.current) {
      fetchedDirRef.current = true;
      invoke<string>("get_app_data_dir")
        .then((dir) => {
          if (typeof dir === "string" && dir.trim().length > 0) {
            setAppDataDir(dir);
          }
        })
        .catch(() => {
          // App data directory is optional in standalone test runs
        });
    }
  }, [activeTab, texStatus]);

  const handleEngineChange = (pref: EnginePreference) => {
    if (onEnginePreferenceChange) {
      onEnginePreferenceChange(pref);
    } else {
      setUncontrolledEnginePref(pref);
      const current = loadSetupState();
      saveSetupState({
        ...current,
        enginePreference: pref,
      });
    }
  };

  const handleAutoCompileToggle = (next: boolean) => {
    if (onAutoCompileChange) {
      onAutoCompileChange(next);
    } else {
      setUncontrolledAutoCompile(next);
      localStorage.setItem("vitae_auto_compile", String(next));
    }
  };

  const handleRedetectLatex = async () => {
    setRedetecting(true);
    setLatexMessage(null);
    try {
      let next: TexStatus | null | undefined;
      if (onRedetectLatex) {
        const res = await onRedetectLatex();
        if (res !== undefined) {
          next = res;
          setLocalTexStatus(res);
        }
      } else {
        next = await invoke<TexStatus>("get_tex_status");
        if (next && typeof next.installed === "boolean") {
          setLocalTexStatus(next);
        }
      }
      if (next) {
        setLatexMessage(
          next.installed
            ? `Detected ${next.kind === "miktex" ? "MiKTeX" : "TeX Live"}${next.binary_path ? ` at ${next.binary_path}` : ""}.`
            : next.probe_error
              ? `Found LaTeX, but it could not run: ${next.probe_error}`
              : "LaTeX was not detected on this computer."
        );
      }
    } catch (err) {
      setLatexMessage(`Couldn't check LaTeX status: ${err}`);
    } finally {
      setRedetecting(false);
    }
  };

  const handleChannelSelect = (selectedChannel: string) => {
    setChannel(selectedChannel);
    localStorage.setItem("vitae_channel", selectedChannel);
    onChannelChange(selectedChannel);
    setStatusMessage(null);
    setAvailableUpdate(null);
  };

  const handleAutoCheckToggle = (checked: boolean) => {
    setAutoCheck(checked);
    localStorage.setItem("vitae_auto_update", checked ? "true" : "false");
  };

  const checkForUpdates = async () => {
    setChecking(true);
    setStatusMessage("Checking for updates…");
    setAvailableUpdate(null);

    try {
      const res = await invoke<UpdateCheckResponse>("check_update_custom", { channel });
      if (res.should_update) {
        setAvailableUpdate(res);
        setStatusMessage(`Version ${res.version} is available.`);
      } else {
        setStatusMessage("You have the latest version.");
      }
    } catch (err: any) {
      console.warn("Primary updater endpoint check returned:", err);
      let fallbackSuccess = false;
      try {
        const release = await checkGithubReleases(channel, version);
        if (release) {
          fallbackSuccess = true;
          if (release.should_update) {
            setAvailableUpdate(release);
            setStatusMessage(`Version ${release.version} is available to download.`);
          } else {
            setStatusMessage(`You have the latest version (${release.version}).`);
          }
        }
      } catch (ghErr) {
        console.error("GitHub Releases API fallback check failed:", ghErr);
      }

      if (!fallbackSuccess) {
        const errStr = String(err);
        if (
          errStr.includes("Could not fetch a valid release JSON") ||
          errStr.includes("Could not fetch release manifest")
        ) {
          setStatusMessage(
            `Updates for this channel aren't published yet. You can check ${RELEASES_PAGE_URL} instead.`
          );
        } else {
          setStatusMessage(`Couldn't check for updates: ${errStr}`);
        }
      }
    } finally {
      setChecking(false);
    }
  };

  const installUpdate = async () => {
    if (!availableUpdate) return;

    if (availableUpdate.download_url) {
      try {
        await open(availableUpdate.download_url);
        setStatusMessage("The download opened in your browser.");
      } catch (e) {
        console.error("Failed to open URL:", e);
        setStatusMessage(`Download it from ${availableUpdate.download_url}`);
      }
      return;
    }

    setInstalling(true);
    setStatusMessage("Downloading and installing the update…");

    try {
      await invoke("install_update_custom", { channel });
      setStatusMessage("Update installed. Restarting…");
      setTimeout(async () => {
        try {
          await relaunch();
        } catch (e) {
          console.error("Failed to relaunch:", e);
        }
      }, 1000);
    } catch (err) {
      console.error("Failed to install update:", err);
      try {
        await open(RELEASES_PAGE_URL);
        setStatusMessage(
          `The update couldn't be installed (${err}), so the releases page opened in your browser.`
        );
      } catch {
        setStatusMessage(`The update couldn't be installed: ${err}`);
      }
      setInstalling(false);
    }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      nextIndex = (index + 1) % TABS.length;
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      nextIndex = (index - 1 + TABS.length) % TABS.length;
    } else if (e.key === "Home") {
      nextIndex = 0;
    } else if (e.key === "End") {
      nextIndex = TABS.length - 1;
    }
    if (nextIndex === null) return;
    e.preventDefault();
    setActiveTab(TABS[nextIndex].id);
    tabRefs.current[nextIndex]?.focus();
  };

  const diagnosticsSummary = [
    `Vitae version: ${version}`,
    `Release channel: ${channel}`,
    `PDF engine preference: ${effectiveEnginePref}`,
    `Auto-update preview: ${effectiveAutoCompile ? "enabled" : "disabled"}`,
    `LaTeX installed: ${localTexStatus?.installed ? "yes" : "no"}`,
    `LaTeX distribution: ${localTexStatus?.kind ?? "none"}`,
    `LaTeX binary: ${localTexStatus?.binary_path ?? "not detected"}`,
    `LaTeX version: ${localTexStatus?.version_text ?? "n/a"}`,
    `XeLaTeX available: ${localTexStatus?.xelatex_available ? "yes" : "no"}`,
    ...(localTexStatus?.probe_error ? [`LaTeX probe error: ${localTexStatus.probe_error}`] : []),
    `App data directory: ${appDataDir ?? "unavailable"}`,
  ].join("\n");

  const copyDiagnostics = () => {
    if (!navigator.clipboard?.writeText) return;
    navigator.clipboard
      .writeText(diagnosticsSummary)
      .then(() => {
        setDiagnosticsCopied(true);
        setTimeout(() => setDiagnosticsCopied(false), 2000);
      })
      .catch(() => setDiagnosticsCopied(false));
  };

  const distroLabel =
    localTexStatus?.kind === "miktex"
      ? "MiKTeX"
      : localTexStatus?.kind === "texlive"
        ? "TeX Live"
        : "Not detected";

  return (
    <>
      <div className="dialog-backdrop" data-testid="settings-modal-overlay" onClick={onClose}>
        <div
          ref={dialogRef}
          className="dialog dialog-settings"
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-title"
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="dialog-head">
            <h2 id="settings-title">Settings</h2>
            <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
              <IconX size={18} />
            </button>
          </div>

          <div className="settings-layout">
            <div
              className="settings-nav"
              role="tablist"
              aria-label="Settings sections"
              aria-orientation="vertical"
            >
              {TABS.map(({ id, label, Icon }, index) => {
                const selected = activeTab === id;
                return (
                  <button
                    key={id}
                    ref={(el) => {
                      tabRefs.current[index] = el;
                    }}
                    id={`settings-tab-${id}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls={`settings-panel-${id}`}
                    tabIndex={selected ? 0 : -1}
                    className={selected ? "active" : ""}
                    onClick={() => setActiveTab(id)}
                    onKeyDown={(e) => handleTabKeyDown(e, index)}
                  >
                    <Icon size={16} />
                    {label}
                  </button>
                );
              })}
              <p className="settings-version">Vitae {version}</p>
            </div>

            <div className="dialog-body settings-body">
              {activeTab === "engine" && (
                <div
                  id="settings-panel-engine"
                  role="tabpanel"
                  aria-labelledby="settings-tab-engine"
                  tabIndex={0}
                  className="settings-section"
                >
                  <div className="settings-section-head">
                    <h3>PDF Engine &amp; Editor</h3>
                    <p className="muted">
                      Choose how Vitae generates PDF previews and exports. Your resume data stays identical across engines.
                    </p>
                  </div>

                  <fieldset className="choice-group">
                    <legend>PDF rendering engine</legend>
                    <label className={`choice ${effectiveEnginePref === "auto" ? "selected" : ""}`}>
                      <input
                        type="radio"
                        name="engine-preference"
                        value="auto"
                        checked={effectiveEnginePref === "auto"}
                        onChange={() => handleEngineChange("auto")}
                      />
                      <span className="choice-text">
                        <span className="choice-title">Auto (recommended)</span>
                        <span className="choice-desc">
                          Uses LaTeX when installed, and seamlessly uses the Built-in PDF engine otherwise.
                        </span>
                      </span>
                    </label>
                    <label className={`choice ${effectiveEnginePref === "builtin" ? "selected" : ""}`}>
                      <input
                        type="radio"
                        name="engine-preference"
                        value="builtin"
                        checked={effectiveEnginePref === "builtin"}
                        onChange={() => handleEngineChange("builtin")}
                      />
                      <span className="choice-text">
                        <span className="choice-title">Built-in PDF (No LaTeX)</span>
                        <span className="choice-desc">
                          Fast local Rust PDF renderer with zero external installation required.
                        </span>
                      </span>
                    </label>
                    <label className={`choice ${effectiveEnginePref === "latex" ? "selected" : ""}`}>
                      <input
                        type="radio"
                        name="engine-preference"
                        value="latex"
                        checked={effectiveEnginePref === "latex"}
                        onChange={() => handleEngineChange("latex")}
                      />
                      <span className="choice-text">
                        <span className="choice-title">LaTeX (pdflatex/xelatex)</span>
                        <span className="choice-desc">
                          Full TeX compilation using your local MiKTeX or TeX Live installation.
                        </span>
                      </span>
                    </label>
                  </fieldset>

                  <label className="settings-row">
                    <span className="settings-row-text">
                      <span className="settings-row-title">Auto-update preview</span>
                      <span className="muted">
                        Automatically rebuild the PDF preview shortly after you edit your resume.
                      </span>
                    </span>
                    <span className="switch">
                      <input
                        type="checkbox"
                        role="switch"
                        aria-checked={effectiveAutoCompile}
                        checked={effectiveAutoCompile}
                        onChange={(e) => handleAutoCompileToggle(e.target.checked)}
                      />
                      <span className="switch-track" aria-hidden="true" />
                    </span>
                  </label>

                  <div className="settings-shortcuts">
                    <h4>Keyboard shortcuts</h4>
                    <dl className="shortcut-list">
                      <div>
                        <dt>
                          <kbd>Ctrl+S</kbd>
                        </dt>
                        <dd>Save changes and update PDF preview</dd>
                      </div>
                      <div>
                        <dt>
                          <kbd>Ctrl+E</kbd>
                        </dt>
                        <dd>Export PDF</dd>
                      </div>
                      <div>
                        <dt>
                          <kbd>Ctrl+,</kbd>
                        </dt>
                        <dd>Open Settings</dd>
                      </div>
                    </dl>
                  </div>
                </div>
              )}

              {activeTab === "latex" && (
                <div
                  id="settings-panel-latex"
                  role="tabpanel"
                  aria-labelledby="settings-tab-latex"
                  tabIndex={0}
                  className="settings-section"
                >
                  <div className="settings-section-head">
                    <h3>LaTeX &amp; Packages</h3>
                    <p className="muted">
                      Inspect your detected LaTeX compiler, re-run detection after installing, or manage installed packages.
                    </p>
                  </div>

                  <dl className="settings-diagnostics-grid" data-testid="latex-status-details">
                    <div>
                      <dt>Status</dt>
                      <dd>{localTexStatus?.installed ? "Installed" : "Not detected"}</dd>
                    </div>
                    <div>
                      <dt>Distribution</dt>
                      <dd>{distroLabel}</dd>
                    </div>
                    <div>
                      <dt>Binary path</dt>
                      <dd>
                        <code>{localTexStatus?.binary_path || "Not detected"}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>Version</dt>
                      <dd>{localTexStatus?.version_text || "Unavailable"}</dd>
                    </div>
                    <div>
                      <dt>XeLaTeX</dt>
                      <dd>{localTexStatus?.xelatex_available ? "Available" : "Not available"}</dd>
                    </div>
                  </dl>

                  {localTexStatus?.probe_error && (
                    <div className="setup-error" role="alert" data-testid="latex-probe-error">
                      <p>
                        <strong>LaTeX binary issue:</strong> {localTexStatus.probe_error}
                      </p>
                      <p className="muted">
                        Open MiKTeX Console → Updates or run <code>initexmf --dump</code>, then click Re-detect LaTeX.
                      </p>
                    </div>
                  )}

                  {latexMessage && (
                    <p className="update-status" role="status">
                      {latexMessage}
                    </p>
                  )}

                  <div className="setup-actions">
                    <button
                      type="button"
                      className="btn"
                      onClick={handleRedetectLatex}
                      disabled={redetecting}
                    >
                      {redetecting ? "Detecting…" : "Re-detect LaTeX"}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => onOpenSetup?.()}
                    >
                      Open / Resume Setup Guide
                    </button>
                    <button type="button" className="btn" onClick={() => setShowPackages(true)}>
                      Manage LaTeX packages…
                    </button>
                  </div>
                </div>
              )}

              {activeTab === "ai" && (
                <div
                  id="settings-panel-ai"
                  role="tabpanel"
                  aria-labelledby="settings-tab-ai"
                  tabIndex={0}
                >
                  <AiSettings />
                </div>
              )}

              {activeTab === "updates" && (
                <div
                  id="settings-panel-updates"
                  role="tabpanel"
                  aria-labelledby="settings-tab-updates"
                  tabIndex={0}
                  className="settings-section"
                >
                  <div className="settings-section-head">
                    <h3>Updates &amp; Diagnostics</h3>
                    <p className="muted">
                      You&apos;re on Vitae {version}, {channel === "beta" ? "beta" : "stable"} channel.
                    </p>
                  </div>

                  <fieldset className="choice-group">
                    <legend>Release channel</legend>
                    <label className={`choice ${channel === "stable" ? "selected" : ""}`}>
                      <input
                        type="radio"
                        name="update-channel"
                        value="stable"
                        checked={channel === "stable"}
                        onChange={() => handleChannelSelect("stable")}
                      />
                      <span className="choice-text">
                        <span className="choice-title">Stable (recommended)</span>
                        <span className="choice-desc">Tested releases only.</span>
                      </span>
                    </label>
                    <label className={`choice ${channel === "beta" ? "selected" : ""}`}>
                      <input
                        type="radio"
                        name="update-channel"
                        value="beta"
                        checked={channel === "beta"}
                        onChange={() => handleChannelSelect("beta")}
                      />
                      <span className="choice-text">
                        <span className="choice-title">Beta</span>
                        <span className="choice-desc">
                          New builds as soon as they&apos;re made. Expect rough edges.
                        </span>
                      </span>
                    </label>
                  </fieldset>

                  <label className="settings-row">
                    <span className="settings-row-text">
                      <span className="settings-row-title">Check for updates when Vitae starts</span>
                      <span className="muted">
                        You&apos;ll see a note at the top of the window when there&apos;s a new version.
                      </span>
                    </span>
                    <span className="switch">
                      <input
                        type="checkbox"
                        role="switch"
                        aria-checked={autoCheck}
                        checked={autoCheck}
                        onChange={(e) => handleAutoCheckToggle(e.target.checked)}
                      />
                      <span className="switch-track" aria-hidden="true" />
                    </span>
                  </label>

                  <div className="update-check">
                    <button
                      type="button"
                      className="btn"
                      onClick={checkForUpdates}
                      disabled={checking || installing}
                    >
                      {checking ? "Checking…" : "Check for updates"}
                    </button>
                    {availableUpdate && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={installUpdate}
                        disabled={installing}
                      >
                        {installing
                          ? "Installing…"
                          : availableUpdate.download_url
                            ? `Download ${availableUpdate.version}`
                            : `Install ${availableUpdate.version}`}
                      </button>
                    )}
                    {statusMessage && (
                      <p className="update-status" role="status">
                        {statusMessage}
                      </p>
                    )}
                  </div>

                  <div className="settings-diagnostics-box">
                    <div className="settings-diagnostics-head">
                      <h4>Diagnostics</h4>
                      <button type="button" className="btn btn-small" onClick={copyDiagnostics}>
                        {diagnosticsCopied ? (
                          <>
                            <IconCheck size={12} />
                            Copied
                          </>
                        ) : (
                          "Copy diagnostics"
                        )}
                      </button>
                    </div>
                    <dl className="settings-diagnostics-grid">
                      <div>
                        <dt>Version</dt>
                        <dd>{version}</dd>
                      </div>
                      <div>
                        <dt>App data path</dt>
                        <dd>
                          <code>{appDataDir ?? "Unavailable"}</code>
                        </dd>
                      </div>
                    </dl>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="dialog-foot">
            <button type="button" onClick={onClose} className="btn btn-primary">
              Done
            </button>
          </div>
        </div>
      </div>
      {showPackages && <PackageManager onClose={() => setShowPackages(false)} />}
    </>
  );
}

export default SettingsModal;
