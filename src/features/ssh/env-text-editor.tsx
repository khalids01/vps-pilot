import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function EnvTextEditor({
  label,
  value,
  onChange,
  dirty,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  dirty?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  const editor = useRef<HTMLTextAreaElement>(null);
  const find = useRef<HTMLInputElement>(null);
  const [visible, setVisible] = useState(false);
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [message, setMessage] = useState("");

  const hide = useCallback(() => {
    setVisible(false);
    setQuery("");
    setReplacement("");
    setMessage("");
  }, []);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) hide();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () =>
      document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [hide]);

  function navigate(backward = false) {
    const input = editor.current;
    if (!input || !query) return;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const selected = value.slice(start, end) === query;
    const before = selected ? start - 1 : start;
    let match = backward
      ? before < 0
        ? -1
        : value.lastIndexOf(query, before)
      : value.indexOf(query, selected ? end : start);
    if (match < 0)
      match = backward ? value.lastIndexOf(query) : value.indexOf(query);
    setMessage(match < 0 ? "No matches" : "");
    if (match < 0) return;
    input.focus();
    input.setSelectionRange(match, match + query.length);
    const line = value.slice(0, match).split("\n").length - 1;
    input.scrollTop = Math.max(0, line * 20 - input.clientHeight / 2);
  }

  function replaceMatch() {
    const input = editor.current;
    if (!input || !query) return;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    if (value.slice(start, end) !== query) {
      navigate();
      return;
    }
    if (value.length - query.length + replacement.length > 1024 * 1024) {
      setMessage("Replacement exceeds 1 MiB.");
      return;
    }
    onChange(value.slice(0, start) + replacement + value.slice(end));
    setMessage("Replaced one match");
    requestAnimationFrame(() =>
      input.setSelectionRange(
        start + replacement.length,
        start + replacement.length,
      ),
    );
  }

  function replaceAll() {
    if (!query) return;
    const parts = value.split(query);
    const count = parts.length - 1;
    if (
      value.length + count * (replacement.length - query.length) >
      1024 * 1024
    ) {
      setMessage("Replacement exceeds 1 MiB.");
      return;
    }
    if (count) onChange(parts.join(replacement));
    setMessage(count ? `Replaced ${count} matches` : "No matches");
  }

  return (
    <section
      className="grid gap-2"
      aria-label={`${label} editor`}
      onKeyDown={(event) => {
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === "f"
        ) {
          event.preventDefault();
          find.current?.focus();
          find.current?.select();
        }
      }}
    >
      <div className="flex items-center gap-3">
        <label htmlFor={id} className="mr-auto text-sm font-medium">
          {label}
        </label>
        {dirty && (
          <span role="status" className="text-xs text-amber-500">
            Unsaved changes
          </span>
        )}
        <Button
          variant="outline"
          size="sm"
          aria-controls={id}
          aria-expanded={visible}
          onClick={() => {
            if (visible) hide();
            else setVisible(true);
          }}
        >
          {visible ? "Hide values" : "Show values"}
        </Button>
      </div>
      <textarea
        id={id}
        ref={editor}
        className="min-h-44 w-full rounded-md border bg-background p-3 font-mono text-sm leading-5 read-only:cursor-default"
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        wrap="off"
        readOnly={disabled || !visible}
        value={visible ? value : value.replace(/[^\s]/g, "•")}
        placeholder={visible ? "KEY=value" : "Show values to view or edit"}
        onChange={(event) => {
          if (visible && !disabled) onChange(event.target.value);
        }}
      />
      <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/20 p-2">
        <Input
          ref={find}
          aria-label="Find in environment"
          autoComplete="off"
          spellCheck={false}
          placeholder="Find"
          className="h-8 min-w-28 flex-1"
          value={query}
          readOnly={!visible}
          onChange={(event) => {
            setQuery(event.target.value);
            setMessage("");
          }}
          onKeyDown={(event) => {
            if (visible && event.key === "Enter") {
              event.preventDefault();
              navigate(event.shiftKey);
            }
          }}
        />
        <Button
          size="xs"
          variant="outline"
          disabled={!visible || !query}
          onClick={() => navigate(true)}
        >
          Previous
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={!visible || !query}
          onClick={() => navigate()}
        >
          Next
        </Button>
        <Input
          aria-label="Replace in environment"
          autoComplete="off"
          spellCheck={false}
          placeholder="Replace"
          className="h-8 min-w-28 flex-1"
          value={replacement}
          readOnly={!visible || disabled}
          onChange={(event) => setReplacement(event.target.value)}
        />
        <Button
          size="xs"
          variant="outline"
          disabled={!visible || !query || disabled}
          onClick={replaceMatch}
        >
          Replace
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={!visible || !query || disabled}
          onClick={replaceAll}
        >
          Replace all
        </Button>
        {message && (
          <span role="status" className="text-xs text-muted-foreground">
            {message}
          </span>
        )}
      </div>
    </section>
  );
}
