"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { roleConsole } from "@/lib/content";
import { prefersStill, useInView } from "./use-in-view";

/**
 * A role to play with, as one board: a switch per host, wired to a light on each of the three pods
 * made from the role. Each change is saved as a numbered version that can be gone back to. It shows
 * itself once, by allowing one host when it comes into view, unless the visitor got there first.
 */

type Version = { number: number; hosts: readonly string[]; note: string };

const [LATEST] = roleConsole.versions;

export function RoleConsole() {
  const { ref, inView } = useInView<HTMLDivElement>();
  const [versions, setVersions] = useState<readonly Version[]>(roleConsole.versions);
  const [touched, setTouched] = useState(false);
  const shown = useRef(false);
  const current = versions[0] ?? LATEST;

  const save = useCallback((hosts: readonly string[], note: string) => {
    setVersions((all) => [{ number: all[0].number + 1, hosts, note }, ...all].slice(0, 3));
  }, []);

  useEffect(() => {
    if (!inView || touched || shown.current || prefersStill()) return;
    const timer = setTimeout(() => {
      shown.current = true;
      save([...LATEST.hosts, roleConsole.demo], `${roleConsole.demo} allowed`);
    }, 1400);
    return () => clearTimeout(timer);
  }, [inView, touched, save]);

  const toggle = (host: string) => {
    const allowed = current.hosts.includes(host);
    setTouched(true);
    save(
      allowed ? current.hosts.filter((h) => h !== host) : [...current.hosts, host],
      `${host} ${allowed ? "removed" : "allowed"}`,
    );
  };

  const restore = (version: Version) => {
    setTouched(true);
    save(version.hosts, `back to version ${version.number}`);
  };

  return (
    <div ref={ref} className="grid lg:grid-cols-[1fr_24rem]">
      <div className="min-w-0 px-7 pb-7 sm:px-10 sm:pb-10">
        <div className="flex items-end justify-between gap-4 pb-3">
          <p>
            <span className="block text-sm text-[#9aa3c2]">Role</span>
            <span className="text-2xl font-semibold tracking-tight">{roleConsole.role}</span>
          </p>
          <p aria-hidden="true" className="flex flex-none text-center text-base font-semibold">
            {roleConsole.pods.map((pod) => (
              <span key={pod} className="w-12 sm:w-20">
                {pod}
              </span>
            ))}
          </p>
        </div>
        <ul aria-label={`Hosts the ${roleConsole.role} role may reach`}>
          {roleConsole.hosts.map((host) => {
            const on = current.hosts.includes(host);
            return (
              <li key={host} className="border-t border-white/12">
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  onClick={() => toggle(host)}
                  className="group flex min-h-16 w-full cursor-pointer items-center gap-4 text-left max-sm:flex-wrap max-sm:gap-y-2 max-sm:py-3.5"
                >
                  <span
                    aria-hidden="true"
                    className={`relative h-7 w-12 flex-none rounded-full transition-colors ${
                      on ? "bg-[#62d99a]" : "bg-[#39456f] group-hover:bg-[#47547f]"
                    }`}
                  >
                    <span
                      className={`absolute top-1 left-1 size-5 rounded-full bg-white transition-transform motion-reduce:transition-none ${on ? "translate-x-5" : ""}`}
                    />
                  </span>
                  <span
                    className={`flex-none font-mono text-[15px] transition-colors max-sm:order-first max-sm:basis-full sm:text-base ${on ? "text-white" : "text-[#9aa3c2]"}`}
                  >
                    {host}
                  </span>
                  {/* The wire from the switch to the pods, then a light on each */}
                  <span
                    aria-hidden="true"
                    className="relative h-0.5 flex-1 rounded-full bg-[#2c3658]"
                  >
                    <span
                      className={`role-wire absolute inset-0 rounded-full bg-[#62d99a] ${on ? "" : "scale-x-0"}`}
                    />
                  </span>
                  <span aria-hidden="true" className="flex flex-none">
                    {roleConsole.pods.map((pod, i) => (
                      <span key={pod} className="flex w-12 justify-center sm:w-20">
                        <span
                          className={`role-light flex size-8 items-center justify-center rounded-full border-2 sm:size-9 ${
                            on
                              ? "border-[#62d99a] bg-[#62d99a] text-[#0b1020]"
                              : "border-[#39456f] text-transparent"
                          }`}
                          style={{ transitionDelay: `${on ? 220 + i * 130 : i * 130}ms` }}
                        >
                          <svg viewBox="0 0 16 16" className="size-4">
                            <path
                              d="M3.5 8.5l3 3 6-7"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        </span>
                      </span>
                    ))}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <p className="border-t border-white/12 pt-4 text-[15px] text-[#9aa3c2]">
          {roleConsole.hint}
        </p>
      </div>

      <div className="flex min-w-0 flex-col justify-center bg-[#121a33] p-7 sm:p-10">
        <div>
          <p className="text-xl font-semibold tracking-tight">{roleConsole.history}</p>
          <ol className="mt-3" aria-live={touched ? "polite" : "off"}>
            {versions.map((version, i) => (
              <li
                key={version.number}
                className={`feed-row flex h-14 items-center gap-3 border-t border-white/12 text-sm ${i === 0 ? "" : "text-[#9aa3c2]"}`}
              >
                <span
                  className={`w-9 flex-none font-mono font-medium ${i === 0 ? "text-brand" : ""}`}
                >
                  v{version.number}
                </span>
                <span className="min-w-0 flex-1 leading-snug">{version.note}</span>
                {i === 0 ? (
                  <span className="flex-none">running</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => restore(version)}
                    aria-label={`Go back to version ${version.number}`}
                    className="-mr-2 h-11 flex-none cursor-pointer px-2 font-medium text-[#f3f5fc] underline decoration-[#47547f] underline-offset-4 hover:decoration-[#f3f5fc]"
                  >
                    Go back
                  </button>
                )}
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}
