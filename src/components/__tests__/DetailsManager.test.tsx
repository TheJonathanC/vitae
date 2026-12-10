import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import DetailsManager from "../DetailsManager";
import { invoke } from "@tauri-apps/api/tauri";
import { LibraryRow, ProfileRow, ResumeData } from "../../types";

vi.mock("@tauri-apps/api/tauri", () => ({ invoke: vi.fn() }));

interface Store {
  person: string | null;
  rows: LibraryRow[];
  profiles: ProfileRow[];
}

/** An in-memory stand-in for the Rust commands. */
function mockBackend(store: Store) {
  let counter = 0;
  const now = "2026-01-01T00:00:00Z";
  (invoke as any).mockImplementation(async (cmd: string, args: any) => {
    switch (cmd) {
      case "get_person":
        return store.person;
      case "save_person":
        store.person = args.data;
        return;
      case "list_library_items":
        return store.rows;
      case "save_library_item": {
        const id = args.id ?? `item-${++counter}`;
        store.rows = [...store.rows.filter((r) => r.id !== id), { id, kind: args.kind, data: args.data, created_at: now, updated_at: now }];
        return store.rows.find((r) => r.id === id);
      }
      case "delete_library_item":
        store.rows = store.rows.filter((r) => r.id !== args.id);
        return;
      case "list_profiles":
        return store.profiles;
      case "save_profile": {
        const id = args.id ?? `profile-${++counter}`;
        store.profiles = [...store.profiles.filter((p) => p.id !== id), { id, name: args.name, data: args.data, created_at: now, updated_at: now }];
        return;
      }
      case "delete_profile":
        store.profiles = store.profiles.filter((p) => p.id !== args.id);
        return;
      default:
        throw new Error(`unexpected ${cmd}`);
    }
  });
}

const exp = (id: string, role: string, company: string): LibraryRow => ({
  id,
  kind: "experience",
  data: JSON.stringify({ role, company, startDate: "2022", endDate: "Present", bullets: ["Built things"] }),
  created_at: "",
  updated_at: "",
});

async function open(
  store: Store,
  opts?: { currentDocumentTitle?: string; onApplyToResume?: (data: ResumeData) => void }
) {
  mockBackend(store);
  render(
    <DetailsManager
      currentDocumentTitle={opts?.currentDocumentTitle}
      onApplyToResume={opts?.onApplyToResume}
      onClose={vi.fn()}
    />
  );
  await screen.findByRole("tab", { name: "Personal" });
  await waitFor(() => expect(screen.queryByText("Loading…")).not.toBeInTheDocument());
}

describe("DetailsManager", () => {
  beforeEach(() => vi.clearAllMocks());

  it("saves personal details that every resume shares", async () => {
    const store: Store = { person: null, rows: [], profiles: [] };
    await open(store);
    expect(screen.getByText(/Enter your details once/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Jane Doe" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "jane@example.com" } });
    fireEvent.click(screen.getByText("Save personal details"));
    expect(await screen.findByText(/Saved\. New resumes use these details/)).toBeInTheDocument();
    expect(JSON.parse(store.person!)).toMatchObject({ name: "Jane Doe", email: "jane@example.com" });
  });

  it("needs a name before personal details can be saved", async () => {
    await open({ person: null, rows: [], profiles: [] });
    expect(screen.getByText("Save personal details")).toBeDisabled();
  });

  it("adds an experience with one bullet per line", async () => {
    const store: Store = { person: null, rows: [], profiles: [] };
    await open(store);
    fireEvent.click(screen.getByRole("tab", { name: /^Experience/ }));
    fireEvent.click(screen.getByText("Add experience"));
    expect(screen.getByText("Save")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Job title"), { target: { value: "Backend Engineer" } });
    fireEvent.change(screen.getByLabelText("Organization / company"), { target: { value: "Acme" } });
    fireEvent.change(screen.getByLabelText("What you did"), { target: { value: "Cut latency 40%\n\n  Shipped billing API  \n" } });
    fireEvent.click(screen.getByText("Save"));
    expect(await screen.findByText("Backend Engineer · Acme")).toBeInTheDocument();
    expect(JSON.parse(store.rows[0].data).bullets).toEqual(["Cut latency 40%", "Shipped billing API"]);
    expect(screen.getByText(/2 points/)).toBeInTheDocument();
  });

  it("edits an existing entry in place", async () => {
    const store: Store = { person: null, rows: [exp("e1", "Engineer", "Acme")], profiles: [] };
    await open(store);
    fireEvent.click(screen.getByRole("tab", { name: /^Experience/ }));
    fireEvent.click(screen.getByLabelText("Edit Engineer · Acme"));
    fireEvent.change(screen.getByLabelText("Job title"), { target: { value: "Staff Engineer" } });
    fireEvent.click(screen.getByText("Save"));
    expect(await screen.findByText("Staff Engineer · Acme")).toBeInTheDocument();
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0].id).toBe("e1");
  });

  it("asks before deleting an entry", async () => {
    const store: Store = { person: null, rows: [exp("e1", "Engineer", "Acme")], profiles: [] };
    await open(store);
    fireEvent.click(screen.getByRole("tab", { name: /^Experience/ }));
    fireEvent.click(screen.getByLabelText("Delete Engineer · Acme"));
    expect(store.rows).toHaveLength(1);
    fireEvent.click(screen.getByText("Confirm delete"));
    await waitFor(() => expect(store.rows).toHaveLength(0));
  });

  it("builds a profile from chosen library entries", async () => {
    const store: Store = { person: null, rows: [exp("e1", "Engineer", "Acme"), exp("e2", "Intern", "Beta")], profiles: [] };
    await open(store);
    fireEvent.click(screen.getByRole("tab", { name: /^Profiles/ }));
    fireEvent.click(screen.getByText("New profile"));
    expect(screen.getByText("Save profile")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Profile name"), { target: { value: "Backend" } });
    fireEvent.change(screen.getByLabelText("Headline"), { target: { value: "Backend Engineer" } });
    fireEvent.click(screen.getByLabelText("Intern · Beta"));
    fireEvent.click(screen.getByText("Save profile"));
    expect(await screen.findByText("Backend")).toBeInTheDocument();
    const saved = JSON.parse(store.profiles[0].data);
    expect(saved.headline).toBe("Backend Engineer");
    expect(saved.experienceIds).toEqual(["e1"]);
  });

  it("loads a saved profile from the Profiles tab into the open resume", async () => {
    const store: Store = {
      person: JSON.stringify({
        name: "Jane Doe",
        title: "Operations Lead",
        variations: [{ id: "pv-1", label: "Remote", location: "Remote" }],
      }),
      rows: [exp("e1", "Operations Manager", "Acme"), exp("e2", "Coordinator", "Beta")],
      profiles: [
        {
          id: "p1",
          name: "Operations",
          data: JSON.stringify({
            personalVariationId: "pv-1",
            headline: "Operations Manager",
            summary: "",
            experienceIds: ["e1"],
            projectIds: [],
            educationIds: [],
            skillIds: [],
          }),
          created_at: "",
          updated_at: "",
        },
      ],
    };
    const onApply = vi.fn();
    await open(store, { currentDocumentTitle: "My Resume", onApplyToResume: onApply });

    fireEvent.click(screen.getByRole("tab", { name: /^Profiles/ }));
    fireEvent.click(screen.getByLabelText("Load Operations into resume"));

    expect(onApply).toHaveBeenCalledTimes(1);
    const loaded = onApply.mock.calls[0][0];
    expect(loaded.personal.title).toBe("Operations Manager");
    expect(loaded.personal.location).toBe("Remote");
    expect(loaded.experience).toHaveLength(1);
    expect(loaded.experience[0].company).toBe("Acme");
  });

  it("shows backend errors instead of failing silently", async () => {
    const store: Store = { person: null, rows: [], profiles: [] };
    await open(store);
    (invoke as any).mockImplementation(async (cmd: string) => {
      if (cmd === "save_person") throw "That entry is too large to save.";
      return null;
    });
    fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Jane" } });
    fireEvent.click(screen.getByText("Save personal details"));
    expect(await screen.findByText("That entry is too large to save.")).toBeInTheDocument();
    expect(within(screen.getByRole("dialog")).queryByText(/Saved\./)).not.toBeInTheDocument();
  });

  it("saves and deletes personal detail variations", async () => {
    const store: Store = { person: JSON.stringify({ name: "Jane Doe", location: "Austin, TX" }), rows: [], profiles: [] };
    await open(store);
    fireEvent.click(screen.getByText("Add variation"));
    fireEvent.change(screen.getByLabelText("Variation name"), { target: { value: "Remote EU" } });
    fireEvent.change(screen.getByLabelText("Location"), { target: { value: "Remote (CET)" } });
    fireEvent.click(screen.getByText("Save variation"));
    expect(await screen.findByText("Remote EU")).toBeInTheDocument();
    const saved = JSON.parse(store.person!);
    expect(saved.variations).toHaveLength(1);
    expect(saved.variations[0]).toMatchObject({ label: "Remote EU", location: "Remote (CET)" });
  });

  it("adds certifications and base education, and picks bullets inside a profile", async () => {
    const store: Store = {
      person: JSON.stringify({ name: "Jane Doe", variations: [{ id: "pv-1", label: "Remote" }] }),
      rows: [
        {
          id: "e1",
          kind: "experience",
          data: JSON.stringify({ role: "Engineer", company: "Acme", bullets: ["One", "Two"] }),
          created_at: "",
          updated_at: "",
        },
      ],
      profiles: [],
    };
    await open(store);

    fireEvent.click(screen.getByRole("tab", { name: /^Certifications/ }));
    fireEvent.click(screen.getByText("Add certification"));
    fireEvent.change(screen.getByLabelText("Certification or license name"), { target: { value: "AWS Solutions Architect" } });
    fireEvent.change(screen.getByLabelText("Issuing organization"), { target: { value: "AWS" } });
    fireEvent.click(screen.getByText("Save"));
    expect(await screen.findByText("AWS Solutions Architect · AWS")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /^Education/ }));
    fireEvent.click(screen.getByText("Add education entry"));
    fireEvent.change(screen.getByLabelText("Degree or program"), { target: { value: "B.S. CS" } });
    fireEvent.change(screen.getByLabelText("School"), { target: { value: "State U" } });
    expect(screen.getByLabelText(/Base education/)).toBeChecked();
    fireEvent.click(screen.getByText("Save"));
    expect(await screen.findByText("Base")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /^Profiles/ }));
    fireEvent.click(screen.getByText("New profile"));
    fireEvent.change(screen.getByLabelText("Profile name"), { target: { value: "Cloud" } });
    fireEvent.change(screen.getByLabelText("Personal details variation"), { target: { value: "pv-1" } });
    fireEvent.click(screen.getByText("Pick bullets (2/2)"));
    fireEvent.click(screen.getByLabelText("Two"));
    fireEvent.click(screen.getByText("Save profile"));
    expect(await screen.findByText("Cloud")).toBeInTheDocument();
    const profileData = JSON.parse(store.profiles[0].data);
    expect(profileData.personalVariationId).toBe("pv-1");
    expect(profileData.bulletPicks).toEqual({ e1: [0] });
  });
});
