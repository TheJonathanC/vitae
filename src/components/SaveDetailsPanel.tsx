import { useMemo, useState } from "react";
import { EntriesSaveMode, PersonalSaveAction, ProfileSaveAction, useDetails } from "../hooks/useDetails";
import { planResumeSave } from "../utils/library";
import { ResumeData } from "../types";

interface SaveDetailsPanelProps {
  data: ResumeData;
  disabled?: boolean;
  onSaved?: () => void;
}

function SaveDetailsExpanded({
  data,
  onClose,
  onSaved,
}: {
  data: ResumeData;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const details = useDetails();
  const [personalChoice, setPersonalChoice] = useState<string>("update_base");
  const [variationLabel, setVariationLabel] = useState("");
  const [entriesMode, setEntriesMode] = useState<EntriesSaveMode>("add_and_update");
  const [profileChoice, setProfileChoice] = useState<string>("none");
  const [profileName, setProfileName] = useState("");
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const plan = useMemo(() => planResumeSave(data, details.library), [data, details.library]);

  const personalInvalid =
    (personalChoice === "new_variation" && !variationLabel.trim()) ||
    (personalChoice === "update_base" && !data.personal.name.trim());
  const profileInvalid = profileChoice === "new" && !profileName.trim();

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      let personalAction: PersonalSaveAction = { kind: "skip" };
      if (personalChoice === "update_base") {
        personalAction = { kind: "update_base" };
      } else if (personalChoice === "new_variation") {
        personalAction = { kind: "new_variation", label: variationLabel.trim() };
      } else if (personalChoice.startsWith("var:")) {
        personalAction = { kind: "update_variation", id: personalChoice.slice(4) };
      }

      let profileAction: ProfileSaveAction = { kind: "none" };
      if (profileChoice === "new") {
        profileAction = { kind: "new", name: profileName.trim() };
      } else if (profileChoice.startsWith("prof:")) {
        profileAction = { kind: "update", id: profileChoice.slice(5) };
      }

      const result = await details.saveFromResume({
        data,
        personalAction,
        entriesMode,
        profileAction,
      });

      const parts: string[] = [];
      if (result.personalSaved) parts.push(`Saved ${result.personalSaved}`);
      if (result.createdCount > 0) {
        parts.push(`added ${result.createdCount} ${result.createdCount === 1 ? "entry" : "entries"}`);
      }
      if (result.updatedCount > 0) {
        parts.push(`updated ${result.updatedCount} ${result.updatedCount === 1 ? "entry" : "entries"}`);
      }
      if (result.profileName) parts.push(`saved profile "${result.profileName}"`);

      setStatus(
        parts.length > 0
          ? `${parts[0].charAt(0).toUpperCase() + parts[0].slice(1)}${parts.length > 1 ? `, ${parts.slice(1).join(", ")}` : ""}.`
          : "Nothing changed — everything was skipped or already matched."
      );
      if (personalChoice === "new_variation") setVariationLabel("");
      if (profileChoice === "new") setProfileName("");
      onSaved?.();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="save-details-expanded" data-testid="save-details-expanded">
      {details.loading ? (
        <p className="muted" role="status">
          Loading saved details…
        </p>
      ) : (
        <>
          <div className="field-grid">
            <div className="field field-wide">
              <label htmlFor="save-details-personal">Personal details</label>
              <select
                id="save-details-personal"
                value={personalChoice}
                onChange={(e) => setPersonalChoice(e.target.value)}
              >
                <option value="skip">Don't update personal details</option>
                <option value="update_base">Update base personal details</option>
                {details.personStore.variations.map((v) => (
                  <option key={v.id} value={`var:${v.id}`}>
                    Update variation: {v.label}
                  </option>
                ))}
                <option value="new_variation">Save as a new personal variation…</option>
              </select>
            </div>

            {personalChoice === "new_variation" && (
              <div className="field field-wide">
                <label htmlFor="save-details-variation-label">Variation name</label>
                <input
                  id="save-details-variation-label"
                  type="text"
                  value={variationLabel}
                  placeholder="e.g. Remote / EU, Freelance"
                  onChange={(e) => setVariationLabel(e.target.value)}
                />
              </div>
            )}

            <div className="field field-wide">
              <label htmlFor="save-details-entries">Experience, education, projects, skills &amp; certifications</label>
              <select
                id="save-details-entries"
                value={entriesMode}
                onChange={(e) => setEntriesMode(e.target.value as EntriesSaveMode)}
              >
                <option value="add_and_update">
                  Add new &amp; update matching saved entries ({plan.toCreate.length} new, {plan.toUpdate.length} matching)
                </option>
                <option value="add_new">Add new entries only ({plan.toCreate.length} new)</option>
                <option value="none">Don't save entries</option>
              </select>
            </div>

            <div className="field field-wide">
              <label htmlFor="save-details-profile">Profile configuration</label>
              <select
                id="save-details-profile"
                value={profileChoice}
                onChange={(e) => setProfileChoice(e.target.value)}
              >
                <option value="none">Don't save a profile</option>
                {details.profiles.map((p) => (
                  <option key={p.id} value={`prof:${p.id}`}>
                    Update profile: {p.name}
                  </option>
                ))}
                <option value="new">Save as a new profile…</option>
              </select>
            </div>

            {profileChoice === "new" && (
              <div className="field field-wide">
                <label htmlFor="save-details-profile-name">Profile name</label>
                <input
                  id="save-details-profile-name"
                  type="text"
                  value={profileName}
                  placeholder="e.g. Senior Backend 2026"
                  maxLength={100}
                  onChange={(e) => setProfileName(e.target.value)}
                />
              </div>
            )}
          </div>

          {error && (
            <p className="setup-error" role="alert">
              {error}
            </p>
          )}
          {status && (
            <p className="update-status" role="status">
              {status}
            </p>
          )}

          <div className="setup-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={saving || personalInvalid || profileInvalid}
              onClick={handleSave}
              data-testid="btn-confirm-save-details"
            >
              {saving ? "Saving…" : "Save to my details"}
            </button>
            <button type="button" className="btn" onClick={onClose}>
              Done
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export function SaveDetailsPanel({ data, disabled = false, onSaved }: SaveDetailsPanelProps) {
  const [open, setOpen] = useState(false);

  return (
    <section className="form-section save-details-card" aria-labelledby="save-details-title" data-testid="save-details-card">
      <div className="section-head">
        <div>
          <h2 id="save-details-title">Save to my details</h2>
          <p className="section-hint">
            Save what you filled out here into your reusable library, update a personal variation, or save as a profile config.
          </p>
        </div>
        {!open && (
          <button
            type="button"
            className="btn btn-small"
            disabled={disabled}
            onClick={() => setOpen(true)}
            data-testid="btn-open-save-details"
          >
            Save details…
          </button>
        )}
      </div>
      {open && <SaveDetailsExpanded data={data} onClose={() => setOpen(false)} onSaved={onSaved} />}
    </section>
  );
}
