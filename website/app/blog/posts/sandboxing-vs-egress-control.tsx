import {
  Arrow,
  Callout,
  DiagramLabel,
  Figure,
  Flow,
  H2,
  H3,
  LI,
  Node,
  NumLI,
  OL,
  P,
  Table,
  UL,
} from "../prose";

export function SandboxingVsEgressControl() {
  return (
    <>
      <H2>One Agent, Two Risks</H2>

      <P>
        Imagine a developer on your team — call her Ana — is working on your payments service. She
        opens a coding agent, points it at a failing test, and goes to make coffee. The agent reads
        the repository, edits a few files, runs the suite, reads the stack trace, installs a package
        it thinks will help, and tries again.
      </P>
      <P>
        Most of the time this is exactly what you want. But look at what just happened: a process
        you did not write, acting on instructions you did not read, ran commands on a machine that
        can reach your infrastructure. It installed something from the internet. It had Ana&apos;s
        shell, Ana&apos;s filesystem, and Ana&apos;s network.
      </P>
      <P>Two very different things can go wrong here, and they fail in opposite directions.</P>
      <P>
        The first is{" "}
        <strong className="text-foreground font-medium">what the agent can touch</strong>. A
        confused agent running <code className="font-mono text-[0.9em]">rm</code> in the wrong
        directory, a dependency with a malicious install script, a test harness that writes outside
        its fixture folder. The damage moves <em>inward</em>, toward the machine and everything else
        on it.
      </P>
      <P>
        The second is{" "}
        <strong className="text-foreground font-medium">what the agent can reach</strong>. Source
        code posted to a paste site, credentials sent to an endpoint that was not in the plan, a
        package pulled from a registry nobody vetted. The damage moves <em>outward</em>, toward the
        internet.
      </P>

      <Figure
        summary="An agent inside a pod has two distinct risk directions. Inward, toward the host machine, other developers' pods, and the cluster. Outward, toward the internet: package registries, model APIs, and arbitrary unknown hosts."
        caption="The same process, two directions of blast radius. Containing one does nothing about the other."
      >
        <div className="mx-auto flex max-w-lg flex-col items-center gap-5">
          <Node label="coding agent" sub="untrusted by default" tone="brand" className="w-48" />
          <div className="grid w-full gap-5 sm:grid-cols-2">
            <div className="flex flex-col items-center gap-2">
              <svg viewBox="0 0 8 28" className="h-7 w-2">
                <line x1="4" y1="0" x2="4" y2="21" stroke="#f0847c" strokeWidth="1.5" />
                <path d="M1.5 21 L4 27 L6.5 21 Z" fill="#f0847c" />
              </svg>
              <DiagramLabel>inward</DiagramLabel>
              <Node
                label="the host machine"
                sub="other pods · the cluster"
                tone="bad"
                className="w-full"
              />
            </div>
            <div className="flex flex-col items-center gap-2">
              <svg viewBox="0 0 8 28" className="h-7 w-2">
                <line x1="4" y1="0" x2="4" y2="21" stroke="#f0847c" strokeWidth="1.5" />
                <path d="M1.5 21 L4 27 L6.5 21 Z" fill="#f0847c" />
              </svg>
              <DiagramLabel>outward</DiagramLabel>
              <Node
                label="the internet"
                sub="registries · APIs · anywhere"
                tone="bad"
                className="w-full"
              />
            </div>
          </div>
        </div>
      </Figure>

      <P>
        Before the agent runs a single command, your setup has to answer three questions:{" "}
        <em>what can this process do to the machine</em>, <em>where is it allowed to connect</em>,
        and <em>how would you know afterwards</em>. The first is a sandboxing problem. The second
        and third are egress problems. They are solved by different tools, and solving one well
        tells you nothing about the other.
      </P>

      <H2>Sandboxing: Containing What Runs</H2>

      <P>
        Most teams start without one. The agent runs on the developer&apos;s laptop, or on a shared
        box, with the same permissions as the person who launched it. That works right up until it
        does not — and when it stops working, the cleanup is expensive, because the damage happened
        somewhere you were not watching.
      </P>
      <P>
        A sandbox draws a boundary around the process and makes it the only world that process can
        see. In practice that means its own filesystem, its own process table, its own user and
        group IDs, its own view of the network. The agent gets a complete, convincing Linux
        environment. It just does not get <em>yours</em>.
      </P>

      <Figure
        summary="Without a sandbox, the agent shares the machine's filesystem, processes and network with everything else. With a sandbox, the agent sees only its own filesystem, its own process table and its own network namespace, while the host, other pods and the cluster are outside the boundary."
        caption="The same agent, before and after. Nothing about its workflow changes; the set of things it can see does."
      >
        <div className="grid gap-6 sm:grid-cols-2">
          <div className="rounded-lg border border-dashed border-[#f0847c]/30 p-4">
            <DiagramLabel>without a sandbox</DiagramLabel>
            <div className="mt-3 grid gap-2">
              <Node label="agent" tone="brand" />
              <Node label="host filesystem" tone="bad" />
              <Node label="other developers' work" tone="bad" />
              <Node label="cluster credentials" tone="bad" />
            </div>
          </div>
          <div className="rounded-lg border border-[#8fb3f9]/35 p-4">
            <DiagramLabel>inside a sandbox</DiagramLabel>
            <div className="mt-3 grid gap-2">
              <Node label="agent" tone="brand" />
              <Node label="its own filesystem" sub="the role's repositories" tone="good" />
              <Node label="its own process table" tone="good" />
              <div className="border-t border-dashed border-white/15 pt-2">
                <Node label="everything else" sub="out of reach" tone="ghost" />
              </div>
            </div>
          </div>
        </div>
      </Figure>

      <P>
        The boundary also gives you something subtler: a unit you can name. Once the agent runs in a
        container of its own, &ldquo;which agent did that&rdquo; has an answer, and you can attach a
        policy, a quota, or a log stream to it. A process on a shared machine has no such handle.
      </P>

      <H3>Namespace Isolation vs Kernel Isolation</H3>

      <P>
        Sandboxes are not all the same strength, and the difference comes down to who handles the
        system calls.
      </P>
      <UL>
        <LI>
          <strong className="text-foreground font-medium">Namespace isolation</strong> is what an
          ordinary container gives you. Linux namespaces and cgroups partition the kernel&apos;s
          view of the world, and seccomp filters narrow which syscalls are legal. Cheap, fast, and
          the default nearly everywhere — but the agent is still talking to <em>your</em> kernel. A
          kernel bug is a way out.
        </LI>
        <LI>
          <strong className="text-foreground font-medium">Kernel isolation</strong> puts a second
          implementation in the way. A sandboxed runtime like gVisor intercepts syscalls in user
          space and services most of them itself, so the host kernel sees a far smaller surface. You
          pay for it in syscall latency and some compatibility edge cases.
        </LI>
      </UL>

      <Figure
        summary="With namespace isolation, the agent's system calls go straight to the host kernel, which is shared with every other workload. With kernel isolation, the calls are intercepted by a user-space kernel such as gVisor, which services most of them itself and passes only a narrow set through to the host."
        caption="Both are sandboxes. They differ in how much of your real kernel the agent is allowed to talk to."
      >
        <div className="grid gap-6 sm:grid-cols-2">
          <div>
            <DiagramLabel>namespace isolation</DiagramLabel>
            <div className="mt-3 grid gap-2">
              <Node label="agent" tone="brand" />
              <svg viewBox="0 0 8 20" className="mx-auto h-5 w-2">
                <line x1="4" y1="0" x2="4" y2="13" stroke="#8fb3f9" strokeWidth="1.5" />
                <path d="M1.5 13 L4 19 L6.5 13 Z" fill="#8fb3f9" />
              </svg>
              <Node label="host kernel" sub="shared with everything" tone="bad" />
            </div>
          </div>
          <div>
            <DiagramLabel>kernel isolation</DiagramLabel>
            <div className="mt-3 grid gap-2">
              <Node label="agent" tone="brand" />
              <svg viewBox="0 0 8 20" className="mx-auto h-5 w-2">
                <line x1="4" y1="0" x2="4" y2="13" stroke="#8fb3f9" strokeWidth="1.5" />
                <path d="M1.5 13 L4 19 L6.5 13 Z" fill="#8fb3f9" />
              </svg>
              <Node label="user-space kernel" sub="gVisor · most syscalls stop here" tone="good" />
              <svg viewBox="0 0 8 20" className="mx-auto h-5 w-2">
                <line
                  x1="4"
                  y1="0"
                  x2="4"
                  y2="13"
                  stroke="#8a867c"
                  strokeWidth="1.5"
                  strokeDasharray="2 2"
                />
                <path d="M1.5 13 L4 19 L6.5 13 Z" fill="#8a867c" />
              </svg>
              <Node label="host kernel" sub="narrow surface" tone="ghost" />
            </div>
          </div>
        </div>
      </Figure>

      <P>
        For most teams namespace isolation is the sensible default and kernel isolation is the
        switch you flip for the repositories that would ruin your quarter. The choice is a dial, not
        a doctrine.
      </P>

      <H2>Egress Control: Governing What It Reaches</H2>

      <P>
        Now put the sandbox aside for a moment and assume it works perfectly. The agent cannot touch
        the host, cannot see other developers, cannot escape its filesystem. It is sealed.
      </P>
      <P>
        It can still open a socket to anywhere on the internet and send your source code through it.
      </P>
      <P>
        That is not a hypothetical failure of sandboxing; it is sandboxing working as designed. A
        sandbox decides what a process can <em>do</em>. It has no opinion about who the process
        talks to. For that you need something sitting on the network path, and it needs to answer
        four questions.
      </P>
      <UL>
        <LI>
          <strong className="text-foreground font-medium">Identity.</strong> Which workload is this?
          Not which IP — IPs get recycled in seconds. The connection has to carry something that
          names the pod, usually a client certificate or a token minted when it was created.
        </LI>
        <LI>
          <strong className="text-foreground font-medium">Destination.</strong> Is this host on the
          allowlist for that workload&apos;s role? The backend role gets your model API, your
          package registry, your git host. It does not get everything else on the internet, and the
          default is deny.
        </LI>
        <LI>
          <strong className="text-foreground font-medium">Record.</strong> Every attempt, allowed or
          refused, written down with the workload&apos;s name, the destination and the time. This is
          the part teams skip, and it is the part that matters at 2 a.m. six weeks later.
        </LI>
        <LI>
          <strong className="text-foreground font-medium">Budget.</strong> Agents run in loops. A
          loop that retries a model call on failure can spend real money in an afternoon, so the
          same chokepoint is the natural place to cap it.
        </LI>
      </UL>

      <Figure
        summary="A pod's only network exit is an egress proxy. The proxy identifies the pod by its own credentials, checks the destination against the role's allowlist, and either forwards the connection to an allowed host or refuses it. Either way it writes a log line naming the pod, the destination and the verdict."
        caption="One chokepoint, three jobs: name the workload, apply its role's allowlist, write down what happened."
      >
        <div className="flex flex-col gap-6">
          <Flow>
            <Node label="pod · ana" sub="role: payments" tone="brand" className="sm:flex-[2]" />
            <Arrow label="mTLS" />
            <Node label="egress proxy" sub="default deny" tone="brand" className="sm:flex-[2]" />
            <div className="flex flex-col gap-2 sm:flex-[3]">
              <Flow>
                <Arrow label="allow" tone="good" />
                <Node label="api.anthropic.com" tone="good" className="sm:flex-[2]" />
              </Flow>
              <Flow>
                <Arrow label="deny" tone="bad" />
                <Node label="paste.example" tone="bad" className="sm:flex-[2]" />
              </Flow>
            </div>
          </Flow>
          <div className="rounded-lg border border-white/10 bg-[#1b1b19] px-4 py-3 font-mono text-[10px] leading-relaxed text-[#a3a097] sm:text-[11px]">
            <div className="text-[#8a867c]">egress.log</div>
            <div className="mt-1.5">
              <span className="text-[#5dd39e]">allow</span> pod-ana → api.anthropic.com:443 · 14.2
              KB
            </div>
            <div>
              <span className="text-[#f0847c]">deny</span> pod-ana → paste.example:443 · not on role
              allowlist
            </div>
          </div>
        </div>
      </Figure>

      <Callout>
        A sandbox tells you the agent cannot reach your database. An egress log tells you it tried.
        Those are different kinds of safety, and the second one is the one you can act on.
      </Callout>

      <H2>Where Their Responsibilities Overlap</H2>

      <P>
        If the split were as clean as the headings suggest, nobody would be confused. It is not.
        Modern tools reach across the line in both directions.
      </P>
      <P>
        Container platforms ship network policy. Kubernetes NetworkPolicy and CNI plugins like
        Cilium let you write egress rules right next to your workload spec, with identity based on
        pod labels rather than IPs. gVisor implements its own network stack in user space, which
        means a &ldquo;sandbox&rdquo; is already making routing decisions. Docker can drop a
        container onto a network with no route out at all.
      </P>
      <P>
        Egress tools reach back the other way. A proxy that terminates TLS is inspecting payloads,
        not just addresses. Service meshes enforce workload identity with mTLS and sidecars, which
        looks a lot like an isolation primitive from the outside.
      </P>
      <P>
        So the line is blurry in the feature matrix. It is sharp in the failure modes, and that is
        the one that counts. Network policy keyed on labels assumes the workload cannot forge its
        own labels — a sandbox escape breaks that assumption. A proxy that perfectly filters traffic
        does nothing about an agent writing to a volume it should never have been handed. Each tool
        is strongest exactly where the other is weakest, which is a good reason not to collapse them
        into one.
      </P>

      <H2>Sandboxing vs Egress Control: At a Glance</H2>

      <Table
        head={["", "Sandboxing", "Egress control"]}
        rows={[
          ["Question it answers", "What can this process do?", "Who is this process talking to?"],
          ["Lives at", "The kernel boundary", "The network path"],
          [
            "Primitives",
            "Namespaces, cgroups, seccomp, gVisor",
            "Workload identity, allowlists, TLS inspection",
          ],
          [
            "Stops",
            "Host access, lateral movement, escapes",
            "Exfiltration, unvetted dependencies, runaway spend",
          ],
          ["Gives you", "A named, disposable unit of work", "An audit trail of every attempt"],
          ["Blind to", "Where traffic goes", "What happens on disk"],
        ]}
        note="These are typical responsibilities, not strict limits — plenty of tools do some of both."
      />

      <H2>Which One Do You Need?</H2>

      <P>It depends on what you are actually worried about.</P>
      <UL>
        <LI>
          <strong className="text-foreground font-medium">Sandboxing alone</strong> is enough when
          the work is untrusted but the network is not interesting: CI for forked pull requests,
          running a student&apos;s submission, evaluating a model on a fixed dataset. Nothing secret
          is in reach, so the only question is whether the process can hurt the host.
        </LI>
        <LI>
          <strong className="text-foreground font-medium">Egress control alone</strong> is enough
          when you trust the code but not the destinations. A reviewed internal service in your own
          cluster, where you want a record of every third-party call and a cap on what it can spend.
        </LI>
        <LI>
          <strong className="text-foreground font-medium">Both</strong> is the answer when untrusted
          execution and valuable data are in the same room. Which is precisely what an AI coding
          agent is: arbitrary code, written on the fly, running against your private source with
          credentials nearby. Neither control covers the other&apos;s gap, and the gap is where the
          incident happens.
        </LI>
      </UL>

      <H2>How They Work Together</H2>

      <P>When you run both, a single agent action passes through four checks:</P>
      <OL>
        <NumLI n={1}>
          The agent runs inside a pod. The sandbox bounds what it can see: the role&apos;s
          repositories, the role&apos;s tools, nothing belonging to the host or to anyone else.
        </NumLI>
        <NumLI n={2}>
          It opens a connection. There is no route to the internet except the proxy, so the sandbox
          and the egress path are not independent choices — one enforces the other.
        </NumLI>
        <NumLI n={3}>
          The proxy identifies the pod by its own credentials, checks the destination against the
          role&apos;s allowlist, and forwards or refuses.
        </NumLI>
        <NumLI n={4}>The attempt is logged under the pod&apos;s name, whichever way it went.</NumLI>
      </OL>

      <Figure
        summary="A request from an agent passes through four stages: the pod's sandbox boundary, the egress proxy which checks identity and allowlist, the allowed destination host, and the log which records the attempt under the pod's name."
        caption="The sandbox makes the proxy unavoidable. The proxy makes the sandbox accountable."
      >
        <Flow>
          <Node label="agent" sub="in its pod" tone="brand" className="sm:flex-[2]" />
          <Arrow label="only exit" />
          <Node label="proxy" sub="identity + allowlist" tone="brand" className="sm:flex-[2]" />
          <Arrow label="allowed" tone="good" />
          <Node label="destination" tone="good" className="sm:flex-[2]" />
          <Arrow label="always" />
          <Node label="log" sub="by pod id" tone="plain" className="sm:flex-[2]" />
        </Flow>
      </Figure>

      <P>
        This is the shape Podded ships: a sealed pod per developer, built from a role that names the
        repositories, tools and hosts that role is allowed, with the egress proxy as the only way
        out and gVisor available for the work that warrants it. Developers SSH in and use their own
        editor, their own git, their own AI subscription. The boundary is somebody else&apos;s
        problem, which is the only way a boundary survives contact with a deadline.
      </P>

      <H2>Wrapping Up</H2>

      <UL>
        <LI>
          <strong className="text-foreground font-medium">
            Sandboxing bounds what a process can do.
          </strong>{" "}
          It protects the machine, and it turns a loose process into a named unit you can govern.
        </LI>
        <LI>
          <strong className="text-foreground font-medium">
            Egress control bounds who a process can talk to.
          </strong>{" "}
          It protects your data, and it is the only one of the two that leaves evidence.
        </LI>
        <LI>
          <strong className="text-foreground font-medium">They fail in opposite directions.</strong>{" "}
          Running one well is not a reason to skip the other; it is the reason the other is worth
          running.
        </LI>
      </UL>
      <P>
        Agents made this concrete rather than theoretical. The industry spent a decade building
        isolation for code that was at least reviewed before it ran. Now we hand a loop of generated
        commands a shell and a network, and the honest answer to &ldquo;what will it do?&rdquo; is
        that nobody knows in advance.
      </P>
      <P>
        The goal is not to stack up infrastructure. It is to make the uncertain part small enough to
        reason about, and to write down what happened either way.
      </P>
    </>
  );
}
