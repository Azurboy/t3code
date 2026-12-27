import { BotId, BOT_LIMITS } from "@t3tools/contracts/bots";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { isBotOwnerInput } from "../orchestration-v2/BotGrowthConversation.ts";
import { runObeliskScript } from "./ObeliskRecall.ts";

const maxNotes = 12;
const validBotId = Schema.is(BotId);
const maxChars = 200;
const project = "t3-bot-home";
const record = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  project: Schema.Literal(project),
});
const records = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(record).check(Schema.isMaxLength(maxNotes))),
);
const registered = Schema.decodeUnknownEffect(Schema.fromJsonString(record));
const archived = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ id: Schema.String, deleted_at: Schema.String })),
);
type Note = { id: string; text: string };
type Memory = { notes: readonly string[]; status?: string };
const unavailable: Memory = {
  notes: [],
  status: "Long-term memory unavailable. No change confirmed.",
};

// Never interpret a quote, an @ request, a scheduled run, or provider-generated
// prose as consent. The short standalone line is itself the approved text.
export function memoryCommand(message: OrchestrationV2ConversationMessage, botId: string) {
  if (
    !isBotOwnerInput(message, botId) ||
    message.attachments.length ||
    message.context?.records.length
  )
    return;
  const match = /^(记住|忘记|remember|forget)[:：][ \t]*([^\r\n]+)$/iu.exec(message.text.trim());
  const text = match?.[2]?.trim();
  if (!match || !text) return;
  return { action: /^(记住|remember)$/iu.test(match[1]!) ? "remember" : "forget", text } as const;
}

// Obelisk scripts are executable. No model output, note contents, path or id
// is interpolated as code. The actual note lives in the registered Markdown.
function literal(value: string) {
  return "String.fromCodePoint(" + Array.from(value, (c) => c.codePointAt(0)).join(",") + ")";
}
const validNote = (text: string) =>
  text.length > 0 &&
  text.length <= maxChars &&
  !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text) &&
  text.isWellFormed();

const activeNotes = Effect.fn("BotMemory.active")(function* (home: string, directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const result = yield* runObeliskScript({
    home,
    operation: "--query",
    trustedScript:
      'return memories({project:"t3-bot-home",limit:13}).map(({id,path,project})=>({id,path,project}));',
  });
  const list = yield* records(result);
  const notes: Note[] = [];
  for (const entry of list) {
    if (
      !entry.path.startsWith(directory + path.sep) ||
      !entry.path.endsWith(".md") ||
      (yield* fs.realPath(entry.path)) !== entry.path
    )
      return null;
    const stat = yield* fs.stat(entry.path);
    if (stat.type !== "File" || Number(stat.size) > maxChars * 4 + 1) return null;
    const text = (yield* fs.readFileString(entry.path)).trim();
    if (!validNote(text)) return null;
    notes.push({ id: entry.id, text });
  }
  return notes;
});

// Per-runtime read-through cache. Obelisk is the authority on restart and
// before each mutation. A failed or interrupted mutation invalidates the cache.
export function makeBotMemory(stateDir: string) {
  const cache = new Map<string, readonly Note[]>();
  const lock = Semaphore.makeUnsafe(1);
  return Effect.fn("BotMemory.read")(
    function* (botId: string, message: OrchestrationV2ConversationMessage) {
      if (!validBotId(botId) || !isBotOwnerInput(message, botId))
        return { notes: [] } satisfies Memory;
      const command = memoryCommand(message, botId);
      if (command && !validNote(command.text))
        return { notes: [], status: "No change. Use one line of up to 200 characters." };
      const cached = cache.get(botId);
      if (!command && cached) return { notes: cached.map((n) => n.text) };
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // Hex also separates case-distinct ids on a case-insensitive Mac volume.
      const base = path.join(stateDir, "bot-memories", Hex.encode(new TextEncoder().encode(botId)));
      if (!command && !(yield* fs.exists(base))) return { notes: [] };
      return yield* lock.withPermits(1)(
        Effect.gen(function* () {
          cache.delete(botId);
          const root = yield* fs.realPath(stateDir);
          if (command) yield* fs.makeDirectory(base, { recursive: true, mode: 0o700 });
          const home = yield* fs.realPath(base);
          if (home !== path.join(root, path.relative(stateDir, base))) return unavailable;
          const directory = path.join(home, ".obelisk", "memories");
          const notes = yield* activeNotes(home, directory);
          if (!notes) return unavailable;
          const finish = (status?: string): Memory => {
            if (cache.size >= BOT_LIMITS.profiles) cache.clear();
            cache.set(botId, notes);
            return { notes: notes.map((n) => n.text), ...(status ? { status } : {}) };
          };
          if (!command) return finish();
          const matches = notes.filter((n) => n.text === command.text);
          if (command.action === "forget") {
            const match = matches[0];
            if (!match || matches.length !== 1)
              return finish("No change. No unique exact active note matched.");
            const result = yield* runObeliskScript({
              home,
              operation: "--attune",
              trustedScript:
                "return forget({id:" +
                literal(match.id) +
                ',reason:"Archived at the explicit request of the Bot Home owner."});',
            });
            const confirmation = yield* archived(result);
            if (confirmation.id !== match.id || !confirmation.deleted_at) return unavailable;
            notes.splice(notes.indexOf(match), 1);
            return finish(
              "Archived the exact note in Obelisk. The original Markdown and chat history remain.",
            );
          }
          if (matches.length) return finish("That exact note is already active.");
          if (notes.length >= maxNotes)
            return finish("No change. The 12-note limit was reached. Ask which note to forget.");
          yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
          if ((yield* fs.realPath(directory)) !== directory) return unavailable;
          const file = yield* fs.makeTempFile({ directory, prefix: "note-", suffix: ".md" });
          yield* fs.writeFileString(file, command.text + "\n", { mode: 0o600 });
          const messageId = literal(message.id);
          const result = yield* runObeliskScript({
            home,
            operation: "--attune",
            trustedScript:
              "return remember({path:" +
              literal(file) +
              ',project:"t3-bot-home",session_id:' +
              literal("t3:" + message.threadId) +
              ",message_start:" +
              messageId +
              ",message_end:" +
              messageId +
              ',summary:"Private instruction explicitly approved by the Bot Home owner for future Home conversations. Use the exact wording from the referenced note only in this Bot Home."});',
          });
          const saved = yield* registered(result);
          if (saved.path !== file || !saved.id) return unavailable;
          notes.unshift({ id: saved.id, text: command.text });
          return finish("Saved the exact note in this Bot's private Obelisk memory.");
        }),
      );
    },
    Effect.orElseSucceed(() => unavailable),
  );
}
