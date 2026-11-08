function words(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

export function chatSpaceName(
  chatName: string | null | undefined,
  spaceName: string | null | undefined
): string | null {
  if (spaceName === null || spaceName === undefined || spaceName.trim() === "") return null;
  if (chatName !== null && chatName !== undefined && words(chatName) === words(spaceName))
    return null;
  return spaceName;
}

export function chatPlaceLine(input: {
  readonly name: string | null;
  readonly spaceName: string | null;
  readonly when: string | null;
}): string | undefined {
  const space = input.spaceName === null ? "No Space" : chatSpaceName(input.name, input.spaceName);
  const line = [space, input.when].filter((part) => part !== null).join(", ");
  return line === "" ? undefined : line;
}
