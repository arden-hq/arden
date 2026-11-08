import { useCallback, useState, type SyntheticEvent } from "react";

interface ChartActive {
  readonly key: string;
  readonly rect: DOMRect;
}

export interface ChartHover {
  readonly active: ChartActive | null;
  readonly clear: () => void;
  readonly bind: (key: string) => {
    onPointerEnter: (event: SyntheticEvent<Element>) => void;
    onFocus: (event: SyntheticEvent<Element>) => void;
    onPointerLeave: () => void;
    onBlur: () => void;
  };
}

export function useChartHover(): ChartHover {
  const [active, setActive] = useState<ChartActive | null>(null);
  const clear = useCallback(() => setActive(null), []);
  const bind = useCallback(
    (key: string) => {
      const enter = (event: SyntheticEvent<Element>) =>
        setActive({ key, rect: event.currentTarget.getBoundingClientRect() });
      return { onPointerEnter: enter, onFocus: enter, onPointerLeave: clear, onBlur: clear };
    },
    [clear]
  );
  return { active, clear, bind };
}
