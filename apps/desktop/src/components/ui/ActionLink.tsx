import type { AnchorHTMLAttributes } from "react";

export function ActionLink({
  onPress,
  ...rest
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "onClick"> & {
  href: string;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <a
      {...rest}
      onClick={(event) => {
        event.preventDefault();
        onPress();
      }}
    />
  );
}
