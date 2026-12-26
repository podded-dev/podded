"use client";

import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { type CostInputs, costInputsSchema } from "@/lib/cost-inputs";

import { saveCostInputs } from "./actions";

const INPUT =
  "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-10 w-full rounded-lg border px-3 text-base transition-colors outline-none focus-visible:ring-3 sm:text-sm";

/** A price field holds text while it is typed; "" is not a number yet. */
const toNumber = (text: string) => (text.trim() === "" ? Number.NaN : Number(text));

/**
 * What only the client knows (#187): how many Claude seats they pay for and at what price, and what
 * their provider charges per million tokens for each model. Checked here for a quick answer and again
 * on the server, which is the one that counts.
 */
export function CostInputsForm({
  installationId,
  initial,
  models,
}: {
  installationId: string;
  initial: CostInputs;
  /** The models to price: those of the gateway's settings and any that were used. */
  models: string[];
}) {
  const id = useId();
  const [seats, setSeats] = useState(String(initial.claudeSeats));
  const [seatPrice, setSeatPrice] = useState(String(initial.claudeSeatPriceUsd));
  const [prices, setPrices] = useState(() =>
    Object.fromEntries(
      models.map((model) => [
        model,
        {
          input: initial.modelPrices[model] ? String(initial.modelPrices[model].input) : "",
          output: initial.modelPrices[model] ? String(initial.modelPrices[model].output) : "",
        },
      ]),
    ),
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setMessage(null);
    // A model with no price typed is simply not priced; one with half a price is a mistake.
    const modelPrices: CostInputs["modelPrices"] = {};
    for (const [model, price] of Object.entries(prices)) {
      if (price.input.trim() === "" && price.output.trim() === "") continue;
      modelPrices[model] = { input: toNumber(price.input), output: toNumber(price.output) };
    }
    const parsed = costInputsSchema.safeParse({
      claudeSeats: toNumber(seats),
      claudeSeatPriceUsd: toNumber(seatPrice),
      modelPrices,
    });
    if (!parsed.success) {
      setMessage({ kind: "error", text: parsed.error.issues[0].message });
      return;
    }
    setBusy(true);
    const result = await saveCostInputs(installationId, parsed.data);
    setBusy(false);
    setMessage(
      result.status === "ok"
        ? { kind: "ok", text: "Saved." }
        : { kind: "error", text: result.message },
    );
  }

  return (
    <form onSubmit={submit} className="max-w-xl space-y-6" noValidate>
      <fieldset className="space-y-3">
        <legend className="text-lg font-semibold tracking-tight">Your Claude seats</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm" htmlFor={`${id}-seats`}>
            <span className="font-medium">Seats</span>
            <input
              id={`${id}-seats`}
              className={INPUT}
              inputMode="numeric"
              value={seats}
              onChange={(event) => setSeats(event.target.value)}
            />
          </label>
          <label className="space-y-1 text-sm" htmlFor={`${id}-seat-price`}>
            <span className="font-medium">Price per seat per month (USD)</span>
            <input
              id={`${id}-seat-price`}
              className={INPUT}
              inputMode="decimal"
              value={seatPrice}
              onChange={(event) => setSeatPrice(event.target.value)}
            />
          </label>
        </div>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-lg font-semibold tracking-tight">
          Open model prices (USD per million tokens)
        </legend>
        {models.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            Add a model to the model gateway first: its price goes here.
          </p>
        ) : (
          models.map((model) => (
            <div key={model} className="grid items-end gap-3 sm:grid-cols-[1fr_8rem_8rem]">
              <span className="text-sm font-medium break-all">{model}</span>
              <label className="space-y-1 text-sm" htmlFor={`${id}-${model}-in`}>
                <span className="text-muted-foreground">Input</span>
                <input
                  id={`${id}-${model}-in`}
                  aria-label={`Input price of ${model}`}
                  className={INPUT}
                  inputMode="decimal"
                  value={prices[model].input}
                  onChange={(event) =>
                    setPrices({
                      ...prices,
                      [model]: { ...prices[model], input: event.target.value },
                    })
                  }
                />
              </label>
              <label className="space-y-1 text-sm" htmlFor={`${id}-${model}-out`}>
                <span className="text-muted-foreground">Output</span>
                <input
                  id={`${id}-${model}-out`}
                  aria-label={`Output price of ${model}`}
                  className={INPUT}
                  inputMode="decimal"
                  value={prices[model].output}
                  onChange={(event) =>
                    setPrices({
                      ...prices,
                      [model]: { ...prices[model], output: event.target.value },
                    })
                  }
                />
              </label>
            </div>
          ))
        )}
      </fieldset>

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </Button>
        {message ? (
          <p
            role={message.kind === "error" ? "alert" : "status"}
            className={message.kind === "error" ? "text-destructive text-sm" : "text-sm"}
          >
            {message.text}
          </p>
        ) : null}
      </div>
    </form>
  );
}
