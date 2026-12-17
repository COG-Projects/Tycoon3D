import { simModules } from '../generated/sim';
import { renderLayers } from '../generated/render';
import { uiPanels } from '../generated/ui';
import { audioCues } from '../generated/audio';
import { dataPacks } from '../generated/data';
import { saveMigrations } from '../generated/save';

export { simModules, renderLayers, uiPanels, audioCues, dataPacks, saveMigrations };

export const registries = {
  sim: simModules,
  render: renderLayers,
  ui: uiPanels,
  audio: audioCues,
  data: dataPacks,
  save: saveMigrations,
};
