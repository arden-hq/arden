import { Fragment, type ReactElement } from "react";

import { recipeBlanks } from "@/lib/recipes/blanks";

export function RecipeText({ text }: { text: string }): ReactElement {
  const blanks = recipeBlanks(text);
  return (
    <>
      {blanks.map((blank, index) => (
        <Fragment key={blank.start}>
          {text.slice(blanks[index - 1]?.end ?? 0, blank.start)}
          <mark className="recipe-blank">{text.slice(blank.start + 1, blank.end - 1)}</mark>
        </Fragment>
      ))}
      {text.slice(blanks.at(-1)?.end ?? 0)}
    </>
  );
}
