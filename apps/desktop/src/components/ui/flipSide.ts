export function flipsToOpposite(need: number, room: number, oppositeRoom: number): boolean {
  return need > room && oppositeRoom > room;
}
