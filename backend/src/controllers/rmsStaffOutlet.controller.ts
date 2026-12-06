import { Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { AppError } from '../utils/AppError';
import { AuthenticatedRequest } from '../middlewares/auth.middleware';
import { resolveRmsRestaurant, recordStaffAudit } from '../utils/rmsContext';
import { ROLE_DEFAULT_PERMISSIONS } from '../middlewares/rbac.middleware';

const outletSchema = z.object({
  name: z.string().min(2).max(100),
  code: z.string().min(2).max(20).optional(),
  address: z.string().optional().nullable(),
  city: z.string().optional().nullable(),
  state: z.string().optional().nullable(),
  pincode: z.string().optional().nullable(),
  phone: z.string().optional().nullable(),
  gstin: z.string().optional().nullable(),
  isMain: z.boolean().optional(),
  isActive: z.boolean().optional(),
  taxConfig: z.any().optional(),
  printerConfig: z.any().optional(),
  operatingHours: z.any().optional(),
});

const staffSchema = z.object({
  name: z.string().min(2).max(100),
  email: z.string().email(),
  phone: z.string().optional().nullable(),
  role: z.enum([
    'MANAGER', 'CASHIER', 'WAITER', 'KITCHEN_MANAGER', 'KITCHEN',
    'INVENTORY_MANAGER', 'ACCOUNTANT', 'DELIVERY_STAFF', 'FRONT_DESK', 'HOUSEKEEPING',
  ]),
  outletId: z.string().optional().nullable(),
  permissions: z.array(z.string()).optional(),
  pinCode: z.string().max(8).optional().nullable(),
  salary: z.number().nonnegative().optional().nullable(),
  password: z.string().min(6).optional(),
  isActive: z.boolean().optional(),
});

// ── OUTLETS ──────────────────────────────────────────────────

export async function listOutlets(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    let outlets = await prisma.outlet.findMany({
      where: { restaurantId: restaurant.id },
      orderBy: [{ isMain: 'desc' }, { createdAt: 'asc' }],
    });

    if (outlets.length === 0) {
      const mainOutlet = await prisma.outlet.create({
        data: {
          restaurantId: restaurant.id,
          name: `${restaurant.name} - Main Branch`,
          code: 'MAIN',
          address: restaurant.address,
          city: restaurant.city,
          state: restaurant.state,
          pincode: restaurant.pincode,
          phone: restaurant.phone,
          isMain: true,
          isActive: true,
        },
      });
      outlets = [mainOutlet];
    }

    res.json({ success: true, data: { outlets } });
  } catch (err) {
    next(err);
  }
}

export async function createOutlet(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const parsed = outletSchema.parse(req.body);
    const code = (parsed.code || parsed.name.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6) || 'OUT').toUpperCase();

    const existing = await prisma.outlet.findFirst({
      where: { restaurantId: restaurant.id, code },
    });
    if (existing) {
      throw new AppError(`Outlet code "${code}" already exists.`, 409, 'DUPLICATE_OUTLET_CODE');
    }

    const outlet = await prisma.outlet.create({
      data: {
        restaurantId: restaurant.id,
        name: parsed.name,
        code,
        address: parsed.address ?? undefined,
        city: parsed.city ?? undefined,
        state: parsed.state ?? undefined,
        pincode: parsed.pincode ?? undefined,
        phone: parsed.phone ?? undefined,
        gstin: parsed.gstin ?? undefined,
        isMain: false,
        isActive: parsed.isActive ?? true,
        taxConfig: parsed.taxConfig ?? undefined,
        printerConfig: parsed.printerConfig ?? undefined,
        operatingHours: parsed.operatingHours ?? undefined,
      },
    });

    await recordStaffAudit({
      restaurantId: restaurant.id,
      actorId: req.user!.id,
      actorName: req.user!.name,
      actorRole: req.user!.role,
      action: 'CREATE_OUTLET',
      targetType: 'OUTLET',
      targetId: outlet.id,
      details: { name: outlet.name, code: outlet.code },
    });

    res.status(201).json({ success: true, data: { outlet } });
  } catch (err) {
    next(err);
  }
}

export async function updateOutlet(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const parsed = outletSchema.partial().parse(req.body);

    const existing = await prisma.outlet.findFirst({
      where: { id, restaurantId: restaurant.id },
    });
    if (!existing) {
      throw new AppError('Outlet not found.', 404, 'OUTLET_NOT_FOUND');
    }

    const outlet = await prisma.outlet.update({
      where: { id },
      data: {
        name: parsed.name ?? existing.name,
        address: parsed.address !== undefined ? parsed.address : existing.address,
        city: parsed.city !== undefined ? parsed.city : existing.city,
        state: parsed.state !== undefined ? parsed.state : existing.state,
        pincode: parsed.pincode !== undefined ? parsed.pincode : existing.pincode,
        phone: parsed.phone !== undefined ? parsed.phone : existing.phone,
        gstin: parsed.gstin !== undefined ? parsed.gstin : existing.gstin,
        isActive: parsed.isActive !== undefined ? parsed.isActive : existing.isActive,
        taxConfig: parsed.taxConfig !== undefined ? parsed.taxConfig : (existing.taxConfig ?? undefined),
        printerConfig: parsed.printerConfig !== undefined ? parsed.printerConfig : (existing.printerConfig ?? undefined),
        operatingHours: parsed.operatingHours !== undefined ? parsed.operatingHours : (existing.operatingHours ?? undefined),
      },
    });

    res.json({ success: true, data: { outlet } });
  } catch (err) {
    next(err);
  }
}

export async function deleteOutlet(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);

    const existing = await prisma.outlet.findFirst({
      where: { id, restaurantId: restaurant.id },
    });
    if (!existing) {
      throw new AppError('Outlet not found.', 404, 'OUTLET_NOT_FOUND');
    }
    if (existing.isMain) {
      throw new AppError('Cannot delete the main outlet.', 400, 'CANNOT_DELETE_MAIN_OUTLET');
    }

    await prisma.outlet.delete({ where: { id } });
    res.json({ success: true, message: 'Outlet deleted.' });
  } catch (err) {
    next(err);
  }
}

// ── STAFF & RBAC ─────────────────────────────────────────────

export async function listStaff(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const staff = await prisma.staffMember.findMany({
      where: { restaurantId: restaurant.id },
      include: { shifts: true },
      orderBy: { createdAt: 'desc' },
    });
    res.json({
      success: true,
      data: { staff, rolePermissions: ROLE_DEFAULT_PERMISSIONS },
    });
  } catch (err) {
    next(err);
  }
}

export async function createStaff(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const parsed = staffSchema.parse(req.body);
    const email = parsed.email.toLowerCase().trim();

    const dup = await prisma.staffMember.findFirst({
      where: { restaurantId: restaurant.id, email },
    });
    if (dup) {
      throw new AppError('A staff member with this email already exists.', 409, 'DUPLICATE_STAFF');
    }

    const permissions = parsed.permissions?.length
      ? parsed.permissions
      : (ROLE_DEFAULT_PERMISSIONS[parsed.role] || []);

    const result = await prisma.$transaction(async (tx) => {
      let user = await tx.user.findUnique({ where: { email } });
      if (!user && parsed.password) {
        const passwordHash = await bcrypt.hash(parsed.password, 10);
        user = await tx.user.create({
          data: {
            name: parsed.name,
            email,
            phone: parsed.phone ?? undefined,
            passwordHash,
            role: parsed.role,
            isVerified: true,
            kitchenRestaurantId: restaurant.id,
          },
        });
      } else if (user && user.role !== 'RESTAURANT_OWNER' && user.role !== 'SUPER_ADMIN') {
        await tx.user.update({
          where: { id: user.id },
          data: {
            role: parsed.role,
            kitchenRestaurantId: restaurant.id,
          },
        });
      }

      const member = await tx.staffMember.create({
        data: {
          restaurantId: restaurant.id,
          userId: user?.id ?? undefined,
          outletId: parsed.outletId ?? undefined,
          name: parsed.name,
          email,
          phone: parsed.phone ?? undefined,
          role: parsed.role,
          permissions,
          pinCode: parsed.pinCode ?? undefined,
          salary: parsed.salary ?? undefined,
          isActive: parsed.isActive ?? true,
        },
        include: { shifts: true },
      });

      return member;
    });

    await recordStaffAudit({
      restaurantId: restaurant.id,
      actorId: req.user!.id,
      actorName: req.user!.name,
      actorRole: req.user!.role,
      action: 'CREATE_STAFF',
      targetType: 'STAFF',
      targetId: result.id,
      details: { name: result.name, role: result.role, email: result.email },
    });

    res.status(201).json({ success: true, data: { staff: result } });
  } catch (err) {
    next(err);
  }
}

export async function updateStaff(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const parsed = staffSchema.partial().parse(req.body);

    const existing = await prisma.staffMember.findFirst({
      where: { id, restaurantId: restaurant.id },
    });
    if (!existing) {
      throw new AppError('Staff member not found.', 404, 'STAFF_NOT_FOUND');
    }

    const updated = await prisma.$transaction(async (tx) => {
      const member = await tx.staffMember.update({
        where: { id },
        data: {
          name: parsed.name ?? existing.name,
          phone: parsed.phone !== undefined ? parsed.phone : existing.phone,
          role: parsed.role ?? existing.role,
          outletId: parsed.outletId !== undefined ? parsed.outletId : existing.outletId,
          permissions: parsed.permissions ?? (existing.permissions as any),
          pinCode: parsed.pinCode !== undefined ? parsed.pinCode : existing.pinCode,
          salary: parsed.salary !== undefined ? parsed.salary : existing.salary,
          isActive: parsed.isActive !== undefined ? parsed.isActive : existing.isActive,
        },
        include: { shifts: true },
      });

      if (existing.userId && parsed.role) {
        await tx.user.update({
          where: { id: existing.userId },
          data: { role: parsed.role },
        });
      }

      return member;
    });

    await recordStaffAudit({
      restaurantId: restaurant.id,
      actorId: req.user!.id,
      actorName: req.user!.name,
      actorRole: req.user!.role,
      action: 'UPDATE_STAFF',
      targetType: 'STAFF',
      targetId: updated.id,
      details: { role: updated.role, isActive: updated.isActive },
    });

    res.json({ success: true, data: { staff: updated } });
  } catch (err) {
    next(err);
  }
}

export async function deleteStaff(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);

    const existing = await prisma.staffMember.findFirst({
      where: { id, restaurantId: restaurant.id },
    });
    if (!existing) {
      throw new AppError('Staff member not found.', 404, 'STAFF_NOT_FOUND');
    }

    await prisma.staffMember.delete({ where: { id } });

    await recordStaffAudit({
      restaurantId: restaurant.id,
      actorId: req.user!.id,
      actorName: req.user!.name,
      actorRole: req.user!.role,
      action: 'DELETE_STAFF',
      targetType: 'STAFF',
      targetId: id,
      details: { name: existing.name, email: existing.email },
    });

    res.json({ success: true, message: 'Staff member removed.' });
  } catch (err) {
    next(err);
  }
}

export async function assignStaffShift(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const { shiftName, startTime, endTime, daysOfWeek, outletId } = req.body;

    const staff = await prisma.staffMember.findFirst({
      where: { id, restaurantId: restaurant.id },
    });
    if (!staff) {
      throw new AppError('Staff member not found.', 404, 'STAFF_NOT_FOUND');
    }

    const shift = await prisma.staffShift.create({
      data: {
        staffMemberId: id,
        restaurantId: restaurant.id,
        outletId: outletId ?? staff.outletId ?? undefined,
        shiftName: shiftName || 'MORNING',
        startTime: startTime || '09:00',
        endTime: endTime || '18:00',
        daysOfWeek: Array.isArray(daysOfWeek) ? daysOfWeek : ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
      },
    });

    res.status(201).json({ success: true, data: { shift } });
  } catch (err) {
    next(err);
  }
}

export async function recordAttendance(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const { action, status, notes } = req.body; // action: CLOCK_IN | CLOCK_OUT | MARK

    const staff = await prisma.staffMember.findFirst({
      where: { id, restaurantId: restaurant.id },
    });
    if (!staff) {
      throw new AppError('Staff member not found.', 404, 'STAFF_NOT_FOUND');
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    let record = await prisma.staffAttendance.findFirst({
      where: { staffMemberId: id, date: { gte: today } },
    });

    if (action === 'CLOCK_OUT' && record) {
      record = await prisma.staffAttendance.update({
        where: { id: record.id },
        data: { clockOut: new Date(), notes: notes ?? record.notes },
      });
    } else if (!record) {
      record = await prisma.staffAttendance.create({
        data: {
          staffMemberId: id,
          restaurantId: restaurant.id,
          outletId: staff.outletId ?? undefined,
          date: today,
          clockIn: new Date(),
          status: status || 'PRESENT',
          notes: notes ?? undefined,
        },
      });
    } else {
      record = await prisma.staffAttendance.update({
        where: { id: record.id },
        data: { status: status || record.status, notes: notes ?? record.notes },
      });
    }

    res.json({ success: true, data: { attendance: record } });
  } catch (err) {
    next(err);
  }
}

export async function listAttendance(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const records = await prisma.staffAttendance.findMany({
      where: { restaurantId: restaurant.id },
      include: { staffMember: { select: { id: true, name: true, role: true } } },
      orderBy: { date: 'desc' },
      take: 100,
    });
    res.json({ success: true, data: { attendance: records } });
  } catch (err) {
    next(err);
  }
}

export async function listAuditLogs(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const logs = await prisma.staffAuditLog.findMany({
      where: { restaurantId: restaurant.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    res.json({ success: true, data: { logs } });
  } catch (err) {
    next(err);
  }
}
