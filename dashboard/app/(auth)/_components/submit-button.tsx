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
    <Button type="submit" size="lg" className="bg-brand-gradient w-full" disabled={pending}>
      {pending ? pendingLabel : children}
    </Button>
  );
}
