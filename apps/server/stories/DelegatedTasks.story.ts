import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const remoteChild = {
  environmentId: EnvironmentId.make("box"),
  threadId: Thread.ref("remote"),
  label: "Box",
};

describe("Spec: Delegated Completion Delivery", () => {
  const story = Story.make({ name: "delegated-completion" });

  const referenceStory = Story.make({
    name: "delegated-references",
    providers: { codex: { prefersMessageReferences: true } },
  });

  const bot = {
    id: "review",
    name: "Reviewer",
    avatar: "",
    revision: 2,
    prompt: "LOOK_FOR_COUNTEREXAMPLES",
    memory: "Check the budget.",
    skills: ["audit", "disabled-skill"],
  };
  const withBot = Story.make({
    name: "bot-delegation",
    settings: { botProfiles: [bot], disabledSkills: ["disabled-skill"] },
  });
  const context = { version: 1, records: [], botId: bot.id, botRevision: bot.revision } as const;

  const startChat = (name: string, botChat: "home" | "chat" = "home", botRevision = bot.revision) =>
    Thread.create(Thread.ref(name), {
      initialMessage: {
        messageId: MessageId.make(`open-${name}`),
        text: "Begin the review.",
        context: { ...context, botChat, botRevision },
        attachments: [],
      },
    });

  it.effect(
    "keeps a Bot Home on its own thread through follow-ups, queued steers and forks",
    () => {
      const home = Thread.ref("review-home");
      const fork = Thread.ref("review-fork");
      return withBot(
        Story.when(startChat("review-home")),
        Story.turnStarts(
          home,
          /LOOK_FOR_COUNTEREXAMPLES[\s\S]*audit[\s\S]*Check the budget[\s\S]*Begin the review/,
        ),
        Story.shell(home, (shell) => assert.deepEqual(shell.bot, { id: bot.id, kind: "home" })),
        Story.when(Thread.steer(home, "Review part two.")),
        Story.runs(home, ["running", "queued"]),
        Story.emit(Provider.turnCompleted(home)),
        Story.turnStarts(
          home,
          /^(?![\s\S]*disabled-skill)[\s\S]*LOOK_FOR_COUNTEREXAMPLES[\s\S]*Review part two/,
        ),
        Story.emit(Provider.turnCompleted(home)),
        Story.when(Thread.send(home, "One more.")),
        Story.turnStarts(home, /LOOK_FOR_COUNTEREXAMPLES[\s\S]*One more/),
        Story.emit(Provider.turnCompleted(home)),
        Story.projection(home, (p) => {
          assert.deepEqual(p.thread.bot, { id: bot.id, kind: "home" });
          assert.isEmpty(p.subagents);
          assert.deepEqual(
            p.messages.filter((m) => m.role === "user").map((m) => m.text),
            ["Begin the review.", "Review part two.", "One more."],
          );
        }),
        Story.when(Thread.fork(home, fork)),
        Story.shell(fork, (shell) => assert.deepEqual(shell.bot, { id: bot.id, kind: "chat" })),
      );
    },
  );

  it.effect(
    "isolates concurrent chats for one Bot and keeps a consultation in its calling project",
    () =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("bot-selected-project");
        const chat = Thread.ref("selected");
        const parallel = Thread.ref("parallel");
        const otherCwd = yield* checkpointWorkspace("bot-other-project");
        const parentRun = derive.run({ threadId: chat, ordinal: 2 });
        const child = derive.delegatedTaskThread({ commandId: CommandId.make(`bot:${parentRun}`) });
        const other = ProjectId.make("project:other");
        const selected = ProjectId.make("project:chosen");
        const scoped = {
          ...bot,
          memory: `Rule(${other}): OTHER_ONLY\nRule(${selected}): CHOSEN_ONLY`,
        };
        const second = {
          ...scoped,
          id: "second",
          name: "Second",
          prompt: "SECOND_OPINION",
          memory: `Rule(${other}): OTHER_ONLY\nRule(${selected}): CONSULTANT_ONLY`,
        };
        const story = Story.make({ name: "chosen", settings: { botProfiles: [scoped, second] } });
        yield* story(
          Story.when(
            Thread.create(chat, {
              projectId: selected,
              worktreePath: cwd,
              initialMessage: {
                messageId: MessageId.make("open-selected"),
                text: "Check this folder.",
                context: { ...context, botChat: "chat" },
                attachments: [],
              },
            }),
          ),
          Story.call(Provider.startTurn, {
            threadId: chat,
            cwd,
            text: /^(?![\s\S]*OTHER_ONLY)[\s\S]*CHOSEN_ONLY[\s\S]*Check this folder/,
          }),
          Story.succeed(Provider.startTurn),
          Story.emit(Provider.turnRunning(chat)),
          Story.when(
            Thread.create(parallel, {
              projectId: other,
              worktreePath: otherCwd,
              initialMessage: {
                messageId: MessageId.make("open-parallel"),
                text: "Review the other project.",
                context: { ...context, botChat: "chat" },
                attachments: [],
              },
            }),
          ),
          Story.call(Provider.startTurn, {
            threadId: parallel,
            cwd: otherCwd,
            text: /^(?![\s\S]*CHOSEN_ONLY)[\s\S]*OTHER_ONLY[\s\S]*Review the other project/,
          }),
          Story.succeed(Provider.startTurn),
          Story.emit(Provider.turnRunning(parallel)),
          Story.runs(chat, ["running"]),
          Story.runs(parallel, ["running"]),
          Story.emit(Provider.turnCompleted(chat)),
          Story.when(
            Thread.send(chat, "Fresh review.", { context: { ...context, botId: second.id } }),
          ),
          Story.call(Provider.startTurn, {
            threadId: child,
            cwd,
            text: /^(?![\s\S]*OTHER_ONLY)[\s\S]*SECOND_OPINION[\s\S]*CONSULTANT_ONLY[\s\S]*Fresh review/,
          }),
          Story.succeed(Provider.startTurn),
          Story.emit(Provider.turnRunning(child)),
          Story.shell(child, (shell) => assert.equal(shell.projectId, selected)),
          Story.emit(Provider.turnCompleted(child)),
          Story.turnStarts(
            chat,
            /^(?![\s\S]*(?:SECOND_OPINION|OTHER_ONLY|CONSULTANT_ONLY))[\s\S]*CHOSEN_ONLY/,
          ),
          Story.emit(Provider.turnCompleted(chat)),
          Story.runs(parallel, ["running"]),
          Story.emit(Provider.turnCompleted(parallel)),
        );
      }).pipe(Effect.scoped),
  );

  it.effect("refreshes the Bot on a queued follow-up and fails closed after removal", () => {
    const home = Thread.ref("edited");
    const revised = {
      ...bot,
      revision: 3,
      prompt: "CHECK_DESIGN",
      memory: "Check the scope.",
      defaultModelSelection: { instanceId: ProviderInstanceId.make("other"), model: "future" },
    };
    return withBot(
      Story.when(startChat("edited")),
      Story.turnStarts(home, /LOOK_FOR_COUNTEREXAMPLES/),
      Story.when(Thread.queue(home, "Read this again.")),
      Story.updateSettings({
        botProfiles: [revised],
        botProfilesBase: [{ botId: bot.id, botRevision: bot.revision }],
      }),
      Story.emit(Provider.turnCompleted(home)),
      Story.turnStarts(
        home,
        /^(?![\s\S]*(?:LOOK_FOR_COUNTEREXAMPLES|Check the budget))[\s\S]*CHECK_DESIGN[\s\S]*Check the scope[\s\S]*Read this again/,
        { model: "test-model" },
      ),
      Story.emit(Provider.turnCompleted(home)),
      Story.updateSettings({
        botProfiles: [],
        botProfilesBase: [{ botId: bot.id, botRevision: revised.revision }],
      }),
      Story.when(Thread.send(home, "This must not run.")),
      Story.runs(home, ["completed", "completed", "failed"]),
      Story.projection(home, (p) => {
        assert.isEmpty(p.subagents);
        assert.isTrue(
          p.turnItems.some((item) => item.type === "error" && item.title === "Bot unavailable"),
        );
      }),
    );
  });

  it.effect("does not delegate a task when its chat's owner has been deleted", () => {
    const home = Thread.ref("deleted-owner");
    const writer = { ...bot, id: "writer", name: "Writer", revision: 1 };
    return withBot(
      Story.when(startChat("deleted-owner")),
      Story.turnStarts(home, /LOOK_FOR_COUNTEREXAMPLES/),
      Story.emit(Provider.turnCompleted(home)),
      Story.updateSettings({
        botProfiles: [writer],
        botProfilesBase: [{ botId: bot.id, botRevision: bot.revision }],
      }),
      Story.when(
        Thread.send(home, "Do not delegate.", {
          context: { ...context, botId: writer.id, botRevision: writer.revision },
        }),
      ),
      Story.runs(home, ["completed", "failed"]),
      Story.projection(home, (p) => {
        assert.isEmpty(p.subagents);
        assert.isTrue(
          p.turnItems.some((item) => item.type === "error" && item.title === "Bot unavailable"),
        );
      }),
    );
  });

  it.effect("rejects a stale Bot launch or a second active Home, including on restore", () => {
    const home = Thread.ref("home");
    const next = Thread.ref("next");
    return withBot(
      Story.when(startChat("stale", "home", 1)),
      Story.rejected("OrchestratorDispatchError", /available Bot/),
      Story.when(startChat("home")),
      Story.turnStarts(home, /LOOK_FOR_COUNTEREXAMPLES/),
      Story.emit(Provider.turnCompleted(home)),
      Story.when(startChat("duplicate")),
      Story.rejected("OrchestratorDispatchError", /already has a Home/),
      Story.when(Thread.archive(home)),
      Story.call(Provider.unloadThread, { threadId: home }),
      Story.succeed(Provider.unloadThread),
      Story.when(startChat("next")),
      Story.turnStarts(next, /LOOK_FOR_COUNTEREXAMPLES/),
      Story.emit(Provider.turnCompleted(next)),
      Story.when(Thread.unarchive(home)),
      Story.rejected("OrchestratorDispatchError", /already has a Home/),
      Story.when(Thread.archive(next)),
      Story.call(Provider.unloadThread, { threadId: next }),
      Story.succeed(Provider.unloadThread),
      Story.when(Thread.unarchive(home)),
      Story.shell(home, (shell) => assert.deepEqual(shell.bot, { id: bot.id, kind: "home" })),
    );
  });

  it.effect(
    "permits a one-off Bot in a chat without changing the owner or its completion prompt",
    () => {
      const chat = Thread.ref("review-chat");
      const parentRun = derive.run({ threadId: chat, ordinal: 2 });
      const child = derive.delegatedTaskThread({ commandId: CommandId.make(`bot:${parentRun}`) });
      const writer = { ...bot, id: "writer", name: "Writer", prompt: "REWRITE_IN_ENGLISH" };
      return Story.make({
        name: "bot-chat",
        settings: { botProfiles: [bot, writer] },
        providers: { codex: { prefersMessageReferences: true } },
      })(
        Story.when(startChat("review-chat", "chat")),
        Story.turnStarts(chat, /LOOK_FOR_COUNTEREXAMPLES/),
        Story.emit(Provider.turnCompleted(chat)),
        Story.when(
          Thread.send(chat, "Take over.", {
            context: { ...context, botId: writer.id, botChat: "home" },
          }),
        ),
        Story.rejected("OrchestratorDispatchError", /regular message/),
        Story.when(Thread.send(chat, "Draft it.", { context: { ...context, botId: writer.id } })),
        Story.turnStarts(
          child,
          /^(?![\s\S]*LOOK_FOR_COUNTEREXAMPLES)[\s\S]*REWRITE_IN_ENGLISH[\s\S]*Draft it/,
        ),
        Story.shell(child, (shell) => assert.deepEqual(shell.bot, { id: writer.id, kind: "task" })),
        Story.emit(Provider.assistantMessage(child, "Here is a draft.")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(chat, /LOOK_FOR_COUNTEREXAMPLES[\s\S]*task_status/),
        Story.emit(Provider.turnCompleted(chat)),
        Story.shell(chat, (shell) => assert.deepEqual(shell.bot, { id: bot.id, kind: "chat" })),
      );
    },
  );

  it.effect(
    "runs an explicitly selected Bot once in a fresh child and returns only its answer",
    () => {
      const parent = Thread.ref("bot-parent");
      const parentRun = derive.run({ threadId: parent, ordinal: 2 });
      const child = derive.delegatedTaskThread({ commandId: CommandId.make(`bot:${parentRun}`) });
      return withBot(
        Story.runningTurn(parent, "PRIVATE_PREVIOUS_CONVERSATION"),
        Story.when(Thread.steer(parent, "Please check.", { context })),
        Story.runs(parent, ["running", "queued"]),
        Story.when(
          Thread.editQueued(parent, 0, {
            text: "Check this result.",
            attachments: [],
            context: { version: 1, records: [] },
          }),
        ),
        Story.projection(parent, (p) => {
          const message = p.messages.find((row) => row.text === "Check this result.");
          assert.deepEqual(message?.context, context);
        }),
        Story.emit(Provider.turnCompleted(parent)),
        Story.turnStarts(
          child,
          /^(?![\s\S]*(?:PRIVATE_PREVIOUS_CONVERSATION|disabled-skill))[\s\S]*LOOK_FOR_COUNTEREXAMPLES[\s\S]*audit[\s\S]*Check the budget[\s\S]*Check this result/,
        ),
        Story.projection(parent, (p) => {
          assert.lengthOf(p.subagents, 1);
          const item = p.turnItems.find(
            (row) => row.type === "user_message" && row.text === "Check this result.",
          );
          assert.deepEqual(item?.type === "user_message" ? item.context : undefined, context);
          assert.equal(p.subagents[0]?.title, "@Reviewer · Check this result.");
          assert.equal(p.subagents[0]?.prompt, "Check this result.");
        }),
        Story.emit(Provider.assistantMessage(child, "REVIEW_COMPLETE")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /^(?![\s\S]*LOOK_FOR_COUNTEREXAMPLES)[\s\S]*REVIEW_COMPLETE/),
        Story.emit(Provider.turnCompleted(parent)),
        Story.projection(parent, (p) => {
          assert.lengthOf(p.subagents, 1);
          assert.equal(p.subagents[0]?.result, "REVIEW_COMPLETE");
        }),
      );
    },
  );

  it.effect(
    "a queued edit cannot change the Bot, its revision, or an ordinary message's recipient",
    () => {
      const parent = Thread.ref("bot-recipients");
      const original = "Review my design.";
      return withBot(
        Story.runningTurn(parent, "Start with this."),
        Story.when(
          Thread.queue(parent, original, { context }),
          Thread.queue(parent, "Ordinary message."),
        ),
        Story.when(
          Thread.editQueued(parent, 0, {
            text: original,
            context: { ...context, botId: "another" },
          }),
        ),
        Story.rejected("OrchestratorCommandRejectedError", /Cancel and resend/),
        Story.when(
          Thread.editQueued(parent, 0, { text: original, context: { ...context, botRevision: 3 } }),
        ),
        Story.rejected("OrchestratorCommandRejectedError", /Cancel and resend/),
        Story.when(
          Thread.editQueued(parent, 0, {
            text: original,
            context: { version: 1, records: [], botId: bot.id },
          }),
        ),
        Story.rejected("OrchestratorCommandRejectedError", /Cancel and resend/),
        Story.when(
          Thread.editQueued(parent, 0, {
            text: original,
            context: { ...context, botChat: "home" },
          }),
        ),
        Story.rejected("OrchestratorCommandRejectedError", /Cancel and resend/),
        Story.when(Thread.editQueued(parent, 1, { text: original, context })),
        Story.rejected("OrchestratorCommandRejectedError", /Cancel and resend/),
        Story.when(Thread.cancelQueued(parent, 0)),
        Story.emit(Provider.turnCompleted(parent)),
        Story.turnStarts(parent, "Ordinary message."),
        Story.emit(Provider.turnCompleted(parent)),
        Story.projection(parent, (p) => assert.isEmpty(p.subagents)),
      );
    },
  );

  it.effect(
    "runs an @Bot with its own agent, preserves the parent and refuses a removed model",
    () => {
      const parent = Thread.ref("bot-default-agent");
      const run = derive.run({ threadId: parent, ordinal: 1 });
      const child = derive.delegatedTaskThread({ commandId: CommandId.make(`bot:${run}`) });
      const instanceId = ProviderInstanceId.make("reviewer");
      const preferred = {
        instanceId,
        model: "review-model",
        options: [{ id: "effort", value: "high" }],
      };
      const reviewer = {
        ...bot,
        defaultModelSelection: {
          ...preferred,
          options: [
            ...preferred.options,
            { id: "_t3/session-mode", value: "bypass" },
            { id: "agent", value: "build" },
          ],
        },
      };
      const configured = Story.make({
        name: "bot-default-agent",
        settings: { botProfiles: [reviewer] },
        providers: { codex: {}, reviewer: { driver: "claudeAgent" } },
        providerSnapshots: [
          {
            instanceId,
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            installed: true,
            version: "test",
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: "2026-09-13T00:00:00.000Z",
            models: [
              { slug: preferred.model, name: "Review", isCustom: false, capabilities: null },
            ],
            skills: [],
            slashCommands: [],
            supportedRuntimeModes: ["approval-required"],
          },
        ],
      });
      const removed = {
        ...bot,
        revision: 3,
        defaultModelSelection: { ...preferred, model: "removed-model" },
      };
      return configured(
        Story.when(Thread.create(parent)),
        Story.when(Thread.send(parent, "Review this.", { context })),
        Story.turnStarts(child, /LOOK_FOR_COUNTEREXAMPLES/, {
          provider: configured.providers.reviewer,
          model: preferred.model,
        }),
        Story.projection(child, (p) => {
          assert.deepEqual(p.thread.modelSelection, preferred);
          assert.equal(p.thread.runtimeMode, "approval-required");
        }),
        Story.emit(Provider.assistantMessage(child, "Review complete.")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /Review complete/, {
          provider: configured.providers.codex,
          model: "test-model",
        }),
        Story.emit(Provider.turnCompleted(parent)),
        Story.updateSettings({
          botProfiles: [removed],
          botProfilesBase: [{ botId: bot.id, botRevision: bot.revision }],
        }),
        Story.when(
          Thread.send(parent, "Another review.", {
            context: { ...context, botRevision: removed.revision },
          }),
        ),
        Story.projection(parent, (p) => {
          assert.lengthOf(p.subagents, 1);
          assert.equal(p.runs.at(-1)?.status, "failed");
          assert.isTrue(
            p.turnItems.some(
              (item) => item.type === "error" && item.title === "Bot model unavailable",
            ),
          );
        }),
      );
    },
  );

  it.effect("does not run a changed Bot's task on the original assistant", () => {
    const parent = Thread.ref("bot-changed");
    return withBot(
      Story.when(Thread.create(parent)),
      Story.when(Thread.send(parent, "Check this.", { context: { ...context, botRevision: 1 } })),
      Story.runs(parent, ["failed"]),
      Story.projection(parent, (p) => {
        assert.isEmpty(p.subagents);
        assert.isTrue(
          p.turnItems.some((item) => item.type === "error" && item.title === "Bot unavailable"),
        );
      }),
      Story.when(Thread.send(parent, "Normal follow-up.")),
      Story.turnStarts(parent, /^(?![\s\S]*Check this\.)[\s\S]*Normal follow-up\./),
      Story.emit(Provider.turnCompleted(parent)),
    );
  });

  const taskReference = /^.*task_status .*"taskId":"node:delegated-task:[^"]+"}$/;

  it.effect("can start with a Bot and later quote its name without delegating again", () => {
    const parent = Thread.ref("first-bot-message");
    const parentRun = derive.run({ threadId: parent, ordinal: 1 });
    const child = derive.delegatedTaskThread({ commandId: CommandId.make(`bot:${parentRun}`) });
    return Story.make({
      name: "first-bot-message",
      settings: { botProfiles: [bot] },
      providers: { codex: { prefersMessageReferences: true } },
    })(
      Story.when(
        Thread.create(parent, {
          initialMessage: {
            messageId: MessageId.make("first-request"),
            text: "Look over the data.\nDo not include this line in the title.",
            context,
            attachments: [],
          },
        }),
      ),
      Story.turnStarts(child, /LOOK_FOR_COUNTEREXAMPLES[\s\S]*Look over the data/),
      Story.shell(child, (shell) => assert.equal(shell.title, "@Reviewer · Look over the data.")),
      Story.emit(Provider.assistantMessage(child, "Needs more data.")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, taskReference),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.send(parent, "Explain @Reviewer in plain text.")),
      Story.turnStarts(parent, "Explain @Reviewer in plain text."),
      Story.emit(Provider.turnCompleted(parent)),
      Story.projection(parent, (p) => assert.lengthOf(p.subagents, 1)),
    );
  });

  it.effect("waits for an unread child steer before waking the parent", () => {
    const parent = Thread.ref("steer-parent");
    const child = Thread.ref("steer-child");
    return story(
      Story.runningTurn(parent, "delegate a review"),
      Story.when(Thread.delegate(parent, "review diff", { as: child, completionWake: "always" })),
      Story.turnStarts(child),
      Story.emit(Provider.turnCompleted(parent)),
      Story.emit(Provider.assistantMessage(child, "DIFF_REVIEWED")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /DIFF_REVIEWED/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.send(child, "review the follow-up")),
      Story.turnStarts(child, "review the follow-up"),
      Story.when(Thread.steer(child, "check the tests too")),
      Story.call(Provider.steerTurn, { threadId: child }),
      Story.succeed(Provider.steerTurn),
      Story.emit(Provider.steerUpdated(child, { status: "pending" })),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(child, "check the tests too"),
      Story.projection(parent, (p) => {
        assert.lengthOf(p.subagents, 2);
        assert.isNull(p.subagents[1]?.result);
      }),
      Story.emit(Provider.assistantMessage(child, "TESTS_REVIEWED")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /TESTS_REVIEWED/),
      Story.emit(Provider.turnCompleted(parent)),
    );
  });

  it.effect(
    "wakes an idle parent when an async delegated child finishes and marks delivery delivered",
    () => {
      const parent = Thread.ref("wake-parent");
      const child = Thread.ref("wake-child");
      return referenceStory(
        Story.runningTurn(parent, "delegate a review"),
        Story.when(Thread.delegate(parent, "review diff", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /review diff/),

        // Parent finishes its own turn while the child is still running.
        Story.emit(Provider.turnCompleted(parent)),

        // Child produces its answer and completes -> continuation worker automatically wakes parent.
        Story.emit(Provider.assistantMessage(child, "FOUND_BUG_42")),
        Story.emit(Provider.turnCompleted(child)),

        Story.turnStarts(parent, taskReference),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["completed", "completed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.status, "completed");
          assert.equal(task.result, "FOUND_BUG_42");
          assert.equal(task.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect(
    "batches sibling completions into one queued wake, rewrites on partial ack, and cancels once all are acked",
    () => {
      const parent = Thread.ref("batch-parent");
      const first = Thread.ref("batch-first");
      const second = Thread.ref("batch-second");
      return referenceStory(
        Story.runningTurn(parent, "spawn two workers"),
        Story.when(Thread.delegate(parent, "worker one", { as: first, completionWake: "always" })),
        Story.turnStarts(first, /worker one/),

        Story.when(Thread.delegate(parent, "worker two", { as: second, completionWake: "always" })),
        Story.turnStarts(second, /worker two/),

        // First child finishes while parent is running; provider declines live steer -> queues wake.
        Story.emit(Provider.assistantMessage(first, "RESULT_ONE")),
        Story.emit(Provider.turnCompleted(first)),
        Story.call(Provider.steerTurn, {
          threadId: parent,
          text: taskReference,
          delegatedCompletion: true,
        }),
        Story.fail(Provider.steerTurn, Provider.steerDeclined()),

        // Second child finishes while wake is queued -> batched into the same queued wake.
        Story.emit(Provider.assistantMessage(second, "RESULT_TWO")),
        Story.emit(Provider.turnCompleted(second)),

        Story.runs(parent, ["running", "queued"]),

        // Acknowledging the first child rewrites the queued wake to contain only the second child.
        Story.when(Thread.acknowledgeDelegated(parent, first)),
        Story.projection(parent, (p) => {
          const queuedWake = p.runs.find((r) => r.status === "queued");
          assert.isDefined(queuedWake);
          const wakeMessage = p.messages.find((m) => m.id === queuedWake.userMessageId);
          assert.isDefined(wakeMessage);
          assert.notInclude(wakeMessage.text, "RESULT_ONE");
          assert.include(wakeMessage.text, "RESULT_TWO");
        }),

        // Acknowledging the second child cancels the queued wake completely.
        Story.when(Thread.acknowledgeDelegated(parent, second)),
        Story.runs(parent, ["running", "cancelled"]),
        Story.projection(parent, (p) => {
          assert.isNull(p.runs[0]?.delegatedCompletion?.delivery ?? null);
        }),

        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect(
    "treats repeated acknowledge and dispose with distinct command IDs as idempotent no-ops and never revives disposed",
    () => {
      const parent = Thread.ref("idempotent-parent");
      const child = Thread.ref("idempotent-child");
      return story(
        Story.runningTurn(parent, "start task"),
        Story.when(Thread.delegate(parent, "child job", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /child job/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "DONE_JOB")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /DONE_JOB/),
        Story.emit(Provider.turnCompleted(parent)),

        // Repeated acknowledge stays acknowledged.
        Story.when(Thread.acknowledgeDelegated(parent, child)),
        Story.when(Thread.acknowledgeDelegated(parent, child)),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "acknowledged");
        }),

        // Repeated dispose stays disposed, and a stale acknowledge after dispose never revives it.
        Story.when(Thread.disposeDelegated(parent, child)),
        Story.when(Thread.disposeDelegated(parent, child)),
        Story.when(Thread.acknowledgeDelegated(parent, child)),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "disposed");
        }),
      );
    },
  );

  it.effect.each(["interrupt", "stop"] as const)(
    "[#64596] a shared remote reply survives a turn interrupt but not Stop (%s)",
    (action) => {
      const parent = Thread.ref("shared-reply");
      const answer = RunId.make("run:answer");
      const stop = action === "stop";
      return story(
        Story.runningTurn(parent, "ask about docs"),
        Story.when(Thread.delegate(parent, "docs", { remoteChild })),
        Story.emit(Provider.turnCompleted(parent)),
        Story.when(Thread.send(parent, "ask about tests")),
        Story.turnStarts(parent),
        Story.when(Thread.delegate(parent, "tests", { remoteChild })),

        // Both follow-ups landed in one remote turn. The second caller claims its reply first.
        Story.when(Thread.completeRemoteDelegated(parent, 1, answer, "BOTH_DONE")),
        Story.call(Provider.steerTurn, { threadId: parent, delegatedCompletion: true }),
        Story.fail(Provider.steerTurn, Provider.steerDeclined()),
        Story.when(Thread.completeRemoteDelegated(parent, 0, answer, "BOTH_DONE")),
        Story.when(Thread.interrupt(parent, { holdQueue: stop })),
        Story.turnInterrupts(parent),
        ...(stop
          ? []
          : [Story.turnStarts(parent, /BOTH_DONE/), Story.emit(Provider.turnCompleted(parent))]),
        Story.projection(parent, ({ subagents }) => {
          assert.deepEqual(
            subagents.map((task) => task.completionDelivery?.state),
            [stop ? "disposed" : "delivered", "disposed"],
          );
        }),
      );
    },
  );

  it.effect(
    "[#64596] an interrupted wake hands its shared remote reply back to its parent run",
    () => {
      const parent = Thread.ref("shared-wake-reply");
      const answer = RunId.make("run:answer");
      return story(
        Story.runningTurn(parent, "ask about docs and build"),
        Story.when(Thread.delegate(parent, "docs", { remoteChild })),
        Story.when(Thread.delegate(parent, "build", { remoteChild })),
        Story.emit(Provider.turnCompleted(parent)),
        Story.when(
          Thread.completeRemoteDelegated(parent, 1, RunId.make("run:build"), "BUILD_DONE"),
        ),
        Story.turnStarts(parent, /BUILD_DONE/),
        Story.when(Thread.delegate(parent, "tests", { remoteChild })),

        // The wake's own follow-up claims the reply that the first run also waits for.
        Story.when(Thread.completeRemoteDelegated(parent, 2, answer, "BOTH_DONE")),
        Story.call(Provider.steerTurn, { threadId: parent, delegatedCompletion: true }),
        Story.fail(Provider.steerTurn, Provider.steerDeclined()),
        Story.when(Thread.completeRemoteDelegated(parent, 0, answer, "BOTH_DONE")),
        Story.when(Thread.interrupt(parent, { holdQueue: false })),
        Story.turnInterrupts(parent),
        Story.turnStarts(parent, /BOTH_DONE/),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect(
    "interrupting a completion wake disposes both cohorts and ignores late child results",
    () => {
      const parent = Thread.ref("interrupt-wake-parent");
      const round1 = Thread.ref("interrupt-wake-round1");
      const round2 = Thread.ref("interrupt-wake-round2");
      return story(
        Story.runningTurn(parent, "kick off round 1"),
        Story.when(Thread.delegate(parent, "round 1", { as: round1, completionWake: "always" })),
        Story.turnStarts(round1, /round 1/),
        Story.emit(Provider.turnCompleted(parent)),

        // Round 1 finishes -> wake run starts on parent and delegates round 2.
        Story.emit(Provider.assistantMessage(round1, "ROUND_1_DONE")),
        Story.emit(Provider.turnCompleted(round1)),
        Story.turnStarts(parent, /ROUND_1_DONE/),
        Story.when(Thread.delegate(parent, "round 2", { as: round2, completionWake: "always" })),
        Story.turnStarts(round2, /round 2/),

        // User interrupts the wake run -> both cohorts are stopped and both tasks are disposed.
        Story.when(Thread.interrupt(parent)),
        Story.turnInterrupts(parent),
        Story.projection(parent, (p) => {
          assert.equal(p.runs[0]?.delegatedCompletion?.disposition, "stopped");
          assert.equal(p.runs[1]?.delegatedCompletion?.disposition, "stopped");
          assert.equal(p.subagents[0]?.completionDelivery?.state, "disposed");
          assert.equal(p.subagents[1]?.completionDelivery?.state, "disposed");
        }),

        // Round 2 finishes later -> records result while staying disposed and never wakes parent.
        Story.emit(Provider.assistantMessage(round2, "LATE_ROUND_2")),
        Story.emit(Provider.turnCompleted(round2)),
        Story.runs(parent, ["completed", "interrupted"]),
        Story.projection(parent, (p) => {
          const late = p.subagents[1];
          assert.equal(late?.status, "completed");
          assert.equal(late?.completionDelivery?.state, "disposed");
        }),
      );
    },
  );

  it.effect.each([
    { action: "interrupting a later turn keeps", stop: false, rows: ["running"] },
    { action: "Stop on a later turn ends", stop: true, rows: ["interrupted"] },
  ])("[#64706] $action the row of a task an earlier turn delegated", ({ stop, rows }) => {
    const parent = Thread.ref(`interrupt-later-parent-${stop}`);
    const child = Thread.ref(`interrupt-later-child-${stop}`);
    return story(
      Story.runningTurn(parent, "delegate a review"),
      Story.when(Thread.delegate(parent, "review diff", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /review diff/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.send(parent, "something else")),
      Story.turnStarts(parent, "something else"),

      Story.when(Thread.interrupt(parent, { holdQueue: stop })),
      Story.turnInterrupts(parent),
      ...(stop ? [Story.turnInterrupts(child)] : []),
      Story.runs(parent, ["completed", "interrupted"]),
      Story.projection(parent, (p) => {
        assert.deepEqual(
          p.turnItems.flatMap((item) => (item.type === "subagent" ? [item.status] : [])),
          rows,
        );
      }),
      ...(stop
        ? []
        : [
            Story.emit(Provider.assistantMessage(child, "DIFF_REVIEWED")),
            Story.emit(Provider.turnCompleted(child)),
            Story.turnStarts(parent, /DIFF_REVIEWED/),
            Story.emit(Provider.turnCompleted(parent)),
          ]),
    );
  });

  it.effect("waits for a child's self-queued run before settling and waking the parent", () => {
    const parent = Thread.ref("self-queued-parent");
    const child = Thread.ref("self-queued-child");
    return story(
      Story.runningTurn(parent, "delegate multi-step child"),
      Story.when(Thread.delegate(parent, "step 1", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /step 1/),
      Story.emit(Provider.turnCompleted(parent)),

      // Child queues a follow-up on its own thread before finishing step 1.
      Story.when(Thread.queue(child, "step 2")),
      Story.emit(Provider.assistantMessage(child, "INTERMEDIATE_STEP_1")),
      Story.emit(Provider.turnCompleted(child)),

      // Step 2 starts on child; parent's delegated task is still running (not settled on step 1).
      Story.turnStarts(child, "step 2"),
      Story.projection(parent, (p) => {
        assert.notEqual(p.subagents[0]?.status, "completed");
      }),

      // Once step 2 finishes, child settles and wakes parent with step 2's final answer.
      Story.emit(Provider.assistantMessage(child, "FINAL_STEP_2")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /FINAL_STEP_2/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.runs(parent, ["completed", "completed"]),
    );
  });
});

/**
 * High-consequence regression guards migrated from DelegatedCompletionDelivery & RestartContinuation.
 */
describe("Regressions: Delegated Completion & Restart Recovery", () => {
  const autoContinueStory = Story.make({
    name: "delegated-restart-regressions-on",
    continueThreadsAfterServerUpdate: true,
  });

  const noContinueStory = Story.make({
    name: "delegated-restart-regressions-off",
    continueThreadsAfterServerUpdate: false,
  });

  it.effect(
    "[PR #15323] holds a restart-cancelled child for its continuation's result before waking the parent",
    () => {
      const parent = Thread.ref("hold-child-parent");
      const child = Thread.ref("hold-child-worker");
      return autoContinueStory(
        Story.runningTurn(parent, "delegate resilient worker"),
        Story.when(Thread.delegate(parent, "deep audit", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /deep audit/),
        Story.emit(Provider.turnCompleted(parent)),

        // Server restarts while child is running -> child continues; parent does NOT prematurely settle it.
        Story.reconcile("startup"),
        Story.turnStarts(child),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.status, "running");
          assert.equal(p.runs.length, 1);
        }),

        // Continuation finishes -> parent wakes with the continuation's result.
        Story.emit(Provider.assistantMessage(child, "RESUMED_AUDIT_RESULT")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /RESUMED_AUDIT_RESULT/),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect(
    "[#63204] holds a follow-up whose awaited command a restart cut after a later follow-up",
    () => {
      const parent = Thread.ref("cut-wait-parent");
      const child = Thread.ref("cut-wait-child");
      return autoContinueStory(
        Story.runningTurn(parent, "delegate the build"),
        Story.when(Thread.delegate(parent, "get ready", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /get ready/),
        Story.emit(Provider.turnCompleted(parent)),
        Story.emit(Provider.assistantMessage(child, "READY")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /READY/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.send(child, "build and wait")),
        Story.turnStarts(child, "build and wait"),
        Story.emit(
          Provider.backgroundTasks(child, [{ taskId: "build", kind: "command", awaited: true }]),
        ),
        Story.emit(Provider.assistantMessage(child, "INTERIM")),
        Story.emit(Provider.turnCompleted(child)),

        Story.when(Thread.send(child, "one more note")),
        Story.turnStarts(child, "one more note"),
        Story.emit(Provider.assistantMessage(child, "NOTED")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /NOTED/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.reconcile("startup"),
        Story.turnStarts(child, /build/),
        Story.projection(parent, (p) => {
          assert.deepEqual(
            p.subagents.map((task) => task.result),
            ["READY", null, "NOTED"],
          );
        }),
        Story.emit(Provider.assistantMessage(child, "FINAL")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /FINAL/),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect.each([
    { asked: "only the first follow-up", first: { required: ["built"] }, second: undefined },
    { asked: "only the second follow-up", first: undefined, second: { required: ["note"] } },
  ])(
    "[#65222] a cut command's rerun owes its own follow-up's result when $asked asked for one",
    ({ first, second }) => {
      const parent = Thread.ref("cut-schema-parent");
      const child = Thread.ref("cut-schema-child");
      return autoContinueStory(
        Story.runningTurn(parent, "delegate the build"),
        Story.when(Thread.delegate(parent, "get ready", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /get ready/),
        Story.emit(Provider.turnCompleted(parent)),
        Story.emit(Provider.assistantMessage(child, "READY")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /READY/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(
          Thread.send(child, "build and wait", first === undefined ? {} : { outputSchema: first }),
        ),
        Story.turnStarts(child, /build and wait/),
        Story.emit(
          Provider.backgroundTasks(child, [{ taskId: "build", kind: "command", awaited: true }]),
        ),
        Story.emit(Provider.assistantMessage(child, "INTERIM")),
        Story.emit(Provider.turnCompleted(child)),

        Story.when(
          Thread.send(child, "one more note", second === undefined ? {} : { outputSchema: second }),
        ),
        Story.turnStarts(child, /one more note/),
        Story.emit(Provider.assistantMessage(child, "NOTED")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /NOTED/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.reconcile("startup"),
        Story.turnStarts(child, /build/),
        Story.projection(child, (p) => {
          const rerun = p.runs.find((run) => run.restartContinuationOfRunId !== undefined);
          assert.isDefined(rerun);
          assert.deepEqual(rerun.outputSchema, first);
        }),
        Story.emit(Provider.assistantMessage(child, "FINAL")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /FINAL/),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect("[PR #15323] settles a restart-cancelled child when continuation is disabled", () => {
    const parent = Thread.ref("no-cont-child-parent");
    const child = Thread.ref("no-cont-child-worker");
    return noContinueStory(
      Story.runningTurn(parent, "delegate worker"),
      Story.when(Thread.delegate(parent, "work", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /work/),
      Story.emit(Provider.turnCompleted(parent)),

      // Restart with continuation disabled cancels child -> child settles and wakes parent.
      Story.reconcile("startup"),
      Story.turnStarts(parent),
      Story.emit(Provider.turnCompleted(parent)),
      Story.projection(parent, (p) => {
        assert.notEqual(p.subagents[0]?.status, "running");
      }),
    );
  });

  it.effect(
    "stopping a delegated child with a queued message does not report the task ended until discarded",
    () => {
      const parent = Thread.ref("stop-race-parent");
      const child = Thread.ref("stop-race-child");
      return noContinueStory(
        Story.runningTurn(parent, "Delegate the work"),
        Story.when(Thread.delegate(parent, "Do the work", { as: child, completionWake: "always" })),
        Story.turnStarts(child),
        Story.emit(Provider.turnCompleted(parent)),

        // User queues a follow-up in the child pane, then presses Stop there.
        Story.when(
          Thread.queue(child, "Actually, do it this way"),
          Thread.interrupt(child, { holdQueue: true }),
        ),
        Story.turnInterrupts(child),
        Story.runs(child, ["interrupted", "queued:held"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.notInclude(["completed", "failed", "cancelled", "interrupted"], task.status);
          assert.isFalse(
            p.messages.some((message) => message.delegatedCompletion?.taskIds.includes(task.id)),
          );
        }),

        // Discarding the held message leaves the stopped run as the task's result.
        Story.when(Thread.cancelQueued(child)),
        Story.turnStarts(parent),
        Story.emit(Provider.turnCompleted(parent)),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.status, "interrupted");
        }),
      );
    },
  );

  it.effect(
    "stopping a usage-limited delegated child with a queued agent follow-up settles the parent task",
    () => {
      const parent = Thread.ref("stop-limit-agent-parent");
      const child = Thread.ref("stop-limit-agent-child");
      return noContinueStory(
        Story.runningTurn(parent, "Delegate the work"),
        Story.when(Thread.delegate(parent, "Do the work", { as: child, completionWake: "always" })),
        Story.turnStarts(child),
        Story.emit(Provider.turnCompleted(parent)),

        // An agent follow-up (no delegatedTaskId) is queued while the child hits its usage limit.
        Story.when(
          Thread.queue(child, "Check one more case", {
            createdBy: "agent",
            creationSource: "mcp",
          }),
        ),
        Story.emit(
          Provider.turnFailed(child, {
            message: "Usage limit reached",
            class: "usage_limit",
            code: "usage_limit",
            resetInMs: 60 * 60_000,
          }),
        ),
        Story.runs(child, ["failed", "queued"]),

        // Stopping the child holds the queued agent run, so the parent must receive the failure.
        Story.when(Thread.stop(child)),
        Story.runs(child, ["failed", "queued:held"]),
        Story.turnStarts(parent),
        Story.emit(Provider.turnCompleted(parent)),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.status, "failed");
          assert.isTrue(
            p.messages.some((message) => message.delegatedCompletion?.taskIds.includes(task.id)),
          );
        }),
      );
    },
  );

  it.effect("a delegated child that fails to start reaches its parent after a failed read", () => {
    const parent = Thread.ref("terminal-retry-parent");
    const child = Thread.ref("terminal-retry-child");
    const childError = "Failed to initialize session: No space left on device";
    let failNextRead = false;
    const retryStory = Story.make({
      name: "delegated-terminal-retry",
      providers: { codex: { driver: "codex", scriptEnsureThread: true } },
      wrapProjectionStore: (store) => ({
        ...store,
        getThreadRecords: Effect.fn("test.getThreadRecords")(function* (threadId, fields, filter) {
          if (failNextRead && filter?.subagentChildThreadIds !== undefined) {
            failNextRead = false;
            return yield* new ProjectionStore.ProjectionStoreReadError({ threadId });
          }
          return yield* store.getThreadRecords(threadId, fields, filter);
        }),
      }),
    });
    return retryStory(
      Story.when(Thread.create(parent), Thread.send(parent, "Delegate a review")),
      Story.call(Provider.ensureThread, { threadId: parent }),
      Story.succeed(Provider.ensureThread),
      Story.turnStarts(parent, "Delegate a review"),

      Story.when(
        Thread.delegate(parent, "Review the change", { as: child, completionWake: "always" }),
      ),
      Story.call(Provider.ensureThread, { threadId: child }),
      Story.projection(parent, () => {
        failNextRead = true;
      }),
      // Child startup attempts fail until retries exhaust, and the first parent lookup fails once.
      Story.fail(Provider.ensureThread, Provider.ensureThreadError(new Error(childError))),
      ...[1, 2, 4, 8].flatMap((seconds) => [
        Story.advance(`${seconds} seconds`),
        Story.call(Provider.ensureThread, { threadId: child }),
        Story.fail(Provider.ensureThread, Provider.ensureThreadError(new Error(childError))),
      ]),
      Story.emit(Provider.turnCompleted(parent)),
      Story.advance("30 seconds"),

      Story.turnStarts(parent),
      Story.emit(Provider.turnCompleted(parent)),
      Story.projection(parent, (p) => {
        assert.isFalse(failNextRead, "the injected read failed once");
        const task = p.subagents[0];
        assert.isDefined(task);
        assert.equal(task.status, "failed");
        assert.equal(task.result, childError);
        assert.isTrue(
          p.messages.some((message) => message.delegatedCompletion?.taskIds.includes(task.id)),
        );
      }),
    );
  });

  it.effect(
    "retries a delegated completion wake after backoff when the delivery run fails before its prompt lands",
    () => {
      const parent = Thread.ref("wake-retry-parent");
      const child = Thread.ref("wake-retry-child");
      const startStory = Story.make({ name: "delegated-wake-start-retry" });
      return startStory(
        Story.runningTurn(parent, "Delegate work"),
        Story.when(Thread.delegate(parent, "Run checks", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /Run checks/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "CHECKS_PASSED")),
        Story.emit(Provider.turnCompleted(child)),

        // First wake run fails before the provider accepts the prompt.
        Story.call(Provider.startTurn, { threadId: parent, text: /CHECKS_PASSED/ }),
        Story.fail(Provider.startTurn, Provider.startError("transient session busy")),

        // Still claimed (not falsely marked delivered) while waiting for backoff.
        Story.runs(parent, ["completed", "failed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.completionDelivery?.state, "claimed");
        }),

        // After 5s backoff, the retry wake starts and delivers the child result.
        Story.advance("5 seconds"),
        Story.turnStarts(parent, /CHECKS_PASSED/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["completed", "failed", "completed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect(
    "stops retrying a delegated completion wake after the retry budget is exhausted",
    () => {
      const parent = Thread.ref("wake-retry-cap-parent");
      const child = Thread.ref("wake-retry-cap-child");
      const capStory = Story.make({ name: "delegated-wake-start-retry-cap" });
      return capStory(
        Story.runningTurn(parent, "Delegate work"),
        Story.when(Thread.delegate(parent, "Run checks", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /Run checks/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "CHECKS_PASSED")),
        Story.emit(Provider.turnCompleted(child)),

        // Attempt 1 fails -> 5s backoff.
        Story.call(Provider.startTurn, { threadId: parent, text: /CHECKS_PASSED/ }),
        Story.fail(
          Provider.startTurn,
          Provider.startError("transient failure 1", { refusedBeforePrompt: true }),
        ),
        Story.advance("5 seconds"),

        // Attempt 2 fails -> 30s backoff.
        Story.call(Provider.startTurn, { threadId: parent, text: /CHECKS_PASSED/ }),
        Story.fail(
          Provider.startTurn,
          Provider.startError("transient failure 2", { refusedBeforePrompt: true }),
        ),
        Story.advance("30 seconds"),

        // Attempt 3 fails -> budget exhausted, no further retry.
        Story.call(Provider.startTurn, { threadId: parent, text: /CHECKS_PASSED/ }),
        Story.fail(
          Provider.startTurn,
          Provider.startError("transient failure 3", { refusedBeforePrompt: true }),
        ),
        Story.advance("10 minutes"),

        Story.runs(parent, ["completed", "failed", "failed", "failed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect(
    "does not retry a delegated completion wake that failed after the provider accepted its prompt",
    () => {
      const parent = Thread.ref("wake-delivered-fail-parent");
      const child = Thread.ref("wake-delivered-fail-child");
      const deliveredFailStory = Story.make({ name: "delegated-wake-delivered-fail" });
      return deliveredFailStory(
        Story.runningTurn(parent, "Delegate work"),
        Story.when(Thread.delegate(parent, "Run checks", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /Run checks/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "CHECKS_PASSED")),
        Story.emit(Provider.turnCompleted(child)),

        Story.turnStarts(parent, /CHECKS_PASSED/),
        Story.emit(Provider.turnFailed(parent, { message: "mid-turn provider failure" })),
        Story.advance("1 minute"),

        Story.runs(parent, ["completed", "failed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect("keeps a finished delegate's session until its detached command ends", () => {
    let commandRunning = true;
    const detachedCommandStory = Story.make({
      name: "delegate-detached-command",
      providers: {
        codex: {
          capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
          backgroundTasksEndWithProcess: true,
          idleTimeoutMs: 30 * 60_000,
          hasPendingBackgroundWork: Effect.succeed(false),
          hasRunningDetachedCommand: Effect.sync(() => commandRunning),
        },
      },
    });
    const parent = Thread.ref("detached-command-parent");
    const child = Thread.ref("detached-command-child");
    return detachedCommandStory(
      Story.runningTurn(parent, "delegate a build"),
      Story.when(Thread.delegate(parent, "start build", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /start build/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.emit(
        Provider.turnItem(child, {
          id: "build",
          type: "command_execution",
          status: "running",
          input: "make",
        }),
      ),
      Story.emit(Provider.assistantMessage(child, "BUILD_STARTED")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /BUILD_STARTED/),
      Story.emit(Provider.turnCompleted(parent)),

      Story.when(Thread.autoSettle(child)),
      Story.rejected("OrchestratorDispatchError", /still has a running background command/),
      Story.projection(child, (p) => {
        assert.isNull(p.thread.settledAt);
        assert.lengthOf(p.providerSessions, 1);
        commandRunning = false;
      }),
      Story.when(Thread.autoSettle(child)),
      Story.projection(child, (p) => {
        assert.isNotNull(p.thread.settledAt);
        assert.isEmpty(p.providerSessions);
      }),
    );
  });
});
