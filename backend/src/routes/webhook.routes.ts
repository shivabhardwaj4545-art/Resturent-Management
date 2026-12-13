import { Router } from 'express';
import { handleRazorpayWebhook } from '../controllers/webhook.controller';
import { handleUpiWebhook } from '../controllers/payment.controller';
import { handleAggregatorWebhook } from '../controllers/aggregatorWebhook.controller';
import { createUrbanPiperWebhookHandler } from '../integrations/providers/urbanpiper/webhooks.controller';
import { URBANPIPER_WEBHOOK_EVENTS } from '../integrations/providers/urbanpiper/types';

const router = Router();

// POST /api/v1/webhooks/razorpay (Platform SaaS Subscriptions & mandates)
router.post('/razorpay', handleRazorpayWebhook);

// POST /api/v1/webhooks/upi/:provider (Customer Food Orders direct UPI webhook)
router.post('/upi/:provider', handleUpiWebhook);
router.post('/upi', handleUpiWebhook);

// POST /api/v1/webhooks/zomato/:restaurantId & /swiggy/:restaurantId & /aggregator/:provider/:restaurantId
router.post('/zomato/:restaurantId', handleAggregatorWebhook);
router.post('/swiggy/:restaurantId', handleAggregatorWebhook);
router.post('/aggregator/:provider/:restaurantId', handleAggregatorWebhook);

// UrbanPiper downstream POS-partner webhooks (one route per event)
for (const eventType of URBANPIPER_WEBHOOK_EVENTS) {
  router.post(`/urbanpiper/${eventType}`, createUrbanPiperWebhookHandler(eventType));
}

export default router;
