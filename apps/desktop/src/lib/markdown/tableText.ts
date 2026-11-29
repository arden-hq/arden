export interface TableText {
  readonly head: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

export function tableMarkdown({ head, rows }: TableText): string {
  const line = (cells: readonly string[]): string =>
    `| ${head.map((_, index) => markdownCell(cells[index] ?? "")).join(" | ")} |`;
  return [line(head), `| ${head.map(() => "---").join(" | ")} |`, ...rows.map(line)].join("\n");
}

// RFC 4180 quoting.
export function tableCsv({ head, rows }: TableText): string {
  const line = (cells: readonly string[]): string =>
    head.map((_, index) => csvCell(cells[index] ?? "")).join(",");
  return [line(head), ...rows.map(line)].join("\n");
}

const markdownCell = (text: string): string =>
  text
    .replace(/\r?\n/g, " ")
    .replace(/\\(?=\|)/g, "\\\\")
    .replace(/\|/g, "\\|");

const csvCell = (text: string): string =>
  /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
