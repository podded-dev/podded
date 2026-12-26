import { z } from "zod";

export type EnvSource = Record<string, string | undefined>;

const nonEmpty = z.string().min(1, "is required");

export const publicEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: nonEmpty,
  NEXT_PUBLIC_SITE_URL: z.url(),
  // The public landing page (e.g. https://podded.dev). Optional: without it, logging out goes to /login.
  NEXT_PUBLIC_LANDING_URL: z.preprocess((v) => (v === "" ? undefined : v), z.url().optional()),
});

export type PublicEnv = z.infer<typeof publicEnvSchema>;

export function parseEnv<T extends z.ZodType>(schema: T, source: EnvSource): z.infer<T> {
  const result = schema.safeParse(source);
  if (result.success) return result.data;

  // Only names and reasons go in the message, never the values (they can be secrets).
  const lines = result.error.issues.map((issue) => {
    const name = issue.path.join(".");
    const missing = source[name] === undefined || source[name] === "";
    return `  - ${name}: ${missing ? "is missing" : "is invalid"}`;
  });
  throw new Error(
    `Invalid environment variables:\n${lines.join("\n")}\nSee .env.example for the full list.`,
  );
}

export function parsePublicEnv(source: EnvSource): PublicEnv {
  return parseEnv(publicEnvSchema, source);
}

// Next.js only inlines NEXT_PUBLIC_* when they are read as literal property accesses.
export function getPublicEnv(): PublicEnv {
  return parsePublicEnv({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
    NEXT_PUBLIC_LANDING_URL: process.env.NEXT_PUBLIC_LANDING_URL,
  });
}
