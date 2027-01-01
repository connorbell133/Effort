// The redesign's sidebar and right panel on real data, at /design/sidebar while the redesign is being built.
// A row does not leave this page: it opens its block's panel beside the sidebar, and the page says what the
// window (a later step) would open.
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";

import { PanelLive } from "../components/next/PanelLive";
import { SidebarLive, type SidebarTarget } from "../components/next/SidebarLive";

export const Route = createFileRoute("/design_/sidebar")({
  component: SidebarPreview,
});

function SidebarPreview() {
  const [current, setCurrent] = useState<Partial<SidebarTarget>>({});
  return (
    <main className="window-backdrop fixed inset-0 z-200 flex items-start gap-5 overflow-auto p-5 font-(family-name:--font-ui) text-text">
      <SidebarLive framed current={current} onOpen={setCurrent} />
      {current.effort && current.block ? <PanelLive framed key={`${current.host}:${current.effort}:${current.block}`} effort={current.effort} block={current.block} /> : null}
      <div className="flex flex-col gap-1">
        <h1 className="text-title font-medium text-text">Sidebar on real data</h1>
        <p className="text-fact text-quiet">
          {current.effort ? `Would open ${current.host} / ${current.effort} / ${current.block ?? "no orchestrator"}` : "Click a row to see what it would open."}
        </p>
        <Link to="/design" className="text-fact text-body underline underline-offset-2">
          Design gallery
        </Link>
      </div>
    </main>
  );
}
