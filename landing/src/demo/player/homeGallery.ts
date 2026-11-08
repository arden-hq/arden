
const galleries = new WeakMap<Element, () => void>();

export function homeGallery(root: ParentNode): void {
  const track = root.querySelector<HTMLElement>(".mission-control__track");
  if (!track) return;
  const known = galleries.get(track);
  if (known) return known();

  const days = () => [...track.querySelectorAll<HTMLElement>(".mission-control__day")];
  const next = track.querySelector<HTMLElement>(".mission-control__next");
  const weigh = (node: HTMLElement) => {
    const middle = track.scrollTop + track.clientHeight / 2;
    const reach = Math.max(1, track.clientHeight * 0.38);
    const distance = Math.abs(node.offsetTop + node.offsetHeight / 2 - middle) / reach;
    const step = Math.min(distance, 2.4);
    node.style.opacity = String(Math.max(0.08, 1 - 0.55 * step));
    node.style.filter = step < 0.12 ? "" : `blur(${Math.min(5, (step - 0.12) * 2.2).toFixed(2)}px)`;
    return distance;
  };
  const paint = () => {
    let nearest = 0;
    let best = Infinity;
    days().forEach((node, i) => {
      const distance = weigh(node);
      if (distance < best) {
        best = distance;
        nearest = i;
      }
    });
    if (next) weigh(next);
    days().forEach((node, i) => node.toggleAttribute("data-centre", i === nearest));
    root.querySelectorAll(".mission-control__days button").forEach((button, i) => {
      if (i === nearest) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    });
  };
  const centreOn = (index: number, smooth: boolean) => {
    const node = days()[index];
    if (!node) return;
    track.scrollTo({ top: node.offsetTop - (track.clientHeight - node.offsetHeight) / 2, behavior: smooth ? "smooth" : "auto" });
  };
  const arrive = () => {
    centreOn(0, false);
    paint();
  };
  galleries.set(track, arrive);
  arrive();
  let scheduled = false;
  track.addEventListener("scroll", () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      paint();
    });
  });
  root.querySelectorAll(".mission-control__days button").forEach((button, i) => button.addEventListener("click", () => centreOn(i, true)));
}
