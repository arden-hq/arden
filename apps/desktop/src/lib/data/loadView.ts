export type LoadView = "error" | "loading" | "empty" | "ready";

export function loadView({
  error,
  loading,
  empty = false
}: {
  error: boolean;
  loading: boolean;
  empty?: boolean;
}): LoadView {
  if (error) return "error";
  if (loading) return "loading";
  return empty ? "empty" : "ready";
}
