export const STORAGE_FILE_KIND = { file: "file", directory: "directory" } as const

export type StorageFileKind = (typeof STORAGE_FILE_KIND)[keyof typeof STORAGE_FILE_KIND]

export interface StorageFile {
  readonly id: string
  readonly name: string
  readonly path: string
  readonly sizeBytes: number
  readonly memberCount: number
  readonly kind: StorageFileKind
  readonly management: { readonly action: "inspect"; readonly reason: string }
}

export interface StorageFiles {
  readonly rootPath: string
  readonly files: readonly StorageFile[]
}
