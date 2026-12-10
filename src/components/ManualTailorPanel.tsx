import { useState } from "react";
import { Library, PersonStore, ProfileSpec } from "../types";
import { Keyword, mentions } from "../utils/targeting";

interface ManualTailorPanelProps {
  personStore: PersonStore;
  library: Library;
  spec: ProfileSpec;
  onChange: (next: ProfileSpec) => void;
  keywords?: Keyword[];
  onSaveAsProfile?: (name: string, spec: ProfileSpec) => Promise<void>;
}

type IdKey =
  | "experienceIds"
  | "projectIds"
  | "educationIds"
  | "skillIds"
  | "certificationIds"
  | "customIds";

function matchedTerms(text: string, keywords: Keyword[]): string[] {
  if (!text || keywords.length === 0) return [];
  return keywords.filter((k) => mentions(text, k.term)).map((k) => k.term).slice(0, 5);
}

export function ManualTailorPanel({
  personStore,
  library,
  spec,
  onChange,
  keywords = [],
  onSaveAsProfile,
}: ManualTailorPanelProps) {
  const [expandedItems, setExpandedItems] = useState<Record<string, boolean>>({});
  const [showSaveProfile, setShowSaveProfile] = useState(false);
  const [profileName, setProfileName] = useState("");
  const [profileStatus, setProfileStatus] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  const toggleExpand = (id: string) =>
    setExpandedItems((prev) => ({ ...prev, [id]: !prev[id] }));

  const toggleId = (key: IdKey, id: string, orderedIds: string[]) => {
    const current = spec[key] ?? [];
    const next = current.includes(id)
      ? current.filter((x) => x !== id)
      : orderedIds.filter((x) => x === id || current.includes(x));
    onChange({ ...spec, [key]: next });
  };

  const setSectionAll = (key: IdKey, allIds: string[]) => {
    const current = spec[key] ?? [];
    onChange({ ...spec, [key]: current.length === allIds.length ? [] : [...allIds] });
  };

  const toggleBullet = (itemId: string, total: number, bulletIdx: number) => {
    const current = spec.bulletPicks?.[itemId] ?? Array.from({ length: total }, (_, i) => i);
    const next = current.includes(bulletIdx)
      ? current.filter((i) => i !== bulletIdx)
      : [...current, bulletIdx].sort((a, b) => a - b);
    const nextMap = { ...(spec.bulletPicks ?? {}), [itemId]: next };
    if (next.length === total) delete nextMap[itemId];
    onChange({
      ...spec,
      bulletPicks: Object.keys(nextMap).length > 0 ? nextMap : undefined,
    });
  };

  const setAllBullets = (itemId: string, indices: number[], total: number) => {
    const nextMap = { ...(spec.bulletPicks ?? {}) };
    if (indices.length === total) {
      delete nextMap[itemId];
    } else {
      nextMap[itemId] = indices;
    }
    onChange({
      ...spec,
      bulletPicks: Object.keys(nextMap).length > 0 ? nextMap : undefined,
    });
  };

  const toggleSkill = (groupId: string, allTokens: string[], token: string) => {
    const current = spec.skillPicks?.[groupId] ?? allTokens;
    const next = current.includes(token)
      ? current.filter((s) => s !== token)
      : allTokens.filter((s) => s === token || current.includes(s));
    const nextMap = { ...(spec.skillPicks ?? {}), [groupId]: next };
    if (next.length === allTokens.length) delete nextMap[groupId];
    onChange({
      ...spec,
      skillPicks: Object.keys(nextMap).length > 0 ? nextMap : undefined,
    });
  };

  const handleSaveProfile = async () => {
    if (!onSaveAsProfile || !profileName.trim()) return;
    setSavingProfile(true);
    setProfileStatus(null);
    try {
      await onSaveAsProfile(profileName.trim(), spec);
      setProfileStatus(`Saved as profile "${profileName.trim()}".`);
      setProfileName("");
      setShowSaveProfile(false);
    } catch (err) {
      setProfileStatus(String(err));
    } finally {
      setSavingProfile(false);
    }
  };

  const expOrder = library.experience.map((e) => e.id);
  const eduOrder = library.education.map((e) => e.id);
  const skillOrder = library.skill.map((s) => s.id);
  const projOrder = library.project.map((p) => p.id);
  const certOrder = library.certification.map((c) => c.id);
  const customOrder = library.custom.map((c) => c.id);

  return (
    <div className="manual-tailor" data-testid="manual-tailor-panel">
      {/* Intro: Contact variation & Summary */}
      <div className="tailor-section-card">
        <div className="tailor-section-head">
          <h3>Contact &amp; summary</h3>
        </div>
        <div className="manual-tailor-personal">
          {personStore.variations.length > 0 && (
            <div className="field">
              <label htmlFor="tailor-personal-var">Contact variation</label>
              <select
                id="tailor-personal-var"
                value={spec.personalVariationId ?? ""}
                onChange={(e) => onChange({ ...spec, personalVariationId: e.target.value || undefined })}
              >
                <option value="">Default contact details</option>
                {personStore.variations.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="field">
            <label htmlFor="tailor-summary">Summary for this resume</label>
            <textarea
              id="tailor-summary"
              rows={2}
              value={spec.summary}
              placeholder={personStore.base.summary || "Optional short summary tailored to this role"}
              onChange={(e) => onChange({ ...spec, summary: e.target.value })}
            />
          </div>
        </div>
      </div>

      {/* Experience */}
      {library.experience.length > 0 && (
        <div className="tailor-section-card">
          <div className="tailor-section-head">
            <h3>
              Experience <span className="muted">({spec.experienceIds.length} of {library.experience.length})</span>
            </h3>
            <button
              type="button"
              className="link-button"
              onClick={() => setSectionAll("experienceIds", expOrder)}
            >
              {spec.experienceIds.length === expOrder.length ? "Clear all" : "Select all"}
            </button>
          </div>
          {library.experience.map((exp) => {
            const included = spec.experienceIds.includes(exp.id);
            const selectedBullets = spec.bulletPicks?.[exp.id] ?? exp.bullets.map((_, i) => i);
            const isExpanded = !!expandedItems[exp.id];
            const hits = matchedTerms(
              [exp.role, exp.company, exp.technologies, exp.tags, exp.notes, ...exp.bullets].filter(Boolean).join(" "),
              keywords
            );
            return (
              <div key={exp.id} className="tailor-item">
                <div className="tailor-item-head">
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={included}
                      onChange={() => toggleId("experienceIds", exp.id, expOrder)}
                    />
                    <span>
                      <strong>{exp.role || "Untitled"}</strong>
                      {exp.company ? ` · ${exp.company}` : ""}
                      {(exp.startDate || exp.endDate) && (
                        <span className="muted"> ({[exp.startDate, exp.endDate].filter(Boolean).join(" – ")})</span>
                      )}
                    </span>
                  </label>
                  <div className="tailor-item-meta">
                    {hits.length > 0 && (
                      <span className="tailor-hits" aria-label="Matched keywords">
                        {hits.map((h) => (
                          <span key={h} className="tag tag-hit">
                            {h}
                          </span>
                        ))}
                      </span>
                    )}
                    {included && exp.bullets.length > 0 && (
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => toggleExpand(exp.id)}
                      >
                        {isExpanded
                          ? "Hide highlights"
                          : `Customize highlights (${selectedBullets.length}/${exp.bullets.length})`}
                      </button>
                    )}
                  </div>
                </div>
                {included && isExpanded && exp.bullets.length > 0 && (
                  <div className="tailor-bullets">
                    <div className="tailor-bullets-actions">
                      <span className="muted">
                        Choose which bullet points to include:
                      </span>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() =>
                          setAllBullets(
                            exp.id,
                            selectedBullets.length === exp.bullets.length ? [] : exp.bullets.map((_, i) => i),
                            exp.bullets.length
                          )
                        }
                      >
                        {selectedBullets.length === exp.bullets.length ? "Clear all" : "Select all"}
                      </button>
                    </div>
                    {exp.bullets.map((b, idx) => {
                      const bHits = matchedTerms(b, keywords);
                      return (
                        <label key={idx} className="check-row check-subrow">
                          <input
                            type="checkbox"
                            checked={selectedBullets.includes(idx)}
                            onChange={() => toggleBullet(exp.id, exp.bullets.length, idx)}
                          />
                          <span>
                            {b}
                            {bHits.length > 0 && <span className="tag tag-hit">{bHits.join(", ")}</span>}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Education */}
      {library.education.length > 0 && (
        <div className="tailor-section-card">
          <div className="tailor-section-head">
            <h3>
              Education <span className="muted">({spec.educationIds.length} of {library.education.length})</span>
            </h3>
            <button
              type="button"
              className="link-button"
              onClick={() => setSectionAll("educationIds", eduOrder)}
            >
              {spec.educationIds.length === eduOrder.length ? "Clear all" : "Select all"}
            </button>
          </div>
          {library.education.map((edu) => {
            const included = spec.educationIds.includes(edu.id);
            return (
              <div key={edu.id} className="tailor-item">
                <div className="tailor-item-head">
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={included}
                      onChange={() => toggleId("educationIds", edu.id, eduOrder)}
                    />
                    <span>
                      <strong>{edu.degree || "Untitled"}</strong>
                      {edu.institution ? ` · ${edu.institution}` : ""}
                      {edu.gpa ? <span className="muted"> · GPA {edu.gpa}</span> : null}
                    </span>
                  </label>
                  {edu.isBase !== false && <span className="tag">Included by default</span>}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Skills */}
      {library.skill.length > 0 && (
        <div className="tailor-section-card">
          <div className="tailor-section-head">
            <h3>
              Skills <span className="muted">({spec.skillIds.length} of {library.skill.length})</span>
            </h3>
            <button
              type="button"
              className="link-button"
              onClick={() => setSectionAll("skillIds", skillOrder)}
            >
              {spec.skillIds.length === skillOrder.length ? "Clear all" : "Select all"}
            </button>
          </div>
          {library.skill.map((group) => {
            const included = spec.skillIds.includes(group.id);
            const tokens = group.skills.split(",").map((s) => s.trim()).filter(Boolean);
            const selectedTokens = spec.skillPicks?.[group.id] ?? tokens;
            return (
              <div key={group.id} className="tailor-item">
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={included}
                    onChange={() => toggleId("skillIds", group.id, skillOrder)}
                  />
                  <span>
                    <strong>{group.category}</strong>
                    {!included && group.skills && <span className="muted"> ({group.skills})</span>}
                  </span>
                </label>
                {included && tokens.length > 0 && (
                  <div className="tailor-skill-chips">
                    {tokens.map((tok) => {
                      const matchesJob = keywords.some((k) => mentions(tok, k.term) || mentions(k.term, tok));
                      return (
                        <label key={tok} className={`check-row check-chip ${matchesJob ? "chip-hit" : ""}`}>
                          <input
                            type="checkbox"
                            checked={selectedTokens.includes(tok)}
                            onChange={() => toggleSkill(group.id, tokens, tok)}
                          />
                          <span>{tok}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Projects */}
      {library.project.length > 0 && (
        <div className="tailor-section-card">
          <div className="tailor-section-head">
            <h3>
              Projects <span className="muted">({spec.projectIds.length} of {library.project.length})</span>
            </h3>
            <button
              type="button"
              className="link-button"
              onClick={() => setSectionAll("projectIds", projOrder)}
            >
              {spec.projectIds.length === projOrder.length ? "Clear all" : "Select all"}
            </button>
          </div>
          {library.project.map((proj) => {
            const included = spec.projectIds.includes(proj.id);
            const selectedBullets = spec.bulletPicks?.[proj.id] ?? proj.bullets.map((_, i) => i);
            const isExpanded = !!expandedItems[proj.id];
            const hits = matchedTerms(
              [proj.name, proj.technologies, proj.tags, proj.notes, ...proj.bullets].filter(Boolean).join(" "),
              keywords
            );
            return (
              <div key={proj.id} className="tailor-item">
                <div className="tailor-item-head">
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={included}
                      onChange={() => toggleId("projectIds", proj.id, projOrder)}
                    />
                    <span>
                      <strong>{proj.name}</strong>
                      {proj.technologies && <span className="muted"> · {proj.technologies}</span>}
                    </span>
                  </label>
                  <div className="tailor-item-meta">
                    {hits.length > 0 && (
                      <span className="tailor-hits">
                        {hits.map((h) => (
                          <span key={h} className="tag tag-hit">
                            {h}
                          </span>
                        ))}
                      </span>
                    )}
                    {included && proj.bullets.length > 0 && (
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => toggleExpand(proj.id)}
                      >
                        {isExpanded
                          ? "Hide highlights"
                          : `Customize highlights (${selectedBullets.length}/${proj.bullets.length})`}
                      </button>
                    )}
                  </div>
                </div>
                {included && isExpanded && proj.bullets.length > 0 && (
                  <div className="tailor-bullets">
                    {proj.bullets.map((b, idx) => (
                      <label key={idx} className="check-row check-subrow">
                        <input
                          type="checkbox"
                          checked={selectedBullets.includes(idx)}
                          onChange={() => toggleBullet(proj.id, proj.bullets.length, idx)}
                        />
                        <span>{b}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Certifications */}
      {library.certification.length > 0 && (
        <div className="tailor-section-card">
          <div className="tailor-section-head">
            <h3>
              Certifications{" "}
              <span className="muted">
                ({(spec.certificationIds ?? []).length} of {library.certification.length})
              </span>
            </h3>
            <button
              type="button"
              className="link-button"
              onClick={() => setSectionAll("certificationIds", certOrder)}
            >
              {(spec.certificationIds ?? []).length === certOrder.length ? "Clear all" : "Select all"}
            </button>
          </div>
          {library.certification.map((cert) => {
            const included = (spec.certificationIds ?? []).includes(cert.id);
            const hits = matchedTerms([cert.name, cert.issuer, cert.skills, cert.notes].filter(Boolean).join(" "), keywords);
            return (
              <div key={cert.id} className="tailor-item">
                <div className="tailor-item-head">
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={included}
                      onChange={() => toggleId("certificationIds", cert.id, certOrder)}
                    />
                    <span>
                      <strong>{cert.name}</strong>
                      {cert.issuer ? ` · ${cert.issuer}` : ""}
                      {cert.date ? ` (${cert.date})` : ""}
                    </span>
                  </label>
                  {hits.length > 0 && (
                    <span className="tailor-hits">
                      {hits.map((h) => (
                        <span key={h} className="tag tag-hit">
                          {h}
                        </span>
                      ))}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Additional */}
      {library.custom.length > 0 && (
        <div className="tailor-section-card">
          <div className="tailor-section-head">
            <h3>
              Additional{" "}
              <span className="muted">
                ({(spec.customIds ?? []).length} of {library.custom.length})
              </span>
            </h3>
            <button
              type="button"
              className="link-button"
              onClick={() => setSectionAll("customIds", customOrder)}
            >
              {(spec.customIds ?? []).length === customOrder.length ? "Clear all" : "Select all"}
            </button>
          </div>
          {library.custom.map((item) => {
            const included = (spec.customIds ?? []).includes(item.id);
            return (
              <div key={item.id} className="tailor-item">
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={included}
                    onChange={() => toggleId("customIds", item.id, customOrder)}
                  />
                  <span>
                    <strong>{item.sectionTitle}:</strong> {item.title}
                    {item.subtitle ? <span className="muted"> · {item.subtitle}</span> : null}
                  </span>
                </label>
              </div>
            );
          })}
        </div>
      )}

      {/* Optional: Save this tailored selection as a reusable profile */}
      {onSaveAsProfile && (
        <div className="save-profile-inline">
          {!showSaveProfile ? (
            <div className="save-profile-inline-row">
              <span className="muted">Want to reuse this selection for similar jobs?</span>
              <button
                type="button"
                className="btn btn-small"
                onClick={() => {
                  setProfileStatus(null);
                  setShowSaveProfile(true);
                }}
              >
                Save as profile
              </button>
            </div>
          ) : (
            <>
              <label htmlFor="tailor-save-profile-name">Profile name</label>
              <div className="save-profile-inline-row">
                <input
                  id="tailor-save-profile-name"
                  type="text"
                  value={profileName}
                  placeholder="e.g. Operations Manager, Marketing Lead"
                  onChange={(e) => setProfileName(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-small"
                  disabled={!profileName.trim() || savingProfile}
                  onClick={handleSaveProfile}
                >
                  {savingProfile ? "Saving…" : "Save"}
                </button>
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => setShowSaveProfile(false)}
                >
                  Cancel
                </button>
              </div>
            </>
          )}
          {profileStatus && (
            <p className="field-hint" role="status">
              {profileStatus}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
