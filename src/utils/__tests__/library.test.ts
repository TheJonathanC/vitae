import { describe, it, expect } from "vitest";
import {
  buildResumeData,
  dateValue,
  defaultProfileSpec,
  emptyLibrary,
  itemKey,
  newEntriesFromResume,
  parseItem,
  parseLibrary,
  parsePerson,
  parsePersonStore,
  parseProfile,
  planResumeSave,
  resolvePersonal,
  serializeItem,
  serializePersonStore,
  sortByRecency,
} from "../library";
import { LibraryRow, ResumeData } from "../../types";
import { getEmptyResumeData } from "../templateEngine";

const row = (id: string, kind: LibraryRow["kind"], data: object): LibraryRow => ({
  id,
  kind,
  data: JSON.stringify(data),
  created_at: "",
  updated_at: "",
});

describe("dateValue and sortByRecency", () => {
  it("reads common date formats", () => {
    expect(dateValue("Jan 2022")).toBe(2022 * 12);
    expect(dateValue("March 2021")).toBe(2021 * 12 + 2);
    expect(dateValue("03/2021")).toBe(2021 * 12 + 2);
    expect(dateValue("2019")).toBe(2019 * 12);
    expect(dateValue("sometime")).toBeNull();
    expect(dateValue(undefined)).toBeNull();
  });

  it("lists running roles first, then newest by end date, then start date", () => {
    const jobs = [
      { id: "old", startDate: "2015", endDate: "2017" },
      { id: "now", startDate: "2022", endDate: "Present" },
      { id: "mid-late", startDate: "2018", endDate: "Dec 2020" },
      { id: "mid-early", startDate: "2017", endDate: "Dec 2020" },
      { id: "open", startDate: "2020", endDate: "" },
    ];
    expect(sortByRecency(jobs).map((j) => j.id)).toEqual(["now", "open", "mid-late", "mid-early", "old"]);
  });

  it("doesn't mutate its input", () => {
    const jobs = [{ startDate: "2015" }, { startDate: "2020" }];
    sortByRecency(jobs);
    expect(jobs[0].startDate).toBe("2015");
  });
});

describe("parsing stored data", () => {
  it("fills in missing fields and ignores junk", () => {
    expect(parsePerson(null).name).toBe("");
    expect(parsePerson("not json").email).toBe("");
    expect(parsePerson(JSON.stringify({ name: "Jane", email: 5 }))).toMatchObject({ name: "Jane", email: "" });
    const exp = parseItem("experience", "e1", JSON.stringify({ role: "Dev", bullets: ["a", 7, "b"] }));
    expect(exp).toMatchObject({ id: "e1", role: "Dev", company: "", bullets: ["a", "b"] });
  });

  it("builds a library sorted newest first, ignoring unknown kinds", () => {
    const library = parseLibrary([
      row("a", "experience", { role: "Old", startDate: "2015", endDate: "2016" }),
      row("b", "experience", { role: "New", startDate: "2022", endDate: "Present" }),
      row("c", "skill", { category: "Languages", skills: "Go, SQL" }),
      { ...row("d", "experience", {}), kind: "hobby" as never },
    ]);
    expect(library.experience.map((e) => e.role)).toEqual(["New", "Old"]);
    expect(library.skill).toHaveLength(1);
  });

  it("round-trips an item without its id", () => {
    const item = parseItem("project", "p1", JSON.stringify({ name: "Vitae", bullets: ["x"] }));
    const json = serializeItem(item);
    expect(JSON.parse(json).id).toBeUndefined();
    expect(parseItem("project", "p1", json)).toEqual(item);
  });

  it("parses profiles", () => {
    const profile = parseProfile({
      id: "p",
      name: "Backend",
      data: JSON.stringify({ headline: "Backend Engineer", experienceIds: ["a"] }),
      created_at: "",
      updated_at: "",
    });
    expect(profile).toMatchObject({ id: "p", name: "Backend", headline: "Backend Engineer", experienceIds: ["a"], skillIds: [] });
  });
});

describe("buildResumeData", () => {
  const library = parseLibrary([
    row("e1", "experience", { role: "Engineer", company: "Acme", startDate: "2022", endDate: "Present", bullets: ["Built APIs"] }),
    row("e2", "experience", { role: "Intern", company: "Beta", startDate: "2020", endDate: "2021", bullets: ["Wrote tests"] }),
    row("p1", "project", { name: "Vitae", bullets: ["Shipped"] }),
    row("s1", "skill", { category: "Languages", skills: "Go, SQL" }),
  ]);
  const person = parsePerson(JSON.stringify({ name: "Jane Doe", email: "jane@example.com", title: "Developer", summary: "General." }));

  it("combines shared personal info with the profile's own headline and summary", () => {
    const data = buildResumeData(person, library, {
      ...defaultProfileSpec(library),
      headline: "Backend Engineer",
      summary: "Backend focus.",
    });
    expect(data.personal).toMatchObject({ name: "Jane Doe", email: "jane@example.com", title: "Backend Engineer", summary: "Backend focus." });
  });

  it("falls back to the personal title and summary when the profile has none", () => {
    const data = buildResumeData(person, library, defaultProfileSpec(library));
    expect(data.personal.title).toBe("Developer");
    expect(data.personal.summary).toBe("General.");
  });

  it("includes only the chosen entries, in the profile's order, with fresh ids", () => {
    const spec = { ...defaultProfileSpec(library), experienceIds: ["e2", "gone", "e1"], projectIds: [], skillIds: ["s1"] };
    const data = buildResumeData(person, library, spec);
    expect(data.experience.map((e) => e.role)).toEqual(["Intern", "Engineer"]);
    expect(data.projects).toEqual([]);
    expect(data.skills[0]).toMatchObject({ category: "Languages", skills: "Go, SQL" });
    expect(data.experience[0].id).not.toBe("e2");
  });

  it("copies bullets so editing a resume can't change the library", () => {
    const data = buildResumeData(person, library, defaultProfileSpec(library));
    data.experience[0].bullets.push("Added later");
    expect(library.experience[0].bullets).toEqual(["Built APIs"]);
  });

  it("works with an empty library", () => {
    const data = buildResumeData(person, emptyLibrary(), defaultProfileSpec(emptyLibrary()));
    expect(data.experience).toEqual([]);
    expect(data.personal.name).toBe("Jane Doe");
  });
});

describe("newEntriesFromResume", () => {
  const library = parseLibrary([row("e1", "experience", { role: "Engineer", company: "Acme", startDate: "2022" })]);
  const resume: ResumeData = {
    ...getEmptyResumeData(),
    experience: [
      { id: "x", role: " engineer ", company: "ACME", startDate: "2022", bullets: [] },
      { id: "y", role: "Intern", company: "Beta", startDate: "2020", bullets: ["t"] },
      { id: "z", role: "", company: "", bullets: [] },
    ],
    projects: [
      { id: "p", name: "Vitae", bullets: [] },
      { id: "p2", name: "vitae", bullets: [] },
    ],
  };

  it("skips entries already in the library, blank ones and duplicates within the resume", () => {
    const found = newEntriesFromResume(resume, library);
    expect(found.map((f) => `${f.kind}:${itemKey(f.kind, f.item)}`)).toEqual([
      "experience:intern|beta|2020",
      "project:vitae",
    ]);
  });
});

describe("personal variations, certifications, base education, and planResumeSave", () => {
  it("round-trips personal store and resolves variation overrides over base", () => {
    const base = parsePerson(JSON.stringify({ name: "Jane Doe", email: "jane@base.com", location: "Austin, TX" }));
    const json = serializePersonStore(base, [
      { id: "pv-1", label: "Remote EU", email: "jane@eu.com", location: "Remote", title: "Staff Engineer" },
    ]);
    const store = parsePersonStore(json);
    expect(store.base.name).toBe("Jane Doe");
    expect(store.variations).toHaveLength(1);
    const resolved = resolvePersonal(store.base, store.variations, "pv-1", { summary: "Profile summary" });
    expect(resolved).toMatchObject({
      name: "Jane Doe",
      email: "jane@eu.com",
      location: "Remote",
      title: "Staff Engineer",
      summary: "Profile summary",
    });
  });

  it("builds certifications, custom items, base education details, and bullet/skill picks", () => {
    const lib = parseLibrary([
      row("e1", "experience", { role: "Eng", company: "Co", bullets: ["One", "Two", "Three"], tags: "backend" }),
      row("s1", "skill", { category: "Langs", skills: "Rust, Go, Python" }),
      row("edu1", "education", { degree: "B.S. CS", institution: "U", gpa: "3.9", honors: "Cum Laude", coursework: "OS" }),
      row("cert1", "certification", { name: "AWS SA", issuer: "Amazon", date: "2025", credentialId: "123" }),
      row("cust1", "custom", { sectionTitle: "Awards", title: "Hackathon Winner", date: "2024", bullets: ["1st place"] }),
    ]);
    const spec = {
      ...defaultProfileSpec(lib),
      bulletPicks: { e1: [0, 2] },
      skillPicks: { s1: ["Rust", "Python"] },
    };
    const data = buildResumeData(parsePerson(JSON.stringify({ name: "Jane" })), lib, spec);
    expect(data.experience[0].bullets).toEqual(["One", "Three"]);
    expect(data.skills[0].skills).toBe("Rust, Python");
    expect(data.education[0].details).toContain("GPA: 3.9");
    expect(data.education[0].details).toContain("Cum Laude");
    expect(data.customSections).toHaveLength(2);
    expect(data.customSections![0].title).toBe("Certifications");
    expect(data.customSections![0].bullets![0]).toContain("AWS SA — Amazon (2025)");
    expect(data.customSections![1].title).toBe("Awards");
  });

  it("plans resume save with both new and matching library entries", () => {
    const lib = parseLibrary([
      row("e1", "experience", { role: "Engineer", company: "Acme", startDate: "2022", tags: "keep-my-tag", bullets: ["Old"] }),
    ]);
    const resume: ResumeData = {
      ...getEmptyResumeData(),
      experience: [
        { id: "x", role: "Engineer", company: "Acme", startDate: "2022", bullets: ["Updated bullet"] },
      ],
      customSections: [
        { id: "c", title: "Certifications", content: "", bullets: ["CKA — CNCF (2025)"] },
      ],
    };
    const plan = planResumeSave(resume, lib);
    expect(plan.toUpdate).toHaveLength(1);
    expect(plan.toUpdate[0].id).toBe("e1");
    expect((plan.toUpdate[0].item as any).tags).toBe("keep-my-tag");
    expect((plan.toUpdate[0].item as any).bullets).toEqual(["Updated bullet"]);
    expect(plan.toCreate).toHaveLength(1);
    expect(plan.toCreate[0].kind).toBe("certification");
  });
});
