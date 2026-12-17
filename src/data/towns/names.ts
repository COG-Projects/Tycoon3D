// Town name and local flavor data (TWN-002). Plain TypeScript data, no Three.js.
//
// Names and flavor text are data-driven: the selection and save code in
// src/sim/towns/names.ts only reads these tables. Every name is unique within the pool
// (case-insensitive) and no name matches an industry, town kind or default company name.
// Flavor entries describe the character of a town; each has a title, a sentence of local
// color and a list of tags that the UI or future systems can use.

import type { TownKind } from '../towns';
import { TOWN_NAMES } from '../towns';

export type TownNameKind = TownKind | 'any';

export interface TownNameEntry {
  name: string;
  /** Preferred town kind. 'any' names can be used for every kind. */
  kind: TownNameKind;
}

export interface TownFlavorDef {
  id: string;
  /** Short local flavor title shown with the town name. */
  title: string;
  /** One or two sentences of local flavor text. */
  description: string;
  /** Town kinds this flavor suits. */
  kinds: readonly TownKind[];
  /** Short tags for UI grouping or future demand hooks. */
  tags: readonly string[];
}

// The original 44 names from src/data/towns.ts stay available for every town kind.
const BASE_NAME_ENTRIES: readonly TownNameEntry[] = TOWN_NAMES.map((name) => ({
  name,
  kind: 'any' as const,
}));

// Additional Stage 4 names, grouped by the town kind they suit best.
const EXPANDED_NAME_ENTRIES: readonly TownNameEntry[] = [
  // Villages.
  { name: 'Alder Creek', kind: 'village' },
  { name: 'Birchwood', kind: 'village' },
  { name: 'Bramblewick', kind: 'village' },
  { name: 'Cedar Hollow', kind: 'village' },
  { name: 'Cloverdale', kind: 'village' },
  { name: 'Dewford', kind: 'village' },
  { name: 'Elmstead', kind: 'village' },
  { name: 'Foxglove', kind: 'village' },
  { name: 'Hazelton', kind: 'village' },
  { name: 'Heatherby', kind: 'village' },
  { name: 'Maple Hollow', kind: 'village' },
  { name: 'Meadowgate', kind: 'village' },
  { name: 'Oakbourne', kind: 'village' },
  { name: 'Pine Hollow', kind: 'village' },
  { name: 'Sagebrook', kind: 'village' },
  { name: 'Thistledown', kind: 'village' },
  { name: 'Willowmere', kind: 'village' },
  { name: 'Wrenfield', kind: 'village' },
  // Towns.
  { name: 'Ambermarket', kind: 'town' },
  { name: 'Ashbourne', kind: 'town' },
  { name: 'Bridgewater', kind: 'town' },
  { name: 'Copperfield', kind: 'town' },
  { name: 'Drayton', kind: 'town' },
  { name: 'Fairhaven', kind: 'town' },
  { name: 'Greenmarket', kind: 'town' },
  { name: 'Harlow', kind: 'town' },
  { name: 'Kingswell', kind: 'town' },
  { name: 'Longbridge', kind: 'town' },
  { name: 'Marlow', kind: 'town' },
  { name: 'Millfield', kind: 'town' },
  { name: 'Northbridge', kind: 'town' },
  { name: 'Redbridge', kind: 'town' },
  { name: 'Stonewell', kind: 'town' },
  { name: 'Westmere', kind: 'town' },
  // Cities.
  { name: 'Anchor Bay', kind: 'city' },
  { name: 'Crown Heights', kind: 'city' },
  { name: 'Emerald Row', kind: 'city' },
  { name: 'Grandview', kind: 'city' },
  { name: 'Harbor Point', kind: 'city' },
  { name: 'Meridian', kind: 'city' },
  { name: 'Northstar', kind: 'city' },
  { name: 'Summit', kind: 'city' },
  { name: 'Vista Park', kind: 'city' },
  { name: 'Westgate', kind: 'city' },
];

/** Complete town name pool, in deterministic data order. */
export const TOWN_NAME_DATA: readonly TownNameEntry[] = [
  ...BASE_NAME_ENTRIES,
  ...EXPANDED_NAME_ENTRIES,
];

/** Local flavor entries. Every town kind has several matching entries. */
export const TOWN_FLAVOR_DATA: readonly TownFlavorDef[] = [
  {
    id: 'market_crossing',
    title: 'Market Crossing',
    description: 'Trucks meet at the old market square, where every delivery is counted twice.',
    kinds: ['town', 'city'],
    tags: ['goods', 'market'],
  },
  {
    id: 'orchard_village',
    title: 'Orchard Village',
    description: 'Low houses sit among fruit trees and the morning air smells of fresh bread.',
    kinds: ['village', 'town'],
    tags: ['food'],
  },
  {
    id: 'dairy_meadow',
    title: 'Dairy Meadow',
    description: 'Cattle graze on the flat green edge of town, and milk cans line the lane.',
    kinds: ['village'],
    tags: ['food'],
  },
  {
    id: 'riverside_wharf',
    title: 'Riverside Wharf',
    description: 'Barges and trucks share the riverbank, and the wharf lamps burn late.',
    kinds: ['town', 'city'],
    tags: ['water', 'fuel', 'goods'],
  },
  {
    id: 'hilltop_beacon',
    title: 'Hilltop Beacon',
    description: 'A signal fire on the ridge once warned the valley of every approaching storm.',
    kinds: ['village', 'town'],
    tags: ['hills'],
  },
  {
    id: 'rail_junction',
    title: 'Rail Junction',
    description: 'Two lines cross at the edge of town, and the mail sack always arrives first.',
    kinds: ['town', 'city'],
    tags: ['rail', 'mail'],
  },
  {
    id: 'post_quarter',
    title: 'Post Quarter',
    description: 'Sorting tables fill the old halls and parcels leave in every direction.',
    kinds: ['city'],
    tags: ['mail'],
  },
  {
    id: 'forge_quarter',
    title: 'Forge Quarter',
    description: 'Furnaces glow after dark and workshops keep the town running on fuel and steel.',
    kinds: ['town', 'city'],
    tags: ['industry', 'fuel'],
  },
  {
    id: 'timber_yard',
    title: 'Timber Yard',
    description: 'Stacked logs border the road and the sawdust smell follows every truck.',
    kinds: ['village'],
    tags: ['industry', 'goods'],
  },
  {
    id: 'harbor_steps',
    title: 'Harbor Steps',
    description: 'Stone steps lead down to the docks, where cargo cranes work through the tide.',
    kinds: ['city'],
    tags: ['water', 'goods', 'fuel'],
  },
  {
    id: 'garden_suburb',
    title: 'Garden Suburb',
    description: 'Small gardens and corner shops fill the quiet streets behind the main road.',
    kinds: ['city'],
    tags: ['food', 'goods'],
  },
  {
    id: 'old_station',
    title: 'Old Station',
    description: 'The timber station still handles mail, parcels and the occasional passenger.',
    kinds: ['village', 'town', 'city'],
    tags: ['rail', 'mail'],
  },
  {
    id: 'workshop_row',
    title: 'Workshop Row',
    description: 'Repair shops, stores and small workshops line one busy stretch of road.',
    kinds: ['town'],
    tags: ['industry', 'goods'],
  },
  {
    id: 'canal_bend',
    title: 'Canal Bend',
    description: 'Slow water turns past the fuel yard and mirrors the houses along the bank.',
    kinds: ['village', 'town'],
    tags: ['water', 'fuel'],
  },
];
