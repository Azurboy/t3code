import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import { openMediaFile } from "../assets/MediaFile.ts";

interface SessionRef {
  readonly threadId: ThreadId;
  readonly nativeId: string;
}

interface RecallHit {
  readonly threadId: ThreadId;
  readonly timestamp: string;
  readonly text: string;
}

const codexId = /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const rollout = /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([a-f0-9-]{36})\.jsonl$/;
const maxSessions = 6;
const maxFileBytes = 4 * 1024 * 1024;
const maxTotalBytes = 12 * 1024 * 1024;
const maxHits = 6;
const maxChars = 360;
const decodeResults = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        sessionId: Schema.String,
        timestamp: Schema.String.check(
          Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/),
        ),
        text: Schema.String.check(Schema.isMaxLength(maxChars)),
      }),
    ).check(Schema.isMaxLength(maxHits)),
  ),
);

// Obelisk executes --query as JavaScript. Only decimal Unicode code points can vary
// in this program. Literal substring matching also works for unsegmented Chinese.
const queryScript = (query: string) =>
  "const needle = String.fromCodePoint(" +
  Array.from(query, (c) => c.codePointAt(0)).join(",") +
  ");\n" +
  String.raw`
const hits = [];
for (const session of sessions({ source: "codex", limit: ${maxSessions} })) {
  if (session.is_invoking || session.source !== "codex" || !session.id.startsWith("codex:") ||
      !session.jsonl_path?.endsWith("-" + session.id.slice(6) + ".jsonl")) continue;
  const page = messages({ sessionId: session.id, agentId: null, contentTypes: ["text"],
    includeMeta: false, includeInactive: false, limit: 500 });
  for (const m of page?.messages ?? []) {
    if (m.role !== "assistant" || m.visibility !== "visible" || m.content_type !== "text" ||
        m.is_meta !== 0 || !m.timestamp || typeof m.text !== "string") continue;
    const body = m.text.split("<oai-mem-citation>", 1)[0].trim();
    if (/<(?:t3_context|think|analysis|system|developer|tool_call)\b/i.test(body)) continue;
    const index = body.toLowerCase().indexOf(needle);
    if (index < 0) continue;
    const start = Math.max(0, index - 90);
    hits.push({ sessionId: session.id, timestamp: m.timestamp, text: body.slice(start, start + ${maxChars}) });
  }
}
const seen = new Set();
return hits.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
  .filter(hit => !seen.has(hit.text) && seen.add(hit.text)).slice(0, ${maxHits});
`;

const stageFile = Effect.fn("ObeliskRecall.stageFile")(
  function* (source: string, target: string, budget: number) {
    // Pin the regular file (including parent path checks) and bound reads even if it grows.
    const file = yield* openMediaFile(source);
    if (
      !file ||
      file.info.nlink !== 1n ||
      file.info.size <= 0n ||
      file.info.size > BigInt(budget)
    ) {
      return 0;
    }
    const bytes = Buffer.alloc(Number(file.info.size));
    const { bytesRead } = yield* Effect.tryPromise({
      try: () => file.handle.read(bytes, 0, bytes.length, 0),
      catch: () => "UnreadableRollout" as const,
    });
    if (bytesRead !== bytes.length) return 0;
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFile(target, bytes, { mode: 0o600, flag: "wx" });
    return bytesRead;
  },
  Effect.scoped,
  Effect.orElseSucceed(() => 0),
);

// Server-only. Callers own the isolated HOME and supply a trusted program, never
// a script or directory provided by an agent. Discard the script on all exits.
export const runObeliskScript = Effect.fn("ObeliskRecall.runScript")(
  function* (input: {
    readonly home: string;
    readonly operation: "--query" | "--attune";
    readonly trustedScript: string;
  }) {
    if ((yield* HostProcess.Platform) === "win32") return null;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    if (!path.isAbsolute(input.home)) return null;
    const home = yield* fs.realPath(yield* HostProcess.HomeDirectory);
    const isolated = yield* fs.realPath(input.home);
    if (isolated === home) return null;
    const bin = path.join(home, ".local", "bin");
    const cli = path.join(bin, "obelisk");
    const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-obelisk-cli-" });
    const script = path.join(tmp, "script.mjs");
    yield* fs.writeFileString(script, input.trustedScript, { mode: 0o600 });
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make(cli, [input.operation, script], {
        env: {
          HOME: isolated,
          TMPDIR: tmp,
          PATH: bin + ":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
        },
        extendEnv: false,
        cwd: tmp,
        shell: false,
        stdin: "ignore",
        stderr: "ignore",
        forceKillAfter: "500 millis",
      }),
    );
    const [out, code] = yield* Effect.all(
      [collectUint8StreamText({ stream: child.stdout, maxBytes: 24 * 1024 }), child.exitCode],
      { concurrency: "unbounded" },
    );
    return code === 0 && !out.truncated && !out.invalidUtf8 ? out.text : null;
  },
  Effect.scoped,
  Effect.timeout("8 seconds"),
  Effect.orElseSucceed(() => null),
);

// Only caller-authorized local Codex sessions. Obelisk automatically indexes every
// provider under HOME, so run it in a disposable home without any inherited config.
export const readObeliskRecall = Effect.fn("ObeliskRecall.read")(
  function* (refs: readonly SessionRef[], query: string) {
    const hits: RecallHit[] = [];
    const needle = query.trim().toLowerCase();
    if (
      !needle ||
      needle.length > 128 ||
      !refs.length ||
      (yield* HostProcess.Platform) === "win32"
    ) {
      return hits;
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.realPath(yield* HostProcess.HomeDirectory);
    const bin = path.join(home, ".local", "bin");
    const cli = path.join(bin, "obelisk");
    if (!(yield* fs.exists(cli))) return hits;
    const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-obelisk-" });
    const staged = path.join(tmp, ".codex", "sessions");
    yield* fs.makeDirectory(staged, { recursive: true });
    const allowed = new Map<string, ThreadId>();
    const listings = new Map<string, readonly string[]>();
    let budget = maxTotalBytes;
    for (const { nativeId, threadId } of refs.slice(0, maxSessions)) {
      const sessionId = "codex:" + nativeId;
      if (
        !codexId.test(nativeId) ||
        allowed.has(sessionId) ||
        refs.some((r) => r.nativeId === nativeId && r.threadId !== threadId)
      ) {
        continue;
      }
      // Codex UUIDv7 encodes the creation time. Check just the date and timezone
      // neighbors, plus the flat archive, never a recursive walk of the user's home.
      const ms = Number.parseInt(nativeId.slice(0, 13).replace("-", ""), 16);
      const dirs = [0, -1, 1].map((offset) =>
        path.join(
          home,
          ".codex",
          "sessions",
          ...DateTime.formatIsoDateUtc(DateTime.makeUnsafe(ms + offset * 86400000)).split("-"),
        ),
      );
      dirs.push(path.join(home, ".codex", "archived_sessions"));
      for (const dir of dirs) {
        if (!listings.has(dir)) {
          const physical = yield* fs.realPath(dir).pipe(Effect.orElseSucceed(() => null));
          listings.set(
            dir,
            physical === dir
              ? yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []))
              : [],
          );
        }
        const name = listings.get(dir)?.find((n) => rollout.exec(n)?.[1] === nativeId);
        if (!name) continue;
        const count = yield* stageFile(
          path.join(dir, name),
          path.join(staged, name),
          Math.min(maxFileBytes, budget),
        );
        if (count > 0) {
          allowed.set(sessionId, threadId);
          budget -= count;
        }
        break;
      }
    }
    if (!allowed.size) return hits;
    const output = yield* runObeliskScript({
      home: tmp,
      operation: "--query",
      trustedScript: queryScript(needle),
    });
    if (!output) return hits;
    for (const { sessionId, text, timestamp } of yield* decodeResults(output)) {
      const threadId = allowed.get(sessionId);
      if (
        threadId &&
        Number.isFinite(Date.parse(timestamp)) &&
        text.toLowerCase().includes(needle) &&
        !hits.some((hit) => hit.text === text)
      ) {
        hits.push({ threadId, text, timestamp });
      }
    }
    return hits;
  },
  Effect.scoped,
  Effect.timeout("8 seconds"),
  Effect.orElseSucceed((): readonly RecallHit[] => []),
);
