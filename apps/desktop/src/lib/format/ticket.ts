export function ticketLabel(spaceTitle: string | null, seq: number | null): string {
  const prefix =
    (spaceTitle ?? "")
      .replace(/[^a-zA-Z]/g, "")
      .slice(0, 3)
      .toUpperCase() || "WRK";
  return seq == null ? prefix : `${prefix}-${seq}`;
}
