import { crossing, itTeams } from "@/lib/content";
import { PlayInView } from "./play-in-view";

// What the machine sends to the dashboard and what it never does, acted out: each thing sets off from
// the machine, and only some get past the wall. At rest, and for a visitor who asked for less motion,
// each one sits where it ends up.

// The two kinds take turns, so that something is stopped among the first that pass.
const TRACKS = [
  itTeams.neverSends[0],
  itTeams.sends[0],
  itTeams.sends[1],
  itTeams.neverSends[1],
  itTeams.sends[2],
  itTeams.sends[3],
  itTeams.neverSends[2],
  itTeams.sends[4],
  itTeams.neverSends[3],
  itTeams.sends[5],
];

export function Crossing() {
  return (
    <PlayInView className="crossing relative px-4 pb-6 sm:px-10 sm:pb-10">
      <div className="mb-3 flex justify-between text-[15px] font-medium text-[#a3a097]">
        <span>{crossing.machine}</span>
        <span>{crossing.dashboard}</span>
      </div>
      <div className="relative">
        <div aria-hidden="true" className="crossing-wall" />
        <ul>
          {TRACKS.map((thing, i) => {
            const stays = itTeams.neverSends.some((never) => never === thing);
            return (
              <li key={thing} className="crossing-track">
                <span
                  className={`crossing-thing ${stays ? "crossing-stays" : "crossing-goes"}`}
                  style={{ animationDelay: `${i * 0.35}s` }}
                >
                  {thing}
                  <span className="sr-only">
                    {stays ? `: ${crossing.stays}` : `: ${crossing.goes}`}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </PlayInView>
  );
}
