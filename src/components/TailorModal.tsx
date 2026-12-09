import { useDeferredValue, useMemo, useState } from "react";
import { useDialog } from "../hooks/useDialog";
import { useDetails } from "../hooks/useDetails";
import { buildResumeData, defaultProfileSpec } from "../utils/library";
import { ROLE_PRESETS, findRolePreset } from "../utils/rolePresets";
import { buildTargetPlan, evaluateSelection, extractKeywords, KeywordStatus } from "../utils/targeting";
import { ProfileSpec, ResumeData } from "../types";
import { ManualTailorPanel } from "./ManualTailorPanel";
import { IconX } from "./Icons";

interface TailorModalProps {
  currentData: ResumeData;
  onApply: (nextData: ResumeData) => void;
  onClose: () => void;
  onOpenDetails: () => void;
}

const KEYWORD_GROUPS: { status: KeywordStatus["status"]; label: string; hint: string }[] = [
  { status: "used", label: "On your resume", hint: "Terms from the job that your selected items cover." },
  { status: "available", label: "In your details, left out", hint: "Saved in My details but not selected below." },
  { status: "missing", label: "Not in your details", hint: "The job asks for these and nothing saved mentions them." },
];

export default function TailorModal({ currentData, onApply, onClose, onOpenDetails }: TailorModalProps) {
  const details = useDetails();
  const dialogRef = useDialog<HTMLDivElement>(onClose);

  const [role, setRole] = useState("");
  const [jobText, setJobText] = useState("");
  const deferredJobText = useDeferredValue(jobText);
  const [selectedProfileId, setSelectedProfileId] = useState<string>("");
  const [spec, setSpec] = useState<ProfileSpec | null>(null);

  const hasDetails =
    !!details.person.name || Object.values(details.library).some((items) => items.length > 0);

  const activeSpec: ProfileSpec = useMemo(() => {
    if (spec) return spec;
    const base = defaultProfileSpec(details.library);
    return {
      ...base,
      headline: currentData.personal.title || base.headline,
      summary: currentData.personal.summary || base.summary,
    };
  }, [spec, details.library, currentData.personal.title, currentData.personal.summary]);

  const preset = findRolePreset(role);
  const keywords = useMemo(
    () => (role || deferredJobText.trim() ? extractKeywords(deferredJobText, preset) : []),
    [role, deferredJobText, preset]
  );

  const evaluation = useMemo(
    () => (keywords.length > 0 ? evaluateSelection(details.library, activeSpec, keywords) : null),
    [details.library, activeSpec, keywords]
  );

  const handleProfileChange = (id: string) => {
    setSelectedProfileId(id);
    if (!id) {
      setSpec(defaultProfileSpec(details.library));
      return;
    }
    const found = details.profiles.find((p) => p.id === id);
    if (found) {
      setSpec({
        personalVariationId: found.personalVariationId,
        headline: found.headline,
        summary: found.summary,
        experienceIds: [...found.experienceIds],
        projectIds: [...found.projectIds],
        educationIds: [...found.educationIds],
        skillIds: [...found.skillIds],
        certificationIds: [...(found.certificationIds ?? [])],
        customIds: [...(found.customIds ?? [])],
        bulletPicks: found.bulletPicks ? { ...found.bulletPicks } : undefined,
        skillPicks: found.skillPicks ? { ...found.skillPicks } : undefined,
      });
    }
  };

  const handleAutoPick = () => {
    if (keywords.length === 0) return;
    const plan = buildTargetPlan(details.library, defaultProfileSpec(details.library), keywords);
    setSpec({
      ...plan.spec,
      headline: activeSpec.headline || preset?.headline || "",
      summary: activeSpec.summary,
    });
  };

  const apply = () => {
    const built = buildResumeData(details.personStore, details.library, activeSpec);
    onApply({
      ...built,
      sectionOrder: currentData.sectionOrder,
      customVariables: currentData.customVariables,
      customLists: currentData.customLists,
    });
    onClose();
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="dialog dialog-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tailor-modal-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog-head">
          <h2 id="tailor-modal-title">Tailor resume from saved details</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
            <IconX size={18} />
          </button>
        </div>

        <div className="dialog-body details-body">
          {details.loading ? (
            <p className="muted" role="status">Loading saved details…</p>
          ) : !hasDetails ? (
            <div className="details-pane">
              <p className="muted">
                You haven't saved any details yet. Save your details first (or use "Save to my details" at the bottom of the form).
              </p>
              <div className="setup-actions">
                <button type="button" className="btn btn-primary" onClick={onOpenDetails}>
                  Open My details
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="tailor-top-grid">
                {details.profiles.length > 0 && (
                  <div className="field">
                    <label htmlFor="tailor-start-profile">Start from profile</label>
                    <select
                      id="tailor-start-profile"
                      value={selectedProfileId}
                      onChange={(e) => handleProfileChange(e.target.value)}
                    >
                      <option value="">Everything saved</option>
                      {details.profiles.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="field">
                  <label htmlFor="tailor-modal-role">Target role (optional)</label>
                  <select id="tailor-modal-role" value={role} onChange={(e) => setRole(e.target.value)}>
                    <option value="">No specific role</option>
                    {ROLE_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="field">
                <label htmlFor="tailor-modal-job">Job description (optional)</label>
                <textarea
                  id="tailor-modal-job"
                  rows={4}
                  value={jobText}
                  maxLength={20000}
                  onChange={(e) => setJobText(e.target.value)}
                  placeholder="Paste the job posting to highlight matching skills and measure coverage"
                />
              </div>

              <div className="tailor-toolbar-row">
                <div className="field" style={{ flex: 1 }}>
                  <label htmlFor="tailor-modal-headline">Headline on the resume</label>
                  <input
                    id="tailor-modal-headline"
                    type="text"
                    value={activeSpec.headline}
                    placeholder={preset?.headline || details.person.title || "Software Engineer"}
                    onChange={(e) => setSpec({ ...activeSpec, headline: e.target.value })}
                  />
                </div>
                {keywords.length > 0 && (
                  <button type="button" className="btn" onClick={handleAutoPick}>
                    Auto-pick best matches
                  </button>
                )}
              </div>

              {evaluation && (
                <div className="target-result" role="region" aria-label="Match preview">
                  <p>
                    <strong>{evaluation.coverage}%</strong> of the job's key terms are covered by your current selection.
                  </p>
                  {KEYWORD_GROUPS.map(({ status, label, hint }) => {
                    const terms = evaluation.keywords.filter((k) => k.status === status);
                    if (terms.length === 0) return null;
                    return (
                      <div key={status} className="keyword-group">
                        <h3 title={hint}>{label}</h3>
                        <ul className={`keyword-chips keyword-${status}`} aria-label={label}>
                          {terms.map((k) => (
                            <li key={k.term}>{k.term}</li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              )}

              <ManualTailorPanel
                personStore={details.personStore}
                library={details.library}
                spec={activeSpec}
                onChange={setSpec}
                keywords={keywords}
                onSaveAsProfile={(name, s) => details.saveProfile(null, name, s)}
              />
            </>
          )}
        </div>

        <div className="dialog-foot">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          {hasDetails && (
            <button type="button" className="btn btn-primary" onClick={apply}>
              Apply to resume
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
