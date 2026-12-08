import { EnginePreference, SetupDiagnostics } from "../types";

export const SETUP_STATE_KEY = "vitae_setup_state";
const LEGACY_SETUP_COMPLETE_KEY = "vitae_setup_complete";
const LEGACY_ENGINE_PREF_KEY = "vitae_engine_preference";

export type SetupStatus =
  | "not_started"
  | "in_progress"
  | "completed"
  | "deferred"
  | "builtin_only";

export type SetupStep = 0 | 1 | 2;

export type WindowsSetupMethod = "manual" | "auto" | "builtin";

export interface SetupState {
  status: SetupStatus;
  step: SetupStep;
  windowsMethod?: WindowsSetupMethod;
  lastDiagnostics?: SetupDiagnostics | null;
  enginePreference: EnginePreference;
}

const VALID_STATUSES: ReadonlySet<SetupStatus> = new Set([
  "not_started",
  "in_progress",
  "completed",
  "deferred",
  "builtin_only",
]);

const VALID_ENGINE_PREFS: ReadonlySet<EnginePreference> = new Set([
  "auto",
  "latex",
  "builtin",
]);

const VALID_WINDOWS_METHODS: ReadonlySet<WindowsSetupMethod> = new Set([
  "manual",
  "auto",
  "builtin",
]);

function defaultSetupState(enginePreference: EnginePreference = "auto"): SetupState {
  return {
    status: "not_started",
    step: 0,
    lastDiagnostics: null,
    enginePreference,
  };
}

function normalizeStep(value: unknown): SetupStep {
  if (value === 1 || value === 2) return value;
  return 0;
}

function normalizeEnginePreference(value: unknown): EnginePreference {
  if (typeof value === "string" && VALID_ENGINE_PREFS.has(value as EnginePreference)) {
    return value as EnginePreference;
  }
  return "auto";
}

function isDiagnosticsObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeDiagnostics(value: unknown): SetupDiagnostics | null {
  if (!isDiagnosticsObject(value)) return null;
  if (typeof value.probable_cause !== "string" && typeof value.phase !== "string") {
    return null;
  }
  return {
    phase: typeof value.phase === "string" ? value.phase : "install",
    exit_code: typeof value.exit_code === "number" ? value.exit_code : null,
    command: typeof value.command === "string" ? value.command : "",
    raw_output: typeof value.raw_output === "string" ? value.raw_output : "",
    probable_cause:
      typeof value.probable_cause === "string"
        ? value.probable_cause
        : "Automatic MiKTeX installation failed.",
    solutions: Array.isArray(value.solutions)
      ? value.solutions.filter((item): item is string => typeof item === "string")
      : [],
    can_retry_auto:
      typeof value.can_retry_auto === "boolean" ? value.can_retry_auto : true,
  };
}

function migrateLegacySetupState(): SetupState {
  const legacyComplete = localStorage.getItem(LEGACY_SETUP_COMPLETE_KEY);
  const legacyPrefRaw = localStorage.getItem(LEGACY_ENGINE_PREF_KEY);
  const enginePreference = normalizeEnginePreference(legacyPrefRaw);

  if (enginePreference === "builtin") {
    return {
      status: "builtin_only",
      step: 0,
      windowsMethod: "builtin",
      lastDiagnostics: null,
      enginePreference: "builtin",
    };
  }

  if (legacyComplete === "true") {
    return {
      status: "deferred",
      step: 0,
      lastDiagnostics: null,
      enginePreference,
    };
  }

  return defaultSetupState(enginePreference);
}

export function loadSetupState(): SetupState {
  const raw = localStorage.getItem(SETUP_STATE_KEY);
  if (!raw) {
    return migrateLegacySetupState();
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isDiagnosticsObject(parsed)) {
      return migrateLegacySetupState();
    }

    const status: SetupStatus =
      typeof parsed.status === "string" && VALID_STATUSES.has(parsed.status as SetupStatus)
        ? (parsed.status as SetupStatus)
        : "not_started";
    const step = normalizeStep(parsed.step);
    const enginePreference = normalizeEnginePreference(parsed.enginePreference);
    const windowsMethod =
      typeof parsed.windowsMethod === "string" &&
      VALID_WINDOWS_METHODS.has(parsed.windowsMethod as WindowsSetupMethod)
        ? (parsed.windowsMethod as WindowsSetupMethod)
        : undefined;
    const lastDiagnostics = normalizeDiagnostics(parsed.lastDiagnostics);

    return {
      status,
      step,
      ...(windowsMethod ? { windowsMethod } : {}),
      lastDiagnostics,
      enginePreference,
    };
  } catch {
    return migrateLegacySetupState();
  }
}

export function saveSetupState(state: SetupState): void {
  const normalized: SetupState = {
    status: VALID_STATUSES.has(state.status) ? state.status : "not_started",
    step: normalizeStep(state.step),
    ...(state.windowsMethod && VALID_WINDOWS_METHODS.has(state.windowsMethod)
      ? { windowsMethod: state.windowsMethod }
      : {}),
    lastDiagnostics: state.lastDiagnostics ?? null,
    enginePreference: normalizeEnginePreference(state.enginePreference),
  };
  localStorage.setItem(SETUP_STATE_KEY, JSON.stringify(normalized));
}

export function markSetupInterrupted(
  step: SetupStep,
  diagnostics?: SetupDiagnostics | null
): SetupState {
  const current = loadSetupState();
  const next: SetupState = {
    ...current,
    status: "in_progress",
    step: normalizeStep(step),
    lastDiagnostics:
      diagnostics === undefined ? current.lastDiagnostics ?? null : diagnostics,
  };
  saveSetupState(next);
  return next;
}

export function canResumeSetup(state: SetupState): boolean {
  return (
    state.status === "in_progress" &&
    (state.step > 0 || Boolean(state.lastDiagnostics))
  );
}

export function resetSetupState(): SetupState {
  localStorage.removeItem(SETUP_STATE_KEY);
  localStorage.removeItem(LEGACY_SETUP_COMPLETE_KEY);
  localStorage.removeItem(LEGACY_ENGINE_PREF_KEY);
  return defaultSetupState();
}

export function parseSetupDiagnostics(err: unknown): SetupDiagnostics {
  const direct = normalizeDiagnostics(err);
  if (direct) return direct;

  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : err == null
          ? ""
          : String(err);

  const trimmed = rawMessage.trim();
  if (trimmed) {
    const jsonStart = trimmed.indexOf("{");
    const jsonEnd = trimmed.lastIndexOf("}");
    if (jsonStart !== -1 && jsonEnd > jsonStart) {
      const candidate = trimmed.slice(jsonStart, jsonEnd + 1);
      try {
        const parsed: unknown = JSON.parse(candidate);
        const normalized = normalizeDiagnostics(parsed);
        if (normalized) return normalized;
      } catch {
        // Fall back to plain message diagnostics below.
      }
    }
  }

  return {
    phase: "install",
    exit_code: null,
    command: "",
    raw_output: rawMessage,
    probable_cause: trimmed || "Automatic MiKTeX installation failed.",
    solutions: [
      "Try the automatic installation again, or follow the manual MiKTeX installer steps.",
    ],
    can_retry_auto: true,
  };
}
