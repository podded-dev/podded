import type { FormState } from "../(auth)/form-state";

/** Same as the auth forms' state, except the value to put back is the organization name. */
export type OnboardingState = Omit<FormState, "values"> & { values?: { name?: string } };

export const initialOnboardingState: OnboardingState = { status: "idle" };
