'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  labelStatusLabel,
  problemMessage,
  type EquipmentLabelState,
  type LabelAction,
} from '@weavestream/shared';
import {
  Btn,
  Dialog,
  ErrorBanner,
  LinkBtn,
  Panel,
  Tag,
  type TagTone,
} from '../../../../../../components/ui';
import { FormattedDateTime } from '../../../../../../lib/timezone-context';
import { apiFetch } from '../../../../../../lib/api';

type Pending = {
  action: LabelAction;
  title: string;
  message: string;
  confirmLabel: string;
};

function statusTone(status: EquipmentLabelState['status']): TagTone {
  switch (status) {
    case 'printed':
      return 'info';
    case 'applied':
      return 'ok';
    case 'needs_replacement':
      return 'warn';
    default:
      return 'outline';
  }
}

/**
 * Explicit label marking commands for one equipment card (task 09) and the
 * apply confirmation reached from a QR scan (task 14). Opening the card or
 * previewing the label only reads; every write goes through the server
 * command with the asset version seen by this browser.
 */
export function EquipmentLabelPanel({
  companyId,
  assetId,
  inventoryNo,
  labelState,
  canManage,
  archived,
}: {
  companyId: string;
  assetId: string;
  inventoryNo: string | null;
  labelState: EquipmentLabelState;
  /** asset.write in this company and not archived. */
  canManage: boolean;
  archived: boolean;
}) {
  const router = useRouter();
  const [override, setOverride] = useState<EquipmentLabelState | null>(null);
  const state = override ?? labelState;
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const writable = canManage && !archived && state.configured;

  async function submit() {
    if (!pending || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<EquipmentLabelState>(
        `/companies/${companyId}/assets/${assetId}/label`,
        {
          method: 'POST',
          body: JSON.stringify({
            action: pending.action,
            expectedUpdatedAt: state.updatedAt,
          }),
        },
      );
      if (!res.ok || !res.data) {
        setError(problemMessage(res.problem) ?? 'Не удалось изменить статус маркировки.');
        if (res.status === 409) {
          setOverride(null);
          setPending(null);
          router.refresh();
        }
        return;
      }
      setOverride(res.data);
      setPending(null);
      router.refresh();
    } catch {
      setError('Не удалось изменить статус маркировки. Проверьте соединение и повторите.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="Маркировка"
      actions={
        !archived ? (
          <LinkBtn
            href={`/admin/companies/${companyId}/assets/${assetId}/label`}
            kind="outline"
            size="sm"
          >
            Предпросмотр наклейки
          </LinkBtn>
        ) : null
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {error && <ErrorBanner title={error} />}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            alignItems: 'center',
          }}
        >
          <Tag tone={statusTone(state.status)}>{labelStatusLabel(state.status)}</Tag>
          <span style={{ fontSize: 12.5 }}>
            Инвентарный номер:{' '}
            <strong style={{ fontFamily: 'var(--font-mono)' }}>{inventoryNo ?? '—'}</strong>
          </span>
        </div>

        {archived && (
          <p style={{ margin: 0, color: 'var(--muted)', fontSize: 12.5 }}>
            Оборудование в архиве: статус показан только для чтения.
          </p>
        )}
        {!state.configured && (
          <p style={{ margin: 0, color: 'var(--muted)', fontSize: 12.5 }}>
            Поля статуса маркировки ещё не добавлены в тип оборудования.
          </p>
        )}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 8,
            fontSize: 12.5,
          }}
        >
          <div>
            <span style={{ color: 'var(--muted)' }}>Напечатано: </span>
            {state.printedAt ? <FormattedDateTime value={state.printedAt} /> : '—'}
          </div>
          <div>
            <span style={{ color: 'var(--muted)' }}>Наклеено: </span>
            {state.appliedAt ? <FormattedDateTime value={state.appliedAt} /> : '—'}
          </div>
          <div>
            <span style={{ color: 'var(--muted)' }}>Подтвердил: </span>
            {state.confirmedBy ?? '—'}
          </div>
        </div>

        {writable && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <Btn
              kind="primary"
              size="sm"
              disabled={busy}
              onClick={() =>
                setPending({
                  action: 'confirm_print',
                  title: 'Подтвердить печать наклейки?',
                  message:
                    'Отмечается факт печати наклейки для этого устройства. Создание PDF или предпросмотр сами по себе печать не подтверждают. Дата и исполнитель будут записаны сервером.',
                  confirmLabel: 'Подтвердить печать',
                })
              }
            >
              Подтвердить печать
            </Btn>
            {state.status === 'printed' && (
              <Btn
                kind="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  setPending({
                    action: 'confirm_applied',
                    title: 'Подтвердить наклеивание?',
                    message:
                      'Отмечается, что наклейка наклеена на выбранное устройство. Дата и фактический исполнитель будут записаны сервером.',
                    confirmLabel: 'Подтвердить наклеивание',
                  })
                }
              >
                Подтвердить наклеивание
              </Btn>
            )}
            {state.status !== 'needs_replacement' && (
              <Btn
                kind="ghost"
                size="sm"
                disabled={busy}
                onClick={() =>
                  setPending({
                    action: 'mark_needs_replacement',
                    title: 'Отметить необходимость замены?',
                    message:
                      'Устройство будет отмечено как требующее замены наклейки. После печати новой наклейки подтвердите печать снова.',
                    confirmLabel: 'Отметить замену',
                  })
                }
              >
                Требует замены
              </Btn>
            )}
          </div>
        )}

        {!canManage && !archived && state.configured && (
          <p style={{ margin: 0, color: 'var(--muted)', fontSize: 12.5 }}>
            Для изменения статуса маркировки нужно право записи в компании.
          </p>
        )}
      </div>

      <Dialog
        open={pending !== null}
        onClose={() => {
          if (!busy) setPending(null);
        }}
        title={pending?.title ?? ''}
        footer={
          <>
            <Btn kind="ghost" size="sm" disabled={busy} onClick={() => setPending(null)}>
              Отмена
            </Btn>
            <Btn
              kind="primary"
              size="sm"
              loading={busy}
              onClick={() => void submit()}
            >
              {pending?.confirmLabel ?? 'Подтвердить'}
            </Btn>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>{pending?.message}</p>
      </Dialog>
    </Panel>
  );
}
