import type { ActKind } from '@weavestream/shared';

/** Russian names of the operation. Codes stay the shared ActKind values. */
const ACT_KIND_RU: Record<ActKind, string> = {
  v1: 'Поступление',
  v2: 'Выдача',
  v3: 'Возврат',
  v4: 'Передача',
  opt_5: 'Перемещение',
  v5: 'В ремонт',
  v6: 'Из ремонта',
  v7: 'Списание',
};

/** Status display labels. Data codes stay ASCII slugs on the wire. */
export const ACT_STATUS_LABELS: Record<'draft' | 'posted' | 'cancelled', string> = {
  draft: 'Черновик',
  posted: 'Проведён',
  cancelled: 'Отменён',
};

/**
 * Kinds the server still refuses to post (409). Write-off is posted:
 * the owner stays off the recipient, and the status becomes written off.
 * A draft of a refused kind can still be saved.
 */
export const MANUAL_ACT_KINDS: ReadonlySet<ActKind> = new Set(['v1', 'v5', 'v6']);

/** Kinds a new act may pick. Receipt and both repair kinds stay out. */
export const CREATABLE_ACT_KINDS: readonly ActKind[] = ['v2', 'v3', 'v4', 'opt_5', 'v7'];

/** Saved documents may still carry these codes. They stay readable. */
export const HISTORICAL_ACT_KINDS: ReadonlySet<ActKind> = new Set(['v1', 'v5', 'v6']);

export type ActOperationParty = 'previousUser' | 'nextUser' | 'origin' | 'destination';

export type ActOperationFields = {
  parties: readonly ActOperationParty[];
  /** A line may name its own location. That value wins over the header «Куда». */
  lineLocation: boolean;
  /** Equipment search is limited to the selected «Сдал». */
  senderBound: boolean;
};

/** Which operation fields the form offers. Hidden parties stay in state. */
export function actOperationFields(kind: ActKind): ActOperationFields {
  if (kind === 'v4') {
    return { parties: ['previousUser', 'nextUser', 'destination'], lineLocation: true, senderBound: true };
  }
  if (kind === 'opt_5') {
    return { parties: ['origin', 'destination'], lineLocation: true, senderBound: false };
  }
  if (kind === 'v2' || kind === 'v3' || kind === 'v7') {
    return { parties: ['previousUser', 'nextUser'], lineLocation: false, senderBound: false };
  }
  return {
    parties: ['previousUser', 'nextUser', 'origin', 'destination'],
    lineLocation: false,
    senderBound: false,
  };
}

/** New-act choices, plus the saved kind when the document is historical. */
export function actKindChoices(current: ActKind): ActKind[] {
  const choices: ActKind[] = [...CREATABLE_ACT_KINDS];
  if (!choices.includes(current)) choices.push(current);
  return choices;
}

export function actKindOptionLabel(kind: ActKind): string {
  const label = ACT_KIND_RU[kind] ?? kind;
  return HISTORICAL_ACT_KINDS.has(kind) ? `${label} (исторический вид)` : label;
}

/** What posting does. A partial draft may still be saved. */
export function actKindHint(kind: ActKind): string {
  switch (kind) {
    case 'v2':
      return 'Выдача: «Принял» становится владельцем, статус «в использовании». «Сдал» — кто выдал, поле можно оставить пустым. Место не меняется. Черновик можно сохранить неполным; для проведения нужен «Принял».';
    case 'v3':
      return 'Возврат: «Сдал» должен быть текущим владельцем, закрепление снимается, статус «на складе». «Принял» можно оставить пустым: он не становится владельцем. Место не меняется. Черновик можно сохранить неполным; для проведения нужен «Сдал».';
    case 'v4':
      return 'Передача: «Принял» становится владельцем. «Сдал» должен быть текущим владельцем каждой строки. Место меняется на «Куда»; локация в строке, если она указана, важнее общей. Подбор — только после «Сдал». Черновик можно сохранить неполным; для проведения нужны оба участника и место. Чужое оборудование сервер отклонит без частичного изменения акта.';
    case 'opt_5':
      return 'Перемещение: меняется только место. Владелец и статус сохраняются, текущее место должно совпадать с «Откуда». Локация в строке, если она указана, важнее общей «Куда». Черновик можно сохранить неполным; для проведения нужны «Откуда» и место назначения.';
    case 'v7':
      return 'Списание: «Сдал» должен быть текущим владельцем. «Принял» можно оставить пустым: оборудование за ним не закрепляется. После проведения владелец снимается, статус «списано», место не меняется. Черновик можно сохранить неполным; для проведения нужен «Сдал».';
    case 'v1':
      return 'Поступление — исторический вид. Новый акт этого вида не создаётся: оборудования ещё нет в справочнике. Сохранённые реквизиты не переписываются.';
    case 'v5':
      return 'В ремонт — исторический вид. Новый акт этого вида не создаётся. Сохранённые реквизиты не переписываются.';
    case 'v6':
      return 'Из ремонта — исторический вид. Новый акт этого вида не создаётся. Сохранённые реквизиты не переписываются.';
    default:
      return kind;
  }
}

export function actTransferSearchHint(): string {
  return 'Сначала выберите «Сдал». В передаче показывается только оборудование, закреплённое за этим участником.';
}

export function actDefaultPartyHint(kind: ActKind): string | null {
  if (kind === 'v2') {
    return '«Сдал» по умолчанию — текущий пользователь. В форме нет связанной карточки сотрудника, выберите её вручную.';
  }
  if (kind === 'v7') {
    return '«Принял» по умолчанию — текущий пользователь. В форме нет связанной карточки сотрудника, выберите её вручную.';
  }
  return null;
}

/** Prefill only a new act, and only the party the owner named. */
export function actDefaultParty(
  kind: ActKind,
  party: 'previousUser' | 'nextUser',
  currentEmployee: { id: string; name: string } | null,
): { id: string; name: string } | null {
  if (!currentEmployee) return null;
  if (kind === 'v2' && party === 'previousUser') return currentEmployee;
  if (kind === 'v7' && party === 'nextUser') return currentEmployee;
  return null;
}

export function actLinesKeptNotice(reason: 'kind' | 'sender'): string {
  if (reason === 'sender') {
    return 'Строки оставлены. Они выбраны для прежнего «Сдал» и могут ему не соответствовать. Они не удаляются сами: уберите неподходящие или оставьте — сервер проверит при сохранении и проведении.';
  }
  return 'Строки и введённые реквизиты оставлены. Скрытые поля не обнуляются. Уберите строки только если они не относятся к новому виду.';
}

/** A hint, not a verdict: the server decides when the act is posted. */
export function actPostGap(input: {
  kind: ActKind;
  previousUserId: string | null;
  nextUserId: string | null;
  originId: string | null;
  destinationId: string | null;
  lineCount: number;
  linesMissingLocation: number;
}): string | null {
  if (MANUAL_ACT_KINDS.has(input.kind)) return null;
  const fields = actOperationFields(input.kind);
  const missing: string[] = [];
  // Same required parties as posting. A visible party can still be optional.
  if ((input.kind === 'v3' || input.kind === 'v4' || input.kind === 'v7') && !input.previousUserId) missing.push('Сдал');
  if ((input.kind === 'v2' || input.kind === 'v4') && !input.nextUserId) missing.push('Принял');
  if (input.kind === 'opt_5' && !input.originId) missing.push('Откуда');
  if (fields.lineLocation) {
    const needsDestination = input.lineCount === 0 || input.linesMissingLocation > 0;
    if (needsDestination && !input.destinationId) missing.push('Куда или локация в каждой строке');
  }
  if (missing.length === 0) return null;
  return `Для проведения ещё нужно: ${missing.join(', ')}. Пустые необязательные поля означают «не менять». Решение сервера при проведении главнее этой подсказки.`;
}

export type ActDraftLinePayload = {
  assetId: string;
  position: number;
  /** Present only when the user set or explicitly cleared a line location. */
  destinationId?: string | null;
};

/**
 * Header ids are the values on screen, including ones the current kind
 * hides. A hidden field is never turned into null just because it is hidden.
 * Create still sends every header id, because the current DTO requires them.
 */
export function actDraftPayload(input: {
  mode: 'create' | 'patch';
  eventAt: string;
  kind: ActKind;
  organizationId: string | null;
  previousUserId: string | null;
  nextUserId: string | null;
  originId: string | null;
  destinationId: string | null;
  items: ActDraftLinePayload[];
  version?: number;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    eventAt: input.eventAt,
    kind: input.kind,
    organizationId: input.organizationId,
    previousUserId: input.previousUserId,
    nextUserId: input.nextUserId,
    originId: input.originId,
    destinationId: input.destinationId,
    items: input.items.map((line) => {
      const row: ActDraftLinePayload = { assetId: line.assetId, position: line.position };
      if (line.destinationId !== undefined) row.destinationId = line.destinationId;
      return row;
    }),
  };
  if (input.mode === 'patch') body.version = input.version;
  return body;
}

/** Russian plural for the acts panel title. */
export function actCountLabel(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  const word =
    mod10 === 1 && mod100 !== 11
      ? 'акт'
      : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
        ? 'акта'
        : 'актов';
  return `${n} ${word}`;
}
