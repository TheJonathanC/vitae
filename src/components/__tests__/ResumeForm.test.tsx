import { describe, it, expect, vi, beforeAll } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import ResumeForm from "../ResumeForm";
import { getDefaultResumeData } from "../../utils/templateEngine";
import { analyzeTemplate } from "../../utils/templateParser";
import { ResumeData } from "../../types";
import { invoke } from "@tauri-apps/api/tauri";

vi.mock("@tauri-apps/api/tauri", () => ({ invoke: vi.fn() }));

describe("ResumeForm component", () => {
  const initialData: ResumeData = getDefaultResumeData("Taylor Swift");

  beforeAll(() => {
    // jsdom doesn't implement scrolling
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("shows every section on one page with a nav that jumps between them", () => {
    render(<ResumeForm data={initialData} onChange={vi.fn()} />);

    for (const key of ["personal", "experience", "education", "projects", "skills", "custom"]) {
      expect(screen.getByTestId(`section-card-${key}`)).toBeInTheDocument();
      expect(screen.getByTestId(`section-tab-${key}`)).toBeInTheDocument();
    }
    expect(screen.getByRole("heading", { level: 2, name: "Experience" })).toBeInTheDocument();
    expect(screen.getByTestId("section-tab-experience")).toHaveTextContent("Experience, 2");

    expect(screen.getByTestId("section-tab-personal")).toHaveAttribute("aria-current", "true");
    fireEvent.click(screen.getByTestId("section-tab-skills"));
    expect(screen.getByTestId("section-tab-skills")).toHaveAttribute("aria-current", "true");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("reorders content sections but keeps Details first", () => {
    const onChange = vi.fn();
    render(<ResumeForm data={initialData} onChange={onChange} />);

    expect(screen.queryByTestId("btn-move-section-up-personal")).not.toBeInTheDocument();
    expect(screen.getByTestId("btn-move-section-up-experience")).toBeDisabled();

    fireEvent.click(screen.getByTestId("btn-move-section-up-education"));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        sectionOrder: ["personal", "education", "experience", "projects", "skills", "custom"],
      })
    );
  });

  it("starts a new highlight on Enter and removes an empty one on Backspace", () => {
    const onChange = vi.fn();
    const data: ResumeData = {
      ...initialData,
      experience: [{ id: "e1", role: "Dev", company: "Co", bullets: ["Shipped it", ""] }],
    };
    render(<ResumeForm data={data} onChange={onChange} />);

    fireEvent.keyDown(screen.getAllByLabelText("Highlight 1")[0], { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ experience: [expect.objectContaining({ bullets: ["Shipped it", "", ""] })] })
    );

    fireEvent.keyDown(screen.getAllByLabelText("Highlight 2")[0], { key: "Backspace" });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ experience: [expect.objectContaining({ bullets: ["Shipped it"] })] })
    );
  });

  it("turns pasted line breaks in a highlight into spaces", () => {
    const onChange = vi.fn();
    render(<ResumeForm data={initialData} onChange={onChange} />);
    fireEvent.change(screen.getAllByLabelText("Highlight 1")[0], { target: { value: "Line one\nline two" } });
    expect(onChange.mock.calls[0][0].experience[0].bullets[0]).toBe("Line one line two");
  });

  it("can always add an additional section", () => {
    const onChange = vi.fn();
    render(<ResumeForm data={{ ...initialData, customSections: [] }} onChange={onChange} />);
    fireEvent.click(screen.getByTestId("btn-add-custom-section"));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ customSections: [expect.objectContaining({ title: "", bullets: [""] })] })
    );
  });

  it("renders personal info fields with populated data", () => {
    const onChange = vi.fn();
    render(<ResumeForm data={initialData} onChange={onChange} />);

    expect(screen.getByTestId("resume-form")).toBeInTheDocument();
    const nameInput = screen.getByTestId("input-personal-name") as HTMLInputElement;
    expect(nameInput.value).toBe("Taylor Swift");
  });

  it("updates personal info when user edits name input", () => {
    const onChange = vi.fn();
    render(<ResumeForm data={initialData} onChange={onChange} />);

    const nameInput = screen.getByTestId("input-personal-name");
    fireEvent.change(nameInput, { target: { value: "Taylor Alison Swift" } });

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        personal: expect.objectContaining({
          name: "Taylor Alison Swift",
        }),
      })
    );
  });

  it("allows adding a new experience entry", () => {
    const onChange = vi.fn();
    render(<ResumeForm data={initialData} onChange={onChange} />);

    const addExpBtn = screen.getByTestId("btn-add-experience");
    fireEvent.click(addExpBtn);

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        experience: expect.arrayContaining([
          ...initialData.experience,
          expect.objectContaining({
            company: "",
            role: "",
          }),
        ]),
      })
    );
  });

  it("allows adding a new education entry", () => {
    const onChange = vi.fn();
    render(<ResumeForm data={initialData} onChange={onChange} />);

    const addEduBtn = screen.getByTestId("btn-add-education");
    fireEvent.click(addEduBtn);

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        education: expect.arrayContaining([
          ...initialData.education,
          expect.objectContaining({
            institution: "",
            degree: "",
          }),
        ]),
      })
    );
  });

  it("allows adding a new project entry", () => {
    const onChange = vi.fn();
    render(<ResumeForm data={initialData} onChange={onChange} />);

    const addProjBtn = screen.getByTestId("btn-add-project");
    fireEvent.click(addProjBtn);

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        projects: expect.arrayContaining([
          ...initialData.projects,
          expect.objectContaining({
            name: "",
          }),
        ]),
      })
    );
  });

  it("renders custom variables if provided", () => {
    const onChange = vi.fn();
    render(
      <ResumeForm
        data={initialData}
        onChange={onChange}
        customFields={[
          { key: "security_clearance", label: "Security Clearance", type: "text" },
        ]}
      />
    );

    expect(screen.getByText("Security Clearance")).toBeInTheDocument();
  });

  it("does not show contact-field reorder arrows (templates fix the contact order)", () => {
    render(<ResumeForm data={initialData} onChange={vi.fn()} />);
    expect(screen.queryByTestId("btn-move-personal-phone-up")).not.toBeInTheDocument();
    expect(screen.queryByTestId("btn-move-personal-location-down")).not.toBeInTheDocument();
  });

  it("associates every field label with its input", () => {
    render(<ResumeForm data={initialData} onChange={vi.fn()} />);
    expect(screen.getByLabelText("Full name")).toHaveValue("Taylor Swift");
    expect(screen.getByLabelText("Email")).toHaveValue(initialData.personal.email);
    expect(screen.getAllByLabelText("Role")[0]).toHaveValue(initialData.experience[0].role);
    expect(screen.getAllByLabelText("Highlight 1")[0]).toHaveValue(initialData.experience[0].bullets[0]);
  });

  it("asks before removing an entry that has content", () => {
    const onChange = vi.fn();
    const confirmSpy = vi.mocked(window.confirm);
    confirmSpy.mockReturnValueOnce(false);
    render(<ResumeForm data={initialData} onChange={onChange} />);

    fireEvent.click(screen.getByTestId("btn-remove-experience-0"));
    expect(confirmSpy).toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();

    confirmSpy.mockReturnValueOnce(true);
    fireEvent.click(screen.getByTestId("btn-remove-experience-0"));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ experience: [initialData.experience[1]] })
    );
  });

  it("removes an empty entry without asking", () => {
    const onChange = vi.fn();
    const confirmSpy = vi.mocked(window.confirm);
    confirmSpy.mockClear();
    const data: ResumeData = {
      ...initialData,
      experience: [{ id: "blank", role: "", company: "", bullets: [""] }],
    };
    render(<ResumeForm data={data} onChange={onChange} />);
    fireEvent.click(screen.getByTestId("btn-remove-experience-0"));
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ experience: [] }));
  });

  it("edits bullet points of custom sections", () => {
    const onChange = vi.fn();
    const data: ResumeData = {
      ...initialData,
      customSections: [{ id: "sec-1", title: "Awards", content: "", bullets: ["Dean's List"] }],
    };
    render(<ResumeForm data={data} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText("Awards bullet 1"), { target: { value: "Valedictorian" } });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        customSections: [expect.objectContaining({ bullets: ["Valedictorian"] })],
      })
    );

    fireEvent.click(screen.getByTestId("btn-add-custom-bullet-0"));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        customSections: [expect.objectContaining({ bullets: ["Dean's List", ""] })],
      })
    );
  });

  it("locks the form and offers to regenerate when the LaTeX source was edited by hand", () => {
    const onChange = vi.fn();
    const onRegenerate = vi.fn();
    const onOpenSource = vi.fn();
    render(
      <ResumeForm
        data={{ ...initialData, sourceEditedManually: true }}
        onChange={onChange}
        locked
        onRegenerateFromForm={onRegenerate}
        onOpenSource={onOpenSource}
      />
    );

    expect(screen.getByTestId("form-locked-banner")).toBeInTheDocument();
    expect(screen.getByTestId("input-personal-name")).toBeDisabled();
    expect(screen.getByTestId("btn-add-experience")).toBeDisabled();

    fireEvent.click(screen.getByText("Edit LaTeX source"));
    expect(onOpenSource).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("btn-regenerate-from-form"));
    expect(onRegenerate).toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("allows reordering experience entries and reflects on experience items", () => {
    const onChange = vi.fn();
    render(<ResumeForm data={initialData} onChange={onChange} />);

    expect(initialData.experience.length).toBeGreaterThanOrEqual(2);
    // Move second experience entry up
    const moveExpUp = screen.getByTestId("btn-move-experience-up-1");
    fireEvent.click(moveExpUp);

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        experience: [
          initialData.experience[1],
          initialData.experience[0],
        ],
      })
    );
  });

  it("keeps stationary fields fixed without reorder arrows across experience, education, projects, and skills", () => {
    render(<ResumeForm data={initialData} onChange={vi.fn()} />);

    // Stationary fields in entries must NOT have reorder arrows
    expect(screen.queryByTestId("btn-move-experience-company-up")).not.toBeInTheDocument();
    expect(screen.queryByTestId("btn-move-experience-role-up")).not.toBeInTheDocument();
    expect(screen.queryByTestId("btn-move-education-degree-up")).not.toBeInTheDocument();
    expect(screen.queryByTestId("btn-move-education-institution-up")).not.toBeInTheDocument();
    expect(screen.queryByTestId("btn-move-project-name-up")).not.toBeInTheDocument();
    expect(screen.queryByTestId("btn-move-skill-category-up")).not.toBeInTheDocument();

    // Entries themselves can still be reordered
    expect(screen.getByTestId("btn-move-experience-up-1")).toBeInTheDocument();
    expect(screen.getByTestId("btn-move-experience-down-0")).toBeInTheDocument();
  });

  it("allows reordering bullets within an experience entry", () => {
    const onChange = vi.fn();
    render(<ResumeForm data={initialData} onChange={onChange} />);

    const expId = initialData.experience[0].id;
    // Move second bullet up
    const moveBulletUp = screen.getByTestId(`btn-move-exp-bullet-up-${expId}-1`);
    fireEvent.click(moveBulletUp);

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        experience: expect.arrayContaining([
          expect.objectContaining({
            id: expId,
            bullets: [
              initialData.experience[0].bullets[1],
              initialData.experience[0].bullets[0],
              ...initialData.experience[0].bullets.slice(2),
            ],
          }),
        ]),
      })
    );
  });

  describe("with a template's schema", () => {
    const template = `
      {{name}} {{email}}
      {{#experience}}\\section{Work}{{#items}}{{role}} {{company}} {{startDate}}{{#team}} ({{team}}){{/team}}
      {{#highlights}}{{#bullets}}{{bullet}}{{/bullets}}{{/highlights}}{{/items}}{{/experience}}
      {{#publications}}\\section{Publications}{{#items}}{{title}}, {{venue}}{{/items}}{{/publications}}
      {{#interests}}\\section{Interests}{{interests}}{{/interests}}
    `;
    const schema = analyzeTemplate(template);

    it("shows only the sections and fields the template prints", () => {
      render(<ResumeForm data={initialData} onChange={vi.fn()} schema={schema} />);
      const tabs = screen.getAllByRole("button").filter((b) => b.dataset.testid?.startsWith("section-tab-"));
      expect(tabs.map((t) => t.dataset.testid)).toEqual([
        "section-tab-personal",
        "section-tab-fields",
        "section-tab-experience",
        "section-tab-publications",
      ]);
      expect(screen.getByLabelText("Full name")).toBeInTheDocument();
      expect(screen.queryByLabelText("Phone")).not.toBeInTheDocument();
      expect(screen.queryAllByLabelText("Location")).toHaveLength(0);
      expect(screen.getAllByLabelText("Role")).toHaveLength(2);
      expect(screen.getByRole("heading", { level: 2, name: "Publications" })).toBeInTheDocument();
      expect(screen.getByLabelText("Interests")).toBeInTheDocument();
    });

    it("says which of your content the template doesn't print", () => {
      render(<ResumeForm data={initialData} onChange={vi.fn()} schema={schema} />);
      const note = screen.getByTestId("hidden-content-note");
      expect(note).toHaveTextContent("Phone");
      expect(note).toHaveTextContent("Projects (1)");
      expect(note).toHaveTextContent("Skills (2)");
    });

    it("edits template-specific entry fields", () => {
      const onChange = vi.fn();
      render(<ResumeForm data={initialData} onChange={onChange} schema={schema} />);
      fireEvent.change(screen.getAllByLabelText("Team")[0], { target: { value: "Platform" } });
      expect(onChange.mock.calls[0][0].experience[0].fields).toEqual({ team: "Platform" });
    });

    it("adds and edits entries of a section the template defines", () => {
      const onChange = vi.fn();
      const { rerender } = render(<ResumeForm data={initialData} onChange={onChange} schema={schema} />);
      fireEvent.click(screen.getByTestId("btn-add-list-publications"));
      const added = onChange.mock.calls[0][0];
      expect(added.customLists.publications).toEqual([expect.objectContaining({ fields: {}, bullets: [] })]);

      rerender(<ResumeForm data={added} onChange={onChange} schema={schema} />);
      fireEvent.change(screen.getByLabelText("Venue"), { target: { value: "ICSE" } });
      expect(onChange.mock.calls[1][0].customLists.publications[0].fields).toEqual({ venue: "ICSE" });
      expect(screen.getByTestId("section-tab-publications")).toHaveTextContent("Publications, 1");
    });

    it("moves template-defined sections and keeps the place of hidden ones", () => {
      const onChange = vi.fn();
      const data = { ...initialData, sectionOrder: ["personal", "skills", "experience", "publications"] };
      render(<ResumeForm data={data} onChange={onChange} schema={schema} />);
      fireEvent.click(screen.getByTestId("btn-move-section-up-publications"));
      expect(onChange.mock.calls[0][0].sectionOrder).toEqual(["personal", "publications", "experience", "skills"]);
    });

    it("explains a template that prints none of your details", () => {
      render(<ResumeForm data={initialData} onChange={vi.fn()} schema={analyzeTemplate("Fixed text only")} />);
      expect(screen.getByTestId("no-personal-fields")).toBeInTheDocument();
      expect(screen.queryByTestId("section-card-experience")).not.toBeInTheDocument();
    });
  });

  describe("saving details from the end of the form and tailoring", () => {
    it("calls onOpenTailor when the Tailor button is clicked", () => {
      const onOpenTailor = vi.fn();
      render(<ResumeForm data={initialData} onChange={vi.fn()} onOpenTailor={onOpenTailor} />);
      fireEvent.click(screen.getByTestId("btn-open-tailor"));
      expect(onOpenTailor).toHaveBeenCalledTimes(1);
    });

    it("saves details in one click, saves as a profile, and supports personal variations via More options", async () => {
      let savedPerson: string | null = JSON.stringify({ name: "Taylor Swift" });
      const savedItems: any[] = [];
      const savedProfiles: any[] = [];
      let counter = 0;

      (invoke as any).mockImplementation(async (cmd: string, args: any) => {
        if (cmd === "get_person") return savedPerson;
        if (cmd === "save_person") {
          savedPerson = args.data;
          return;
        }
        if (cmd === "list_library_items") return savedItems;
        if (cmd === "save_library_item") {
          const row = { id: args.id ?? `item-${++counter}`, kind: args.kind, data: args.data, created_at: "", updated_at: "" };
          const idx = savedItems.findIndex((i) => i.id === row.id);
          if (idx >= 0) savedItems[idx] = row;
          else savedItems.push(row);
          return row;
        }
        if (cmd === "list_profiles") return savedProfiles;
        if (cmd === "save_profile") {
          savedProfiles.push({ id: args.id ?? "prof-1", name: args.name, data: args.data, created_at: "", updated_at: "" });
          return;
        }
        throw new Error(cmd);
      });

      render(<ResumeForm data={initialData} onChange={vi.fn()} />);

      // 1-click quick save
      fireEvent.click(screen.getByTestId("btn-quick-save-details"));
      expect(await screen.findByText(/Saved your personal details/)).toBeInTheDocument();
      expect(savedItems.length).toBeGreaterThanOrEqual(4);

      // Save as profile
      fireEvent.click(screen.getByTestId("btn-open-save-profile"));
      expect(await screen.findByTestId("save-as-profile-panel")).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText("Profile name"), { target: { value: "Lead Engineer" } });
      fireEvent.click(screen.getByTestId("btn-confirm-save-profile"));
      expect(await screen.findByText(/Saved profile "Lead Engineer"/)).toBeInTheDocument();
      expect(savedProfiles[0].name).toBe("Lead Engineer");
      expect(JSON.parse(savedProfiles[0].data).experienceIds.length).toBe(2);

      // More options -> save as personal variation
      fireEvent.click(screen.getByTestId("btn-open-save-options"));
      expect(await screen.findByTestId("save-details-options")).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText("Personal details"), { target: { value: "new_variation" } });
      fireEvent.change(screen.getByLabelText("Variation name"), { target: { value: "Touring" } });
      fireEvent.click(screen.getByTestId("btn-confirm-save-options"));
      expect(await screen.findByText(/Saved variation "Touring"/)).toBeInTheDocument();
      expect(JSON.parse(savedPerson!).variations[0].label).toBe("Touring");
    });
  });
});
