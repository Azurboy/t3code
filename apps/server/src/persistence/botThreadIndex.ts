import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The sidebar requires this index, but recording it as a migration would
// prevent the upstream CLI from opening the same home.
export const ensureBotThreadIndex = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_bot_idx
    ON orchestration_v2_projection_threads(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.bot.id') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.bot.kind') END,
      thread_id
    )
    WHERE deleted_at IS NULL AND archived_at IS NULL
      AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.bot.id') END) IS NOT NULL
  `;
});
