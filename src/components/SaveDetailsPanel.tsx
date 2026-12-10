import { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/tauri";
import { EntriesSaveMode, PersonalSaveAction, ProfileSaveAction, useDetails } from "../hooks/useDetails";
import {
  parseLibrary,
  parsePersonStore,
  planResumeSave,
  serializeItem,
  serializePersonStore,
} from "../utils/library";
import { LibraryRow, ResumeData } from "../types";

interface SaveDetailsPanelProps {
  data: ResumeData;
  disabled?: boolean;
  onSaved?: () => void;
}

function summarizeResumeContents(data: ResumeData): string {
  const parts: string[] = [];
  if (data.personal.name.trim()) parts.push("contact info");
  const expCount = data.experience.filter((e) => e.role.trim() || e.company.trim()).length;
  if (expCount > 0) parts.push(`${expCount} ${expCount === 1 ? "role" : "roles"}`);
  const eduCount = data.education.filter((e) => e.degree.trim() || e.institution.trim()).length;
  if (eduCount > 0) parts.push(`${eduCount} education`);
  const skillCount = data.skills.filter((s) => s.category.trim() || s.skills.trim()).length;
  if (skillCount > 0) parts.push(`${skillCount} skill ${skillCount === 1 ? "group" : "groups"}`);
  const projCount = data.projects.filter((p) => p.name.trim()).length;
  if (projCount > 0) parts.push(`${projCount} ${projCount === 1 ? "project" : "projects"}`);
  if (parts.length === 0) return "Fill in any section above, then save it here to reuse on future resumes.";
  return `Ready to save: ${parts.join(", ")}.`;
}

function formatSummary(parts: string[]): string {
  if (parts.length === 0) return "Everything here is already saved.";
  const first = parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
  return parts.length > 1 ? `${first}, ${parts.slice(1).join(", ")}.` : `${first}.`;
}

function SaveAsProfileInline({
  data,
  onDone,
  onStatus,
}: {
  data: ResumeData;
  onDone: () => void;
  onStatus: (msg: string) => void;
}) {
  const details = useDetails();
  const [target, setTarget] = useState<string>("new");
  const [name, setName] = useState(data.personal.title?.trim() || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSave = target !== "new" || name.trim().length > 0;

  const submit = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      const profileAction: ProfileSaveAction =
        target === "new" ? { kind: "new", name: name.trim() } : { kind: "update", id: target };
      const result = await details.saveFromResume({
        data,
        personalAction: data.personal.name.trim() ? { kind: "update_base" } : { kind: "skip" },
        entriesMode: "add_and_update",
        profileAction,
      });
      onStatus(
        result.profileName
          ? `Saved profile "${result.profileName}" along with your details.`
          : "Saved your details."
      );
      onDone();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="save-details-drawer" data-testid="save-as-profile-panel">
      <p className="field-hint">
        A profile is a reusable preset for a specific role — it remembers this headline, summary, and set of entries.
      </p>
      {details.loading ? (
        <p className="muted" role="status">Loading…</p>
      ) : (
        <>
          <div className="save-details-inline-fields">
            {details.profiles.length > 0 && (
              <div className="field">
                <label htmlFor="save-profile-target">Profile</label>
                <select
                  id="save-profile-target"
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                >
                  <option value="new">New profile</option>
                  {details.profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      Update "{p.name}"
                    </option>
                  ))}
                </select>
              </div>
            )}
            {target === "new" && (
              <div className="field">
                <label htmlFor="save-profile-name">Profile name</label>
                <input
                  id="save-profile-name"
                  type="text"
                  value={name}
                  placeholder="e.g. Operations Manager, Marketing Lead"
                  maxLength={100}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
            )}
          </div>
          {error && <p className="setup-error" role="alert">{error}</p>}
          <div className="save-details-actions">
            <button
              type="button"
              className="btn btn-primary btn-small"
              disabled={!canSave || saving}
              onClick={submit}
              data-testid="btn-confirm-save-profile"
            >
              {saving ? "Saving…" : "Save profile"}
            </button>
            <button type="button" className="btn btn-small" onClick={onDone}>
              Cancel
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function SaveOptionsInline({
  data,
  onDone,
  onStatus,
}: {
  data: ResumeData;
  onDone: () => void;
  onStatus: (msg: string) => void;
}) {
  const details = useDetails();
  const [personalChoice, setPersonalChoice] = useState<string>("update_base");
  const [variationLabel, setVariationLabel] = useState("");
  const [entriesMode, setEntriesMode] = useState<EntriesSaveMode>("add_and_update");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const plan = useMemo(() => planResumeSave(data, details.library), [data, details.library]);
  const invalid =
    (personalChoice === "new_variation" && !variationLabel.trim()) ||
    (personalChoice === "update_base" && !data.personal.name.trim());

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      let personalAction: PersonalSaveAction = { kind: "skip" };
      if (personalChoice === "update_base") {
        personalAction = { kind: "update_base" };
      } else if (personalChoice === "new_variation") {
        personalAction = { kind: "new_variation", label: variationLabel.trim() };
      } else if (personalChoice.startsWith("var:")) {
        personalAction = { kind: "update_variation", id: personalChoice.slice(4) };
      }

      const result = await details.saveFromResume({
        data,
        personalAction,
        entriesMode,
        profileAction: { kind: "none" },
      });

      const parts: string[] = [];
      if (result.personalSaved) parts.push(`saved ${result.personalSaved}`);
      if (result.createdCount > 0) parts.push(`added ${result.createdCount} ${result.createdCount === 1 ? "entry" : "entries"}`);
      if (result.updatedCount > 0) parts.push(`updated ${result.updatedCount} ${result.updatedCount === 1 ? "entry" : "entries"}`);
      onStatus(formatSummary(parts));
      onDone();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="save-details-drawer" data-testid="save-details-options">
      {details.loading ? (
        <p className="muted" role="status">Loading…</p>
      ) : (
        <>
          <div className="save-details-inline-fields">
            <div className="field">
              <label htmlFor="save-opt-personal">Personal details</label>
              <select
                id="save-opt-personal"
                value={personalChoice}
                onChange={(e) => setPersonalChoice(e.target.value)}
              >
                <option value="update_base">Update base personal details</option>
                {details.personStore.variations.map((v) => (
                  <option key={v.id} value={`var:${v.id}`}>
                    Update variation "{v.label}"
                  </option>
                ))}
                <option value="new_variation">Save as new personal variation</option>
                <option value="skip">Don't change personal details</option>
              </select>
            </div>

            {personalChoice === "new_variation" && (
              <div className="field">
                <label htmlFor="save-opt-var-label">Variation name</label>
                <input
                  id="save-opt-var-label"
                  type="text"
                  value={variationLabel}
                  placeholder="e.g. Remote, Local, Consulting"
                  onChange={(e) => setVariationLabel(e.target.value)}
                />
              </div>
            )}

            <div className="field">
              <label htmlFor="save-opt-entries">Entries</label>
              <select
                id="save-opt-entries"
                value={entriesMode}
                onChange={(e) => setEntriesMode(e.target.value as EntriesSaveMode)}
              >
                <option value="add_and_update">
                  Add new &amp; update matching ({plan.toCreate.length} new, {plan.toUpdate.length} matching)
                </option>
                <option value="add_new">Add new only ({plan.toCreate.length} new)</option>
                <option value="none">Don't save entries</option>
              </select>
            </div>
          </div>

          {error && <p className="setup-error" role="alert">{error}</p>}
          <div className="save-details-actions">
            <button
              type="button"
              className="btn btn-primary btn-small"
              disabled={saving || invalid}
              onClick={submit}
              data-testid="btn-confirm-save-options"
            >
              {saving ? "Saving…" : "Save"}
            </button>
            <button type="button" className="btn btn-small" onClick={onDone}>
              Cancel
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export function SaveDetailsPanel({ data, disabled = false, onSaved }: SaveDetailsPanelProps) {
  const [mode, setMode] = useState<"idle" | "profile" | "options">("idle");
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const quickSave = async () => {
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const [personJson, rows] = await Promise.all([
        invoke<string | null>("get_person"),
        invoke<LibraryRow[]>("list_library_items"),
      ]);
      const store = parsePersonStore(personJson);
      const library = parseLibrary(Array.isArray(rows) ? rows : []);
      const parts: string[] = [];

      if (data.personal.name.trim()) {
        await invoke("save_person", {
          data: serializePersonStore({ ...data.personal }, store.variations),
        });
        parts.push("saved your personal details");
      }

      const plan = planResumeSave(data, library);
      for (const { kind, item } of plan.toCreate) {
        await invoke("save_library_item", { id: null, kind, data: serializeItem(item) });
      }
      for (const { id, kind, item } of plan.toUpdate) {
        await invoke("save_library_item", { id, kind, data: serializeItem(item) });
      }
      if (plan.toCreate.length > 0) {
        parts.push(`added ${plan.toCreate.length} ${plan.toCreate.length === 1 ? "entry" : "entries"}`);
      }
      if (plan.toUpdate.length > 0) {
        parts.push(`updated ${plan.toUpdate.length} ${plan.toUpdate.length === 1 ? "entry" : "entries"}`);
      }

      setStatus(formatSummary(parts));
      onSaved?.();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      className="save-details-card"
      aria-labelledby="save-details-title"
      data-testid="save-details-card"
    >
      <div className="save-details-head">
        <div>
          <h2 id="save-details-title">Save for future resumes</h2>
          <p className="section-hint">
            {summarizeResumeContents(data)}
          </p>
        </div>
        <div className="save-details-actions">
          <button
            type="button"
            className="btn btn-primary btn-small"
            disabled={disabled || saving}
            onClick={quickSave}
            data-testid="btn-quick-save-details"
          >
            {saving ? "Saving…" : "Save to My details"}
          </button>
          <button
            type="button"
            className="btn btn-small"
            disabled={disabled || saving}
            onClick={() => {
              setStatus(null);
              setError(null);
              setMode((m) => (m === "profile" ? "idle" : "profile"));
            }}
            data-testid="btn-open-save-profile"
          >
            Save as profile
          </button>
          <button
            type="button"
            className="btn btn-small"
            disabled={disabled || saving}
            onClick={() => {
              setStatus(null);
              setError(null);
              setMode((m) => (m === "options" ? "idle" : "options"));
            }}
            data-testid="btn-open-save-options"
          >
            More options
          </button>
        </div>
      </div>

      {mode === "profile" && (
        <SaveAsProfileInline
          data={data}
          onDone={() => setMode("idle")}
          onStatus={(msg) => {
            setStatus(msg);
            onSaved?.();
          }}
        />
      )}

      {mode === "options" && (
        <SaveOptionsInline
          data={data}
          onDone={() => setMode("idle")}
          onStatus={(msg) => {
            setStatus(msg);
            onSaved?.();
          }}
        />
      )}

      {error && <p className="setup-error" role="alert">{error}</p>}
      {status && <p className="update-status" role="status">{status}</p>}
    </section>
  );
}
