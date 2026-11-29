export const DIALOG_MODE = { add: "add", edit: "edit" } as const;
export type DialogMode = (typeof DIALOG_MODE)[keyof typeof DIALOG_MODE];
