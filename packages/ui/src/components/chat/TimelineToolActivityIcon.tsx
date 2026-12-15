// Ported from t3code apps/web/src/components/chat/TimelineToolActivityIcon.tsx: provider/MCP favicons, the
// browser and device icons and the product mark are dropped; the lucide icon per kind of work stays.
import {
  BotIcon,
  EyeIcon,
  GlobeIcon,
  ListTodoIcon,
  SearchIcon,
  SquarePenIcon,
  TerminalIcon,
  WrenchIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";

import { cn } from "../../lib/utils";
import { toolKind } from "./MessagesTimeline.logic";

export const failedToolIconClassName = "text-tool-error-icon/40";

const ICONS: Record<ReturnType<typeof toolKind>, LucideIcon> = {
  command: TerminalIcon,
  read: EyeIcon,
  edit: SquarePenIcon,
  search: SearchIcon,
  web: GlobeIcon,
  agent: BotIcon,
  skill: ZapIcon,
  todo: ListTodoIcon,
  tool: WrenchIcon,
};

export function ToolActivityIconView({ toolName, className }: { toolName: string; className?: string }) {
  const Icon = ICONS[toolKind(toolName)];
  return <Icon className={cn(className)} aria-hidden />;
}
