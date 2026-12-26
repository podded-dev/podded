// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const saveCostInputs = vi.fn();
vi.mock("./actions", () => ({
  saveCostInputs: (id: string, inputs: unknown) => saveCostInputs(id, inputs),
}));

import { NO_COST_INPUTS } from "@/lib/cost-inputs";

import { CostInputsForm } from "./cost-inputs-form";

afterEach(cleanup);
beforeEach(() => saveCostInputs.mockReset().mockResolvedValue({ status: "ok" }));

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));

function form(models = ["qwen3-coder", "llama-70b"]) {
  return render(<CostInputsForm installationId="i-1" initial={NO_COST_INPUTS} models={models} />);
}

describe("CostInputsForm", () => {
  it("saves the seats, their price and the price of each model that has one", async () => {
    form();
    type("Seats", "12");
    type("Price per seat per month (USD)", "100");
    type("Input price of qwen3-coder", "0.5");
    type("Output price of qwen3-coder", "1.2");
    submit();
    await waitFor(() => expect(saveCostInputs).toHaveBeenCalled());
    expect(saveCostInputs).toHaveBeenCalledWith("i-1", {
      claudeSeats: 12,
      claudeSeatPriceUsd: 100,
      // llama-70b has no price typed, so it is simply not priced.
      modelPrices: { "qwen3-coder": { input: 0.5, output: 1.2 } },
    });
    expect((await screen.findByRole("status")).textContent).toBe("Saved.");
  });

  it("says what is wrong before asking the server, and sends nothing", () => {
    form();
    type("Seats", "1.5");
    submit();
    expect(screen.getByRole("alert").textContent).toBe(
      "Enter the number of seats as a whole number.",
    );
    expect(saveCostInputs).not.toHaveBeenCalled();
  });

  it("refuses half a price", () => {
    form();
    type("Input price of qwen3-coder", "0.5");
    submit();
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(saveCostInputs).not.toHaveBeenCalled();
  });

  it("shows the server's refusal", async () => {
    saveCostInputs.mockResolvedValue({
      status: "error",
      message: "You are not allowed to do that.",
    });
    form();
    submit();
    expect((await screen.findByRole("alert")).textContent).toBe("You are not allowed to do that.");
  });

  it("points to the model gateway when there is no model to price", () => {
    form([]);
    expect(screen.getByText(/Add a model to the model gateway first/)).toBeTruthy();
  });
});
