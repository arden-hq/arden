import { BRAND_LOGOS, isBrandSlug, type BrandSlug } from "@/components/brand/logos";

const DOMAIN_SLUGS: Record<string, BrandSlug> = {
  linear: "linear",
  notion: "notion",
  vercel: "vercel",
  github: "github",
  githubcopilot: "github",
  slack: "slack",
  google: "google-drive"
};

function normalize(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
}

export function resolveBrandSlug(name: string, url: string | null): string {
  const normalized = normalize(name);
  if (isBrandSlug(normalized)) return normalized;

  const bare = normalized.replace(/-(mcp|server|api)$/g, "");
  if (isBrandSlug(bare)) return bare;

  if (url) {
    let host: string;
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return normalized;
    }
    const labels = host.split(".");
    for (const label of labels) {
      const slug = DOMAIN_SLUGS[label];
      if (slug && slug in BRAND_LOGOS) return slug;
    }
  }

  return normalized;
}
