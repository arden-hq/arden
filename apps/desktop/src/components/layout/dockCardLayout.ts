export function dockCardRoomHeight(height: number, open: boolean): string | number {
  return open ? `calc(${height}px + var(--space-2))` : 0;
}

export function placeDockCard({
  slot,
  card,
  form,
  layers
}: {
  slot: HTMLElement;
  card: HTMLElement;
  form: HTMLElement;
  layers: readonly (HTMLElement | null)[];
}): number {
  const room = slot.getBoundingClientRect().height;
  const cardBox = card.getBoundingClientRect();
  const formBox = form.getBoundingClientRect();
  const cardHeight = cardBox.height;
  const shown = Math.min(cardHeight, room);
  for (const layer of layers) {
    if (!layer) continue;
    const [cardBlob, formBlob] = layer.children;
    const left = layer.getBoundingClientRect().left;
    if (cardBlob instanceof HTMLElement)
      Object.assign(cardBlob.style, {
        left: `${cardBox.left - left}px`,
        width: `${cardBox.width}px`,
        top: "0px",
        height: `${shown}px`
      });
    if (formBlob instanceof HTMLElement)
      Object.assign(formBlob.style, {
        left: `${formBox.left - left}px`,
        width: `${formBox.width}px`,
        top: `${room}px`,
        height: `${formBox.height}px`
      });
  }
  card.style.clipPath = `inset(0 0 ${cardHeight - shown}px 0)`;
  return cardHeight;
}
