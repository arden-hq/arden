export const isLongCell = (text: string): boolean => text.length > 40;

export const isWholeToken = (text: string): boolean =>
  text.length > 0 && text.length <= 24 && !/\s/.test(text);
