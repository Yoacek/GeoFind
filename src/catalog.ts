import rows from './data/catalog.json';

export type Level = 'province' | 'subprovince' | 'area' | 'term';

export interface Unit {
  id: string;
  name: string;
  level: Level;
  parentId: string | null;
  color: string;
  note?: string;
  location?: string;
  source?: string;
}

export const levels: Record<Level, string> = {
  province: 'Provincie',
  subprovince: 'Subprovincie',
  area: 'Oblasti',
  term: 'Pojmy',
};

export const units = rows as Unit[];
export const unitsById = new Map(units.map(unit => [unit.id, unit]));

export function ancestors(unit: Unit): Unit[] {
  const path: Unit[] = [];
  let current = unit.parentId ? unitsById.get(unit.parentId) : undefined;
  while (current) {
    path.unshift(current);
    current = current.parentId ? unitsById.get(current.parentId) : undefined;
  }
  return path;
}

export function inBranch(unit: Unit, branch: string) {
  return !branch || unit.id === branch || ancestors(unit).some(parent => parent.id === branch);
}

export function searchKey(text: string) {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('cs').trim();
}
