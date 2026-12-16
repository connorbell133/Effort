// Ported from t3code apps/web/src/components/settings/TypographySettings.tsx: the prompt and terminal fonts,
// separate fonts, word wrap, the installed-font picker (FontFamilyPicker, LegendList) and the live previews
// (SettingsFontPreviews: Tiptap, diffs, Ghostty) are dropped. The font family is typed, as t3code does where
// font enumeration is unavailable.
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useGT } from "../../lib/i18n";
import {
  DEFAULT_CLIENT_SETTINGS,
  MAX_CODE_FONT_SIZE,
  MAX_INTERFACE_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_INTERFACE_FONT_SIZE,
  useClientSettings,
  useUpdateClientSettings,
} from "../../hooks/useSettings";
import { isMacPlatform } from "../../lib/utils";
import { Input } from "../ui/input";
import {
  DEFAULT_CODE_FONT_STACK,
  DEFAULT_SANS_FONT_STACK,
  isFontFamilyAvailable,
  isMonospaceFamily,
  resolveDefaultFamilyLabel,
} from "../../appearanceFonts";
import { AdvancedSettings } from "./AdvancedSettings";
import { FONT_FAMILY_MAX, fontFamilyVerdict } from "./fontFamily.logic";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";

let fontDefaultFamilies: { readonly sans: string | null; readonly code: string | null } | undefined;

function resolveFontDefaultFamilies() {
  if (fontDefaultFamilies !== undefined) return fontDefaultFamilies;
  const families = {
    sans: resolveDefaultFamilyLabel(DEFAULT_SANS_FONT_STACK) ?? null,
    code: resolveDefaultFamilyLabel(DEFAULT_CODE_FONT_STACK) ?? null,
  };
  if (document.fonts.status === "loaded") fontDefaultFamilies = families;
  return families;
}

function useFontDefaultFamilies() {
  const gt = useGT();
  const [defaults] = useState(resolveFontDefaultFamilies);
  return {
    sans: defaults.sans ?? gt`System default`,
    code: defaults.code ?? gt`System monospace`,
  };
}

function InterfaceFontRow() {
  const gt = useGT();
  const settings = useClientSettings();
  const updateSettings = useUpdateClientSettings();
  const defaults = useFontDefaultFamilies();
  return (
    <FontFamilySettingsRow
      id="interface-font"
      title={gt`Interface font`}
      resetLabel={gt`Reset interface font to default`}
      description={gt`Everything outside code blocks.`}
      defaultFamily={defaults.sans}
      defaultValue={DEFAULT_CLIENT_SETTINGS.fontFamilySans}
      value={settings.fontFamilySans}
      onValueChange={(fontFamilySans) => updateSettings({ fontFamilySans })}
      onReset={() =>
        updateSettings({
          fontFamilySans: DEFAULT_CLIENT_SETTINGS.fontFamilySans,
          fontSizeInterface: DEFAULT_CLIENT_SETTINGS.fontSizeInterface,
        })
      }
      size={{
        label: gt`Interface font size`,
        min: MIN_INTERFACE_FONT_SIZE,
        max: MAX_INTERFACE_FONT_SIZE,
        value: settings.fontSizeInterface,
        defaultValue: DEFAULT_CLIENT_SETTINGS.fontSizeInterface,
        onChange: (fontSizeInterface) => updateSettings({ fontSizeInterface }),
      }}
    />
  );
}

function CodeFontRow() {
  const gt = useGT();
  const settings = useClientSettings();
  const updateSettings = useUpdateClientSettings();
  const defaults = useFontDefaultFamilies();
  return (
    <FontFamilySettingsRow
      id="code-font"
      title={gt`Monospace font`}
      resetLabel={gt`Reset monospace font to default`}
      description={gt`Code blocks, tool calls and transcripts.`}
      defaultFamily={defaults.code}
      defaultValue={DEFAULT_CLIENT_SETTINGS.fontFamilyCode}
      value={settings.fontFamilyCode}
      onValueChange={(fontFamilyCode) => updateSettings({ fontFamilyCode })}
      onReset={() =>
        updateSettings({
          fontFamilyCode: DEFAULT_CLIENT_SETTINGS.fontFamilyCode,
          fontSizeCode: DEFAULT_CLIENT_SETTINGS.fontSizeCode,
        })
      }
      requireMonospace
      size={{
        label: gt`Code font size`,
        min: MIN_CODE_FONT_SIZE,
        max: MAX_CODE_FONT_SIZE,
        value: settings.fontSizeCode,
        defaultValue: DEFAULT_CLIENT_SETTINGS.fontSizeCode,
        onChange: (fontSizeCode) => updateSettings({ fontSizeCode }),
      }}
    />
  );
}

function FontSmoothingRow() {
  const gt = useGT();
  const settings = useClientSettings();
  const updateSettings = useUpdateClientSettings();
  if (!isMacPlatform(navigator.platform)) return null;
  return (
    <SettingsRow
      id="font-smoothing"
      title={gt`Font smoothing`}
      description={gt`Use thinner grayscale text smoothing instead of the macOS default.`}
      resetAction={
        settings.fontSmoothing !== DEFAULT_CLIENT_SETTINGS.fontSmoothing ? (
          <SettingResetButton
            ariaLabel={gt`Reset font smoothing to default`}
            onClick={() =>
              updateSettings({ fontSmoothing: DEFAULT_CLIENT_SETTINGS.fontSmoothing })
            }
          />
        ) : null
      }
      control={
        <Switch
          checked={settings.fontSmoothing}
          onCheckedChange={(checked) => updateSettings({ fontSmoothing: Boolean(checked) })}
          aria-label={gt`Font smoothing`}
        />
      }
    />
  );
}

export function TypographySection() {
  const gt = useGT();
  return (
    <SettingsSection id="typography" title={gt`Typography`}>
      <InterfaceFontRow />
      <CodeFontRow />
      <AdvancedSettings>
        <FontSmoothingRow />
      </AdvancedSettings>
    </SettingsSection>
  );
}

function FontFamilySettingsRow({
  id,
  title,
  resetLabel,
  description,
  defaultFamily,
  defaultValue,
  value,
  onValueChange,
  onReset,
  requireMonospace = false,
  size,
}: {
  id?: string;
  title: string;
  resetLabel: string;
  description: string;
  defaultFamily: string;
  defaultValue: string;
  value: string;
  onValueChange: (value: string) => void;
  onReset: () => void;
  requireMonospace?: boolean;
  size: {
    label: string;
    min: number;
    max: number;
    value: number;
    defaultValue: number;
    onChange: (v: number) => void;
  };
}) {
  const gt = useGT();
  const trimmed = value.trim();
  const [draft, setDraft] = useState(value);
  const [draftSettled, setDraftSettled] = useState(true);
  // Each pending commit remembers the value it was typed against, so one that outlives
  // an external change (hydration, reset, picker selection) drops its stale draft.
  const commitTimerRef = useRef<{ readonly id: number; readonly value: string } | null>(null);
  const cancelPendingCommit = () => {
    if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current.id);
    commitTimerRef.current = null;
  };
  // Bumped on every external value change, so a pending commit typed before one never lands,
  // even if the value has since changed back to what it was typed against.
  const [adopted, setAdopted] = useState({ value, generation: 0 });
  if (adopted.value !== value) {
    setAdopted({ value, generation: adopted.generation + 1 });
    if (draft.trim() !== value) setDraft(value);
    setDraftSettled(true);
  }
  const readAdoptedGeneration = useEffectEvent(() => adopted.generation);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the pending commit timer on unmount
  useEffect(
    () => () => {
      if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current.id);
    },
    [],
  );
  const verdictOf = (text: string) =>
    fontFamilyVerdict(text, requireMonospace, { available: isFontFamilyAvailable, monospace: isMonospaceFamily });
  const draftTrimmed = draft.trim();
  // One rule (EFT-294): a usable family is applied and saved; an empty field is the default font, applied only when
  // the edit ends (Enter or leaving the field), so clearing the field to type another name never resets the font;
  // anything else is refused with its reason, and the font in use stays.
  const commitDraft = (next: string, ended: boolean) => {
    setDraftSettled(true);
    const verdict = verdictOf(next);
    if (verdict.kind === "refused" || (verdict.kind === "default" && !ended)) return false;
    const normalized = verdict.kind === "apply" ? verdict.value : "";
    if (normalized !== value) onValueChange(normalized);
    return true;
  };
  const flushDraft = () => {
    const pending = commitTimerRef.current;
    cancelPendingCommit();
    // A draft typed before an outside change (a reset, another window) is dropped, not applied over it.
    const committed = (pending === null || pending.value === value) && draftTrimmed !== value && commitDraft(draft, true);
    if (committed || draftTrimmed === value) setDraft(draftTrimmed);
  };
  const verdict = draftSettled && draftTrimmed !== trimmed ? verdictOf(draft) : null;
  const refusal = verdict?.kind === "refused" ? verdict.reason : null;
  const problemId = `${id ?? title}-family-problem`;
  const resetToDefault = () => {
    cancelPendingCommit();
    setDraft(defaultValue);
    setDraftSettled(true);
    onReset();
  };
  const resetAction =
    value !== defaultValue || size.value !== size.defaultValue ? (
      <SettingResetButton ariaLabel={resetLabel} onClick={resetToDefault} />
    ) : null;
  const familyControl = (
    <Input
      size="sm"
      aria-label={gt`${{ title }} family`}
      aria-invalid={refusal ? true : undefined}
      aria-describedby={refusal ? problemId : undefined}
      autoCapitalize="off"
      autoComplete="off"
      className="min-w-0 flex-1"
      maxLength={FONT_FAMILY_MAX}
      onBlur={flushDraft}
      onChange={(event) => {
        const next = event.currentTarget.value;
        setDraft(next);
        setDraftSettled(false);
        cancelPendingCommit();
        const typedAgainst = value;
        const typedInGeneration = adopted.generation;
        commitTimerRef.current = {
          id: window.setTimeout(() => {
            commitTimerRef.current = null;
            if (readAdoptedGeneration() === typedInGeneration) commitDraft(next, false);
          }, 400),
          value: typedAgainst,
        };
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter") flushDraft();
        if (
          event.key === "Escape" &&
          (draftTrimmed !== trimmed || (!draftSettled && draft !== value))
        ) {
          // Discard uncommitted typing without closing the settings page,
          // which is what an unhandled Escape does.
          event.preventDefault();
          event.stopPropagation();
          cancelPendingCommit();
          setDraft(value);
          setDraftSettled(true);
        }
      }}
      placeholder={defaultFamily}
      spellCheck={false}
      value={draft}
    />
  );
  const control = (
    <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto @min-[32rem]/settings-row:flex-nowrap">
      <div className="min-w-36 flex-1 sm:w-44 sm:flex-none">{familyControl}</div>
      <Select
        value={String(size.value)}
        onValueChange={(next) => {
          if (typeof next !== "string") return;
          const parsed = Number(next);
          if (Number.isInteger(parsed) && parsed >= size.min && parsed <= size.max) {
            size.onChange(parsed);
          }
        }}
      >
        <SelectTrigger size="sm" className="w-22 shrink-0" aria-label={size.label}>
          <SelectValue>{size.value} px</SelectValue>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          {Array.from({ length: size.max - size.min + 1 }, (_, index) => size.min + index).map(
            (px) => (
              <SelectItem hideIndicator key={px} value={String(px)}>
                {px} px
              </SelectItem>
            ),
          )}
        </SelectPopup>
      </Select>
    </div>
  );
  return (
    <SettingsRow
      {...(id !== undefined ? { id } : {})}
      title={title}
      description={description}
      resetAction={resetAction}
      control={control}
      status={
        refusal ? (
          <p id={problemId} role="status" className="text-destructive-foreground">
            {gt`Not applied: ${{ refusal }} Still using ${{ current: trimmed || gt`the default font (${{ defaultFamily }})` }}.`}
          </p>
        ) : null
      }
    />
  );
}
