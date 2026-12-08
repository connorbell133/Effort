// Ported from t3code apps/web/src/appInit.tsx (startClientAppearance only): the app services, server
// connection, tracing, i18n and shortcut installs are dropped.
import { applyAppearanceFontVariables } from "./appearanceFonts";
import { getClientSettings, subscribeClientSettings, type ClientSettings } from "./hooks/useSettings";
import { startTheme } from "./hooks/useTheme";

// index.css's comfortable --chat-content-max-width stays the default; t3code sets these from :root[data-chat-width].
const CHAT_WIDTH: Record<ClientSettings["chatWidth"], string | null> = {
  comfortable: null,
  wide: "72rem",
  full: "100%",
};

/** Writes appearance settings onto the document, touching only the groups that changed. */
function startClientAppearance(): void {
  const root = document.documentElement;
  let applied: ClientSettings | null = null;
  const apply = () => {
    const settings = getClientSettings();
    const previous = applied;
    applied = settings;
    if (previous?.chatWidth !== settings.chatWidth) {
      root.dataset.chatWidth = settings.chatWidth;
      const width = CHAT_WIDTH[settings.chatWidth];
      if (width === null) root.style.removeProperty("--chat-content-max-width");
      else root.style.setProperty("--chat-content-max-width", width);
    }
    if (
      previous?.fontFamilySans !== settings.fontFamilySans ||
      previous.fontFamilyCode !== settings.fontFamilyCode ||
      previous.fontSizeInterface !== settings.fontSizeInterface ||
      previous.fontSizeCode !== settings.fontSizeCode ||
      previous.fontSmoothing !== settings.fontSmoothing
    ) {
      applyAppearanceFontVariables(root, {
        sans: settings.fontFamilySans,
        code: settings.fontFamilyCode,
        sizeInterface: settings.fontSizeInterface,
        sizeCode: settings.fontSizeCode,
        smoothing: settings.fontSmoothing,
      });
    }
  };
  subscribeClientSettings(apply);
  apply();
}

export function startAppearance(): void {
  startTheme();
  startClientAppearance();
}
