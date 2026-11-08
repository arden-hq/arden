const PROPER_NOUNS = new Set(["Arden", "Space", "Gmail", "Google", "Home", "Task"]);

const nameShaped = (word: string): boolean => /\p{Lu}/u.test(word.slice(1));

export function toolDisplayName(
  name: string,
  { connector }: { readonly connector?: string | undefined } = {}
): string {
  const words = name.split(" ");
  const named = connectorWords(words, connector);
  return words
    .map((word, index) => {
      if (index === 0)
        return /^\p{Ll}+$/u.test(word) ? word.charAt(0).toUpperCase() + word.slice(1) : word;
      if (PROPER_NOUNS.has(word) || words[index - 1] === "Google" || nameShaped(word)) return word;
      return named.has(index) ? word : word.toLowerCase();
    })
    .join(" ");
}

function connectorWords(words: readonly string[], connector: string | undefined): Set<number> {
  const phrase = connector?.trim().split(/\s+/u) ?? [];
  const found = new Set<number>();
  if (phrase.length === 0) return found;
  for (let start = 0; start + phrase.length <= words.length; start++) {
    if (phrase.every((part, offset) => words[start + offset] === part))
      phrase.forEach((_, offset) => found.add(start + offset));
  }
  return found;
}

const READER_WORDS: Readonly<Record<string, string>> = {
  session: "chat",
  sessions: "chats",
  channel: "automation chat",
  channels: "automation chats"
};

export function toolTitle(toolName: string, displayName?: string): string {
  if (displayName?.trim()) return toolDisplayName(displayName.trim());
  const words = toolName
    .replace(/^mcp__[^_]+__/, "")
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((word) => READER_WORDS[word.toLowerCase()] ?? word.toLowerCase());
  const text = words.join(" ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "A tool";
}
