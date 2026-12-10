import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import TailorModal from "../TailorModal";
import { invoke } from "@tauri-apps/api/tauri";
import { getEmptyResumeData } from "../../utils/templateEngine";

vi.mock("@tauri-apps/api/tauri", () => ({ invoke: vi.fn() }));

describe("TailorModal", () => {
  beforeEach(() => vi.clearAllMocks());

  it("guides through job details and content picking, then applies to the open resume", async () => {
    const person = {
      name: "Jane Doe",
      email: "jane@base.com",
      variations: [{ id: "pv-1", label: "Clinical Focus", title: "Registered Nurse", email: "jane@care.org" }],
    };
    const rows = [
      {
        id: "e1",
        kind: "experience",
        data: JSON.stringify({
          role: "Registered Nurse",
          company: "City Hospital",
          bullets: ["Delivered patient care and triage in ER", "Organized breakroom schedule"],
        }),
        created_at: "",
        updated_at: "",
      },
      {
        id: "edu1",
        kind: "education",
        data: JSON.stringify({ degree: "B.S. Nursing", institution: "State U", isBase: true }),
        created_at: "",
        updated_at: "",
      },
    ];
    (invoke as any).mockImplementation(async (cmd: string) => {
      if (cmd === "get_person") return JSON.stringify(person);
      if (cmd === "list_library_items") return rows;
      if (cmd === "list_profiles") return [];
      throw new Error(cmd);
    });

    const onApply = vi.fn();
    const onClose = vi.fn();
    render(
      <TailorModal
        currentData={getEmptyResumeData()}
        onApply={onApply}
        onClose={onClose}
        onOpenDetails={vi.fn()}
      />
    );

    // Step 1: Enter job details
    await waitFor(() => expect(screen.getByLabelText("Job description (optional)")).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("Job description (optional)"), {
      target: { value: "Seeking an RN experienced in patient care, triage, and HIPAA compliance." },
    });
    fireEvent.click(screen.getByTestId("btn-tailor-next"));

    // Step 2: Review match & pick content
    await waitFor(() => expect(screen.getByTestId("manual-tailor-panel")).toBeInTheDocument());
    expect(screen.getByRole("region", { name: "Match preview" })).toHaveTextContent(/\d+% match/);

    fireEvent.change(screen.getByLabelText("Contact variation"), { target: { value: "pv-1" } });
    fireEvent.click(screen.getByText("Customize highlights (2/2)"));
    fireEvent.click(screen.getByLabelText("Organized breakroom schedule"));
    fireEvent.click(screen.getByText("Apply to resume"));

    expect(onApply).toHaveBeenCalledTimes(1);
    const next = onApply.mock.calls[0][0];
    expect(next.personal).toMatchObject({ name: "Jane Doe", email: "jane@care.org", title: "Registered Nurse" });
    expect(next.experience[0].bullets).toEqual(["Delivered patient care and triage in ER"]);
    expect(next.education[0]).toMatchObject({ degree: "B.S. Nursing", institution: "State U" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
