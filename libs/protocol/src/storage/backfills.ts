export interface StorageBackfill {
  readonly name: string
  readonly converted: number
  readonly remaining: number
  readonly finished: boolean
}

export interface StorageBackfills {
  readonly backfills: readonly StorageBackfill[]
}
