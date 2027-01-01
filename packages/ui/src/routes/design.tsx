// The redesign's gallery (components/next/Gallery.tsx), at /design while the redesign is being built.
import { createFileRoute } from "@tanstack/react-router";

import { Gallery } from "../components/next/Gallery";

export const Route = createFileRoute("/design")({
  component: Gallery,
});
