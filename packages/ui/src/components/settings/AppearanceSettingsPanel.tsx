// Ported from t3code apps/web/src/components/settings/AppearanceSettingsPanel.tsx: the theme library (theme
// cards, custom and imported themes, the theme editor) is cut down to ThemeSettings' appearance-mode tiles on
// the standard theme's wireframes; contrast, glass opacity, HTML preview width, thread details, sidebar row
// layout, effort display, math rendering, panel animations, environment artwork and composer context are
// dropped. Chat width and typography stay.
import { msg, useGT, useMessages, type Msg } from "../../lib/i18n";
import {
  DEFAULT_CLIENT_SETTINGS,
  type ChatWidth,
  useClientSettings,
  useUpdateClientSettings,
} from "../../hooks/useSettings";
import { type ThemePreferenceMode, useTheme } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { ThemeWireframe } from "./ThemeWireframe";
import { TypographySection } from "./TypographySettings";

const CHAT_WIDTH_LABELS: Record<ChatWidth, string | Msg> = {
  comfortable: msg("Comfortable"),
  wide: msg("Wide"),
  full: msg({ context: "chat width" })`Full`,
};

/** ThemeSettings' renderModeTiles. */
function AppearanceModeTiles() {
  const gt = useGT();
  const { appearanceMode, setAppearanceMode } = useTheme();

  const setMode = (mode: ThemePreferenceMode) => {
    if (!setAppearanceMode(mode))
      toastManager.add({ type: "error", title: gt`Could not save the appearance mode.` });
  };

  const renderWireframe = (mode: ThemePreferenceMode) => (
    <ThemeWireframe
      className="h-[8.75rem]"
      panes={
        mode === "system"
          ? [
              { clip: "left", appearance: "light" },
              { clip: "right", appearance: "dark" },
            ]
          : [{ appearance: mode }]
      }
    />
  );

  return (
    <div aria-label={gt`Appearance mode`} className="grid w-full grid-cols-2 gap-3 sm:grid-cols-4" role="group">
      {(["system", "light", "dark", "glass"] as const).map((mode) => {
        const isActive = appearanceMode === mode;
        return (
          <button
            aria-label={
              mode === "system"
                ? gt`Follow the system appearance`
                : mode === "light"
                  ? gt`Use light mode`
                  : mode === "dark"
                    ? gt`Use dark mode`
                    : gt`Use the glass theme`
            }
            aria-pressed={isActive}
            className={cn(
              // The accent ring marks the picked tile; focus is a neutral ring set inside it with a gap.
              "flex cursor-pointer flex-col items-stretch gap-1.5 rounded-xl border p-2 outline-none transition-colors focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-7 focus-visible:outline-foreground/60",
              isActive
                ? "border-transparent bg-accent/30 ring-2 ring-inset ring-primary"
                : "border-border/70 bg-card/60 hover:bg-accent/10",
            )}
            key={mode}
            onClick={() => setMode(mode)}
            type="button"
          >
            {renderWireframe(mode)}
            <span
              className={cn(
                "flex items-center justify-center text-xs font-medium",
                isActive ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {mode === "system" ? gt`System` : mode === "light" ? gt`Light` : mode === "dark" ? gt`Dark` : gt`Glass`}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function AppearanceSettingsPanel() {
  const gt = useGT();
  const m = useMessages();
  const settings = useClientSettings();
  const updateSettings = useUpdateClientSettings();

  return (
    <SettingsPageContainer>
      <SettingsSection id="appearance" title={gt`Colors & themes`} variant="plain" hideTitle>
        <div id="theme">
          <AppearanceModeTiles />
        </div>
      </SettingsSection>

      <SettingsSection id="appearance-interface" title={gt`Interface`}>
        <SettingsRow
          id="chat-width"
          title={gt`Chat width`}
          description={gt`Set how wide messages and the composer can grow on large screens.`}
          resetAction={
            settings.chatWidth !== DEFAULT_CLIENT_SETTINGS.chatWidth ? (
              <SettingResetButton
                ariaLabel={gt`Reset chat width to default`}
                onClick={() => updateSettings({ chatWidth: DEFAULT_CLIENT_SETTINGS.chatWidth })}
              />
            ) : null
          }
          control={
            <div className="w-full sm:w-40">
              <Select
                value={settings.chatWidth}
                onValueChange={(value) => {
                  if (value === "comfortable" || value === "wide" || value === "full")
                    updateSettings({ chatWidth: value });
                }}
              >
                <SelectTrigger size="sm" className="w-full min-w-0" aria-label={gt`Chat width`}>
                  <SelectValue>{m(CHAT_WIDTH_LABELS[settings.chatWidth])}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="comfortable">{gt`Comfortable (default)`}</SelectItem>
                  <SelectItem value="wide">{m(CHAT_WIDTH_LABELS.wide)}</SelectItem>
                  <SelectItem value="full">{m(CHAT_WIDTH_LABELS.full)}</SelectItem>
                </SelectPopup>
              </Select>
            </div>
          }
        />
      </SettingsSection>

      <TypographySection />
    </SettingsPageContainer>
  );
}
