'use client';

import { useCallback, useEffect, useState } from 'react';
import { problemMessage, type EquipmentIdentity } from '@weavestream/shared';
import { Btn, Checkbox, Dialog, ErrorBanner, LinkBtn, Panel, Tag } from '../../../../../../components/ui';
import { apiFetch } from '../../../../../../lib/api';

/**
 * Equipment layouts that can carry a permanent number. Same set as the
 * label page: a movement, a person or a place is not labelled.
 */
const EQUIPMENT_LAYOUT_SLUGS = new Set(['computer', 'office', 'peripheral', 'server', 'network', 'nas']);

const STATE_LABEL: Record<EquipmentIdentity['state'], string> = {
  missing: 'Номер ещё не зарезервирован',
  pending: 'Номер зарезервирован, идентичность не подтверждена',
  verified: 'Номер подтверждён',
  conflict: 'Номер нельзя подтвердить для этого оборудования',
  unavailable: 'Реестр не ответил',
};

function problemError(problem: unknown): string | undefined {
  if (!problem || typeof problem !== 'object') return undefined;
  const error = (problem as { error?: unknown }).error;
  return typeof error === 'string' ? error : undefined;
}

/**
 * Confirmation that the card's inventory number, model and serial belong
 * to the device in front of the operator. It does not record that a
 * sticker was applied.
 */
export function EquipmentConfirm({
  companyId,
  assetId,
  layoutSlug,
  archived,
  canConfirm,
}: {
  companyId: string;
  assetId: string;
  layoutSlug: string;
  archived: boolean;
  canConfirm: boolean;
}) {
  const applicable = !archived && EQUIPMENT_LAYOUT_SLUGS.has(layoutSlug);
  const [identity, setIdentity] = useState<EquipmentIdentity | null>(null);
  const [loading, setLoading] = useState(applicable);
  const [open, setOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<EquipmentIdentity>(
        `/companies/${companyId}/assets/${assetId}/equipment-identity`,
      );
      if (!res.ok || !res.data) {
        setIdentity(null);
        setError(problemMessage(res.problem) ?? 'Не удалось проверить реестр. Это не значит, что номера нет.');
        return;
      }
      setIdentity(res.data);
      if (res.data.state !== 'unavailable') setUncertain(false);
    } catch {
      setIdentity(null);
      setError('Не удалось проверить реестр. Это не значит, что номера нет.');
    } finally {
      setLoading(false);
    }
  }, [assetId, companyId]);

  useEffect(() => {
    if (!applicable) return;
    void load();
  }, [applicable, load]);

  if (!applicable) return null;

  async function submit() {
    if (!identity || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ state: 'verified'; printReady: boolean; updatedAt: string; replayed: boolean }>(
        `/companies/${companyId}/assets/${assetId}/equipment-identity/confirm`,
        {
          method: 'POST',
          body: JSON.stringify({ updatedAt: identity.updatedAt, acknowledged: true }),
        },
      );
      if (!res.ok) {
        const code = problemError(res.problem);
        const uncertainOutcome = res.status === 0 || res.status >= 500 || code === 'equipment_uncertain';
        setUncertain(uncertainOutcome);
        setError(
          uncertainOutcome
            ? 'Исход подтверждения не определён. Повторите: уже подтверждённый номер не перепривязывается.'
            : (problemMessage(res.problem) ?? 'Подтверждение не выполнено.'),
        );
        if (code === 'asset_changed' || code === 'equipment_conflict') {
          setOpen(false);
          await load();
        }
        return;
      }
      setUncertain(false);
      setOpen(false);
      setAcknowledged(false);
      await load();
    } catch {
      setUncertain(true);
      setError('Исход подтверждения не определён. Повторите: уже подтверждённый номер не перепривязывается.');
    } finally {
      setBusy(false);
    }
  }

  const state = identity?.state;
  const recoverAudit = state === 'verified' && identity?.auditPending === true;
  const canSubmit =
    canConfirm && !identity?.codeError && (state === 'missing' || state === 'pending' || uncertain || recoverAudit);
  const submitLabel = recoverAudit
    ? 'Восстановить запись аудита'
    : uncertain
      ? 'Повторить подтверждение'
      : 'Подтвердить инвентарный номер';
  const tone = state === 'verified' ? 'ok' : state === 'conflict' || state === 'unavailable' ? 'warn' : 'default';

  return (
    <Panel
      title="Инвентарный номер"
      actions={
        identity?.printReady ? (
          <LinkBtn href={`/admin/companies/${companyId}/assets/${assetId}/label`} kind="outline" size="sm">
            Печать QR-наклейки
          </LinkBtn>
        ) : null
      }
    >
      {loading && <p style={{ margin: 0, color: 'var(--muted)' }}>Проверяем реестр…</p>}
      {error && <ErrorBanner title={error} />}
      {identity && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <Tag tone={tone}>{identity.codeError === 'empty' ? 'Номер не заполнен' : identity.codeError === 'invalid' ? 'Номер не подходит' : STATE_LABEL[identity.state]}</Tag>
          </div>
          <IdentityLine label="Инвентарный номер" value={identity.code} />
          <IdentityLine label="Модель" value={identity.model} />
          <IdentityLine label="Серийный номер" value={identity.serial} />
          {identity.state === 'unavailable' && (
            <p style={{ margin: 0 }}>Реестр не ответил. Это не значит, что номера нет.</p>
          )}
          {identity.state === 'verified' && (
            <p style={{ margin: 0 }}>Подтверждение сверяет номер с устройством. Оно не отмечает, что наклейка уже наклеена.</p>
          )}
          {recoverAudit && canConfirm && (
            <p style={{ margin: 0 }}>Номер уже подтверждён. Запись аудита ещё не сохранена.</p>
          )}
          {identity.codeError === 'empty' && (
            <p style={{ margin: 0 }}>Сначала запишите инвентарный номер в карточку.</p>
          )}
          {identity.codeError === 'invalid' && (
            <p style={{ margin: 0 }}>Исправьте инвентарный номер в карточке: в таком виде его нельзя подтвердить.</p>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {canSubmit && (
              <Btn kind="primary" size="sm" disabled={busy} onClick={() => { setAcknowledged(false); setOpen(true); }}>
                {submitLabel}
              </Btn>
            )}
            <Btn kind="ghost" size="sm" disabled={loading || busy} onClick={() => void load()}>
              Проверить снова
            </Btn>
          </div>
        </div>
      )}
      <Dialog
        open={open}
        onClose={() => { if (!busy) setOpen(false); }}
        title="Сверка с устройством"
        footer={
          <>
            <Btn kind="ghost" size="sm" disabled={busy} onClick={() => setOpen(false)}>Закрыть</Btn>
            <Btn kind="primary" size="sm" disabled={!acknowledged || busy} loading={busy} onClick={() => void submit()}>
              Подтвердить
            </Btn>
          </>
        }
      >
        <p style={{ marginTop: 0 }}>
          Сверьте эти значения с устройством. Кнопка не означает, что наклейка наклеена.
        </p>
        <IdentityLine label="Инвентарный номер" value={identity?.code} />
        <IdentityLine label="Модель" value={identity?.model} />
        <IdentityLine label="Серийный номер" value={identity?.serial} />
        <div style={{ marginTop: 12 }}>
          <Checkbox
            checked={acknowledged}
            onChange={setAcknowledged}
            disabled={busy}
            label="Номер, модель и серийный номер совпадают с устройством"
          />
        </div>
      </Dialog>
    </Panel>
  );
}

function IdentityLine({ label, value }: { label: string; value: string | null | undefined }) {
  const text = value && value.trim() ? value : '—';
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, 180px) minmax(0, 1fr)', gap: 8 }}>
      <div style={{ color: 'var(--muted)', fontSize: 12 }}>{label}</div>
      <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{text}</div>
    </div>
  );
}
