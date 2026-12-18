'use client';

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useRouter } from 'next/navigation';
import { FormattedDateTime } from '../../../../../lib/timezone-context';
import {
  ACT_EQUIPMENT_SLUGS,
  ACT_PARTY_SLUG,
  type ActKind,
  type ActScanSessionView,
  type ActView,
} from '@weavestream/shared';
import { apiFetch } from '../../../../../lib/api';
import { randomClientId } from '@weavestream/shared/browser';
import { Btn, Field, Input, Select } from '../../../../../components/ui';
import { moveActLine, type ActLineDraft } from './act-lines';
import {
  MANUAL_ACT_KINDS,
  actDefaultParty,
  actDefaultPartyHint,
  actDraftPayload,
  actKindChoices,
  actKindHint,
  actKindOptionLabel,
  actLinesKeptNotice,
  actOperationFields,
  actPostGap,
  actTransferSearchHint,
  type ActDraftLinePayload,
} from './act-labels';
import {
  appendEquipmentPage,
  equipmentMatchLabel,
  equipmentPageIsCurrent,
  equipmentPickRefusal,
  equipmentSearchPath,
  type ActEquipmentHit,
} from './act-equipment';
import {
  AssetReferencePicker,
  type AssetReferencePickerStrings,
} from '../assets/asset-reference-picker';

type LayoutOption = { id: string; slug: string; name: string };
type RefValue = { id: string; name: string } | null;

const EQUIPMENT = new Set<string>(ACT_EQUIPMENT_SLUGS);
const EQUIPMENT_DEBOUNCE_MS = 250;

/** Russian microcopy for the shared participant picker — the asset form
 * keeps the English defaults when `strings` is not passed. */
const PARTY_PICKER_STRINGS: Partial<AssetReferencePickerStrings> = {
  pickPlaceholder: 'Выберите запись…',
  searchPlaceholder: 'Поиск по имени или полям',
  loading: 'поиск…',
  emptyNoResults: 'Ничего не найдено.',
  emptyNone: 'Записей пока нет.',
  failed: 'Не удалось загрузить список.',
  retry: 'Повторить',
  removeLabel: 'Очистить',
  archivedNote: '(в архиве)',
  noTargetLayout: 'Для этого поля не настроен тип записи.',
};

const PARTY_CONTROL_STYLE: CSSProperties = {
  background: 'var(--panel-2)',
  border: '1px solid var(--line-2)',
  borderRadius: 5,
  fontSize: 13,
  fontFamily: 'var(--font-sans)',
  color: 'var(--text)',
  width: '100%',
  boxSizing: 'border-box',
};

/** Fixed Russian messages without raw backend details: the API problem
 * bodies are English, so known statuses get an actionable line and the
 * rest a stable code reference. */
function saveErrorMessage(status: number): string {
  if (status === 409) {
    return 'Черновик устарел: оборудование или другие данные изменились. Обновите страницу и сохраните снова.';
  }
  if (status === 400) return 'Проверьте заполнение полей акта.';
  return `Не удалось сохранить черновик (код ${status}).`;
}

function postErrorMessage(status: number): string {
  if (status === 409) {
    return 'Не удалось провести акт: данные изменились или это уже не черновик. Обновите страницу и повторите.';
  }
  if (status === 400) return 'Проверьте строки акта: нужно оборудование этой компании.';
  return `Не удалось провести акт (код ${status}).`;
}

const CONNECTION_ERROR = 'Не удалось соединиться с сервером. Проверьте соединение и повторите.';

/** How often the desktop follows the draft while a scan session is open. */
const SCAN_POLL_MS = 3000;

/** A failed poll is an outage, never "no lines": the last view stays. */
const POLL_ERROR = 'Нет связи с сервером — показаны последние полученные строки.';

function scanStopErrorMessage(status: number): string {
  if (status === 404) return 'Сеанс уже закрыт, но форма ещё заморожена — нажмите «Завершить» ещё раз.';
  return `Не удалось завершить сканирование (код ${status}). Телефон ещё может добавлять строки — повторите.`;
}

function scanReloadErrorMessage(status: number): string {
  return `Сеанс завершён, но свежий черновик не загрузился (код ${status}). Повторите — добавленные строки сохранены на сервере.`;
}

/** ActView items carry a flat line location. Shared types gain it with the API. */
function readLineDestination(item: ActView['items'][number]): Pick<ActLineDraft, 'destination' | 'destinationFromServer'> {
  const extra = item as ActView['items'][number] & {
    destinationId?: string | null;
    destinationName?: string | null;
  };
  if (!extra.destinationId) return { destination: null, destinationFromServer: false };
  return {
    destination: { id: extra.destinationId, name: extra.destinationName || extra.destinationId },
    destinationFromServer: true,
  };
}

function fromItems(items: ActView['items']): ActLineDraft[] {
  return items.map((item) => ({
    assetId: item.assetId,
    label: item.assetName,
    layoutSlug: item.layoutSlug,
    position: item.position,
    expectedVersion: item.expectedVersion,
    movementId: item.movementId,
    ...readLineDestination(item),
  }));
}

/** Omit the key unless the user set a line location or cleared a stored one. */
function linePayload(line: ActLineDraft, index: number, lineLocation: boolean): ActDraftLinePayload {
  const row: ActDraftLinePayload = { assetId: line.assetId, position: index + 1 };
  if (!lineLocation) return row;
  if (line.destination) row.destinationId = line.destination.id;
  else if (line.destinationFromServer) row.destinationId = null;
  return row;
}

function scanStartErrorMessage(status: number): string {
  if (status === 409) return 'Черновик уже не черновик — добавление с телефона закрыто. Обновите страницу.';
  if (status === 403) return 'Нет прав на добавление оборудования в этой компании.';
  return `Не удалось открыть сканирование (код ${status}).`;
}

export function ActEditor({
  companyId,
  layouts,
  act,
  canPost = false,
  currentEmployee = null,
}: {
  companyId: string;
  layouts: LayoutOption[];
  act?: ActView;
  /** Server already checked company.manage (or super admin) plus asset.write. */
  canPost?: boolean;
  /**
   * Employee card of the signed-in user, when the page already knows it.
   * There is no user-to-employee link here, so the page usually passes null
   * and the form asks the user to pick the card.
   */
  currentEmployee?: RefValue;
}) {
  const router = useRouter();
  const [posted, setPosted] = useState<ActView | null>(act?.status === 'posted' ? act : null);
  const shown = posted ?? act;
  const locked = shown !== undefined && shown.status !== 'draft';
  /** ws-af2 scan mode: while a phone session is open the desktop form is
   * read-only — no local edits, no save, no posting — so the phone is the
   * only writer and polling can show server lines without ever clobbering
   * anything. Exiting reloads the fresh draft before editing resumes. */
  const [scan, setScan] = useState<ActScanSessionView | null>(null);
  const [scanQr, setScanQr] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  /** Sticky while any poll tick fails; cleared by the first success. */
  const [pollError, setPollError] = useState<string | null>(null);
  /** The dirty form must never be saved silently to open a scan: the user
   * chooses an explicit save, or drops the idea. */
  const [scanPrompt, setScanPrompt] = useState(false);
  /** Version of the last applied poll view — a late stale tick must never
   * roll the shown lines back. */
  const pollVersionRef = useRef<number>(act?.version ?? 1);
  const frozen = locked || scan !== null;
  /** Read-only display: the number is server-assigned at first save and
   * never edited here — neither for auto numbers nor for legacy ones. */
  const number = shown?.number ?? '';
  const [eventAt, setEventAt] = useState(toLocalInput(act?.eventAt));
  const [kind, setKind] = useState<ActKind>(act?.kind ?? 'v2');
  const [organization, setOrganization] = useState<RefValue>(act?.organization ?? null);
  const [previousUser, setPreviousUser] = useState<RefValue>(
    act ? (act.previousUser ?? null) : actDefaultParty('v2', 'previousUser', currentEmployee),
  );
  const [nextUser, setNextUser] = useState<RefValue>(
    act ? (act.nextUser ?? null) : actDefaultParty('v2', 'nextUser', currentEmployee),
  );
  const [origin, setOrigin] = useState<RefValue>(act?.origin ?? null);
  const [destination, setDestination] = useState<RefValue>(act?.destination ?? null);
  const [lines, setLines] = useState<ActLineDraft[]>(() => fromItems(act?.items ?? []));
  /** Lines stay when the kind or the transfer sender changes. The user removes them. */
  const [lineNotice, setLineNotice] = useState<'kind' | 'sender' | null>(null);
  const [version, setVersion] = useState(act?.version ?? 1);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const bySlug = useMemo(() => new Map(layouts.map((layout) => [layout.slug, layout])), [layouts]);
  const equipmentLayouts = layouts.filter((layout) => EQUIPMENT.has(layout.slug));
  /** Kinds the server refuses to post automatically — never offered as ready. */
  const manualKind = MANUAL_ACT_KINDS.has(kind);
  const [duplicateId, setDuplicateId] = useState<string | null>(null);
  /** True when the on-screen form differs from the saved draft. A dirty
   * form is never saved silently to start a scan session. */
  const dirty = act !== undefined && !locked && (
    kind !== act.kind ||
    eventAt !== toLocalInput(act.eventAt) ||
    organization?.id !== act.organization?.id ||
    previousUser?.id !== act.previousUser?.id ||
    nextUser?.id !== act.nextUser?.id ||
    origin?.id !== act.origin?.id ||
    destination?.id !== act.destination?.id ||
    lines.length !== act.items.length ||
    lines.some((line, index) => {
      const saved = act.items[index];
      if (!saved) return true;
      return line.assetId !== saved.assetId
        || line.position !== saved.position
        || (line.destination?.id ?? null) !== (readLineDestination(saved).destination?.id ?? null);
    })
  );
  const operation = actOperationFields(kind);
  const postGap = actPostGap({
    kind,
    previousUserId: previousUser?.id ?? null,
    nextUserId: nextUser?.id ?? null,
    originId: origin?.id ?? null,
    destinationId: destination?.id ?? null,
    lineCount: lines.length,
    linesMissingLocation: lines.filter((line) => !line.destination).length,
  });
  const defaultPartyHint = !act && !currentEmployee ? actDefaultPartyHint(kind) : null;
  /** One idempotency key per new-act session. A rejected request is an
   * unknown outcome, so the key is never rotated automatically: retrying
   * the same payload returns the same act, and a payload edited after an
   * unknown outcome surfaces the explicit duplicate-conflict action
   * instead of silently creating a second act. */
  const createKeyRef = useRef<string | null>(null);

  /** Saves the form. `true` only when the saved state is on screen — a
   * rejected or unknown request keeps the draft as it was. */
  async function save(): Promise<boolean> {
    setPending(true);
    setError(null);
    setDuplicateId(null);
    const body = actDraftPayload({
      mode: act ? 'patch' : 'create',
      eventAt: new Date(eventAt).toISOString(),
      kind,
      organizationId: organization?.id ?? null,
      previousUserId: previousUser?.id ?? null,
      nextUserId: nextUser?.id ?? null,
      originId: origin?.id ?? null,
      destinationId: destination?.id ?? null,
      version,
      items: lines.map((line, index) => linePayload(line, index, actOperationFields(kind).lineLocation)),
    });
    try {
      const res = act
        ? await apiFetch<ActView>(`/companies/${companyId}/acts/${act.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ ...body, version }),
          })
        : await apiFetch<ActView>(`/companies/${companyId}/acts`, {
            method: 'POST',
            body: JSON.stringify({
              ...body,
              clientKey: (createKeyRef.current ??= randomClientId()),
            }),
          });
      if (!res.ok || !res.data) {
        if (!act && res.status === 409 && duplicateKeyActId(res.problem)) {
          // A create already happened under this key with other data.
          // Keep every field on screen; the user decides explicitly.
          setDuplicateId(duplicateKeyActId(res.problem));
          return false;
        }
        setError(saveErrorMessage(res.status));
        return false;
      }
      if (!act) {
        router.push(`/admin/companies/${companyId}/acts/${res.data.id}`);
        return false;
      }
      setVersion(res.data.version);
      setLines(fromItems(res.data.items));
      router.refresh();
      return true;
    } catch {
      // A rejected request is "unknown", not a failed save — the draft
      // stays on screen and the user can retry.
      setError(CONNECTION_ERROR);
      return false;
    } finally {
      setPending(false);
    }
  }

  async function postAct() {
    if (!act) return;
    setPending(true);
    setError(null);
    try {
      const res = await apiFetch<ActView>(`/companies/${companyId}/acts/${act.id}/post`, { method: 'POST' });
      if (!res.ok || !res.data) {
        setError(postErrorMessage(res.status));
        return;
      }
      setPosted(res.data);
      setVersion(res.data.version);
      setLines(fromItems(res.data.items));
      router.refresh();
    } catch {
      setError(CONNECTION_ERROR);
    } finally {
      setPending(false);
    }
  }

  /** Open a phone scan session for THIS saved draft. The QR carries only
   * an opaque session id; the phone user still signs in with a normal
   * account and every append is re-authorized server-side. The session is
   * tracked as soon as the server confirms it — before the QR is rendered
   * — so a lazy-import or rendering failure can never leave an active
   * session nobody can close; the panel then offers a fresh QR (which
   * revokes the old one) or an explicit finish. */
  async function startScan(): Promise<void> {
    if (!act) return;
    setPending(true);
    setScanError(null);
    setPollError(null);
    try {
      const res = await apiFetch<ActScanSessionView>(
        `/companies/${companyId}/acts/${act.id}/scan-sessions`,
        { method: 'POST' },
      );
      if (!res.ok || !res.data) {
        setScanError(res.status === 0 ? CONNECTION_ERROR : scanStartErrorMessage(res.status));
        return;
      }
      pollVersionRef.current = version;
      setScan(res.data);
      // Lazy: the QR renderer joins the bundle only when scanning starts.
      try {
        const QRCode = await import('qrcode');
        const url = `${window.location.origin}/admin/companies/${companyId}/acts/${act.id}/scan/${res.data.sessionId}`;
        const qr = await QRCode.toDataURL(url, { margin: 2, errorCorrectionLevel: 'Q' });
        setScanQr(qr);
      } catch {
        // The session is open and tracked, only its picture failed: the
        // user can regenerate the QR or finish from the panel.
        setScanQr(null);
        setScanError('QR не отобразился. Нажмите «Новый QR» или завершите сеанс.');
      }
    } catch {
      setScanError(CONNECTION_ERROR);
    } finally {
      setPending(false);
    }
  }

  /** Close the session and load the fresh draft — scanned lines included —
   * before normal editing resumes. Read-only ends only on a confirmed
   * revoke AND a successful fresh load: a failed or unknown revoke keeps
   * the mode frozen (the phone may still be writing), and so does a failed
   * draft load. Both failures are said out loud with a retry; the mode
   * also ends by itself when the poll sees the act posted. */
  async function stopScan(): Promise<void> {
    if (!act || !scan) return;
    setPending(true);
    setScanError(null);
    try {
      const revoked = await apiFetch(
        `/companies/${companyId}/acts/${act.id}/scan-sessions/${scan.sessionId}/revoke`,
        { method: 'POST' },
      );
      // A repeat revoke is an idempotent no-op, but a refusal or a
      // network loss is an unknown outcome: the phone may still write, so
      // the form stays frozen and the user retries.
      if (!revoked.ok) {
        setScanError(revoked.status === 0 ? CONNECTION_ERROR : scanStopErrorMessage(revoked.status));
        return;
      }
      const res = await apiFetch<ActView>(`/companies/${companyId}/acts/${act.id}`);
      if (!res.ok || !res.data) {
        // The session is closed, but the fresh draft is not on screen
        // yet. Stay read-only — the retry re-runs the (idempotent) revoke
        // and reloads.
        setScanError(res.status === 0 ? CONNECTION_ERROR : scanReloadErrorMessage(res.status));
        return;
      }
      if (res.data.status !== 'draft') setPosted(res.data);
      else {
        setVersion(res.data.version);
        setEventAt(toLocalInput(res.data.eventAt));
        setKind(res.data.kind);
        setOrganization(res.data.organization ? { id: res.data.organization.id, name: res.data.organization.name } : null);
        setPreviousUser(res.data.previousUser ? { id: res.data.previousUser.id, name: res.data.previousUser.name } : null);
        setNextUser(res.data.nextUser ? { id: res.data.nextUser.id, name: res.data.nextUser.name } : null);
        setOrigin(res.data.origin ? { id: res.data.origin.id, name: res.data.origin.name } : null);
        setDestination(res.data.destination ? { id: res.data.destination.id, name: res.data.destination.name } : null);
        setLines(fromItems(res.data.items));
        router.refresh();
      }
      // Confirmed closed AND the fresh draft is on screen: read-only ends.
      setScan(null);
      setScanQr(null);
    } catch {
      setScanError(CONNECTION_ERROR);
    } finally {
      setPending(false);
    }
  }

  // Follow the draft while a scan session is open. The form is frozen, so
  // the server view is the only writer and replacing lines is lossless.
  // A poll that fails is an outage, not "no lines": the last view stays
  // and a short banner says so until a tick succeeds again. One tick at
  // a time, and a stale reply that lands after a newer one is dropped by
  // the version guard — the shown lines can never roll back. The loop
  // exists only while the mode is open — no WebSocket, no background load.
  useEffect(() => {
    if (!scan || !act) return;
    let cancelled = false;
    let inFlight = false;
    const tick = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const res = await apiFetch<ActView>(`/companies/${companyId}/acts/${act.id}`);
        if (cancelled || !res.ok || !res.data) {
          if (!cancelled) setPollError(POLL_ERROR);
          return;
        }
        if (res.data.status !== 'draft') {
          // Someone posted the draft elsewhere: scanning is closed by the
          // server, so the mode ends here too.
          setPosted(res.data);
          setPollError(null);
          setScan(null);
          setScanQr(null);
          return;
        }
        // Stale tick after a newer one: keep the newer view.
        if (res.data.version < pollVersionRef.current) return;
        pollVersionRef.current = res.data.version;
        setPollError(null);
        setVersion(res.data.version);
        setLines(fromItems(res.data.items));
      } catch {
        if (!cancelled) setPollError(POLL_ERROR);
      } finally {
        inFlight = false;
      }
    };
    const timer = setInterval(() => void tick(), SCAN_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [scan, act, companyId]);

  function changeKind(next: ActKind) {
    if (next === kind) return;
    if (lines.length > 0) setLineNotice('kind');
    if (!act && currentEmployee) {
      if (next === 'v2') setPreviousUser((cur) => cur ?? currentEmployee);
      if (next === 'v7') setNextUser((cur) => cur ?? currentEmployee);
    }
    setKind(next);
  }

  function changePreviousUser(next: RefValue) {
    if (operation.senderBound && lines.length > 0 && next?.id !== previousUser?.id) setLineNotice('sender');
    setPreviousUser(next);
  }

  function addLine(row: { id: string; name: string }, slug: string) {
    if (lines.some((line) => line.assetId === row.id)) {
      setError('Это оборудование уже в акте.');
      return;
    }
    setError(null);
    setLines((cur) => [
      ...cur,
      {
        assetId: row.id,
        label: row.name,
        layoutSlug: slug,
        position: cur.length + 1,
        expectedVersion: null,
      },
    ]);
  }

  const result = shown?.status === 'posted' ? shown : null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {result && (
        <div>
          <div style={{ fontSize: 13 }}>
            Проведён {result.postedAt?.slice(0, 16).replace('T', ' ')} пользователем{' '}
            {result.postedByName ?? result.postedById}.
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 }}>
            {result.items.map((item) => item.movementId ? (
              <a key={item.id} href={`/admin/companies/${companyId}/assets/${item.movementId}`}>
                Строка {item.position}: {item.assetName}
              </a>
            ) : null)}
          </div>
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
        <Field label="Номер" htmlFor="act-number">
          <Input
            id="act-number"
            value={number}
            disabled
            placeholder={number ? undefined : 'Присвоится автоматически при сохранении'}
            readOnly
            aria-readonly="true"
          />
        </Field>
        <Field label="Дата" htmlFor="act-when">
          <Input id="act-when" type="datetime-local" value={eventAt} disabled={frozen} onChange={(e) => setEventAt(e.target.value)} />
        </Field>
        <Field label="Вид операции" htmlFor="act-kind">
          <Select id="act-kind" value={kind} disabled={frozen} onChange={(e) => changeKind(e.target.value as ActKind)}>
            {actKindChoices(kind).map((value) => (
              <option key={value} value={value}>{actKindOptionLabel(value)}</option>
            ))}
          </Select>
        </Field>
      </div>
      <div role="status" style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: -8 }}>{actKindHint(kind)}</div>
      {!locked && postGap && (
        <div role="status" style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: -8 }}>{postGap}</div>
      )}
      {!locked && manualKind && (
        <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: -8 }}>
          Для этого вида акта автоматическая проводка не поддерживается — он сохраняется только как черновик.
        </div>
      )}
      {scan && (
        <div style={{ border: '1px solid var(--line-2)', borderRadius: 5, padding: 12, display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          {scanQr && (
            // A data URL rendered in memory: next/image cannot optimize or
            // resize it, so a plain img is the cheaper correct element.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={scanQr} alt="QR-код для подключения телефона" width={168} height={168} />
          )}
          <div style={{ flex: 1, minWidth: 220, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>Добавление с телефона открыто</div>
            <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
              Наведите камеру телефона на этот QR и войдите вашим обычным аккаунтом.
              Строки появятся здесь автоматически. Пока сканирование открыто, форма на этом экране не изменяется.
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
              QR действует до <FormattedDateTime value={new Date(scan.expiresAt)} />. После завершения форма обновится свежим черновиком.
            </div>
            {pollError && (
              <div role="status" style={{ fontSize: 12.5, color: 'var(--muted)' }}>{pollError}</div>
            )}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Btn kind="primary" disabled={pending} onClick={() => void stopScan()}>Завершить</Btn>
              <Btn kind="outline" disabled={pending} onClick={() => void startScan()}>Новый QR</Btn>
            </div>
          </div>
        </div>
      )}
      {scanError && <div role="alert" style={{ color: 'var(--danger)', fontSize: 13 }}>{scanError}</div>}
      {!locked && !scan && act && (
        <div>
          <Btn kind="outline" disabled={pending} onClick={() => (dirty ? setScanPrompt(true) : void startScan())}>
            Добавлять с телефона
          </Btn>
          {scanPrompt && dirty && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
              <span style={{ flex: 1, minWidth: 200, fontSize: 12.5, color: 'var(--muted)' }}>
                Чтобы подключить телефон, сначала сохраните черновик. Несохранённые правки не потеряются и не сохранятся молча.
              </span>
              <Btn kind="primary" size="sm" disabled={pending} onClick={async () => { setScanPrompt(false); if (await save()) void startScan(); }}>
                Сохранить и подключить
              </Btn>
              <Btn kind="ghost" size="sm" onClick={() => setScanPrompt(false)}>Не сейчас</Btn>
            </div>
          )}
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
        <ActPartyField label="Организация" companyId={companyId} layoutId={bySlug.get(ACT_PARTY_SLUG.organization)?.id ?? null} value={organization} disabled={frozen} onChange={setOrganization} />
        {operation.parties.includes('previousUser') && (
          <ActPartyField label="Сдал" companyId={companyId} layoutId={bySlug.get(ACT_PARTY_SLUG.previousUser)?.id ?? null} value={previousUser} disabled={frozen} onChange={changePreviousUser} />
        )}
        {operation.parties.includes('nextUser') && (
          <ActPartyField label="Принял" companyId={companyId} layoutId={bySlug.get(ACT_PARTY_SLUG.nextUser)?.id ?? null} value={nextUser} disabled={frozen} onChange={setNextUser} />
        )}
        {operation.parties.includes('origin') && (
          <ActPartyField label="Откуда" companyId={companyId} layoutId={bySlug.get(ACT_PARTY_SLUG.origin)?.id ?? null} value={origin} disabled={frozen} onChange={setOrigin} />
        )}
        {operation.parties.includes('destination') && (
          <ActPartyField label="Куда" companyId={companyId} layoutId={bySlug.get(ACT_PARTY_SLUG.destination)?.id ?? null} value={destination} disabled={frozen} onChange={setDestination} />
        )}
      </div>
      {defaultPartyHint && ((kind === 'v2' && !previousUser) || (kind === 'v7' && !nextUser)) && (
        <div role="status" style={{ fontSize: 12.5, color: 'var(--muted)' }}>{defaultPartyHint}</div>
      )}
      {!frozen && lineNotice && lines.length > 0 && (
        <div role="status" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ flex: 1, minWidth: 200, fontSize: 12.5 }}>{actLinesKeptNotice(lineNotice)}</span>
          <Btn kind="outline" size="sm" onClick={() => { setLines([]); setLineNotice(null); }}>Убрать строки</Btn>
        </div>
      )}
      <div>
        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Строки акта</div>
        {lines.map((line, index) => (
          <div key={line.assetId} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6, flexWrap: 'wrap' }}>
            <span style={{ width: 24, color: 'var(--muted)' }}>{index + 1}</span>
            <span style={{ flex: 1, minWidth: 160 }}>{line.label || line.assetId}</span>
            <span style={{ color: 'var(--muted)', fontSize: 12 }}>
              {bySlug.get(line.layoutSlug)?.name ?? line.layoutSlug}
            </span>
            {operation.lineLocation && (
              <div style={{ flex: '1 1 220px', minWidth: 200 }}>
                <ActPartyField
                  label="Локация строки"
                  ariaLabel={`Локация строки ${index + 1}`}
                  companyId={companyId}
                  layoutId={bySlug.get(ACT_PARTY_SLUG.destination)?.id ?? null}
                  value={line.destination ?? null}
                  disabled={frozen}
                  onChange={(next) => setLines((cur) => cur.map((row) => row.assetId === line.assetId ? { ...row, destination: next } : row))}
                />
              </div>
            )}
            {line.movementId && (
              <a href={`/admin/companies/${companyId}/assets/${line.movementId}`}>Движение</a>
            )}
            <Btn kind="ghost" size="sm" disabled={frozen || index === 0} onClick={() => setLines((cur) => moveActLine(cur, index, -1))}>Выше</Btn>
            <Btn kind="ghost" size="sm" disabled={frozen || index === lines.length - 1} onClick={() => setLines((cur) => moveActLine(cur, index, 1))}>Ниже</Btn>
            <Btn kind="ghost" size="sm" disabled={frozen || Boolean(line.movementId)} onClick={() => setLines((cur) => cur.filter((row) => row.assetId !== line.assetId).map((row, i) => ({ ...row, position: i + 1 })))}>Убрать</Btn>
          </div>
        ))}
        {!frozen && (operation.senderBound && !previousUser ? (
          <div role="status" style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 8 }}>{actTransferSearchHint()}</div>
        ) : (
          <EquipmentPicker
            key={`${kind}:${operation.senderBound ? previousUser?.id ?? '' : ''}`}
            companyId={companyId}
            layouts={equipmentLayouts}
            lines={lines}
            senderId={operation.senderBound ? previousUser?.id ?? null : null}
            onPick={(row) => addLine(row, row.layoutSlug)}
          />
        ))}
      </div>
      {error && <div role="alert" style={{ color: 'var(--danger)', fontSize: 13 }}>{error}</div>}
      {duplicateId && (
        <div role="alert" style={{ color: 'var(--danger)', fontSize: 13, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ flex: 1, minWidth: 200 }}>
            Черновик уже создан с другими данными. Ваши правки не потеряны — откройте созданный акт или проверьте список.
          </span>
          <Btn
            kind="outline"
            size="sm"
            onClick={() => router.push(`/admin/companies/${companyId}/acts/${duplicateId}`)}
          >
            Открыть созданный акт
          </Btn>
        </div>
      )}
      {!locked && !scan && (
        <div style={{ display: 'flex', gap: 8 }}>
          <Btn kind="primary" disabled={pending || eventAt === ''} onClick={() => void save()}>
            {pending ? 'Сохранение…' : 'Сохранить черновик'}
          </Btn>
          {act && canPost && !manualKind && (
            <Btn kind="outline" disabled={pending || lines.length === 0} onClick={() => void postAct()}>
              {pending ? 'Проводка…' : 'Провести акт'}
            </Btn>
          )}
        </div>
      )}
    </div>
  );
}

/** Thin adapter over the shared AssetReferencePicker: participant values
 * keep `{id, name}` (ActView shape) — a selection arrives via `onSelect`,
 * clears via `onChange(null)`; a bare id set never travels alone. */
function ActPartyField({
  label,
  ariaLabel,
  companyId,
  layoutId,
  value,
  disabled,
  onChange,
}: {
  label: string;
  ariaLabel?: string;
  companyId: string;
  layoutId: string | null;
  value: RefValue;
  disabled: boolean;
  onChange: (next: RefValue) => void;
}) {
  return (
    <Field label={label}>
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple={false}
        value={value?.id ?? null}
        onChange={(next) => {
          if (typeof next !== 'string' || next.length === 0) onChange(null);
        }}
        onSelect={(row) => onChange({ id: row.id, name: row.name })}
        disabled={disabled}
        strings={PARTY_PICKER_STRINGS}
        ariaLabel={ariaLabel ?? label}
        controlStyle={PARTY_CONTROL_STYLE}
      />
    </Field>
  );
}

function EquipmentPicker({
  companyId,
  layouts,
  lines,
  senderId,
  onPick,
}: {
  companyId: string;
  layouts: LayoutOption[];
  lines: ActLineDraft[];
  /** Transfer only. The picker is remounted when this changes, so old rows are gone at once. */
  senderId: string | null;
  onPick: (row: ActEquipmentHit) => void;
}) {
  const senderKey = senderId ?? '';
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [rows, setRows] = useState<ActEquipmentHit[]>([]);
  const [page, setPage] = useState<{ q: string; type: string; senderId: string; cursor: string | null }>({
    q: '',
    type: '',
    senderId: senderKey,
    cursor: null,
  });
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  /** Late replies for an earlier search are dropped so they cannot
   * clobber the list the user is looking at. */
  const requestSeq = useRef(0);

  // First-page search as the user types. Serials are matched server-side
  // by the same `q`. A failed search stays "unknown" (error), never an
  // empty list.
  useEffect(() => {
    const seq = ++requestSeq.current;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      setSearchError(null);
      try {
        const res = await apiFetch<{ items: ActEquipmentHit[]; nextCursor: string | null }>(
          equipmentSearchPath(companyId, {
            q,
            type: type || undefined,
            limit: 50,
            senderId: senderKey || undefined,
          }),
        );
        if (cancelled || seq !== requestSeq.current) return;
        if (!res.ok || !res.data) {
          setSearchError(`Не удалось выполнить поиск (код ${res.status}).`);
          return;
        }
        setRows(res.data.items);
        // The cursor is valid only for the {q, type, sender} it was produced for.
        setPage({ q, type, senderId: senderKey, cursor: res.data.nextCursor });
      } catch {
        // A rejected request is "unknown", not an empty result.
        if (!cancelled && seq === requestSeq.current) setSearchError(CONNECTION_ERROR);
      } finally {
        if (!cancelled && seq === requestSeq.current) setLoading(false);
      }
    }, EQUIPMENT_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [q, type, senderKey, companyId, retryTick]);

  async function loadMore() {
    // Only continue the settled {q, type, sender} the cursor belongs to.
    if (!equipmentPageIsCurrent(page, { q, type, senderId: senderKey })) return;
    const seq = ++requestSeq.current;
    setLoading(true);
    setSearchError(null);
    try {
      const res = await apiFetch<{ items: ActEquipmentHit[]; nextCursor: string | null }>(
        equipmentSearchPath(companyId, {
          q,
          type: type || undefined,
          limit: 50,
          cursor: page.cursor,
          senderId: senderKey || undefined,
        }),
      );
      if (seq !== requestSeq.current) return;
      if (!res.ok || !res.data) {
        setSearchError(`Не удалось выполнить поиск (код ${res.status}).`);
        return;
      }
      setRows((current) => appendEquipmentPage(current, res.data!.items));
      setPage({ q, type, senderId: senderKey, cursor: res.data.nextCursor });
    } catch {
      if (seq === requestSeq.current) setSearchError(CONNECTION_ERROR);
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }

  const searched = Boolean(q.trim() || type);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
        <Field label="Тип оборудования" htmlFor="act-line-type" style={{ minWidth: 180 }}>
          <Select id="act-line-type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Все типы</option>
            {layouts.map((layout) => (
              <option key={layout.id} value={layout.slug}>{layout.name}</option>
            ))}
          </Select>
        </Field>
        <Input
          value={q}
          placeholder="Имя, инвентарный номер, модель или серийный номер"
          aria-label="Поиск оборудования"
          style={{ flex: 1, minWidth: 220 }}
          onChange={(e) => setQ(e.target.value)}
        />
        {loading && <span style={{ fontSize: 11.5, color: 'var(--muted)', paddingBottom: 8 }}>поиск…</span>}
      </div>
      {searchError && (
        <div role="alert" style={{ color: 'var(--danger)', fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ flex: 1 }}>{searchError}</span>
          <Btn kind="outline" size="sm" disabled={loading} onClick={() => setRetryTick((t) => t + 1)}>Повторить</Btn>
        </div>
      )}
      {rows.map((row) => {
        const refusal = equipmentPickRefusal(lines, row.id);
        const match = equipmentMatchLabel(row.matchedOn);
        return (
          <div key={row.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              {row.name}
              <span style={{ color: 'var(--muted)', fontSize: 12 }}>
                {' '}· {row.layoutName}
                {row.inventoryNo ? ` · ${row.inventoryNo}` : ''}
                {row.model ? ` · ${row.model}` : ''}
                {row.serial ? ` · ${row.serial}` : ''}
                {match ? ` · ${match}` : ''}
              </span>
            </span>
            {refusal ? (
              <span style={{ color: 'var(--muted)', fontSize: 12 }}>{refusal}</span>
            ) : (
              <Btn kind="ghost" size="sm" onClick={() => onPick(row)}>Добавить</Btn>
            )}
          </div>
        );
      })}
      {!loading && !searchError && rows.length === 0 && (
        <div style={{ color: 'var(--muted)', fontSize: 12.5 }}>
          {searched ? 'Ничего не найдено.' : 'Начните вводить имя, инвентарный номер, модель или серийный номер.'}
        </div>
      )}
      {equipmentPageIsCurrent(page, { q, type, senderId: senderKey }) && (
        <Btn kind="outline" size="sm" disabled={loading} onClick={() => void loadMore()}>
          {loading ? 'Загрузка…' : 'Показать ещё'}
        </Btn>
      )}
    </div>
  );
}

/** The API names the already-created act on a DuplicateCreateKey 409. */
function duplicateKeyActId(problem: unknown): string | null {
  if (!problem || typeof problem !== 'object') return null;
  const id = (problem as { actId?: unknown }).actId;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

function toLocalInput(iso: string | undefined): string {
  const date = iso ? new Date(iso) : new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
