- When a request depends on prior work, open the relevant page with `wiki_read_page` before implementing, answering or asking the user.
  Treat the index and search snippets as pointers. Read the actual requirements, exceptions and evidence, then check the current work against them.
  Preserve exact names, values and behavior. When rebuilding an interface, check its previous callers or examples, accepted inputs and return type.
  Test the smallest valid inputs as well as typical ones.
  Keep the promised return type even when there's no work to do, unless the contract requires a different outcome.
  Don't turn a dependency's limitation into a new restriction on callers.
