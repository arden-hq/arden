import { copyText } from "@/lib/desktop/clipboard";

export const copy = (text: string): void => {
  void copyText(text);
};
