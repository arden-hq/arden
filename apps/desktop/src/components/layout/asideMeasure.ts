export function asideCapsuleResizeTargets(
  capsule: HTMLElement | null
): readonly (Element | null | undefined)[] {
  if (capsule === null) return [];
  return [
    capsule,
    capsule.querySelector(".aside-capsule__well-body")?.firstElementChild,
    capsule.querySelector(".aside-capsule__spoken")
  ];
}

export function measureAsideCapsuleHeight(capsule: HTMLElement): number {
  const base = capsule.offsetHeight;
  const body = capsule.querySelector<HTMLElement>(".aside-capsule__body");
  const inset = capsule.querySelector<HTMLElement>(".aside-capsule__inset");
  const well = capsule.querySelector<HTMLElement>(".aside-capsule__well");
  const wellBody = capsule.querySelector<HTMLElement>(".aside-capsule__well-body");
  const bodyOverflow = body === null ? 0 : Math.max(0, body.scrollHeight - body.clientHeight);
  const insetOverflow = inset === null ? 0 : Math.max(0, inset.scrollHeight - inset.clientHeight);
  const wellOverflow = (() => {
    if (well === null || wellBody === null) return 0;
    const parsedCap = Number.parseFloat(getComputedStyle(well).maxHeight);
    const wellCap = Number.isFinite(parsedCap) ? parsedCap : Number.POSITIVE_INFINITY;
    return Math.max(0, Math.min(wellBody.scrollHeight, wellCap) - wellBody.clientHeight);
  })();
  return Math.ceil(base + bodyOverflow + insetOverflow + wellOverflow);
}
