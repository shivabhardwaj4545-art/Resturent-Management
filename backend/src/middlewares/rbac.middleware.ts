import { Response, NextFunction } from 'express';
import { AppError } from '../utils/AppError';
import { prisma } from '../lib/prisma';
import type { AuthenticatedRequest } from './auth.middleware';

export function requireOwner(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): void {
  if (!req.user) {
    return next(new AppError('Authentication required.', 401, 'NOT_AUTHENTICATED'));
  }
  if (req.user.role !== 'RESTAURANT_OWNER') {
    return next(
      new AppError(
        'Access denied. Restaurant owner access required.',
        403,
        'INSUFFICIENT_ROLE'
      )
    );
  }
  next();
}

export function requireAdmin(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): void {
  if (!req.user) {
    return next(new AppError('Authentication required.', 401, 'NOT_AUTHENTICATED'));
  }
  if (req.user.role !== 'SUPER_ADMIN') {
    return next(
      new AppError('Access denied. Admin access required.', 403, 'INSUFFICIENT_ROLE')
    );
  }
  next();
}

export function requireOwnerOrAdmin(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): void {
  if (!req.user) {
    return next(new AppError('Authentication required.', 401, 'NOT_AUTHENTICATED'));
  }
  if (req.user.role !== 'RESTAURANT_OWNER' && req.user.role !== 'SUPER_ADMIN') {
    return next(
      new AppError(
        'Access denied. Restaurant owner or admin access required.',
        403,
        'INSUFFICIENT_ROLE'
      )
    );
  }
  next();
}

export function requireKitchen(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): void {
  if (!req.user) {
    return next(new AppError('Authentication required.', 401, 'NOT_AUTHENTICATED'));
  }
  if (req.user.role !== 'KITCHEN') {
    return next(
      new AppError('Access denied. Kitchen staff access required.', 403, 'INSUFFICIENT_ROLE')
    );
  }
  next();
}

export function requireOwnerOrKitchen(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): void {
  if (!req.user) {
    return next(new AppError('Authentication required.', 401, 'NOT_AUTHENTICATED'));
  }
  if (
    req.user.role !== 'RESTAURANT_OWNER' &&
    req.user.role !== 'KITCHEN' &&
    req.user.role !== 'KITCHEN_MANAGER' &&
    req.user.role !== 'MANAGER' &&
    req.user.role !== 'SUPER_ADMIN'
  ) {
    return next(
      new AppError(
        'Access denied. Restaurant owner or kitchen access required.',
        403,
        'INSUFFICIENT_ROLE'
      )
    );
  }
  next();
}

export const ROLE_DEFAULT_PERMISSIONS: Record<string, string[]> = {
  SUPER_ADMIN: ['*'],
  RESTAURANT_OWNER: ['*'],
  MANAGER: [
    'pos:read', 'pos:write', 'orders:read', 'orders:write', 'orders:refund',
    'tables:read', 'tables:write', 'kds:read', 'kds:write', 'menu:read', 'menu:write',
    'inventory:read', 'inventory:write', 'crm:read', 'crm:write', 'reports:read',
    'expenses:read', 'expenses:write', 'staff:read', 'reservations:read', 'reservations:write',
  ],
  CASHIER: [
    'pos:read', 'pos:write', 'orders:read', 'orders:write', 'tables:read', 'tables:write',
    'crm:read', 'crm:write', 'cash_register:read', 'cash_register:write',
  ],
  WAITER: [
    'pos:read', 'pos:write', 'orders:read', 'orders:write', 'tables:read', 'tables:write',
    'reservations:read', 'reservations:write',
  ],
  KITCHEN_MANAGER: ['kds:read', 'kds:write', 'kot:read', 'kot:write', 'inventory:read'],
  KITCHEN: ['kds:read', 'kds:write', 'kot:read', 'kot:write'],
  INVENTORY_MANAGER: ['inventory:read', 'inventory:write', 'recipes:read', 'recipes:write', 'purchases:read', 'purchases:write'],
  ACCOUNTANT: ['reports:read', 'financials:read', 'financials:write', 'expenses:read', 'expenses:write', 'purchases:read'],
  DELIVERY_STAFF: ['orders:read', 'delivery:read', 'delivery:write'],
  FRONT_DESK: ['tables:read', 'tables:write', 'reservations:read', 'reservations:write', 'pos:read'],
  HOUSEKEEPING: ['tables:read', 'tables:write'],
};

export function requireRoles(...roles: string[]) {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new AppError('Authentication required.', 401, 'NOT_AUTHENTICATED'));
    }
    if (req.user.role === 'SUPER_ADMIN' || req.user.role === 'RESTAURANT_OWNER' || roles.includes(req.user.role)) {
      return next();
    }
    return next(
      new AppError(
        `Access denied. Required role: ${roles.join(', ')}`,
        403,
        'INSUFFICIENT_ROLE'
      )
    );
  };
}

export function requirePermission(permission: string) {
  return async (req: AuthenticatedRequest, _res: Response, next: NextFunction): Promise<void> => {
    if (!req.user) {
      return next(new AppError('Authentication required.', 401, 'NOT_AUTHENTICATED'));
    }
    const rolePerms = ROLE_DEFAULT_PERMISSIONS[req.user.role] || [];
    if (rolePerms.includes('*') || rolePerms.includes(permission)) {
      return next();
    }
    try {
      const staff = await prisma.staffMember.findFirst({
        where: { userId: req.user.id, isActive: true },
        select: { permissions: true },
      });
      const customPerms = Array.isArray(staff?.permissions) ? (staff.permissions as string[]) : [];
      if (customPerms.includes('*') || customPerms.includes(permission)) {
        return next();
      }
    } catch {
      // ignore lookup error and fall through to 403
    }
    return next(
      new AppError(
        `Access denied. Missing permission: ${permission}`,
        403,
        'INSUFFICIENT_PERMISSION'
      )
    );
  };
}
