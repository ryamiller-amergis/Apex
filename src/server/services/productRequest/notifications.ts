/**
 * Request a Product (V1) — in-app notifications.
 *
 * Text names the request title and the event only. It never includes file content,
 * proposal content, AI output, or internal notes (REC-02). Links open the request itself.
 */
import { inArray, sql } from 'drizzle-orm';
import { db } from '../../db/drizzle';
import { appUsers } from '../../db/schema';
import { createNotification } from '../notificationService';
import { listPlatformAdminEmails } from '../../utils/superAdmin';

export const requesterRequestLink = (requestId: string): string => `/request-a-product?request=${requestId}`;
export const adminRequestLink = (requestId: string): string => `/request-a-product/admin/${requestId}`;

const shortTitle = (title: string): string => (title.length > 80 ? `${title.slice(0, 77)}...` : title);

export type ProductRequestEvent =
  | 'submitted'
  | 'clarification-asked'
  | 'clarification-replied'
  | 'version-sent'
  | 'declined'
  | 'proposal-declined'
  | 'accepted'
  | 'changes-requested'
  | 'provisioning-complete';

const TITLES: Readonly<Record<ProductRequestEvent, string>> = {
  submitted: 'New product request submitted',
  'clarification-asked': 'A Platform Admin has a question about your request',
  'clarification-replied': 'The requester answered your question',
  'version-sent': 'A proposal is ready for your review',
  declined: 'Your product request was declined',
  'proposal-declined': 'The requester declined the proposal',
  accepted: 'The requester accepted the proposal',
  'changes-requested': 'The requester asked for changes',
  'provisioning-complete': 'The Azure DevOps project is ready',
};

export interface ProductRequestNotifier {
  notifyRequester(input: { requesterOid: string; requestId: string; title: string; event: ProductRequestEvent; key: string }): Promise<void>;
  notifyPlatformAdmins(input: { requestId: string; title: string; event: ProductRequestEvent; key: string }): Promise<void>;
}

async function platformAdminOids(): Promise<string[]> {
  const emails = listPlatformAdminEmails();
  if (emails.length === 0) return [];
  const rows = await db
    .select({ oid: appUsers.oid })
    .from(appUsers)
    .where(inArray(sql`lower(${appUsers.email})`, emails));
  return rows.map((row) => row.oid);
}

async function send(userId: string, requestTitle: string, event: ProductRequestEvent, link: string, key: string) {
  try {
    await createNotification(
      userId,
      { type: 'user-action', title: TITLES[event], body: shortTitle(requestTitle), link },
      { dedupeKey: `product-request:${key}:${event}:${userId}` },
    );
  } catch (error) {
    console.warn(`[productRequest] notification ${event} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export const productRequestNotifier: ProductRequestNotifier = {
  async notifyRequester(input) {
    await send(input.requesterOid, input.title, input.event, requesterRequestLink(input.requestId), input.key);
  },
  async notifyPlatformAdmins(input) {
    let oids: string[];
    try {
      oids = await platformAdminOids();
    } catch (error) {
      console.warn(`[productRequest] admin lookup failed: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    await Promise.all(oids.map((oid) => send(oid, input.title, input.event, adminRequestLink(input.requestId), input.key)));
  },
};

export const silentNotifier: ProductRequestNotifier = {
  async notifyRequester() {},
  async notifyPlatformAdmins() {},
};
