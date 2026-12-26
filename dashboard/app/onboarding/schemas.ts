import { z } from "zod";

const MIN_CHARACTERS = 2;
const MAX_CHARACTERS = 60;

// The database counts characters (code points). String.length counts UTF-16 units, so an emoji
// would count twice: spread the string to count the same way.
const countCharacters = (value: string) => [...value].length;

// .trim() removes all Unicode whitespace; create_organization() trims space, tab, CR and LF only.
// That is safe (this runs first and its result is a subset), but keep the two rules in step.
export const createOrganizationSchema = z.object({
  name: z
    .string({ error: "Enter a name for your organization." })
    .trim()
    .refine((value) => countCharacters(value) >= MIN_CHARACTERS, "Use at least 2 characters.")
    .refine((value) => countCharacters(value) <= MAX_CHARACTERS, "Use at most 60 characters."),
});
