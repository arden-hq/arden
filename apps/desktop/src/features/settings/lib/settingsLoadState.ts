export function settingsErrorMessage(error: string): string {
  if (error === "Failed to fetch") return "Couldn’t reach Arden.";
  return error;
}
