import { getCompanyDetail } from '../../../../../../lib/server-api/companies';
import { getAsset } from '../../../../../../lib/server-api/assets';
import {
  getActiveLayouts,
  getLayout,
} from '../../../../../../lib/server-api/layouts';
import { throwUnlessFound } from '../../../../../../lib/server-api/core';
import { NewAssetFlow } from './new-asset-flow';
import { movementPrefillValues } from '../movement-prefill';

/**
 * New asset page. If the URL provides `?layout=<id>` we jump directly
 * into the form for that layout; otherwise the client picker renders
 * the full global catalog and PATCHes the URL when the operator
 * chooses one.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function NewAssetPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ layout?: string; prefillFrom?: string }>;
}) {
  const { id: companyId } = await params;
  const { layout: layoutId, prefillFrom: prefillParam } = await searchParams;

  const companyRes = await getCompanyDetail(companyId);
  const company = throwUnlessFound(companyRes, `/companies/${companyId}`);

  const [layouts, chosen] = await Promise.all([
    getActiveLayouts(),
    layoutId ? getLayout(layoutId) : Promise.resolve(null),
  ]);
  const chosenLayout = chosen?.layout ?? null;
  const prefillId =
    typeof prefillParam === 'string' && UUID_RE.test(prefillParam) ? prefillParam : null;
  const sourceAsset = prefillId ? await getAsset(companyId, prefillId) : null;
  const initialValues =
    chosenLayout && sourceAsset
      ? movementPrefillValues(
          {
            id: sourceAsset.id,
            layoutSlug: sourceAsset.layoutSlug,
            archivedAt: sourceAsset.archivedAt,
            fieldValues: sourceAsset.fieldValues,
          },
          chosenLayout,
        ) ?? undefined
      : undefined;
  const cancelHref =
    prefillId && sourceAsset
      ? `/admin/companies/${companyId}/assets/${sourceAsset.id}`
      : undefined;

  return (
    <NewAssetFlow
      companyId={companyId}
      companyName={company.name}
      layouts={layouts}
      initialLayout={chosenLayout}
      initialValues={initialValues}
      cancelHref={cancelHref}
    />
  );
}
