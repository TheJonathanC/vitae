import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import SettingsModal from "../SettingsModal";
import { invoke } from "@tauri-apps/api/tauri";
import { TexStatus } from "../../types";

vi.mock("@tauri-apps/api/tauri", () => ({
  invoke: vi.fn(),
}));

// Keep AiSettings isolated while verifying it mounts inside the AI Assistant tabpanel.
vi.mock("../AiSettings", () => ({
  default: () => <div data-testid="ai-settings-panel">AI Settings Mock</div>,
}));

vi.mock("@tauri-apps/api/process", () => ({
  relaunch: vi.fn(),
}));

vi.mock("@tauri-apps/api/shell", () => ({
  open: vi.fn(),
}));

const sampleTexStatus: TexStatus = {
  installed: true,
  kind: "miktex",
  platform: "windows",
  linux_command: null,
  binary_path: "C:\\MiKTeX\\miktex\\bin\\x64\\pdflatex.exe",
  version_text: "MiKTeX-pdfTeX 4.18",
  xelatex_available: true,
  probe_error: null,
};

describe("SettingsModal component", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });
    (invoke as any).mockImplementation((cmd: string) => {
      if (cmd === "get_app_data_dir") {
        return Promise.resolve("C:\\Users\\Test\\AppData\\Roaming\\com.vitae.app");
      }
      if (cmd === "get_tex_status") {
        return Promise.resolve(sampleTexStatus);
      }
      return Promise.resolve();
    });
  });

  it("renders ARIA tablist, tabs, and tabpanels with keyboard navigation", () => {
    render(
      <SettingsModal
        onClose={vi.fn()}
        currentChannel="stable"
        onChannelChange={vi.fn()}
      />
    );

    const tablist = screen.getByRole("tablist", { name: "Settings sections" });
    expect(tablist).toBeInTheDocument();

    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(4);
    expect(tabs.map((t) => t.textContent)).toEqual([
      "PDF Engine & Editor",
      "LaTeX & Packages",
      "AI Assistant",
      "Updates & Diagnostics",
    ]);

    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "PDF Engine & Editor" })).toBeInTheDocument();

    // ArrowDown moves to LaTeX & Packages
    fireEvent.keyDown(tabs[0], { key: "ArrowDown" });
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(tabs[1]);
    expect(screen.getByRole("tabpanel", { name: "LaTeX & Packages" })).toBeInTheDocument();

    // End moves to Updates & Diagnostics
    fireEvent.keyDown(tabs[1], { key: "End" });
    expect(tabs[3]).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(tabs[3]);
    expect(screen.getByRole("tabpanel", { name: "Updates & Diagnostics" })).toBeInTheDocument();

    // ArrowLeft moves to AI Assistant
    fireEvent.keyDown(tabs[3], { key: "ArrowLeft" });
    expect(tabs[2]).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("ai-settings-panel")).toBeInTheDocument();

    // Home returns to PDF Engine & Editor
    fireEvent.keyDown(tabs[2], { key: "Home" });
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
  });

  it("renders PDF Engine & Editor tab controls and keyboard shortcuts", () => {
    const onEnginePreferenceChange = vi.fn();
    const onAutoCompileChange = vi.fn();

    render(
      <SettingsModal
        onClose={vi.fn()}
        currentChannel="stable"
        onChannelChange={vi.fn()}
        enginePreference="auto"
        onEnginePreferenceChange={onEnginePreferenceChange}
        autoCompile={true}
        onAutoCompileChange={onAutoCompileChange}
      />
    );

    expect(screen.getByText("Auto (recommended)")).toBeInTheDocument();
    expect(screen.getByText("Built-in PDF (No LaTeX)")).toBeInTheDocument();
    expect(screen.getByText("LaTeX (pdflatex/xelatex)")).toBeInTheDocument();
    expect(screen.getByText("Ctrl+S")).toBeInTheDocument();
    expect(screen.getByText("Ctrl+E")).toBeInTheDocument();
    expect(screen.getByText("Ctrl+,")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Built-in PDF (No LaTeX)"));
    expect(onEnginePreferenceChange).toHaveBeenCalledWith("builtin");

    const switchEl = screen.getByRole("switch");
    expect(switchEl).toBeChecked();
    fireEvent.click(switchEl);
    expect(onAutoCompileChange).toHaveBeenCalledWith(false);
  });

  it("renders LaTeX & Packages tab with binary info, probe_error, re-detect, setup link, and PackageManager", async () => {
    const onRedetectLatex = vi.fn().mockResolvedValue(sampleTexStatus);
    const onOpenSetup = vi.fn();
    const onClose = vi.fn();

    (invoke as any).mockImplementation((cmd: string) => {
      if (cmd === "get_tex_overview") {
        return Promise.resolve({
          kind: "texlive",
          total_bytes: 250_000_000,
          packages: [{ name: "titlesec", size_bytes: 1000, core: false }],
        });
      }
      return Promise.resolve();
    });

    render(
      <SettingsModal
        onClose={onClose}
        currentChannel="stable"
        onChannelChange={vi.fn()}
        initialTab="latex"
        texStatus={{
          ...sampleTexStatus,
          installed: false,
          probe_error: "initexmf failed to initialize format",
        }}
        onRedetectLatex={onRedetectLatex}
        onOpenSetup={onOpenSetup}
      />
    );

    expect(screen.getByText("C:\\MiKTeX\\miktex\\bin\\x64\\pdflatex.exe")).toBeInTheDocument();
    expect(screen.getByText("MiKTeX")).toBeInTheDocument();
    expect(screen.getByText("MiKTeX-pdfTeX 4.18")).toBeInTheDocument();
    expect(screen.getByText("Available")).toBeInTheDocument();
    expect(screen.getByTestId("latex-probe-error")).toHaveTextContent(
      "initexmf failed to initialize format"
    );

    fireEvent.click(screen.getByRole("button", { name: "Re-detect LaTeX" }));
    await waitFor(() => expect(onRedetectLatex).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Open / Resume Setup Guide" }));
    expect(onOpenSetup).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText("Manage LaTeX packages…"));
    expect(await screen.findByRole("dialog", { name: "LaTeX packages" })).toBeInTheDocument();
    expect(await screen.findByText("titlesec")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: /settings/i })).toBeInTheDocument();
  });

  it("mounts AiSettings inside the AI Assistant tabpanel", () => {
    render(
      <SettingsModal
        onClose={vi.fn()}
        currentChannel="stable"
        onChannelChange={vi.fn()}
        initialTab="ai"
      />
    );

    const panel = screen.getByRole("tabpanel", { name: "AI Assistant" });
    expect(panel).toContainElement(screen.getByTestId("ai-settings-panel"));
  });

  it("renders Updates & Diagnostics tab with channel selection, app data dir, and copy diagnostics", async () => {
    const handleChannelChange = vi.fn();
    render(
      <SettingsModal
        onClose={vi.fn()}
        currentChannel="beta"
        onChannelChange={handleChannelChange}
        initialTab="updates"
        texStatus={sampleTexStatus}
      />
    );

    expect(screen.getByText("Release channel")).toBeInTheDocument();
    expect(screen.getByText("Beta")).toBeInTheDocument();
    expect(screen.getByText("Stable (recommended)")).toBeInTheDocument();
    const betaRadio = screen.getByDisplayValue("beta") as HTMLInputElement;
    expect(betaRadio.checked).toBe(true);

    expect(
      await screen.findByText("C:\\Users\\Test\\AppData\\Roaming\\com.vitae.app")
    ).toBeInTheDocument();

    const updateSwitch = screen.getByRole("switch", {
      name: /Check for updates when Vitae starts/i,
    });
    expect(updateSwitch).toHaveAttribute("aria-checked", "true");
    fireEvent.click(updateSwitch);
    expect(updateSwitch).toHaveAttribute("aria-checked", "false");
    expect(localStorage.getItem("vitae_auto_update")).toBe("false");

    fireEvent.click(screen.getByText("Stable (recommended)"));
    expect(handleChannelChange).toHaveBeenCalledWith("stable");
    expect(localStorage.getItem("vitae_channel")).toBe("stable");

    fireEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));
    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        expect.stringContaining("C:\\Users\\Test\\AppData\\Roaming\\com.vitae.app")
      );
      expect(screen.getByText("Copied")).toBeInTheDocument();
    });
  });

  it("triggers manual update check and shows status", async () => {
    (invoke as any).mockImplementation((cmd: string) => {
      if (cmd === "check_update_custom") {
        return Promise.resolve({
          should_update: true,
          version: "1.1.0-beta.2",
          date: "2026-09-22T00:00:00Z",
          body: "Fixed compiler issues",
        });
      }
      if (cmd === "get_app_data_dir") return Promise.resolve("C:\\AppData");
      return Promise.resolve();
    });

    render(
      <SettingsModal
        onClose={vi.fn()}
        currentChannel="beta"
        onChannelChange={vi.fn()}
        initialTab="updates"
      />
    );

    fireEvent.click(screen.getByText("Check for updates"));

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("check_update_custom", {
        channel: "beta",
      });
      expect(screen.getByText(/Version 1.1.0-beta.2 is available\./i)).toBeInTheDocument();
      expect(screen.getByText("Install 1.1.0-beta.2")).toBeInTheDocument();
    });
  });

  it("falls back to GitHub Releases when updater JSON is missing and shows available update", async () => {
    (invoke as any).mockImplementation((cmd: string) => {
      if (cmd === "check_update_custom") {
        return Promise.reject("Could not fetch a valid release JSON from the remote.");
      }
      if (cmd === "get_app_data_dir") return Promise.resolve("C:\\AppData");
      return Promise.resolve();
    });

    const mockReleases = [
      {
        tag_name: "v99.0.0-beta.1",
        published_at: "2026-09-23T00:00:00Z",
        body: "New features",
        prerelease: true,
        assets: [
          {
            name: "Vitae_99.0.0-beta.1_x64-setup.exe",
            browser_download_url:
              "https://github.com/TheJonathanC/vitae/releases/download/v99.0.0-beta.1/Vitae_99.0.0-beta.1_x64-setup.exe",
          },
        ],
      },
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => mockReleases,
      })
    );

    render(
      <SettingsModal
        onClose={vi.fn()}
        currentChannel="beta"
        onChannelChange={vi.fn()}
        initialTab="updates"
      />
    );

    fireEvent.click(screen.getByText("Check for updates"));

    await waitFor(() => {
      expect(
        screen.getByText(/Version v99.0.0-beta.1 is available to download/i)
      ).toBeInTheDocument();
      expect(screen.getByText("Download v99.0.0-beta.1")).toBeInTheDocument();
    });

    vi.unstubAllGlobals();
  });

  it("ignores non-version tags and releases older than the installed version", async () => {
    (invoke as any).mockImplementation((cmd: string) => {
      if (cmd === "check_update_custom") {
        return Promise.reject("Could not fetch a valid release JSON from the remote.");
      }
      if (cmd === "get_app_data_dir") return Promise.resolve("C:\\AppData");
      return Promise.resolve();
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => [
          { tag_name: "latest-beta", prerelease: true, assets: [] },
          { tag_name: "v1.1.0-beta.99", prerelease: true, assets: [] },
          { tag_name: "v1.1.2", prerelease: false, assets: [] },
        ],
      })
    );

    render(
      <SettingsModal
        onClose={vi.fn()}
        currentChannel="beta"
        onChannelChange={vi.fn()}
        initialTab="updates"
      />
    );
    fireEvent.click(screen.getByText("Check for updates"));

    await waitFor(() => {
      expect(screen.getByText(/You have the latest version \(v1.1.2\)/)).toBeInTheDocument();
    });
    expect(screen.queryByText(/Download/)).not.toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it("shows friendly message when updater manifest is missing and GitHub API fails", async () => {
    (invoke as any).mockImplementation((cmd: string) => {
      if (cmd === "check_update_custom") {
        return Promise.reject("Could not fetch a valid release JSON from the remote.");
      }
      if (cmd === "get_app_data_dir") return Promise.resolve("C:\\AppData");
      return Promise.resolve();
    });

    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new Error("Network offline")));

    render(
      <SettingsModal
        onClose={vi.fn()}
        currentChannel="beta"
        onChannelChange={vi.fn()}
        initialTab="updates"
      />
    );

    fireEvent.click(screen.getByText("Check for updates"));

    await waitFor(() => {
      expect(
        screen.getByText(
          /Updates for this channel aren't published yet. You can check https:\/\/github.com\/TheJonathanC\/vitae\/releases instead./i
        )
      ).toBeInTheDocument();
    });

    vi.unstubAllGlobals();
  });

  it("closes on Escape, Done, and X", () => {
    const handleClose = vi.fn();
    render(
      <SettingsModal
        onClose={handleClose}
        currentChannel="beta"
        onChannelChange={vi.fn()}
      />
    );

    fireEvent.keyDown(document, { key: "Escape" });
    expect(handleClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText("Done"));
    expect(handleClose).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: /close/i }));
    expect(handleClose).toHaveBeenCalledTimes(3);
  });
});
