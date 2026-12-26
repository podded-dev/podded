import { site } from "./site";

/** Marks a value only the owner can supply. The privacy and legal pages cannot ship while one is left. */
export const TO_FILL = "TO FILL";

/**
 * Everything the privacy statement and the legal notice say about who runs the service and where
 * the data goes. The owner fills the values marked TO_FILL (and checks the rest, in particular what
 * French and EU law require in a legal notice). `next build` refuses to build while any is left.
 */
export const operator = {
  /** Name of the person or company that publishes the site. */
  publisherName: TO_FILL,
  /** Postal address of the publisher. */
  publisherAddress: TO_FILL,
  /** Registration details if a company (for example RCS or SIREN number), or the word "none". */
  publisherRegistration: TO_FILL,
  /** Who is responsible for what is published (the "directeur de la publication"). */
  publicationDirector: TO_FILL,
  /** Contact address, also where people ask for their data to be deleted. */
  contactEmail: site.contactEmail,
  /** The date the statement was last changed, for example "12 November 2026". */
  privacyUpdated: TO_FILL,

  /** Hosts, as plain facts: who they are, and where their servers are. */
  websiteHost: { name: "Cloudflare, Inc.", address: TO_FILL },
  dashboardHost: { name: "Hetzner Online GmbH", location: TO_FILL, address: TO_FILL },
  /** The Supabase project: the database and the sign-in. */
  databaseRegion: TO_FILL,
  /** The service that sends the dashboard's emails (sign-up confirmation, password reset). */
  mailProvider: TO_FILL,
  mailProviderLocation: TO_FILL,
};

/** Dotted names of every value in `config` that is empty or still marked TO_FILL. */
export function unfilledFields(config: object, prefix = ""): string[] {
  return Object.entries(config).flatMap(([key, value]) => {
    const name = `${prefix}${key}`;
    if (typeof value === "string") {
      return value.trim() === "" || value.includes(TO_FILL) ? [name] : [];
    }
    return value && typeof value === "object" ? unfilledFields(value, `${name}.`) : [];
  });
}

/** Throws, naming the values, if anything the legal pages need is still missing. */
export function assertOperatorFilled(config: object = operator): void {
  const missing = unfilledFields(config);
  if (missing.length > 0) {
    throw new Error(
      `The privacy and legal pages cannot be built: fill in lib/operator.ts first (${missing.join(", ")}).`,
    );
  }
}
