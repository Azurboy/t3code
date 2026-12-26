import { BotProfiles } from "@t3tools/contracts/bots";
import { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { DEFAULT_SERVER_SETTINGS, ServerSettingsPatch } from "@t3tools/contracts/settings";
import { botTaskPrompt } from "@t3tools/shared/bots";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  botDraft,
  botDraftError,
  botMemoryPrefix,
  botProfilesPatch,
  botTemplates,
  matchBotProfiles,
  removeBot,
  saveBot,
} from "./bots.ts";

const decodePatch = Schema.decodeSync(ServerSettingsPatch);

const decodeMessage = Schema.decodeSync(OrchestrationMessageContext);

const decodeProfiles = Schema.decodeSync(BotProfiles);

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
