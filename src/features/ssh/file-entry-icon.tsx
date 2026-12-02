import {
  File,
  FileArchive,
  FileCode2,
  FileImage,
  FileJson2,
  FileMusic,
  FileText,
  FileVideo,
  Folder,
  Link2,
  LockKeyhole,
} from "lucide-react";
import type { RemoteEntry } from "./files-api";

export function FileEntryIcon({
  entry,
  large,
  locked,
}: {
  entry: RemoteEntry;
  large: boolean;
  locked: boolean;
}) {
  const name = entry.name.toLowerCase();
  const Icon =
    entry.kind === "directory"
      ? Folder
      : /\.(zip|gz|tgz|bz2|xz|tar|7z|rar)$/.test(name)
        ? FileArchive
        : /\.(png|jpe?g|gif|svg|webp|ico|avif)$/.test(name)
          ? FileImage
          : /\.(mp3|wav|ogg|flac|m4a)$/.test(name)
            ? FileMusic
            : /\.(mp4|mkv|webm|mov)$/.test(name)
              ? FileVideo
              : /\.(json|ya?ml|toml|ini)$/.test(name)
                ? FileJson2
                : /\.(tsx?|jsx?|py|rs|go|sh|css|html|sql)$/.test(name)
                  ? FileCode2
                  : /\.(txt|md|log|csv)$/.test(name) || name.startsWith(".env")
                    ? FileText
                    : File;
  return (
    <span
      aria-hidden="true"
      className={`relative inline-flex shrink-0 items-center justify-center ${large ? "size-16" : "size-4"} ${entry.name.startsWith(".") ? "opacity-65" : ""}`}
    >
      <Icon
        strokeWidth={large ? 1.25 : 1.6}
        className={`${large ? "size-14" : "size-4"} ${entry.kind === "directory" ? "fill-primary/70 text-primary" : large ? "fill-muted text-muted-foreground" : "text-muted-foreground"}`}
      />
      {entry.kind === "symlink" && (
        <Link2
          className={`${large ? "-bottom-0.5 left-0 size-4" : "-bottom-1 -left-1 size-2.5"} absolute rounded bg-card text-primary`}
        />
      )}
      {locked && (
        <LockKeyhole
          className={`${large ? "bottom-0 right-0 size-4 p-0.5" : "-bottom-1 -right-1 size-2.5"} absolute rounded bg-card text-muted-foreground`}
        />
      )}
    </span>
  );
}
