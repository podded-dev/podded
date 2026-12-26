import { Logo } from "@/components/shell/logo";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-8">
      {/* The website's soft glow, so the handoff from podded.dev feels like one product. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-32 left-1/4 h-80 w-[36rem] rounded-full bg-[rgba(40,120,240,0.13)] blur-[90px]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute right-1/4 -bottom-32 h-80 w-[36rem] rounded-full bg-[rgba(101,84,232,0.13)] blur-[90px]"
      />
      <div className="relative w-full max-w-sm">
        <div className="mb-6 flex justify-center">
          <Logo size={28} />
        </div>
        {children}
      </div>
    </main>
  );
}
