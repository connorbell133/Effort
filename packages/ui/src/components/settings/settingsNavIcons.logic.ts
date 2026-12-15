import type { ComponentType } from "react";
import { ArchiveIcon, BellIcon, BotIcon, ClipboardCheckIcon, MicIcon, NetworkIcon, PaletteIcon, ZapIcon } from "lucide-react";

import type { SettingsPath } from "./SettingsSidebarNav.tsx";

// Below md the Settings nav shows icons only, so each section needs an icon of its own.
export const SETTINGS_SECTION_ICONS: Readonly<Record<SettingsPath, ComponentType<{ className?: string }>>> = {
  "/settings/setup": ClipboardCheckIcon,
  "/settings/connections": NetworkIcon,
  "/settings/appearance": PaletteIcon,
  "/settings/notifications": BellIcon,
  "/settings/voice": MicIcon,
  "/settings/agents": BotIcon,
  "/settings/effort": ZapIcon,
  "/settings/archived": ArchiveIcon,
};
