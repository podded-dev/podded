import Link from "next/link";

import { LostPage } from "@/components/shell/lost-page";
import { buttonVariants } from "@/components/ui/button";

/** An address that leads nowhere, and an installation the user's organization does not have. */
export default function NotFound() {
  return (
    <LostPage
      title="There is nothing at this address"
      description="The link may be wrong, or it leads to an installation your organization does not have."
    >
      <Link href="/installations" className={buttonVariants()}>
        Go to your installations
      </Link>
    </LostPage>
  );
}
