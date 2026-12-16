import { openEquipmentCode } from '../../../../lib/equipment-go';

export const dynamic = 'force-dynamic';

/**
 * `/go/equipment/{code}` — the permanent target of an equipment QR sticker.
 *
 * It lives outside `app/admin/**` on purpose: the admin shell layout must not
 * redirect before this handler has run (and it must not wrap a sticker scan in
 * a page render). Access is checked against the existing API with the session
 * cookie, and the code is resolved through the portable registry only.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ code: string }> },
): Promise<Response> {
  return openEquipmentCode((await params).code);
}
