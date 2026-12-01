import type { AssetDef } from '../../shared/assets/catalog';
import { communityResidents } from '../../shared/assets/purpose';
import { amenityOf } from '../../shared/economy/amenity';
import { t } from '../i18n';
import type { MessageKey } from '../i18n/en';

const descriptions: Record<string, MessageKey> = {
  'builtin:cottage': 'design.cottage', 'builtin:cafe': 'design.cafe', 'builtin:bakery': 'design.bakery',
  'builtin:townhouse': 'design.townhouse', 'builtin:lighthouse': 'design.lighthouse',
};

export function assetDescription(def: AssetDef): string | undefined {
  if (def.hidden) return undefined;
  const key = descriptions[def.id];
  return def.prompt?.trim() || (key && t(key));
}

export function islandEffect(def: AssetDef): string {
  if (def.community) return t('design.residents', { n: communityResidents(def) });
  if (def.category === 'building') return t('design.shop');
  if (def.category === 'landmark') return t('design.landmark');
  const use = amenityOf(def);
  return t(use === 'none' ? 'studio.verdict.decor' : `use.${use}`);
}
