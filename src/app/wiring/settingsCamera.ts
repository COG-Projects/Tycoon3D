import { createLabelOverlay, type LabelOverlay } from '../../render/layers/labels';
import type { Renderer } from '../../render/renderer';
import type { KeybindManager } from '../../ui/panels/keybinds';
import { applyLiveKeybinds } from '../../ui/panels/hudShell';
import {
  DEFAULT_GAME_SETTINGS,
  SettingsController,
  applyCameraFieldOfView,
  labelMaxDistance,
  resolveGraphicsPixelRatio,
  type CameraPreferences,
  type GameSettings,
  type GraphicsPreferences,
  type LabelPreferences,
  type SettingsSection,
} from '../../ui/panels/settings';

export let cameraSettings: CameraPreferences = { ...DEFAULT_GAME_SETTINGS.camera };
export let settingsController: SettingsController | null = null;

let renderer!: Renderer;
let labelContainer: HTMLElement | null = null;
let labelOverlay: LabelOverlay | null = null;
let labelViewKey = '';

export function applyGraphicsSettings(graphics: GraphicsPreferences): void {
  renderer.webgl.setPixelRatio(resolveGraphicsPixelRatio(graphics.quality, window.devicePixelRatio || 1));
  renderer.resize();
}

export function applyCameraSettings(camera: CameraPreferences): void {
  cameraSettings = { ...camera };
  applyCameraFieldOfView(renderer.rig.camera, camera.fieldOfView);
}

export function applyLabelSettings(labels: LabelPreferences): void {
  if (!labelContainer) return;
  const key = `${labels.visible ? '1' : '0'}:${labels.showDistant ? '1' : '0'}`;
  if (!labelOverlay || key !== labelViewKey) {
    labelOverlay?.dispose();
    labelOverlay = createLabelOverlay(labelContainer, {
      visible: labels.visible,
      maxDistance: labelMaxDistance(labels.showDistant),
    });
    labelViewKey = key;
  } else {
    labelOverlay.setVisible(labels.visible);
  }
}

export function labelOverlayForFrame(): LabelOverlay | null {
  return labelOverlay;
}

export function wireSettingsCamera(options: {
  renderer: Renderer;
  keybinds: KeybindManager;
}): SettingsController {
  renderer = options.renderer;
  labelContainer = document.getElementById('label-layer');
  settingsController = new SettingsController({
    keybinds: options.keybinds,
    callbacks: {
      onApply: (settings: GameSettings, changed: readonly SettingsSection[]) => {
        if (changed.includes('graphics')) applyGraphicsSettings(settings.graphics);
        if (changed.includes('camera')) applyCameraSettings(settings.camera);
        if (changed.includes('labels')) applyLabelSettings(settings.labels);
        // UI-085: rebinding or resetting a shortcut updates badges, titles and help text at once.
        if (changed.includes('keybinds')) applyLiveKeybinds(options.keybinds, document);
      },
    },
  });
  return settingsController;
}
