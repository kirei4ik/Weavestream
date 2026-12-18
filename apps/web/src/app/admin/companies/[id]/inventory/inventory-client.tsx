'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  formatDateTime,
  problemMessage,
  type InventoryHome,
  type InventoryRound,
} from '@weavestream/shared';
import { apiFetch } from '../../../../../lib/api';
import { Btn, Field, Input, Panel, Select } from '../../../../../components/ui';
import styles from './inventory.module.css';

function Camera({ onRead }: { onRead: (value: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let closed = false;
    let controls: { stop: () => void } | undefined;
    async function open() {
      try {
        const { BrowserQRCodeReader } = await import('@zxing/browser');
        if (closed || !video.current) return;
        controls = await new BrowserQRCodeReader().decodeFromVideoDevice(
          undefined,
          video.current,
          (result) => {
            if (!closed && result) {
              closed = true;
              onRead(result.getText());
            }
          },
        );
        if (closed) controls.stop();
      } catch {
        if (!closed) setFailed(true);
      }
    }
    void open();
    return () => {
      closed = true;
      controls?.stop();
    };
  }, [onRead]);
  return failed ? (
    <span role="alert">Камера недоступна. Введите номер вручную.</span>
  ) : (
    <video muted playsInline ref={video} aria-label="Сканер QR" />
  );
}

type Item = InventoryRound['items'][number];
function Report({ round, zone }: { round: InventoryRound; zone: string }) {
  const found = round.items.filter((i) => i.expected && i.observed);
  const missing = round.items.filter((i) => !i.observed);
  const extra = round.items.filter((i) => !i.expected);
  const place = (i: Item) => i.observed && i.location?.id !== i.observed.location.id;
  const person = (i: Item) => i.observed && i.employee?.id !== i.observed.employee?.id;
  const differences = round.items.filter((i) => place(i) || person(i));
  const groups: [string, Item[]][] = [
    ['Расхождения', differences],
    ['Найдены', found],
    ['Неожиданные', extra],
    [round.finishedAt ? 'Отсутствуют' : 'Пока не найдены', missing],
  ];
  return (
    <Panel title={round.finishedAt ? 'Итоговый отчёт' : 'Ход обхода'}>
      <strong className={styles.line}>{round.location.name}</strong>
      <p>
        Начало {formatDateTime(round.startedAt, zone)}
        {round.finishedAt && ` · Завершение ${formatDateTime(round.finishedAt, zone)}`} ({zone})
      </p>
      <p>
        Для ожидаемых устройств показаны данные на начало обхода, для неожиданных — на момент
        сканирования.
      </p>
      <p>
        Ожидалось {found.length + missing.length} · Проверено {found.length + extra.length}
      </p>
      {groups.map(([label, items]) => (
        <details key={label}>
          <summary>
            {label} ({items.length})
          </summary>
          {items.map((i) => (
            <article key={i.id}>
              <strong className={styles.line}>
                {i.number && `${i.number} · `}
                {i.name}
              </strong>
              <div className={styles.line}>
                По учёту · {i.location?.name ?? 'Без локации'} ·{' '}
                {i.employee?.name ?? 'Без ответственного'}
              </div>
              {i.observed && (
                <>
                  <div className={styles.line}>
                    Факт · {i.observed.location.name} ·{' '}
                    {i.observed.employee?.name ?? 'Без ответственного'}
                  </div>
                  {place(i) && <b>Другая локация. </b>}
                  {person(i) && <b>Не совпадает ответственный. </b>}
                  <small>{formatDateTime(i.observed.at, zone)}</small>
                </>
              )}
            </article>
          ))}
        </details>
      ))}
    </Panel>
  );
}

export function InventoryClient({
  companyId,
  home,
  initial,
  zone,
}: {
  companyId: string;
  home: InventoryHome;
  initial: InventoryRound | null;
  zone: string;
}) {
  const path = `/companies/${companyId}/inventory`;
  const [round, setRound] = useState(initial);
  const [location, setLocation] = useState(initial?.location.id ?? '');
  const [employee, setEmployee] = useState('');
  const [value, setValue] = useState('');
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [report, setReport] = useState<InventoryRound | null>(null);
  const read = useCallback((text: string) => {
    setValue(text);
    setCamera(false);
    setNotice('QR считан. Сверьте данные и подтвердите.');
    setError('');
  }, []);
  async function request(suffix: string, body?: object) {
    setBusy(true);
    setError('');
    setNotice('');
    setCamera(false);
    const offline = 'Нет подтверждения от сервера. Обновите страницу или повторите сканирование.';
    try {
      if (!body) {
        const res = await apiFetch<InventoryRound>(path + suffix);
        if (res.ok && res.data) setReport(res.data);
        else setError('Не удалось открыть отчёт. Повторите попытку.');
        return;
      }
      const res = await apiFetch<{ round: InventoryRound; duplicate: boolean }>(path + suffix, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      if (!res.ok || !res.data) {
        setError(problemMessage(res.problem) ?? offline);
        return;
      }
      const { round: next, duplicate } = res.data;
      setRound(next);
      setConfirm(false);
      if (suffix.endsWith('/scan')) {
        setValue('');
        setEmployee('');
        setNotice(duplicate ? 'Уже учтено. Первая отметка сохранена.' : 'Отметка сохранена.');
      }
    } catch {
      setError(offline);
    } finally {
      setBusy(false);
    }
  }
  const places = (label: string) => (
    <Field label={label} htmlFor="place">
      <Select id="place" value={location} onChange={(e) => setLocation(e.target.value)}>
        <option value="">Выберите локацию</option>
        {home.locations.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
      </Select>
    </Field>
  );
  if (report)
    return (
      <div className={styles.root}>
        <Btn onClick={() => setReport(null)}>Назад к обходу</Btn>
        <Report round={report} zone={zone} />
      </div>
    );
  return (
    <div className={styles.root}>
      {!round ? (
        <Panel title="Новый обход" bodyStyle={{ display: 'grid', gap: 12 }}>
          {home.locations.length ? (
            <>
              {places('Локация обхода')}
              <Btn
                kind="primary"
                disabled={!location || busy}
                onClick={() => request('', { locationId: location })}
              >
                Начать обход
              </Btn>
            </>
          ) : (
            <p>Нет доступных локаций.</p>
          )}
        </Panel>
      ) : !round.finishedAt ? (
        <Panel title="Проверка оборудования">
          <fieldset disabled={busy || confirm}>
            {camera && <Camera onRead={read} />}
            <Btn onClick={() => setCamera(!camera)}>
              {camera ? 'Закрыть камеру' : 'Сканировать QR'}
            </Btn>
            <Field label="Номер или ссылка QR" htmlFor="code">
              <Input id="code" value={value} onChange={(e) => setValue(e.target.value)} />
            </Field>
            {places('Фактическая локация')}
            <Field label="Фактический ответственный" htmlFor="employee">
              <Select id="employee" value={employee} onChange={(e) => setEmployee(e.target.value)}>
                <option value="">Выберите ответственного</option>
                <option value="none">Без ответственного</option>
                {home.employees.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Btn
              kind="primary"
              disabled={!value.trim() || !employee || !location || camera}
              onClick={() =>
                request(`/${round.id}/scan`, {
                  value: value.trim(),
                  locationId: location,
                  employeeId: employee === 'none' ? null : employee,
                })
              }
            >
              Подтвердить наличие
            </Btn>
          </fieldset>
        </Panel>
      ) : (
        <a href={`/admin/companies/${companyId}/inventory`}>К новому обходу</a>
      )}
      {error && <div role="alert">{error}</div>}
      {notice && <div role="status">{notice}</div>}
      {round && <Report round={round} zone={zone} />}
      {round &&
        !round.finishedAt &&
        (confirm ? (
          <Panel title="Завершить обход?">
            <p>
              Неотмеченные устройства попадут в отсутствующие. Изменить отчёт будет нельзя. Карточки
              останутся без изменений.
            </p>
            <fieldset disabled={busy}>
              <Btn
                kind="primary"
                onClick={() => request(`/${round.id}/finish`, { version: round.version })}
              >
                Сформировать отчёт
              </Btn>
              <Btn onClick={() => setConfirm(false)}>Продолжить обход</Btn>
            </fieldset>
          </Panel>
        ) : (
          <Btn disabled={busy || camera || !!value.trim()} onClick={() => setConfirm(true)}>
            Завершить обход
          </Btn>
        ))}
      {home.rounds.some((r) => r.finishedAt) && (
        <Panel title="Мои отчёты">
          {home.rounds
            .filter((r) => r.finishedAt)
            .map((r) => (
              <Btn
                key={r.id}
                disabled={busy || camera || confirm}
                onClick={() => request('/' + r.id)}
              >
                <span className={styles.line}>
                  {formatDateTime(r.startedAt, zone)} · {r.locationName}
                </span>
              </Btn>
            ))}
        </Panel>
      )}
    </div>
  );
}
