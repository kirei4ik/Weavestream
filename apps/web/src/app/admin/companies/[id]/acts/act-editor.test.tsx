/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ActView } from '@weavestream/shared';
import { ActEditor } from './act-editor';

const apiFetch = jest.fn();
const refresh = jest.fn();
jest.mock('../../../../../lib/api', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), refresh }) }));

const companyId = '11111111-1111-4111-8111-111111111111';
const assetId = '22222222-2222-4222-8222-222222222222';
const movementId = '33333333-3333-4333-8333-333333333333';

function draft(status: ActView['status'] = 'draft'): ActView {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    companyId,
    number: 'A-16',
    eventAt: '2026-06-02T10:00:00.000Z',
    kind: 'v2',
    organization: null,
    previousUser: null,
    nextUser: null,
    origin: null,
    destination: null,
    authorId: '55555555-5555-4555-8555-555555555555',
    version: 1,
    status,
    postedById: status === 'posted' ? '55555555-5555-4555-8555-555555555555' : null,
    postedByName: status === 'posted' ? 'Ada Admin' : null,
    postedAt: status === 'posted' ? '2026-06-02T11:00:00.000Z' : null,
    items: [
      {
        id: '66666666-6666-4666-8666-666666666666',
        position: 1,
        assetId,
        assetName: 'Desk PC',
        layoutSlug: 'computer',
        layoutName: 'Computer',
        expectedVersion: 1,
        movementId: status === 'posted' ? movementId : null,
      },
    ],
  };
}

describe('act posting result', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    refresh.mockReset();
  });

  it('hides posting when the viewer cannot post', () => {
    render(<ActEditor companyId={companyId} layouts={[]} act={draft()} canPost={false} />);
    expect(screen.queryByRole('button', { name: 'Post act' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeInTheDocument();
  });

  it('posts the draft and shows who posted it and the movement link', async () => {
    const posted = draft('posted');
    posted.version = 2;
    apiFetch.mockResolvedValue({ ok: true, status: 200, data: posted });
    render(<ActEditor companyId={companyId} layouts={[]} act={draft()} canPost />);
    fireEvent.click(screen.getByRole('button', { name: 'Post act' }));
    expect(await screen.findByText(/Posted 2026-06-02 11:00 by Ada Admin/)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Line 1: Desk PC' });
    expect(link).toHaveAttribute('href', `/admin/companies/${companyId}/assets/${movementId}`);
    expect(apiFetch).toHaveBeenCalledWith(`/companies/${companyId}/acts/${posted.id}/post`, {
      method: 'POST',
    });
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
  });
});
