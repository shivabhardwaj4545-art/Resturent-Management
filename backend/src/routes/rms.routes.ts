import { Router } from 'express';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission } from '../middlewares/rbac.middleware';
import {
  listOutlets,
  createOutlet,
  updateOutlet,
  deleteOutlet,
  listStaff,
  createStaff,
  updateStaff,
  deleteStaff,
  assignStaffShift,
  recordAttendance,
  listAttendance,
  listAuditLogs,
} from '../controllers/rmsStaffOutlet.controller';
import {
  createPosOrder,
  listPosOrders,
  getFreePosTables,
  addItemsToPosOrder,
  cancelPosOrder,
  resumeHeldOrder,
  recordPosPayment,
  transferOrderTable,
  mergePosOrders,
  refundPosOrder,
  updateMenuRmsFields,
} from '../controllers/rmsPos.controller';
import {
  listFloors,
  createFloor,
  createSection,
  listTables,
  createTable,
  updateTable,
  mergeTables,
  splitTable,
  getTableHistory,
  listKitchenStations,
  listKots,
  updateKotStatus,
  updateKotItemStatus,
  getKotPerformance,
} from '../controllers/rmsTableKot.controller';
import {
  listRawMaterials,
  createRawMaterial,
  adjustStock,
  listStockMovements,
  listRecipes,
  upsertRecipe,
  deductStockForOrder,
  listSuppliers,
  createSupplier,
  paySupplier,
  listPurchaseOrders,
  createPurchaseOrder,
  receivePurchaseOrder,
} from '../controllers/rmsInventory.controller';
import {
  listCustomers,
  upsertCustomer,
  adjustCustomerPoints,
  createComplaint,
  updateComplaint,
  listCampaigns,
  createCampaign,
  toggleCampaign,
  listReservations,
  createReservation,
  updateReservationStatus,
  listOnlineOrders,
  handleOnlineOrderAction,
} from '../controllers/rmsCrmResOnline.controller';
import {
  listExpenses,
  createExpense,
  listCashShifts,
  openCashShift,
  closeCashShift,
  getRmsDashboardMetrics,
  generateRmsReport,
} from '../controllers/rmsFinanceReports.controller';
import {
  listPrinters,
  createPrinter,
  testPrinter,
  listIntegrations,
  saveIntegration,
  testIntegration,
  simulateAggregatorOrder,
} from '../controllers/rmsIntegrations.controller';
import {
  getUrbanPiperStatus,
  saveUrbanPiperAccount,
  rotateUrbanPiperWebhookToken,
  registerUrbanPiperWebhooks,
  upsertUrbanPiperStore,
  syncUrbanPiperStores,
  toggleUrbanPiperStore,
  pushUrbanPiperMenu,
  toggleUrbanPiperItems,
  syncUrbanPiperOrderStatus,
} from '../controllers/urbanpiper.controller';

const router = Router();

router.use(authenticate);

// Multi-Outlet Management
router.get('/outlets', listOutlets);
router.post('/outlets', requirePermission('staff:read'), createOutlet);
router.put('/outlets/:id', requirePermission('staff:read'), updateOutlet);
router.delete('/outlets/:id', requirePermission('staff:read'), deleteOutlet);

// Staff, Shifts, Attendance & Audit Logs
router.get('/staff', requirePermission('staff:read'), listStaff);
router.post('/staff', requirePermission('staff:read'), createStaff);
router.put('/staff/:id', requirePermission('staff:read'), updateStaff);
router.delete('/staff/:id', requirePermission('staff:read'), deleteStaff);
router.post('/staff/:id/shifts', requirePermission('staff:read'), assignStaffShift);
router.post('/staff/:id/attendance', requirePermission('staff:read'), recordAttendance);
router.get('/attendance', requirePermission('staff:read'), listAttendance);
router.get('/audit-logs', requirePermission('staff:read'), listAuditLogs);

// POS & Billing
router.get('/pos/free-tables', requirePermission('pos:read'), getFreePosTables);
router.get('/pos/orders', requirePermission('pos:read'), listPosOrders);
router.post('/pos/orders', requirePermission('pos:write'), createPosOrder);
router.post('/pos/orders/merge', requirePermission('pos:write'), mergePosOrders);
router.post('/pos/orders/:id/resume', requirePermission('pos:write'), resumeHeldOrder);
router.post('/pos/orders/:id/add-items', requirePermission('pos:write'), addItemsToPosOrder);
router.post('/pos/orders/:id/cancel', requirePermission('pos:write'), cancelPosOrder);
router.post('/pos/orders/:id/pay', requirePermission('pos:write'), recordPosPayment);
router.post('/pos/orders/:id/transfer-table', requirePermission('pos:write'), transferOrderTable);
router.post('/pos/orders/:id/refund', requirePermission('orders:refund'), refundPosOrder);

// Menu RMS extensions
router.patch('/menu/:id/rms-fields', requirePermission('menu:write'), updateMenuRmsFields);

// Floor & Table Management
router.get('/floors', requirePermission('tables:read'), listFloors);
router.post('/floors', requirePermission('tables:write'), createFloor);
router.post('/floors/:floorId/sections', requirePermission('tables:write'), createSection);
router.get('/tables', requirePermission('tables:read'), listTables);
router.post('/tables', requirePermission('tables:write'), createTable);
router.put('/tables/:id', requirePermission('tables:write'), updateTable);
router.post('/tables/merge', requirePermission('tables:write'), mergeTables);
router.post('/tables/:id/split', requirePermission('tables:write'), splitTable);
router.get('/tables/:id/history', requirePermission('tables:read'), getTableHistory);

// Kitchen Stations & KOT / KDS
router.get('/kitchen-stations', requirePermission('kds:read'), listKitchenStations);
router.get('/kots', requirePermission('kds:read'), listKots);
router.get('/kots/performance', requirePermission('kds:read'), getKotPerformance);
router.patch('/kots/:id/status', requirePermission('kds:write'), updateKotStatus);
router.patch('/kots/items/:itemId/status', requirePermission('kds:write'), updateKotItemStatus);

// Inventory, Recipes & Procurement
router.get('/inventory/materials', requirePermission('inventory:read'), listRawMaterials);
router.post('/inventory/materials', requirePermission('inventory:write'), createRawMaterial);
router.post('/inventory/adjust', requirePermission('inventory:write'), adjustStock);
router.get('/inventory/movements', requirePermission('inventory:read'), listStockMovements);
router.post('/inventory/deduct-order/:orderId', requirePermission('inventory:write'), deductStockForOrder);

router.get('/recipes', requirePermission('recipes:read'), listRecipes);
router.post('/recipes', requirePermission('recipes:write'), upsertRecipe);

router.get('/suppliers', requirePermission('purchases:read'), listSuppliers);
router.post('/suppliers', requirePermission('purchases:write'), createSupplier);
router.post('/suppliers/:id/pay', requirePermission('purchases:write'), paySupplier);
router.get('/purchase-orders', requirePermission('purchases:read'), listPurchaseOrders);
router.post('/purchase-orders', requirePermission('purchases:write'), createPurchaseOrder);
router.post('/purchase-orders/:id/receive', requirePermission('purchases:write'), receivePurchaseOrder);

// CRM, Loyalty, Complaints & Campaigns
router.get('/customers', requirePermission('crm:read'), listCustomers);
router.post('/customers', requirePermission('crm:write'), upsertCustomer);
router.post('/customers/:id/points', requirePermission('crm:write'), adjustCustomerPoints);
router.post('/complaints', requirePermission('crm:write'), createComplaint);
router.patch('/complaints/:id', requirePermission('crm:write'), updateComplaint);

router.get('/campaigns', requirePermission('crm:read'), listCampaigns);
router.post('/campaigns', requirePermission('crm:write'), createCampaign);
router.patch('/campaigns/:id/toggle', requirePermission('crm:write'), toggleCampaign);

// Reservations
router.get('/reservations', requirePermission('reservations:read'), listReservations);
router.post('/reservations', requirePermission('reservations:write'), createReservation);
router.patch('/reservations/:id/status', requirePermission('reservations:write'), updateReservationStatus);

// Online & Delivery Orders
router.get('/online-orders', requirePermission('orders:read'), listOnlineOrders);
router.patch('/online-orders/:id/action', requirePermission('orders:write'), handleOnlineOrderAction);

// Financials, Expenses, Cash Register & Reports
router.get('/expenses', requirePermission('expenses:read'), listExpenses);
router.post('/expenses', requirePermission('expenses:write'), createExpense);
router.get('/cash-register/shifts', requirePermission('cash_register:read'), listCashShifts);
router.post('/cash-register/open', requirePermission('cash_register:write'), openCashShift);
router.post('/cash-register/:id/close', requirePermission('cash_register:write'), closeCashShift);
router.get('/dashboard-metrics', requirePermission('reports:read'), getRmsDashboardMetrics);
router.get('/reports', requirePermission('reports:read'), generateRmsReport);

// Hardware Printers & Third-Party Integrations
router.get('/printers', listPrinters);
router.post('/printers', createPrinter);
router.post('/printers/:id/test', testPrinter);

router.get('/integrations', listIntegrations);
router.put('/integrations/:provider', saveIntegration);
router.post('/integrations/:provider/test', testIntegration);
router.post('/integrations/:provider/simulate-order', simulateAggregatorOrder);

// UrbanPiper POS-Partner Management
router.get('/urbanpiper/status', getUrbanPiperStatus);
router.put('/urbanpiper/account', saveUrbanPiperAccount);
router.post('/urbanpiper/rotate-token', rotateUrbanPiperWebhookToken);
router.post('/urbanpiper/register-webhooks', registerUrbanPiperWebhooks);
router.post('/urbanpiper/stores', upsertUrbanPiperStore);
router.post('/urbanpiper/stores/sync', syncUrbanPiperStores);
router.post('/urbanpiper/stores/:refId/toggle', toggleUrbanPiperStore);
router.post('/urbanpiper/menu/push', pushUrbanPiperMenu);
router.post('/urbanpiper/items/toggle', toggleUrbanPiperItems);
router.post('/urbanpiper/orders/:id/status', syncUrbanPiperOrderStatus);

export default router;
