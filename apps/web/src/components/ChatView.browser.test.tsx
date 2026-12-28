import appCss from "../index.css?inline";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  decodeComposerContextFragment,
} from "@t3tools/shared/composerContextClipboard";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { deriveTimelineWorking } from "~/components/ChatView.logic";
import { environmentCatalog } from "~/connection/catalog";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "~/state/threads";
import {
  composerFileNeedsReattach,
  DraftId,
  readComposerDraftPrompt,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { buildMessageContext } from "~/lib/composerContextRecords";
import {
  forgetVoiceRecording,
  readVoiceRecording,
  saveVoiceRecording,
} from "~/lib/voiceRecordingStore";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  addPreparingComposerImages,
  removePreparingComposerImages,
} from "~/components/chat/preparingComposerImages";
import { buildAskAboutPullRequestHandoff } from "~/components/pullRequest/pullRequestDetail.logic";
import { writeHandoffToComposer } from "~/components/pullRequest/usePullRequestActions";
import { openThreadPopout, threadPopoutWindow } from "~/threadPopoutStore";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  createFakeProject,
  dispatchedCommands,
  installFakeEnvironment,
  pushThreadEvent,
  rejectPendingCommand,
  replaceFakeThreads,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { trackPendingWorkspaceDefault } from "~/lib/draftWorkspaceDefaults";
import { act, stubGlobal } from "../../test/render";

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** Accepts every attachment upload without sending its bytes, until disposed. */
function acceptAttachmentUploads(): Disposable {
  const mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // Sending verifies each ready upload still exists on the server.
  const verify = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
  );
  const status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  return {
    [Symbol.dispose]: () => {
      send.mockRestore();
      status.mockRestore();
      mint[Symbol.dispose]();
      verify[Symbol.dispose]();
    },
  };
}

// One input event, where typing a key at a time takes seconds on a loaded CI runner.
const insertText = (text: string) => cdp().send("Input.insertText", { text });

/** Holds every call to `method` until `release`, then ends it with `end`, until disposed. */
class LaunchRefused extends Schema.TaggedError<LaunchRefused>()("LaunchRefused", {}) {}

function holdRpc<Input>(method: string, end: Effect.Effect<never, Error>) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: Input[] = [];
  const answer = answerRpc(method, (input: Input) => {
    calls.push(input);
    return Effect.promise(() => held).pipe(Effect.andThen(end));
  });
  return { calls, release, [Symbol.dispose]: () => answer[Symbol.dispose]() };
}

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Null runs the real compression; a test sets it to hold an image in preparation.
const compression = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock(import("~/lib/imageCompression"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    prepareImageForAttachment: async (...args) => {
      await compression.gate;
      return actual.prepareImageForAttachment(...args);
    },
  };
});

it("a new draft does not load its reserved thread before the server lists it", async () => {
  using _environment = installFakeEnvironment([]);
  using fetchSpy = vi.spyOn(globalThis, "fetch");
  const draftId = DraftId.make("draft-27443");
  const threadId = ThreadId.make("thread-27443");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });

  await using _app = await openApp(`/draft/${draftId}`);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  // The shell snapshot has arrived once the sidebar lists the project, so the connection is up.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const threadRequests = fetchSpy.mock.calls
    .map(([input]) => String(input instanceof Request ? input.url : input))
    .filter((url) => url.includes(`/api/orchestration/threads/${threadId}/`));
  // A 404 here marks the thread deleted, and the view never loads it once the send creates it.
  expect(threadRequests).toEqual([]);
});

it("a first New worktree send reaches launch while Git status is pending", async () => {
  using _environment = installFakeEnvironment([]);
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  using launch = holdRpc<OrchestrationV2ThreadLaunchInput>(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    Effect.fail(new LaunchRefused()),
  );
  const draftId = DraftId.make("draft-git-status-pending");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-git-status-pending"),
      envMode: "worktree",
      workspaceExplicit: true,
    });
  await using _app = await openApp(`/draft/${draftId}`);
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await insertText("Start without waiting for status");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
  expect(launch.calls[0]?.workspaceStrategy).toEqual({ type: "worktree" });
  const projectCheck = page.getByText("Check project and base branch", { exact: true }).first();
  await expect.element(projectCheck).toBeVisible();
  const setup = page.getByRole("region", { name: "Worktree setup" });
  await expect.element(setup.getByText("Check out files")).toBeVisible();
  await expect.element(setup.getByText("Start agent")).toBeVisible();
  await userEvent.click(setup.getByRole("button", { name: "Details" }));
  await expect.element(setup.getByText("Project", { exact: true })).toBeVisible();
  launch.release();
  await expect.element(projectCheck).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("Start without waiting for status");
});

it("reports a first send that stopped because the user left, and keeps the draft", async () => {
  using _environment = installFakeEnvironment([]);
  const workspace = Promise.withResolvers<{
    envMode: "local" | "worktree";
    startFromOrigin: boolean;
  }>();
  // A worktree launch waits for the project's layout commands.
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  const draftId = DraftId.make("draft-leave-after-send");
  const projectRef = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  const other = threadWithHistory("leave-after-send-other", 1);
  useComposerDraftStore.getState().setProjectDraftThreadId(projectRef, draftId, {
    threadId: ThreadId.make("thread-leave-after-send"),
    envMode: "local",
  });
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );
  const launch = vi.fn(() => Effect.never);
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch);
  await using app = await openApp(`/draft/${draftId}`);
  trackPendingWorkspaceDefault(
    draftId,
    projectRef,
    { envMode: "local", startFromOrigin: false },
    workspace.promise,
  );
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await insertText("send after leaving");
  await userEvent.keyboard("{Enter}");
  await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${other.id}`),
  );
  workspace.resolve({ envMode: "worktree", startFromOrigin: false });
  await expect.element(page.getByText("Message not sent")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Open draft", exact: true }));
  await expect.element(editor).toHaveTextContent("send after leaving");
  expect(launch).not.toHaveBeenCalled();

  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
  await expect.element(page.getByText("Message not sent")).not.toBeInTheDocument();
});

async function connectOtherMachine(other: EnvironmentId) {
  const connectionId = "bearer:other";
  await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget({ environmentId: other, label: "Other", connectionId }),
      profile: new BearerConnectionProfile({
        connectionId,
        environmentId: other,
        label: "Other",
        httpBaseUrl: "http://other.test",
        wsBaseUrl: "ws://other.test",
      }),
      credential: new BearerConnectionCredential({ token: "token" }),
    }),
  );
}

it("a waiting send follows Auto balance to another machine, but not a project switch", async () => {
  const other = EnvironmentId.make("environment-render-other");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: ProjectId.make("project-docs"), title: "docs" }],
    repositoryIdentity: {
      canonicalKey: "github.com/render/render",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/render/render",
      },
    },
  });
  let busy = other;
  let reading: Promise<unknown> = Promise.resolve();
  using _resources = answerRpc(WS_METHODS.serverGetHostResources, (_input, environmentId) =>
    Effect.promise(() => reading).pipe(
      Effect.as({
        sampledAt: 0,
        cpuUtilization: environmentId === busy ? 0.9 : 0.1,
        cpuCount: 8,
        availableMemoryBytes: 8_000,
        totalMemoryBytes: 16_000,
      }),
    ),
  );
  const launchedOn: EnvironmentId[] = [];
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, (_input, environmentId) => {
    launchedOn.push(environmentId);
    return Effect.never;
  });
  const draftId = DraftId.make("draft-auto-moves");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-auto-moves"),
      envMode: "local",
      workspaceExplicit: true,
    });
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(async () => {
    await runAtomCommand(appAtomRegistry, environmentCatalog.remove, other);
  });
  await using app = await openApp(`/draft/${draftId}`);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    loadBalancingEnabled: true,
  });
  await connectOtherMachine(other);
  const draft = () => useComposerDraftStore.getState().getDraftSession(draftId);
  await vi.waitFor(() => expect(draft()?.loadBalancedEnvironmentId).toBe(ENVIRONMENT_ID));
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText("run where there is room");
  busy = ENVIRONMENT_ID;
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launchedOn).toEqual([other]));
  expect(page.getByText("Message not sent").query()).toBeNull();

  using _files = answerRpc(WS_METHODS.projectsReadFile, () =>
    Effect.succeed({
      relativePath: "t3.json",
      contents: "",
      byteLength: 0,
      truncated: false,
      exists: false,
    }),
  );
  const projectRef = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  const store = useComposerDraftStore.getState();
  const changedNotice = page.getByText(/^Draft changed while preparing this message/);
  for (const wait of ["pick", "base"] as const) {
    const switched = DraftId.make(`draft-project-switch-${wait}`);
    const loaded = Promise.withResolvers<void>();
    store.setProjectDraftThreadId(projectRef, switched, {
      threadId: ThreadId.make(`thread-project-switch-${wait}`),
      envMode: "worktree",
      workspaceExplicit: true,
      environmentSelection: "auto",
      loadBalancedEnvironmentId: ENVIRONMENT_ID,
    });
    // A model picked by hand moves along, so the switch itself is no edit.
    store.setModelSelection(
      switched,
      { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
      { explicit: true },
    );
    const listRefs = vi.fn((_input: never, _environmentId: EnvironmentId) =>
      Effect.promise(() => loaded.promise).pipe(Effect.as({ refs: [] })),
    );
    using _refs = answerRpc(WS_METHODS.vcsListRefs, listRefs);
    if (wait === "pick") reading = loaded.promise;
    await app.router.navigate({ to: "/draft/$draftId", params: { draftId: switched } });
    await expect.element(editor).toHaveTextContent("");
    await userEvent.click(editor);
    await insertText("start in the right place");
    await userEvent.keyboard("{Enter}");
    if (wait === "base")
      await vi.waitFor(() => expect(listRefs).toHaveBeenCalledWith(expect.anything(), other));
    await userEvent.click(page.getByRole("combobox", { name: "render" }));
    await userEvent.click(page.getByRole("option", { name: /docs\s*On / }));
    await vi.waitFor(() => expect(store.getDraftSession(switched)?.environmentId).toBe(other));
    loaded.resolve();
    // The message was meant for the first project, so nothing may start in the picked one.
    await expect.element(changedNotice).toBeVisible();
    expect(launchedOn).toEqual([other]);
  }
});

it.each(["image only", "text with an image"] as const)(
  "a failed first send (%s) keeps the new draft and lets the user copy any failed message text",
  async (kind) => {
    using _environment = installFakeEnvironment([]);
    const slug = kind.replaceAll(" ", "-");
    const draftId = DraftId.make(`draft-${slug}-refused`);
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: ThreadId.make(`thread-${slug}-refused`),
      });
    // A refusal fails at once; an interrupted launch would wait for a reconnect and be resent.
    using launch = holdRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      Effect.fail(new LaunchRefused()),
    );
    await using _app = await openApp(`/draft/${draftId}`);
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    // The send needs the project, which arrives with the shell snapshot.
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    // Each case starts blank, so the pasted image sits beside the text rather than inline.
    expect(editor.element().textContent).toBe("");
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
    if (kind === "text with an image") await insertText("Describe this");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
    await userEvent.keyboard("next draft");
    await expect.element(editor).toHaveTextContent("next draft");
    launch.release();

    await expect.element(page.getByText("Message not sent")).toBeVisible();
    await expect.element(editor).toHaveTextContent("next draft");
    if (kind === "image only") {
      // With no text there is nothing to copy.
      expect(page.getByText("Copy message", { exact: true }).query()).toBeNull();
      return;
    }

    const copied = new DataTransfer();
    using _copyText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockImplementation(async (text) => {
        copied.setData("text/plain", text);
      });
    using _copy = vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      for (const item of items) {
        for (const type of item.types) {
          const blob = await item.getType(type);
          if (type.startsWith("image/")) copied.items.add(new File([blob], "shot.png", { type }));
          else copied.setData(type, await blob.text());
        }
      }
    });
    await page.getByRole("button", { name: "Copy message", exact: true }).click();
    await vi.waitFor(() => expect(copied.getData("text/plain")).toContain("Describe this"));
    await editor.click();
    await act(() =>
      editor
        .element()
        .dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: copied, bubbles: true, cancelable: true }),
        ),
    );
    expect(editor.element().textContent).toContain("Describe this");
    await vi.waitFor(() =>
      expect(page.getByRole("img", { name: "shot.png" }).elements()).toHaveLength(1),
    );
  },
);

it.each(["new", "existing"] as const)(
  "Enter while an image compresses shows a cancellable banner, cancels on edit or Esc, and still sends after leaving a %s thread",
  async (kind) => {
    const thread = threadWithHistory(`upload-wait-${kind}`, 1);
    const other = threadWithHistory(`upload-wait-other-${kind}`, 1);
    using _environment = installFakeEnvironment(kind === "existing" ? [thread, other] : [other], {
      acceptCommands: true,
    });
    const draftId = DraftId.make(`draft-upload-wait-${kind}`);
    if (kind === "new") {
      useComposerDraftStore
        .getState()
        .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
          threadId: thread.id,
        });
    }
    using launch = holdRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, Effect.interrupt);
    await using app = await openApp(
      kind === "new" ? `/draft/${draftId}` : `/${ENVIRONMENT_ID}/${thread.id}`,
    );
    const compressed = Promise.withResolvers<void>();
    compression.gate = compressed.promise;
    using _compression = { [Symbol.dispose]: () => (compression.gate = null) };
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );

    // Enter arms the send and shows the banner plus a disabled spinner button.
    await userEvent.keyboard("check image{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    const waitingButton = page.getByRole("button", { name: "Sending when ready", exact: true });
    await expect.element(waitingButton).toBeDisabled();
    await expect.element(waitingButton).toHaveAttribute("aria-busy", "true");

    // Typing disarms the queued send and keeps the edit.
    await userEvent.keyboard(" now");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();
    await expect.element(editor).toHaveTextContent("check image now");

    // Enter arms again; Esc cancels cleanly.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();

    // Enter arms again; leaving the thread still sends once the image is ready.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
    await expect.element(page.getByText(`Answer 0 for upload-wait-other-${kind}.`)).toBeVisible();

    compressed.resolve();
    await vi.waitFor(() => {
      if (kind === "new") {
        expect(launch.calls).toHaveLength(1);
      } else {
        expect(dispatchedCommands()).toContainEqual(
          expect.objectContaining({
            type: "message.dispatch",
            threadId: thread.id,
            attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
          }),
        );
      }
    });
    launch.release();
  },
);

it("a file picked after the phone composer collapses still attaches", async () => {
  const thread = threadWithHistory("thread-40993", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(390, 844);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _uploads = acceptAttachmentUploads();
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  await expect.element(page.getByRole("button", { name: "Attach files" })).toBeVisible();
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  );
  expect(input).not.toBeNull();

  // Opening the native picker blurs the editor, which collapses the phone composer.
  (editor.element() as HTMLElement).blur();
  await expect.element(page.getByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
  const files = new DataTransfer();
  files.items.add(new File([PNG], "picked.png", { type: "image/png" }));
  input!.files = files.files;
  input!.dispatchEvent(new Event("change", { bubbles: true }));

  await expect.element(page.getByRole("img", { name: "picked.png" })).toBeVisible();
});

it("a stashed prompt ending in a file chip restores with the chip", async () => {
  using _environment = installFakeEnvironment([]);
  const draftId = DraftId.make("draft-28338");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("thread-28338"),
  });
  drafts.setPrompt(draftId, "Check [package.json](package.json) ");
  await using _app = await openApp(`/draft/${draftId}`);
  const chip = page.getByRole("button", { name: "Preview package.json" });
  await expect.element(chip).toBeVisible();
  // The stash shortcut is a no-op until the shell snapshot lists the project.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await expect.element(chip).not.toBeInTheDocument();
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");

  await vi.waitFor(() => expect(editor.element().textContent).toContain("Check"));
  expect(editor.element().textContent).not.toContain("[package.json](package.json)");
  await expect.element(chip).toBeVisible();
});

// regression: #52584 "Ask a question" left the caret before the pull request chip, so `/` opened no menu
it("a draft opened with a pull request chip starts with the caret after the chip", async () => {
  using _environment = installFakeEnvironment([]);
  await using app = await openApp("/");
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  // Mirrors "Ask a question": open a new draft, then write the handoff once navigation resolves.
  const draftId = DraftId.make("draft-52584");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-52584"),
    });
  await act(async () => {
    await app.router.navigate({ to: "/draft/$draftId", params: { draftId } });
    writeHandoffToComposer(
      draftId,
      buildAskAboutPullRequestHandoff({
        number: 7,
        title: "Change README",
        url: "https://github.com/acme/widgets/pull/7",
        headBranch: "feature",
        baseBranch: "main",
        state: "open",
        isDraft: false,
      }),
    );
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor.getByRole("button", { name: /#7/ })).toBeVisible();
  await expect.element(editor).toHaveFocus();

  await insertText("/");
  // Typed text belongs after the chip; before it, `/` touches the chip's link and reads as a path.
  await vi.waitFor(() => expect(editor.element().textContent?.trimEnd().endsWith("/")).toBe(true));
});

it("a rejected send leaves the timeline when a new draft was typed meanwhile", async () => {
  const thread = threadWithHistory("rejected-send", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  await expect.element(page.getByText("Failed prompt")).toBeVisible();
  await userEvent.keyboard("Next draft");

  await rejectPendingCommand("Attachment 'sample.png' cannot be sent.");

  await expect.element(page.getByText("Attachment 'sample.png' cannot be sent.")).toBeVisible();
  await expect.element(page.getByText("Failed prompt")).not.toBeInTheDocument();
  expect(editor.element().textContent).toContain("Next draft");
});

it("a send leaves a queued message alone that was opened for an edit before it ended", async () => {
  const history = threadWithHistory("rejected-send-edit", 1);
  const queuedRun = {
    ...history.runs[0]!,
    id: RunId.make("queued-run"),
    ordinal: 2,
    userMessageId: MessageId.make("queued-user"),
    status: "queued" as const,
    startedAt: null,
    completedAt: null,
  };
  const thread = { ...history, runs: [...history.runs, queuedRun] };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt");
  // The send waits for this image, so it clears its draft after the edit opened.
  const image = { id: "image", name: "shot.png", file: new File([PNG], "shot.png"), hidden: false };
  const draftKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  addPreparingComposerImages(draftKey, [image]);
  await userEvent.keyboard("{Enter}");
  await userEvent.click(page.getByLabelText("Edit queued message"));
  // The placeholder of a queued run whose message is not loaded.
  await expect.element(editor).toHaveTextContent("Queued message");
  removePreparingComposerImages(draftKey, new Set([image.id]));
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );

  await rejectPendingCommand("The message was refused.");
  await expect.element(page.getByText("The message was refused.")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "queued-run.edit", text: "Queued message" }),
    ),
  );
});

it("Enter on an empty prompt resumes an interrupted thread", async () => {
  const history = threadWithHistory("interrupted", 1);
  const interruptedRun = { ...history.runs[0]!, status: "interrupted" as const };
  const thread = { ...history, runs: [interruptedRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Resume thread" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ manualContinuationOfRunId: interruptedRun.id }),
    ),
  );
});

it("Escape in the empty composer shows Stop as Stopping, like a click", async () => {
  const history = threadWithHistory("stopping", 1);
  const runningRun = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = { ...history, runs: [runningRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Escape}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: expect.stringMatching(/^(thread\.stop|run\.interrupt)$/) }),
    ),
  );
  // The accepted interrupt's events never arrive, so the run stays active, as it does while
  // the provider is still stopping.
  await expect
    .element(page.getByRole("button", { name: "Stopping" }), { timeout: 2_000 })
    .toBeDisabled();
});

it("/side sends the draft's attachments and context, and keeps them when it does not start", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("side-attachments", 1);
  let holdFork = false;
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => holdFork && command.type === "thread.fork",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _uploads = acceptAttachmentUploads();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  const image = page.getByRole("img", { name: "shot.png" });
  const sendImageToSideChat = async () => {
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(image).toBeVisible();
    await insertText("/side what is this?");
    await userEvent.keyboard("{Enter}");
    await expect.element(image).not.toBeInTheDocument();
  };
  // The tab opens once the start finished; until then `/side` refuses another side chat.
  const sideChatTabs = page.getByRole("button", { name: "Side chat", exact: true });
  const sentMessage = async (fields: Record<string, unknown>, openTabs: number) => {
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({ type: "message.dispatch", ...fields }),
      ),
    );
    await expect.element(sideChatTabs).toHaveLength(openTabs);
  };

  await sendImageToSideChat();
  await sentMessage(
    {
      text: "what is this?",
      attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
      context: {
        version: 1,
        records: [expect.objectContaining({ kind: "image", attachmentId: "upload-1" })],
      },
    },
    1,
  );

  // A reply alone is enough to send.
  await page.getByRole("button", { name: "Reply to this response" }).first().click();
  await userEvent.click(editor);
  await insertText("/side ");
  await userEvent.keyboard("{Enter}");
  await sentMessage(
    {
      context: expect.objectContaining({
        records: [expect.objectContaining({ kind: "response" })],
      }),
    },
    2,
  );

  // A failed start puts the message back after the draft typed meanwhile.
  holdFork = true;
  await sendImageToSideChat();
  await insertText("next draft");
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((command) => command.type === "thread.fork")).toHaveLength(
      3,
    ),
  );
  await rejectPendingCommand("Side chats are paused.");
  await expect.element(image).toBeVisible();
  await vi.waitFor(() =>
    expect((editor.element() as HTMLElement).innerText.split("\n").filter(Boolean)).toEqual([
      "next draft",
      "/side what is this?",
    ]),
  );
});

it("/fork from the command menu leaves a draft with an image alone, as sending /fork does", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("fork-attachments", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _uploads = acceptAttachmentUploads();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
  editor
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
  await insertText("/fork");
  await userEvent.click(page.getByText("/fork", { exact: true }).last());

  await expect
    .poll(() => dispatchedCommands().filter((command) => command.type === "thread.fork"), {
      timeout: 1_000,
    })
    .toHaveLength(0);
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
});

it("/side in a thread pop-out starts nothing and keeps the draft", async () => {
  const thread = threadWithHistory("side-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const prompt = "/side what is this?";
  useComposerDraftStore.getState().setPrompt(threadRef, prompt);

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const send = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(button?.disabled).toBe(false);
    return button!;
  });
  send.click();

  // The text once went to the thread as an ordinary message.
  await vi.waitFor(() =>
    expect(`${document.body.textContent}${popout.body.textContent}`).toContain(
      "Side chat not started",
    ),
  );
  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  expect(readComposerDraftPrompt(threadRef)).toBe(prompt);
});

it("returns focus to the pop-out composer when one of its menus closes", async () => {
  const thread = threadWithHistory("menu-focus-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popoutWindow = threadPopoutWindow(threadRef)!;
  const popout = popoutWindow.document;
  const trigger = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[aria-label="GPT-5.4"]');
    expect(button).not.toBeNull();
    return button!;
  });
  // The main window keeps focus on its own field while the user works in the pop-out.
  const mainInput = document.body.appendChild(document.createElement("input"));
  using _mainInput = { [Symbol.dispose]: () => mainInput.remove() };
  mainInput.focus();

  await act(async () => {
    trigger.focus();
    trigger.click();
  });
  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
  const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
  await act(async () => {
    popout.activeElement?.dispatchEvent(
      new PopoutKeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
  await vi.waitFor(() =>
    expect(popout.activeElement?.getAttribute("contenteditable")).toBe("true"),
  );
});

it("copies selected Markdown and user context chips in a thread pop-out", async () => {
  const baseThread = threadWithHistory("copy-popout", 1);
  const messageContext = buildMessageContext({
    terminalContexts: [
      {
        id: "term-popout-1",
        threadId: baseThread.id,
        createdAt: "2026-01-01T00:00:00.000Z",
        terminalId: "default",
        terminalLabel: "Terminal 1",
        lineStart: 1,
        lineEnd: 2,
        text: "echo popout-context-ok",
      },
    ],
    reviewComments: [],
    previewAnnotations: [],
  })!;
  const terminalRecord = messageContext.records[0]!;
  const userMessageText = `Check ${formatComposerContextReference(terminalRecord)} please`;
  const firstUserItem = baseThread.items[0]!;
  const thread = {
    ...baseThread,
    items: [
      firstUserItem.type === "user_message"
        ? { ...firstUserItem, text: userMessageText, context: messageContext }
        : firstUserItem,
      ...baseThread.items.slice(1),
    ],
  };
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const answer = `Answer 0 for ${thread.id}.`;
  await expect.element(page.getByText(answer)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const paragraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find((p) => p.textContent === answer);
    expect(match).toBeDefined();
    return match!;
  });
  const range = popout.createRange();
  range.selectNodeContents(paragraph);
  const selection = popout.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const clipboardData = new DataTransfer();
  paragraph.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, clipboardData }));

  // The handler once read the main window's selection and left the copy to the browser.
  expect(clipboardData.getData("text/plain")).toBe(answer);

  // Context chips were dropped because the handler read the main window's empty selection.
  window.getSelection()?.removeAllRanges();
  const userParagraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find(
      (p) => p.textContent?.includes("Check") && p.textContent?.includes("please"),
    );
    expect(match).toBeDefined();
    return match!;
  });
  const userRange = popout.createRange();
  userRange.selectNodeContents(userParagraph);
  selection.removeAllRanges();
  selection.addRange(userRange);
  const userClipboardData = new DataTransfer();
  userParagraph.dispatchEvent(
    new ClipboardEvent("copy", {
      bubbles: true,
      cancelable: true,
      clipboardData: userClipboardData,
    }),
  );

  expect(userClipboardData.getData("text/plain")).toBe(userMessageText);
  // Chips are buttons, which the rich text copy drops as controls.
  const pasted = new DOMParser().parseFromString(
    userClipboardData.getData("text/html"),
    "text/html",
  );
  expect(pasted.body.textContent).toBe(`Check ${terminalRecord.label} please`);
  expect(pasted.querySelector("button, svg")).toBeNull();
  expect(
    decodeComposerContextFragment(userClipboardData.getData(COMPOSER_CONTEXT_CLIPBOARD_MIME))
      ?.records,
  ).toEqual([terminalRecord]);
});

it("accepts a suggested prompt when clicking the Tab hint", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-desktop-suggestion", 1);
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId: thread.runs[0]!.id, text: "Run the checks" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  await page.viewport(1280, 800);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveTextContent("Run the checks");
});

it("shows and accepts a suggested prompt on touch-only iPad and collapsed phone composers", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-touch-suggestion", 1);
  const runId = thread.runs[0]!.id;
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId, text: "Check the touch composer tests" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  const realMatchMedia = window.matchMedia.bind(window);
  using _touchOnly = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    if (query === "(any-pointer: fine)" || query === "(pointer: coarse)") {
      return {
        matches: query === "(pointer: coarse)",
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      } as MediaQueryList;
    }
    return realMatchMedia(query);
  });
  await page.viewport(390, 844);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);

  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  // Collapsed phone composer surfaces the suggestion before expanding.
  await expect
    .element(page.getByRole("button", { name: "Expand composer" }))
    .toHaveTextContent("Check the touch composer tests");
  await page.getByRole("button", { name: "Expand composer" }).click();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await vi.waitFor(() => expect(editor.element().textContent).toBe(""));

  // At iPad width with no fine pointer, the expanded composer shows and accepts the suggestion.
  await page.viewport(820, 1180);
  await expect.element(page.getByText(/Check the touch composer tests/)).toBeVisible();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
});

it("pastes oversized local files as path chips in full access and keeps the limit error otherwise", async () => {
  const thread = threadWithHistory("oversized-local-paste", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  await insertText("extract this OLD please");
  await userEvent.keyboard(
    "{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}",
  );

  const archive = new File(["x"], "Fight Night Round 3 (USA).7z", {
    type: "application/x-7z-compressed",
  });
  Object.defineProperty(archive, "size", { value: 51 * 1024 * 1024 });
  const dispatchFilePaste = (files: File[]) => {
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        types: ["Files", "text/plain"],
        files,
        items: files.map((file) => ({
          kind: "file",
          type: file.type,
          getAsFile: () => file,
          webkitGetAsEntry: () => ({ isDirectory: false }),
        })),
        getData: (format: string) =>
          format === "text/plain" ? files.map((file) => file.name).join("\n") : "",
      },
    });
    editor.element().dispatchEvent(event);
  };

  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }

  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        text: "extract this [Fight Night Round 3 (USA).7z](/tmp/Fight%20Night%20Round%203%20%28USA%29.7z) please",
      }),
    ),
  );

  // Mixed ordinary-file + oversized local paste mid-prompt keeps both chips together at the caret.
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  await userEvent.click(editor);
  await insertText("check this please");
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}");
  const note = new File(["hello"], "note.txt", { type: "text/plain" });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([note, archive]);
    });
  }
  await vi.waitFor(() =>
    expect(readComposerDraftPrompt(threadRef)).toMatch(
      /^check this \[note\.txt\]\(t3-context:\/\/v1\/file\/[^)]+\) \[Fight Night Round 3 \(USA\)\.7z\]\(\/tmp\/Fight%20Night%20Round%203%20%28USA%29\.7z\) please$/,
    ),
  );
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
  });

  // On a WSL local backend, Windows paths convert before insertion.
  {
    const toLocalBackendPath = vi.fn(async (_backendId: string, windowsPath: string) =>
      windowsPath.replace(/^C:\\Users\\test\\/, "/mnt/c/Users/test/").replaceAll("\\", "/"),
    );
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [{ id: "primary", runningDistro: "Ubuntu" }],
      getPathForFile: (file: File) => `C:\\Users\\test\\${file.name}`,
      toLocalBackendPath,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
    expect(toLocalBackendPath).toHaveBeenCalledWith(
      "primary",
      "C:\\Users\\test\\Fight Night Round 3 (USA).7z",
    );
    await expect
      .element(
        page.getByRole("button", {
          name: "Preview /mnt/c/Users/test/Fight Night Round 3 (USA).7z",
        }),
      )
      .toBeVisible();
  }

  // Outside full access, the same local file still hits the attachment size limit error.
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
    useComposerDraftStore.getState().setRuntimeMode(threadRef, "approval-required");
  });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }
  await expect.element(page.getByText(/exceeds the .* attachment limit\./)).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .not.toBeInTheDocument();
});

it("opening the right panel keeps the chat on screen", async () => {
  const thread = threadWithHistory("thread-panel", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();

  act(() => useRightPanelStore.getState().open(scopeThreadRef(ENVIRONMENT_ID, thread.id), "diff"));

  // The chat once rendered forever here, and the app's error screen replaced both.
  await vi.waitFor(() =>
    expect(document.querySelector("[data-active-tab='true']")).toHaveTextContent("Diff"),
  );
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
});

it("leaves a deleted thread's link when the environment has no other threads", async () => {
  const deleted = { ...threadWithHistory("thread-deleted", 1), deleted: true as const };
  using _environment = installFakeEnvironment([deleted]);
  await page.viewport(1400, 900);
  const deletedPath = `/${ENVIRONMENT_ID}/${deleted.id}`;
  const leftDeletedThread = Promise.withResolvers<string>();
  await using _app = await openApp(deletedPath, ({ history }) => {
    const unsubscribe = history.subscribe(() => {
      if (history.location.pathname === deletedPath) return;
      unsubscribe();
      leftDeletedThread.resolve(history.location.pathname);
    });
  });

  expect(await leftDeletedThread.promise).toBe("/");
});

it("a delegated thread names its source by the environment's current name in both places", async () => {
  // The source was renamed after it delegated, and this client is connected to it.
  const delegated = {
    ...threadWithHistory("thread-delegated", 1),
    linkOrigin: { sessionId: "session-source", label: "T3 Code · old-name", access: "full-access" },
    delegatedFrom: {
      environmentId: ENVIRONMENT_ID,
      threadId: ThreadId.make("parent"),
      title: "Parent",
    },
  } as const;
  using _environment = installFakeEnvironment([delegated]);
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${delegated.id}`);

  await expect.element(page.getByText("Subagent of")).toBeVisible();
  await expect
    .element(page.getByText(/^From /), { timeout: 5_000 })
    .toHaveTextContent("From Render scenarios");
});

it.each([
  ["its file finishes uploading", true],
  ["the thread's earlier command is answered", false],
])("a sent message keeps its prompt in the saved draft until %s", async (_until, hasFile) => {
  const thread = threadWithHistory(hasFile ? "thread-56383" : "thread-behind-command", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "thread.visit",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // The upload never finishes, as on a slow link when the page reloads.
  using _send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  if (hasFile) {
    const input = document.querySelector<HTMLInputElement>(
      'form[data-chat-composer-form] input[type="file"]',
    );
    const files = new DataTransfer();
    files.items.add(new File(["step 1 took 9s\n"], "build.log", { type: "text/plain" }));
    input!.files = files.files;
    input!.dispatchEvent(new Event("change", { bubbles: true }));
    await expect.element(page.getByText("build.log").first()).toBeVisible();
    await userEvent.click(editor);
  }
  await insertText("Summarise the slowest steps");
  await userEvent.keyboard("{Enter}");
  // The composer is empty again; a reload must still bring back the unsent prompt.
  await vi.waitFor(() => expect(readComposerDraftPrompt(threadRef)).toBe(""));
  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  expect(readComposerDraftPrompt(threadRef)).toContain("Summarise the slowest steps");
});

it("recovers a saved voice recording from IndexedDB when reloaded mid-upload", async () => {
  const thread = threadWithHistory("thread-voice-reload", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const recording = new File([new Uint8Array(32_044)], "recording-1700000000000.wav", {
    type: "audio/wav",
  });
  saveVoiceRecording(recording);
  using _cleanup = { [Symbol.dispose]: () => forgetVoiceRecording(recording.name) };
  await vi.waitFor(async () =>
    expect(
      await readVoiceRecording({ name: recording.name, sizeBytes: recording.size }),
    ).not.toBeNull(),
  );

  useComposerDraftStore.getState().addFiles(threadRef, [
    {
      type: "file",
      id: "voice-reload-1",
      name: recording.name,
      mimeType: "audio/wav",
      sizeBytes: recording.size,
      file: recording,
    },
  ]);
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  const hydrated = useComposerDraftStore.getState().getComposerDraft(threadRef)?.files[0];
  expect(hydrated && composerFileNeedsReattach(hydrated)).toBe(true);

  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _uploads = acceptAttachmentUploads();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  await vi.waitFor(() => {
    const recovered = useComposerDraftStore.getState().getComposerDraft(threadRef)?.files[0];
    expect(recovered?.file).toBeInstanceOf(File);
    expect(recovered?.uploadedAttachmentId).toBe("upload-1");
  });
  await expect.element(page.getByText("Attach again")).not.toBeInTheDocument();
});

// regression: #57058 clicking the open thread's sidebar row again left focus on the row
it("clicking the open thread's sidebar row again keeps the composer ready to type", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("refocus-alpha", 1);
  const beta = threadWithHistory("refocus-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  await using app = await openApp(`/${ENVIRONMENT_ID}/${alpha.id}`);
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  await expect.element(betaRow).toBeVisible();

  await userEvent.click(betaRow);
  await vi.waitFor(() => expect(app.router.state.location.pathname).toContain(beta.id));
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
});

it("F2 right after clicking the open thread's sidebar row still starts its rename", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("rename-alpha", 1);
  const beta = threadWithHistory("rename-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${beta.id}`);
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
  const focusedKeys: string[] = [];
  const recordKey = (event: Event) => {
    if (event instanceof KeyboardEvent) focusedKeys.push(event.key);
  };
  editor.element().addEventListener("keydown", recordKey);
  await userEvent.keyboard("{F2}");
  editor.element().removeEventListener("keydown", recordKey);
  await vi.waitFor(() =>
    expect(document.querySelector(`[data-sidebar-row="${betaKey}"] input`)).toHaveFocus(),
  );
  // The focused surface (a terminal, when one has focus) must not also receive the F2.
  expect(focusedKeys).toEqual([]);
});

it("a confirmed sidebar rename shows the new title while the server is saving it", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("rename-pending", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "thread.metadata.update",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const threadKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  const row = await vi.waitFor(() => {
    const element = document.querySelector<HTMLElement>(
      `[role="button"][data-sidebar-row="${threadKey}"]`,
    );
    expect(element).not.toBeNull();
    return element!;
  });
  await userEvent.click(page.elementLocator(row));
  await userEvent.keyboard("{F2}");
  const input = await vi.waitFor(() => {
    const element = document.querySelector<HTMLInputElement>(
      `[data-sidebar-row="${threadKey}"] input`,
    );
    expect(element).toHaveFocus();
    return element!;
  });
  await userEvent.fill(page.elementLocator(input), "Deployment tasks");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("thread.metadata.update"),
  );

  await vi.waitFor(() =>
    expect(document.querySelector(`[data-sidebar-row="${threadKey}"] input`)).toBeNull(),
  );
  expect(document.querySelector(`[data-sidebar-row="${threadKey}"]`)?.textContent).toContain(
    "Deployment tasks",
  );
  expect(document.querySelector(`[data-sidebar-row="${threadKey}"]`)?.textContent).not.toContain(
    thread.title,
  );
});

it("/fork in an embedded side chat forks from its last completed response", async () => {
  await page.viewport(1400, 900);
  const parent = threadWithHistory("parent-fork", 1);
  const sideChat = { ...threadWithHistory("side-fork", 1), sideChatOf: parent.id };
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  const sideChatRef = scopeThreadRef(ENVIRONMENT_ID, sideChat.id);
  using _environment = installFakeEnvironment([parent, sideChat], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${parent.id}`);
  await expect.element(page.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();
  act(() => useRightPanelStore.getState().openThread(parentRef, sideChat.id));
  await expect.element(page.getByText(`Answer 0 for ${sideChat.id}.`)).toBeVisible();

  const sideEditor = page.getByTestId("side-thread-pane").getByTestId("composer-editor");
  await userEvent.click(sideEditor);
  await insertText("/fork");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(
      dispatchedCommands().find((command) => command.type === "thread.fork"),
      "side chat /fork dispatches thread.fork",
    ).toEqual(
      expect.objectContaining({
        sourceThreadId: sideChat.id,
        sourcePoint: { type: "run", runId: sideChat.runs[0]!.id },
      }),
    );
  });
  await expect
    .element(page.getByRole("textbox", { name: `Message ${sideChat.title} fork`, exact: true }))
    .toBeVisible();
  expect(readComposerDraftPrompt(sideChatRef)).toBe("");
});

it("a model picked for an existing thread reaches the server before any message is sent", async () => {
  const stored = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  const thread = { ...threadWithHistory("thread-model-pick", 1), modelSelection: stored };
  const aliasThread = {
    ...threadWithHistory("thread-model-alias", 1),
    modelSelection: { ...stored, model: "gpt-5-codex" },
  };
  using _environment = installFakeEnvironment([thread, aliasThread], { acceptCommands: true });
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText("Answer 0 for thread-model-pick.")).toBeVisible();

  const modelSets = () =>
    dispatchedCommands().filter((command) => command.type === "thread.model-selection.set");

  await page.getByRole("button", { name: "GPT-5.4", exact: true }).click();
  await page.getByRole("option", { name: /GPT-5\.5/ }).click();
  await vi.waitFor(() =>
    expect(modelSets()).toEqual([
      expect.objectContaining({
        threadId: thread.id,
        modelSelection: { instanceId: "codex", model: "gpt-5.5" },
      }),
    ]),
  );

  // A thread stored under an alias keeps its options when its canonical model is picked.
  await userEvent.keyboard("{Escape}");
  await app.router.navigate({ href: `/${ENVIRONMENT_ID}/${aliasThread.id}` });
  await expect.element(page.getByText("Answer 0 for thread-model-alias.")).toBeVisible();
  await page.getByRole("button", { name: "GPT-5.4", exact: true }).click();
  await page.getByRole("option", { name: /GPT-5\.4/ }).click();
  await vi.waitFor(() =>
    expect(modelSets().at(-1)).toEqual(
      expect.objectContaining({ threadId: aliasThread.id, modelSelection: stored }),
    ),
  );
});

const CLAUDE = ProviderInstanceId.make("claudeAgent");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");

/** A Claude thread whose 250k-token context went cold long ago, with its native thread kept for handoff. */
function coldClaudeThread(threadId = "thread-claude") {
  const thread = threadWithHistory(threadId, 3, {
    instanceId: CLAUDE,
    model: "claude-opus-4-6",
  });
  const at = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
  const providerThread: OrchestrationV2ProviderThread = {
    id: ProviderThreadId.make("provider-thread-claude"),
    driver: CLAUDE_DRIVER,
    providerInstanceId: CLAUDE,
    providerSessionId: null,
    appThreadId: thread.id,
    ownerNodeId: null,
    nativeThreadRef: { driver: CLAUDE_DRIVER, nativeId: "native-claude", strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 3,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    contextUsage: { usedTokens: 250_000, maxTokens: 1_000_000 },
    nativeMetadata: null,
    goal: null,
    createdAt: at,
    updatedAt: at,
  };
  return { ...thread, providerThreads: [providerThread] };
}

it("sends a Codex follow-up on a cold Claude thread without compacting first", async () => {
  const thread = coldClaudeThread();
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CLAUDE_PROVIDER, CODEX_PROVIDER],
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 2 for ${thread.id}.`)).toBeVisible();
  const compactAndSend = page.getByRole("button", { name: "Compact and send" });
  await expect.element(compactAndSend).toBeVisible();

  await page.getByRole("button", { name: "Claude Opus 4.6", exact: true }).click();
  // The picker lists only the active provider's models until you search.
  await userEvent.type(page.getByPlaceholder("Search models..."), "GPT-5.4");
  await page.getByRole("option", { name: "GPT-5.4", exact: false }).click();
  await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();
  await expect.element(compactAndSend).not.toBeInTheDocument();
  // Picking a model leaves the composer's settings menu open.
  await userEvent.keyboard("{Escape}");

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.type(editor, "keep going");
  await userEvent.keyboard("{Enter}");

  const messages = () =>
    dispatchedCommands().flatMap((command) =>
      command.type === "message.dispatch"
        ? [{ text: command.text, instanceId: command.modelSelection?.instanceId }]
        : [],
    );
  const sent = { text: "keep going", instanceId: CODEX_PROVIDER.instanceId };
  await vi.waitFor(() => expect(messages()).toContainEqual(sent));
  expect(messages()).toEqual([sent]);
});

async function openBootstrapThread(codex: Record<string, unknown>) {
  const thread = { ...threadWithHistory("thread-bootstrap", 0), title: "New thread" };
  await using stack = new AsyncDisposableStack();
  stack.use(
    installFakeEnvironment([thread], { providers: [codex, CLAUDE_PROVIDER], acceptCommands: true }),
  );
  stack.use(await openApp(`/${ENVIRONMENT_ID}/${thread.id}`));
  return stack.move();
}

// `t3` in a folder makes one empty thread there on Codex, whether or not Codex is installed.
it("the empty thread the server made on Codex uses the agent that is set up", async () => {
  await using _app = await openBootstrapThread({
    ...CODEX_PROVIDER,
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unknown" },
    message: "Codex CLI (`codex`) is not installed or not on PATH.",
    setup: { canAuthenticate: true, canInstall: true },
  });

  await expect.element(page.getByRole("button", { name: /Opus 4\.6/ })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "GPT-5.4", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText(/Codex is not set up/)).not.toBeInTheDocument();

  // The first message goes to the agent the composer shows.
  const editor = page.getByTestId("composer-editor");
  // The send needs the project, which arrives with the shell snapshot.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await userEvent.keyboard("hello{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        modelSelection: expect.objectContaining({ instanceId: CLAUDE_PROVIDER.instanceId }),
      }),
    ),
  );
});

it("keeps Codex while it is still being checked", async () => {
  // The first status before a check reads as not installed, but is not known yet.
  await using _app = await openBootstrapThread({
    ...CODEX_PROVIDER,
    installed: false,
    version: null,
    status: "warning",
    auth: { status: "unknown" },
  });

  await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();
});

it("folds large logs containing thread links in both focused and redirected pastes", async () => {
  const thread = threadWithHistory("paste-thread-link", 1);
  using _environment = installFakeEnvironment([thread]);
  using _uploads = acceptAttachmentUploads();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  const log = "retrying build job\n".repeat(2_000);
  const pasteLog = (target: Element, environment: string) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      "text/plain",
      `see https://app.t3.codes/threads/${environment}/${thread.id}\n${log}`,
    );
    target.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  };
  pasteLog(editor.element(), ENVIRONMENT_ID);
  await expect.element(editor.getByText("pasted-text.txt")).toBeVisible();
  (editor.element() as HTMLElement).blur();
  pasteLog(document.body, "unavailable");
  await expect.element(editor.getByText("pasted-text-2.txt")).toBeVisible();
  expect(editor.element().textContent).not.toContain("retrying build job");
});

// ChatView calls this once per render, so its calls count the screen's renders.
vi.mock(import("~/components/ChatView.logic"), async (original) => {
  const logic = await original();
  return { ...logic, deriveTimelineWorking: vi.fn(logic.deriveTimelineWorking) };
});

it("a tool call's start and finish reach the timeline without rendering the chat screen", async () => {
  const history = threadWithHistory("tools", 1);
  const run = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = { ...history, runs: [run] };
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();
  const command = (id: string, ordinal: number, status: "running" | "completed") =>
    pushThreadEvent({
      id: EventId.make(`event-${id}-${status}`),
      type: "turn-item.updated",
      threadId: thread.id,
      occurredAt: thread.items[0]!.updatedAt,
      payload: {
        ...thread.items[0]!,
        id: TurnItemId.make(id),
        ordinal,
        status,
        completedAt: status === "completed" ? thread.items[0]!.updatedAt : null,
        type: "command_execution",
        input: id === "warm-up" ? "pwd" : `ls ${id}`,
        output: "",
        exitCode: status === "completed" ? 0 : null,
      } as never,
    } as never);

  const delivered = () =>
    appAtomRegistry
      .get(
        environmentThreadDetails.quietVisibleTurnItemsAtom(
          scopeThreadRef(ENVIRONMENT_ID, thread.id),
        ),
      )
      .map((row) => [row.item.id, row.item.status]);
  // The first tool row releases what the open thread still holds; the count starts after it.
  command("warm-up", 2, "running");
  command("warm-up", 2, "completed");
  await vi.waitFor(() => expect(delivered()).toContainEqual(["warm-up", "completed"]));
  const renders = vi.mocked(deriveTimelineWorking);
  renders.mockClear();

  for (const [index, id] of ["first", "second"].entries()) {
    command(id, index + 3, "running");
    command(id, index + 3, "completed");
  }
  await vi.waitFor(() => expect(delivered()).toContainEqual(["second", "completed"]));
  await expect.element(page.getByText("Ran ls")).toBeVisible();
  expect(renders, "ChatView rendered for a tool status change").not.toHaveBeenCalled();
});

// regression: #65493
it("opening the sidebar sheet with its shortcut closes the composer model picker", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-65493", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(700, 800);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const trigger = document.querySelector<HTMLElement>("[data-chat-provider-model-picker]");
  if (!trigger) throw new Error("composer model picker trigger missing");
  await userEvent.click(trigger);
  const search = page.getByPlaceholder("Search models...");
  await expect.element(search).toBeVisible();

  await userEvent.keyboard("{ControlOrMeta>}b{/ControlOrMeta}");
  await vi.waitFor(() =>
    expect(document.querySelector('[data-mobile="true"][data-open]')).not.toBeNull(),
  );
  await expect.element(search).not.toBeInTheDocument();
});

const homeReviewer = {
  id: "reviewer",
  revision: 3,
  avatar: "🔎",
  name: "Reviewer",
  prompt: "Check the evidence.",
  skills: ["verification"],
  memory: "Shared rule",
};

async function botViewport(width = 1240, height = 820) {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return {
    [Symbol.asyncDispose]() {
      style.remove();
      return page.viewport(viewport.width, viewport.height);
    },
  };
}

function withBotModelOptions(provider: typeof CODEX_PROVIDER) {
  return {
    ...provider,
    models: provider.models.map((model) => ({
      ...model,
      capabilities: {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            type: "select",
            label: "Reasoning effort",
            currentValue: "low",
            options: [
              { id: "low", label: "Low", isDefault: true },
              { id: "high", label: "High" },
            ],
          },
          {
            id: "permission",
            role: "mode",
            type: "select",
            label: "Permission mode",
            options: [{ id: "full", label: "Full permissions" }],
          },
        ],
      },
    })),
  };
}

function installBotPickerEnvironment(name: string) {
  const bot = {
    ...homeReviewer,
    defaultModelSelection: { instanceId: "gone", model: "retired-model" },
  };
  return installFakeEnvironment([threadWithHistory(name, 1)], {
    providers: [withBotModelOptions(CODEX_PROVIDER), CLAUDE_PROVIDER],
    settings: { botProfiles: [bot] },
    botChats: true,
    configureHost: (_id, config) => ({ ...config, botModelDefaults: true }),
  });
}

it("bot defaults preserve the model and effort across template changes without exposing permission modes", async () => {
  await using _view = await botViewport();
  using _fake = installBotPickerEnvironment("bot-picker");
  const edits: ServerSettingsPatch[] = [];
  using _settings = answerRpc(
    WS_METHODS.serverUpdateSettings,
    ({ patch }: { patch: ServerSettingsPatch }) => {
      edits.push(patch);
      return Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, botProfiles: patch.botProfiles ?? [] });
    },
  );
  await using _app = await openApp(`/${ENVIRONMENT_ID}/bot-picker`);
  await page.getByRole("button", { name: "New bot", exact: true }).click();
  const group = page.getByRole("group", { name: "Default agent", exact: true });
  const trigger = group.getByRole("button", { name: "Default agent", exact: true });
  await expect.element(trigger).toHaveTextContent("Use thread defaults");
  await trigger.click();
  await userEvent.type(page.getByPlaceholder("Search models..."), "GPT-5.5");
  await userEvent.keyboard("{Enter}");
  await group.getByRole("button", { name: "Low", exact: true }).click();
  await expect.element(page.getByRole("menuitemradio", { name: /^High/ })).toBeVisible();
  await expect.element(page.getByText("Permission mode")).not.toBeInTheDocument();
  await page.getByRole("menuitemradio", { name: /^High/ }).click();
  await userEvent.keyboard("{Escape}");
  await expect.element(group.getByRole("button", { name: "High", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Independent reviewer" }).click();
  await page.getByRole("button", { name: "Create bot" }).click();
  await vi.waitFor(() => expect(edits).toHaveLength(1));
  expect(edits[0]?.botProfiles?.[1]?.defaultModelSelection).toEqual({
    instanceId: "codex",
    model: "gpt-5.5",
    options: [{ id: "reasoningEffort", value: "high" }],
  });
});

it("bot defaults retain a missing model until the user resets it from a phone", async () => {
  await using _view = await botViewport(390, 844);
  using _fake = installBotPickerEnvironment("bot-picker-reset");
  const edits: ServerSettingsPatch[] = [];
  using _settings = answerRpc(
    WS_METHODS.serverUpdateSettings,
    ({ patch }: { patch: ServerSettingsPatch }) => {
      edits.push(patch);
      return Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, botProfiles: patch.botProfiles ?? [] });
    },
  );
  await using _app = await openApp(`/${ENVIRONMENT_ID}/bot-picker-reset`);
  await page.getByRole("button", { name: "Toggle main sidebar", exact: true }).first().click();
  await page.getByRole("button", { name: "Edit Reviewer", exact: true }).click();
  const group = page.getByRole("group", { name: "Default agent", exact: true });
  await expect.element(group.getByText("retired-model (Unavailable)")).toBeVisible();
  await group.getByRole("button", { name: "Use thread defaults", exact: true }).click();
  await expect
    .element(group.getByRole("button", { name: "Default agent", exact: true }))
    .toHaveTextContent("Use thread defaults");
  await page.getByRole("button", { name: "Save changes" }).click();
  await vi.waitFor(() => expect(edits).toHaveLength(1));
  expect(edits[0]?.botProfiles?.[0]?.defaultModelSelection).toBeNull();
});

it("bot growth edits keep other habits, take effect on save and can be cancelled on a phone", async () => {
  await using _view = await botViewport(390, 844);
  const first = { date: "2026-12-20", text: "Lead with the decision." };
  const second = { date: "2026-12-23", text: "Flag weak evidence." };
  const reviewer = { ...homeReviewer, growth: { enabled: true, traits: [first, second] } };
  using _fake = installFakeEnvironment([threadWithHistory("bot-growth", 1)], {
    settings: { botProfiles: [reviewer] },
    botChats: true,
    configureHost: (_id, config) => ({ ...config, botGrowth: true }),
  });
  const edits: ServerSettingsPatch[] = [];
  using _settings = answerRpc(
    WS_METHODS.serverUpdateSettings,
    ({ patch }: { patch: ServerSettingsPatch }) => {
      edits.push(patch);
      return Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, botProfiles: patch.botProfiles ?? [] });
    },
  );
  await using _app = await openApp(`/${ENVIRONMENT_ID}/bot-growth`);
  await page.getByRole("button", { name: "Toggle main sidebar", exact: true }).first().click();
  const edit = page.getByRole("button", { name: "Edit Reviewer", exact: true });
  const toggle = page.getByRole("switch", { name: "Personality growth" });
  const remove = page.getByRole("button", { name: `Remove habit ${first.text}` });
  await edit.click();
  await expect.element(toggle).toHaveAttribute("aria-checked", "true");
  await expect.element(page.getByText(first.date)).toBeVisible();
  await expect.element(page.getByText(first.text)).toBeVisible();
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");
  await remove.click();
  await expect.element(page.getByText(first.text)).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await edit.click();
  await expect.element(toggle).toHaveAttribute("aria-checked", "true");
  await remove.click();
  await toggle.click();
  await expect.element(page.getByText(second.text)).toBeVisible();
  expect(edits).toHaveLength(0);
  await page.getByRole("button", { name: "Save changes" }).click();
  await vi.waitFor(() => expect(edits).toHaveLength(1));
  expect(edits[0]?.botProfiles?.[0]).toMatchObject({
    growth: { enabled: false, traits: [second] },
    memory: homeReviewer.memory,
  });
});

it("bot choices are explicit, scoped to one send and don't copy the profile into chat", async () => {
  await using _viewport = await botViewport();
  const writer = { ...homeReviewer, id: "writer", name: "Writer" };
  const thread = {
    ...threadWithHistory("bot-mention", 1),
    bot: { id: writer.id, kind: "chat" as const },
  };
  const save = vi.fn(({ patch }: { patch: ServerSettingsPatch }) =>
    Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, botProfiles: patch.botProfiles ?? [] }),
  );
  using _settings = answerRpc(WS_METHODS.serverUpdateSettings, save);
  const reviewer = { ...homeReviewer, id: "review-id" };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    botChats: true,
    settings: { botProfiles: [writer, reviewer] },
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await page.getByRole("button", { name: "New bot" }).click();
  await expect.element(page.getByRole("group", { name: "Default agent" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Avatar", exact: true }).click();
  await expect.element(page.getByRole("button", { name: "Upload photo" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "🎨", exact: true }).click();
  await page.getByRole("button", { name: "Independent reviewer" }).click();
  await page.getByText("Skills and memory", { exact: true }).click();
  await expect
    .element(page.getByRole("switch", { name: "Personality growth" }))
    .not.toBeInTheDocument();
  await page.getByLabelText("Skills", { exact: true }).fill("verification, data-analysis");
  await page
    .getByLabelText("Bot memory", { exact: true })
    .fill("Verify both models used the same tuning budget.");
  await page.getByLabelText("Name", { exact: true }).click();
  await expect
    .element(page.getByLabelText("Name", { exact: true }))
    .toHaveValue("Independent reviewer");
  await page.getByRole("button", { name: "Create bot" }).click();
  await vi.waitFor(() =>
    expect(save.mock.calls[0]?.[0].patch).toMatchObject({
      botProfiles: [
        writer,
        reviewer,
        {
          name: "Independent reviewer",
          avatar: "🎨",
          skills: ["verification", "data-analysis"],
          memory: "Verify both models used the same tuning budget.",
        },
      ],
      botProfilesBase: [
        { botId: writer.id, botRevision: writer.revision },
        { botId: reviewer.id, botRevision: reviewer.revision },
      ],
    }),
  );
  await page.getByRole("button", { name: "Ask Reviewer", exact: true }).click();
  const remove = page.getByRole("button", { name: "Remove bot from this message" });
  await remove.click();
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("@Review");
  await page.getByRole("option", { name: /Reviewer/ }).click();
  await expect.element(remove).toBeVisible();
  await userEvent.keyboard("Review this");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        threadId: thread.id,
        text: "Review this",
        context: expect.objectContaining({ botId: reviewer.id, botRevision: reviewer.revision }),
      }),
    ),
  );
  expect(JSON.stringify(dispatchedCommands())).not.toContain(reviewer.memory);
  await expect.element(remove).not.toBeInTheDocument();
  await userEvent.click(editor);
  await userEvent.keyboard("Ordinary follow-up{Enter}");
  await vi.waitFor(() => {
    const followUp = dispatchedCommands().find(
      (command) => command.type === "message.dispatch" && command.text === "Ordinary follow-up",
    );
    expect(followUp).toMatchObject({ threadId: thread.id });
    expect(followUp).not.toHaveProperty("context.botId");
  });
});

it("bot home opens the existing chat and navigates its items without mixing bots", async () => {
  await using _viewport = await botViewport(1340, 850);
  const home = {
    ...threadWithHistory("bot-home", 1),
    title: "Research review",
    bot: { id: homeReviewer.id, kind: "home" as const },
  };
  const chat = {
    ...threadWithHistory("project-chat", 1),
    title: "Compare experiments",
    bot: { id: homeReviewer.id, kind: "chat" as const },
  };
  const task = { id: homeReviewer.id, kind: "task" as const };
  using _environment = installFakeEnvironment(
    [
      home,
      chat,
      {
        ...threadWithHistory("plan", 1),
        title: "Check the evaluation plan",
        bot: task,
        hasActionableProposedPlan: true,
      },
      {
        ...threadWithHistory("blocked", 1),
        title: "Reproduce baseline",
        bot: task,
        status: "failed",
      },
      {
        ...threadWithHistory("running", 1),
        title: "Review references",
        bot: task,
        status: "running",
      },
      {
        ...threadWithHistory("other", 1),
        title: "Other bot's work",
        bot: { id: "another", kind: "task" },
      },
    ],
    {
      botChats: true,
      acceptCommands: true,
      settings: { botProfiles: [homeReviewer, { ...homeReviewer, id: "new-bot", name: "Writer" }] },
    },
  );
  await using app = await openApp(`/${ENVIRONMENT_ID}/${chat.id}`);
  const homeButton = page.getByRole("button", { name: "Open Reviewer’s home chat" });
  const writer = page.getByRole("button", { name: "Writer", exact: true });
  await writer.click();
  await expect.element(writer).toHaveAttribute("aria-expanded", "true");
  await expect
    .element(page.getByRole("group", { name: "Chats with Writer" }))
    .toHaveTextContent("No threads yet");
  await expect
    .element(page.getByRole("button", { name: "Open Writer’s home chat" }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByLabelText("Start a chat with Writer", { exact: true }))
    .toBeEnabled();
  await homeButton.click();
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${home.id}`),
  );
  await expect.element(page.getByText("Home chat", { exact: true }).last()).toBeVisible();
  const items = page.getByRole("complementary", { name: "Items" });
  for (const label of [
    "Needs you",
    "Blocked",
    "In progress",
    "Recent",
    "Check the evaluation plan",
    "Reproduce baseline",
    "Review references",
  ]) {
    await expect.element(items.getByText(label, { exact: true })).toBeVisible();
  }
  await expect.element(items.getByText("Other bot's work")).not.toBeInTheDocument();
  await expect.element(items.getByText(home.title)).not.toBeInTheDocument();
  await items.getByText(chat.title).click();
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${chat.id}`),
  );
  await page.viewport(810, 820);
  await expect.element(items).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Items", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Items" });
  await expect.element(sheet.getByText("Check the evaluation plan")).toBeVisible();
  await sheet.getByText("Check the evaluation plan").click();
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/plan`),
  );
  await expect.element(sheet).not.toBeInTheDocument();
});

it("bot home links directly to a completed mention and folds older activity on a phone", async () => {
  const completedAt = "2026-03-17T19:15:00.000Z";
  vi.setSystemTime(completedAt);
  await using _viewport = await botViewport(390, 844);
  const home = {
    ...threadWithHistory("reviewer-home", 1),
    bot: { id: homeReviewer.id, kind: "home" as const },
  };
  const task = {
    ...threadWithHistory("settled-mention", 1),
    bot: { id: homeReviewer.id, kind: "task" as const },
  };
  const chat = {
    ...threadWithHistory("reviewer-chat", 1),
    bot: { id: homeReviewer.id, kind: "chat" as const },
  };
  using _environment = installFakeEnvironment([home, { ...task, status: "running" }, chat], {
    botChats: true,
    settings: { botProfiles: [homeReviewer] },
  });
  const recent = {
    projectId: PROJECT_ID,
    kind: "task",
    threadId: task.id,
    title: "Review homepage",
    question: "Check the navigation",
    answer: "Navigation approved",
    updatedAt: completedAt,
    status: "completed",
  };
  const earlier = {
    ...recent,
    threadId: chat.id,
    kind: "chat",
    title: "Earlier chat",
    answer: "Previously",
  };
  let completed = false;
  const search = vi.fn(() =>
    Effect.succeed({
      matches: [],
      botRecent: completed ? [recent, earlier] : [earlier],
    }),
  );
  using _search = answerRpc(ORCHESTRATION_V2_WS_METHODS.searchThreads, search);
  await using app = await openApp(`/${ENVIRONMENT_ID}/${home.id}`);
  const activity = page.getByRole("group", { name: "Activity", exact: true });
  await expect.element(activity.getByText("Earlier chat")).toBeVisible();
  completed = true;
  replaceFakeThreads([home, { ...task, olderSettled: true }, chat]);
  await expect.element(activity.getByText(recent.answer)).toBeVisible();
  expect(search).toHaveBeenCalledWith(
    expect.objectContaining({ query: "bot:recent", botHomeThreadId: home.id }),
    ENVIRONMENT_ID,
  );
  await expect.element(activity.getByText("Earlier chat")).not.toBeInTheDocument();
  await activity.getByRole("button", { name: /Activity/ }).click();
  await expect.element(activity.getByText("Earlier chat")).toBeVisible();
  await activity.getByText(recent.title).click();
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${task.id}`),
  );
  await expect.element(activity).not.toBeInTheDocument();
  await expect.element(page.getByText("settled-mention: question 0").first()).toBeVisible();
});

it("bot home resumes unsent text and a separate chat launches with its own identity", async () => {
  await using _viewport = await botViewport();
  // A fresh project avoids sharing another test's deliberately unanswered t3.json read.
  const projectId = ProjectId.make("project-experiments");
  const scratchProjectId = ProjectId.make("bot-project-scratch");
  using _scratchRpc = answerRpc(WS_METHODS.projectsEnsureScratch, () =>
    Effect.succeed({ projectId: scratchProjectId }),
  );
  using _environment = installFakeEnvironment([], {
    extraProjects: [
      { id: scratchProjectId, title: "bot-scratch" },
      { id: projectId, title: "experiments" },
    ],
    scratchWorkspaceRoot: "/workspace/bot-scratch",
    botChats: true,
    acceptCommands: true,
    configureHost: (_, config) => ({ ...config, botModelDefaults: true }),
    providers: [CODEX_PROVIDER, withBotModelOptions(CLAUDE_PROVIDER)],
    settings: {
      botProfiles: [
        {
          ...homeReviewer,
          defaultModelSelection: {
            instanceId: CLAUDE,
            model: "claude-opus-4-6",
            options: [{ id: "reasoningEffort", value: "high" }],
          },
        },
      ],
    },
  });
  using launch = holdRpc<OrchestrationV2ThreadLaunchInput>(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    Effect.interrupt,
  );
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  using _files = answerRpc(WS_METHODS.projectsReadFile, () =>
    Effect.succeed({
      relativePath: "t3.json",
      contents: "",
      byteLength: 0,
      truncated: false,
      exists: false,
    }),
  );
  const draftId = DraftId.make("draft-ordinary-work");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, projectId), draftId, {
      threadId: ThreadId.make("thread-ordinary-work"),
    });
  await using app = await openApp(`/draft/${draftId}`);
  const reviewer = page.getByRole("button", { name: "Reviewer", exact: true });
  await reviewer.click();
  expect(app.router.state.location.pathname).toBe(`/draft/${draftId}`);
  const home = page.getByRole("button", { name: "Open Reviewer’s home chat" });
  await home.click();
  await expect.element(page.getByText("Home chat", { exact: true }).last()).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /Claude Opus 4\.6, .*High/i }))
    .toBeVisible();
  const homePath = app.router.state.location.pathname;
  expect(homePath).not.toBe(`/draft/${draftId}`);
  const homeId = DraftId.make(homePath.slice("/draft/".length));
  expect(useComposerDraftStore.getState().getDraftSession(homeId)).toMatchObject({
    projectId: scratchProjectId,
    botChat: { kind: "home", id: homeReviewer.id, environmentId: ENVIRONMENT_ID },
  });
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText("Keep this in Home");
  const newChat = page.getByLabelText("Start a chat with Reviewer", { exact: true });
  await page.getByLabelText("Choose a working folder for a new chat").click();
  const noProject = page.getByRole("option", { name: "No project", exact: true });
  const workspace = page.getByLabelText("Change working folder for this chat");
  await noProject.click();
  await expect.element(workspace).toHaveTextContent("No project");
  await expect.element(page.getByText("Chat", { exact: true }).first()).toBeVisible();
  expect(app.router.state.location.pathname).not.toBe(homePath);
  await expect.element(editor).not.toHaveTextContent("Keep this in Home");
  await workspace.click();
  await page.getByRole("option", { name: /experiments/ }).click();
  await expect.element(page.getByText("/workspace/experiments", { exact: true })).toBeVisible();
  await home.click();
  await vi.waitFor(() => expect(app.router.state.location.pathname).toBe(homePath));
  await expect.element(editor).toHaveTextContent("Keep this in Home");
  await app.router.navigate({ to: "/draft/$draftId", params: { draftId } });
  await newChat.click();
  await page.getByRole("option", { name: /experiments/ }).click();
  await expect.element(page.getByText("Chat", { exact: true }).first()).toBeVisible();

  await userEvent.click(editor);
  await insertText("Review this in isolation");
  await workspace.click();
  await noProject.click();
  await expect.element(workspace).toHaveTextContent("No project");
  await expect.element(editor).toHaveTextContent("Review this in isolation");
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
  expect(launch.calls[0]?.projectId).toBe(scratchProjectId);
  expect(launch.calls[0]?.workspaceStrategy).toMatchObject({ type: "root" });
  expect(launch.calls[0]?.modelSelection).toMatchObject({
    instanceId: CLAUDE,
    model: "claude-opus-4-6",
    options: [{ id: "reasoningEffort", value: "high" }],
  });
  expect(launch.calls[0]?.initialMessage).toMatchObject({
    text: "Review this in isolation",
    context: { botId: homeReviewer.id, botRevision: homeReviewer.revision, botChat: "chat" },
  });
  expect(JSON.stringify(launch.calls)).not.toContain(homeReviewer.memory);
  expect(useComposerDraftStore.getState().getDraftSession(draftId)?.botChat).toBeUndefined();
  launch.release();
});

it("bot chat registers an existing host folder without changing the role", async () => {
  await using _viewport = await botViewport();
  const thread = threadWithHistory("bot-folder-add", 1);
  const createProject = vi.fn(createFakeProject);
  using _add = answerRpc(WS_METHODS.projectsMutate, createProject);
  const save = vi.fn(({ patch }: { patch: ServerSettingsPatch }) =>
    Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, botProfiles: patch.botProfiles ?? [] }),
  );
  using _settings = answerRpc(WS_METHODS.serverUpdateSettings, save);
  using _browse = answerRpc(
    WS_METHODS.filesystemBrowse,
    ({ partialPath }: { partialPath: string }) =>
      Effect.succeed({
        parentPath: partialPath,
        entries:
          partialPath === "/workspace/"
            ? [{ name: "datasets", fullPath: "/workspace/datasets" }]
            : [],
      }),
  );
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    botChats: true,
    settings: { botProfiles: [homeReviewer] },
  });
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await page.getByLabelText("Start a chat with Reviewer", { exact: true }).click();
  await page.getByRole("button", { name: "Add folder", exact: true }).click();
  const browser = page.getByRole("dialog", { name: "Add folder" });
  await browser.getByLabelText("Folder path").fill("/workspace/");
  await browser.getByRole("button", { name: "datasets", exact: true }).click();
  await browser.getByRole("button", { name: "Add folder", exact: true }).click();
  await expect.element(browser).not.toBeInTheDocument();
  expect(createProject).toHaveBeenCalledTimes(1);
  const registration = createProject.mock.calls[0]![0];
  expect(registration).toMatchObject({
    type: "project.create",
    workspaceRoot: "/workspace/datasets",
    createWorkspaceRootIfMissing: false,
  });
  await expect.element(page.getByText("/workspace/datasets", { exact: true })).toBeVisible();
  const draftId = DraftId.make(app.router.state.location.pathname.slice("/draft/".length));
  expect(useComposerDraftStore.getState().getDraftSession(draftId)).toMatchObject({
    projectId: registration.projectId,
    botChat: { id: homeReviewer.id, kind: "chat", environmentId: ENVIRONMENT_ID },
  });
  expect(save).not.toHaveBeenCalled();
});

it("bot chats with the same name keep their own project when switching threads or starting a draft", async () => {
  await using _viewport = await botViewport();
  const defaultModelSelection = { instanceId: CLAUDE, model: "claude-opus-4-6" };
  const designer = { ...homeReviewer, id: "designer", name: "Designer", defaultModelSelection };
  const clip = { id: ProjectId.make("clip"), title: "Clip" };
  const lab = { id: ProjectId.make("audio-lab"), title: "Audio Lab" };
  const chat = (projectId: ProjectId) => ({
    ...threadWithHistory(`chat-${projectId}`, 1),
    projectId,
    title: "Home layout",
    status: "running" as const,
    bot: { id: designer.id, kind: "chat" as const },
  });
  const clipChat = chat(clip.id);
  const labChat = chat(lab.id);
  using _environment = installFakeEnvironment([clipChat, labChat], {
    acceptCommands: true,
    botChats: true,
    extraProjects: [clip, lab, { id: ProjectId.make("scratch-temp"), title: "scratch-temp" }],
    scratchWorkspaceRoot: "/workspace/scratch-temp",
    providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
    configureHost: (_, config) => ({ ...config, botModelDefaults: true }),
    settings: {
      botProfiles: [designer],
      defaultModelSelection: { instanceId: CODEX_PROVIDER.instanceId, model: "gpt-5.5" },
    },
  });
  using launch = holdRpc<OrchestrationV2ThreadLaunchInput>(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    Effect.interrupt,
  );
  using _workspace = mockBotWorkspace();
  const threadPath = `/${ENVIRONMENT_ID}/${clipChat.id}`;
  await using app = await openApp(threadPath);
  await expect.element(page.getByText(`Answer 0 for ${clipChat.id}.`)).toBeVisible();
  // Editing the Bot's preferred agent never retargets a conversation already in progress.
  await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();
  const chats = page.getByRole("group", { name: "Chats with Designer" });
  const designerRow = page.getByRole("button", { name: "Designer", exact: true });
  await designerRow.click();
  await expect.element(designerRow).toHaveAttribute("aria-expanded", "false");
  await expect.element(chats).not.toBeInTheDocument();
  await designerRow.click();
  await expect.element(designerRow).toHaveAttribute("aria-expanded", "true");
  expect(app.router.state.location.pathname).toBe(threadPath);
  await chats.getByRole("button", { name: /Audio Lab/ }).click();
  await expect.element(page.getByText(`Answer 0 for ${labChat.id}.`)).toBeVisible();
  await chats.getByRole("button", { name: /Clip/ }).click();
  await expect.element(page.getByText(`Answer 0 for ${clipChat.id}.`)).toBeVisible();
  await designerRow.click();
  await expect.element(chats).not.toBeInTheDocument();
  await page.getByLabelText("Start a chat with Designer", { exact: true }).click();
  await expect.element(chats).not.toBeInTheDocument();
  await expect.element(page.getByRole("option", { name: /Audio Lab/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /scratch-temp/ })).not.toBeInTheDocument();
  expect(app.router.state.location.pathname).toBe(threadPath);
  await page.getByRole("option", { name: /Clip/ }).click();
  await expect.element(page.getByText("/workspace/Clip", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Claude Opus 4.6", exact: true }))
    .toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  expect(editor.element().textContent?.trim()).toBe("");
  await expect.element(page.getByRole("complementary", { name: "Items" })).not.toBeInTheDocument();
  expect(launch.calls).toHaveLength(0);
  await userEvent.click(editor);
  await insertText("Review this layout");
  await page.getByLabelText("Change working folder for this chat").click();
  await page.getByRole("option", { name: /Audio Lab/ }).click();
  await expect.element(page.getByText("/workspace/Audio Lab", { exact: true })).toBeVisible();
  await expect.element(editor).toHaveTextContent("Review this layout");
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
  expect(launch.calls[0]).toMatchObject({
    projectId: lab.id,
    modelSelection: defaultModelSelection,
    initialMessage: {
      text: "Review this layout",
      context: { botId: designer.id, botChat: "chat" },
    },
  });
  launch.release();
});

it("bot drafts block an unavailable agent until explicitly changed, and the override survives a folder change", async () => {
  await using _viewport = await botViewport();
  const thread = threadWithHistory("agent-override", 1);
  const clip = { id: ProjectId.make("agent-clip"), title: "Clip" };
  const lab = { id: ProjectId.make("agent-lab"), title: "Lab" };
  const reviewer = {
    ...homeReviewer,
    defaultModelSelection: { instanceId: "deleted-instance", model: "deleted-model" },
  };
  using _environment = installFakeEnvironment([thread], {
    botChats: true,
    acceptCommands: true,
    extraProjects: [clip, lab],
    providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
    configureHost: (_, config) => ({ ...config, botModelDefaults: true }),
    settings: {
      botProfiles: [reviewer],
      fallbackModelSelection: { instanceId: CODEX_PROVIDER.instanceId, model: "gpt-5.4" },
    },
  });
  using _workspace = mockBotWorkspace();
  using launch = holdRpc<OrchestrationV2ThreadLaunchInput>(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    Effect.interrupt,
  );
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await page.getByLabelText("Start a chat with Reviewer", { exact: true }).click();
  await page.getByRole("option", { name: /Clip/ }).click();
  const warning = page.getByText(
    "This bot’s model is unavailable. Choose another model to continue.",
    { exact: true },
  );
  await expect.element(warning).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText("Keep my draft");
  await userEvent.keyboard("{Enter}");
  await expect.element(editor).toHaveTextContent("Keep my draft");
  expect(launch.calls).toHaveLength(0);
  await userEvent.click(document.querySelector<HTMLElement>("[data-chat-provider-model-picker]")!);
  await userEvent.type(page.getByPlaceholder("Search models..."), "Claude Opus 4.6");
  await page.getByRole("option", { name: /Claude Opus 4.6/ }).click();
  await userEvent.keyboard("{Escape}");
  await expect.element(warning).not.toBeInTheDocument();
  await page.getByLabelText("Change working folder for this chat").click();
  await page.getByRole("option", { name: /Lab/ }).click();
  await expect.element(page.getByText("/workspace/Lab", { exact: true })).toBeVisible();
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
  expect(launch.calls[0]).toMatchObject({
    projectId: lab.id,
    modelSelection: { instanceId: CLAUDE, model: "claude-opus-4-6" },
    initialMessage: { text: "Keep my draft", context: { botId: reviewer.id } },
  });
  launch.release();
});

it("bot creation on an empty remote host keeps the local conversation open", async () => {
  await using _viewport = await botViewport();
  const other = EnvironmentId.make("environment-render-other");
  const thread = threadWithHistory("ordinary", 1);
  using _environment = installFakeEnvironment([thread], {
    settings: { botProfiles: null },
    configureHost: (id, config) =>
      id === other
        ? {
            ...config,
            botChats: true,
            botAvatarImages: true,
            botModelDefaults: true,
            botGrowth: true,
            providers: config.providers.map((provider) => ({
              ...provider,
              models: provider.models.map((model) => ({
                ...model,
                slug: "remote-" + model.slug,
                name: "Remote " + model.name,
              })),
            })),
            settings: { ...config.settings, botProfiles: [] },
          }
        : config,
  });
  const edits: Array<{ host: EnvironmentId; patch: ServerSettingsPatch }> = [];
  using _settings = answerRpc(
    WS_METHODS.serverUpdateSettings,
    ({ patch }: { patch: ServerSettingsPatch }, host) => {
      edits.push({ host, patch });
      return Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, botProfiles: patch.botProfiles ?? [] });
    },
  );
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(async () => {
    await runAtomCommand(appAtomRegistry, environmentCatalog.remove, other);
  });
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText("Unsent local prompt");
  await connectOtherMachine(other);
  const remote = page.getByRole("group", { name: "other.test", exact: true });
  // The stock local host must not offer to save a profile it cannot use.
  await expect.element(remote.getByRole("button", { name: "New bot" })).toBeVisible();
  expect(page.getByRole("button", { name: "New bot" }).elements()).toHaveLength(1);
  await remote.getByRole("button", { name: "New bot" }).click();
  await expect.element(page.getByRole("dialog").getByText(/other\.test/)).toBeVisible();
  const avatar = page.getByRole("button", { name: "Avatar", exact: true });
  await avatar.click();
  await expect.element(page.getByRole("button", { name: "Upload photo" })).toBeVisible();
  const input = document.querySelector<HTMLInputElement>(
    'input[type="file"][accept*="image/jpeg"]',
  )!;
  await userEvent.upload(input, new File(["invalid"], "broken.png", { type: "image/png" }));
  await expect.element(page.getByText(/Choose a JPG, PNG/)).toBeVisible();
  const canvas = document.createElement("canvas");
  canvas.width = 480;
  canvas.height = 240;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "red";
  context.fillRect(120, 0, 240, 240);
  const png = await new Promise<Blob>((resolve) =>
    canvas.toBlob((blob) => resolve(blob!), "image/png"),
  );
  await userEvent.upload(input, new File([png], "portrait.png", { type: "image/png" }));
  await vi.waitFor(() => expect(avatar.element().querySelector("img")?.naturalWidth).toBe(96));
  const preview = avatar.element().querySelector("img")!;
  expect(preview.src).toMatch(/^data:image\/jpeg;base64,/);
  expect(preview.src.length).toBeLessThanOrEqual(8192);
  context.drawImage(preview, 0, 0);
  expect(context.getImageData(1, 1, 1, 1).data[0]).toBeGreaterThan(240);
  preview.dispatchEvent(new Event("error"));
  await expect.element(avatar).toHaveTextContent("🤖");
  await page.getByRole("button", { name: "Default agent", exact: true }).click();
  await userEvent.type(page.getByPlaceholder("Search models..."), "Remote GPT-5.5");
  await userEvent.keyboard("{Enter}");
  await page.getByText("Skills and memory", { exact: true }).click();
  const growth = page.getByRole("switch", { name: "Personality growth" });
  await expect.element(growth).toHaveAttribute("aria-checked", "false");
  await growth.click();
  await page.getByLabelText("Name", { exact: true }).fill("Designer");
  await page.getByRole("button", { name: "Create bot" }).click();
  await vi.waitFor(() => expect(edits).toHaveLength(1));
  expect(edits[0]).toMatchObject({
    host: other,
    patch: {
      botProfiles: [
        {
          name: "Designer",
          avatarImage: preview.src,
          growth: { enabled: true, traits: [] },
          defaultModelSelection: { instanceId: CODEX_PROVIDER.instanceId, model: "remote-gpt-5.5" },
        },
      ],
    },
  });
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("Unsent local prompt");
  expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${thread.id}`);
});

it("bot edits and new chats stay on their host even with identical projects and roles on another machine", async () => {
  await using _viewport = await botViewport();
  const other = EnvironmentId.make("environment-render-other");
  const thread = threadWithHistory("ordinary", 1);
  const scratch = { id: ProjectId.make("remote-scratch"), title: "remote-scratch" };
  const openedOn: EnvironmentId[] = [];
  using _scratchRpc = answerRpc(WS_METHODS.projectsEnsureScratch, (_, host) => {
    openedOn.push(host);
    return Effect.succeed({ projectId: scratch.id });
  });
  using _environment = installFakeEnvironment([thread], {
    botChats: true,
    extraProjects: [scratch],
    scratchWorkspaceRoot: "/workspace/remote-scratch",
    settings: { botProfiles: [homeReviewer] },
  });
  using _workspace = mockBotWorkspace();
  const edits: EnvironmentId[] = [];
  using _settings = answerRpc(
    WS_METHODS.serverUpdateSettings,
    ({ patch }: { patch: ServerSettingsPatch }, host) => {
      edits.push(host);
      return Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, botProfiles: patch.botProfiles ?? [] });
    },
  );
  const launchedOn: EnvironmentId[] = [];
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, (_input, host) => {
    launchedOn.push(host);
    return Effect.never;
  });
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(async () => {
    await runAtomCommand(appAtomRegistry, environmentCatalog.remove, other);
  });
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await connectOtherMachine(other);
  const remote = page.getByRole("group", { name: "other.test", exact: true });
  const edit = remote.getByRole("button", { name: "Edit Reviewer" });
  await expect.element(edit).toBeInTheDocument();
  await expect
    .element(remote.getByRole("button", { name: "Ask Reviewer" }))
    .not.toBeInTheDocument();
  await edit.click();
  await page.getByLabelText("Name", { exact: true }).fill("Review lead");
  await page.getByRole("button", { name: "Save changes" }).click();
  await vi.waitFor(() => expect(edits).toEqual([other]));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${thread.id}`);
  await remote.getByLabelText(/Start a chat with/).click();
  await page.getByRole("option", { name: "No project", exact: true }).click();
  const workspace = page.getByLabelText("Change working folder for this chat");
  await expect.element(workspace).toHaveTextContent("No project");
  expect(openedOn).toEqual([other]);
  await workspace.click();
  await page.getByRole("option", { name: /render/ }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText("/workspace/render", { exact: true })).toBeVisible();
  await userEvent.click(editor);
  await insertText("Check this project");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launchedOn).toEqual([other]));
});

function mockBotWorkspace() {
  const stack = new DisposableStack();
  stack.use(
    answerRpc(WS_METHODS.vcsListRefs, () =>
      Effect.succeed({
        refs: [],
        isRepo: true,
        hasPrimaryRemote: false,
        nextCursor: null,
        totalCount: 0,
      }),
    ),
  );
  stack.use(answerRpc(WS_METHODS.workspaceLayoutCommands, () => Effect.succeed({ commands: [] })));
  stack.use(
    answerRpc(WS_METHODS.projectsReadFile, () =>
      Effect.succeed({
        relativePath: "t3.json",
        contents: "",
        byteLength: 0,
        truncated: false,
        exists: false,
      }),
    ),
  );
  return stack;
}
