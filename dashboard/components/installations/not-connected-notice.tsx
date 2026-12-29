/** In place of what depends on an installation's mode, while its machine has never connected. */
export function NotConnectedNotice() {
  return (
    <p className="text-muted-foreground text-sm">
      The machine has not connected yet. What it runs appears here once it does.
    </p>
  );
}
