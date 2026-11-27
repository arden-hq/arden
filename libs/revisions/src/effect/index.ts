export {
  ManagedFileRepository,
  managedFileRepositoryNodeLayer,
  type ManagedFileRepositoryOptions,
  type ManagedFileRepositoryShape,
  type RepositoryError,
  type RepositoryOpenPhase
} from "../service.js"
export {
  UNTRACKED_FILE_KIND,
  WORKING_FILE_CHANGE_KIND,
  type AdoptableWorkingChange,
  type UntrackedFile,
  type WorkingFileChange,
  type WorkingTreeStatus,
  type WorkingTreeStatusOptions
} from "../working.js"
export type { AdoptWorkingChangeOptions, CommitInput, CommitResult } from "../change-set.js"
export {
  CorruptRepositoryError,
  IdempotencyConflictError,
  InvalidRevisionInputError,
  NoChangesError,
  RepositoryClosedError,
  RevisionConflictError,
  WorkingFileChangedError,
  RevisionContentLimitError,
  RevisionStorageError,
  UnsafePathError,
  type RevisionError
} from "../errors.js"
export {
  CHANGE_ACTION,
  isDotSegment,
  PATH_SEGMENT,
  RESOURCE_STATE,
  type ChangeAction,
  type Commit,
  type ResourceChange,
  type ResourceState,
  type ResourceVersion
} from "../model.js"
export type { ResourceDiff, ResourceDiffPage } from "../diff.js"
export type { CollectionReport } from "../store.js"
