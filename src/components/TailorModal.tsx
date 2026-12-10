import { useDeferredValue, useMemo, useState } from "react";
import { useDialog } from "../hooks/useDialog";
import { useDetails } from "../hooks/useDetails";
import { buildResumeData, defaultProfileSpec } from "../utils/library";
import { ROLE_CATEGORIES, ROLE_PRESETS, findRolePreset } from "../utils/rolePresets";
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
  { status: "used", label: "Covered on resume", hint: "Key terms from the job that your selected items include." },
  { status: "available", label: "In your details, not selected", hint: "Saved in My details — check those items below if you want them." },
  { status: "missing", label: "Not in your details", hint: "Mentioned in the job posting, not yet in your saved details." },
];

export default function TailorModal({ currentData, onApply, onClose, onOpenDetails }: TailorModalProps) {
  const details = useDetails();
  const dialogRef = useDialog<HTMLDivElement>(onClose);

  const [step, setStep] = useState<1 | 2>(1);
  const [role, setRole] = useState("");
  const [jobText, setJobText] = useState("");
  const deferredJobText = useDeferredValue(jobText);
  const [selectedProfileId, setSelectedProfileId] = useState<string>("");
  const [spec, setSpec] = useState<ProfileSpec | null>(null);
  const [showKeywords, setShowKeywords] = useState(false);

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
      personalVariationId: activeSpec.personalVariationId,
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
          <h2 id="tailor-modal-title">Tailor to a job</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
            <IconX size={18} />
          </button>
        </div>

        {!details.loading && hasDetails && (
          <div className="step-bar" role="tablist" aria-label="Tailor steps">
            <button
              type="button"
              role="tab"
              aria-selected={step === 1}
              className={`step-tab ${step === 1 ? "active" : ""}`}
              onClick={() => setStep(1)}
            >
              <span className="step-num">1</span>
              Job details
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={step === 2}
              className={`step-tab ${step === 2 ? "active" : ""}`}
              onClick={() => setStep(2)}
            >
              <span className="step-num">2</span>
              Pick what to include
            </button>
          </div>
        )}

        <div className="dialog-body details-body">
          {details.loading ? (
            <p className="muted" role="status">Loading your saved details…</p>
          ) : !hasDetails ? (
            <div className="details-pane">
              <p className="muted">
                Save your work history, education, and skills in My details first — then you can tailor any resume to a job in seconds.
              </p>
              <div className="setup-actions">
                <button type="button" className="btn btn-primary" onClick={onOpenDetails}>
                  Open My details
                </button>
              </div>
            </div>
          ) : step === 1 ? (
            <div className="tailor-step-body">
              <p className="muted">
                Paste the job posting or choose a field below. Next, you'll pick which roles, highlights, and skills go on this resume.
              </p>

              {details.profiles.length > 0 && (
                <div className="field">
                  <label htmlFor="tailor-start-profile">Start from a saved profile (optional)</label>
                  <select
                    id="tailor-start-profile"
                    value={selectedProfileId}
                    onChange={(e) => handleProfileChange(e.target.value)}
                  >
                    <option value="">All saved details</option>
                    {details.profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="field">
                <label htmlFor="tailor-modal-job">Job description (optional)</label>
                <textarea
                  id="tailor-modal-job"
                  rows={6}
                  value={jobText}
                  maxLength={20000}
                  onChange={(e) => setJobText(e.target.value)}
                  placeholder="Paste the job posting here — responsibilities, qualifications, or key skills…"
                />
                <p className="field-hint">
                  Works for any profession. Vitae highlights which of your saved roles and skills match what the employer asked for.
                </p>
              </div>

              <div className="tailor-top-grid">
                <div className="field">
                  <label htmlFor="tailor-modal-role">Field or role (optional)</label>
                  <select id="tailor-modal-role" value={role} onChange={(e) => setRole(e.target.value)}>
                    <option value="">Any / custom job</option>
                    {ROLE_CATEGORIES.map((category) => (
                      <optgroup key={category} label={category}>
                        {ROLE_PRESETS.filter((p) => p.category === category).map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="tailor-modal-headline">Headline on this resume</label>
                  <input
                    id="tailor-modal-headline"
                    type="text"
                    value={activeSpec.headline}
                    placeholder={preset?.headline || details.person.title || "e.g. Operations Manager, Registered Nurse"}
                    onChange={(e) => setSpec({ ...activeSpec, headline: e.target.value })}
                  />
                </div>
              </div>
            </div>
          ) : (
            <>
              {evaluation && (
                <div className="tailor-match-bar" role="region" aria-label="Match preview">
                  <div className="tailor-match-top">
                    <div className="tailor-match-score">
                      <strong>{evaluation.coverage}% match</strong>
                      <div className="match-progress" aria-hidden="true">
                        <div className="match-progress-fill" style={{ width: `${evaluation.coverage}%` }} />
                      </div>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => setShowKeywords((v) => !v)}
                      >
                        {showKeywords ? "Hide keywords" : `Show keywords (${evaluation.keywords.length})`}
                      </button>
                    </div>
                    <button type="button" className="btn btn-small" onClick={handleAutoPick}>
                      Auto-pick best matches
                    </button>
                  </div>

                  {showKeywords && (
                    <div className="tailor-keywords-drawer">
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
          {hasDetails && step === 2 && (
            <button type="button" className="btn" onClick={() => setStep(1)} style={{ marginRight: "auto" }}>
              Back
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          {hasDetails && step === 1 && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setStep(2)}
              data-testid="btn-tailor-next"
            >
              Next: Pick what to include
            </button>
          )}
          {hasDetails && step === 2 && (
            <button type="button" className="btn btn-primary" onClick={apply}>
              Apply to resume
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
