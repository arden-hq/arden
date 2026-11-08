export function clampToBounds(
  transform: { x: number; y: number },
  node: { left: number; top: number; right: number; bottom: number },
  bounds: { left: number; top: number; right: number; bottom: number }
): { x: number; y: number } {
  const axis = (delta: number, near: number, far: number) => Math.min(Math.max(delta, near), far);
  return {
    x: axis(transform.x, bounds.left - node.left, bounds.right - node.right),
    y: axis(transform.y, bounds.top - node.top, bounds.bottom - node.bottom)
  };
}
