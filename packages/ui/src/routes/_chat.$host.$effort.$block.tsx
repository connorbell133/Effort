import { createFileRoute } from "@tanstack/react-router";

import { HostLink } from "../components/LinkNotFound";
import ChatView from "../components/ChatView";

/** One block: an agent's chat, or the terminal view of a service, shell or recorder. */
/** ?panel=changes opens the right panel on the block's Changes tab (a PR's or MERGE item's Changes action). */
/** ?file= opens a file in its panel's File tab. */
export const Route = createFileRoute("/_chat/$host/$effort/$block")({
  validateSearch: (search: Record<string, unknown>): { panel?: "changes"; file?: string } => ({
    ...(search.panel === "changes" ? { panel: "changes" as const } : {}),
    ...(typeof search.file === "string" && search.file ? { file: search.file } : {}),
  }),
  component: function BlockChatRoute() {
    const { host, effort, block } = Route.useParams();
    const { panel, file } = Route.useSearch();
    return (
      <HostLink host={host} effort={effort} block={block}>
        <ChatView host={host} effort={effort} blockId={block} {...(panel ? { panel } : {})} file={file ?? null} />
      </HostLink>
    );
  },
});
