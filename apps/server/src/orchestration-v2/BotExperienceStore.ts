import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { JAVASCRIPT_TRIM_WHITESPACE } from "./deferredCommandMessage.ts";

export interface BotExperienceQuery {
  readonly botId: string;
  readonly homeThreadId: ThreadId;
  readonly projectId?: ProjectId | undefined;
  /** Omit for automatic, recent context. Only explicit searches may receive native sources. */
  readonly query?: string;
}

export interface BotExperience {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly kind: "chat" | "task";
  readonly title: string;
  readonly question: string;
  readonly answer: string;
  readonly updatedAt: string;
  readonly status: string;
}

export interface BotExperienceSource {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly nativeId: string;
}

export interface BotExperienceResult {
  readonly allowed: boolean;
  readonly entries: readonly BotExperience[];
  readonly sources: readonly BotExperienceSource[];
}

const recentHours = 48;
const maxEntries = 10;
const maxSources = 20;
const nativeIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

type Row =
  | (BotExperience & { readonly nativeId: null })
  | BotExperienceSource
  | { readonly threadId: null };

// Keep the scope, snippets and native ownership proof in one SQLite snapshot.
// No raw provider input, context records, tool output or transcript leaves SQLite.
export const selectBotExperiences = Effect.fn("ProjectionStore.readBotExperiences")(function* (
  sql: SqlClient.SqlClient,
  input: BotExperienceQuery,
) {
  const history = input.query !== undefined;
  const query = input.query?.trim() ?? "";
  const now = yield* Clock.currentTimeMillis;
  const since = DateTime.formatIso(DateTime.makeUnsafe(now - recentHours * 3_600_000));
  const botId = sql`CASE WHEN json_valid(t.payload_json) THEN json_extract(t.payload_json, '$.bot.id') END`;
  const kind = sql`CASE WHEN json_valid(t.payload_json) THEN json_extract(t.payload_json, '$.bot.kind') END`;

  const local = (alias: "t" | "home" | "parent") => {
    const t = sql.literal(alias);
    return sql`
      ${t}.deleted_at IS NULL AND ${t}.archived_at IS NULL
      AND ${t}.thread_id NOT GLOB 'thread:import:*'
      AND json_extract(${t}.payload_json, '$.guestShare') IS NULL
      AND json_extract(${t}.payload_json, '$.linkOrigin') IS NULL
      AND json_extract(${t}.payload_json, '$.historyOrigin') IS NULL
      AND json_extract(${t}.payload_json, '$.handoff') IS NULL
      AND json_extract(${t}.payload_json, '$.launchedFrom') IS NULL
      AND json_extract(${t}.payload_json, '$.delegatedFrom') IS NULL
      AND json_extract(${t}.payload_json, '$.workflowRun') IS NULL
      AND json_extract(${t}.payload_json, '$.lineage.sideChat') IS NULL
      AND json_extract(${t}.payload_json, '$.lineage.workflowStep') IS NULL
    `;
  };
  const ownerThread = (alias: "t" | "home" | "parent") => {
    const t = sql.literal(alias);
    return sql`
      json_extract(${t}.payload_json, '$.createdBy') = 'user'
      AND json_extract(${t}.payload_json, '$.creationSource') IN ('web', 'mobile')
      AND json_extract(${t}.payload_json, '$.lineage.rootThreadId') = ${t}.thread_id
      AND json_extract(${t}.payload_json, '$.lineage.parentThreadId') IS NULL
      AND json_extract(${t}.payload_json, '$.lineage.relationshipToParent') IS NULL
      AND json_extract(${t}.payload_json, '$.forkedFrom') IS NULL
    `;
  };
  const plain = (alias: "question" | "answer" | "owner") => {
    const m = sql.literal(alias);
    const text = sql`json_extract(${m}.payload_json, '$.text')`;
    return sql`
      ${m}.streaming = 0
      AND json_array_length(${m}.payload_json, '$.attachments') = 0
      AND COALESCE(json_array_length(${m}.payload_json, '$.context.records'), 0) = 0
      AND json_extract(${m}.payload_json, '$.context.guest') IS NULL
      AND json_extract(${m}.payload_json, '$.scheduledTaskId') IS NULL
      AND json_extract(${m}.payload_json, '$.notification') IS NULL
      AND json_extract(${m}.payload_json, '$.linkedSender') IS NULL
      AND json_extract(${m}.payload_json, '$.idleCompaction') IS NULL
      AND json_extract(${m}.payload_json, '$.workflowScript') IS NULL
      AND json_extract(${m}.payload_json, '$.delegatedCompletion') IS NULL
      AND json_extract(${m}.payload_json, '$.askingProviderThreadId') IS NULL
      AND trim(${text}, ${JAVASCRIPT_TRIM_WHITESPACE}) <> ''
      AND ${text} NOT LIKE '%<t3_context%'
      AND ${text} NOT LIKE '%t3-context://%'
      AND ${text} NOT LIKE '%<tool_call%'
      AND ${text} NOT LIKE '%<system%'
      AND ${text} NOT LIKE '%<developer%'
      AND ${text} NOT LIKE '%<analysis%'
      AND ${text} NOT LIKE '%<think%'
      AND ${text} NOT LIKE '%Bot: % (revision %)%'
      AND instr(${text}, ${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT}) = 0
    `;
  };
  // @Bot uses an agent-authored child message. Follow its node back to the
  // original, local owner's explicit @, never an MCP worker's generated task.
  const verifiedMention = sql`
    r.ordinal = 1
    AND json_extract(question.payload_json, '$.createdBy') = 'agent'
    AND json_extract(question.payload_json, '$.creationSource') = 'server'
    AND json_extract(question.payload_json, '$.senderThreadId') = c.parent_id
    AND json_extract(question.payload_json, '$.context.botId') = ${input.botId}
    AND json_extract(question.payload_json, '$.context.botChat') IS NULL
    AND EXISTS (
      SELECT 1 FROM orchestration_v2_projection_nodes n
      JOIN orchestration_v2_projection_runs origin ON origin.run_id = n.run_id
      JOIN orchestration_v2_projection_messages owner
        ON owner.message_id = json_extract(origin.payload_json, '$.userMessageId')
      WHERE n.node_id = c.node_id AND n.kind = 'subagent' AND n.thread_id = c.parent_id
        AND origin.thread_id = c.parent_id AND origin.status = 'completed'
        AND owner.thread_id = c.parent_id AND owner.run_id = origin.run_id
        AND owner.role = 'user' AND ${plain("owner")}
        AND json_extract(owner.payload_json, '$.createdBy') = 'user'
        AND json_extract(owner.payload_json, '$.creationSource') IN ('web', 'mobile')
        AND json_extract(owner.payload_json, '$.senderThreadId') IS NULL
        AND json_extract(owner.payload_json, '$.context.botId') = ${input.botId}
        AND json_extract(owner.payload_json, '$.context.botChat') IS NULL
        AND json_extract(owner.payload_json, '$.context.botRevision') = json_extract(question.payload_json, '$.context.botRevision')
        AND trim(json_extract(owner.payload_json, '$.text'), ${JAVASCRIPT_TRIM_WHITESPACE}) = json_extract(question.payload_json, '$.text')
    )
  `;
  const direct = sql`
    json_extract(question.payload_json, '$.createdBy') = 'user'
    AND json_extract(question.payload_json, '$.creationSource') IN ('web', 'mobile')
    AND json_extract(question.payload_json, '$.senderThreadId') IS NULL
    AND (
      (json_extract(question.payload_json, '$.context.botId') IS NULL
        AND json_extract(question.payload_json, '$.context.botChat') IS NULL)
      OR (json_extract(question.payload_json, '$.context.botId') = ${input.botId}
        AND json_extract(question.payload_json, '$.context.botChat') = 'chat')
    )
  `;
  const snippet = (column: "question" | "answer", size: number) => {
    const raw = sql`json_extract(${sql.literal(column)}.payload_json, '$.text')`;
    const citation = sql`instr(lower(${raw}), '<oai-mem-citation>')`;
    const text = sql`CASE WHEN ${citation} > 0 THEN rtrim(substr(${raw}, 1, ${citation} - 1), ${JAVASCRIPT_TRIM_WHITESPACE}) ELSE ${raw} END`;
    if (!query) return sql`substr(${text}, 1, ${size})`;
    return sql`substr(${text}, max(1, instr(lower(${text}), lower(${query})) - 80), ${size})`;
  };

  const rows = yield* sql<Row>`
    WITH authorized AS MATERIALIZED (
      SELECT 1 FROM orchestration_v2_projection_threads home
      JOIN projection_projects hp ON hp.project_id = home.project_id AND hp.deleted_at IS NULL AND hp.archived_at IS NULL
      WHERE home.thread_id = ${input.homeThreadId} AND ${local("home")} AND ${ownerThread("home")}
        AND json_extract(home.payload_json, '$.bot.id') = ${input.botId}
        AND json_extract(home.payload_json, '$.bot.kind') = 'home'
    ), candidates AS MATERIALIZED (
      SELECT t.thread_id, t.title, t.project_id, t.provider_instance_id, t.active_provider_thread_id,
        ${kind} AS kind, parent.thread_id AS parent_id,
        json_extract(t.payload_json, '$.forkedFrom.nodeId') AS node_id
      FROM orchestration_v2_projection_threads t INDEXED BY orchestration_v2_projection_threads_bot_idx
      JOIN projection_projects project ON project.project_id = t.project_id AND project.deleted_at IS NULL AND project.archived_at IS NULL
      LEFT JOIN orchestration_v2_projection_threads parent
        ON parent.thread_id = json_extract(t.payload_json, '$.lineage.parentThreadId')
      WHERE ${local("t")} AND ${botId} IS NOT NULL AND ${botId} = ${input.botId}
        ${input.projectId === undefined ? sql`` : sql`AND t.project_id = ${input.projectId}`}
        AND ${kind} IN ('chat','task')
        AND EXISTS (SELECT 1 FROM authorized)
        AND t.title NOT LIKE '%Bot: % (revision %)%'
        AND t.title NOT LIKE '%<t3_context%'
        AND t.title NOT LIKE '%t3-context://%'
        AND t.title NOT LIKE '%<oai-mem-citation>%'
        AND (
          (${kind} = 'chat' AND ${ownerThread("t")})
          OR (${kind} = 'task' AND ${local("parent")} AND ${ownerThread("parent")}
            AND parent.project_id = t.project_id
            AND json_extract(t.payload_json, '$.createdBy') = 'agent'
            AND json_extract(t.payload_json, '$.creationSource') = 'server'
            AND json_extract(t.payload_json, '$.lineage.relationshipToParent') = 'subagent'
            AND json_extract(t.payload_json, '$.lineage.rootThreadId') = parent.thread_id
            AND json_extract(t.payload_json, '$.forkedFrom.type') = 'node')
        )
        ${history ? sql`` : sql`AND t.updated_at >= ${since}`}
      ORDER BY t.updated_at DESC, t.thread_id
      LIMIT ${history ? 100 : 50}
    ), turns AS MATERIALIZED (
      SELECT c.*, r.run_id, r.provider_thread_id, r.ordinal, r.completed_at, r.status,
        ${snippet("question", history ? 400 : 200)} AS question,
        ${snippet("answer", history ? 800 : 400)} AS answer
      FROM candidates c
      CROSS JOIN orchestration_v2_projection_runs r ON r.rowid IN (
        SELECT rowid FROM orchestration_v2_projection_runs recent
        WHERE recent.thread_id = c.thread_id ORDER BY recent.ordinal DESC LIMIT ${history ? 20 : 1}
      )
      CROSS JOIN orchestration_v2_projection_messages question
        ON question.message_id = json_extract(r.payload_json, '$.userMessageId')
      CROSS JOIN orchestration_v2_projection_turn_items item ON item.rowid = (
        SELECT i.rowid FROM orchestration_v2_projection_turn_items i
        WHERE i.run_id = r.run_id AND i.parent_item_id IS NULL AND i.type = 'assistant_message'
          AND i.status = 'completed' AND json_extract(i.payload_json, '$.delivery') IS NULL
          AND COALESCE(json_extract(i.payload_json, '$.phase'), 'final_answer') = 'final_answer'
        ORDER BY i.ordinal DESC LIMIT 1
      )
      CROSS JOIN orchestration_v2_projection_messages answer
        ON answer.message_id = json_extract(item.payload_json, '$.messageId')
      WHERE r.status = 'completed' AND r.completed_at IS NOT NULL
        ${history ? sql`` : sql`AND r.completed_at >= ${since}`}
        AND r.provider_instance_id = c.provider_instance_id
        AND json_extract(r.payload_json, '$.modelSelection.instanceId') = r.provider_instance_id
        AND json_extract(r.payload_json, '$.restartContinuationOfRunId') IS NULL
        AND json_extract(r.payload_json, '$.manualContinuationOfRunId') IS NULL
        AND json_extract(r.payload_json, '$.usageLimitContinuationOfRunId') IS NULL
        AND json_extract(r.payload_json, '$.sourcePlanRef') IS NULL
        AND json_extract(r.payload_json, '$.contextHandoffId') IS NULL
        AND json_extract(r.payload_json, '$.delegatedCompletion') IS NULL
        AND json_extract(r.payload_json, '$.outputSchema') IS NULL
        AND question.thread_id = c.thread_id AND question.run_id = r.run_id
        AND question.role = 'user' AND ${plain("question")}
        AND ltrim(json_extract(question.payload_json, '$.text'), ${JAVASCRIPT_TRIM_WHITESPACE}) NOT LIKE '/%'
        AND ((c.kind = 'chat' AND ${direct}) OR (c.kind = 'task' AND ${verifiedMention}))
        AND item.thread_id = c.thread_id AND item.provider_thread_id IS r.provider_thread_id
        AND json_extract(item.payload_json, '$.streaming') = 0
        AND NOT COALESCE(json_extract(item.payload_json, '$.textOmitted'), 0)
        AND COALESCE(json_array_length(item.payload_json, '$.attachments'), 0) = 0
        AND answer.thread_id = c.thread_id AND answer.run_id = r.run_id
        AND answer.role = 'assistant' AND ${plain("answer")}
        AND json_extract(answer.payload_json, '$.senderThreadId') IS NULL
        AND json_extract(answer.payload_json, '$.text') = json_extract(item.payload_json, '$.text')
        AND json_extract(answer.payload_json, '$.createdBy') = 'agent'
        AND json_extract(answer.payload_json, '$.creationSource') = 'provider'
    ), entries AS (
      SELECT thread_id AS threadId, project_id AS projectId, kind, substr(title,1,120) AS title,
        question, answer, completed_at AS updatedAt, status, NULL AS nativeId
      FROM turns
      WHERE question <> '' AND answer <> ''
        AND (instr(lower(question), lower(${query})) OR instr(lower(answer), lower(${query})))
      ORDER BY completed_at DESC, thread_id, ordinal DESC LIMIT ${maxEntries}
    )
    SELECT * FROM entries
    ${history ? nativeSources(sql) : sql``}
    UNION ALL SELECT NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL FROM authorized
  `;
  let allowed = false;
  const entries: BotExperience[] = [];
  const sources: BotExperienceSource[] = [];
  for (const row of rows) {
    if (row.threadId === null) {
      allowed = true;
    } else if (row.nativeId === null) {
      const { nativeId: _, ...entry } = row;
      entries.push(entry);
    } else if (nativeIdPattern.test(row.nativeId)) {
      sources.push({
        threadId: row.threadId,
        projectId: row.projectId,
        title: row.title,
        nativeId: row.nativeId,
      });
    }
  }
  return { allowed, entries, sources } satisfies BotExperienceResult;
});

// A native transcript is broader than a single matching exchange. Require every
// ordinal to have passed the same owner checks, one uninterrupted local provider,
// and no other record for that ID, including archived or differently owned ones.
function nativeSources(sql: SqlClient.SqlClient) {
  const native = sql`CASE WHEN json_valid(p.payload_json) THEN json_extract(p.payload_json, '$.nativeThreadRef.nativeId') END`;
  return sql`
    UNION ALL
    SELECT thread_id, project_id, NULL, title, NULL, NULL, NULL, NULL, native_id FROM (
      WITH possible AS MATERIALIZED (
        SELECT t.thread_id, t.project_id, substr(t.title,1,120) AS title, ${native} AS native_id, max(t.completed_at) AS updated_at
        FROM turns t
        CROSS JOIN orchestration_v2_projection_provider_threads p
          ON p.provider_thread_id = t.provider_thread_id AND p.thread_id = t.thread_id
        -- Recovery may reuse the provider row for a different native session.
        CROSS JOIN orchestration_v2_projection_run_attempts a
          ON a.run_id = t.run_id AND a.attempt_ordinal = 1
        WHERE p.driver = 'codex' AND p.provider_instance_id = t.provider_instance_id
          AND a.thread_id = t.thread_id AND a.provider_thread_id = p.provider_thread_id
          AND a.provider_instance_id = p.provider_instance_id AND a.status = 'completed'
          AND json_extract(a.payload_json, '$.reason') = 'initial'
          AND json_extract(a.payload_json, '$.nativeThreadId') = ${native}
          AND p.owner_node_id IS NULL AND p.status <> 'archived'
          AND p.provider_thread_id = t.active_provider_thread_id
          AND json_extract(p.payload_json, '$.appThreadId') = t.thread_id
          AND json_extract(p.payload_json, '$.nativeThreadRef.driver') = 'codex'
          AND json_extract(p.payload_json, '$.nativeThreadRef.strength') = 'strong'
          AND json_extract(p.payload_json, '$.forkedFrom') IS NULL
          AND json_array_length(p.payload_json, '$.handoffIds') = 0
          AND p.first_run_ordinal = 1 AND ${native} IS NOT NULL
        GROUP BY t.thread_id
        HAVING count(*) = max(t.ordinal) AND max(t.ordinal) = p.last_run_ordinal
          AND count(*) = (SELECT count(*) FROM orchestration_v2_projection_runs all_runs WHERE all_runs.thread_id = t.thread_id)
          AND count(*) = (SELECT count(*) FROM orchestration_v2_projection_run_attempts attempts WHERE attempts.thread_id = t.thread_id)
          AND count(*) = (SELECT count(*) FROM orchestration_v2_projection_messages m WHERE m.thread_id = t.thread_id AND m.role = 'user')
          AND 1 = (SELECT count(*) FROM orchestration_v2_projection_provider_threads all_providers WHERE all_providers.thread_id = t.thread_id)
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_provider_turns v
            WHERE v.thread_id = t.thread_id
              AND (v.provider_thread_id <> t.provider_thread_id
                OR json_extract(v.payload_json, '$.nativeThreadRef.nativeId') <> ${native}
                OR json_extract(v.payload_json, '$.nativeThreadRef.driver') <> 'codex'
                OR json_extract(v.payload_json, '$.promptDropped') = 1)
          )
        ORDER BY updated_at DESC, t.thread_id LIMIT ${maxSources}
      )
      SELECT * FROM possible WHERE native_id IN (
        SELECT lower(trim(${native})) FROM orchestration_v2_projection_provider_threads p
          INDEXED BY orchestration_v2_projection_provider_threads_native_id_idx
        WHERE ${native} IS NOT NULL AND lower(trim(${native})) IN (SELECT native_id FROM possible)
        GROUP BY lower(trim(${native})) HAVING count(*) = 1
      ) ORDER BY updated_at DESC, thread_id
    )
  `;
}
