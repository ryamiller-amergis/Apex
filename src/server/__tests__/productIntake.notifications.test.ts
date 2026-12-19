/**
 * Request a Product (V1) — in-app notifications (plan Task 12).
 * Links open the request itself, not a general list. Text names the event and request title only:
 * no file content, proposal content, or internal notes (REC-02). One notification per event and user.
 */
import { adminRequestLink, productRequestNotifier, requesterRequestLink } from '../services/productRequest/notifications';

jest.mock('../services/notificationService', () => ({ createNotification: jest.fn(async () => undefined) }));
jest.mock('../utils/superAdmin', () => ({ listPlatformAdminEmails: jest.fn(() => ['lee@contoso.com']) }));
jest.mock('../db/drizzle', () => {
  const where = jest.fn(async () => [{ oid: 'admin-oid' }]);
  return { db: { select: () => ({ from: () => ({ where }) }) } };
});

const { createNotification } = jest.requireMock('../services/notificationService') as { createNotification: jest.Mock };

beforeEach(() => createNotification.mockClear());

describe('notifications', () => {
  it('sends the requester a link to the request itself', async () => {
    await productRequestNotifier.notifyRequester({ requesterOid: 'owner', requestId: 'r1', title: 'Vendor tool', event: 'version-sent', key: 'v1' });
    expect(createNotification).toHaveBeenCalledWith(
      'owner',
      { type: 'user-action', title: 'A proposal is ready for your review', body: 'Vendor tool', link: '/request-a-product?request=r1' },
      { dedupeKey: 'product-request:v1:version-sent:owner' },
    );
  });

  it('sends Platform Admins a link to the review page', async () => {
    await productRequestNotifier.notifyPlatformAdmins({ requestId: 'r1', title: 'Vendor tool', event: 'changes-requested', key: 'd1' });
    expect(createNotification).toHaveBeenCalledWith(
      'admin-oid',
      expect.objectContaining({ link: '/request-a-product/admin/r1', body: 'Vendor tool' }),
      { dedupeKey: 'product-request:d1:changes-requested:admin-oid' },
    );
  });

  it('identifies a requester decline on the admin review page without including the comment', async () => {
    await productRequestNotifier.notifyPlatformAdmins({ requestId: 'r1', title: 'Vendor tool', event: 'proposal-declined', key: 'd2' });
    expect(createNotification).toHaveBeenCalledWith(
      'admin-oid',
      { type: 'user-action', title: 'The requester declined the proposal', body: 'Vendor tool', link: '/request-a-product/admin/r1' },
      { dedupeKey: 'product-request:d2:proposal-declined:admin-oid' },
    );
  });

  it('shortens a long title and adds nothing else to the text', async () => {
    const title = 'x'.repeat(120);
    await productRequestNotifier.notifyRequester({ requesterOid: 'owner', requestId: 'r1', title, event: 'declined', key: 'm1' });
    const [, payload] = createNotification.mock.calls[0];
    expect(payload.body).toHaveLength(80);
    expect(Object.keys(payload).sort()).toEqual(['body', 'link', 'title', 'type']);
  });

  it('keeps going when a notification cannot be stored', async () => {
    createNotification.mockRejectedValueOnce(new Error('db down'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      productRequestNotifier.notifyRequester({ requesterOid: 'owner', requestId: 'r1', title: 'T', event: 'accepted', key: 'a' }),
    ).resolves.toBeUndefined();
    expect(warn.mock.calls[0][0]).not.toContain('T');
    warn.mockRestore();
  });

  it('builds stable links', () => {
    expect(requesterRequestLink('abc')).toBe('/request-a-product?request=abc');
    expect(adminRequestLink('abc')).toBe('/request-a-product/admin/abc');
  });
});
