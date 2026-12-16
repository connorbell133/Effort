import { ChevronDownIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useBlocker } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type {
  Profile,
  ProjectConfig,
  ProjectFolder,
  SettingRow,
} from "../../shared/effort";
import { api } from "../../lib/api";
import { isElectron } from "../../env";
import { HarnessIcon } from "../HarnessIcon";
import { ProfileHarnessEditor } from "../settings/ProfileHarnessEditor";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { toastManager } from "../ui/toast";
import { errorText } from "../../lib/errorText";
import { EditableValue } from "./DashboardSetup";
import { editText } from "./dashboard.logic";
import { CONFIG_NAME_MAX, configNameProblem } from "../../shared/configRules";
import {
  hasProjectSetupProblems,
  projectSetup,
  type ProjectSetupProblems,
} from "../../shared/projectSetupRules";

/** The reason an input's value can't be saved, shown under it and announced with it. */
function FieldProblem({ id, text }: { id: string; text?: string }) {
  if (!text) return null;
  return (
    <p id={id} className="text-xs text-destructive-foreground">
      {text}
    </p>
  );
}

function FolderFields({
  folder,
  index,
  problems = {},
  onChange,
  onRemove,
}: {
  folder: ProjectFolder;
  index: number;
  problems?: ProjectSetupProblems["folder"][number];
  onChange: (folder: ProjectFolder) => void;
  onRemove: () => void;
}) {
  const [prefixText, setPrefixText] = useState(
    folder.prefixes?.join(", ") ?? "",
  );
  useEffect(() => {
    if (
      JSON.stringify(
        prefixText
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean),
      ) !== JSON.stringify(folder.prefixes ?? [])
    )
      setPrefixText(folder.prefixes?.join(", ") ?? "");
  }, [folder.prefixes]);
  return (
    <div className="space-y-3 px-3 py-3 sm:px-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium">Context folder {index + 1}</h3>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={`Remove context folder ${index + 1}`}
          onClick={onRemove}
        >
          <Trash2Icon />
        </Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5 sm:col-span-2">
          <Label htmlFor={`folder-${index}`}>Folder path</Label>
          <Input
            id={`folder-${index}`}
            value={folder.path}
            onChange={(e) => onChange({ ...folder, path: e.target.value })}
            placeholder="/absolute/path"
            required
            aria-invalid={problems.path ? true : undefined}
            aria-describedby={problems.path ? `folder-${index}-problem` : undefined}
          />
          <FieldProblem id={`folder-${index}-problem`} text={problems.path} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`repo-${index}`}>Git repository (optional)</Label>
          <Input
            id={`repo-${index}`}
            value={folder.repo ?? ""}
            onChange={(e) => onChange({ ...folder, repo: e.target.value })}
            placeholder="owner/repository"
            aria-invalid={problems.repo ? true : undefined}
            aria-describedby={problems.repo ? `repo-${index}-problem` : undefined}
          />
          <FieldProblem id={`repo-${index}-problem`} text={problems.repo} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`prefix-${index}`}>Linear prefixes (optional)</Label>
          <Input
            id={`prefix-${index}`}
            value={prefixText}
            onChange={(e) => {
              setPrefixText(e.target.value);
              onChange({
                ...folder,
                prefixes: e.target.value
                  .split(",")
                  .map((p) => p.trim())
                  .filter(Boolean),
              });
            }}
            placeholder="APP, WEB"
            aria-invalid={problems.prefixes ? true : undefined}
            aria-describedby={problems.prefixes ? `prefix-${index}-problem` : undefined}
          />
          <FieldProblem id={`prefix-${index}-problem`} text={problems.prefixes} />
        </div>
      </div>
    </div>
  );
}

function ProjectProfile({
  effort,
  profile,
  settings,
  stamp,
  onEdited,
  hasOverride,
  host,
}: {
  effort: string;
  profile: Profile;
  settings: SettingRow[];
  stamp: number;
  onEdited: () => void;
  hasOverride: boolean;
  host: string;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const reset = async () => {
    setBusy(true);
    try { await api.projectConfigUpdate!(effort, { [`burst.profiles.${profile.name}`]: null }, host); onEdited(); }
    catch (e) { toastManager.add({ type: "error", title: "Could not reset project profile", description: errorText(e) }); }
    finally { setBusy(false); }
  };
  return (
    <div className="px-3 py-3 sm:px-4">
      <button
        type="button"
        className="flex min-h-6 w-full cursor-pointer items-center gap-2 rounded-md text-left text-sm focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`Edit ${profile.name} profile`}
        aria-description={`${profile.agent}, ${profile.model || "Harness default"}`}
        aria-expanded={open}
        aria-controls={`project-profile-${profile.name}`}
        onClick={() => setOpen(!open)}
      >
        <HarnessIcon
          harness={profile.kind ?? profile.agent}
          className="size-3.5"
        />
        <span className="font-medium">{profile.name}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
          title={`${profile.agent} · ${profile.model || "Harness default"}${profile.default ? " · default" : ""}`}>
          {profile.agent} · {profile.model || "Harness default"}
          {profile.default ? " · default" : ""}
        </span>
        <ChevronDownIcon className="size-3.5 shrink-0" />
      </button>
      {open && (
        <div id={`project-profile-${profile.name}`} className="mt-3 space-y-3">
          {hasOverride && <div className="flex justify-end"><Button size="xs" variant="ghost-muted" disabled={busy || profile.default || !api.projectConfigUpdate} onClick={() => void reset()}><Trash2Icon />Reset project profile</Button></div>}
          <ProfileHarnessEditor
            effort={effort}
            profile={profile}
            rows={settings}
            stamp={stamp}
            scope="project"
            projectHost={host}
            onEdited={onEdited}
          />
          {(
            [
              ["effort", "Effort level"],
              ["until", "Finish mode"],
              ["place", "Place"],
              ["dir", "Directory"],
              ["skills", "Skills"],
              ["prompt", "Prompt"],
            ] as const
          ).map(([field, label]) => (
            <SettingsRow
              key={field}
              title={label}
              control={
                <EditableValue
                  onEdited={onEdited}
                  target={{
                    effort,
                    label: `${profile.name} ${label.toLowerCase()}`,
                    value: profile[field],
                    source: profile.source[field] ?? "built-in",
                    effortKey: `burst.profiles.${profile.name}.${field}`,
                    project: true,
                    host,
                  }}
                />
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function ProjectSetup({
  config,
  effort,
  profiles,
  settings,
  stamp,
  onEdited,
}: {
  config: ProjectConfig;
  effort: string;
  profiles: Profile[] | null;
  settings: SettingRow[] | null;
  stamp: number;
  onEdited: () => void;
}) {
  const [name, setName] = useState(config.name);
  const [git, setGit] = useState<string>();
  useEffect(() => {
    let active = true;
    void window.desktopBridge?.projectGit?.(effort, config.key, false).then(value => { if (active) setGit(value); }).catch(() => {});
    return () => { active = false; };
  }, [effort, config.key]);
  const [baseline, setBaseline] = useState(config);
  const [folders, setFolders] = useState(config.folders);
  const [linear, setLinear] = useState(config.linear_projects);
  const [busy, setBusy] = useState(false);
  const [profileName, setProfileName] = useState("");
  // A refused new profile is reported at its name field, never in the project setup form above it (EFT-291).
  const [profileError, setProfileError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // setupRevision: the setup this form loaded, sent with a save of its fields so the engine refuses it if another
  // client saved the setup since (EFT-290). Single-key saves (jj, a new profile) send none. report: where a refusal shows.
  const save = async (
    changes: Record<string, string | null>,
    { setupRevision, report = setError }: { setupRevision?: string; report?: (message: string | null) => void } = {},
  ) => {
    setBusy(true);
    report(null);
    try {
      const saved = await api.projectConfigUpdate!(effort, changes, config.host, setupRevision);
      if (
        changes.name !== undefined ||
        changes.folders !== undefined ||
        changes.linear_projects !== undefined
      ) {
        setName(saved.name);
        setFolders(saved.folders);
        setLinear(saved.linear_projects);
        setBaseline(saved);
      }
      onEdited();
      toastManager.add({ type: "success", title: "Project setup saved" });
      return true;
    } catch (e) {
      report(errorText(e));
      // Read the setup again: if the refusal was a newer save, the notice below says so and offers both ways on.
      onEdited();
      return false;
    } finally {
      setBusy(false);
    }
  };
  const dirty =
    name !== baseline.name ||
    JSON.stringify(folders) !== JSON.stringify(baseline.folders) ||
    JSON.stringify(linear) !== JSON.stringify(baseline.linear_projects);
  // The engine's own rules (shared/projectSetupRules.ts): the problems shown here are the ones a save would be refused
  // for, and `normalized` is what the engine stores, so the form shows the stored value after a save.
  const { value: normalized, problems } = projectSetup({ name, folders, linear_projects: linear });
  // The engine's own rule for a project profile name (shared/configNames.ts), so Add is never offered for a name it refuses.
  const newProfileProblem = configNameProblem(profileName, { project: true, taken: profiles?.map((p) => p.name) ?? [] });
  // An empty field disables Add without a message; anything typed that can't be added says why.
  const profileProblem = profileName ? (newProfileProblem ?? profileError) : null;
  const invalid = hasProjectSetupProblems(problems);
  // Another client saved this project's setup after this form loaded it, while it has unsaved edits. Engines from
  // before EFT-290 send no revision; their saves are not checked.
  const changedElsewhere = dirty && config.setup_revision !== undefined && baseline.setup_revision !== undefined
    && config.setup_revision !== baseline.setup_revision;
  // Leaving with unsaved edits asks first: in-app navigation shows the dialog below, and in a browser closing the tab gets
  // the browser's own prompt. Electron shows no prompt for a cancelled unload, so the desktop window is never held open.
  const leave = useBlocker({
    shouldBlockFn: () => dirty,
    enableBeforeUnload: () => dirty && !isElectron,
    withResolver: true,
  });
  useEffect(() => {
    if (!dirty) {
      setName(config.name);
      setFolders(config.folders);
      setLinear(config.linear_projects);
      setBaseline(config);
    }
  }, [config]);
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (changedElsewhere) return;
          void save({
            ...(name !== baseline.name ? { name: normalized.name } : {}),
            ...(JSON.stringify(folders) !== JSON.stringify(baseline.folders)
              ? { folders: JSON.stringify(normalized.folders) }
              : {}),
            ...(JSON.stringify(linear) !== JSON.stringify(baseline.linear_projects)
              ? { linear_projects: JSON.stringify(normalized.linear_projects) }
              : {}),
          }, { setupRevision: baseline.setup_revision });
        }}
        className="space-y-8"
      >
        <fieldset disabled={busy} className="min-w-0 space-y-8">
          <SettingsSection
            title="Project setup"
            description={`Shared by every effort in ${config.name}. Folders are on ${config.host === "local" ? "this Mac" : config.host}.`}
          >
            <SettingsRow
              title="Project name"
              control={
                <Input
                  aria-label="Project name"
                  value={name}
                  required
                  aria-invalid={problems.name ? true : undefined}
                  aria-describedby={problems.name ? "project-name-problem" : undefined}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full sm:w-64"
                />
              }
              status={
                problems.name && (
                  <FieldProblem id="project-name-problem" text={problems.name} />
                )
              }
            />
            <SettingsRow title="Recorded Jujutsu changes" description="Allow Changes to read the last recorded @ patch in this project’s local jj workspaces."
              control={<Switch aria-label="Recorded Jujutsu changes" checked={config.jj_enabled === true}
                disabled={busy || !api.projectConfigUpdate} onCheckedChange={(enabled) => void save({ jj_enabled: String(enabled) })} />} />
            <SettingsRow title="Project root" description={config.root} />
            {(git === "plain" || git === "unborn") && <SettingsRow title="Parallel worktrees"
              description="An empty base commit lets each writing burst use its own Git worktree."
              control={<Button type="button" variant="outline" size="sm" disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try { setGit(await window.desktopBridge!.projectGit!(effort, config.key, true)); }
                  catch (e) { setError(e instanceof Error ? e.message : String(e)); }
                  finally { setBusy(false); }
                }}>Set up Git…</Button>} />}
          </SettingsSection>
          <SettingsSection
            title="Context folders"
            description="Optional repositories and Linear prefixes give agents context. Prefixes do not restrict which tickets an effort can use."
            headerAction={
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setFolders([...folders, { path: "" }])}
              >
                <PlusIcon />
                Add folder
              </Button>
            }
          >
            {folders.map((folder, i) => (
              <FolderFields
                key={i}
                folder={folder}
                index={i}
                problems={problems.folder[i]}
                onChange={(value) =>
                  setFolders(folders.map((f, n) => (n === i ? value : f)))
                }
                onRemove={() => setFolders(folders.filter((_, n) => n !== i))}
              />
            ))}
            {!folders.length && (
              <p className="px-4 py-3 text-sm text-muted-foreground">
                No context folders.
              </p>
            )}
            {problems.folders && dirty && (
              <p className="px-4 pb-3 text-sm text-destructive-foreground">
                {problems.folders}
              </p>
            )}
          </SettingsSection>
          <SettingsSection
            title="Linear projects"
            description="Optional Linear project IDs used as ticket context."
            headerAction={
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setLinear([...linear, { id: "" }])}
              >
                <PlusIcon />
                Add mapping
              </Button>
            }
          >
            {linear.map((project, i) => (
              <SettingsRow
                key={i}
                title={`Linear project ${i + 1}`}
                control={
                  <div className="flex w-full flex-wrap gap-2">
                    <Input
                      aria-label={`Linear project ${i + 1} ID`}
                      required
                      value={project.id}
                      aria-invalid={problems.linear[i]?.id ? true : undefined}
                      aria-describedby={problems.linear[i]?.id ? `linear-${i}-problem` : undefined}
                      onChange={(e) =>
                        setLinear(
                          linear.map((p, n) =>
                            n === i ? { ...p, id: e.target.value } : p,
                          ),
                        )
                      }
                      placeholder="Project ID"
                    />
                    <Input
                      aria-label={`Linear project ${i + 1} name`}
                      value={project.name ?? ""}
                      aria-invalid={problems.linear[i]?.name ? true : undefined}
                      aria-describedby={problems.linear[i]?.name ? `linear-${i}-name-problem` : undefined}
                      onChange={(e) =>
                        setLinear(
                          linear.map((p, n) =>
                            n === i ? { ...p, name: e.target.value } : p,
                          ),
                        )
                      }
                      placeholder="Display name (optional)"
                    />
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={`Remove Linear project ${i + 1}`}
                      onClick={() =>
                        setLinear(linear.filter((_, n) => n !== i))
                      }
                    >
                      <Trash2Icon />
                    </Button>
                    <FieldProblem id={`linear-${i}-problem`} text={problems.linear[i]?.id} />
                    <FieldProblem id={`linear-${i}-name-problem`} text={problems.linear[i]?.name} />
                  </div>
                }
              />
            ))}
            {!linear.length && (
              <p className="px-4 py-3 text-sm text-muted-foreground">
                No Linear project mappings.
              </p>
            )}
          </SettingsSection>
          {changedElsewhere ? (
            <div role="alert" className="mx-3 space-y-2 rounded-md border border-warning/40 bg-warning/8 px-3 py-2 text-sm sm:mx-4">
              <p>
                {config.name === baseline.name ? "This project's setup" : `This project's setup (now named ${config.name})`} was
                saved somewhere else after you started editing. Saving now would replace it.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="xs" variant="outline" onClick={() => {
                  setError(null);
                  setName(config.name);
                  setFolders(config.folders);
                  setLinear(config.linear_projects);
                  setBaseline(config);
                }}>
                  Load saved setup
                </Button>
                <Button type="button" size="xs" variant="ghost" onClick={() => { setError(null); setBaseline(config); }}>
                  Keep my edits
                </Button>
              </div>
            </div>
          ) : error && (
            <p
              role="alert"
              className="px-4 text-sm text-destructive-foreground whitespace-pre-line"
            >
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2 px-3 sm:px-4">
            {dirty && invalid && (
              <p id="project-setup-blocked" className="mr-auto text-sm text-muted-foreground">
                Fix the fields marked above to save.
              </p>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy || !dirty}
              onClick={() => {
                setName(config.name);
                setFolders(config.folders);
                setLinear(config.linear_projects);
                setBaseline(config);
              }}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={busy || !dirty || invalid || changedElsewhere || !api.projectConfigUpdate}
              aria-describedby={dirty && invalid ? "project-setup-blocked" : undefined}
            >
              {busy ? "Saving…" : "Save project setup"}
            </Button>
          </div>
        </fieldset>
      </form>
      <SettingsSection
        title="Burst profiles"
        description="Reusable profiles for future bursts across this project. Running agents keep their current harness and model."
      >
        <SettingsRow
          title="Default profile"
          control={
            <EditableValue
              onEdited={onEdited}
              target={{
                effort,
                label: "Default profile",
                value:
                  config.burst.default ??
                  profiles?.find((p) => p.default)?.name,
                source: settings?.find(row => row.key === "burst.default")?.source || "built-in",
                effortKey: "burst.default",
                project: true,
                host: config.host,
              }}
            />
          }
        />
        {profiles && settings ? (
          profiles.map((profile) => (
            <ProjectProfile
              key={profile.name}
              effort={effort}
              profile={profile}
              hasOverride={Boolean(config.burst.profiles?.[profile.name])}
              host={config.host}
              settings={settings}
              stamp={stamp}
              onEdited={onEdited}
            />
          ))
        ) : (
          <p className="px-4 py-3 text-sm text-muted-foreground">
            {config.conflicts.length ? "Resolve the legacy conflicts below to load shared profiles." : "Loading profiles…"}
          </p>
        )}
        <form
          className="grid gap-1.5 px-3 py-3 sm:px-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!newProfileProblem)
              void save({
                [`burst.profiles.${profileName}`]: editText({
                  agent:
                    profiles?.find((p) => p.default)?.agent ??
                    profiles?.[0]?.agent ??
                    "claude",
                  until: "report",
                  place: "worktree",
                }),
              }, { report: setProfileError }).then((saved) => {
                if (saved) setProfileName("");
              });
          }}
        >
          <div className="flex flex-wrap gap-2">
            <Input
              aria-label="New profile name"
              value={profileName}
              onChange={(e) => {
                setProfileName(e.target.value);
                setProfileError(null);
              }}
              placeholder="New profile name"
              maxLength={CONFIG_NAME_MAX + 1}
              spellCheck={false}
              aria-invalid={profileProblem ? true : undefined}
              aria-describedby={profileProblem ? "new-profile-problem" : undefined}
              className="w-full sm:w-64"
            />
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={busy || Boolean(newProfileProblem)}
              aria-describedby={profileProblem ? "new-profile-problem" : undefined}
            >
              <PlusIcon />
              Add profile
            </Button>
          </div>
          {profileProblem && (
            <p id="new-profile-problem" role={profileError ? "alert" : undefined} className="text-xs text-destructive-foreground">
              {profileProblem}
            </p>
          )}
        </form>
      </SettingsSection>
      {config.conflicts.length > 0 && (
        <SettingsSection
          title="Legacy profile conflicts"
          description="Member efforts have different saved values. Save a shared project value to resolve each conflict."
        >
          {config.conflicts.map((c) => (
            <SettingsRow
              key={c.key}
              title={c.key}
              description={c.efforts.join(", ")}
              control={<EditableValue onEdited={onEdited} target={{ effort, host: config.host, label: `Shared value for ${c.key}`, value: "", source: "effort", effortKey: c.key, project: true }} />}
            />
          ))}
        </SettingsSection>
      )}
      <AlertDialog
        open={leave.status === "blocked"}
        onOpenChange={(open) => {
          if (!open) leave.reset?.();
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard project setup edits?</AlertDialogTitle>
            <AlertDialogDescription>
              Your changes to {baseline.name}&rsquo;s setup are not saved. Leaving this page discards them.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" onClick={() => leave.reset?.()}>
              Keep editing
            </Button>
            <Button variant="destructive" onClick={() => leave.proceed?.()}>
              Discard edits
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
