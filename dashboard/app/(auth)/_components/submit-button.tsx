import { Button } from "@/components/ui/button";

export function SubmitButton({
  pending,
  children,
  pendingLabel,
}: {
  pending: boolean;
  children: React.ReactNode;
  pendingLabel: string;
}) {
  return (
    // Amber, like the website's button that leads here.
    <Button
      type="submit"
      size="lg"
      className="bg-brand text-brand-foreground hover:bg-brand/85 w-full"
      disabled={pending}
    >
      {pending ? pendingLabel : children}
    </Button>
  );
}
