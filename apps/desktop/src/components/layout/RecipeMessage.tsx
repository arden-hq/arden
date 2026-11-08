import type { JSX, ReactNode } from "react";
import "./recipe-message.css";

export function RecipeMessage({ children }: { children: ReactNode }): JSX.Element {
  return <div className="recipe-editor__message">{children}</div>;
}
