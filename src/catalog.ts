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

const groupColors: Record<string, string> = {
  'ceska-vysocina': '#80a66b', 'stredoevropska-nizina': '#c4bdad',
  'zapadni-karpaty': '#719fce', 'zapadopanonska-panev': '#d6b471',
  'sumavska-soustava': '#b476b7', 'ceskomoravska-soustava': '#d3c76a',
  'krusnohorska-soustava': '#8593c6', 'krkonossko-jesenicka-soustava': '#d67d81',
  'poberounska-soustava': '#b78a5d', 'ceska-tabule': '#82a75e',
  'stredopolske-niziny': '#bec4be', 'vnekarpatske-snizeniny': '#74a6da',
  'vnejsi-zapadni-karpaty': '#69b6ad', 'videnska-panev': '#bacd7c',
};
export const units: Unit[] = (rows as Unit[]).map(unit => ({
  ...unit, color: groupColors[unit.id] ?? unit.color,
}));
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
