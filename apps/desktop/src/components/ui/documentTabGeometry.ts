const SELECTED_FLAG = "true";

export function documentTabShells({ list }: { list: HTMLElement }): HTMLElement[] {
  return Array.from(list.querySelectorAll<HTMLElement>(":scope > .doc-tab"));
}

export function selectedDocumentTabShell({ list }: { list: HTMLElement }): HTMLElement | undefined {
  return documentTabShells({ list }).find((tab) => tab.dataset.selected === SELECTED_FLAG);
}
