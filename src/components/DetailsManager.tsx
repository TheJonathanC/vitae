import { useEffect, useState } from "react";
import { useDialog } from "../hooks/useDialog";
import { useDetails } from "../hooks/useDetails";
import { buildResumeData, defaultProfileSpec } from "../utils/library";
import {
  Library,
  LibraryCertificationItem,
  LibraryCustomItem,
  LibraryEducationItem,
  LibraryExperienceItem,
  LibraryKind,
  LibraryProjectItem,
  LibrarySkillItem,
  PersonalVariation,
  PersonStore,
  Profile,
  ProfileSpec,
  ResumeData,
  ResumePersonalInfo,
} from "../types";
import { IconX } from "./Icons";

interface DetailsManagerProps {
  currentDocumentTitle?: string;
  onApplyToResume?: (data: ResumeData) => void;
  onClose: () => void;
}

type Tab = "personal" | LibraryKind | "profiles";

const TABS: { id: Tab; label: string }[] = [
  { id: "personal", label: "Personal" },
  { id: "experience", label: "Experience" },
  { id: "project", label: "Projects" },
  { id: "education", label: "Education" },
  { id: "skill", label: "Skills" },
  { id: "certification", label: "Certifications" },
  { id: "custom", label: "Additional" },
  { id: "profiles", label: "Profiles" },
];

interface FieldConfig {
  key: string;
  label: string;
  type: "text" | "area" | "lines" | "checkbox";
  placeholder?: string;
  hint?: string;
  defaultBool?: boolean;
}

const PERSONAL_FIELDS: FieldConfig[] = [
  { key: "name", label: "Full name", type: "text" },
  { key: "title", label: "Default headline", type: "text", placeholder: "Software Engineer" },
  { key: "email", label: "Email", type: "text" },
  { key: "phone", label: "Phone", type: "text" },
  { key: "location", label: "Location", type: "text", placeholder: "Austin, TX" },
  { key: "website", label: "Website", type: "text" },
  { key: "linkedin", label: "LinkedIn", type: "text", placeholder: "linkedin.com/in/you" },
  { key: "github", label: "GitHub", type: "text", placeholder: "github.com/you" },
  { key: "summary", label: "Default summary", type: "area", hint: "Profiles and variations can replace this with their own." },
];

const VARIATION_FIELDS: FieldConfig[] = [
  { key: "label", label: "Variation name", type: "text", placeholder: "Remote / Freelance" },
  { key: "name", label: "Full name override", type: "text", placeholder: "Leave blank to use base" },
  { key: "title", label: "Headline", type: "text", placeholder: "Principal Consultant" },
  { key: "email", label: "Email", type: "text", placeholder: "Leave blank to use base" },
  { key: "phone", label: "Phone", type: "text", placeholder: "Leave blank to use base" },
  { key: "location", label: "Location", type: "text", placeholder: "Remote (US / EU)" },
  { key: "website", label: "Website", type: "text", placeholder: "Leave blank to use base" },
  { key: "linkedin", label: "LinkedIn", type: "text", placeholder: "Leave blank to use base" },
  { key: "github", label: "GitHub", type: "text", placeholder: "Leave blank to use base" },
  { key: "summary", label: "Summary", type: "area", placeholder: "Tailored summary for this variation" },
  { key: "notes", label: "Notes", type: "area", hint: "Private reminder for when to use this variation." },
];

const ITEM_FIELDS: Record<LibraryKind, { singular: string; fields: FieldConfig[]; required: string[] }> = {
  experience: {
    singular: "experience",
    required: ["role", "company"],
    fields: [
      { key: "role", label: "Job title", type: "text" },
      { key: "company", label: "Company", type: "text" },
      { key: "employmentType", label: "Employment type", type: "text", placeholder: "Full-time, Contract, Internship" },
      { key: "location", label: "Location", type: "text" },
      { key: "startDate", label: "Start", type: "text", placeholder: "Jan 2022" },
      { key: "endDate", label: "End", type: "text", placeholder: "Present" },
      { key: "technologies", label: "Technologies & tools", type: "text", placeholder: "Rust, PostgreSQL, AWS, Docker", hint: "Used when matching and tailoring to jobs." },
      { key: "tags", label: "Role & domain tags", type: "text", placeholder: "backend, payments, leadership", hint: "Keywords to help tailor this role to job descriptions." },
      { key: "bullets", label: "What you did", type: "lines", hint: "One achievement per line. Add as many as you like; profiles and job targets pick the best ones." },
      { key: "notes", label: "Detailed context & notes", type: "area", hint: "Extra background, metrics, or stories kept for tailoring reference." },
    ],
  },
  project: {
    singular: "project",
    required: ["name"],
    fields: [
      { key: "name", label: "Project name", type: "text" },
      { key: "role", label: "Your role", type: "text", placeholder: "Creator, Lead Developer" },
      { key: "technologies", label: "Technologies", type: "text", placeholder: "React, Rust, SQLite" },
      { key: "link", label: "Link", type: "text" },
      { key: "startDate", label: "Start", type: "text" },
      { key: "endDate", label: "End", type: "text" },
      { key: "tags", label: "Tags & keywords", type: "text", placeholder: "open source, cli, distributed" },
      { key: "bullets", label: "What it does", type: "lines", hint: "One point per line." },
      { key: "notes", label: "Detailed notes", type: "area", hint: "Extra architecture or metric details for tailoring." },
    ],
  },
  education: {
    singular: "education entry",
    required: ["degree", "institution"],
    fields: [
      { key: "degree", label: "Degree", type: "text" },
      { key: "institution", label: "School", type: "text" },
      { key: "location", label: "Location", type: "text" },
      { key: "startDate", label: "Start", type: "text" },
      { key: "endDate", label: "End", type: "text" },
      { key: "gpa", label: "GPA", type: "text", placeholder: "3.9/4.0" },
      { key: "honors", label: "Honors", type: "text", placeholder: "Magna Cum Laude, Dean's List" },
      { key: "coursework", label: "Relevant coursework", type: "text", placeholder: "Distributed Systems, Databases, Algorithms" },
      { key: "details", label: "Details", type: "area", hint: "Additional honors, thesis, or notes." },
      { key: "tags", label: "Tags", type: "text", placeholder: "cs, research, ml" },
      { key: "isBase", label: "Base education (include on all jobs by default)", type: "checkbox", defaultBool: true },
    ],
  },
  skill: {
    singular: "skill group",
    required: ["category"],
    fields: [
      { key: "category", label: "Group", type: "text", placeholder: "Languages" },
      { key: "skills", label: "Skills", type: "text", placeholder: "TypeScript, Go, SQL", hint: "Separate with commas." },
      { key: "tags", label: "Role tags", type: "text", placeholder: "backend, cloud, ml" },
      { key: "notes", label: "Notes", type: "area", hint: "Proficiency or years of experience for reference." },
    ],
  },
  certification: {
    singular: "certification",
    required: ["name"],
    fields: [
      { key: "name", label: "Certification name", type: "text", placeholder: "AWS Certified Solutions Architect" },
      { key: "issuer", label: "Issuing organization", type: "text", placeholder: "Amazon Web Services" },
      { key: "date", label: "Issue date", type: "text", placeholder: "Mar 2025" },
      { key: "expiryDate", label: "Expiry date", type: "text", placeholder: "Mar 2028" },
      { key: "credentialId", label: "Credential ID", type: "text" },
      { key: "link", label: "Credential URL", type: "text" },
      { key: "skills", label: "Related skills & keywords", type: "text", placeholder: "aws, cloud architecture, iam" },
      { key: "notes", label: "Notes", type: "area" },
    ],
  },
  custom: {
    singular: "additional entry",
    required: ["sectionTitle", "title"],
    fields: [
      { key: "sectionTitle", label: "Section title", type: "text", placeholder: "Awards, Publications, Languages" },
      { key: "title", label: "Title", type: "text", placeholder: "Best Paper Award" },
      { key: "subtitle", label: "Organization / venue", type: "text" },
      { key: "date", label: "Date", type: "text", placeholder: "2024" },
      { key: "description", label: "Summary", type: "text" },
      { key: "bullets", label: "Bullet points", type: "lines", hint: "Optional details, one per line." },
      { key: "tags", label: "Tags", type: "text", placeholder: "research, leadership" },
    ],
  },
};

type Draft = Record<string, string | boolean>;

function toDraft(fields: FieldConfig[], item: object): Draft {
  const record = item as Record<string, unknown>;
  const draft: Draft = {};
  for (const f of fields) {
    const value = record[f.key];
    if (f.type === "checkbox") {
      draft[f.key] = typeof value === "boolean" ? value : (f.defaultBool ?? false);
    } else if (f.type === "lines") {
      draft[f.key] = Array.isArray(value) ? value.join("\n") : "";
    } else {
      draft[f.key] = typeof value === "string" ? value : "";
    }
  }
  return draft;
}

function fromDraft(fields: FieldConfig[], draft: Draft): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const val = draft[f.key];
    if (f.type === "checkbox") {
      out[f.key] = Boolean(val);
    } else if (f.type === "lines") {
      out[f.key] = String(val ?? "")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
    } else {
      out[f.key] = String(val ?? "").trim();
    }
  }
  return out;
}

function summarize(kind: LibraryKind, item: Record<string, unknown>): { title: string; meta: string; badge?: string } {
  const text = (k: string) => (typeof item[k] === "string" ? (item[k] as string) : "");
  const bullets = Array.isArray(item.bullets) ? item.bullets.length : 0;
  const dates = [text("startDate"), text("endDate")].filter(Boolean).join(" – ");
  switch (kind) {
    case "experience": {
      const exp = item as unknown as LibraryExperienceItem;
      return {
        title: [exp.role, exp.company].filter(Boolean).join(" · ") || "Untitled",
        meta: [dates, `${bullets} points`, exp.technologies].filter(Boolean).join(" · "),
      };
    }
    case "project": {
      const proj = item as unknown as LibraryProjectItem;
      return {
        title: proj.name || "Untitled",
        meta: [proj.technologies, `${bullets} points`].filter(Boolean).join(" · "),
      };
    }
    case "education": {
      const edu = item as unknown as LibraryEducationItem;
      return {
        title: [edu.degree, edu.institution].filter(Boolean).join(" · ") || "Untitled",
        meta: [dates, edu.gpa ? `GPA ${edu.gpa}` : ""].filter(Boolean).join(" · "),
        badge: edu.isBase !== false ? "Base" : undefined,
      };
    }
    case "skill": {
      const sk = item as unknown as LibrarySkillItem;
      return { title: sk.category || "Untitled", meta: sk.skills };
    }
    case "certification": {
      const cert = item as unknown as LibraryCertificationItem;
      return {
        title: [cert.name, cert.issuer].filter(Boolean).join(" · ") || "Untitled",
        meta: [cert.date, cert.credentialId ? `ID: ${cert.credentialId}` : "", cert.skills].filter(Boolean).join(" · "),
      };
    }
    case "custom": {
      const c = item as unknown as LibraryCustomItem;
      return {
        title: [c.sectionTitle, c.title].filter(Boolean).join(": ") || "Untitled",
        meta: [c.subtitle, c.date, bullets > 0 ? `${bullets} points` : ""].filter(Boolean).join(" · "),
      };
    }
  }
}

function FieldInputs({
  fields,
  draft,
  onChange,
  idPrefix,
}: {
  fields: FieldConfig[];
  draft: Draft;
  onChange: (key: string, value: string | boolean) => void;
  idPrefix: string;
}) {
  return (
    <>
      {fields.map((f) => {
        const id = `${idPrefix}-${f.key}`;
        if (f.type === "checkbox") {
          return (
            <label className="check-row" key={f.key} htmlFor={id}>
              <input
                id={id}
                type="checkbox"
                checked={Boolean(draft[f.key])}
                onChange={(e) => onChange(f.key, e.target.checked)}
              />
              <span>{f.label}</span>
            </label>
          );
        }
        return (
          <div className="field" key={f.key}>
            <label htmlFor={id}>{f.label}</label>
            {f.type === "text" ? (
              <input
                id={id}
                type="text"
                value={String(draft[f.key] ?? "")}
                placeholder={f.placeholder}
                onChange={(e) => onChange(f.key, e.target.value)}
              />
            ) : (
              <textarea
                id={id}
                rows={f.type === "lines" ? 6 : 3}
                value={String(draft[f.key] ?? "")}
                placeholder={f.placeholder}
                onChange={(e) => onChange(f.key, e.target.value)}
              />
            )}
            {f.hint && <p className="field-hint">{f.hint}</p>}
          </div>
        );
      })}
    </>
  );
}

function summarizeVariation(v: PersonalVariation): string {
  const parts = [v.title, v.location, v.email, v.phone].filter((s) => s && s.trim());
  return parts.length > 0 ? parts.join(" · ") : "Inherits base details";
}

function PersonalTab({
  personStore,
  onSaveBase,
  onSaveVariation,
  onDeleteVariation,
}: {
  personStore: PersonStore;
  onSaveBase: (next: ResumePersonalInfo) => Promise<void>;
  onSaveVariation: (v: Omit<PersonalVariation, "id"> & { id?: string }) => Promise<PersonalVariation>;
  onDeleteVariation: (id: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(PERSONAL_FIELDS, personStore.base));
  const [status, setStatus] = useState<string | null>(null);
  const [editingVar, setEditingVar] = useState<{ id?: string; draft: Draft } | null>(null);
  const [confirmVar, setConfirmVar] = useState<string | null>(null);
  const [varError, setVarError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(toDraft(PERSONAL_FIELDS, personStore.base));
  }, [personStore.base]);

  const saveBase = async () => {
    setStatus(null);
    try {
      await onSaveBase(fromDraft(PERSONAL_FIELDS, draft) as unknown as ResumePersonalInfo);
      setStatus("Saved. New resumes use these details.");
    } catch (err) {
      setStatus(String(err));
    }
  };

  const saveVariation = async () => {
    if (!editingVar) return;
    setVarError(null);
    try {
      const payload = fromDraft(VARIATION_FIELDS, editingVar.draft) as unknown as Omit<PersonalVariation, "id">;
      await onSaveVariation({ ...payload, id: editingVar.id });
      setEditingVar(null);
    } catch (err) {
      setVarError(String(err));
    }
  };

  if (editingVar) {
    return (
      <div className="details-pane">
        <h3>{editingVar.id ? "Edit personal variation" : "New personal variation"}</h3>
        <p className="muted">Fill only the fields that differ from your base personal details.</p>
        <FieldInputs
          fields={VARIATION_FIELDS}
          draft={editingVar.draft}
          idPrefix="pv"
          onChange={(k, v) => setEditingVar((curr) => (curr ? { ...curr, draft: { ...curr.draft, [k]: v } } : curr))}
        />
        {varError && (
          <p className="setup-error" role="alert">
            {varError}
          </p>
        )}
        <div className="setup-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={saveVariation}
            disabled={!String(editingVar.draft.label ?? "").trim()}
          >
            Save variation
          </button>
          <button type="button" className="btn" onClick={() => { setEditingVar(null); setVarError(null); }}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="details-pane">
      <p className="muted">Your base personal details stay shared across resumes unless a variation or profile overrides them.</p>
      <FieldInputs
        fields={PERSONAL_FIELDS}
        draft={draft}
        idPrefix="person"
        onChange={(k, v) => setDraft((d) => ({ ...d, [k]: v }))}
      />
      <div className="setup-actions">
        <button type="button" className="btn btn-primary" onClick={saveBase} disabled={!String(draft.name ?? "").trim()}>
          Save personal details
        </button>
      </div>
      {status && (
        <p className="update-status" role="status">
          {status}
        </p>
      )}

      <hr className="details-divider" />

      <div className="details-pane-head">
        <div>
          <h3>Personal variations</h3>
          <p className="muted">
            Alternate contact info, locations, links, or summaries for specific job types (e.g. Remote, Academic, Freelance).
          </p>
        </div>
        <button
          type="button"
          className="btn btn-small"
          onClick={() => setEditingVar({ draft: toDraft(VARIATION_FIELDS, {}) })}
        >
          Add variation
        </button>
      </div>

      {personStore.variations.length === 0 ? (
        <p className="muted">No personal variations saved yet.</p>
      ) : (
        <ul className="item-list" aria-label="Personal variations">
          {personStore.variations.map((v) => (
            <li key={v.id} className="item-row">
              <div className="item-text">
                <span className="item-title">{v.label}</span>
                <span className="item-meta">{summarizeVariation(v)}</span>
              </div>
              <div className="item-actions">
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => setEditingVar({ id: v.id, draft: toDraft(VARIATION_FIELDS, v) })}
                  aria-label={`Edit ${v.label}`}
                >
                  Edit
                </button>
                {confirmVar === v.id ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-small btn-danger"
                      onClick={async () => {
                        setConfirmVar(null);
                        await onDeleteVariation(v.id);
                      }}
                    >
                      Confirm delete
                    </button>
                    <button type="button" className="btn btn-small" onClick={() => setConfirmVar(null)}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() => setConfirmVar(v.id)}
                    aria-label={`Delete ${v.label}`}
                  >
                    Delete
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ItemsTab({
  kind,
  library,
  onSave,
  onDelete,
}: {
  kind: LibraryKind;
  library: Library;
  onSave: (kind: LibraryKind, id: string | null, fields: Record<string, unknown>) => Promise<unknown>;
  onDelete: (id: string) => Promise<void>;
}) {
  const config = ITEM_FIELDS[kind];
  const items = library[kind] as unknown as ({ id: string } & Record<string, unknown>)[];
  const [editing, setEditing] = useState<{ id: string | null; draft: Draft } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const requiredMissing = editing ? config.required.some((k) => !String(editing.draft[k] ?? "").trim()) : true;

  const save = async () => {
    if (!editing) return;
    setError(null);
    try {
      await onSave(kind, editing.id, fromDraft(config.fields, editing.draft));
      setEditing(null);
    } catch (err) {
      setError(String(err));
    }
  };
  const remove = async (id: string) => {
    setConfirming(null);
    try {
      await onDelete(id);
    } catch (err) {
      setError(String(err));
    }
  };

  if (editing) {
    return (
      <div className="details-pane">
        <h3>{editing.id ? `Edit ${config.singular}` : `Add ${config.singular}`}</h3>
        <FieldInputs
          fields={config.fields}
          draft={editing.draft}
          idPrefix={`item-${kind}`}
          onChange={(k, v) => setEditing((e) => (e ? { ...e, draft: { ...e.draft, [k]: v } } : e))}
        />
        {error && (
          <p className="setup-error" role="alert">
            {error}
          </p>
        )}
        <div className="setup-actions">
          <button type="button" className="btn btn-primary" onClick={save} disabled={requiredMissing}>
            Save
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setEditing(null);
              setError(null);
            }}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="details-pane">
      <div className="details-pane-head">
        <p className="muted">
          {items.length === 0
            ? `No ${config.singular}s yet. Add them here once and reuse them on any resume.`
            : kind === "education"
              ? `${items.length} saved. Entries marked Base are included on all jobs by default.`
              : `${items.length} saved. Choose which ones go on each resume in Profiles or when tailoring.`}
        </p>
        <button
          type="button"
          className="btn btn-primary btn-small"
          onClick={() => setEditing({ id: null, draft: toDraft(config.fields, {}) })}
        >
          Add {config.singular}
        </button>
      </div>
      {error && (
        <p className="setup-error" role="alert">
          {error}
        </p>
      )}
      <ul className="item-list" aria-label={`Saved ${config.singular}s`}>
        {items.map((item) => {
          const { title, meta, badge } = summarize(kind, item);
          return (
            <li key={item.id} className="item-row">
              <div className="item-text">
                <span className="item-title">
                  {title}
                  {badge && <span className="tag">{badge}</span>}
                </span>
                {meta && <span className="item-meta">{meta}</span>}
              </div>
              <div className="item-actions">
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => setEditing({ id: item.id, draft: toDraft(config.fields, item) })}
                  aria-label={`Edit ${title}`}
                >
                  Edit
                </button>
                {confirming === item.id ? (
                  <>
                    <button type="button" className="btn btn-small btn-danger" onClick={() => remove(item.id)}>
                      Confirm delete
                    </button>
                    <button type="button" className="btn btn-small" onClick={() => setConfirming(null)}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() => setConfirming(item.id)}
                    aria-label={`Delete ${title}`}
                  >
                    Delete
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

type IdListKey = "experienceIds" | "projectIds" | "educationIds" | "skillIds" | "certificationIds" | "customIds";

const SECTIONS: { kind: LibraryKind; key: IdListKey; label: string }[] = [
  { kind: "experience", key: "experienceIds", label: "Experience" },
  { kind: "project", key: "projectIds", label: "Projects" },
  { kind: "education", key: "educationIds", label: "Education" },
  { kind: "skill", key: "skillIds", label: "Skills" },
  { kind: "certification", key: "certificationIds", label: "Certifications" },
  { kind: "custom", key: "customIds", label: "Additional" },
];

function ProfilesTab({
  profiles,
  library,
  variations,
  onSave,
  onDelete,
  onLoadProfile,
  editRequest,
  onClearEditRequest,
}: {
  profiles: Profile[];
  library: Library;
  variations: PersonalVariation[];
  onSave: (id: string | null, name: string, spec: ProfileSpec) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onLoadProfile?: (profile: Profile) => void;
  editRequest?: { mode: "new"; variationId?: string } | { mode: "edit"; profileId: string } | null;
  onClearEditRequest?: () => void;
}) {
  const [editing, setEditing] = useState<{ id: string | null; name: string; spec: ProfileSpec } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [expandedItem, setExpandedItem] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);

  const startNew = (variationId?: string) => {
    setExpandedItem({});
    const baseSpec = defaultProfileSpec(library);
    setEditing({
      id: null,
      name: "",
      spec: variationId ? { ...baseSpec, personalVariationId: variationId } : baseSpec,
    });
  };

  useEffect(() => {
    if (!editRequest) return;
    if (editRequest.mode === "new") {
      startNew(editRequest.variationId);
    } else {
      const found = profiles.find((p) => p.id === editRequest.profileId);
      if (found) {
        setExpandedItem({});
        setEditing({
          id: found.id,
          name: found.name,
          spec: {
            personalVariationId: found.personalVariationId,
            headline: found.headline,
            summary: found.summary,
            experienceIds: found.experienceIds,
            projectIds: found.projectIds,
            educationIds: found.educationIds,
            skillIds: found.skillIds,
            certificationIds: found.certificationIds ?? [],
            customIds: found.customIds ?? [],
            bulletPicks: found.bulletPicks,
            skillPicks: found.skillPicks,
          },
        });
      }
    }
    onClearEditRequest?.();
  }, [editRequest]);

  const toggle = (key: IdListKey, id: string) =>
    setEditing((e) => {
      if (!e) return e;
      const ids = e.spec[key] ?? [];
      return { ...e, spec: { ...e.spec, [key]: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id] } };
    });

  const toggleBullet = (itemId: string, totalBullets: number, bulletIdx: number) =>
    setEditing((e) => {
      if (!e) return e;
      const current = e.spec.bulletPicks?.[itemId] ?? Array.from({ length: totalBullets }, (_, i) => i);
      const next = current.includes(bulletIdx)
        ? current.filter((i) => i !== bulletIdx)
        : [...current, bulletIdx].sort((a, b) => a - b);
      const nextMap = { ...(e.spec.bulletPicks ?? {}), [itemId]: next };
      if (next.length === totalBullets) delete nextMap[itemId];
      return {
        ...e,
        spec: {
          ...e.spec,
          bulletPicks: Object.keys(nextMap).length > 0 ? nextMap : undefined,
        },
      };
    });

  const toggleSkillToken = (groupId: string, allSkills: string[], token: string) =>
    setEditing((e) => {
      if (!e) return e;
      const current = e.spec.skillPicks?.[groupId] ?? allSkills;
      const next = current.includes(token)
        ? current.filter((s) => s !== token)
        : allSkills.filter((s) => s === token || current.includes(s));
      const nextMap = { ...(e.spec.skillPicks ?? {}), [groupId]: next };
      if (next.length === allSkills.length) delete nextMap[groupId];
      return {
        ...e,
        spec: {
          ...e.spec,
          skillPicks: Object.keys(nextMap).length > 0 ? nextMap : undefined,
        },
      };
    });

  const save = async () => {
    if (!editing) return;
    setError(null);
    try {
      await onSave(editing.id, editing.name.trim(), editing.spec);
      setEditing(null);
    } catch (err) {
      setError(String(err));
    }
  };

  if (editing) {
    return (
      <div className="details-pane">
        <h3>{editing.id ? "Edit profile" : "New profile"}</h3>
        <div className="field">
          <label htmlFor="profile-name">Profile name</label>
          <input
            id="profile-name"
            type="text"
            value={editing.name}
            placeholder="Backend engineer"
            maxLength={100}
            onChange={(e) => setEditing({ ...editing, name: e.target.value })}
          />
        </div>
        {variations.length > 0 && (
          <div className="field">
            <label htmlFor="profile-variation">Personal details variation</label>
            <select
              id="profile-variation"
              value={editing.spec.personalVariationId ?? ""}
              onChange={(e) =>
                setEditing({
                  ...editing,
                  spec: { ...editing.spec, personalVariationId: e.target.value || undefined },
                })
              }
            >
              <option value="">Base personal details</option>
              {variations.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="profile-headline">Headline</label>
          <input
            id="profile-headline"
            type="text"
            value={editing.spec.headline}
            placeholder="Backend Engineer"
            onChange={(e) => setEditing({ ...editing, spec: { ...editing.spec, headline: e.target.value } })}
          />
        </div>
        <div className="field">
          <label htmlFor="profile-summary">Summary</label>
          <textarea
            id="profile-summary"
            rows={3}
            value={editing.spec.summary}
            onChange={(e) => setEditing({ ...editing, spec: { ...editing.spec, summary: e.target.value } })}
          />
        </div>
        {SECTIONS.map(({ kind, key, label }) => {
          const items = library[kind] as unknown as ({ id: string } & Record<string, unknown>)[];
          const selectedIds = editing.spec[key] ?? [];
          return (
            <fieldset className="choice-group" key={kind}>
              <legend>{label}</legend>
              {items.length === 0 && <p className="muted">Nothing saved yet. Add some in the {label} tab.</p>}
              {items.map((item) => {
                const { title, badge } = summarize(kind, item);
                const checked = selectedIds.includes(item.id);
                const bullets = Array.isArray(item.bullets) ? (item.bullets as string[]) : [];
                const skillTokens =
                  kind === "skill"
                    ? String(item.skills ?? "")
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean)
                    : [];
                const canTailorSub = checked && ((kind !== "custom" && bullets.length > 0) || skillTokens.length > 1);
                const isExpanded = !!expandedItem[item.id];
                const chosenBullets = editing.spec.bulletPicks?.[item.id] ?? bullets.map((_, i) => i);
                const chosenSkills = editing.spec.skillPicks?.[item.id] ?? skillTokens;

                return (
                  <div key={item.id} className="profile-item-block">
                    <div className="profile-item-row">
                      <label className="check-row">
                        <input type="checkbox" checked={checked} onChange={() => toggle(key, item.id)} />
                        <span>
                          {title}
                          {badge && <span className="tag">{badge}</span>}
                        </span>
                      </label>
                      {canTailorSub && (
                        <button
                          type="button"
                          className="link-button"
                          onClick={() => setExpandedItem((prev) => ({ ...prev, [item.id]: !prev[item.id] }))}
                        >
                          {kind === "skill"
                            ? `${isExpanded ? "Hide" : "Pick"} skills (${chosenSkills.length}/${skillTokens.length})`
                            : `${isExpanded ? "Hide" : "Pick"} bullets (${chosenBullets.length}/${bullets.length})`}
                        </button>
                      )}
                    </div>
                    {canTailorSub && isExpanded && kind !== "skill" && (
                      <div className="profile-subchoices">
                        {bullets.map((b, idx) => (
                          <label className="check-row check-subrow" key={idx}>
                            <input
                              type="checkbox"
                              checked={chosenBullets.includes(idx)}
                              onChange={() => toggleBullet(item.id, bullets.length, idx)}
                            />
                            <span>{b}</span>
                          </label>
                        ))}
                      </div>
                    )}
                    {canTailorSub && isExpanded && kind === "skill" && (
                      <div className="profile-subchoices profile-skill-chips">
                        {skillTokens.map((tok) => (
                          <label className="check-row check-chip" key={tok}>
                            <input
                              type="checkbox"
                              checked={chosenSkills.includes(tok)}
                              onChange={() => toggleSkillToken(item.id, skillTokens, tok)}
                            />
                            <span>{tok}</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </fieldset>
          );
        })}
        {error && (
          <p className="setup-error" role="alert">
            {error}
          </p>
        )}
        <div className="setup-actions">
          <button type="button" className="btn btn-primary" onClick={save} disabled={!editing.name.trim()}>
            Save profile
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setEditing(null);
              setError(null);
            }}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="details-pane">
      <div className="details-pane-head">
        <p className="muted">
          A profile is a saved resume preset for a specific kind of job (like Backend or Frontend). It remembers which contact details, headline, summary, entries, and bullets to include.
        </p>
        <button type="button" className="btn btn-primary btn-small" onClick={() => startNew()}>
          New profile
        </button>
      </div>
      {error && (
        <p className="setup-error" role="alert">
          {error}
        </p>
      )}
      <ul className="item-list" aria-label="Profiles">
        {profiles.map((p) => {
          const variation = p.personalVariationId
            ? variations.find((v) => v.id === p.personalVariationId)?.label
            : undefined;
          const meta = [p.headline || "No headline", variation ? `Personal: ${variation}` : ""].filter(Boolean).join(" · ");
          return (
            <li key={p.id} className="item-row">
              <div className="item-text">
                <span className="item-title">{p.name}</span>
                <span className="item-meta">{meta}</span>
              </div>
              <div className="item-actions">
                {onLoadProfile && (
                  <button
                    type="button"
                    className="btn btn-primary btn-small"
                    onClick={() => onLoadProfile(p)}
                    aria-label={`Load ${p.name} into resume`}
                  >
                    Load into resume
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => {
                    setExpandedItem({});
                    setEditing({
                      id: p.id,
                      name: p.name,
                      spec: {
                        personalVariationId: p.personalVariationId,
                        headline: p.headline,
                        summary: p.summary,
                        experienceIds: p.experienceIds,
                        projectIds: p.projectIds,
                        educationIds: p.educationIds,
                        skillIds: p.skillIds,
                        certificationIds: p.certificationIds ?? [],
                        customIds: p.customIds ?? [],
                        bulletPicks: p.bulletPicks,
                        skillPicks: p.skillPicks,
                      },
                    });
                  }}
                  aria-label={`Edit ${p.name}`}
                >
                  Edit
                </button>
                {confirming === p.id ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-small btn-danger"
                      onClick={async () => {
                        setConfirming(null);
                        try {
                          await onDelete(p.id);
                        } catch (err) {
                          setError(String(err));
                        }
                      }}
                    >
                      Confirm delete
                    </button>
                    <button type="button" className="btn btn-small" onClick={() => setConfirming(null)}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() => setConfirming(p.id)}
                    aria-label={`Delete ${p.name}`}
                  >
                    Delete
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function DetailsManager({ currentDocumentTitle, onApplyToResume, onClose }: DetailsManagerProps) {
  const details = useDetails();
  const [tab, setTab] = useState<Tab>("personal");
  const [selectedSource, setSelectedSource] = useState<string>("all");
  const [profileEditRequest, setProfileEditRequest] = useState<
    { mode: "new"; variationId?: string } | { mode: "edit"; profileId: string } | null
  >(null);
  const dialogRef = useDialog<HTMLDivElement>(onClose);

  const isEmpty =
    !details.person.name && Object.values(details.library).every((items) => items.length === 0);

  const selectedProfile = details.profiles.find((p) => p.id === selectedSource) ?? null;

  const loadIntoResume = (sourceValue: string) => {
    if (!onApplyToResume) return;
    let spec: ProfileSpec;
    if (sourceValue === "all") {
      spec = defaultProfileSpec(details.library);
    } else if (sourceValue.startsWith("var:")) {
      spec = {
        ...defaultProfileSpec(details.library),
        personalVariationId: sourceValue.slice(4),
      };
    } else {
      const profile = details.profiles.find((p) => p.id === sourceValue);
      if (!profile) return;
      spec = {
        personalVariationId: profile.personalVariationId,
        headline: profile.headline,
        summary: profile.summary,
        experienceIds: profile.experienceIds,
        projectIds: profile.projectIds,
        educationIds: profile.educationIds,
        skillIds: profile.skillIds,
        certificationIds: profile.certificationIds ?? [],
        customIds: profile.customIds ?? [],
        bulletPicks: profile.bulletPicks,
        skillPicks: profile.skillPicks,
      };
    }
    const built = buildResumeData(details.personStore, details.library, spec);
    onApplyToResume(built);
    onClose();
  };

  return (
    <div className="dialog-backdrop">
      <div
        ref={dialogRef}
        className="dialog dialog-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="details-title"
        tabIndex={-1}
      >
        <div className="dialog-head">
          <h2 id="details-title">My details</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
            <IconX size={18} />
          </button>
        </div>

        <div className="dialog-body details-body">
          {details.error && (
            <p className="setup-error" role="alert">
              {details.error}
            </p>
          )}
          {isEmpty && !details.loading && (
            <p className="muted">
              Enter your details once and reuse them across resumes. Create profiles to save different variations for different jobs.
            </p>
          )}
          {!isEmpty && !details.loading && (
            <div className="profile-bar">
              <label htmlFor="details-profile-select">Profile</label>
              <select
                id="details-profile-select"
                value={selectedSource}
                onChange={(e) => setSelectedSource(e.target.value)}
              >
                <option value="all">All saved details</option>
                {details.personStore.variations.map((v) => (
                  <option key={`var-${v.id}`} value={`var:${v.id}`}>
                    All saved details — {v.label}
                  </option>
                ))}
                {details.profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <div className="profile-bar-actions">
                {selectedProfile ? (
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() => {
                      setTab("profiles");
                      setProfileEditRequest({ mode: "edit", profileId: selectedProfile.id });
                    }}
                  >
                    Edit profile
                  </button>
                ) : (
                  tab !== "profiles" && (
                    <button
                      type="button"
                      className="btn btn-small"
                      onClick={() => {
                        setTab("profiles");
                        setProfileEditRequest({
                          mode: "new",
                          variationId: selectedSource.startsWith("var:") ? selectedSource.slice(4) : undefined,
                        });
                      }}
                    >
                      New profile
                    </button>
                  )
                )}
                {onApplyToResume && (
                  <button
                    type="button"
                    className="btn btn-primary btn-small"
                    onClick={() => loadIntoResume(selectedSource)}
                    title={
                      currentDocumentTitle
                        ? `Load this profile into "${currentDocumentTitle}"`
                        : "Load this profile into the current resume"
                    }
                    data-testid="btn-load-profile"
                  >
                    Load into resume
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="tab-bar" role="tablist" aria-label="My details sections">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={`tab ${tab === t.id ? "selected" : ""}`}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          {details.loading ? (
            <p className="muted" role="status">
              Loading…
            </p>
          ) : tab === "personal" ? (
            <PersonalTab
              personStore={details.personStore}
              onSaveBase={details.savePerson}
              onSaveVariation={details.savePersonalVariation}
              onDeleteVariation={details.deletePersonalVariation}
            />
          ) : tab === "profiles" ? (
            <ProfilesTab
              profiles={details.profiles}
              library={details.library}
              variations={details.personStore.variations}
              onSave={details.saveProfile}
              onDelete={details.deleteProfile}
              onLoadProfile={onApplyToResume ? (p) => loadIntoResume(p.id) : undefined}
              editRequest={profileEditRequest}
              onClearEditRequest={() => setProfileEditRequest(null)}
            />
          ) : (
            <ItemsTab
              key={tab}
              kind={tab}
              library={details.library}
              onSave={details.saveItem}
              onDelete={details.deleteItem}
            />
          )}
        </div>

        <div className="dialog-foot">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

export default DetailsManager;
