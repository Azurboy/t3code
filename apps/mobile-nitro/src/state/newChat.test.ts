import { pullRequestComposerContext } from "@t3tools/client-runtime/pull-request-agent-tasks";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Atom from "effect/reactivity/Atom";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const { enqueueNewChat, restoreDraftAttachments, saved, randomUUID } = vi.hoisted(() => ({
  randomUUID: vi.fn(() => "thread"),
  saved: {
    config: null as object | null,
    preferences: { useLastProjectForNewThreads: false, lastThreadProject: null } as object,
  },
  enqueueNewChat: vi.fn<typeof import("./threadOutbox.ts").enqueueNewChat>(async () => ({
    queued: true,
  })),
  restoreDraftAttachments: vi.fn(),
}));

const photo = {
  id: "photo",
  path: "composer-attachments/photo.png",
  name: "photo.png",
  mimeType: "image/png",
  sizeBytes: 10,
  kind: "image",
  width: 1,
  height: 1,
  thumbnailPath: "",
};

vi.mock("../platform/native.ts", () => ({
  randomUUID,
  t3Platform: () => ({
    readCacheFile: async () => {
      const draft = appAtomRegistry.get(newChatDraftAtom);
      const newChat = { ...draft, threadId: "unsent", baseBranch: "release" };
      return JSON.stringify({
        version: 1,
        drafts: {
          "env:existing": { text: "Follow-up" },
          "env:queued": {
            text: "Queued",
            newChat: { ...newChat, threadId: "queued" },
            newChatPicks: { attachments: [photo] },
          },
          "env:sent": { text: "Sent", newChat: { ...newChat, threadId: "sent" } },
          "env:unsent": {
            text: "Check the build",
            newChat,
            newChatPicks: {
              modelSelection: { instanceId: "claude", model: "haiku" },
              runtimeMode: "approval-required",
              attachments: [photo],
            },
          },
        },
      });
    },
    writeCacheFile: async () => {},
  }),
}));
vi.mock("./composerAttachments.ts", () => ({
  draftAttachmentsAtom: () => Atom.make([]),
  readDraftAttachments: () => [],
  restoreDraftAttachments,
}));
vi.mock("../features/notifications/pushRegistration.ts", () => ({
  armLiveActivityForLocalWork: () => {},
}));
vi.mock("../i18n/messages.ts", () => ({ m: String }));
vi.mock("./newThreadProject.ts", () => ({ readNewChatSeed: (seed: object) => seed }));
vi.mock("./preferences.ts", () => ({
  readPreferences: () => saved.preferences,
  savePreferences: async (patch: object) => {
    saved.preferences = { ...saved.preferences, ...patch };
  },
}));
vi.mock("./server.ts", () => ({
  serverEnvironment: { configValueAtom: () => Atom.make(() => saved.config) },
}));
vi.mock("./threadOutbox.ts", () => ({
  enqueueNewChat,
  pendingTasksAtom: Atom.make([]),
  startThreadOutbox: vi.fn(async () => true).mockImplementationOnce(() => outboxReady.promise),
  threadPendingMessageAtom: (key: string) => (key === "env:queued" ? queued : Atom.make(null)),
}));
vi.mock("./threads.ts", () => ({
  environmentThreadShells: {
    threadShellAtom: ({ threadId }: { threadId: string }) =>
      Atom.make(threadId === "sent" ? {} : null),
  },
  composerSettingsAtom: ({ threadId }: { readonly threadId: string }) =>
    threadId === "botPreset"
      ? botSettings
      : threadId === "unsent"
        ? unsentSettings
        : threadId === "unpicked"
          ? Atom.make({})
          : threadId === "picked"
            ? Atom.make({ modelSelection: lastUsed })
            : Atom.make({ modelSelection: { instanceId: "codex", model: "gpt-5" } }),
  environmentProjects: {
    projectAtom: () =>
      Atom.make({ id: "project", title: "Project", workspaceRoot: "/repo", scripts: [] }),
  },
}));

import * as drafts from "./composerDrafts.ts";
import {
  beginNewBotChat,
  botHomeDraftAtom,
  beginNewChatFromPullRequest,
  leaveNewChatProject,
  newChatDraftAtom,
  newChatSent,
  pendingTasksAtom,
  resetNewChat,
  selectNewChatProject,
  restoreUnsentNewChats,
  sendNewChat,
  startNewChat,
  updateNewChat,
} from "./newChat.ts";
import { appAtomRegistry } from "./registry.ts";
import { addPullRequestContext } from "./reviewComments.ts";

const lastUsed = {
  instanceId: "claudeAgent",
  model: "fable",
  options: [{ id: "effort", value: "max" }],
};
const botSettings = Atom.make<object>({}).pipe(Atom.keepAlive);
const botPreset = { ...lastUsed, instanceId: ProviderInstanceId.make("custom-claude") };
const unsentSettings = Atom.make<object>({}).pipe(Atom.keepAlive);
const queued = Atom.make<object | null>({}).pipe(Atom.keepAlive);
const outboxReady = Promise.withResolvers<boolean>();

const pullRequestReference = "https://github.com/acme/repo/pull/123";

beforeEach(() => {
  enqueueNewChat.mockClear();
  beginNewChatFromPullRequest({
    environmentId: EnvironmentId.make("env"),
    projectId: ProjectId.make("project"),
    pullRequestReference,
  });
});

const send = (overrides: { readonly isGitRepo?: boolean; readonly threadId?: string } = {}) => {
  const draft = appAtomRegistry.get(newChatDraftAtom);
  if (draft === null) throw new Error("no draft");
  return startNewChat({
    draft: { ...draft, threadId: ThreadId.make(overrides.threadId ?? "thread") },
    text: "hello",
    attachments: [],
    currentBranch: "main",
    isGitRepo: overrides.isGitRepo ?? true,
    tracksGitRepositories: false,
  });
};

it("reopens only the unsent draft and leaves its content on its environment when switching", async () => {
  const pending = () => appAtomRegistry.get(pendingTasksAtom(undefined));
  const restoring = restoreUnsentNewChats();
  await drafts.waitForComposerDraftsLoaded();
  expect(pending()).toEqual([]);
  outboxReady.resolve(false);
  await restoring;
  expect(pending()).toEqual([]);
  expect(restoreDraftAttachments).not.toHaveBeenCalled();
  const saved = drafts.readComposerDraft("env:unsent").newChat!;
  const fresh = { ...saved, threadId: ThreadId.make("fresh") };
  drafts.setComposerDraftText("env:fresh", "Typed offline");
  drafts.setNewChatTarget(fresh, { runtimeMode: "approval-required", attachments: [] });
  expect(pending()).toMatchObject([{ title: "Typed offline", draft: fresh }]);
  await restoreUnsentNewChats();
  expect(appAtomRegistry.get(unsentSettings)).toEqual({
    modelSelection: { instanceId: "claude", model: "haiku" },
    runtimeMode: "approval-required",
  });
  expect(restoreDraftAttachments).toHaveBeenCalledWith("env:unsent", "env", [photo]);
  expect(restoreDraftAttachments).toHaveBeenCalledTimes(1);
  appAtomRegistry.set(queued, null);
  expect(appAtomRegistry.get(pendingTasksAtom("env:unsent"))).toMatchObject([{ draft: fresh }]);
  expect(drafts.readComposerDraft("env:sent")).toEqual({ text: "Sent", records: [] });
  drafts.forgetNewChatTarget("env:fresh");
  expect(saved.baseBranch).toBe("release");
  expect(pending()).toMatchObject([{ title: "Check the build", draft: saved }]);

  appAtomRegistry.set(newChatDraftAtom, saved);
  const other = EnvironmentId.make("other");
  updateNewChat({ environmentId: other, projectId: null });
  expect(drafts.readComposerDraft("env:unsent").text).toBe("Check the build");
  selectNewChatProject(other, ProjectId.make("next"));
  expect(drafts.readComposerDraft("other:unsent")).toEqual({ text: "", records: [] });
  expect(pending()).toMatchObject([
    { title: "Check the build", draftKey: "env:unsent", draft: saved },
  ]);
  drafts.setComposerDraftText("env:unsent", " ");
  expect(pending()).toEqual([]);
});

it("starts a Bot chat on its host without reusing the current checkout or draft", () => {
  const previous = appAtomRegistry.get(newChatDraftAtom)!;
  const previousKey = `${previous.environmentId}:${previous.threadId}`;
  drafts.setComposerDraftText(previousKey, "Keep this PR draft");
  const bot = { botId: "reviewer", botRevision: 3, botChat: "home" } as const;
  const ref = { environmentId: EnvironmentId.make("other"), projectId: ProjectId.make("scratch") };
  beginNewBotChat(ref, bot, botPreset);
  const next = appAtomRegistry.get(newChatDraftAtom)!;
  expect(next).toMatchObject({ ...ref, workspaceMode: null });
  expect(next.pullRequestReference).toBeUndefined();
  const key = `${next.environmentId}:${next.threadId}`;
  expect(drafts.readComposerDraft(key)).toMatchObject({
    text: "",
    botSelection: bot,
    newChatPicks: { modelSelection: botPreset },
  });
  expect(drafts.readComposerDraft(previousKey)).toEqual({
    text: "Keep this PR draft",
    records: [],
  });
  const home = botHomeDraftAtom({ environmentId: ref.environmentId, botId: bot.botId });
  expect(appAtomRegistry.get(home)).toEqual(next);
  drafts.setComposerDraftText(key, "Keep my work");
  appAtomRegistry.set(newChatDraftAtom, previous);
  expect(appAtomRegistry.get(home)).toEqual(next);
  expect(
    appAtomRegistry.get(
      botHomeDraftAtom({ environmentId: EnvironmentId.make("env"), botId: bot.botId }),
    ),
  ).toBeNull();
  expect(
    appAtomRegistry.get(botHomeDraftAtom({ environmentId: ref.environmentId, botId: "writer" })),
  ).toBeNull();
  expect(drafts.readComposerDraft(key).text).toBe("Keep my work");
  resetNewChat(next);
  expect(appAtomRegistry.get(home)).toBeNull();
  drafts.clearComposerDraft(key);
  drafts.clearComposerDraft(previousKey);
});

it("pins a Bot's chosen project before the first render and queues it on that host", async () => {
  const ref = { environmentId: EnvironmentId.make("env"), projectId: ProjectId.make("project") };
  const bot = { botId: "reviewer", botRevision: 4, botChat: "chat" } as const;
  const previousPick = (saved.preferences as { lastModelSelection?: unknown }).lastModelSelection;
  randomUUID.mockReturnValueOnce("botPreset");
  beginNewBotChat(ref, bot, botPreset);
  expect(appAtomRegistry.get(botSettings)).toEqual({ modelSelection: botPreset });
  const draft = appAtomRegistry.get(newChatDraftAtom)!;
  const key = `${draft.environmentId}:${draft.threadId}`;
  expect(drafts.readComposerDraft(key)).toMatchObject({
    newChat: ref,
    botSelection: bot,
    newChatPicks: { modelSelection: botPreset },
  });
  expect(
    appAtomRegistry.get(botHomeDraftAtom({ environmentId: ref.environmentId, botId: bot.botId })),
  ).toBeNull();
  const result = await startNewChat({
    draft,
    text: "Review this project",
    attachments: [],
    currentBranch: "main",
    isGitRepo: false,
    tracksGitRepositories: false,
    botSelection: bot,
  });
  expect(result.failure).toBeNull();
  expect(enqueueNewChat.mock.calls[0]?.[0]).toMatchObject({
    ...ref,
    botSelection: bot,
    modelSelection: botPreset,
    projectCwd: "/repo",
  });
  expect((saved.preferences as { lastModelSelection?: unknown }).lastModelSelection).toEqual(
    previousPick,
  );
  resetNewChat(draft);
  drafts.clearComposerDraft(key);
});

it("keeps two new chats with one Bot in their own projects when the first is sent", () => {
  const environmentId = EnvironmentId.make("env");
  const bot = { botId: "designer", botRevision: 4, botChat: "chat" } as const;
  const clip = { environmentId, projectId: ProjectId.make("clip") };
  const lab = { environmentId, projectId: ProjectId.make("lab") };
  randomUUID.mockReturnValueOnce("first").mockReturnValueOnce("second");
  beginNewBotChat(clip, bot);
  const first = appAtomRegistry.get(newChatDraftAtom)!;
  drafts.setComposerDraftText("env:first", "Review the timeline");
  beginNewBotChat(lab, bot);
  const second = appAtomRegistry.get(newChatDraftAtom)!;
  expect(drafts.readComposerDraft("env:first")).toMatchObject({
    newChat: clip,
    botSelection: bot,
    text: "Review the timeline",
  });
  drafts.setComposerDraftText("env:second", "Review the controls");
  resetNewChat(first);
  expect(appAtomRegistry.get(newChatDraftAtom)).toEqual(second);
  expect(drafts.readComposerDraft("env:second")).toMatchObject({
    newChat: lab,
    botSelection: bot,
    text: "Review the controls",
  });
  drafts.clearComposerDraft("env:first");
  drafts.clearComposerDraft("env:second");
});

it("keeps a Bot on its removed clone until the user explicitly chooses a replacement", () => {
  const environmentId = EnvironmentId.make("env");
  const projectId = ProjectId.make("failed-clone");
  const bot = { botId: "reviewer", botRevision: 4, botChat: "chat" } as const;
  beginNewBotChat({ environmentId, projectId }, bot);
  const draft = appAtomRegistry.get(newChatDraftAtom)!;
  const key = `${environmentId}:${draft.threadId}`;
  leaveNewChatProject(environmentId, projectId);
  expect(appAtomRegistry.get(newChatDraftAtom)).toEqual(draft);
  expect(drafts.readComposerDraft(key)).toMatchObject({ newChat: draft, botSelection: bot });
  const replacement = ProjectId.make("replacement");
  selectNewChatProject(environmentId, replacement);
  expect(appAtomRegistry.get(newChatDraftAtom)?.projectId).toBe(replacement);
  resetNewChat(draft);
  drafts.clearComposerDraft(key);
});

it("still clears a removed clone for a regular draft", () => {
  leaveNewChatProject(EnvironmentId.make("env"), ProjectId.make("project"));
  expect(appAtomRegistry.get(newChatDraftAtom)?.projectId).toBeNull();
});

it("skips a stale Home draft already handed off to the outbox or a thread", () => {
  const environmentId = EnvironmentId.make("env");
  const home = botHomeDraftAtom({ environmentId, botId: "reviewer" });
  const bot = { botId: "reviewer", botRevision: 2, botChat: "home" } as const;
  const draft = appAtomRegistry.get(newChatDraftAtom)!;
  appAtomRegistry.set(queued, { text: "Queued" });
  for (const id of ["queued", "sent"]) {
    const key = `env:${id}`;
    drafts.setNewChatTarget(
      {
        ...draft,
        environmentId,
        threadId: ThreadId.make(id),
        projectId: ProjectId.make("scratch"),
      },
      { attachments: [] },
    );
    drafts.setComposerBot(key, bot);
    expect(appAtomRegistry.get(home)).toBeNull();
    drafts.forgetNewChatTarget(key);
    drafts.clearComposerDraft(key);
  }
  appAtomRegistry.set(queued, null);
});

it("starts a pull request chat switched to the current checkout without the pull request", async () => {
  updateNewChat({ workspaceMode: "local" });
  await send();
  expect(enqueueNewChat.mock.calls[0]?.[0]).toMatchObject({ workspaceMode: "local" });
  expect(enqueueNewChat.mock.calls[0]?.[0].pullRequestReference).toBeUndefined();
});

it("keeps the pull request when the draft switches back to a new worktree", async () => {
  updateNewChat({ workspaceMode: "local" });
  updateNewChat({ workspaceMode: "worktree" });
  await send();
  expect(enqueueNewChat.mock.calls[0]?.[0]).toMatchObject({
    workspaceMode: "worktree",
    pullRequestReference,
  });
});

it("drops the pull request when the project cannot take a worktree", async () => {
  await send({ isGitRepo: false });
  expect(enqueueNewChat.mock.calls[0]?.[0]).toMatchObject({ workspaceMode: "local" });
  expect(enqueueNewChat.mock.calls[0]?.[0].pullRequestReference).toBeUndefined();
});

it("keeps the pull request chip for retry when the outbox could not be read", async () => {
  const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
  const chip = pullRequestComposerContext(
    {
      number: 123,
      title: "Fix the build",
      url: pullRequestReference,
      headBranch: "fix-build",
      baseBranch: "main",
      state: "open",
      isDraft: false,
    },
    "pr-123",
  );
  addPullRequestContext(ref, chip);
  enqueueNewChat.mockResolvedValueOnce(null);

  expect((await send()).failure).toEqual(expect.any(String));
  expect((await send()).failure).toBeNull();
  expect(enqueueNewChat.mock.calls[1]?.[0].context?.records).toEqual([chip]);
});

it("holds an incoming share until the sent draft is reset, and releases it when the send throws", async () => {
  const sent = appAtomRegistry.get(newChatDraftAtom)!;
  const outbox = Promise.withResolvers<{ readonly queued: boolean }>();
  enqueueNewChat.mockReturnValueOnce(outbox.promise);
  const sending = sendNewChat(sent.threadId, async () => {
    await send();
    resetNewChat(sent);
  });
  const shareTarget = newChatSent(sent.threadId).then(() => appAtomRegistry.get(newChatDraftAtom));
  outbox.resolve({ queued: true });
  expect(await shareTarget).not.toBe(sent);
  await sending;

  const failing = sendNewChat(sent.threadId, () => Promise.reject(new Error("disk full")));
  await newChatSent(sent.threadId);
  await expect(failing).rejects.toThrow("disk full");
});

it("starts a new chat on the model and options the last one was sent with", async () => {
  const provider = (instanceId: string, model: string) => ({
    instanceId,
    driver: instanceId,
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    models: [{ slug: model, name: model, isCustom: false, isDefault: true, capabilities: null }],
  });
  saved.config = {
    settings: DEFAULT_SERVER_SETTINGS,
    providers: [provider("codex", "gpt-5"), provider("claudeAgent", "fable")],
  };
  await send({ threadId: "picked" });
  await send({ threadId: "unpicked" });
  expect(enqueueNewChat.mock.calls[0]?.[0].modelSelection).toEqual(lastUsed);
  expect(enqueueNewChat.mock.calls[1]?.[0].modelSelection).toEqual(lastUsed);
});
