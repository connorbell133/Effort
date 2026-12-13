// The skills a burst or a switch would run with, as the CLI's check judges them for the chosen harness: each one's
// source and how the harness gets it, which it cannot use and why (with the fix), a run-only "leave out", and (burst)
// a run-only "add" from the skills the harness would find. Nothing here edits a profile or a skill folder.
import { RefreshCwIcon } from "lucide-react";

import type { SkillCheck } from "../../../../../../engine/node/src/shared/effort";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { offers, skillLine } from "./skillChoices.logic";

export function SkillChoices({
  check,
  error,
  retry,
  omitted,
  onOmit,
  added,
  onAdd,
}: {
  check: SkillCheck | null;
  error: string | null;
  retry: () => void;
  omitted: readonly string[];
  onOmit: (name: string, leaveOut: boolean) => void;
  added?: readonly string[]; // burst only: paths added for this run
  onAdd?: (path: string) => void;
}) {
  if (error)
    return (
      <div role="alert" className="grid gap-1.5 text-xs text-destructive-foreground" data-skill-choices>
        <p className="whitespace-pre-wrap">{error}</p>
        <Button size="xs" variant="outline" className="justify-self-start" onClick={retry}>
          <RefreshCwIcon />
          Check again
        </Button>
      </div>
    );
  if (!check) return <p className="text-xs text-muted-foreground" data-skill-choices>Checking skills…</p>;
  const harness = check.agent;
  const more = onAdd ? offers(check, added ?? []) : [];
  return (
    <div className="grid gap-2" data-skill-choices>
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium">Skills</span>
        <span className="text-xs text-muted-foreground">
          on {harness}
          {check.from === "launch" ? " · as this block was launched" : check.from === "profile" ? " · from its profile (no launch record)" : ""}
        </span>
        <Button size="xs" variant="ghost" className="ms-auto" onClick={retry} aria-label="Check skills again">
          <RefreshCwIcon />
        </Button>
      </div>
      {check.skills.length ? (
        <ul className="grid gap-1.5">
          {check.skills.map((s) => {
            const out = omitted.includes(s.name);
            return (
              <li key={s.path} className="grid gap-0.5 rounded-md border border-border/70 px-2.5 py-1.5" data-skill={s.name} data-available={s.available}>
                <label className="flex min-w-0 items-center gap-2 text-sm">
                  <Checkbox checked={!out} onCheckedChange={(on) => onOmit(s.name, !on)} aria-label={`Use ${s.name} for this run`} />
                  <span className={out ? "text-muted-foreground line-through" : ""}>{s.name}</span>
                  {!s.available && !out ? <span className="text-xs text-warning">unavailable</span> : null}
                  {out ? <span className="text-xs text-muted-foreground">left out this run</span> : null}
                </label>
                <p className="ps-6 text-xs text-muted-foreground" title={s.path}>{skillLine(s, harness)}</p>
                {!s.available && !out ? <p className="ps-6 text-xs text-warning whitespace-pre-wrap">{s.reason}</p> : null}
                {s.others.length ? <p className="ps-6 text-xs text-muted-foreground">Not this one: {s.others.join(", ")}</p> : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">No skills.</p>
      )}
      {onAdd && more.length ? (
        <Select value="" onValueChange={(v) => typeof v === "string" && v && onAdd(v)}>
          <SelectTrigger size="sm" aria-label="Add a skill for this run">
            <SelectValue>Add a skill for this run…</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {more.map((o) => (
              <SelectItem key={o.path} value={o.path}>
                {o.label} <span className="text-muted-foreground">· {skillLine(o, harness)}</span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
    </div>
  );
}
