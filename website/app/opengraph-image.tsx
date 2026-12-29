import { ImageResponse } from "next/og";
import { hero } from "@/lib/content";
import { site } from "@/lib/site";
import { Mark } from "./logo";

export const dynamic = "force-static";
export const alt = `${site.name}: ${site.tagline}`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 80,
        background: "#0b1020",
        borderBottom: "24px solid #ffc24b",
        color: "#f3f5fc",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 28, fontSize: 60 }}>
        <Mark size={104} />
        {site.name}
      </div>
      <div style={{ display: "flex", flexDirection: "column", fontSize: 68, lineHeight: 1.1 }}>
        <span>{hero.title}</span>
        <span>{hero.twist}</span>
      </div>
    </div>,
    size,
  );
}
