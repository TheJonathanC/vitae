import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import TailorModal from "../TailorModal";
import { invoke } from "@tauri-apps/api/tauri";
import { getEmptyResumeData } from "../../utils/templateEngine";

vi.mock("@tauri-apps/api/tauri", () => ({ invoke: vi.fn() }));

describe("TailorModal", () => {
  beforeEach(() => vi.clearAllMocks());

  it("loads saved details, auto-picks or manually tailors, and applies to the open resume", async () => {
    const person = {
      name: "Jane Doe",
      email: "jane@base.com",
      variations: [{ id: "pv-1", label: "ML Focus", title: "ML Engineer", email: "jane@ml.com" }],
    };
    const rows = [
      {
        id: "e1",
        kind: "experience",
        data: JSON.stringify({
          role: "Backend Engineer",
          company: "Acme",
          bullets: ["Built Python ML pipelines", "Managed office supplies"],
        }),
        created_at: "",
        updated_at: "",
      },
      {
        id: "edu1",
        kind: "education",
        data: JSON.stringify({ degree: "B.S. CS", institution: "State U", isBase: true }),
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

    await waitFor(() => expect(screen.getByTestId("manual-tailor-panel")).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("Job description (optional)"), {
      target: { value: "We need Python and ML experience." },
    });
    expect(await screen.findByRole("region", { name: "Match preview" })).toHaveTextContent(/\d+%/);

    fireEvent.change(screen.getByLabelText("Personal details variation"), { target: { value: "pv-1" } });
    fireEvent.click(screen.getByLabelText("Managed office supplies"));
    fireEvent.click(screen.getByText("Apply to resume"));

    expect(onApply).toHaveBeenCalledTimes(1);
    const next = onApply.mock.calls[0][0];
    expect(next.personal).toMatchObject({ name: "Jane Doe", email: "jane@ml.com", title: "ML Engineer" });
    expect(next.experience[0].bullets).toEqual(["Built Python ML pipelines"]);
    expect(next.education[0]).toMatchObject({ degree: "B.S. CS", institution: "State U" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
