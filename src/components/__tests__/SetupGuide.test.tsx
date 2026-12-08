import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import SetupGuide from "../SetupGuide";
import { invoke } from "@tauri-apps/api/tauri";
import { listen } from "@tauri-apps/api/event";
import { SetupDiagnostics, TexStatus } from "../../types";
import { SetupState, loadSetupState } from "../../utils/setupState";

vi.mock("@tauri-apps/api/tauri", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/shell", () => ({ open: vi.fn() }));

const missing = (
  platform: TexStatus["platform"],
  linux_command: TexStatus["linux_command"] = null,
  extra: Partial<TexStatus> = {}
): TexStatus => ({
  installed: false,
  kind: null,
  platform,
  linux_command,
  ...extra,
});

const present: TexStatus = {
  installed: true,
  kind: "miktex",
  platform: "windows",
  linux_command: null,
  binary_path: "C:\\Users\\Test\\AppData\\Local\\Programs\\MiKTeX\\miktex\\bin\\x64\\pdflatex.exe",
  version_text: "MiKTeX-pdfTeX 4.18",
  xelatex_available: true,
};

/** Routes invoke() by command name; later calls to get_tex_status walk through `statuses`. */
function mockBackend(statuses: TexStatus[], extra: Record<string, () => unknown> = {}) {
  let call = 0;
  (invoke as any).mockImplementation((cmd: string) => {
    if (cmd === "get_tex_status") return Promise.resolve(statuses[Math.min(call++, statuses.length - 1)]);
    if (extra[cmd]) return Promise.resolve(extra[cmd]());
    return Promise.reject(new Error(`unexpected command ${cmd}`));
  });
}

async function goToInstallStep() {
  fireEvent.click(screen.getByText("Next"));
  await screen.findByText("Install LaTeX");
}

describe("SetupGuide component", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    (listen as any).mockResolvedValue(() => {});
  });

  it("shows reassuring beginner-friendly Step 1 copy and can be dismissed as deferred", async () => {
    mockBackend([missing("windows")]);
    const onClose = vi.fn();
    render(<SetupGuide onClose={onClose} />);
    expect(screen.getByText("Vitae needs LaTeX")).toBeInTheDocument();
    expect(screen.getByText("Step 1 of 3")).toBeInTheDocument();
    expect(screen.getByText(/processed locally/i)).toBeInTheDocument();
    expect(screen.getByText(/Windows Defender SmartScreen prompt/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Use Built-in PDF instead/i })).toBeInTheDocument();

    fireEvent.click(screen.getByText("Not now"));
    expect(onClose).toHaveBeenCalledWith("deferred");
    expect(loadSetupState().status).toBe("deferred");
  });

  it("marks setup deferred when closed on Step 1 via Escape or X", async () => {
    mockBackend([missing("windows")]);
    const onClose = vi.fn();
    const { unmount } = render(<SetupGuide onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledWith("deferred");
    expect(loadSetupState().status).toBe("deferred");
    unmount();

    const onCloseEsc = vi.fn();
    render(<SetupGuide onClose={onCloseEsc} />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCloseEsc).toHaveBeenCalledWith("deferred");
  });

  it("keeps Next disabled on the install step until LaTeX is detected", async () => {
    mockBackend([missing("windows")]);
    render(<SetupGuide onClose={vi.fn()} />);
    await goToInstallStep();
    expect(screen.getByText("Next")).toBeDisabled();
    fireEvent.click(screen.getByText("Back"));
    expect(screen.getByText("Vitae needs LaTeX")).toBeInTheDocument();
  });

  it("marks setup in_progress when closed mid-Step 2 via X or Escape", async () => {
    mockBackend([missing("windows")]);
    const onClose = vi.fn();
    render(<SetupGuide onClose={onClose} />);
    await goToInstallStep();

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledWith("in_progress");
    expect(loadSetupState()).toMatchObject({
      status: "in_progress",
      step: 1,
    });
  });

  it("marks setup deferred when Finish later is clicked on Step 2", async () => {
    mockBackend([missing("windows")]);
    const onClose = vi.fn();
    render(<SetupGuide onClose={onClose} />);
    await goToInstallStep();

    fireEvent.click(screen.getByRole("button", { name: "Finish later" }));
    expect(onClose).toHaveBeenCalledWith("deferred");
    expect(loadSetupState().status).toBe("deferred");
  });

  it("switches to builtin_only when skipping LaTeX on Step 2", async () => {
    mockBackend([missing("windows")]);
    const onClose = vi.fn();
    const onSwitchToBuiltin = vi.fn();
    render(<SetupGuide onClose={onClose} onSwitchToBuiltin={onSwitchToBuiltin} />);
    await goToInstallStep();

    fireEvent.click(screen.getByRole("button", { name: /Skip LaTeX & use Built-in PDF/i }));
    expect(onSwitchToBuiltin).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith("builtin");
    expect(loadSetupState()).toMatchObject({
      status: "builtin_only",
      windowsMethod: "builtin",
      enginePreference: "builtin",
    });
  });

  it("installs MiKTeX with one click on Windows, shows progress and completes", async () => {
    let finishInstall: () => void = () => {};
    let progressHandler: (e: { payload: { phase: string; message: string } }) => void = () => {};
    (listen as any).mockImplementation((_event: string, handler: typeof progressHandler) => {
      progressHandler = handler;
      return Promise.resolve(() => {});
    });
    mockBackend([missing("windows"), present], {
      install_miktex: () => new Promise<void>((resolve) => (finishInstall = resolve)),
    });
    const onClose = vi.fn();
    render(<SetupGuide onClose={onClose} />);
    await goToInstallStep();

    fireEvent.click(screen.getByText("Install MiKTeX"));
    expect(await screen.findByRole("status")).toHaveTextContent("Starting");
    await waitFor(() => expect(listen).toHaveBeenCalled());
    progressHandler({ payload: { phase: "download", message: "Downloading MiKTeX packages." } });
    expect(await screen.findByText("Downloading MiKTeX packages.")).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith("install_miktex", { packageSet: "basic" });

    finishInstall();
    expect(await screen.findByText("You're all set")).toBeInTheDocument();
    expect(screen.getByText(/no need to restart/i)).toBeInTheDocument();
    fireEvent.click(screen.getByText("Done"));
    expect(onClose).toHaveBeenCalledWith("completed");
    expect(loadSetupState().status).toBe("completed");
  });

  it("uses the essential package set when the smaller install is chosen", async () => {
    mockBackend([missing("windows"), present], { install_miktex: () => undefined });
    render(<SetupGuide onClose={vi.fn()} />);
    await goToInstallStep();
    fireEvent.click(screen.getByLabelText(/smaller install/i));
    fireEvent.click(screen.getByText("Install MiKTeX"));
    await screen.findByText("You're all set");
    expect(invoke).toHaveBeenCalledWith("install_miktex", { packageSet: "essential" });
  });

  it("stays on Step 2 and surfaces probe_error when install_miktex resolves but LaTeX is still not usable", async () => {
    mockBackend(
      [
        missing("windows"),
        missing("windows", null, {
          binary_path: "C:\\MiKTeX\\pdflatex.exe",
          probe_error: "initexmf --dump required",
        }),
      ],
      { install_miktex: () => undefined }
    );
    render(<SetupGuide onClose={vi.fn()} />);
    await goToInstallStep();
    fireEvent.click(screen.getByText("Install MiKTeX"));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("initexmf --dump required");
    expect(screen.queryByText("You're all set")).not.toBeInTheDocument();
    expect(screen.getByText("Install LaTeX")).toBeInTheDocument();
    expect(screen.getByText("C:\\MiKTeX\\pdflatex.exe")).toBeInTheDocument();
  });

  it("parses SetupDiagnostics on failed install and auto-expands manual MiKTeX instructions", async () => {
    const diag: SetupDiagnostics = {
      phase: "download",
      exit_code: 1,
      command: "miktexsetup_standalone.exe download",
      raw_output: "TLS handshake timeout",
      probable_cause: "The MiKTeX mirror could not be reached.",
      solutions: ["Check your internet connection.", "Use the manual MiKTeX installer."],
      can_retry_auto: true,
    };
    (invoke as any).mockImplementation((cmd: string) =>
      cmd === "get_tex_status" ? Promise.resolve(missing("windows")) : Promise.reject(JSON.stringify(diag))
    );
    render(<SetupGuide onClose={vi.fn()} />);
    await goToInstallStep();
    fireEvent.click(screen.getByText("Install MiKTeX"));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The MiKTeX mirror could not be reached.");
    expect(alert).toHaveTextContent("Check your internet connection.");
    expect(screen.getByText("TLS handshake timeout")).toBeInTheDocument();
    expect(screen.getByText("miktex.org/download")).toBeInTheDocument();
    expect(screen.getByText(/Install missing packages on-the-fly/i)).toBeInTheDocument();

    const manualDetails = screen
      .getByText(/Option 2: Manual MiKTeX install/i)
      .closest("details") as HTMLDetailsElement;
    expect(manualDetails.open).toBe(true);
    expect(screen.getByText("Try again")).toBeEnabled();
  });

  it("clears stale installError and shows probe_error with binary_path in checkAgain()", async () => {
    let statusCalls = 0;
    (invoke as any).mockImplementation((cmd: string) => {
      if (cmd === "install_miktex") {
        return Promise.reject("The MiKTeX packages couldn't be downloaded.");
      }
      if (cmd === "get_tex_status") {
        statusCalls += 1;
        if (statusCalls === 1) return Promise.resolve(missing("windows"));
        return Promise.resolve(
          missing("windows", null, {
            binary_path: "C:\\MiKTeX\\pdflatex.exe",
            probe_error: "pdflatex.exe exited with status 1; run initexmf --dump",
          })
        );
      }
      return Promise.resolve();
    });

    render(<SetupGuide onClose={vi.fn()} />);
    await goToInstallStep();
    fireEvent.click(screen.getByText("Install MiKTeX"));
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn't be downloaded");

    fireEvent.click(screen.getByText("Check again"));
    await waitFor(() => {
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
    expect(screen.getByText(/pdflatex\.exe exited with status 1/i)).toBeInTheDocument();
    expect(screen.getByText("C:\\MiKTeX\\pdflatex.exe")).toBeInTheDocument();
  });

  it("shows resumable banner for in_progress initialState and supports Continue / Start over / Built-in", async () => {
    mockBackend([missing("windows")]);
    const initialState: SetupState = {
      status: "in_progress",
      step: 1,
      windowsMethod: "auto",
      lastDiagnostics: {
        phase: "download",
        exit_code: 1,
        command: "miktexsetup_standalone.exe",
        raw_output: "Network error",
        probable_cause: "Previous download timed out.",
        solutions: ["Try again or install manually."],
        can_retry_auto: true,
      },
      enginePreference: "auto",
    };

    const onClose = vi.fn();
    render(<SetupGuide onClose={onClose} initialState={initialState} />);

    expect(screen.getByRole("region", { name: "Resume setup" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue from Step 2" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start over" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Finish later" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use Built-in PDF instead" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Previous download timed out.");

    fireEvent.click(screen.getByRole("button", { name: "Continue from Step 2" }));
    expect(screen.queryByRole("region", { name: "Resume setup" })).not.toBeInTheDocument();
    expect(screen.getByText("Install LaTeX")).toBeInTheDocument();
  });

  it("resets setup state and returns to Step 1 when Start over is clicked in resume banner", async () => {
    mockBackend([missing("windows")]);
    const initialState: SetupState = {
      status: "in_progress",
      step: 1,
      lastDiagnostics: null,
      enginePreference: "auto",
    };

    render(<SetupGuide onClose={vi.fn()} initialState={initialState} />);
    expect(screen.getByText("Install LaTeX")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    expect(screen.getByText("Vitae needs LaTeX")).toBeInTheDocument();
    expect(loadSetupState()).toMatchObject({
      status: "not_started",
      step: 0,
      lastDiagnostics: null,
    });
  });

  it("shows the detected distro's command on Linux and moves on after Check again", async () => {
    mockBackend([
      missing("linux", { manager: "apt", command: "sudo apt-get install texlive-latex-base" }),
      missing("linux"),
      { installed: true, kind: "texlive", platform: "linux", linux_command: null },
    ]);
    render(<SetupGuide onClose={vi.fn()} />);
    await screen.findByText(/Next/);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("get_tex_status"));
    await goToInstallStep();
    expect(await screen.findByText("sudo apt-get install texlive-latex-base")).toBeInTheDocument();
    expect(screen.getByText(/detected: apt/)).toBeInTheDocument();

    fireEvent.click(screen.getByText("Check again"));
    expect(await screen.findByText(/still isn't detected/i)).toBeInTheDocument();

    fireEvent.click(screen.getByText("Check again"));
    expect(await screen.findByText("You're all set")).toBeInTheDocument();
  });

  it("offers BasicTeX and MacTeX on macOS", async () => {
    mockBackend([missing("macos")]);
    render(<SetupGuide onClose={vi.fn()} />);
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    await goToInstallStep();
    expect(await screen.findByText("Download BasicTeX")).toBeInTheDocument();
    expect(screen.getByText("Download MacTeX")).toBeInTheDocument();
    expect(screen.getByText("brew install --cask basictex")).toBeInTheDocument();
  });

  it("ignores Escape while an install is running", async () => {
    (invoke as any).mockImplementation((cmd: string) =>
      cmd === "get_tex_status" ? Promise.resolve(missing("windows")) : new Promise(() => {})
    );
    const onClose = vi.fn();
    render(<SetupGuide onClose={onClose} />);
    await goToInstallStep();
    fireEvent.click(screen.getByText("Install MiKTeX"));
    await screen.findByRole("status");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });
});
