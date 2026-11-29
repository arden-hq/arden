export function createKeyedSelector<S, R>(): (
  state: S,
  keys: readonly unknown[],
  derive: (state: S) => R
) => R {
  let held: { readonly keys: readonly unknown[]; readonly value: R } | null = null;
  return (state, keys, derive) => {
    if (
      held !== null &&
      held.keys.length === keys.length &&
      held.keys.every((key, index) => Object.is(key, keys[index]))
    )
      return held.value;
    held = { keys, value: derive(state) };
    return held.value;
  };
}
