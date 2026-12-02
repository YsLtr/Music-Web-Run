export function queueForIndex(index: number, playlist: number[], all: number[]): number[] {
  if (index >= 0 && playlist.includes(index)) {
    return playlist;
  }
  return all;
}

export function nextIndexInQueue(currentIndex: number, queue: number[]): number {
  if (queue.length === 0) {
    return -1;
  }
  const position = queue.indexOf(currentIndex);
  if (position < 0) {
    return queue[0];
  }
  return queue[(position + 1) % queue.length];
}

export function resolveNextIndex(
  currentIndex: number,
  playlist: number[],
  all: number[],
): number {
  return nextIndexInQueue(currentIndex, queueForIndex(currentIndex, playlist, all));
}
