import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { type ServerProfile, safeError } from "./api";
import {
  type EnvDocument,
  type EnvEntry,
  EnvError,
  parseEnv,
  serializeEnv,
} from "./env-model";
import { EnvTextEditor } from "./env-text-editor";
import {
  environmentFiles,
  type FileReview,
  filesApi,
  type RemoteText,
} from "./files-api";
export function ProjectEnv({
  profile,
  connectionId,
  folder,
  name,
  onClose,
  onRestart,
  initialFilename = ".env",
  templatePath,
  allowRestart = true,
  embedded = false,
  ready = true,
  onDirtyChange,
}: {
  profile: ServerProfile;
  connectionId: string | null | undefined;
  folder: string;
  name: string;
  onClose: () => void;
  onRestart: () => void;
  initialFilename?: string;
  templatePath?: string;
  allowRestart?: boolean;
  embedded?: boolean;
  ready?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [filename, setFilename] = useState(initialFilename);
  const [file, setFile] = useState<RemoteText | null>(null);
  const [base, setBase] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [paste, setPaste] = useState("");
  const [showPaste, setShowPaste] = useState(false);
  const [imported, setImported] = useState<EnvDocument | null>(null);
  const [replace, setReplace] = useState<string[]>([]);
  const [review, setReview] = useState<FileReview | null>(null);
  const [saved, setSaved] = useState(false);
  const alive = useRef(true);
  const loadId = useRef(0);
  const token = useRef<string | null>(null);
  const pendingContent = useRef("");
  const source = {
    profileId: profile.id,
    profileRevision: profile.revision,
    connectionId,
  };
  const dirty = text !== base;
  const { parsed, validationError } = useMemo(() => {
    try {
      const parsed = parseEnv(text);
      return {
        parsed,
        validationError: parsed.duplicates.length
          ? `Duplicate keys: ${parsed.duplicates.join(", ")}`
          : "",
      };
    } catch (failure) {
      return {
        parsed: null,
        validationError:
          failure instanceof EnvError
            ? failure.message
            : "Invalid environment text.",
      };
    }
  }, [text]);
  const entries = parsed?.entries ?? [];
  const draftText = useRef(text);
  draftText.current = text;
  const hasEdits = dirty || !!paste.trim() || !!imported;
  const draftDirty = useRef(dirty);
  draftDirty.current = dirty;
  useEffect(() => {
    onDirtyChange?.(hasEdits);
    if (hasEdits) setSaved(false);
  }, [hasEdits, onDirtyChange]);

  function clear() {
    setFile(null);
    setBase("");
    setText("");
    setPaste("");
    setImported(null);
    setReview(null);
    pendingContent.current = "";
  }
  async function load(target = filename) {
    if (!/^\.env(?:\.[A-Za-z0-9_.-]+)?$/.test(target)) {
      setError("Choose .env or a named .env file.");
      return;
    }
    const generation = ++loadId.current;
    const draft = embedded && draftDirty.current ? draftText.current : null;
    setFile(null);
    setBusy(true);
    setError("");
    try {
      const result = await environmentFiles.read(
        source,
        `${folder.replace(/\/$/, "")}/${target}`,
      );
      if (!alive.current || generation !== loadId.current) return;
      setFile(result);
      setBase(result.content);
      let loaded = result.content;
      if (result.revision === "missing" && templatePath) {
        const example = await filesApi.read(profile.id, templatePath);
        if (!alive.current || generation !== loadId.current) return;
        loaded = example.content;
      }
      if (draft !== null) {
        setText(draft);
        try {
          const original = parseEnv(loaded);
          const edits = parseEnv(draft);
          if (loaded && !edits.duplicates.length) {
            const merged: EnvEntry[] = [...original.entries];
            for (const entry of edits.entries) {
              const index = merged.findIndex((row) => row.key === entry.key);
              if (index < 0)
                merged.push({ ...entry, raw: "", start: 0, end: 0 });
              else merged[index] = { ...merged[index], value: entry.value };
            }
            setText(serializeEnv(original, merged));
          }
        } catch {
          // Keep an unfinished draft editable when merging into the remote file fails.
        }
      } else setText(loaded);
      setSaved(false);
    } catch (e) {
      if (alive.current && generation === loadId.current)
        setError(e instanceof EnvError ? e.message : safeError(e));
    } finally {
      if (alive.current && generation === loadId.current) setBusy(false);
    }
  }
  const lifecycle = useRef({ load, onClose, profileId: profile.id });
  lifecycle.current.onClose = onClose;
  lifecycle.current.load = load;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reload and reject pending reviews when the remote source changes.
  useEffect(() => {
    alive.current = true;
    setReview(null);
    if (ready) void lifecycle.current.load(initialFilename);
    const hidden = () => {
      if (document.hidden) lifecycle.current.onClose();
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      alive.current = false;
      loadId.current += 1;
      pendingContent.current = "";
      document.removeEventListener("visibilitychange", hidden);
      if (token.current)
        void filesApi
          .reject(lifecycle.current.profileId, token.current)
          .catch(() => {});
    };
  }, [
    initialFilename,
    ready,
    folder,
    profile.id,
    profile.revision,
    connectionId,
  ]);
  function previewPaste() {
    try {
      setImported(parseEnv(paste));
      setReplace([]);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invalid environment text.");
    }
  }
  function importEntries() {
    if (!imported || !parsed || validationError || imported.duplicates.length)
      return;
    let next = [...entries];
    for (const row of imported.entries) {
      const old = next.find((e) => e.key === row.key);
      if (old) {
        if (replace.includes(row.key))
          next = next.map((e) =>
            e.id === old.id ? { ...e, value: row.value } : e,
          );
      } else next.push({ ...row, raw: "", start: 0, end: 0 });
    }
    try {
      setText(serializeEnv(parsed, next));
    } catch (failure) {
      setError(
        failure instanceof EnvError
          ? failure.message
          : "Cannot import variables.",
      );
      return;
    }
    setPaste("");
    setImported(null);
    setShowPaste(false);
    setSaved(false);
  }
  async function prepare() {
    if (!file || validationError) return;
    setBusy(true);
    setError("");
    try {
      const content = text;
      const result = await environmentFiles.review(source, file, content);
      if (!alive.current) {
        void filesApi.reject(profile.id, result.token);
        return;
      }
      pendingContent.current = content;
      token.current = result.token;
      setReview(result);
    } catch (e) {
      setError(e instanceof EnvError ? e.message : safeError(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function save() {
    if (!review) return;
    const current = review;
    token.current = null;
    setReview(null);
    setBusy(true);
    setError("");
    try {
      const receipt = await filesApi.commit(profile.id, current.token);
      if (alive.current && file) {
        setBase(pendingContent.current);
        setText(pendingContent.current);
        setFile({
          ...file,
          path: receipt.path,
          revision: receipt.revision,
          content: pendingContent.current,
          permissions: 0o100600,
        });
        setSaved(true);
      }
      pendingContent.current = "";
    } catch (e) {
      if (alive.current)
        setError(e instanceof EnvError ? e.message : safeError(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  function close() {
    if (!busy) {
      clear();
      onClose();
    }
  }
  const Footer = embedded ? "div" : DialogFooter;
  const content = (
    <section className="grid gap-4" aria-label="Environment settings">
      {!embedded && (
        <>
          <DialogHeader>
            <DialogTitle>Manage env · {name}</DialogTitle>
          </DialogHeader>
          <p className="break-all text-xs text-muted-foreground">
            {profile.name} · {folder}
          </p>
          <div className="flex gap-2">
            <Input
              aria-label="Environment filename"
              disabled={busy || dirty || !!review}
              value={filename}
              onChange={(e) => {
                setFilename(e.target.value);
                setFile(null);
                setBase("");
                setText("");
                setSaved(false);
              }}
            />
            <Button
              variant="outline"
              disabled={busy || dirty || !!review}
              onClick={() => load()}
            >
              Open
            </Button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {file && (
        <p className="break-all text-xs text-muted-foreground">
          {file.revision === "missing"
            ? "File not found on VPS"
            : file.content
              ? "Loaded from VPS"
              : "File is empty on VPS"}{" "}
          · {file.path}
        </p>
      )}
      {!file && busy && (
        <p role="status" className="text-sm text-muted-foreground">
          Reading environment from VPS…
        </p>
      )}
      {ready && !file && !busy && error && embedded && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => void load(initialFilename)}
        >
          Retry reading environment
        </Button>
      )}
      {(file || (embedded && (!ready || dirty))) && (
        <>
          <EnvTextEditor
            key={`${profile.id}-${connectionId}-${folder}-${embedded ? initialFilename : filename}`}
            label="Environment file"
            value={text}
            dirty={hasEdits}
            disabled={busy || !!review}
            onChange={(value) => {
              setText(value);
              setError("");
            }}
          />
          {validationError && (
            <p role="alert" className="text-xs text-destructive">
              {validationError}
            </p>
          )}
          {dirty && (
            <Button
              variant="ghost"
              disabled={busy || !!review}
              onClick={() => {
                setText(base);
                setPaste("");
                setImported(null);
              }}
            >
              Discard changes
            </Button>
          )}
          <details open={embedded || undefined}>
            <summary className="cursor-pointer text-sm">Paste .env</summary>
            <div className="space-y-2 pt-3">
              <textarea
                aria-label="Paste environment variables"
                placeholder={"API_URL=https://example.com\nAPI_KEY=..."}
                autoComplete="off"
                spellCheck={false}
                disabled={busy || !!review}
                className="min-h-32 w-full rounded-md border bg-background p-3 font-mono text-xs"
                readOnly={!showPaste}
                value={showPaste ? paste : paste.replace(/[^\s]/g, "•")}
                onChange={(e) => {
                  setPaste(e.target.value);
                  setImported(null);
                }}
              />
              <div className="flex gap-2">
                <Button variant="ghost" onClick={() => setShowPaste((v) => !v)}>
                  {showPaste ? "Hide paste" : "Show paste"}
                </Button>
                <Button
                  variant="outline"
                  disabled={!paste.trim() || busy || !!review}
                  onClick={previewPaste}
                >
                  Preview import
                </Button>
              </div>
              {imported && (
                <div className="space-y-2">
                  {imported.duplicates.length > 0 ? (
                    <>
                      <p className="text-xs text-destructive">
                        Repeated keys: {imported.duplicates.join(", ")}
                      </p>
                      <Button
                        variant="outline"
                        onClick={() => {
                          const unique = imported.entries.filter(
                            (e, i, all) =>
                              !all.slice(i + 1).some((a) => a.key === e.key),
                          );
                          setImported({
                            ...imported,
                            entries: unique,
                            duplicates: [],
                          });
                        }}
                      >
                        Keep last occurrence
                      </Button>
                    </>
                  ) : (
                    <>
                      {imported.entries.map((e) => (
                        <div
                          key={e.id}
                          className="flex items-center gap-2 text-xs"
                        >
                          <span className="mr-auto">{e.key}</span>
                          {entries.some((a) => a.key === e.key) ? (
                            <label
                              className="flex items-center gap-2"
                              htmlFor={`replace-${e.id}`}
                            >
                              <Checkbox
                                id={`replace-${e.id}`}
                                checked={replace.includes(e.key)}
                                onCheckedChange={(v) =>
                                  setReplace((old) =>
                                    v
                                      ? [...old, e.key]
                                      : old.filter((k) => k !== e.key),
                                  )
                                }
                              />
                              Replace existing
                            </label>
                          ) : (
                            "New"
                          )}
                        </div>
                      ))}
                      <Button
                        variant="ghost"
                        onClick={() =>
                          setReplace(
                            imported.entries
                              .filter((e) =>
                                entries.some((a) => a.key === e.key),
                              )
                              .map((e) => e.key),
                          )
                        }
                      >
                        Replace all existing
                      </Button>
                      <Button
                        disabled={!!validationError || busy || !!review}
                        onClick={importEntries}
                      >
                        Import variables
                      </Button>
                    </>
                  )}
                </div>
              )}
            </div>
          </details>
          <p className="text-xs text-muted-foreground">
            {ready
              ? "Save the values to this VPS before deploying. Values are never stored in the workflow."
              : "You can enter values now. Clone / prepare the repository above before saving them to the VPS."}
          </p>
        </>
      )}
      {review && (
        <div className="space-y-2 rounded border p-3 text-sm">
          <p>
            Save {entries.length} variables to {review.path}?
          </p>
          <p className="text-xs text-muted-foreground">
            {review.backupPath
              ? "Existing file will be backed up."
              : "New file."}{" "}
            Permissions: owner only.
          </p>
          <div className="flex gap-2">
            <Button disabled={busy} onClick={save}>
              Confirm save
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                void filesApi.reject(profile.id, review.token);
                token.current = null;
                pendingContent.current = "";
                setReview(null);
              }}
            >
              Back
            </Button>
          </div>
        </div>
      )}
      {saved && (
        <p role="status" className="text-sm text-primary">
          Environment saved.
        </p>
      )}
      <Footer
        className={embedded ? "flex flex-wrap items-center gap-2" : undefined}
      >
        {!embedded && (
          <Button variant="outline" disabled={busy} onClick={close}>
            Done
          </Button>
        )}
        {saved && allowRestart && (
          <Button
            variant="outline"
            onClick={() => {
              close();
              onRestart();
            }}
          >
            Restart app
          </Button>
        )}
        <Button
          disabled={
            busy ||
            !ready ||
            !file ||
            !dirty ||
            !!paste.trim() ||
            !!imported ||
            !!review ||
            !!validationError
          }
          onClick={prepare}
        >
          {busy ? "Working…" : "Review changes"}
        </Button>
      </Footer>
    </section>
  );
  if (embedded)
    return (
      <section aria-label="Environment values" className="grid gap-4">
        {content}
      </section>
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        showCloseButton={!busy}
        className="max-h-[90dvh] overflow-auto sm:max-w-[min(90vw,90rem)]"
      >
        {content}
      </DialogContent>
    </Dialog>
  );
}
