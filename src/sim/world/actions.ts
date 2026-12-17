import {
  applyTerraformPreview,
  previewLevel,
  previewLower,
  previewRaise,
  TERRAFORM_RULES,
  type TerraformHost,
  type TerraformResult,
} from './terraform';

export { previewLevel, previewLower, previewRaise, TERRAFORM_RULES };
export type {
  TerraformAction,
  TerraformHost,
  TerraformPreview,
  TerraformResult,
  TerraformRoadEffect,
  TerraformState,
} from './terraform';

// WLD-008 terraforming actions. Each one previews first, so a blocked action never changes
// heights, roads, money or graph versions.
export function terraformRaise(host: TerraformHost, x: number, y: number): TerraformResult {
  return applyTerraformPreview(host, previewRaise(host, x, y));
}

export function terraformLower(host: TerraformHost, x: number, y: number): TerraformResult {
  return applyTerraformPreview(host, previewLower(host, x, y));
}

export function terraformLevel(
  host: TerraformHost,
  x: number,
  y: number,
  targetHeight: number,
): TerraformResult {
  return applyTerraformPreview(host, previewLevel(host, x, y, targetHeight));
}
