export const registryStatusText = {
  'registry-conflict': 'Two project registries disagree; finish the harness switch',
  'registry-descriptor': 'Mac project registry switch is invalid; check registry-source.json on your Mac',
  'registry-unavailable': 'HarnessNext project registry is missing or unsafe; check it on your Mac',
  'registry-writer': 'HarnessNext project writer is missing or unsafe; check it on your Mac',
  'registry-legacy': 'The legacy project registry cannot be verified; finish the harness switch on your Mac',
  'registry-copy': 'Project registries match; move the legacy registry aside to enable New, Open, and Add',
} as const;

export type RegistryStatus = keyof typeof registryStatusText;
export function cleanRegistryStatus(value: unknown): RegistryStatus | undefined {
  if (typeof value === 'string' && Object.hasOwn(registryStatusText, value)) return value as RegistryStatus;
}
