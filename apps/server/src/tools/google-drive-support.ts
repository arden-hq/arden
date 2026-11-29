import type { ImageInput, ModelContentBlock } from "@arden-hq/loop"
import { clipLine } from "@arden-hq/std/text"
import { WEB_PROTOCOL } from "@arden-hq/std/url"
import { Option, Schema } from "effect"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import type { EffectTarget } from "../execution/tool-effect.js"
import { decodeOpaque } from "../lib/opaque-ref.js"
import type { GoogleToolConnections } from "./google-accounts.js"
import {
  decodeGoogle,
  decodeGooglePageRef,
  googleCall,
  optB,
  optS,
  urlWith
} from "./google-request.js"
import { FILE_KIND, fileKind, imageForModel, type ModelImage } from "./read-binary.js"
import { toolRefusal } from "./tool-failure.js"

const opt = Schema.optionalKey

export const DRIVE_API = "https://www.googleapis.com/drive/v3/files"
export const DOCS_API = "https://docs.googleapis.com/v1/documents"
export const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets"
export const MAX_DOCUMENT_CHARS = 200_000
export const DRIVE_FILE_METADATA_FIELDS =
  "id,name,mimeType,webViewLink,size,md5Checksum,appProperties,trashed,capabilities(canDownload)"

export const GOOGLE_MIME = {
  document: "application/vnd.google-apps.document",
  spreadsheet: "application/vnd.google-apps.spreadsheet",
  presentation: "application/vnd.google-apps.presentation",
  folder: "application/vnd.google-apps.folder"
} as const
type GoogleMime = (typeof GOOGLE_MIME)[keyof typeof GOOGLE_MIME]

export const DRIVE_FILE_KIND = {
  document: "document",
  spreadsheet: "spreadsheet",
  folder: "folder",
  presentation: "presentation",
  file: "file"
} as const
type DriveFileKind = (typeof DRIVE_FILE_KIND)[keyof typeof DRIVE_FILE_KIND]

export const SEARCH_MIME_QUERY = {
  any: "",
  document: `mimeType='${GOOGLE_MIME.document}'`,
  spreadsheet: `mimeType='${GOOGLE_MIME.spreadsheet}'`
} as const

const KIND_OF_MIME: Readonly<Record<GoogleMime, DriveFileKind>> = {
  [GOOGLE_MIME.document]: DRIVE_FILE_KIND.document,
  [GOOGLE_MIME.spreadsheet]: DRIVE_FILE_KIND.spreadsheet,
  [GOOGLE_MIME.folder]: DRIVE_FILE_KIND.folder,
  [GOOGLE_MIME.presentation]: DRIVE_FILE_KIND.presentation
}

export const driveFileKind = (mimeType: string): DriveFileKind =>
  Object.hasOwn(KIND_OF_MIME, mimeType)
    ? KIND_OF_MIME[mimeType as GoogleMime]
    : DRIVE_FILE_KIND.file

export const fileRef = (account: string, id: string): string => `${account}:${id}`
export const documentUrl = (id: string): string =>
  `https://docs.google.com/document/d/${encodeURIComponent(id)}/edit`
export const spreadsheetUrl = (id: string): string =>
  `https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/edit`

const rawGoogleFileId = (value: string): string | undefined => {
  const match = value.match(
    /^https:\/\/(?:docs\.google\.com\/(?:document|spreadsheets|presentation)\/d\/|drive\.google\.com\/(?:file\/d\/|drive\/(?:u\/[0-9]+\/)?folders\/))([A-Za-z0-9_-]+)(?:[/?#]|$)/u
  )
  if (match !== null) return match[1]
  return /^[A-Za-z0-9_-]{8,512}$/u.test(value) ? value : undefined
}

export const parseFileRef = (
  value: string
): { readonly accountRef?: string; readonly id: string } => {
  const rawId = rawGoogleFileId(value)
  if (rawId !== undefined) return { id: rawId }
  const separator = value.lastIndexOf(":")
  const accountRef = value.slice(0, separator)
  const id = value.slice(separator + 1)
  if (separator < 1 || !accountRef.includes("@") || !/^[A-Za-z0-9_-]{8,512}$/u.test(id)) {
    throw toolRefusal(
      "Use a Google Drive file URL or an exact file_ref returned by Drive tools.",
      "Invalid Drive reference"
    )
  }
  return { accountRef, id }
}

export const escapeDriveQuery = (value: string): string =>
  value.replace(/\\/gu, "\\\\").replace(/'/gu, "\\'")

const DrivePageRefSchema = Schema.Struct({
  version: Schema.Literal(1),
  fingerprint: Schema.String,
  token: Schema.String,
  account: Schema.String
})
const DocumentCursorSchema = Schema.Struct({
  version: Schema.Literal(1),
  document: Schema.String,
  tab: Schema.NullOr(Schema.String),
  digest: Schema.String,
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
})

export const decodePageRef = (
  value: string | undefined,
  fingerprint: string,
  accountRef: string | undefined
): { readonly token?: string; readonly accountRef?: string } => {
  const decoded = decodeGooglePageRef(
    DrivePageRefSchema,
    value,
    "The Drive page_ref is invalid or belongs to another search.",
    (d) => d.fingerprint === fingerprint && (accountRef === undefined || accountRef === d.account)
  )
  if (decoded !== undefined) return { token: decoded.token, accountRef: decoded.account }
  return accountRef === undefined ? {} : { accountRef }
}

export const readCursor = (
  value: string | undefined,
  expected: { readonly document: string; readonly tab: string | null; readonly digest: string }
): number => {
  if (value === undefined) return 0
  const cursor = Option.getOrUndefined(decodeOpaque(DocumentCursorSchema, value))
  if (
    cursor === undefined ||
    cursor.document !== expected.document ||
    cursor.tab !== expected.tab ||
    cursor.digest !== expected.digest
  ) {
    throw toolRefusal("The Google Doc cursor is invalid for this read.", "Invalid document cursor")
  }
  return cursor.offset
}

const decodeMetadata = decodeGoogle(
  Schema.Struct({
    id: Schema.NonEmptyString,
    name: Schema.NonEmptyString,
    mimeType: Schema.NonEmptyString,
    webViewLink: optS,
    size: optS,
    md5Checksum: optS,
    appProperties: opt(Schema.Record(Schema.String, Schema.String)),
    trashed: optB,
    capabilities: opt(Schema.Struct({ canDownload: optB }))
  }),
  { service: "google_drive", label: "file metadata" }
)

export interface DriveFileMetadata {
  readonly account: string
  readonly id: string
  readonly name: string
  readonly mimeType: string
  readonly url: string
  readonly size?: number
  readonly md5Checksum?: string
  readonly appProperties?: Readonly<Record<string, string>>
  readonly trashed?: boolean
  readonly canDownload?: boolean
}

export const decodeDriveFileMetadata = (value: unknown, account: string): DriveFileMetadata => {
  const file = decodeMetadata(value)
  const size = file.size === undefined ? undefined : Number(file.size)
  if (size !== undefined && (!Number.isSafeInteger(size) || size < 0)) {
    throw toolRefusal("Google Drive returned an invalid file size.", "Invalid Drive file")
  }
  const url =
    file.webViewLink ?? `https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`
  const parsed = URL.parse(url)
  if (
    parsed?.protocol !== WEB_PROTOCOL.https ||
    !["drive.google.com", "docs.google.com"].includes(parsed.hostname)
  ) {
    throw toolRefusal("Google Drive returned an invalid file link.", "Invalid Drive file")
  }
  return {
    account,
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    url,
    ...(size === undefined ? {} : { size }),
    ...(file.md5Checksum === undefined ? {} : { md5Checksum: file.md5Checksum }),
    ...(file.appProperties === undefined ? {} : { appProperties: file.appProperties }),
    ...(file.trashed === undefined ? {} : { trashed: file.trashed }),
    ...(file.capabilities?.canDownload === undefined
      ? {}
      : { canDownload: file.capabilities.canDownload })
  }
}

export const readDriveFileMetadata = async ({
  google,
  fileRef: rawRef,
  signal
}: {
  readonly google: GoogleToolConnections
  readonly fileRef: string
  readonly signal: AbortSignal
}): Promise<DriveFileMetadata> => {
  const ref = parseFileRef(rawRef)
  const response = await googleCall({
    google,
    service: "google_drive",
    url: urlWith(`${DRIVE_API}/${encodeURIComponent(ref.id)}`, {
      fields: DRIVE_FILE_METADATA_FIELDS,
      supportsAllDrives: "true"
    }),
    accountRef: ref.accountRef,
    signal
  })
  const file = decodeDriveFileMetadata(response.value, response.account.email)
  if (file.id !== ref.id || file.trashed === true) {
    throw toolRefusal(
      "This Drive file is unavailable or has been deleted.",
      "Drive file unavailable"
    )
  }
  return file
}

const fileName = decodeGoogle(Schema.Struct({ name: Schema.NonEmptyString, webViewLink: optS }), {
  service: "google_drive",
  label: "file"
})

export const namedFile = async ({
  google,
  ref,
  link,
  signal
}: {
  readonly google: GoogleToolConnections
  readonly ref: { readonly accountRef?: string; readonly id: string }
  readonly link: (id: string) => string
  readonly signal: AbortSignal
}): Promise<EffectTarget> => {
  const file = await googleCall({
    google,
    service: "google_drive",
    url: urlWith(`${DRIVE_API}/${encodeURIComponent(ref.id)}`, { fields: "name,webViewLink" }),
    accountRef: ref.accountRef,
    signal
  })
    .then((response) => fileName(response.value))
    .catch(() => undefined)
  return {
    source: "google_drive",
    objectId: ref.id,
    ...(file === undefined ? {} : { title: file.name }),
    href: file?.webViewLink ?? link(ref.id)
  }
}

export const DriveFileRefSchema = Schema.NonEmptyString.annotate({
  description:
    "Exact account-qualified file_ref from drive_search, a Drive upload, or a Calendar attachment."
})

const MAX_DOCUMENT_IMAGES = 8
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const GOOGLE_CONTENT_HOST = "googleusercontent.com"
const MAX_MARKER_LABEL = 80
const SLOT_OPEN = "\uE000"
const SLOT_CLOSE = "\uE001"
const SLOTS = /\uE000(\d+)\uE001/gu
const STRAY_SLOT_MARKS = /[\uE000\uE001]/gu

interface StructuralElement {
  readonly paragraph?: {
    readonly elements?: ReadonlyArray<{
      readonly textRun?: { readonly content?: string }
      readonly inlineObjectElement?: { readonly inlineObjectId?: string }
    }>
    readonly positionedObjectIds?: ReadonlyArray<string>
  }
  readonly table?: {
    readonly tableRows?: ReadonlyArray<{
      readonly tableCells?: ReadonlyArray<{ readonly content?: ReadonlyArray<StructuralElement> }>
    }>
  }
  readonly tableOfContents?: { readonly content?: ReadonlyArray<StructuralElement> }
}

interface EmbeddedObject {
  readonly title?: string
  readonly description?: string
  readonly imageProperties?: { readonly contentUri?: string }
}

interface DocumentTabSource {
  readonly tabProperties: {
    readonly tabId: string
    readonly title: string
    readonly index?: number
  }
  readonly documentTab?: {
    readonly body?: { readonly content?: ReadonlyArray<StructuralElement> }
    readonly inlineObjects?: Readonly<
      Record<
        string,
        { readonly inlineObjectProperties?: { readonly embeddedObject?: EmbeddedObject } }
      >
    >
    readonly positionedObjects?: Readonly<
      Record<
        string,
        { readonly positionedObjectProperties?: { readonly embeddedObject?: EmbeddedObject } }
      >
    >
  }
  readonly childTabs?: ReadonlyArray<DocumentTabSource>
}

export interface DocumentTab {
  readonly id: string
  readonly title: string
  readonly index: number
  readonly parentId: string | null
  readonly depth: number
  readonly path: ReadonlyArray<string>
  readonly content: ReadonlyArray<StructuralElement> | undefined
  readonly objects: ReadonlyMap<string, EmbeddedObject>
}

export interface DocumentImage {
  readonly marker: string
  readonly start: number
  readonly contentUri: string | undefined
}

const StructuralContentSchema = opt(
  Schema.Array(Schema.suspend((): Schema.Codec<StructuralElement> => StructuralElementSchema))
)
const StructuralElementSchema: Schema.Codec<StructuralElement> = Schema.Struct({
  paragraph: opt(
    Schema.Struct({
      elements: opt(
        Schema.Array(
          Schema.Struct({
            textRun: opt(Schema.Struct({ content: optS })),
            inlineObjectElement: opt(Schema.Struct({ inlineObjectId: optS }))
          })
        )
      ),
      positionedObjectIds: opt(Schema.Array(Schema.String))
    })
  ),
  table: opt(
    Schema.Struct({
      tableRows: opt(
        Schema.Array(
          Schema.Struct({
            tableCells: opt(Schema.Array(Schema.Struct({ content: StructuralContentSchema })))
          })
        )
      )
    })
  ),
  tableOfContents: opt(Schema.Struct({ content: StructuralContentSchema }))
})

const EmbeddedObjectSchema = Schema.Struct({
  title: optS,
  description: optS,
  imageProperties: opt(Schema.Struct({ contentUri: optS }))
})

const wrappedObjects = (key: "inlineObjectProperties" | "positionedObjectProperties") =>
  opt(
    Schema.Record(
      Schema.String,
      Schema.Struct({ [key]: opt(Schema.Struct({ embeddedObject: opt(EmbeddedObjectSchema) })) })
    )
  )

const DocumentTabSchema: Schema.Codec<DocumentTabSource> = Schema.Struct({
  tabProperties: Schema.Struct({
    tabId: Schema.NonEmptyString,
    title: Schema.NonEmptyString,
    index: opt(Schema.Int)
  }),
  documentTab: opt(
    Schema.Struct({
      body: opt(Schema.Struct({ content: StructuralContentSchema })),
      inlineObjects: wrappedObjects("inlineObjectProperties"),
      positionedObjects: wrappedObjects("positionedObjectProperties")
    })
  ),
  childTabs: opt(
    Schema.Array(Schema.suspend((): Schema.Codec<DocumentTabSource> => DocumentTabSchema))
  )
})

export const docsDocument: (value: unknown) => {
  readonly title: string
  readonly tabs?: ReadonlyArray<DocumentTabSource>
} = decodeGoogle(
  Schema.Struct({ title: Schema.NonEmptyString, tabs: opt(Schema.Array(DocumentTabSchema)) }),
  { service: "google_drive", label: "document" }
)

const textOf = (
  elements: ReadonlyArray<StructuralElement> | undefined,
  objects: ReadonlyMap<string, EmbeddedObject>,
  placed: Array<EmbeddedObject>
): string => {
  const place = (id: string | undefined): string => {
    const object = id === undefined ? undefined : objects.get(id)
    if (object === undefined) return ""
    placed.push(object)
    return `${SLOT_OPEN}${placed.length - 1}${SLOT_CLOSE}`
  }
  return (elements ?? [])
    .map((el) => {
      if (el.paragraph !== undefined) {
        const text = (el.paragraph.elements ?? [])
          .map((p) =>
            p.textRun?.content === undefined
              ? place(p.inlineObjectElement?.inlineObjectId)
              : p.textRun.content.replace(STRAY_SLOT_MARKS, "")
          )
          .join("")
        const floating = (el.paragraph.positionedObjectIds ?? [])
          .map(place)
          .filter(Boolean)
          .map((slot) => `${slot}\n`)
          .join("")
        return `${text}${floating}`
      }
      if (el.table !== undefined) {
        return (el.table.tableRows ?? [])
          .map((row) =>
            (row.tableCells ?? []).map((cell) => textOf(cell.content, objects, placed)).join("\t")
          )
          .join("\n")
      }
      return textOf(el.tableOfContents?.content, objects, placed)
    })
    .join("")
}

export const documentText = (
  tabs: ReadonlyArray<DocumentTab>,
  titled: boolean
): { readonly text: string; readonly images: ReadonlyArray<DocumentImage> } => {
  const placed: Array<EmbeddedObject> = []
  const raw = tabs
    .map((tab) => {
      const body = textOf(tab.content, tab.objects, placed)
      return titled
        ? `${"#".repeat(Math.min(6, tab.depth + 1))} ${tab.title.replace(STRAY_SLOT_MARKS, "")}\n\n${body}`
        : body
    })
    .join("\n\n")
  const images: Array<DocumentImage> = []
  let text = ""
  let from = 0
  for (const slot of raw.matchAll(SLOTS)) {
    const object = placed[Number(slot[1])]
    text += raw.slice(from, slot.index)
    from = slot.index + slot[0].length
    if (object === undefined) continue
    const label = clipLine(object.title || object.description || "", MAX_MARKER_LABEL)
    const kind = object.imageProperties === undefined ? "Drawing" : "Image"
    const marker = `[${kind} ${images.length + 1}${label === "" ? "" : `: ${label}`}]`
    images.push({ marker, start: text.length, contentUri: object.imageProperties?.contentUri })
    text += marker
  }
  return { text: `${text}${raw.slice(from)}`, images }
}

const collectTabs = (
  values: ReadonlyArray<DocumentTabSource>,
  parent: {
    readonly id: string | null
    readonly depth: number
    readonly path: ReadonlyArray<string>
  }
): ReadonlyArray<DocumentTab> =>
  values.flatMap((source, position) => {
    const { tabId: id, title } = source.tabProperties
    const tabPath = [...parent.path, title]
    const entries = <T>(
      map: Readonly<Record<string, T>> | undefined,
      extract: (item: T) => EmbeddedObject | undefined
    ) =>
      Object.entries(map ?? {}).flatMap(([objectId, object]) => {
        const embedded = extract(object)
        return embedded === undefined ? [] : [[objectId, embedded] as const]
      })
    const current: DocumentTab = {
      id,
      title,
      index: source.tabProperties.index ?? position,
      parentId: parent.id,
      depth: parent.depth,
      path: tabPath,
      content: source.documentTab?.body?.content,
      objects: new Map([
        ...entries(
          source.documentTab?.inlineObjects,
          (o) => o.inlineObjectProperties?.embeddedObject
        ),
        ...entries(
          source.documentTab?.positionedObjects,
          (o) => o.positionedObjectProperties?.embeddedObject
        )
      ])
    }
    return [
      current,
      ...collectTabs(source.childTabs ?? [], { id, depth: parent.depth + 1, path: tabPath })
    ]
  })

export const documentTabs = (document: {
  readonly tabs?: ReadonlyArray<DocumentTabSource>
}): ReadonlyArray<DocumentTab> => {
  const tabs = collectTabs(document.tabs ?? [], { id: null, depth: 0, path: [] })
  if (tabs.length === 0) {
    throw toolRefusal("Google Docs returned no document tabs.", "Invalid Google Docs response")
  }
  return tabs
}

const isGoogleContent = (address: string): boolean => {
  const url = URL.parse(address)
  return (
    url !== null &&
    url.protocol === WEB_PROTOCOL.https &&
    (url.hostname === GOOGLE_CONTENT_HOST || url.hostname.endsWith(`.${GOOGLE_CONTENT_HOST}`))
  )
}

const imageBytes = async (
  address: string,
  signal: AbortSignal
): Promise<Uint8Array | undefined> => {
  let current = address
  let response = await fetch(current, { signal, redirect: "manual" })
  for (let hops = 0; hops < 3 && response.status >= 300 && response.status < 400; hops += 1) {
    const next = URL.parse(response.headers.get("location") ?? "", current)?.href
    if (next === undefined || !isGoogleContent(next)) return undefined
    current = next
    response = await fetch(current, { signal, redirect: "manual" })
  }
  if (!response.ok) return undefined
  const length = Number(response.headers.get("content-length"))
  if (Number.isFinite(length) && length > MAX_IMAGE_BYTES) return undefined
  const bytes = new Uint8Array(await response.arrayBuffer())
  return bytes.byteLength > MAX_IMAGE_BYTES ? undefined : bytes
}

const IMAGE_OUTCOME = {
  attached: "attached",
  not_fetched: "not_fetched",
  not_converted: "not_converted",
  over_cap: "over_cap"
} as const

type ImageOutcome =
  | {
      readonly kind: typeof IMAGE_OUTCOME.attached
      readonly marker: string
      readonly image: ModelImage
    }
  | {
      readonly kind:
        | typeof IMAGE_OUTCOME.not_fetched
        | typeof IMAGE_OUTCOME.not_converted
        | typeof IMAGE_OUTCOME.over_cap
      readonly marker: string
    }

export const documentImagesForModel = async (
  images: ReadonlyArray<DocumentImage>,
  imageInput: ImageInput | undefined,
  signal: AbortSignal
): Promise<{ readonly content: ReadonlyArray<ModelContentBlock>; readonly note: string }> => {
  const pictures = images.filter((image) => image.contentUri !== undefined)
  const drawings = images.filter((image) => image.contentUri === undefined)
  const noteFor = (outcomes: ReadonlyArray<ImageOutcome>): string =>
    (
      [
        [IMAGE_OUTCOME.attached, "Attached below, in order:"],
        [IMAGE_OUTCOME.not_fetched, "Not attached, because Google did not serve them:"],
        [
          IMAGE_OUTCOME.not_converted,
          "Not attached, because they could not be converted for the model here:"
        ],
        [
          IMAGE_OUTCOME.over_cap,
          `Not attached, because a page attaches at most ${MAX_DOCUMENT_IMAGES} images (read a smaller limit to see them):`
        ]
      ] as const
    )
      .flatMap(([kind, lead]) => {
        const markers = outcomes
          .filter((o) => o.kind === kind)
          .map((o) => o.marker)
          .join(", ")
        return markers ? [`${lead} ${markers}.`] : []
      })
      .concat(
        drawings.length === 0
          ? []
          : [`Drawings and charts cannot be shown: ${drawings.map((i) => i.marker).join(", ")}.`]
      )
      .join("\n")
  if (pictures.length === 0) return { content: [], note: noteFor([]) }
  if (imageInput === undefined) {
    return {
      content: [],
      note: "The model on this chat cannot receive images, so the images marked above are not attached."
    }
  }
  const directory = await mkdtemp(path.join(tmpdir(), "arden-doc-image-"))
  try {
    const outcomes = await Promise.all(
      pictures.map(async ({ marker, contentUri: address }, index): Promise<ImageOutcome> => {
        if (index >= MAX_DOCUMENT_IMAGES) return { kind: "over_cap", marker }
        if (address === undefined || !isGoogleContent(address))
          return { kind: "not_fetched", marker }
        const bytes = await imageBytes(address, signal).catch((cause: unknown) => {
          if (signal.aborted) throw cause
          return undefined
        })
        if (bytes === undefined) return { kind: "not_fetched", marker }
        const kind = fileKind({ bytes, name: "image" })
        if (kind.kind !== FILE_KIND.image) return { kind: "not_fetched", marker }
        const file = path.join(directory, `image-${index}`)
        await writeFile(file, bytes)
        const image = await imageForModel({
          file,
          bytes,
          format: kind.format,
          limits: imageInput.limits,
          signal
        })
        return image === undefined
          ? { kind: "not_converted", marker }
          : { kind: "attached", marker, image }
      })
    )
    return {
      content: outcomes.flatMap((outcome) =>
        outcome.kind === IMAGE_OUTCOME.attached
          ? [
              {
                type: "image" as const,
                media_type: outcome.image.mediaType,
                data: outcome.image.data.toString("base64")
              }
            ]
          : []
      ),
      note: noteFor(outcomes)
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
