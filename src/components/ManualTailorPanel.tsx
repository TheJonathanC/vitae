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
  return keywords.filter((k) => mentions(text, k.term)).map((k) => k.term).slice(0, 6);
}

export function ManualTailorPanel({
  personStore,
  library,
  spec,
  onChange,
  keywords = [],
  onSaveAsProfile,
}: ManualTailorPanelProps) {
  const [profileName, setProfileName] = useState("");
  const [profileStatus, setProfileStatus] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  const toggleId = (key: IdKey, id: string, orderedIds: string[]) => {
    const current = spec[key] ?? [];
    const next = current.includes(id)
      ? current.filter((x) => x !== id)
      : orderedIds.filter((x) => x === id || current.includes(x));
    onChange({ ...spec, [key]: next });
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
      setProfileStatus(`Saved profile "${profileName.trim()}".`);
      setProfileName("");
    } catch (err) {
      setProfileStatus(String(err));
    } finally {
      setSavingProfile(false);
    }
  };

  const expOrder = library.experience.map((e) => e.id);
  const projOrder = library.project.map((p) => p.id);
  const eduOrder = library.education.map((e) => e.id);
  const skillOrder = library.skill.map((s) => s.id);
  const certOrder = library.certification.map((c) => c.id);
  const customOrder = library.custom.map((c) => c.id);

  return (
    <div className="manual-tailor" data-testid="manual-tailor-panel">
      <div className="manual-tailor-personal">
        {personStore.variations.length > 0 && (
          <div className="field">
            <label htmlFor="tailor-personal-var">Personal details variation</label>
            <select
              id="tailor-personal-var"
              value={spec.personalVariationId ?? ""}
              onChange={(e) => onChange({ ...spec, personalVariationId: e.target.value || undefined })}
            >
              <option value="">Base personal details</option>
              {personStore.variations.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="tailor-summary">Tailored summary</label>
          <textarea
            id="tailor-summary"
            rows={2}
            value={spec.summary}
            placeholder={personStore.base.summary || "Leave blank to use base or variation summary"}
            onChange={(e) => onChange({ ...spec, summary: e.target.value })}
          />
        </div>
      </div>

      {/* Experience */}
      <fieldset className="choice-group">
        <legend>Experience ({spec.experienceIds.length}/{library.experience.length})</legend>
        {library.experience.length === 0 ? (
          <p className="muted">No saved experience entries.</p>
        ) : (
          library.experience.map((exp) => {
            const included = spec.experienceIds.includes(exp.id);
            const selectedBullets = spec.bulletPicks?.[exp.id] ?? exp.bullets.map((_, i) => i);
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
                  {hits.length > 0 && (
                    <span className="tailor-hits" aria-label="Matched keywords">
                      {hits.map((h) => (
                        <span key={h} className="tag tag-hit">
                          {h}
                        </span>
                      ))}
                    </span>
                  )}
                </div>
                {(exp.technologies || exp.tags || exp.notes) && (
                  <p className="tailor-item-context muted">
                    {[exp.technologies, exp.tags, exp.notes].filter(Boolean).join(" · ")}
                  </p>
                )}
                {included && exp.bullets.length > 0 && (
                  <div className="tailor-bullets">
                    <div className="tailor-bullets-actions">
                      <span className="muted">
                        Highlights: {selectedBullets.length} of {exp.bullets.length}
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
          })
        )}
      </fieldset>

      {/* Projects */}
      {library.project.length > 0 && (
        <fieldset className="choice-group">
          <legend>Projects ({spec.projectIds.length}/{library.project.length})</legend>
          {library.project.map((proj) => {
            const included = spec.projectIds.includes(proj.id);
            const selectedBullets = spec.bulletPicks?.[proj.id] ?? proj.bullets.map((_, i) => i);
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
                {included && proj.bullets.length > 0 && (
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
        </fieldset>
      )}

      {/* Skills */}
      {library.skill.length > 0 && (
        <fieldset className="choice-group">
          <legend>Skills ({spec.skillIds.length}/{library.skill.length})</legend>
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
        </fieldset>
      )}

      {/* Certifications */}
      {library.certification.length > 0 && (
        <fieldset className="choice-group">
          <legend>
            Certifications ({(spec.certificationIds ?? []).length}/{library.certification.length})
          </legend>
          {library.certification.map((cert) => {
            const included = (spec.certificationIds ?? []).includes(cert.id);
            const hits = matchedTerms([cert.name, cert.issuer, cert.skills, cert.notes].filter(Boolean).join(" "), keywords);
            return (
              <div key={cert.id} className="tailor-item-head">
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
            );
          })}
        </fieldset>
      )}

      {/* Education */}
      {library.education.length > 0 && (
        <fieldset className="choice-group">
          <legend>Education ({spec.educationIds.length}/{library.education.length})</legend>
          {library.education.map((edu) => {
            const included = spec.educationIds.includes(edu.id);
            return (
              <label key={edu.id} className="check-row">
                <input
                  type="checkbox"
                  checked={included}
                  onChange={() => toggleId("educationIds", edu.id, eduOrder)}
                />
                <span>
                  {edu.degree} · {edu.institution}
                  {edu.isBase !== false && <span className="tag">Base</span>}
                </span>
              </label>
            );
          })}
        </fieldset>
      )}

      {/* Additional */}
      {library.custom.length > 0 && (
        <fieldset className="choice-group">
          <legend>Additional ({(spec.customIds ?? []).length}/{library.custom.length})</legend>
          {library.custom.map((item) => {
            const included = (spec.customIds ?? []).includes(item.id);
            return (
              <label key={item.id} className="check-row">
                <input
                  type="checkbox"
                  checked={included}
                  onChange={() => toggleId("customIds", item.id, customOrder)}
                />
                <span>
                  <strong>{item.sectionTitle}:</strong> {item.title}
                </span>
              </label>
            );
          })}
        </fieldset>
      )}

      {onSaveAsProfile && (
        <div className="save-profile-inline">
          <label htmlFor="tailor-save-profile-name">Save this selection as a profile</label>
          <div className="save-profile-inline-row">
            <input
              id="tailor-save-profile-name"
              type="text"
              value={profileName}
              placeholder="e.g. Stripe Staff Backend"
              maxLength={100}
              onChange={(e) => setProfileName(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-small"
              disabled={!profileName.trim() || savingProfile}
              onClick={handleSaveProfile}
            >
              Save profile
            </button>
          </div>
          {profileStatus && (
            <p className="update-status" role="status">
              {profileStatus}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
