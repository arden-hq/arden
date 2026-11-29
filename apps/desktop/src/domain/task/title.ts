export function taskTitle(text: string): string {
  return text.replace(/\.\s*$/, "");
}
