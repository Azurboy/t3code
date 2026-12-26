import type { ProjectTrackedFolder } from "@t3tools/contracts/project";
import {
  hasTrailingPathSeparator,
  isUnrepresentablePickedProjectPath,
  resolveProjectPathForDispatch,
} from "@t3tools/client-runtime/state/projects";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { fileBasename, isAbsolutePath, workspaceRelativeFilePath } from "@t3tools/shared/path";

/** Relative to the project folder when inside it, absolute otherwise. */
export function trackedFolderDisplayPath(path: string, workspaceRoot: string): string {
  const relative = workspaceRelativeFilePath(path, workspaceRoot);
  return relative === null || relative === "." ? path : relative;
}

interface TrackedFolderInput {
  readonly query: string;
  readonly listedDirectoryPath: string | null;
  readonly exactEntryPath: string | null;
  readonly platform: string;
}

// Check the physical name before a listing arrives as well as after it resolves a home path.
export function hasUnrepresentableFolderName(input: TrackedFolderInput): boolean {
  const listedPath =
    input.exactEntryPath ??
    (hasTrailingPathSeparator(input.query) ? input.listedDirectoryPath : null);
  return (
    isUnrepresentablePickedProjectPath(input.query.trimStart(), input.platform) ||
    (listedPath !== null && isUnrepresentablePickedProjectPath(listedPath, input.platform))
  );
}

/**
 * The folder a typed path adds. A listing resolves `~/` and names the directory exactly; without
 * one, only an absolute path is safe to send.
 */
export function resolveTrackedFolderInput(input: TrackedFolderInput): ProjectTrackedFolder | null {
  if (hasUnrepresentableFolderName(input)) return null;
  const query = input.query.trim();
  if (query.length === 0) return null;
  const rawPath =
    input.exactEntryPath ??
    (hasTrailingPathSeparator(query) && input.listedDirectoryPath !== null
      ? input.listedDirectoryPath
      : isAbsolutePath(query)
        ? query
        : null);
  if (rawPath === null) return null;
  const path = resolveProjectPathForDispatch(rawPath, null, input.platform);
  // `ProjectTrackedFolder.name` takes at most 128 characters.
  const basename = fileBasename(path).trimStart();
  const name = basename.slice(0, splitsSurrogatePair(basename, 128) ? 127 : 128).trimEnd();
  if (path.length === 0 || name.length === 0) return null;
  return { path, name };
}
