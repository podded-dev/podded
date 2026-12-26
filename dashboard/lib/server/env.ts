import "server-only";

import { z } from "zod";

import { type EnvSource, parseEnv, publicEnvSchema } from "@/lib/env";

const serverEnvSchema = publicEnvSchema.extend({
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1, "is required"),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export function parseServerEnv(source: EnvSource): ServerEnv {
  return parseEnv(serverEnvSchema, source);
}

export function getServerEnv(): ServerEnv {
  return parseServerEnv(process.env);
}
