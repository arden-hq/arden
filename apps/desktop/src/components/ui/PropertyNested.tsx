import { Fragment, type ReactNode } from "react";
import { type FrontmatterValue } from "@/lib/markdown/frontmatter";
import { Fact } from "@/components/ui/FactList";
import { type FrontmatterMap, MAX_DEPTH, isMap } from "@/components/ui/propertyModel";

export function NestedRows({
  map,
  path,
  renderValue,
  editingKey
}: {
  map: FrontmatterMap;
  path: readonly string[];
  renderValue: (path: readonly string[], value: FrontmatterValue) => ReactNode;
  editingKey: string | undefined;
}): React.ReactNode {
  const depth = path.length;
  return Object.entries(map).map(([key, item]) => (
    <Fragment key={key}>
      <Fact
        label={key}
        depth={Math.min(depth, MAX_DEPTH)}
        kind="chips"
        editing={editingKey === [...path, key].join("\u0000")}
      >
        {isMap(item) ? null : renderValue([...path, key], item)}
      </Fact>
      {isMap(item) && (
        <NestedRows
          map={item}
          path={[...path, key]}
          renderValue={renderValue}
          editingKey={editingKey}
        />
      )}
    </Fragment>
  ));
}
