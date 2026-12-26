import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { BotProfiles } from "@t3tools/contracts/bots";
import { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { DEFAULT_SERVER_SETTINGS, ServerSettingsPatch } from "@t3tools/contracts/settings";
import { botTaskPrompt } from "@t3tools/shared/bots";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  availableBotWorkspaces,
  botDraft,
  botDraftError,
  botMemoryPrefix,
  botProfilesPatch,
  botTemplates,
  matchBotProfiles,
  matchBotWorkspaces,
  removeBot,
  resolveBotFolderPath,
  resolveBotWorkspace,
  saveBot,
} from "./bots.ts";

const decodePatch = Schema.decodeSync(ServerSettingsPatch);

const decodeMessage = Schema.decodeSync(OrchestrationMessageContext);

const decodeProfiles = Schema.decodeSync(BotProfiles);

describe("Bot workspaces", () => {
  const environmentId = EnvironmentId.make("local");
  const remote = EnvironmentId.make("remote");
  const project = {
    environmentId,
    id: ProjectId.make("research"),
    title: "Research",
    workspaceRoot: "/work/Research",
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const other = { ...project, id: ProjectId.make("other"), workspaceRoot: "/work/other" };
  const saved = { environmentId, defaultProjectId: project.id, currentProjectId: other.id };

  it("disambiguates like-named projects by path, excluding scratch, archives and other hosts", () => {
    const lab = { ...project, title: "科研审查", workspaceRoot: "/Users/Résumé/lab" };
    const choices = availableBotWorkspaces(
      [
        { ...lab, environmentId: remote },
        { ...other, archivedAt: other.updatedAt },
        { ...other, workspaceRoot: "/scratch" },
        { ...other, title: lab.title },
        lab,
      ],
      environmentId,
      "/scratch",
    );
    expect(choices).toHaveLength(2);
    expect(matchBotWorkspaces(choices, "审查")).toEqual(choices);
    expect(matchBotWorkspaces(choices, "科研 resume")).toEqual([lab]);
    expect(matchBotWorkspaces(choices, "/work/other")).toHaveLength(1);
  });

  it("saves only the host project ID, preserves it on edit and can return to the current folder", () => {
    const first = saveBot([], { ...botDraft(), name: "Reviewer", defaultProjectId: project.id });
    const stored = applyServerSettingsPatch(
      DEFAULT_SERVER_SETTINGS,
      decodePatch(botProfilesPatch([], first)),
    );
    const [bot] = stored.botProfiles!;
    expect(bot?.defaultProjectId).toBe(project.id);
    expect(JSON.stringify(bot)).not.toContain(project.workspaceRoot);
    const next = saveBot(first, { ...botDraft(bot), name: "Reviewer 2" }, bot);
    expect(next[0]?.defaultProjectId).toBe(project.id);
    const cleared = saveBot(next, { ...botDraft(next[0]), defaultProjectId: null }, next[0]);
    expect(decodeProfiles(cleared)[0]).not.toHaveProperty("defaultProjectId");
    expect(botDraft(cleared[0]).defaultProjectId).toBeNull();
    expect(resolveBotWorkspace({ ...saved, projects: [other, project] }).project).toBe(project);
    expect(
      resolveBotWorkspace({ ...saved, projects: [project, other], defaultProjectId: null }).project,
    ).toBe(other);
  });

  it("never substitutes a different project or host for a missing, scratch or archived default", () => {
    for (const projects of [
      [other],
      [other, { ...project, environmentId: remote }],
      [other, { ...project, isScratch: true }],
      [other, { ...project, archivedAt: project.updatedAt }],
    ]) {
      expect(resolveBotWorkspace({ ...saved, projects })).toEqual({ project: null, missing: true });
    }
    expect(resolveBotWorkspace({ environmentId, projects: [] })).toEqual({
      project: null,
      missing: false,
    });
  });

  it("resolves existing folders by host and normalized path before adding, including Windows", () => {
    const windows = { ...other, workspaceRoot: "C:/Projects/Review" };
    const projects = [{ ...project, environmentId: remote, id: other.id }, project, windows];
    const resolve = (path: string) =>
      resolveBotFolderPath({ environmentId, projects, path, scratchRoot: "/scratch" });
    expect(resolve(" /work/Research/")).toEqual({ kind: "existing", projectId: project.id });
    expect(resolve("c:/projects/review/")).toEqual({ kind: "existing", projectId: other.id });
    expect(resolve("/work/new/")).toEqual({ kind: "add", workspaceRoot: "/work/new" });
    for (const input of [
      "",
      "relative",
      "../other",
      "/scratch/",
      "/work/Research ",
      "/work/Research /",
    ]) {
      expect(resolve(input)).toEqual({ kind: "unavailable" });
    }
    expect(
      resolveBotFolderPath({
        environmentId,
        path: project.workspaceRoot,
        projects: [{ ...project, archivedAt: project.updatedAt }],
      }).kind,
    ).toBe("unavailable");
  });
});

describe("Bot profiles", () => {
  it("uses the same role on another project without sending the previous project's notes", () => {
    const draft = {
      ...botTemplates("zh-CN")[2]!,
      skills: "$review, review，build\nverify",
      memory: [
        "先检查证据",
        botMemoryPrefix("project-a") + "实验 A 的结果",
        "- 2026-07-02 Prefers（project-b）：只使用版本 B",
        "Rule(project-a):",
        "Rule(project-a: unfinished",
      ].join("\n"),
    };
    const profiles = saveBot([], draft, undefined, () => "reviewer");
    const patch = decodePatch(botProfilesPatch([], profiles));
    const [bot] = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, patch).botProfiles!;
    expect(bot?.skills).toEqual(["review", "build", "verify"]);
    const a = botTaskPrompt(bot!, "检查", "project-a", ["build"]);
    const b = botTaskPrompt(bot!, "检查", "project-b", ["build"]);
    for (const text of [a, b, botTaskPrompt(bot!, "检查", undefined, ["build"])]) {
      expect(text).toContain(draft.prompt);
      expect(text).toContain("先检查证据");
      expect(text).not.toMatch(/build|unfinished/);
    }
    expect(a).toContain("实验 A 的结果");
    expect(a).not.toContain("只使用版本 B");
    expect(b).not.toContain("实验 A 的结果");
    expect(b).toContain("只使用版本 B");
    expect(botTaskPrompt(bot!, "检查")).not.toMatch(/实验 A|版本 B/);
    expect(
      decodeMessage({
        version: 1,
        records: [],
        botId: bot!.id,
        botRevision: bot!.revision,
      }),
    ).toEqual({ version: 1, records: [], botId: "reviewer", botRevision: 1 });
  });

  it("orders Orca name matches before purpose and never indexes memory or stale revisions", () => {
    const first = saveBot([], {
      ...botDraft(),
      name: "工程",
      prompt: "# Engineer\n\n审查代码",
      memory: "Private findings",
    });
    const both = saveBot(first, { ...botDraft(), name: "独立审查 · Résumé" });
    expect(matchBotProfiles(both, "@审查").map((bot) => bot.id)).toEqual([
      both[1]!.id,
      first[0]!.id,
    ]);
    expect(matchBotProfiles(both, "resume")).toEqual([both[1]]);
    expect(matchBotProfiles(both, "Private")).toEqual([]);
    const updated = saveBot(both, { ...botDraft(first[0]), name: "Engineer" }, first[0]);
    expect(updated[0]).toMatchObject({ id: first[0]!.id, revision: 2 });
    expect(botDraftError(updated, botDraft(first[0]), first[0])).toBe("conflict");
    expect(() => removeBot(updated, first[0]!)).toThrow("conflict");
    expect(() => decodeProfiles([...updated, first[0]!])).toThrow();
    expect(removeBot(updated, updated[0]!)).toEqual([both[1]]);
  });
});
