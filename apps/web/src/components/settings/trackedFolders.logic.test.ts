import { describe, expect, it } from "vite-plus/test";

import { resolveTrackedFolderInput } from "./trackedFolders.logic";

describe("resolveTrackedFolderInput", () => {
  it("never substitutes a trimmed sibling when browsing a folder ending in a space", () => {
    for (const input of [
      { query: "/srv/demo /", listedDirectoryPath: null, exactEntryPath: null },
      { query: "~/demo/", listedDirectoryPath: "/srv/demo ", exactEntryPath: null },
      { query: "~/demo", listedDirectoryPath: "/srv", exactEntryPath: "/srv/demo " },
    ]) {
      expect(resolveTrackedFolderInput({ platform: "linux", ...input })).toBeNull();
    }
  });

  it.each([
    [
      "an absolute path that is not listed",
      { query: "/srv/repos/tools/", listedDirectoryPath: null, exactEntryPath: null },
      { path: "/srv/repos/tools", name: "tools" },
    ],
    [
      "a listed directory, which resolves the home prefix",
      { query: "~/code/", listedDirectoryPath: "/home/me/code", exactEntryPath: null },
      { path: "/home/me/code", name: "code" },
    ],
    [
      "an exact entry of the listed directory",
      {
        query: "~/code/tools",
        listedDirectoryPath: "/home/me/code",
        exactEntryPath: "/home/me/code/tools",
      },
      { path: "/home/me/code/tools", name: "tools" },
    ],
  ])("resolves %s", (_label, input, expected) => {
    expect(resolveTrackedFolderInput({ platform: "linux", ...input })).toEqual(expected);
  });
});
