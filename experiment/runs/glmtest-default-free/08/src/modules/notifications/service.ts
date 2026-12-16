import { withTransaction } from '../../db';
import type { AuthUser } from '../../types';

export interface NotificationView {
  id: number;
  userId: number;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

interface NotificationRow {
  id: number;
  user_id: number;
  type: string;
  payload: Record<string, unknown>;
  created_at: Date;
}

function mapNotification(row: NotificationRow): NotificationView {
  return {
    id: row.id,
    userId: row.user_id,
    type: row.type,
    payload: row.payload,
    createdAt: row.created_at.toISOString(),
  };
}

/** Customers see their own notifications, admins see all. */
export async function listNotifications(user: AuthUser): Promise<NotificationView[]> {
  return withTransaction(async (client) => {
    const where = user.role === 'admin' ? '' : 'WHERE user_id = $1';
    const params = user.role === 'admin' ? [] : [user.id];
    const { rows } = await client.query<NotificationRow>(
      `SELECT id, user_id, type, payload, created_at FROM notifications ${where} ORDER BY id DESC`,
      params,
    );
    return rows.map(mapNotification);
  });
}
