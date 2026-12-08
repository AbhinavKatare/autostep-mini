export type NonEmptyArray<T> = readonly [T, ...T[]];

export interface WeightedItem<T> {
  readonly value: T;
  readonly weight: number;
}

export interface Rng {
  next(): number;
  int(min: number, max: number): number;
  pick<T>(items: NonEmptyArray<T>): T;
  weighted<T>(items: NonEmptyArray<WeightedItem<T>>): T;
  chance(probability: number): boolean;
  shuffle<T>(items: readonly T[]): T[];
}

function mulberry32(initialSeed: number): () => number {
  let state = initialSeed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createRng(seed: number): Rng {
  const next = mulberry32(seed);

  const int = (min: number, max: number): number => {
    const low = Math.ceil(min);
    const high = Math.floor(max);
    return Math.floor(next() * (high - low + 1)) + low;
  };

  const pick = <T>(items: NonEmptyArray<T>): T => {
    const index = int(0, items.length - 1);
    const chosen = items[index];
    return chosen !== undefined ? chosen : items[0];
  };

  const weighted = <T>(items: NonEmptyArray<WeightedItem<T>>): T => {
    const total = items.reduce((sum, item) => sum + Math.max(0, item.weight), 0);
    if (total <= 0) {
      return items[0].value;
    }
    let cursor = next() * total;
    for (const item of items) {
      cursor -= Math.max(0, item.weight);
      if (cursor <= 0) {
        return item.value;
      }
    }
    return items[0].value;
  };

  const chance = (probability: number): boolean => next() < probability;

  const shuffle = <T>(items: readonly T[]): T[] => {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = int(0, i);
      const itemI = copy[i];
      const itemJ = copy[j];
      if (itemI !== undefined && itemJ !== undefined) {
        copy[i] = itemJ;
        copy[j] = itemI;
      }
    }
    return copy;
  };

  return { next, int, pick, weighted, chance, shuffle };
}
