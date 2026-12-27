import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { readObeliskRecall, runObeliskScript } from "./ObeliskRecall.ts";

// The CLI and fixture executables use Unix paths and shebangs.
const unix = it.live.skipIf(HostProcess.Platform.defaultValue() === "win32");
const ref = (i: number) => ({
  nativeId: "01a22222-2222-7222-a222-22222222222" + i,
  threadId: ThreadId.make("thread-" + i),
});
const timestamp = "2026-11-28T12:30:03Z";
const layout = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-recall-test-" });
  const bin = path.join(home, ".local", "bin");
  const cli = path.join(bin, "obelisk");
  const active = path.join(home, ".codex", "sessions", "2026", "11", "28");
  const archive = path.join(home, ".codex", "archived_sessions");
  for (const dir of [bin, active, archive]) yield* fs.makeDirectory(dir, { recursive: true });
  yield* fs.symlink(yield* HostProcess.ExecutablePath, path.join(bin, "node"));
  const rollout = (i: number, dir = active) =>
    path.join(dir, "rollout-2026-11-28T12-29-52-" + ref(i).nativeId + ".jsonl");
  const install = (script: string) =>
    fs.writeFileString(cli, "#!/usr/bin/env node\n" + script, { mode: 0o700 });
  const read = (ids: readonly number[], query: string) =>
    readObeliskRecall(ids.map(ref), query).pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
    );
  return { home, cli, fs, rollout, archive, install, read };
});

// Stand in for Obelisk's read-only helpers. Run the exact query over only the
// synthetic files copied into the child HOME, and record that HOME for cleanup checks.
const fakeCli = String.raw`
const fs = require("node:fs");
const path = require("node:path");
if (process.argv[2] !== "--query" || process.env.CODEX_HOME || process.env.USER) process.exit(1);
const dir = path.join(process.env.HOME, ".codex", "sessions");
const sessions = fs.readdirSync(dir).map(name => ({
  id: "codex:"+name.slice(-42,-6), source: "codex", jsonl_path: path.join(dir,name),
}));
fs.writeFileSync(__filename+".marker", process.env.HOME+"\n"+process.argv[3]+"\n"+sessions.length);
const script = fs.readFileSync(process.argv[3], "utf8");
const output = require("node:vm").runInNewContext("(function(){"+script+"})()", {
  sessions: () => sessions,
  messages: opts => {
    if (opts.agentId !== null || opts.includeMeta !== false || opts.includeInactive !== false ||
        opts.contentTypes.join(",") !== "text" || opts.limit > 500) throw Error("unsafe scope");
    const file = sessions.find(s => s.id === opts.sessionId).jsonl_path;
    return { messages: JSON.parse(fs.readFileSync(file, "utf8")) };
  }
});
process.stdout.write(JSON.stringify(output));
`;

unix("returns only matching visible assistant text, mapped to its authorized thread", () =>
  Effect.gen(function* () {
    const { cli, fs, rollout, archive, install, read } = yield* layout;
    const query = "设计');throw Error(1);//";
    const message = {
      timestamp,
      text: query + " OK",
      role: "assistant",
      content_type: "text",
      visibility: "visible",
      is_meta: 0,
    };
    yield* install(fakeCli);
    yield* fs.writeFileString(
      rollout(1),
      JSON.stringify([
        { ...message, text: message.text + "<oai-mem-citation>private</oai-mem-citation>" },
        message,
        ...[
          { role: "user" },
          { role: "system" },
          { is_meta: 1 },
          { visibility: "inactive" },
          { content_type: "thinking" },
          { content_type: "tool_result" },
        ].map((fields) => ({ ...message, text: query + " private", ...fields })),
        { ...message, text: "<t3_context>" + query },
      ]),
    );
    yield* fs.writeFileString(
      rollout(2, archive),
      JSON.stringify([{ ...message, text: query + " archive", timestamp: "2026-12-01T00:00:00Z" }]),
    );
    yield* fs.writeFileString(
      rollout(3),
      JSON.stringify([{ ...message, text: query + " unrelated" }]),
    );
    yield* fs.symlink(rollout(3), rollout(4));
    yield* fs.writeFileString(rollout(5), "x".repeat(4 * 1024 * 1024 + 1));
    assert.deepEqual(yield* read([1, 2, 4, 5], query), [
      { threadId: ref(2).threadId, text: query + " archive", timestamp: "2026-12-01T00:00:00Z" },
      { threadId: ref(1).threadId, text: message.text, timestamp },
    ]);
    const [home, script, count] = (yield* fs.readFileString(cli + ".marker")).split("\n");
    assert.equal(count, "2");
    assert.isFalse(yield* fs.exists(home!));
    assert.isFalse(yield* fs.exists(script!));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

unix("fails closed on unavailable CLI, ambiguous IDs, unrelated rows and invalid output", () =>
  Effect.gen(function* () {
    const { home, cli, fs, rollout, install, read } = yield* layout;
    yield* fs.writeFileString(rollout(1), "[]");
    assert.deepEqual(yield* read([1], "foo"), []);
    yield* install(fakeCli);
    assert.deepEqual(
      yield* readObeliskRecall(
        [
          ref(1),
          { ...ref(1), threadId: ref(2).threadId },
          { ...ref(1), nativeId: "../" + ref(1).nativeId },
        ],
        "foo",
      ).pipe(Effect.provideService(HostProcess.HomeDirectory, home)),
      [],
    );
    assert.isFalse(yield* fs.exists(cli + ".marker"));
    for (const script of [
      'console.log("x".repeat(25000))',
      'console.log("old CLI")',
      'console.log(JSON.stringify([{sessionId:"codex:' +
        ref(2).nativeId +
        '",text:"foo",timestamp:"' +
        timestamp +
        '"}]))',
    ]) {
      yield* install(script);
      assert.deepEqual(yield* read([1], "foo"), []);
    }
    assert.isNull(
      yield* runObeliskScript({ home, operation: "--query", trustedScript: "return [];" }).pipe(
        Effect.provideService(HostProcess.HomeDirectory, home),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

unix("cancelling a query discards both the staged transcript and script", () =>
  Effect.gen(function* () {
    const { fs, rollout, install, read } = yield* layout;
    yield* fs.writeFileString(rollout(1), "[]");
    yield* install("setInterval(()=>{},1000)");
    const native = yield* ChildProcessSpawner.ChildProcessSpawner;
    const launched = yield* Deferred.make<{ home: string; tmp: string }>();
    const watch = ChildProcessSpawner.make((cmd) =>
      Effect.tap(native.spawn(cmd), () => {
        const env = cmd._tag === "StandardCommand" ? cmd.options.env : undefined;
        return Deferred.succeed(launched, { home: String(env?.HOME), tmp: String(env?.TMPDIR) });
      }),
    );
    const fiber = yield* read([1], "test").pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, watch),
      Effect.forkScoped,
    );
    const { home, tmp } = yield* Deferred.await(launched);
    assert.isTrue(yield* fs.exists(home));
    assert.isTrue(yield* fs.exists(tmp));
    yield* Fiber.interrupt(fiber);
    assert.isFalse(yield* fs.exists(home));
    assert.isFalse(yield* fs.exists(tmp));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

unix("queries a synthetic Codex rollout with the installed Obelisk CLI", (ctx) =>
  Effect.gen(function* () {
    const executable = (yield* HostProcess.Environment).T3_TEST_OBELISK_CLI;
    if (!executable) return ctx.skip("Set T3_TEST_OBELISK_CLI to test Obelisk 0.3.1.");
    const { cli, fs, rollout, read } = yield* layout;
    yield* fs.symlink(executable, cli);
    yield* fs.writeFileString(
      rollout(1),
      [
        {
          type: "session_meta",
          payload: {
            id: ref(1).nativeId,
            cwd: "/tmp/demo",
            timestamp,
            originator: "codex_cli_rs",
            source: "cli",
          },
        },
        { type: "event_msg", payload: { type: "user_message", message: "测试 private" } },
        { type: "event_msg", payload: { type: "agent_message", message: "测试 answer" } },
      ]
        .map((line) => JSON.stringify({ timestamp, ...line }))
        .join("\n") + "\n",
    );
    assert.deepEqual(yield* read([1], "测试"), [
      { threadId: ref(1).threadId, text: "测试 answer", timestamp },
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
