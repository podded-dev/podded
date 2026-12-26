import type { Metadata } from "next";
import { operator } from "@/lib/operator";
import { site } from "@/lib/site";
import { LegalPage, LegalSection } from "../legal-page";

export const metadata: Metadata = {
  title: "Legal notice",
  alternates: { canonical: "/legal" },
};

export default function LegalNoticePage() {
  return (
    <LegalPage title="Legal notice">
      <LegalSection title="Publisher">
        <p>
          The site {site.name} (podded.dev) and the dashboard (app.podded.dev) are published by{" "}
          <strong>{operator.publisherName}</strong>, {operator.publisherAddress}.
        </p>
        <p>Registration: {operator.publisherRegistration}.</p>
        <p>Publication director: {operator.publicationDirector}.</p>
      </LegalSection>

      <LegalSection title="Contact">
        <p>
          <a href={`mailto:${operator.contactEmail}`} className="text-foreground underline">
            {operator.contactEmail}
          </a>
        </p>
      </LegalSection>

      <LegalSection title="Hosting">
        <ul>
          <li>
            <strong>Website:</strong> {operator.websiteHost.name}, {operator.websiteHost.address}.
          </li>
          <li>
            <strong>Dashboard:</strong> {operator.dashboardHost.name},{" "}
            {operator.dashboardHost.address}.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="Personal data">
        <p>
          See the{" "}
          <a href="/privacy" className="text-foreground underline">
            privacy statement
          </a>
          .
        </p>
      </LegalSection>
    </LegalPage>
  );
}
