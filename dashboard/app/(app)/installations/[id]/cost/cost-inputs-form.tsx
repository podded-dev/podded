"use client";

import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { type CostInputs, costInputsSchema } from "@/lib/cost-inputs";

import { saveCostInputs } from "./actions";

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
          <div className="space-y-1">
            <Label htmlFor={`${id}-seats`}>Seats</Label>
            <Input
              id={`${id}-seats`}
              inputMode="numeric"
              value={seats}
              onChange={(event) => setSeats(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-seat-price`}>Price per seat per month (USD)</Label>
            <Input
              id={`${id}-seat-price`}
              inputMode="decimal"
              value={seatPrice}
              onChange={(event) => setSeatPrice(event.target.value)}
            />
          </div>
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
              <div className="space-y-1">
                <Label htmlFor={`${id}-${model}-in`} className="text-muted-foreground font-normal">
                  Input
                </Label>
                <Input
                  id={`${id}-${model}-in`}
                  aria-label={`Input price of ${model}`}
                  inputMode="decimal"
                  value={prices[model].input}
                  onChange={(event) =>
                    setPrices({
                      ...prices,
                      [model]: { ...prices[model], input: event.target.value },
                    })
                  }
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-${model}-out`} className="text-muted-foreground font-normal">
                  Output
                </Label>
                <Input
                  id={`${id}-${model}-out`}
                  aria-label={`Output price of ${model}`}
                  inputMode="decimal"
                  value={prices[model].output}
                  onChange={(event) =>
                    setPrices({
                      ...prices,
                      [model]: { ...prices[model], output: event.target.value },
                    })
                  }
                />
              </div>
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
