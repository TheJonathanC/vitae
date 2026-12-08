import { describe, it, expect, beforeEach } from "vitest";
import {
  SETUP_STATE_KEY,
  SetupState,
  canResumeSetup,
  loadSetupState,
  markSetupInterrupted,
  parseSetupDiagnostics,
  resetSetupState,
  saveSetupState,
} from "../setupState";
import { SetupDiagnostics } from "../../types";

const sampleDiagnostics: SetupDiagnostics = {
  phase: "download",
  exit_code: 1,
  command: "miktexsetup_standalone.exe download",
  raw_output: "TLS handshake failed",
  probable_cause: "The MiKTeX mirror could not be reached over HTTPS.",
  solutions: [
    "Check your internet connection or VPN.",
    "Use the manual MiKTeX installer from miktex.org/download.",
  ],
  can_retry_auto: true,
};

describe("setupState", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("returns default state when storage is empty", () => {
    expect(loadSetupState()).toEqual({
      status: "not_started",
      step: 0,
      lastDiagnostics: null,
      enginePreference: "auto",
    });
  });

  it("saves and loads SetupState round-trip", () => {
    const state: SetupState = {
      status: "completed",
      step: 2,
      windowsMethod: "auto",
      lastDiagnostics: null,
      enginePreference: "latex",
    };

    saveSetupState(state);
    expect(JSON.parse(localStorage.getItem(SETUP_STATE_KEY)!)).toEqual(state);
    expect(loadSetupState()).toEqual(state);
  });

  it("falls back cleanly when stored JSON is corrupt", () => {
    localStorage.setItem(SETUP_STATE_KEY, "{not valid json");
    expect(loadSetupState()).toEqual({
      status: "not_started",
      step: 0,
      lastDiagnostics: null,
      enginePreference: "auto",
    });
  });

  it("marks setup interrupted with step and optional diagnostics", () => {
    saveSetupState({
      status: "not_started",
      step: 0,
      enginePreference: "latex",
      lastDiagnostics: null,
    });

    const interrupted = markSetupInterrupted(1, sampleDiagnostics);
    expect(interrupted).toEqual({
      status: "in_progress",
      step: 1,
      lastDiagnostics: sampleDiagnostics,
      enginePreference: "latex",
    });
    expect(loadSetupState()).toEqual(interrupted);

    const updated = markSetupInterrupted(2);
    expect(updated.step).toBe(2);
    expect(updated.lastDiagnostics).toEqual(sampleDiagnostics);
  });

  it("evaluates canResumeSetup accurately", () => {
    expect(
      canResumeSetup({
        status: "not_started",
        step: 1,
        enginePreference: "auto",
      })
    ).toBe(false);

    expect(
      canResumeSetup({
        status: "in_progress",
        step: 0,
        lastDiagnostics: null,
        enginePreference: "auto",
      })
    ).toBe(false);

    expect(
      canResumeSetup({
        status: "in_progress",
        step: 1,
        lastDiagnostics: null,
        enginePreference: "auto",
      })
    ).toBe(true);

    expect(
      canResumeSetup({
        status: "in_progress",
        step: 0,
        lastDiagnostics: sampleDiagnostics,
        enginePreference: "auto",
      })
    ).toBe(true);

    expect(
      canResumeSetup({
        status: "deferred",
        step: 1,
        lastDiagnostics: sampleDiagnostics,
        enginePreference: "auto",
      })
    ).toBe(false);
  });

  it("resets setup state and clears legacy keys", () => {
    saveSetupState({
      status: "in_progress",
      step: 1,
      windowsMethod: "manual",
      lastDiagnostics: sampleDiagnostics,
      enginePreference: "latex",
    });
    localStorage.setItem("vitae_setup_complete", "true");
    localStorage.setItem("vitae_engine_preference", "builtin");

    const reset = resetSetupState();
    expect(reset).toEqual({
      status: "not_started",
      step: 0,
      lastDiagnostics: null,
      enginePreference: "auto",
    });
    expect(localStorage.getItem(SETUP_STATE_KEY)).toBeNull();
    expect(localStorage.getItem("vitae_setup_complete")).toBeNull();
    expect(localStorage.getItem("vitae_engine_preference")).toBeNull();
    expect(loadSetupState()).toEqual(reset);
  });

  it("migrates legacy vitae_setup_complete and vitae_engine_preference", () => {
    localStorage.setItem("vitae_setup_complete", "true");
    expect(loadSetupState()).toEqual({
      status: "deferred",
      step: 0,
      lastDiagnostics: null,
      enginePreference: "auto",
    });

    localStorage.setItem("vitae_engine_preference", "latex");
    expect(loadSetupState()).toEqual({
      status: "deferred",
      step: 0,
      lastDiagnostics: null,
      enginePreference: "latex",
    });

    localStorage.setItem("vitae_engine_preference", "builtin");
    expect(loadSetupState()).toEqual({
      status: "builtin_only",
      step: 0,
      windowsMethod: "builtin",
      lastDiagnostics: null,
      enginePreference: "builtin",
    });

    localStorage.removeItem("vitae_setup_complete");
    expect(loadSetupState()).toEqual({
      status: "builtin_only",
      step: 0,
      windowsMethod: "builtin",
      lastDiagnostics: null,
      enginePreference: "builtin",
    });
  });

  it("prefers vitae_setup_state over legacy keys when present", () => {
    localStorage.setItem("vitae_setup_complete", "true");
    localStorage.setItem("vitae_engine_preference", "builtin");
    saveSetupState({
      status: "completed",
      step: 2,
      windowsMethod: "manual",
      lastDiagnostics: null,
      enginePreference: "auto",
    });

    expect(loadSetupState()).toEqual({
      status: "completed",
      step: 2,
      windowsMethod: "manual",
      lastDiagnostics: null,
      enginePreference: "auto",
    });
  });

  it("parses SetupDiagnostics JSON strings and falls back cleanly on plain errors", () => {
    const fromJson = parseSetupDiagnostics(JSON.stringify(sampleDiagnostics));
    expect(fromJson).toEqual(sampleDiagnostics);

    const fromWrapped = parseSetupDiagnostics(
      `Command failed: ${JSON.stringify(sampleDiagnostics)}`
    );
    expect(fromWrapped).toEqual(sampleDiagnostics);

    const fromObject = parseSetupDiagnostics(sampleDiagnostics);
    expect(fromObject).toEqual(sampleDiagnostics);

    const fromPlain = parseSetupDiagnostics("The MiKTeX packages couldn't be downloaded.");
    expect(fromPlain.probable_cause).toBe("The MiKTeX packages couldn't be downloaded.");
    expect(fromPlain.raw_output).toBe("The MiKTeX packages couldn't be downloaded.");
    expect(fromPlain.solutions.length).toBeGreaterThan(0);
    expect(fromPlain.can_retry_auto).toBe(true);

    const fromError = parseSetupDiagnostics(new Error("Access is denied."));
    expect(fromError.probable_cause).toBe("Access is denied.");
  });
});
