import type { MetadataRoute } from "next";

/** Dated pages step back period by period and each one makes signed reads, so crawlers get the undated pages only. */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/", disallow: "/*?*from=" } };
}
