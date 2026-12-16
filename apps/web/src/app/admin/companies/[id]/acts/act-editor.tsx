'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ACT_EQUIPMENT_SLUGS,
  ACT_KIND_LABELS,
  ACT_KINDS,
  ACT_PARTY_SLUG,
  problemMessage,
  type ActView,
} from '@weavestream/shared';
import { apiFetch } from '../../../../../lib/api';
import { Btn, Field, Input, Select } from '../../../../../components/ui';
import { moveActLine, type ActLineDraft } from './act-lines';
import {
  appendEquipmentPage,
  equipmentMatchLabel,
  equipmentPickRefusal,
  equipmentSearchPath,
  type ActEquipmentHit,
} from './act-equipment';

type LayoutOption = { id: string; slug: string; name: string };
type RefValue = { id: string; name: string } | null;

const EQUIPMENT = new Set<string>(ACT_EQUIPMENT_SLUGS);

export function ActEditor({
  companyId,
  layouts,
  act,
  canPost = false,
}: {
  companyId: string;
  layouts: LayoutOption[];
  act?: ActView;
  /** Server already checked company.manage (or super admin) plus asset.write. */
  canPost?: boolean;
}) {
  const router = useRouter();
  const [posted, setPosted] = useState<ActView | null>(act?.status === 'posted' ? act : null);
  const shown = posted ?? act;
  const locked = shown !== undefined && shown.status !== 'draft';
  const [number, setNumber] = useState(act?.number ?? '');
  const [eventAt, setEventAt] = useState(toLocalInput(act?.eventAt));
  const [kind, setKind] = useState(act?.kind ?? 'v2');
  const [organization, setOrganization] = useState<RefValue>(act?.organization ?? null);
  const [previousUser, setPreviousUser] = useState<RefValue>(act?.previousUser ?? null);
  const [nextUser, setNextUser] = useState<RefValue>(act?.nextUser ?? null);
  const [origin, setOrigin] = useState<RefValue>(act?.origin ?? null);
  const [destination, setDestination] = useState<RefValue>(act?.destination ?? null);
  const [lines, setLines] = useState<ActLineDraft[]>(
    () =>
      act?.items.map((item) => ({
        assetId: item.assetId,
        label: item.assetName,
        layoutSlug: item.layoutSlug,
        position: item.position,
        expectedVersion: item.expectedVersion,
        movementId: item.movementId,
      })) ?? [],
  );
  const [version, setVersion] = useState(act?.version ?? 1);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const bySlug = useMemo(() => new Map(layouts.map((layout) => [layout.slug, layout])), [layouts]);
  const equipmentLayouts = layouts.filter((layout) => EQUIPMENT.has(layout.slug));

  async function save() {
    setPending(true);
    setError(null);
    const body = {
      number: number.trim(),
      eventAt: new Date(eventAt).toISOString(),
      kind,
      organizationId: organization?.id ?? null,
      previousUserId: previousUser?.id ?? null,
      nextUserId: nextUser?.id ?? null,
      originId: origin?.id ?? null,
      destinationId: destination?.id ?? null,
      items: lines.map((line, index) => ({ assetId: line.assetId, position: index + 1 })),
    };
    const res = act
      ? await apiFetch<ActView>(`/companies/${companyId}/acts/${act.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ ...body, version }),
        })
      : await apiFetch<ActView>(`/companies/${companyId}/acts`, {
          method: 'POST',
          body: JSON.stringify(body),
        });
    setPending(false);
    if (!res.ok || !res.data) {
      setError(problemMessage(res.problem) ?? `Save failed (${res.status}).`);
      return;
    }
    if (!act) {
      router.push(`/admin/companies/${companyId}/acts/${res.data.id}`);
      return;
    }
    setVersion(res.data.version);
    setLines(
      res.data.items.map((item) => ({
        assetId: item.assetId,
        label: item.assetName,
        layoutSlug: item.layoutSlug,
        position: item.position,
        expectedVersion: item.expectedVersion,
        movementId: item.movementId,
      })),
    );
    router.refresh();
  }

  async function postAct() {
    if (!act) return;
    setPending(true);
    setError(null);
    const res = await apiFetch<ActView>(`/companies/${companyId}/acts/${act.id}/post`, { method: 'POST' });
    setPending(false);
    if (!res.ok || !res.data) {
      setError(problemMessage(res.problem) ?? `Post failed (${res.status}).`);
      return;
    }
    setPosted(res.data);
    setVersion(res.data.version);
    setLines(res.data.items.map((item) => ({
      assetId: item.assetId,
      label: item.assetName,
      layoutSlug: item.layoutSlug,
      position: item.position,
      expectedVersion: item.expectedVersion,
      movementId: item.movementId,
    })));
    router.refresh();
  }

  function addLine(row: { id: string; name: string }, slug: string) {
    if (lines.some((line) => line.assetId === row.id)) {
      setError('That equipment is already on the act.');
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
            Posted {result.postedAt?.slice(0, 16).replace('T', ' ')} by {result.postedByName ?? result.postedById}.
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 }}>
            {result.items.map((item) => item.movementId ? (
              <a key={item.id} href={`/admin/companies/${companyId}/assets/${item.movementId}`}>
                Line {item.position}: {item.assetName}
              </a>
            ) : null)}
          </div>
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
        <Field label="Number" htmlFor="act-number">
          <Input id="act-number" value={number} disabled={locked} onChange={(e) => setNumber(e.target.value)} />
        </Field>
        <Field label="When" htmlFor="act-when">
          <Input id="act-when" type="datetime-local" value={eventAt} disabled={locked} onChange={(e) => setEventAt(e.target.value)} />
        </Field>
        <Field label="Kind" htmlFor="act-kind">
          <Select id="act-kind" value={kind} disabled={locked} onChange={(e) => setKind(e.target.value as typeof kind)}>
            {ACT_KINDS.map((value) => (
              <option key={value} value={value}>{ACT_KIND_LABELS[value]}</option>
            ))}
          </Select>
        </Field>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <PartyField label="Organization" companyId={companyId} layoutId={bySlug.get(ACT_PARTY_SLUG.organization)?.id ?? null} value={organization} disabled={locked} onChange={setOrganization} />
        <PartyField label="From" companyId={companyId} layoutId={bySlug.get(ACT_PARTY_SLUG.previousUser)?.id ?? null} value={previousUser} disabled={locked} onChange={setPreviousUser} />
        <PartyField label="To" companyId={companyId} layoutId={bySlug.get(ACT_PARTY_SLUG.nextUser)?.id ?? null} value={nextUser} disabled={locked} onChange={setNextUser} />
        <PartyField label="From location" companyId={companyId} layoutId={bySlug.get(ACT_PARTY_SLUG.origin)?.id ?? null} value={origin} disabled={locked} onChange={setOrigin} />
        <PartyField label="To location" companyId={companyId} layoutId={bySlug.get(ACT_PARTY_SLUG.destination)?.id ?? null} value={destination} disabled={locked} onChange={setDestination} />
      </div>
      <div>
        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Lines</div>
        {lines.map((line, index) => (
          <div key={line.assetId} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
            <span style={{ width: 24, color: 'var(--muted)' }}>{index + 1}</span>
            <span style={{ flex: 1 }}>{line.label || line.assetId}</span>
            <span style={{ color: 'var(--muted)', fontSize: 12 }}>{line.layoutSlug}</span>
            <span style={{ color: 'var(--muted)', fontSize: 12 }}>
              {line.expectedVersion === null ? 'version on save' : `v${line.expectedVersion}`}
            </span>
            {line.movementId && (
              <a href={`/admin/companies/${companyId}/assets/${line.movementId}`}>Movement</a>
            )}
            <Btn kind="ghost" size="sm" disabled={locked || index === 0} onClick={() => setLines((cur) => moveActLine(cur, index, -1))}>Up</Btn>
            <Btn kind="ghost" size="sm" disabled={locked || index === lines.length - 1} onClick={() => setLines((cur) => moveActLine(cur, index, 1))}>Down</Btn>
            <Btn kind="ghost" size="sm" disabled={locked || Boolean(line.movementId)} onClick={() => setLines((cur) => cur.filter((row) => row.assetId !== line.assetId).map((row, i) => ({ ...row, position: i + 1 })))}>Remove</Btn>
          </div>
        ))}
        {!locked && (
          <EquipmentPicker
            companyId={companyId}
            layouts={equipmentLayouts}
            lines={lines}
            onPick={(row) => addLine(row, row.layoutSlug)}
          />
        )}
      </div>
      {error && <div role="alert" style={{ color: 'var(--danger)', fontSize: 13 }}>{error}</div>}
      {!locked && (
        <div style={{ display: 'flex', gap: 8 }}>
          <Btn kind="primary" disabled={pending || number.trim() === '' || eventAt === ''} onClick={() => void save()}>
            {pending ? 'Saving…' : 'Save draft'}
          </Btn>
          {act && canPost && (
            <Btn kind="outline" disabled={pending || lines.length === 0} onClick={() => void postAct()}>
              {pending ? 'Posting…' : 'Post act'}
            </Btn>
          )}
        </div>
      )}
    </div>
  );
}

function EquipmentPicker({
  companyId,
  layouts,
  lines,
  onPick,
}: {
  companyId: string;
  layouts: LayoutOption[];
  lines: ActLineDraft[];
  onPick: (row: ActEquipmentHit) => void;
}) {
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [rows, setRows] = useState<ActEquipmentHit[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [active, setActive] = useState({ q: '', type: '' });
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  async function load(nextCursor: string | null) {
    const query = nextCursor ? active : { q, type };
    setLoading(true);
    setSearchError(null);
    const res = await apiFetch<{ items: ActEquipmentHit[]; nextCursor: string | null }>(
      equipmentSearchPath(companyId, {
        q: query.q,
        type: query.type || undefined,
        limit: 50,
        cursor: nextCursor,
      }),
    );
    setLoading(false);
    if (!res.ok || !res.data) {
      setSearchError(problemMessage(res.problem) ?? `Search failed (${res.status}).`);
      return;
    }
    if (!nextCursor) setActive(query);
    setRows((current) => (nextCursor ? appendEquipmentPage(current, res.data!.items) : res.data!.items));
    setCursor(res.data.nextCursor);
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'end' }}>
        <Field label="Equipment type" htmlFor="act-line-type" style={{ minWidth: 180 }}>
          <Select id="act-line-type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All six types</option>
            {layouts.map((layout) => (
              <option key={layout.id} value={layout.slug}>{layout.name}</option>
            ))}
          </Select>
        </Field>
        <Input
          value={q}
          placeholder="Number, model, or serial"
          aria-label="Search equipment"
          onChange={(e) => setQ(e.target.value)}
        />
        <Btn kind="outline" size="sm" disabled={loading} onClick={() => void load(null)}>Find</Btn>
      </div>
      {searchError && <div role="alert" style={{ color: 'var(--danger)', fontSize: 13 }}>{searchError}</div>}
      {rows.map((row) => {
        const refusal = equipmentPickRefusal(lines, row.id);
        const match = equipmentMatchLabel(row.matchedOn);
        return (
          <div key={row.id} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span style={{ flex: 1 }}>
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
              <Btn kind="ghost" size="sm" onClick={() => onPick(row)}>Add</Btn>
            )}
          </div>
        );
      })}
      {cursor && (
        <Btn kind="outline" size="sm" disabled={loading} onClick={() => void load(cursor)}>
          {loading ? 'Loading…' : 'More'}
        </Btn>
      )}
    </div>
  );
}

function PartyField({
  label,
  companyId,
  layoutId,
  value,
  disabled,
  onChange,
}: {
  label: string;
  companyId: string;
  layoutId: string | null;
  value: RefValue;
  disabled: boolean;
  onChange: (next: RefValue) => void;
}) {
  return (
    <div>
      <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>{label}</div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <span style={{ flex: 1, fontSize: 13 }}>{value?.name || 'Not set'}</span>
        {!disabled && value && <Btn kind="ghost" size="sm" onClick={() => onChange(null)}>Clear</Btn>}
      </div>
      {!disabled && layoutId && (
        <AssetSearch companyId={companyId} layoutId={layoutId} exclude={new Set()} onPick={(row) => onChange(row)} />
      )}
    </div>
  );
}

function AssetSearch({
  companyId,
  layoutId,
  exclude,
  onPick,
}: {
  companyId: string;
  layoutId: string;
  exclude: Set<string>;
  onPick: (row: { id: string; name: string }) => void;
}) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Array<{ id: string; name: string }>>([]);

  async function search() {
    if (!layoutId) return;
    const params = new URLSearchParams({ layout: layoutId, limit: '20' });
    if (q.trim()) params.set('q', q.trim());
    const res = await apiFetch<{ items: Array<{ id: string; name: string; archivedAt: string | null }> }>(
      `/companies/${companyId}/assets?${params.toString()}`,
    );
    setRows(
      (res.data?.items ?? []).filter((row) => !row.archivedAt && !exclude.has(row.id)).map((row) => ({
        id: row.id,
        name: row.name,
      })),
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
      <div style={{ display: 'flex', gap: 8 }}>
        <Input value={q} placeholder="Search this type" onChange={(e) => setQ(e.target.value)} />
        <Btn kind="outline" size="sm" onClick={() => void search()}>Find</Btn>
      </div>
      {rows.map((row) => (
        <button
          key={row.id}
          type="button"
          onClick={() => onPick(row)}
          style={{ textAlign: 'left', background: 'transparent', border: 0, color: 'var(--text)', cursor: 'pointer', padding: 0 }}
        >
          {row.name}
        </button>
      ))}
    </div>
  );
}

function toLocalInput(iso: string | undefined): string {
  const date = iso ? new Date(iso) : new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
