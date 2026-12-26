import type { Metadata } from "next";
import { operator } from "@/lib/operator";
import { site } from "@/lib/site";
import { LegalPage, LegalSection } from "../legal-page";

export const metadata: Metadata = {
  title: "Privacy statement",
  alternates: { canonical: "/privacy" },
};

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy statement" updated={operator.privacyUpdated}>
      <LegalSection title="Who runs the service">
        <p>
          {site.name} is run by {operator.publisherName}, {operator.publisherAddress}. To ask a
          question about your data, write to{" "}
          <a href={`mailto:${operator.contactEmail}`} className="text-foreground underline">
            {operator.contactEmail}
          </a>
          .
        </p>
      </LegalSection>

      <LegalSection title="What the dashboard stores">
        <p>
          The dashboard (app.podded.dev) is where you register your servers and choose settings. It
          stores:
        </p>
        <ul>
          <li>your account email address;</li>
          <li>your organization, and its members;</li>
          <li>your installations, and their status (for example, online or offline);</li>
          <li>the settings you choose, and the audit log of changes made to them;</li>
          <li>
            if you sign in with Google, the email address and name that Google gives us. Nothing
            else is requested from your Google account.
          </li>
        </ul>
        <p>
          Passwords are stored only as a one-way hash by our sign-in service. We never see them.
        </p>
      </LegalSection>

      <LegalSection title="What it does not store">
        <p>
          <strong>
            Your chats, your files and your prompts stay on your own machine. They are never sent to
            the dashboard.
          </strong>{" "}
          The small agent on your machine asks the dashboard for settings and reports back its
          status. It does not send what your team writes or uploads.
        </p>
      </LegalSection>

      <LegalSection title="If you connect GitHub">
        <p>
          Preview environments use the Podded GitHub App. You choose which repositories it can see
          when you install it, and you can uninstall it from GitHub at any time.
        </p>
        <p>In those repositories, the App can:</p>
        <ul>
          <li>read repository metadata (its name, and whether it is private);</li>
          <li>
            read pull requests: their title, description, review comments, and the list of changed
            files with their changes;
          </li>
          <li>create deployments, to show a preview link on a pull request.</li>
        </ul>
        <p>
          <strong>
            It cannot read your repository&apos;s code, push to it, or reach your machines.
          </strong>{" "}
          Your machine fetches the code itself, with its own access, and never receives a GitHub
          token.
        </p>
        <p>
          The dashboard keeps only the GitHub account the App is installed on and, for each pull
          request with a preview, its repository, number, title, branch, latest commit and state. It
          never keeps descriptions, comments, authors, changes or file names.
        </p>
        <p>
          The App&apos;s private key is kept on the dashboard server, outside the database. If it
          leaked, someone could do what the App can do above: read pull requests and post a fake
          preview link. Not read your code, push, or reach a machine.
        </p>
      </LegalSection>

      <LegalSection title="Who processes data for the dashboard">
        <p>These services handle the data above on our behalf:</p>
        <ul>
          <li>
            <strong>Dashboard server:</strong> {operator.dashboardHost.name}, servers in{" "}
            {operator.dashboardHost.location}.
          </li>
          <li>
            <strong>Database and sign-in:</strong> Supabase, region {operator.databaseRegion}.
          </li>
          <li>
            <strong>Emails</strong> (sign-up confirmation, password reset): {operator.mailProvider},{" "}
            {operator.mailProviderLocation}.
          </li>
          <li>
            <strong>Website and DNS:</strong> {operator.websiteHost.name} serves podded.dev and
            handles the domain name.
          </li>
          <li>
            <strong>Google</strong>, only if you choose to sign in with it.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="Cookies">
        <p>
          The dashboard sets only the cookies needed to keep you signed in. The website (podded.dev)
          sets no cookies and has no analytics or tracking.
        </p>
      </LegalSection>

      <LegalSection title="Your data, and deleting it">
        <p>
          To see, correct or delete the data we hold about you, or to delete your account, write to{" "}
          <a href={`mailto:${operator.contactEmail}`} className="text-foreground underline">
            {operator.contactEmail}
          </a>{" "}
          from the email address of your account. We will reply and act on the request.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
