import {
  Library,
  LibraryCertificationItem,
  LibraryCustomItem,
  LibraryEducationItem,
  LibraryExperienceItem,
  LibraryKind,
  LibraryProjectItem,
  LibraryRow,
  LibrarySkillItem,
  PersonalVariation,
  PersonStore,
  Profile,
  ProfileRow,
  ProfileSpec,
  ResumeCustomSection,
  ResumeData,
  ResumeEducationItem,
  ResumeExperienceItem,
  ResumePersonalInfo,
  ResumeProjectItem,
  ResumeSkillItem,
} from "../types";
import { createId, getEmptyResumeData } from "./templateEngine";

export type LibraryItemUnion =
  | LibraryExperienceItem
  | LibraryProjectItem
  | LibraryEducationItem
  | LibrarySkillItem
  | LibraryCertificationItem
  | LibraryCustomItem;

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const optStr = (value: unknown): string | undefined => {
  const s = str(value).trim();
  return s ? s : undefined;
};
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

function parseObject(json: string | null | undefined): Record<string, unknown> {
  if (!json) return {};
  try {
    const value = JSON.parse(json);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export const emptyLibrary = (): Library => ({
  experience: [],
  project: [],
  education: [],
  skill: [],
  certification: [],
  custom: [],
});

export function parsePerson(json: string | null | undefined): ResumePersonalInfo {
  const raw = parseObject(json);
  return {
    name: str(raw.name),
    title: str(raw.title),
    email: str(raw.email),
    phone: str(raw.phone),
    location: str(raw.location),
    website: str(raw.website),
    linkedin: str(raw.linkedin),
    github: str(raw.github),
    summary: str(raw.summary),
  };
}

export function parsePersonalVariations(rawVariations: unknown): PersonalVariation[] {
  if (!Array.isArray(rawVariations)) return [];
  return rawVariations
    .filter((v): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v))
    .map((v, idx) => ({
      id: str(v.id) || `pv-${idx + 1}`,
      label: str(v.label) || "Variation",
      name: optStr(v.name),
      title: optStr(v.title),
      email: optStr(v.email),
      phone: optStr(v.phone),
      location: optStr(v.location),
      website: optStr(v.website),
      linkedin: optStr(v.linkedin),
      github: optStr(v.github),
      summary: optStr(v.summary),
      notes: optStr(v.notes),
    }));
}

export function parsePersonStore(json: string | null | undefined): PersonStore {
  const raw = parseObject(json);
  return {
    base: parsePerson(json),
    variations: parsePersonalVariations(raw.variations),
  };
}

export function serializePersonStore(base: ResumePersonalInfo, variations: PersonalVariation[]): string {
  const cleanVariations = variations.map((v) => ({
    id: v.id,
    label: v.label.trim(),
    ...(v.name?.trim() ? { name: v.name.trim() } : {}),
    ...(v.title?.trim() ? { title: v.title.trim() } : {}),
    ...(v.email?.trim() ? { email: v.email.trim() } : {}),
    ...(v.phone?.trim() ? { phone: v.phone.trim() } : {}),
    ...(v.location?.trim() ? { location: v.location.trim() } : {}),
    ...(v.website?.trim() ? { website: v.website.trim() } : {}),
    ...(v.linkedin?.trim() ? { linkedin: v.linkedin.trim() } : {}),
    ...(v.github?.trim() ? { github: v.github.trim() } : {}),
    ...(v.summary?.trim() ? { summary: v.summary.trim() } : {}),
    ...(v.notes?.trim() ? { notes: v.notes.trim() } : {}),
  }));
  return JSON.stringify(cleanVariations.length > 0 ? { ...base, variations: cleanVariations } : base);
}

/** Resolves effective personal details from base + optional variation + optional headline/summary. */
export function resolvePersonal(
  base: ResumePersonalInfo,
  variations: PersonalVariation[],
  variationId?: string,
  overrides?: { headline?: string; summary?: string }
): ResumePersonalInfo {
  const variation = variationId ? variations.find((v) => v.id === variationId) : undefined;
  const pick = (vVal: string | undefined, bVal: string | undefined) => (vVal && vVal.trim() ? vVal : bVal || "");
  const merged: ResumePersonalInfo = {
    name: pick(variation?.name, base.name),
    title: pick(variation?.title, base.title),
    email: pick(variation?.email, base.email),
    phone: pick(variation?.phone, base.phone),
    location: pick(variation?.location, base.location),
    website: pick(variation?.website, base.website),
    linkedin: pick(variation?.linkedin, base.linkedin),
    github: pick(variation?.github, base.github),
    summary: pick(variation?.summary, base.summary),
  };
  if (overrides?.headline && overrides.headline.trim()) {
    merged.title = overrides.headline.trim();
  }
  if (overrides?.summary && overrides.summary.trim()) {
    merged.summary = overrides.summary.trim();
  }
  return merged;
}

export function parseItem(kind: LibraryKind, id: string, json: string): LibraryItemUnion {
  const raw = parseObject(json);
  switch (kind) {
    case "experience":
      return {
        id,
        role: str(raw.role),
        company: str(raw.company),
        location: str(raw.location),
        startDate: str(raw.startDate),
        endDate: str(raw.endDate),
        bullets: strings(raw.bullets),
        ...(optStr(raw.employmentType) ? { employmentType: optStr(raw.employmentType) } : {}),
        ...(optStr(raw.technologies) ? { technologies: optStr(raw.technologies) } : {}),
        ...(optStr(raw.tags) ? { tags: optStr(raw.tags) } : {}),
        ...(optStr(raw.notes) ? { notes: optStr(raw.notes) } : {}),
      };
    case "project":
      return {
        id,
        name: str(raw.name),
        technologies: str(raw.technologies),
        link: str(raw.link),
        bullets: strings(raw.bullets),
        ...(optStr(raw.role) ? { role: optStr(raw.role) } : {}),
        ...(optStr(raw.startDate) ? { startDate: optStr(raw.startDate) } : {}),
        ...(optStr(raw.endDate) ? { endDate: optStr(raw.endDate) } : {}),
        ...(optStr(raw.tags) ? { tags: optStr(raw.tags) } : {}),
        ...(optStr(raw.notes) ? { notes: optStr(raw.notes) } : {}),
      };
    case "education":
      return {
        id,
        degree: str(raw.degree),
        institution: str(raw.institution),
        location: str(raw.location),
        startDate: str(raw.startDate),
        endDate: str(raw.endDate),
        details: str(raw.details),
        isBase: raw.isBase === undefined ? true : Boolean(raw.isBase),
        ...(optStr(raw.gpa) ? { gpa: optStr(raw.gpa) } : {}),
        ...(optStr(raw.honors) ? { honors: optStr(raw.honors) } : {}),
        ...(optStr(raw.coursework) ? { coursework: optStr(raw.coursework) } : {}),
        ...(optStr(raw.tags) ? { tags: optStr(raw.tags) } : {}),
      };
    case "skill":
      return {
        id,
        category: str(raw.category),
        skills: str(raw.skills),
        ...(optStr(raw.tags) ? { tags: optStr(raw.tags) } : {}),
        ...(optStr(raw.notes) ? { notes: optStr(raw.notes) } : {}),
      };
    case "certification":
      return {
        id,
        name: str(raw.name),
        issuer: str(raw.issuer),
        date: str(raw.date),
        expiryDate: str(raw.expiryDate),
        credentialId: str(raw.credentialId),
        link: str(raw.link),
        skills: str(raw.skills),
        notes: str(raw.notes),
      };
    case "custom":
      return {
        id,
        sectionTitle: str(raw.sectionTitle),
        title: str(raw.title),
        subtitle: str(raw.subtitle),
        date: str(raw.date),
        description: str(raw.description),
        bullets: strings(raw.bullets),
        tags: str(raw.tags),
      };
  }
}

export function parseLibrary(rows: LibraryRow[]): Library {
  const library = emptyLibrary();
  if (!Array.isArray(rows)) return library;
  for (const row of rows) {
    if (row.kind in library) {
      (library[row.kind] as LibraryItemUnion[]).push(parseItem(row.kind, row.id, row.data));
    }
  }
  library.experience = sortByRecency(library.experience);
  library.education = sortByRecency(library.education);
  return library;
}

/** The JSON stored for an item: everything except its id. */
export function serializeItem(item: LibraryItemUnion): string {
  const { id: _id, ...rest } = item;
  return JSON.stringify(rest);
}

function parseBulletPicks(raw: unknown): Record<string, number[]> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, number[]> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(val)) {
      out[key] = val.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseSkillPicks(raw: unknown): Record<string, string[]> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string[]> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(val)) {
      out[key] = val.filter((s): s is string => typeof s === "string");
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function parseProfile(row: ProfileRow): Profile {
  const raw = parseObject(row.data);
  const bulletPicks = parseBulletPicks(raw.bulletPicks);
  const skillPicks = parseSkillPicks(raw.skillPicks);
  return {
    id: row.id,
    name: row.name,
    ...(optStr(raw.personalVariationId) ? { personalVariationId: optStr(raw.personalVariationId) } : {}),
    headline: str(raw.headline),
    summary: str(raw.summary),
    experienceIds: strings(raw.experienceIds),
    projectIds: strings(raw.projectIds),
    educationIds: strings(raw.educationIds),
    skillIds: strings(raw.skillIds),
    certificationIds: strings(raw.certificationIds),
    customIds: strings(raw.customIds),
    ...(bulletPicks ? { bulletPicks } : {}),
    ...(skillPicks ? { skillPicks } : {}),
  };
}

export const serializeProfile = (spec: ProfileSpec): string => JSON.stringify(spec);

// ---------------------------------------------------------------------------
// Ordering: resumes list the most recent role first.
// ---------------------------------------------------------------------------

interface DatedItem {
  startDate?: string;
  endDate?: string;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const PRESENT = /^(present|current|now|ongoing|today)$/i;

/** Months since year 0 for strings like "Jan 2022", "01/2022" or "2022"; null if unreadable. */
export function dateValue(text: string | undefined): number | null {
  const value = (text ?? "").trim();
  const year = /(19|20)\d{2}/.exec(value);
  if (!year) return null;
  const lower = value.toLowerCase();
  let month = MONTHS.findIndex((m) => lower.includes(m));
  if (month < 0) {
    const numeric = /(?:^|\D)(\d{1,2})\s*[/.-]\s*(?:19|20)\d{2}/.exec(value);
    month = numeric ? Math.min(Math.max(Number(numeric[1]), 1), 12) - 1 : 0;
  }
  return Number(year[0]) * 12 + month;
}

function endValue(item: DatedItem): number {
  const end = (item.endDate ?? "").trim();
  if (end === "" || PRESENT.test(end)) return Number.MAX_SAFE_INTEGER;
  return dateValue(end) ?? 0;
}

/** Newest first: still-running roles lead, then by end date, then start date. */
export function sortByRecency<T extends DatedItem>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const byEnd = endValue(b) - endValue(a);
    return byEnd !== 0 ? byEnd : (dateValue(b.startDate) ?? 0) - (dateValue(a.startDate) ?? 0);
  });
}

// ---------------------------------------------------------------------------
// Profiles -> resumes
// ---------------------------------------------------------------------------

export function defaultProfileSpec(library: Library): ProfileSpec {
  const baseEdu = library.education.filter((e) => e.isBase !== false).map((i) => i.id);
  return {
    headline: "",
    summary: "",
    experienceIds: library.experience.map((i) => i.id),
    projectIds: library.project.map((i) => i.id),
    educationIds: baseEdu.length > 0 ? baseEdu : library.education.map((i) => i.id),
    skillIds: library.skill.map((i) => i.id),
    certificationIds: library.certification.map((i) => i.id),
    customIds: library.custom.map((i) => i.id),
  };
}

const pick = <T extends { id: string }>(items: T[], ids: string[]): T[] =>
  ids.map((id) => items.find((item) => item.id === id)).filter((item): item is T => item !== undefined);

export function composeEducationDetails(edu: LibraryEducationItem): string {
  const parts: string[] = [];
  const baseDetails = (edu.details ?? "").trim();
  const lowerDetails = baseDetails.toLowerCase();
  if (edu.honors?.trim() && !lowerDetails.includes(edu.honors.trim().toLowerCase())) {
    parts.push(edu.honors.trim());
  }
  if (edu.gpa?.trim() && !lowerDetails.includes(edu.gpa.trim().toLowerCase())) {
    parts.push(/gpa/i.test(edu.gpa) ? edu.gpa.trim() : `GPA: ${edu.gpa.trim()}`);
  }
  if (edu.coursework?.trim() && !lowerDetails.includes(edu.coursework.trim().toLowerCase())) {
    parts.push(`Coursework: ${edu.coursework.trim()}`);
  }
  if (baseDetails) parts.push(baseDetails);
  return parts.join(" · ");
}

export function formatCertificationBullet(cert: LibraryCertificationItem): string {
  const head = [cert.name.trim(), cert.issuer?.trim()].filter(Boolean).join(" — ");
  const dates = [cert.date?.trim(), cert.expiryDate?.trim() ? `Expires ${cert.expiryDate.trim()}` : ""]
    .filter(Boolean)
    .join(", ");
  const withDates = dates ? `${head} (${dates})` : head;
  const extras = [
    cert.credentialId?.trim() ? `Credential ID: ${cert.credentialId.trim()}` : "",
    cert.link?.trim() || "",
  ].filter(Boolean);
  return [withDates, ...extras].filter(Boolean).join(" · ");
}

function formatCustomItemBullets(item: LibraryCustomItem): string[] {
  const head = [item.title.trim(), item.subtitle?.trim(), item.date?.trim()].filter(Boolean).join(" · ");
  if (item.bullets.length > 0) {
    if (head && !item.bullets[0]?.includes(item.title.trim())) {
      return item.bullets.map((b, idx) => (idx === 0 ? `${head}: ${b}` : b));
    }
    return [...item.bullets];
  }
  const line = [head, item.description?.trim()].filter(Boolean).join(" — ");
  return line ? [line] : [];
}

function buildCustomSectionsFromLibrary(
  library: Library,
  certificationIds: string[],
  customIds: string[]
): ResumeCustomSection[] {
  const sections: ResumeCustomSection[] = [];
  const certs = pick(library.certification, certificationIds);
  if (certs.length > 0) {
    sections.push({
      id: createId("sec"),
      title: "Certifications",
      content: "",
      bullets: certs.map(formatCertificationBullet).filter(Boolean),
    });
  }
  const customItems = pick(library.custom, customIds);
  const grouped = new Map<string, LibraryCustomItem[]>();
  for (const item of customItems) {
    const title = item.sectionTitle.trim() || "Additional";
    const list = grouped.get(title) ?? [];
    list.push(item);
    grouped.set(title, list);
  }
  for (const [title, items] of grouped) {
    const bullets = items.flatMap(formatCustomItemBullets);
    if (bullets.length > 0) {
      sections.push({
        id: createId("sec"),
        title,
        content: "",
        bullets,
      });
    }
  }
  return sections;
}

function isPersonStore(value: ResumePersonalInfo | PersonStore): value is PersonStore {
  return "base" in value && "variations" in value;
}

/**
 * A resume's worth of data: the resolved personal info, the profile's headline and
 * summary, and copies of the chosen library entries. Copies get fresh ids so editing
 * one resume never touches the library or another resume.
 */
export function buildResumeData(
  personInput: ResumePersonalInfo | PersonStore,
  library: Library,
  spec: ProfileSpec
): ResumeData {
  const data = getEmptyResumeData();
  const base = isPersonStore(personInput) ? personInput.base : personInput;
  const variations = isPersonStore(personInput) ? personInput.variations : [];
  data.personal = resolvePersonal(base, variations, spec.personalVariationId, {
    headline: spec.headline,
    summary: spec.summary,
  });

  data.experience = pick(library.experience, spec.experienceIds).map((i): ResumeExperienceItem => {
    const picked = spec.bulletPicks?.[i.id];
    const bullets = picked
      ? picked.filter((idx) => idx >= 0 && idx < i.bullets.length).map((idx) => i.bullets[idx])
      : [...i.bullets];
    return {
      id: createId("exp"),
      role: i.role,
      company: i.company,
      location: i.location ?? "",
      startDate: i.startDate ?? "",
      endDate: i.endDate ?? "",
      bullets,
      ...(i.fields ? { fields: { ...i.fields } } : {}),
    };
  });

  data.projects = pick(library.project, spec.projectIds).map((i): ResumeProjectItem => {
    const picked = spec.bulletPicks?.[i.id];
    const bullets = picked
      ? picked.filter((idx) => idx >= 0 && idx < i.bullets.length).map((idx) => i.bullets[idx])
      : [...i.bullets];
    return {
      id: createId("proj"),
      name: i.name,
      technologies: i.technologies ?? "",
      link: i.link ?? "",
      bullets,
      ...(i.fields ? { fields: { ...i.fields } } : {}),
    };
  });

  data.education = pick(library.education, spec.educationIds).map((i): ResumeEducationItem => ({
    id: createId("edu"),
    degree: i.degree,
    institution: i.institution,
    location: i.location ?? "",
    startDate: i.startDate ?? "",
    endDate: i.endDate ?? "",
    details: composeEducationDetails(i),
    ...(i.fields ? { fields: { ...i.fields } } : {}),
  }));

  data.skills = pick(library.skill, spec.skillIds).map((i): ResumeSkillItem => {
    const picked = spec.skillPicks?.[i.id];
    return {
      id: createId("skill"),
      category: i.category,
      skills: picked ? picked.join(", ") : i.skills,
      ...(i.fields ? { fields: { ...i.fields } } : {}),
    };
  });

  data.customSections = buildCustomSectionsFromLibrary(
    library,
    spec.certificationIds ?? [],
    spec.customIds ?? []
  );

  return data;
}

// ---------------------------------------------------------------------------
// Importing & saving back from a resume
// ---------------------------------------------------------------------------

const norm = (text: string | undefined) => (text ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/** What makes two entries "the same thing" when importing or updating. */
export function itemKey(kind: LibraryKind, item: LibraryItemUnion): string {
  switch (kind) {
    case "experience": {
      const i = item as LibraryExperienceItem;
      return [i.role, i.company, i.startDate].map(norm).join("|");
    }
    case "project":
      return norm((item as LibraryProjectItem).name);
    case "education": {
      const i = item as LibraryEducationItem;
      return [i.degree, i.institution].map(norm).join("|");
    }
    case "skill":
      return norm((item as LibrarySkillItem).category);
    case "certification": {
      const i = item as LibraryCertificationItem;
      return [i.name, i.issuer].map(norm).join("|");
    }
    case "custom": {
      const i = item as LibraryCustomItem;
      return [i.sectionTitle, i.title].map(norm).join("|");
    }
  }
}

export interface ImportableEntry {
  kind: LibraryKind;
  item: LibraryItemUnion;
}

function customSectionsToEntries(sections: ResumeCustomSection[] | undefined): ImportableEntry[] {
  if (!sections) return [];
  const entries: ImportableEntry[] = [];
  for (const sec of sections) {
    const title = sec.title.trim();
    if (!title) continue;
    if (/^certifications?$/i.test(title)) {
      for (const bullet of sec.bullets || []) {
        const clean = bullet.trim();
        if (!clean) continue;
        // Parse "Name — Issuer (Date)" if formatted, else keep clean as name.
        const [main, ...rest] = clean.split(" · ");
        const dashMatch = /^(.+?)\s+—\s+(.+?)(?:\s+\(([^)]+)\))?$/.exec(main);
        const name = dashMatch ? dashMatch[1].trim() : main.trim();
        const issuer = dashMatch ? dashMatch[2].trim() : "";
        const date = dashMatch?.[3]?.trim() ?? "";
        const credMatch = rest.find((r) => /^Credential ID:\s*/i.test(r));
        const credentialId = credMatch ? credMatch.replace(/^Credential ID:\s*/i, "").trim() : "";
        const link = rest.find((r) => /^https?:\/\//i.test(r) || /\.\w{2,}\//.test(r)) ?? "";
        entries.push({
          kind: "certification",
          item: { id: "", name, issuer, date, credentialId, link, skills: "", notes: "" },
        });
      }
    } else {
      const bullets = (sec.bullets || []).map((b) => b.trim()).filter(Boolean);
      const desc = (sec.content || "").trim();
      if (bullets.length > 0 || desc) {
        entries.push({
          kind: "custom",
          item: {
            id: "",
            sectionTitle: title,
            title,
            description: desc,
            bullets,
          },
        });
      }
    }
  }
  return entries;
}

/** Collects every non-blank candidate entry from a ResumeData object. */
export function collectCandidatesFromResume(data: ResumeData): ImportableEntry[] {
  const candidates: ImportableEntry[] = [
    ...data.experience.map((item) => ({ kind: "experience" as const, item })),
    ...data.projects.map((item) => ({ kind: "project" as const, item })),
    ...data.education.map((item) => ({ kind: "education" as const, item: { ...item, isBase: true } })),
    ...data.skills.map((item) => ({ kind: "skill" as const, item })),
    ...customSectionsToEntries(data.customSections),
  ];
  const seen = new Set<string>();
  return candidates.filter(({ kind, item }) => {
    const key = itemKey(kind, item);
    if (key.replace(/\|/g, "") === "") return false;
    const full = `${kind}:${key}`;
    if (seen.has(full)) return false;
    seen.add(full);
    return true;
  });
}

/** Entries in `data` that aren't already in the library (blank ones are skipped). */
export function newEntriesFromResume(data: ResumeData, library: Library): ImportableEntry[] {
  const seen = new Set<string>();
  (Object.keys(library) as LibraryKind[]).forEach((kind) => {
    (library[kind] as LibraryItemUnion[]).forEach((i) => seen.add(`${kind}:${itemKey(kind, i)}`));
  });
  return collectCandidatesFromResume(data).filter(({ kind, item }) => {
    const full = `${kind}:${itemKey(kind, item)}`;
    if (seen.has(full)) return false;
    seen.add(full);
    return true;
  });
}

export interface ResumeSavePlan {
  toCreate: ImportableEntry[];
  toUpdate: { id: string; kind: LibraryKind; item: LibraryItemUnion }[];
}

/**
 * Splits entries in `data` into new items to create and existing library items
 * they match (preserving library-only metadata like `tags`, `notes`, `isBase`, etc.).
 */
export function planResumeSave(data: ResumeData, library: Library): ResumeSavePlan {
  const existingByKey = new Map<string, { kind: LibraryKind; item: LibraryItemUnion }>();
  (Object.keys(library) as LibraryKind[]).forEach((kind) => {
    (library[kind] as LibraryItemUnion[]).forEach((item) => {
      existingByKey.set(`${kind}:${itemKey(kind, item)}`, { kind, item });
    });
  });

  const toCreate: ImportableEntry[] = [];
  const toUpdate: { id: string; kind: LibraryKind; item: LibraryItemUnion }[] = [];

  for (const candidate of collectCandidatesFromResume(data)) {
    const existing = existingByKey.get(`${candidate.kind}:${itemKey(candidate.kind, candidate.item)}`);
    if (!existing) {
      toCreate.push(candidate);
    } else {
      // Merge form fields onto existing item so library-only metadata (tags, notes, isBase, etc.) is preserved.
      const merged = {
        ...existing.item,
        ...candidate.item,
        id: existing.item.id,
      } as LibraryItemUnion;
      toUpdate.push({ id: existing.item.id, kind: candidate.kind, item: merged });
    }
  }

  return { toCreate, toUpdate };
}
