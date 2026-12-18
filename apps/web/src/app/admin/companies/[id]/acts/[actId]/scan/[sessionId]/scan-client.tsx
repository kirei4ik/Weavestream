'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { ActScanAppendResult } from '@weavestream/shared';
import { problemMessage } from '@weavestream/shared';
import { apiFetch } from '../../../../../../../../lib/api';
import { Btn, Field, Input, Panel } from '../../../../../../../../components/ui';

/**
 * Phone scanner for a draft act (ws-af2): camera + manual input, one POST
 * per scan. The camera path is a progressive enhancement — a phone with
 * no camera (or no permission) falls back to typing the code, which is
 * always available. Nothing here decides anything: the server resolves
 * the code, checks the session owner, the draft state and the company.
 */

const CONNECTION_ERROR =
  'Нет связи с сервером. Повторите — уже добавленное оборудование не задублируется.';

const CAMERA_DENIED =
  'Камера недоступна или в доступе отказано. Используйте ручной ввод номера ниже.';

/** The same sticker scanned twice in a row is one scan, not a burst. */
const RESCAN_DEDUPE_MS = 2500;

type LogEntry =
  | { kind: 'ok'; text: string }
  | { kind: 'dup'; text: string }
  | { kind: 'err'; text: string };

function problemText(status: number, problem: unknown): string {
  const code =
    problem && typeof problem === 'object' && 'error' in problem && typeof (problem as { error?: unknown }).error === 'string'
      ? (problem as { error: string }).error
      : null;
  if (code === 'scan_not_added') return 'Не добавлено: код не найден в этой компании (или оборудование неактивно).';
  if (code === 'scan_value_invalid') return 'Это не код оборудования и не разрешённая ссылка.';
  if (code === 'scan_session_closed') return 'Сеанс сканирования завершён или истёк. Откройте новый QR на компьютере.';
  if (code === 'scan_uncertain') return 'Реестр оборудования не отвечает. Повторите скан позже.';
  if (code === 'ActNotDraft') return 'Акт уже не черновик — добавление закрыто.';
  if (status === 404) return 'Сеанс недоступен. Откройте QR на компьютере в том же аккаунте.';
  return problemMessage(problem) ?? `Не удалось добавить (код ${status}).`;
}

export function ActScanClient({
  companyId,
  actId,
  sessionId,
  actNumber,
}: {
  companyId: string;
  actId: string;
  sessionId: string;
  actNumber: string;
}) {
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const videoRef = useRef<HTMLVideoElement>(null);
  /** The zxing controls own the camera tracks; `stop()` releases them. */
  const controlsRef = useRef<{ stop: () => void } | null>(null);
  const lastScanRef = useRef<{ text: string; at: number } | null>(null);
  /** A delayed `import('@zxing/browser')` can land after unmount — the
   * guard makes that arrival a stop, not a leak. */
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      controlsRef.current?.stop();
      controlsRef.current = null;
    };
  }, []);

  async function submit(value: string): Promise<void> {
    const trimmed = value.trim();
    if (trimmed === '' || busy) return;
    setBusy(true);
    try {
      const res = await apiFetch<ActScanAppendResult>(
        `/companies/${companyId}/acts/${actId}/scan-items`,
        { method: 'POST', body: JSON.stringify({ sessionId, value: trimmed }) },
      );
      if (!res.ok || !res.data) {
        const text = res.status === 0 ? CONNECTION_ERROR : problemText(res.status, res.problem);
        const entry: LogEntry = { kind: 'err', text };
        setLog((cur) => [entry, ...cur].slice(0, 20));
        return;
      }
      const { result, assetName, position } = res.data;
      const entry: LogEntry = result === 'added'
        ? { kind: 'ok', text: `Добавлено: ${assetName || 'оборудование'} — строка ${position}.` }
        : { kind: 'dup', text: `${assetName || 'Оборудование'} уже в акте — строка ${position}.` };
      setLog((cur) => [entry, ...cur].slice(0, 20));
    } catch {
      const entry: LogEntry = { kind: 'err', text: CONNECTION_ERROR };
      setLog((cur) => [entry, ...cur].slice(0, 20));
    } finally {
      setBusy(false);
    }
  }

  async function startCamera(): Promise<void> {
    setCameraError(null);
    try {
      // Lazy: the decoder joins this page's bundle only when the camera
      // is actually used.
      const { BrowserQRCodeReader } = await import('@zxing/browser');
      if (!aliveRef.current || !videoRef.current) return;
      const reader = new BrowserQRCodeReader();
      const controls = await reader.decodeFromVideoDevice(undefined, videoRef.current, (result) => {
        const text = result?.getText();
        if (!text || !aliveRef.current) return;
        const now = Date.now();
        const last = lastScanRef.current;
        if (last && last.text === text && now - last.at < RESCAN_DEDUPE_MS) return;
        lastScanRef.current = { text, at: now };
        void submit(text);
      });
      if (!aliveRef.current) {
        // The component went away while the import was in flight.
        controls.stop();
        return;
      }
      controlsRef.current = controls;
      setCameraOn(true);
    } catch (error) {
      // NotAllowedError/NotFoundError and their kin all mean one thing
      // here: no camera frames, use the manual input.
      setCameraOn(false);
      controlsRef.current = null;
      setCameraError(CAMERA_DENIED);
    }
  }

  function stopCamera(): void {
    controlsRef.current?.stop();
    controlsRef.current = null;
    setCameraOn(false);
  }

  return (
    <Panel title={`Акт ${actNumber}`}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div>
          <video
            ref={videoRef}
            style={{
              width: '100%',
              maxWidth: 360,
              aspectRatio: '4 / 3',
              background: 'var(--bg)',
              border: '1px solid var(--line-2)',
              borderRadius: 5,
              display: cameraOn ? 'block' : 'none',
            }}
            muted
            playsInline
          />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {cameraOn ? (
              <Btn kind="outline" onClick={stopCamera} style={TAP}>Выключить камеру</Btn>
            ) : (
              <Btn kind="primary" onClick={() => void startCamera()} style={TAP}>Сканировать камерой</Btn>
            )}
          </div>
          {cameraError && (
            <div role="alert" style={{ color: 'var(--danger)', fontSize: 13, marginTop: 6 }}>{cameraError}</div>
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit(manual);
          }}
        >
          <Field label="Номер вручную" htmlFor="act-scan-manual">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Input
                id="act-scan-manual"
                value={manual}
                placeholder="Например, IT-00042"
                autoComplete="off"
                style={{ flex: 1, minWidth: 180, minHeight: 44 }}
                onChange={(e) => setManual(e.target.value)}
              />
              <Btn kind="primary" disabled={busy || manual.trim() === ''} type="submit" style={TAP}>
                {busy ? 'Добавление…' : 'Добавить'}
              </Btn>
            </div>
          </Field>
        </form>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {log.map((entry, index) => (
            <div
              key={index}
              style={{
                fontSize: 13,
                color: entry.kind === 'err' ? 'var(--danger)' : entry.kind === 'dup' ? 'var(--muted)' : 'var(--text)',
              }}
            >
              {entry.text}
            </div>
          ))}
        </div>
      </div>
    </Panel>
  );
}

const TAP: CSSProperties = { minHeight: 44 };
