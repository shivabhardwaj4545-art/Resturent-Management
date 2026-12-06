import { prisma } from '../lib/prisma';
import { AppError } from './AppError';
import type { AuthenticatedRequest } from '../middlewares/auth.middleware';

export async function resolveRmsRestaurant(req: AuthenticatedRequest) {
  const user = req.user;
  if (!user) {
    throw new AppError('Authentication required.', 401, 'NOT_AUTHENTICATED');
  }

  const explicitRestId =
    (req.query?.restaurantId as string) ||
    (req.body?.restaurantId as string);
  const headerRestId =
    (req.headers['x-restaurant-id'] as string) ||
    explicitRestId;

  // Staff roles assigned to a restaurant via kitchenRestaurantId or StaffMember
  if (user.role !== 'RESTAURANT_OWNER' && user.role !== 'SUPER_ADMIN') {
    const assignedId = user.kitchenRestaurantId;
    if (assignedId) {
      if (explicitRestId && explicitRestId !== assignedId) {
        throw new AppError('Access denied to another restaurant.', 403, 'TENANT_ISOLATION');
      }
      const rest = await prisma.restaurant.findFirst({
        where: { id: assignedId, deletedAt: null },
      });
      if (rest) return rest;
    }

    const staff = await prisma.staffMember.findFirst({
      where: { userId: user.id, isActive: true },
    });
    if (staff) {
      if (explicitRestId && explicitRestId !== staff.restaurantId) {
        throw new AppError('Access denied to another restaurant.', 403, 'TENANT_ISOLATION');
      }
      const rest = await prisma.restaurant.findFirst({
        where: { id: staff.restaurantId, deletedAt: null },
      });
      if (rest) return rest;
    }

    throw new AppError('Staff account is not assigned to any active restaurant.', 403, 'STAFF_NOT_ASSIGNED');
  }

  // Owner or Super Admin
  if (headerRestId) {
    const whereClause =
      user.role === 'SUPER_ADMIN'
        ? { id: headerRestId, deletedAt: null }
        : { id: headerRestId, ownerId: user.id, deletedAt: null };
    const preferred = await prisma.restaurant.findFirst({ where: whereClause });
    if (preferred) return preferred;
    if (explicitRestId && user.role !== 'SUPER_ADMIN') {
      throw new AppError('Access denied to this restaurant.', 403, 'TENANT_ISOLATION');
    }
  }

  const fallback = await prisma.restaurant.findFirst({
    where: user.role === 'SUPER_ADMIN' ? { deletedAt: null } : { ownerId: user.id, deletedAt: null },
    orderBy: { createdAt: 'asc' },
  });

  if (!fallback) {
    throw new AppError('Restaurant not found.', 404, 'RESTAURANT_NOT_FOUND');
  }
  return fallback;
}

export async function recordStaffAudit(params: {
  restaurantId: string;
  actorId: string;
  actorName: string;
  actorRole: string;
  action: string;
  targetType?: string;
  targetId?: string;
  details?: any;
  ipAddress?: string;
}) {
  try {
    await prisma.staffAuditLog.create({
      data: {
        restaurantId: params.restaurantId,
        actorId: params.actorId,
        actorName: params.actorName,
        actorRole: params.actorRole,
        action: params.action,
        targetType: params.targetType,
        targetId: params.targetId,
        details: params.details ?? undefined,
        ipAddress: params.ipAddress,
      },
    });
  } catch {
    // Non-blocking audit log
  }
}
