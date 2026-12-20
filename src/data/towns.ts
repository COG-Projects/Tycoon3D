// Town and city types. Add a new entry to add a new kind of town to the map.
export type TownKind = 'village' | 'town' | 'city';

export interface TownType {
  id: TownKind;
  name: string;
  // Target number of building tiles for a town of this kind.
  buildings: number;
  // How far buildings may spread from the town center, in tiles.
  radius: number;
  floorsMin: number;
  floorsMax: number;
  wallColors: number[];
  roofColors: number[];
  description: string;
}

export const TOWN_TYPES: TownType[] = [
  {
    id: 'village',
    name: 'Village',
    buildings: 7,
    radius: 3,
    floorsMin: 1,
    floorsMax: 1,
    wallColors: [0xe6dcc3, 0xdccfb2, 0xd7dcc8, 0xe9d6c0],
    roofColors: [0xa14f3c, 0x8a5a3a, 0x9a4a3a, 0x7a5a44],
    description: 'A small group of houses on the flat land.',
  },
  {
    id: 'town',
    name: 'Town',
    buildings: 16,
    radius: 5,
    floorsMin: 1,
    floorsMax: 2,
    wallColors: [0xe8dfca, 0xd9cdb4, 0xd6d2c4, 0xe3cfb4, 0xcfd6d4],
    roofColors: [0xa3523f, 0x7d5545, 0x8f4138, 0x6f5a4a],
    description: 'Houses, shops and a few taller blocks.',
  },
  {
    id: 'city',
    name: 'City',
    buildings: 32,
    radius: 8,
    floorsMin: 2,
    floorsMax: 4,
    wallColors: [0xd9dad6, 0xc9d0d8, 0xe1ddd2, 0xbfc8cc, 0xd8cfc0],
    roofColors: [0x5d6670, 0x6d7680, 0x4f5862, 0x7a7f84],
    description: 'Tall blocks and offices on many tiles.',
  },
];

export function getTownType(kind: string): TownType {
  const type = TOWN_TYPES.find((t) => t.id === kind);
  if (!type) throw new Error(`Unknown town kind: ${kind}`);
  return type;
}

export type TownGrowthGoalCategory = 'food' | 'goods' | 'fuel' | 'mail';

export interface TownGrowthGoal {
  // Daily town-demand category that makes the town grow fast.
  readonly category: TownGrowthGoalCategory;
  // Units of that category needed in one day to meet the goal.
  readonly amount: number;
}

// TWN-013: one daily growth cargo goal per town kind. A village has no goal.
// Growth is fast only on a day when the goal category is delivered at least once.
export const TOWN_GROWTH_GOALS: Readonly<Record<TownKind, TownGrowthGoal | null>> = Object.freeze({
  village: null,
  town: Object.freeze({ category: 'food' as const, amount: 1 }),
  city: Object.freeze({ category: 'goods' as const, amount: 1 }),
});

/** Daily growth goal for one town kind, or null for a village. */
export function townGrowthGoalFor(kind: string): TownGrowthGoal | null {
  return TOWN_GROWTH_GOALS[getTownType(kind).id];
}

// The map gets these towns, in this order.
export const TOWN_PLAN: readonly TownKind[] = ['city', 'town', 'town', 'village', 'village', 'village'];

// Town names, picked in a seeded random order.
export const TOWN_NAMES: readonly string[] = [
  'Alden',
  'Ashford',
  'Barrow',
  'Belmont',
  'Bramble',
  'Brookford',
  'Cedar Falls',
  'Coldwater',
  'Cove',
  'Cresthill',
  'Davenport',
  'Eastwick',
  'Elmwood',
  'Fairview',
  'Fernway',
  'Glenbrook',
  'Greenfield',
  'Harbour',
  'Highwater',
  'Hillcrest',
  'Ironbridge',
  'Juniper',
  'Kingsford',
  'Lakeside',
  'Larkfield',
  'Maplewood',
  'Millbrook',
  'Newport',
  'Northgate',
  'Oakvale',
  'Pinehurst',
  'Redfield',
  'Riverton',
  'Rockford',
  'Silverton',
  'Southbay',
  'Stonebridge',
  'Sunnyside',
  'Thornbury',
  'Westhaven',
  'Willowby',
  'Windmill',
  'Woodland',
  'Yorkfield',
];
