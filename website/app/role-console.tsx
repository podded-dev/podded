"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { roleConsole } from "@/lib/content";
import { Dome, RobotDefs } from "./robot";
import { prefersStill, useInView } from "./use-in-view";

/**
 * A role to play with: switch a host on or off and the three pods made from the role follow, each
 * change saved as a numbered version that can be gone back to. It shows itself once, by allowing one
 * host when it comes into view, unless the visitor got there first.
 */

type Version = { number: number; hosts: readonly string[]; note: string };

const [LATEST] = roleConsole.versions;

export function RoleConsole() {
  const { ref, inView } = useInView<HTMLDivElement>();
  const [versions, setVersions] = useState<readonly Version[]>(roleConsole.versions);
  const [startled, setStartled] = useState(false);
  const [touched, setTouched] = useState(false);
  const shown = useRef(false);
  const current = versions[0] ?? LATEST;

  const save = useCallback((hosts: readonly string[], note: string) => {
    setVersions((all) => [{ number: all[0].number + 1, hosts, note }, ...all].slice(0, 3));
  }, []);

  // Losing a host startles the robots for a moment.
  useEffect(() => {
    if (!startled) return;
    const timer = setTimeout(() => setStartled(false), 1100);
    return () => clearTimeout(timer);
  }, [startled]);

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
    setStartled(allowed);
    save(
      allowed ? current.hosts.filter((h) => h !== host) : [...current.hosts, host],
      `${host} ${allowed ? "removed" : "allowed"}`,
    );
  };

  const restore = (version: Version) => {
    setTouched(true);
    setStartled(version.hosts.length < current.hosts.length);
    save(version.hosts, `back to version ${version.number}`);
  };

  const lights = roleConsole.hosts.map((host) => current.hosts.includes(host));

  return (
    <div ref={ref} className="grid lg:grid-cols-[25rem_1fr]">
      <div className="flex min-w-0 flex-col bg-[#121a33] p-7 sm:p-10">
        <p className="text-sm text-[#9aa3c2]">Role</p>
        <p className="text-2xl font-semibold tracking-tight">{roleConsole.role}</p>
        <ul className="mt-5" aria-label={`Hosts the ${roleConsole.role} role may reach`}>
          {roleConsole.hosts.map((host, i) => (
            <li key={host} className="border-t border-white/12">
              <button
                type="button"
                role="switch"
                aria-checked={lights[i]}
                onClick={() => toggle(host)}
                className="group flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 text-left lg:min-h-16"
              >
                <span
                  className={`min-w-0 font-mono text-sm break-all transition-colors ${lights[i] ? "text-white" : "text-[#9aa3c2]"}`}
                >
                  {host}
                </span>
                <span
                  aria-hidden="true"
                  className={`relative h-6 w-11 flex-none rounded-full transition-colors ${
                    lights[i] ? "bg-[#62d99a]" : "bg-[#39456f] group-hover:bg-[#47547f]"
                  }`}
                >
                  <span
                    className={`absolute top-1 left-1 size-4 rounded-full bg-white transition-transform motion-reduce:transition-none ${lights[i] ? "translate-x-5" : ""}`}
                  />
                </span>
              </button>
            </li>
          ))}
        </ul>
        <p className="mt-auto border-t border-white/12 pt-4 text-[15px] text-[#9aa3c2]">
          {roleConsole.hint}
        </p>
      </div>

      <div className="flex min-w-0 flex-col justify-between gap-8 p-7 sm:p-10">
        <ul className="grid grid-cols-3 gap-2 sm:gap-6">
          {roleConsole.pods.map((pod, i) => (
            <li key={pod} className="min-w-0 text-center">
              <svg
                viewBox="60 40 440 530"
                aria-hidden="true"
                data-busy={(inView && !startled) || undefined}
                className={`block w-full ${startled ? "text-[#ff7a6e]" : "text-[#62d99a]"}`}
              >
                <RobotDefs id={`role-${pod}`} />
                <Dome
                  id={`role-${pod}`}
                  name=""
                  mood={startled ? "surprised" : "calm"}
                  lights={lights}
                  delay={i * 160}
                />
              </svg>
              <p className="mt-2 font-medium">{pod}</p>
              <p className="text-sm text-[#9aa3c2]">
                {current.hosts.length} {current.hosts.length === 1 ? "host" : "hosts"}
              </p>
            </li>
          ))}
        </ul>

        <div>
          <p className="text-sm text-[#9aa3c2]">{roleConsole.history}</p>
          <ol className="mt-2" aria-live={touched ? "polite" : "off"}>
            {versions.map((version, i) => (
              <li
                key={version.number}
                className={`feed-row flex h-11 items-center gap-3 border-t border-white/12 text-sm ${i === 0 ? "" : "text-[#9aa3c2]"}`}
              >
                <span
                  className={`w-9 flex-none font-mono font-medium ${i === 0 ? "text-brand" : ""}`}
                >
                  v{version.number}
                </span>
                <span className="min-w-0 flex-1 truncate">{version.note}</span>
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
