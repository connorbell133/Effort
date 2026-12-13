import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";

import { DEFAULT_DICTATION_MODEL, OLLAMA_DICTATION_PREFIX, type DictationModels } from "../../../../../engine/node/src/shared/dictation";
import { Button } from "~/components/ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "~/components/ui/select";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { api } from "~/lib/api";
import { useGT } from "~/lib/i18n";

function VoiceSettings() {
  const gt = useGT();
  const [models, setModels] = useState<DictationModels>();
  const [pending, setPending] = useState(true);
  const [error, setError] = useState<string>();

  const load = useCallback(async (select?: string) => {
    setPending(true);
    setError(undefined);
    try {
      setModels(await (select === undefined ? api.dictationModels!() : api.dictationModels!(select)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const whisper = gt`Whisper small.en (default)`;
  const selected = models?.selected ?? DEFAULT_DICTATION_MODEL;
  const installed = (models?.ollama.names ?? []).map((name) => ({
    value: OLLAMA_DICTATION_PREFIX + name,
    label: gt`Ollama · ${{ name }}`,
  }));
  const missing = selected !== DEFAULT_DICTATION_MODEL && !installed.some(({ value }) => value === selected);
  const selectedLabel = selected === DEFAULT_DICTATION_MODEL ? whisper : gt`Ollama · ${{ name: selected.slice(OLLAMA_DICTATION_PREFIX.length) }}`;
  const status = models?.ollama.state;
  const availability = status === "offline"
    ? gt`Ollama is unavailable on this Mac.`
    : status === "unsupported"
      ? gt`Ollama 0.40 or later is required for dictation.`
      : status === "partial"
        ? gt`Some Ollama models could not be checked. Refresh to retry.`
        : installed.length ? undefined : gt`No compatible Ollama models are installed.`;

  return (
    <SettingsPageContainer>
      <SettingsSection
        title={gt`Dictation`}
        description={gt`Dictation runs on the Mac hosting Effort. It uses the same model across all efforts.`}
        headerAction={
          <Button size="sm" variant="outline" disabled={pending} onClick={() => load()}>
            {gt`Refresh models`}
          </Button>
        }
      >
        <SettingsRow
          title={gt`Transcription model`}
          description={gt`Choose Effort’s Whisper model or an installed Ollama model that accepts audio.`}
          status={
            <div role="status">
              {error ?? (pending ? gt`Checking local models…` : availability)}
              {missing && !pending && <div>{gt`The selected model is unavailable. Choose Whisper or refresh the model list.`}</div>}
            </div>
          }
          control={
            <div className="w-full min-w-0 sm:w-60">
              <Select value={selected} disabled={pending || !models} onValueChange={(value) => value && load(value)}>
                <SelectTrigger size="sm" className="w-full min-w-0" aria-label={gt`Transcription model`}>
                  <SelectValue>{selectedLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value={DEFAULT_DICTATION_MODEL}>{whisper}</SelectItem>
                  {missing && <SelectItem value={selected} disabled>{selectedLabel}</SelectItem>}
                  {installed.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                </SelectPopup>
              </Select>
            </div>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/voice")({ component: VoiceSettings });
