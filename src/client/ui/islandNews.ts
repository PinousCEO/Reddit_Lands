import type { EconomyDTO, IslandDTO } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { t } from '../i18n';

export const islandNews = (island: IslandDTO, economy: EconomyDTO | null) => {
  const events: { objectId: string; at: number; text: string }[] = [];
  const build = island.latestBuild;
  const object = build && island.objects.find(o => o.id === build.objectId);
  const asset = object && getBuiltinAsset(object.assetId);
  if (build && asset && !asset.hidden) {
    events.push({ ...build, text: t('news.built', { who: build.builder, name: asset.name }) });
  }
  let latestTrade: typeof events[number] | undefined;
  for (const place of economy?.places ?? []) {
    const name = place.label ?? place.name;
    const first = place.firstSale;
    if (first) events.push({ at: first.at, objectId: place.objectId, text: t('news.firstSale', { name, item: first.name, price: first.price }) });
    const sale = place.recentSales[0];
    if (sale && (!latestTrade || latestTrade.at < sale.at)) {
      latestTrade = { objectId: place.objectId, at: sale.at, text: t('news.trade', { name, item: sale.name, price: sale.price }) };
    }
  }
  const milestone = events.sort((a, b) => b.at - a.at)[0];
  if (!milestone || (latestTrade && latestTrade.at - milestone.at >= 86_400_000)) return latestTrade;
  return milestone;
};
