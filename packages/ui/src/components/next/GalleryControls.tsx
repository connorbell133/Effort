// The gallery's small controls: buttons, the search field, the meter, the labels and the floating surfaces.
import { useState } from "react";

import { Button, type ButtonTone, VoiceButton } from "./Button";
import { ConfirmDialog, Menu, MenuCaption, MenuCheckItem, MenuDivider, MenuItem, MenuPopup, MenuTrigger, Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "./Floating";
import { Sample, Section } from "./GalleryParts";
import { IconButton } from "./Icon";
import { type FoldOpen, FoldLine, SectionHead, ZoneLabel } from "./Labels";
import { Meter } from "./Meter";
import { SearchField } from "./SearchField";

const TONES: { tone: ButtonTone; label: string }[] = [
  { tone: "primary", label: "Store credit now" },
  { tone: "secondary", label: "Wait for the API" },
  { tone: "text", label: "Reply…" },
  { tone: "needs", label: "Answer" },
  { tone: "finished", label: "Merge" },
  { tone: "failed", label: "See the failure" },
];

export function GalleryControls() {
  const [listening, setListening] = useState(false);
  const [search, setSearch] = useState("");
  const [fold, setFold] = useState<FoldOpen>("none");
  const [setupOpen, setSetupOpen] = useState(true);
  const [topLevel, setTopLevel] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [retired, setRetired] = useState(0);

  return (
    <>
      <Section title="Buttons" note="Primary is the suggested answer. One coloured action at most in a panel.">
        <div className="flex flex-wrap items-center gap-(--space-gap)">
          {TONES.map(({ tone, label }) => (
            <Button key={tone} tone={tone}>
              {label}
            </Button>
          ))}
          <Button disabled>Disabled</Button>
        </div>
        <div className="flex flex-wrap items-center gap-(--space-gap)">
          <Button tone="text" size="md">
            Cancel
          </Button>
          <Button tone="primary" size="md">
            Retire
          </Button>
          <Sample label={listening ? "Voice, listening" : "Voice, at rest"}>
            <VoiceButton listening={listening} onClick={() => setListening((on) => !on)} />
          </Sample>
          <Sample label="Icon buttons">
            <span className="flex items-center gap-(--space-gap)">
              <IconButton icon="filter" label="Filter" />
              <IconButton icon="filter" label="Filter, set" lit />
              <IconButton icon="add" label="New effort" />
            </span>
          </Sample>
        </div>
      </Section>

      <Section title="Search field" note="The strong field line is only here and on the composer.">
        <SearchField className="max-w-70" value={search} onChange={(event) => setSearch(event.target.value)} />
      </Section>

      <Section title="Meter" note="Context left, or a usage limit. Amber when it is running out.">
        <div className="flex max-w-90 flex-col">
          <Meter label="Context" value="62% left" fill={62} />
          <Meter label="Weekly" value="18% left" fill={18} low />
        </div>
      </Section>

      <Section title="Labels" note="The zone label, the fold line and a panel's section head.">
        <div className="flex max-w-70 flex-col">
          <ZoneLabel
            label="Efforts"
            actions={
              <>
                <IconButton icon="filter" label="Filter efforts" lit={topLevel} onClick={() => setTopLevel((on) => !on)} />
                <IconButton icon="add" label="New effort" />
              </>
            }
          />
          <FoldLine finished="4 finished" shells="3 shells" open={fold} onOpen={setFold} />
          <ZoneLabel label="Setup" fold={{ open: setupOpen, onToggle: () => setSetupOpen((open) => !open) }} />
          <SectionHead title="Checkouts" note="5 in use" action={{ label: "Refresh", onClick: () => {} }} />
        </div>
      </Section>

      <Section title="Menu, popover and dialog" note="Each opens from its button. Arrow keys, Escape and focus return work.">
        <div className="flex flex-wrap items-center gap-(--space-gap)">
          <Menu>
            <MenuTrigger render={<Button />}>Row menu</MenuTrigger>
            <MenuPopup width={190}>
              <MenuItem label="Open in Rex" shortcut="⌘O" />
              <MenuItem label="Copy block id" />
              <MenuDivider />
              <MenuItem label="Archive" danger />
            </MenuPopup>
          </Menu>
          <Menu>
            <MenuTrigger render={<Button />}>Filter menu</MenuTrigger>
            <MenuPopup width={190} side="right">
              <MenuCaption label="Show" />
              <MenuCheckItem label="Top-level bursts only" checked={topLevel} onCheckedChange={setTopLevel} />
              <MenuDivider />
              <MenuItem label="Reset to defaults" onClick={() => setTopLevel(false)} />
            </MenuPopup>
          </Menu>
          <Menu>
            <MenuTrigger render={<Button />}>Slash menu</MenuTrigger>
            <MenuPopup width={320} side="top">
              <MenuItem label="/compact" note="Free up context by summarizing" code />
              <MenuItem label="/effort-status" note="Where every burst stands" code />
            </MenuPopup>
          </Menu>
          <Popover>
            <PopoverTrigger render={<Button />}>Popover</PopoverTrigger>
            <PopoverPopup width={360}>
              <PopoverTitle className="text-fact font-medium leading-4 text-quiet">Usage</PopoverTitle>
              <Meter label="5-hour" value="12% used" fill={12} className="px-0" />
              <Meter label="Weekly" value="82% used" fill={82} low className="px-0" />
            </PopoverPopup>
          </Popover>
          <Button onClick={() => setConfirming(true)}>Confirm dialog</Button>
          <span className="text-fact text-quiet">{retired > 0 ? `Confirmed ${retired} time${retired === 1 ? "" : "s"}` : "Not confirmed yet"}</span>
        </div>
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title="Retire 2 bursts?"
          body="promo-codes and docs-refresh will stop and leave the sidebar. Their branches and pull requests stay."
          confirm="Retire"
          onConfirm={() => setRetired((n) => n + 1)}
        />
      </Section>
    </>
  );
}
