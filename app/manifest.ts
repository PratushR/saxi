import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Saxi",
    short_name: "Saxi",
    description: "Witness the self. Talk for a minute; Saxi keeps the ledger.",
    start_url: "/capture",
    scope: "/",
    display: "standalone",
    background_color: "#0f0a1e",
    theme_color: "#0f0a1e",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    // Long-press the app icon: "Talk to Saxi" opens the mic already recording (recorder.tsx reads ?go=1).
    shortcuts: [{
      name: "Talk to Saxi", short_name: "Talk", url: "/capture?go=1",
      icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
    }],
  };
}
