import type { SqlClient, Statement } from "effect/unstable/sql"
import { CALL_CHANGE_SQL } from "../schema/run-change.js"

export const callChange = (sql: SqlClient.SqlClient): Statement.Fragment =>
  sql.literal(CALL_CHANGE_SQL)
