import { countOf } from "@arden-hq/std/count"
import { sha256Base64Url } from "@arden-hq/std/hash"
import { Effect, Schema } from "effect"

import { encodeOpaque } from "../lib/opaque-ref.js"
import { defineServerTool, type ServerTool } from "./define.js"
import {
  connectedAccountEmails,
  defaultStr,
  optStr,
  optionalAccountRefSchema,
  requiredAccountRefSchema,
  strField,
  type GoogleToolConnections
} from "./google-accounts.js"
import {
  DOCS_API,
  DRIVE_API,
  DRIVE_FILE_KIND,
  MAX_DOCUMENT_CHARS,
  SEARCH_MIME_QUERY,
  SHEETS_API,
  decodePageRef,
  docsDocument,
  documentImagesForModel,
  documentTabs,
  documentText,
  documentUrl,
  driveFileKind,
  escapeDriveQuery,
  fileRef,
  namedFile,
  parseFileRef,
  readCursor,
  spreadsheetUrl
} from "./google-drive-support.js"
import {
  MAX_FOUND_SOURCES,
  decodeGoogle,
  googleReadMeta,
  googleWriteMeta,
  jsonInit,
  makeGoogleClient,
  optB,
  optS,
  urlWith
} from "./google-request.js"
import { passage } from "./source-passage.js"
import { toolRefusal } from "./tool-failure.js"
import { defaultInt, enc, opt, params } from "./tool-kit.js"

const driveDecoder = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, label: string) =>
  decodeGoogle(schema, { service: "google_drive", label })

const docsBatchUpdate = driveDecoder(
  Schema.Struct({
    replies: opt(
      Schema.Array(
        Schema.Struct({
          replaceAllText: opt(Schema.Struct({ occurrencesChanged: opt(Schema.Number) }))
        })
      )
    )
  }),
  "document update"
)
const fileList = driveDecoder(
  Schema.Struct({
    files: opt(
      Schema.Array(
        Schema.Struct({
          id: Schema.NonEmptyString,
          name: Schema.NonEmptyString,
          mimeType: Schema.NonEmptyString,
          size: optS,
          modifiedTime: optS,
          webViewLink: optS
        })
      )
    ),
    nextPageToken: optS,
    incompleteSearch: optB
  }),
  "file list"
)
const createdDocument = driveDecoder(
  Schema.Struct({ documentId: Schema.NonEmptyString, title: optS }),
  "document"
)
const createdSpreadsheet = driveDecoder(
  Schema.Struct({
    spreadsheetId: Schema.NonEmptyString,
    spreadsheetUrl: optS,
    properties: opt(Schema.Struct({ title: optS }))
  }),
  "spreadsheet"
)
const sheetRange = driveDecoder(
  Schema.Struct({
    range: optS,
    values: opt(Schema.Array(Schema.Array(Schema.Unknown)))
  }),
  "sheet range"
)
const sheetUpdate = driveDecoder(
  Schema.Struct({
    updatedRange: optS,
    updates: opt(Schema.Struct({ updatedRange: optS }))
  }),
  "sheet update"
)

const DOC_REF_DESC =
  "Google Docs URL, raw document id, or exact account-qualified document_ref returned by a Drive tool. A URL or raw id works only while one Drive account is connected."
const SHEET_REF_DESC =
  "Google Sheets URL, raw spreadsheet id, or exact account-qualified spreadsheet_ref returned by a Drive tool. A URL or raw id works only while one Drive account is connected."

const SheetWriteStandardSchema = params({
  spreadsheet_ref: strField(SHEET_REF_DESC, 3, 2_048),
  range: strField(
    "A1 target range for drive_update_sheet, or table range used to place rows for drive_append_sheet_rows.",
    1,
    1_024
  ),
  values: Schema.Array(
    Schema.Array(Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Null]))
  )
    .annotate({
      description:
        "Row-major matrix of strings, numbers, booleans, or null values, from 1 to 10,000 rows."
    })
    .check(Schema.isMinLength(1), Schema.isMaxLength(10_000)),
  value_input_option: enc(
    Schema.Literals(["RAW", "USER_ENTERED"] as const).pipe(
      Schema.withDecodingDefault(Effect.succeed("USER_ENTERED" as const))
    ),
    "USER_ENTERED parses values like the Sheets UI; RAW stores supplied values directly. Defaults to USER_ENTERED."
  )
})

const driveWriteMeta = (display_name: string, approval_preview: string, destructive: boolean) =>
  googleWriteMeta("google_drive", display_name, approval_preview, {
    concurrency_group: "drive_write",
    destructive
  })

export const makeDriveTools = ({
  google
}: {
  readonly google: GoogleToolConnections
}): ReadonlyArray<ServerTool> => {
  const call = makeGoogleClient(google, "google_drive")
  const emails = connectedAccountEmails(google, "google_drive")
  const CreateParametersSchema = params({
    account_ref: requiredAccountRefSchema(
      "google_drive",
      "Connected Google Drive account id or email.",
      emails
    ),
    title: strField("Title for the new file, from 1 to 1,024 characters.", 1, 1_024)
  })
  const driveSource = (
    kind: "doc" | "sheet",
    ref: string,
    title: string,
    use: "found" | "read",
    href: string,
    extra?: { readonly at?: string; readonly excerpt?: string }
  ) => ({ provider: "drive" as const, kind, ref, title, use, href, ...extra })

  const fetchDoc = async (documentRef: string, signal: AbortSignal) => {
    const ref = parseFileRef(documentRef)
    const response = await call(
      urlWith(`${DOCS_API}/${encodeURIComponent(ref.id)}`, { includeTabsContent: "true" }),
      ref.accountRef,
      signal
    )
    return { ref, account: response.account.email, document: docsDocument(response.value) }
  }
  const createTool = (spec: {
    readonly name: string
    readonly summary: string
    readonly description: string
    readonly displayName: string
    readonly preview: string
    readonly url: string
    readonly body: (title: string) => unknown
    readonly refKey: "document_ref" | "spreadsheet_ref"
    readonly decode: (
      value: unknown,
      fallbackTitle: string
    ) => {
      readonly id: string
      readonly title: string
      readonly url: string
    }
  }) =>
    defineServerTool({
      name: spec.name,
      summary: spec.summary,
      discovery: { group: "drive" },
      description: spec.description,
      parameters: CreateParametersSchema,
      metadata: driveWriteMeta(spec.displayName, spec.preview, false),
      execute: async (input, ctx, effects) => {
        const response = await call(spec.url, input.account_ref, ctx.signal, {
          init: jsonInit("POST", spec.body(input.title)),
          effects
        })
        const created = spec.decode(response.value, input.title)
        await effects.created({
          source: "google_drive",
          objectId: created.id,
          title: created.title,
          href: created.url
        })
        const ref = fileRef(response.account.email, created.id)
        return {
          result: `Created ${input.title}: ${created.url}\nReference: ${ref}`,
          preview: `Created ${input.title}`,
          data: { [spec.refKey]: ref, url: created.url }
        }
      }
    })
  return [
    defineServerTool({
      name: "drive_search",
      summary: "Searches your Google Drive.",
      discovery: { group: "drive" },
      description:
        "Search non-trashed files and folders in My Drive and files shared with the user, by name or indexed content, newest modified first. Shared drives are not searched. Returns metadata and file_ref values for the Drive read, edit, download and share tools.",
      parameters: params({
        query: defaultStr(
          "Text contained in the file name or indexed content. Empty lists recent Drive files. Defaults to empty.",
          "",
          0,
          1_024
        ),
        kind: enc(
          Schema.Literals(["any", "document", "spreadsheet"] as const).pipe(
            Schema.withDecodingDefault(Effect.succeed("any" as const))
          ),
          "File type to return. Any includes every file type and folders. Defaults to any."
        ),
        limit: defaultInt("Maximum files per page, from 1 to 100. Defaults to 25.", 25, {
          min: 1,
          max: 100
        }),
        account_ref: optionalAccountRefSchema("google_drive", emails),
        page_ref: optStr(
          "Opaque next_page_ref from drive_search. Reuse it with the same query, kind, limit, and account_ref.",
          1,
          8_192
        )
      }),
      metadata: googleReadMeta(
        "google_drive",
        "Search Google Drive",
        "Search connected Google Drive accounts.",
        { background: true }
      ),
      execute: async (input, ctx) => {
        const fingerprint = JSON.stringify({
          query: input.query,
          kind: input.kind,
          limit: input.limit
        })
        const page = decodePageRef(input.page_ref, fingerprint, input.account_ref)
        const mimeQuery = SEARCH_MIME_QUERY[input.kind]
        const escaped = escapeDriveQuery(input.query)
        const textQuery =
          input.query === ""
            ? ""
            : ` and (name contains '${escaped}' or fullText contains '${escaped}')`
        const response = await call(
          urlWith(DRIVE_API, {
            q: `trashed=false${mimeQuery === "" ? "" : ` and ${mimeQuery}`}${textQuery}`,
            spaces: "drive",
            orderBy: "modifiedTime desc",
            pageSize: String(input.limit),
            fields:
              "nextPageToken,incompleteSearch,files(id,name,mimeType,size,modifiedTime,webViewLink)",
            pageToken: page.token
          }),
          page.accountRef,
          ctx.signal
        )
        const body = fileList(response.value)
        const files = (body.files ?? []).map((file) => ({
          file_ref: fileRef(response.account.email, file.id),
          name: file.name,
          kind: driveFileKind(file.mimeType),
          mime_type: file.mimeType,
          byte_length: file.size ?? null,
          modified_at: file.modifiedTime ?? null,
          url: file.webViewLink ?? `https://drive.google.com/file/d/${file.id}/view`
        }))
        const nextPageRef =
          body.nextPageToken === undefined
            ? null
            : encodeOpaque({
                version: 1,
                fingerprint,
                account: response.account.email,
                token: body.nextPageToken
              })
        const lines =
          files.length === 0
            ? ["No matching Google Drive files."]
            : files.map((file) => `[${file.file_ref}] ${file.name} (${file.kind})`)
        if (nextPageRef !== null) lines.push(`Next page_ref: ${nextPageRef}`)
        if (body.incompleteSearch === true) lines.push("Google reported an incomplete search.")
        const source_refs = files
          .filter(
            (file) =>
              file.kind === DRIVE_FILE_KIND.document || file.kind === DRIVE_FILE_KIND.spreadsheet
          )
          .slice(0, MAX_FOUND_SOURCES)
          .map((file) =>
            driveSource(
              file.kind === DRIVE_FILE_KIND.document ? "doc" : "sheet",
              file.file_ref,
              file.name,
              "found",
              file.url,
              file.modified_at === null ? undefined : { at: file.modified_at }
            )
          )
        return {
          host: { source_refs },
          result: lines.join("\n"),
          preview: `${countOf(files.length, "file")}`,
          data: {
            account_ref: response.account.email,
            files,
            next_page_ref: nextPageRef,
            incomplete_search: body.incompleteSearch === true,
            source_refs
          }
        }
      }
    }),
    defineServerTool({
      name: "drive_list_doc_tabs",
      summary: "Lists the tabs in a Google Doc.",
      discovery: { group: "drive" },
      description:
        "List a Google Doc's tab hierarchy and exact tab_id values without returning document text. Use drive_read_doc with a tab_id to read one tab.",
      parameters: params({ document_ref: strField(DOC_REF_DESC, 3, 2_048) }),
      metadata: googleReadMeta(
        "google_drive",
        "List Google Doc Tabs",
        "List this Google Doc's tabs.",
        { background: true }
      ),
      execute: async (input, ctx) => {
        const { ref, account, document } = await fetchDoc(input.document_ref, ctx.signal)
        const tabs = documentTabs(document).map((tab) => ({
          tab_id: tab.id,
          title: tab.title,
          index: tab.index,
          parent_tab_id: tab.parentId,
          depth: tab.depth,
          path: tab.path
        }))
        const docRef = fileRef(account, ref.id)
        const source_refs = [
          driveSource("doc", docRef, document.title, "read", documentUrl(ref.id))
        ]
        return {
          host: { source_refs },
          result: tabs
            .map((t) => `${"  ".repeat(t.depth)}• ${t.path.join(" › ")} — tab_id: ${t.tab_id}`)
            .join("\n"),
          preview: `${countOf(tabs.length, "tab")}`,
          data: { document_ref: docRef, document_title: document.title, tabs, source_refs }
        }
      }
    }),
    defineServerTool({
      name: "drive_read_doc",
      summary: "Reads a Google Doc.",
      discovery: { group: "drive" },
      description:
        "Read text from all tabs of a Google Doc, or from one tab chosen with drive_list_doc_tabs. Returns 20,000 characters per call by default; pass next_cursor to read on. Only the first 200,000 characters can be read. Each placed image shows as a numbered [Image N] marker where it sits; where the model takes images, the images of the page read are attached after the text.",
      parameters: params({
        document_ref: strField(DOC_REF_DESC, 3, 2_048),
        tab_id: optStr(
          "Exact tab_id from drive_list_doc_tabs. Omit to combine all tabs in hierarchy order.",
          1,
          512
        ),
        cursor: optStr(
          "Opaque next_cursor from drive_read_doc. It is valid only for unchanged content and the same document_ref and tab_id.",
          1,
          8_192
        ),
        limit: defaultInt(
          "Maximum characters to return, from 1,000 to 100,000. Defaults to 20,000.",
          20_000,
          { min: 1_000, max: 100_000 }
        )
      }),
      metadata: googleReadMeta("google_drive", "Read Google Doc", "Read this Google Doc.", {
        background: true
      }),
      execute: async (input, ctx) => {
        const { ref, account, document } = await fetchDoc(input.document_ref, ctx.signal)
        const tabs = documentTabs(document)
        const selected =
          input.tab_id === undefined ? tabs : tabs.filter((tab) => tab.id === input.tab_id)
        if (selected.length === 0)
          throw toolRefusal("The Google Doc tab_id no longer exists.", "Tab not found")
        const read = documentText(selected, tabs.length > 1)
        const text = read.text.slice(0, MAX_DOCUMENT_CHARS)
        const digest = sha256Base64Url(text)
        const cursorBase = { document: ref.id, tab: input.tab_id ?? null, digest }
        const offset = readCursor(input.cursor, cursorBase)
        if (offset > text.length)
          throw toolRefusal(
            "The Google Doc cursor is past the document end.",
            "Invalid document cursor"
          )
        const end = Math.min(text.length, offset + input.limit)
        const nextCursor =
          end < text.length ? encodeOpaque({ version: 1, ...cursorBase, offset: end }) : null
        const content = text.slice(offset, end)
        const shown = await documentImagesForModel(
          read.images.filter((image) => image.start >= offset && image.start < end),
          ctx.run.imageInput,
          ctx.signal
        )
        const excerpt = passage(content)
        const docRef = fileRef(account, ref.id)
        const source_refs = [
          driveSource(
            "doc",
            docRef,
            document.title,
            "read",
            documentUrl(ref.id),
            excerpt === undefined ? undefined : { excerpt }
          )
        ]
        return {
          host: { source_refs },
          result: `${content || "(empty document)"}${shown.note === "" ? "" : `\n\n${shown.note}`}${nextCursor === null ? "" : `\n\nNext cursor: ${nextCursor}`}`,
          preview: `${document.title} · ${offset}-${end} of ${text.length}`,
          data: {
            document_ref: docRef,
            document_title: document.title,
            tab_id: input.tab_id ?? null,
            offset,
            end_offset: end,
            total_chars: text.length,
            next_cursor: nextCursor,
            images_attached: shown.content.length,
            source_refs
          },
          ...(shown.content.length === 0 ? {} : { model_content: shown.content })
        }
      }
    }),
    defineServerTool({
      name: "drive_read_sheet",
      summary: "Reads a Google Sheet.",
      discovery: { group: "drive" },
      description:
        "Read the values in one A1 range of a Google Sheet, such as Sheet1!A1:D50. Returns every value in the range with no truncation or paging, so keep the range small.",
      parameters: params({
        spreadsheet_ref: strField(SHEET_REF_DESC, 3, 2_048),
        range: strField(
          "A1 range to read, such as Sheet1!A1:D50. All values in it are returned.",
          1,
          1_024
        )
      }),
      metadata: googleReadMeta(
        "google_drive",
        "Read Google Sheet",
        "Read this Google Sheet range."
      ),
      execute: async (input, ctx) => {
        const ref = parseFileRef(input.spreadsheet_ref)
        const response = await call(
          `${SHEETS_API}/${encodeURIComponent(ref.id)}/values/${encodeURIComponent(input.range)}`,
          ref.accountRef,
          ctx.signal
        )
        const body = sheetRange(response.value)
        const values = body.values ?? []
        const range = body.range ?? input.range
        const sheetRef = fileRef(response.account.email, ref.id)
        const source_refs = [driveSource("sheet", sheetRef, range, "read", spreadsheetUrl(ref.id))]
        return {
          host: { source_refs },
          result: `Range: ${range}\n${values.length === 0 ? "(empty)" : values.map((row) => row.join(" | ")).join("\n")}`,
          preview: `Read ${range}`,
          data: { spreadsheet_ref: sheetRef, range, values, source_refs }
        }
      }
    }),
    createTool({
      name: "drive_create_doc",
      summary: "Creates a Google Doc.",
      description:
        "Create an empty Google Doc in the root of My Drive for an explicit connected account. Use drive_edit_doc afterward to add content. Asks by default.",
      displayName: "Create Google Doc",
      preview: "Create this Google Doc.",
      url: DOCS_API,
      body: (title) => ({ title }),
      refKey: "document_ref",
      decode: (value, fallback) => {
        const doc = createdDocument(value)
        return {
          id: doc.documentId,
          title: doc.title ?? fallback,
          url: documentUrl(doc.documentId)
        }
      }
    }),
    defineServerTool({
      name: "drive_edit_doc",
      summary: "Changes a Google Doc.",
      discovery: { group: "drive" },
      description:
        "Append text at the end of a Google Doc's first tab, or replace every exact case-sensitive match of text in all tabs. A replace that matches nothing changes nothing and fails. Asks by default; replace is destructive.",
      parameters: params({
        document_ref: strField(DOC_REF_DESC, 3, 2_048),
        operation: Schema.Literals(["append", "replace"]).annotate({
          description:
            "append inserts text at the end of the first tab; replace changes every exact case-sensitive match in all tabs."
        }),
        text: strField(
          "Text to append or use as the replacement, from 1 to 200,000 characters.",
          1,
          MAX_DOCUMENT_CHARS
        ),
        match: optStr(
          "Exact case-sensitive text to replace everywhere. Required for replace and invalid for append.",
          1,
          MAX_DOCUMENT_CHARS
        )
      }),
      metadata: driveWriteMeta("Edit Google Doc", "Edit this Google Doc.", true),
      execute: async (input, ctx, effects) => {
        const ref = parseFileRef(input.document_ref)
        const isReplace = input.operation === "replace"
        if (isReplace && input.match === undefined)
          throw toolRefusal("match is required for replace operations.", "Missing match text")
        if (!isReplace && input.match !== undefined)
          throw toolRefusal("match is only valid for replace operations.", "Unexpected match text")
        const request = isReplace
          ? {
              replaceAllText: {
                containsText: { text: input.match, matchCase: true },
                replaceText: input.text
              }
            }
          : { insertText: { text: input.text, endOfSegmentLocation: {} } }
        await effects.target(
          await namedFile({ google, ref, link: documentUrl, signal: ctx.signal })
        )
        const response = await call(
          `${DOCS_API}/${encodeURIComponent(ref.id)}:batchUpdate`,
          ref.accountRef,
          ctx.signal,
          { init: jsonInit("POST", { requests: [request] }), effects }
        )
        const replaced = isReplace
          ? (docsBatchUpdate(response.value).replies?.[0]?.replaceAllText?.occurrencesChanged ?? 0)
          : undefined
        if (replaced === 0)
          throw toolRefusal(
            "No exact case-sensitive match for match text in the Google Doc. Nothing changed.",
            "No match found"
          )
        return {
          result:
            replaced === undefined
              ? `Appended text to Google Doc ${input.document_ref}.`
              : `Replaced ${countOf(replaced, "match", "matches")} in Google Doc ${input.document_ref}.`,
          preview:
            replaced === undefined
              ? "Text appended"
              : `${countOf(replaced, "match", "matches")} replaced`,
          data: {
            document_ref: input.document_ref,
            operation: input.operation,
            ...(replaced === undefined ? {} : { occurrences_changed: replaced })
          }
        }
      }
    }),
    createTool({
      name: "drive_create_sheet",
      summary: "Creates a Google Sheet.",
      description:
        "Create an empty Google Sheet in the root of My Drive for an explicit connected account. Use drive_update_sheet or drive_append_sheet_rows afterward. Asks by default.",
      displayName: "Create Google Sheet",
      preview: "Create this Google Sheet.",
      url: SHEETS_API,
      body: (title) => ({ properties: { title } }),
      refKey: "spreadsheet_ref",
      decode: (value, fallback) => {
        const sheet = createdSpreadsheet(value)
        return {
          id: sheet.spreadsheetId,
          title: sheet.properties?.title ?? fallback,
          url: sheet.spreadsheetUrl ?? spreadsheetUrl(sheet.spreadsheetId)
        }
      }
    }),
    ...(["drive_update_sheet", "drive_append_sheet_rows"] as const).map((name) => {
      const isUpdate = name === "drive_update_sheet"
      return defineServerTool<typeof SheetWriteStandardSchema>({
        name,
        summary: isUpdate
          ? "Writes values into part of a Google Sheet."
          : "Adds rows to the end of a table in a Google Sheet.",
        discovery: { group: "drive" },
        description: isUpdate
          ? "Write a row-major value matrix to an exact Google Sheet A1 range. Use drive_append_sheet_rows to add after an existing table. Asks by default."
          : "Append row-major values after the table found within a Google Sheet A1 range, inserting rows as needed. Use drive_update_sheet for an exact target range. Asks by default.",
        parameters: SheetWriteStandardSchema,
        metadata: driveWriteMeta(
          isUpdate ? "Update Google Sheet" : "Append Google Sheet Rows",
          isUpdate ? "Update this Google Sheet range." : "Append rows to this Google Sheet.",
          isUpdate
        ),
        execute: async (input, ctx, effects) => {
          const ref = parseFileRef(input.spreadsheet_ref)
          const suffix = isUpdate
            ? `/values/${encodeURIComponent(input.range)}?valueInputOption=${input.value_input_option}`
            : `/values/${encodeURIComponent(input.range)}:append?valueInputOption=${input.value_input_option}&insertDataOption=INSERT_ROWS`
          await effects.target(
            await namedFile({ google, ref, link: spreadsheetUrl, signal: ctx.signal })
          )
          const response = await call(
            `${SHEETS_API}/${encodeURIComponent(ref.id)}${suffix}`,
            ref.accountRef,
            ctx.signal,
            {
              init: jsonInit(isUpdate ? "PUT" : "POST", {
                range: input.range,
                majorDimension: "ROWS",
                values: input.values
              }),
              effects
            }
          )
          const body = sheetUpdate(response.value)
          const written = body.updatedRange ?? body.updates?.updatedRange ?? input.range
          return {
            result: `${isUpdate ? "Updated" : "Appended rows to"} ${written}.`,
            preview: isUpdate ? "Sheet updated" : "Rows appended",
            data: { spreadsheet_ref: fileRef(response.account.email, ref.id), range: written }
          }
        }
      })
    })
  ]
}
