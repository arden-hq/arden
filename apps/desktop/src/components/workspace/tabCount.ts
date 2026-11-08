const COUNT_CEILING = 99;

export function tabCount(count: number): string {
  return count > COUNT_CEILING ? `${COUNT_CEILING}+` : String(count);
}
