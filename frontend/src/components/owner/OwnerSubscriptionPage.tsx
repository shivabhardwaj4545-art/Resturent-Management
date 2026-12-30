'use client';

import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { motion, AnimatePresence } from 'framer-motion';
import {
  CreditCard, CheckCircle2, AlertTriangle, Clock, Sparkles, Save,
  ShieldCheck, ArrowRight, RefreshCw, Menu, Check, Zap,
  Store, Calendar, ShieldAlert, Award, Star, Loader2, HelpCircle, X
} from 'lucide-react';
import { OwnerSidebar } from '@/components/owner/OwnerSidebar';
import { ThemeToggle } from '@/components/ThemeToggle';
import api from '@/services/api';
import { toast } from 'sonner';

type Plan = {
  id: string;
  name: string;
  price: number;
  platformType?: string;
  features: string[] | Record<string, any>;
};

type Subscription = {
  id: string;
  planId: string;
  startsAt: string;
  expiresAt: string;
  isActive: boolean;
  status?: string;
  paymentStatus?: string;
  paymentMethod?: string;
  billingCycle?: string | null;
  amount?: number;
  razorpaySubscriptionId?: string | null;
  razorpayOrderId?: string | null;
  razorpayPaymentId?: string | null;
  transactions?: Array<{
    id: string;
    amount: number;
    currency: string;
    status: string;
    razorpayPaymentId?: string | null;
    paidAt?: string | null;
    createdAt: string;
  }>;
  plan: Plan;
};

function formatPlanFeatures(features: string[] | Record<string, any>, platformType?: string, planName?: string) {
  const isDual = platformType === 'DUAL' || planName?.toLowerCase().includes('dual');
  const isHotel = !isDual && (platformType === 'HOTEL' || planName?.toLowerCase().includes('hotel'));
  const isRestaurant = !isDual && (platformType === 'RESTAURANT' || planName?.toLowerCase().includes('restaurant'));

  if (Array.isArray(features)) {
    return features.map((item) => {
      if (typeof item === 'string') {
        if (isDual) {
          return item
            .replace(/\(Tables\/Rooms\)/gi, '(Tables & Rooms)')
            .replace(/Room QR Codes/gi, 'QR Codes (Tables & Rooms)')
            .replace(/Table QR Codes/gi, 'QR Codes (Tables & Rooms)');
        }
        if (isHotel) {
          return item
            .replace(/\(Tables\/Rooms\)/gi, '(Rooms)')
            .replace(/\(Tables & Rooms\)/gi, '(Rooms)')
            .replace(/Table & Room/gi, 'Room')
            .replace(/Tables and Rooms/gi, 'Rooms');
        }
        if (isRestaurant) {
          return item
            .replace(/\(Tables\/Rooms\)/gi, '(Tables)')
            .replace(/\(Tables & Rooms\)/gi, '(Tables)')
            .replace(/Table & Room/gi, 'Table')
            .replace(/Tables and Rooms/gi, 'Tables');
        }
      }
      return item;
    });
  }

  if (!features || typeof features !== 'object') return [];

  const labels: string[] = [];
  if (features.qrCodes !== undefined) {
    if (features.qrCodes === -1) {
      if (isDual) labels.push('Unlimited QR Code Tags (Tables & Rooms)');
      else if (isHotel) labels.push('Unlimited Room QR Codes');
      else if (isRestaurant) labels.push('Unlimited Table QR Codes');
      else labels.push('Unlimited QR Code Tags');
    } else {
      if (isDual) labels.push(`${features.qrCodes} QR Codes (Tables & Rooms)`);
      else if (isHotel) labels.push(`${features.qrCodes} Room QR Codes`);
      else if (isRestaurant) labels.push(`${features.qrCodes} Table QR Codes`);
      else labels.push(`${features.qrCodes} QR Codes`);
    }
  }
  if (features.maxOrders !== undefined) {
    labels.push(features.maxOrders === -1 ? 'Unlimited Orders / Month' : `${features.maxOrders} Orders / Month`);
  }
  if (features.maxMenuItems !== undefined) {
    labels.push(features.maxMenuItems === -1 ? 'Unlimited Menu Items' : `${features.maxMenuItems} Menu Items`);
  }
  if (features.callWaiterEnabled) labels.push('Dine-In Waiter Call Bell');
  if (features.roomServiceEnabled) labels.push('Hotel Room Service & Amenities');
  if (features.aiEnabled) labels.push('AI Menu Upselling & Suggestions');
  if (features.analyticsEnabled) labels.push('Real-Time Analytics & Reports');
  if (features.customBranding) labels.push('Custom Logo & Theme Branding');
  if (features.prioritySupport) labels.push('24/7 Priority Support & SLA');
  if (features.dedicatedManager) labels.push('Dedicated Account Manager');
  if (features.isCustomizable) labels.push('Fully Customizable Plan & Quotas');

  Object.entries(features).forEach(([k, v]) => {
    if ([
      'qrCodes', 'maxOrders', 'maxMenuItems', 'callWaiterEnabled',
      'roomServiceEnabled', 'aiEnabled', 'analyticsEnabled', 'customBranding',
      'customDomain', 'multiBranch', 'multiBranchEnabled', 'customDomainEnabled',
      'prioritySupport', 'dedicatedManager', 'isCustomizable',
      'trialDays', 'platformType'
    ].includes(k)) {
      return;
    }
    if (v === true) labels.push(k.replace(/([A-Z])/g, ' $1').replace(/^./, (s) => s.toUpperCase()));
    else if (typeof v === 'string' || typeof v === 'number') labels.push(`${k}: ${v}`);
  });

  return labels.length > 0 ? labels : Object.keys(features);
}

function normalizeIndianMobile(phone?: string | null): string {
  const digits = phone?.replace(/\D/g, '') || '';
  return digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
}

export function OwnerSubscriptionPage() {
  const qc = useQueryClient();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [subscribingPlanId, setSubscribingPlanId] = useState<string | null>(null);
  const [isOpeningCheckout, setIsOpeningCheckout] = useState(false);
  const [paymentFailureMessage, setPaymentFailureMessage] = useState<string | null>(null);
  const [billingPhone, setBillingPhone] = useState('');
  const [selectedDuration, setSelectedDuration] = useState<Record<string, number>>({});
  const [selectedPlatformFilter, setSelectedPlatformFilter] = useState<'ALL' | 'FREE' | 'PAID' | 'ENTERPRISE'>('ALL');
  const [showEnterpriseModal, setShowEnterpriseModal] = useState<Plan | null>(null);
  const [recentInitiatedOrder, setRecentInitiatedOrder] = useState<{
    subscriptionId: string;
    pendingSubscriptionRecordId: string;
    planId: string;
    planName: string;
    amount: number;
    durationInDays: number;
  } | null>(null);
  const [enterpriseConfig, setEnterpriseConfig] = useState<{
    platformType: 'RESTAURANT';
    tables: number;
    rooms: number;
    maxOrders: number;
    dedicatedManager: boolean;
  }>({
    platformType: 'RESTAURANT',
    tables: 30,
    rooms: 0,
    maxOrders: 10000,
    dedicatedManager: true,
  });

  // Dynamic Enterprise Pricing Calculation (Restaurant Only)
  const calculateEnterprisePricing = (config: typeof enterpriseConfig) => {
    // Base fee: ₹2,499
    const basePrice = 2499;

    // Extra tables capacity beyond 20 included in base
    const extraTables = Math.max(0, config.tables - 20);
    const tablesCost = extraTables * 25; // ₹25 per extra table / month

    // Orders volume
    let ordersCost = 0;
    if (config.maxOrders === 5000) ordersCost = 299;
    else if (config.maxOrders === 10000) ordersCost = 599;
    else if (config.maxOrders === 25000) ordersCost = 1199;
    else if (config.maxOrders === -1) ordersCost = 1999;

    // Optional enterprise add-ons
    let addonsCost = 0;
    if (config.dedicatedManager) addonsCost += 699;

    const monthlyTotal = basePrice + tablesCost + ordersCost + addonsCost;

    return {
      basePrice,
      tablesCost,
      roomsCost: 0,
      ordersCost,
      addonsCost,
      monthlyTotal,
    };
  };

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['owner-subscription'],
    queryFn: async () => {
      const res = await api.get('/owner/subscription');
      return res.data.data as {
        plans: Plan[];
        razorpayKeyId?: string;
        activeSubscription: Subscription | null;
        pendingSubscription?: Subscription | null;
        subscriptions: Subscription[];
        restaurant: {
          id: string;
          name: string;
          isSuspended: boolean;
          isOpen: boolean;
          platformType?: string;
          maxLogins?: number;
        };
        trialStatus?: {
          hasActiveTrial: boolean;
          hasPendingTrial: boolean;
          hasCompletedTrial: boolean;
          trialPlanId: string | null;
          pendingSubscriptionId: string | null;
        };
      };
    },
  });

  const { data: ownerBillingProfile, isLoading: isLoadingBillingProfile } = useQuery({
    queryKey: ['owner-billing-profile'],
    queryFn: async () => {
      const res = await api.get('/profile');
      return res.data.data.user as { phone?: string | null };
    },
  });

  useEffect(() => {
    if (ownerBillingProfile) setBillingPhone(normalizeIndianMobile(ownerBillingProfile.phone));
  }, [ownerBillingProfile?.phone]);

  const savedBillingPhone = normalizeIndianMobile(ownerBillingProfile?.phone);
  const normalizedBillingPhone = normalizeIndianMobile(billingPhone);
  const isBillingPhoneValid = /^[6-9]\d{9}$/.test(normalizedBillingPhone);
  const isBillingPhoneSaved = normalizedBillingPhone === savedBillingPhone;

  const saveBillingPhoneMutation = useMutation({
    mutationFn: async () => {
      if (!/^[6-9]\d{9}$/.test(normalizedBillingPhone)) {
        throw new Error('Enter a valid 10-digit Indian mobile number.');
      }
      const res = await api.put('/profile', { phone: normalizedBillingPhone });
      return res.data.data.user as { phone?: string | null };
    },
    onSuccess: (user) => {
      const savedPhone = normalizeIndianMobile(user.phone);
      setBillingPhone(savedPhone);
      qc.setQueryData(['owner-billing-profile'], user);
      toast.success('Owner payment contact saved.');
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.error || err.response?.data?.message || err.message || 'Could not save the owner contact number.');
    },
  });

  const verifyPaymentMutation = useMutation({
    mutationFn: async ({
      planId,
      customQuotas,
      razorpaySubscriptionId,
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
    }: {
      planId?: string;
      customQuotas?: any;
      razorpaySubscriptionId?: string;
      razorpayOrderId?: string;
      razorpayPaymentId?: string;
      razorpaySignature?: string;
    }) => {
      const res = await api.post('/owner/subscription/verify-payment', {
        planId,
        customQuotas,
        razorpaySubscriptionId,
        razorpayOrderId,
        razorpayPaymentId,
        razorpaySignature,
      });
      return res.data;
    },
    onSuccess: (res) => {
      toast.success(res.message || 'Subscription Verified & Activated! 🎉', {
        description: 'Your restaurant has been automatically reactivated and is ready for orders.',
        duration: 5000,
      });
      setPaymentFailureMessage(null);
      setRecentInitiatedOrder(null);
      setSubscribingPlanId(null);
      qc.invalidateQueries({ queryKey: ['owner-subscription'] });
      qc.invalidateQueries({ queryKey: ['owner-dashboard'] });
      qc.invalidateQueries({ queryKey: ['owner-restaurant-sidebar'] });
      qc.invalidateQueries({ queryKey: ['owner-restaurant-layout'] });
      qc.invalidateQueries({ queryKey: ['owner-restaurant'] });
      refetch();
      setTimeout(() => {
        window.location.href = '/owner/dashboard';
      }, 1200);
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.error || err.response?.data?.message || 'Payment verification failed. Please check with your payment provider or contact support.');
      setSubscribingPlanId(null);
    },
  });

  // Handle return callbacks from Razorpay redirects or UPI payments
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const searchParams = new URLSearchParams(window.location.search);
    const razorpayPaymentId = searchParams.get('razorpay_payment_id');
    const razorpaySubscriptionId = searchParams.get('razorpay_subscription_id') || searchParams.get('subscription_id');
    const razorpayOrderId = searchParams.get('razorpay_order_id') || searchParams.get('order_id');
    const razorpaySignature = searchParams.get('razorpay_signature');
    const planId = searchParams.get('plan_id');
    const paymentError = searchParams.get('error[description]') ||
      searchParams.get('error[reason]') ||
      searchParams.get('error[code]');

    if (paymentError) {
      toast.error(`Payment failed: ${paymentError}`);
      window.history.replaceState({}, '', window.location.pathname);
      return;
    }

    if (razorpayPaymentId || razorpaySubscriptionId || razorpayOrderId) {
      toast.loading('Verifying Razorpay subscription...', { id: 'verify-redirect' });
      verifyPaymentMutation.mutate(
        {
          planId: planId || undefined,
          razorpaySubscriptionId: razorpaySubscriptionId || undefined,
          razorpayOrderId: razorpayOrderId || undefined,
          razorpayPaymentId: razorpayPaymentId || undefined,
          razorpaySignature: razorpaySignature || undefined,
        },
        {
          onSettled: () => {
            toast.dismiss('verify-redirect');
            window.history.replaceState({}, '', window.location.pathname);
          },
        }
      );
    }
  }, []);

  const buySubscriptionMutation = useMutation({
    mutationFn: async ({
      planId,
      durationInDays,
    }: {
      planId: string;
      durationInDays: number;
    }) => {
      const res = await api.post('/owner/subscription/buy', {
        planId,
        durationInDays,
      });
      return res.data;
    },
    onSuccess: (res) => {
      toast.success(res.message || 'Subscription activated successfully! 🎉', {
        description: 'Your restaurant has been automatically reactivated and is ready for orders.',
        duration: 5000,
      });
      setSubscribingPlanId(null);
      qc.invalidateQueries({ queryKey: ['owner-subscription'] });
      qc.invalidateQueries({ queryKey: ['owner-restaurant-sidebar'] });
      qc.invalidateQueries({ queryKey: ['owner-restaurant-layout'] });
      qc.invalidateQueries({ queryKey: ['owner-restaurant'] });
      refetch();
      setTimeout(() => {
        window.location.href = '/owner/dashboard';
      }, 1200);
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.error || err.response?.data?.message || 'Failed to complete subscription purchase.');
      setSubscribingPlanId(null);
    },
  });

  const cancelSubscriptionMutation = useMutation({
    mutationFn: async (subscriptionId: string) => {
      const res = await api.post(`/saas/subscriptions/${subscriptionId}/cancel`);
      return res.data;
    },
    onSuccess: (res) => {
      toast.success(res.message || 'Automatic renewal cancelled.');
      qc.invalidateQueries({ queryKey: ['owner-subscription'] });
      refetch();
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.error || err.response?.data?.message || 'Could not cancel automatic renewal.');
    },
  });

  const activeSub = data?.activeSubscription;
  const restaurant = data?.restaurant;
  const isSuspended = restaurant?.isSuspended;

  // Calculate days remaining
  const daysRemaining = activeSub
    ? Math.max(0, Math.ceil((new Date(activeSub.expiresAt).getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
    : 0;

  const getPlanPriceForDuration = (basePrice: number, duration: number) => {
    const months = duration === 365 ? 12 : duration / 30;
    return Math.round(basePrice * months);
  };

  const getDurationLabel = (duration: number) => {
    if (duration === 30) return '1 month';
    if (duration === 180) return '6 months';
    if (duration === 365) return '1 year';
    return `${duration} days`;
  };

  const loadRazorpayScript = (): Promise<boolean> => {
    return new Promise((resolve) => {
      if (typeof window === 'undefined') return resolve(false);
      if ((window as any).Razorpay) return resolve(true);
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.body.appendChild(script);
    });
  };

  const ensureSavedBillingPhone = () => {
    if (isLoadingBillingProfile) {
      toast.error('Wait for your billing contact to load, then try again.');
      return false;
    }
    if (!isBillingPhoneValid) {
      toast.error('Enter a valid 10-digit owner mobile number first.');
      return false;
    }
    if (!isBillingPhoneSaved) {
      toast.error('Save the owner mobile number before starting checkout.');
      return false;
    }
    return true;
  };

  const handleBuy = async (plan: Plan, durationInDays = 30) => {
    setPaymentFailureMessage(null);
    const isEnterprise = plan.name.toLowerCase().includes('enterprise');
    const enterprisePricing = isEnterprise ? calculateEnterprisePricing(enterpriseConfig) : null;
    const effectiveMonthlyPrice = enterprisePricing ? enterprisePricing.monthlyTotal : plan.price;
    const cyclePrice = getPlanPriceForDuration(effectiveMonthlyPrice, durationInDays);
    if (cyclePrice > 0 && !ensureSavedBillingPhone()) return;

    setSubscribingPlanId(plan.id);

    try {
      // 1. Create the subscription on the server
      const orderRes = await api.post('/owner/subscription/create-order', {
        planId: plan.id,
        durationInDays,
        customQuotas: isEnterprise ? enterpriseConfig : undefined,
      });

      const orderData = orderRes.data.data;

      // If free plan, activate directly
      if (orderData.isFree) {
        buySubscriptionMutation.mutate({
          planId: plan.id,
          durationInDays: 30,
        });
        return;
      }

      setRecentInitiatedOrder({
        subscriptionId: orderData.subscriptionId,
        pendingSubscriptionRecordId: orderData.pendingSubscriptionId,
        planId: plan.id,
        planName: plan.name,
        amount: cyclePrice,
        durationInDays,
      });

      if (!orderData.keyId) {
        toast.error('Razorpay is not configured. Please contact support; your plan has not been activated.');
        setSubscribingPlanId(null);
        return;
      }

      // 2. Load Razorpay Standard Checkout so the owner's contact details can be prefilled.
      const isLoaded = await loadRazorpayScript();
      if (!isLoaded || !(window as any).Razorpay) {
        toast.error('Razorpay checkout could not be loaded. Please try again; your plan has not been activated.');
        setSubscribingPlanId(null);
        return;
      }

      // 3. Launch Razorpay Checkout Modal
      const callbackUrl = typeof window !== 'undefined'
        ? `${window.location.origin}/owner/subscription?callback=true&plan_id=${plan.id}&subscription_id=${orderData.subscriptionId}`
        : undefined;

      const options = {
        key: orderData.keyId,
        subscription_id: orderData.subscriptionId,
        name: orderData.restaurant?.name || 'EZ-Restaurant',
        description: `${plan.name} — ${getDurationLabel(durationInDays)} auto-renewal`,
        callback_url: callbackUrl,
        redirect: false,
        prefill: {
          name: orderData.user?.name || orderData.restaurant?.name,
          email: orderData.user?.email || '',
          contact: normalizedBillingPhone,
        },
        theme: {
          color: '#f97316',
        },
        handler: async (response: any) => {
          verifyPaymentMutation.mutate({
            planId: plan.id,
            razorpaySubscriptionId: response.razorpay_subscription_id || orderData.subscriptionId,
            razorpayPaymentId: response.razorpay_payment_id,
            razorpaySignature: response.razorpay_signature,
          });
        },
        modal: {
          ondismiss: () => {
            setSubscribingPlanId(null);
            setRecentInitiatedOrder({
              subscriptionId: orderData.subscriptionId,
              pendingSubscriptionRecordId: orderData.pendingSubscriptionId,
              planId: plan.id,
              planName: plan.name,
              amount: cyclePrice,
              durationInDays,
            });
            toast.info('Payment was not completed.', {
              description: 'Your plan remains pending. You can retry the payment from this page.',
              duration: 8000,
            });
          },
        },
      };

      const rzp = new (window as any).Razorpay(options);
      rzp.on('payment.failed', (resp: any) => {
        const message = resp.error?.description || 'Transaction declined';
        setPaymentFailureMessage(message);
        toast.error(`Payment failed: ${message}`);
        setSubscribingPlanId(null);
        refetch();
      });
      rzp.open();
    } catch (err: any) {
      toast.error(err.response?.data?.error || err.response?.data?.message || 'Failed to initiate Razorpay subscription order');
      setSubscribingPlanId(null);
    }
  };

  const handlePayNow = async (
    subscription: Subscription | null | undefined,
    recent?: typeof recentInitiatedOrder
  ) => {
    setPaymentFailureMessage(null);
    const subscriptionId = recent?.subscriptionId || subscription?.razorpaySubscriptionId;
    const pendingSubscriptionRecordId = recent?.pendingSubscriptionRecordId || subscription?.id;
    const planId = recent?.planId || subscription?.planId;

    if (!subscriptionId && subscription?.razorpayOrderId) {
      verifyPaymentMutation.mutate({
        planId,
        razorpayOrderId: subscription.razorpayOrderId,
      });
      return;
    }
    if (!subscriptionId || !pendingSubscriptionRecordId) {
      toast.error('Pending subscription details were not found. Refresh and try again.');
      return;
    }
    if (!ensureSavedBillingPhone()) return;
    if (!window.confirm(
      'To apply your updated owner phone number, the existing unpaid Razorpay checkout will be canceled and replaced with a fresh checkout. Payment history will be kept. Continue?'
    )) return;

    try {
      setIsOpeningCheckout(true);
      const response = await api.post(`/owner/subscription/${pendingSubscriptionRecordId}/refresh-checkout`);
      const paymentDetails = response.data.data;
      if (paymentDetails.authorized) {
        verifyPaymentMutation.mutate({ planId, razorpaySubscriptionId: paymentDetails.subscriptionId || subscriptionId });
        return;
      }
      if (!paymentDetails.keyId || !paymentDetails.subscriptionId) {
        throw new Error('Razorpay checkout details were incomplete. Please refresh and try again.');
      }
      const isLoaded = await loadRazorpayScript();
      if (!isLoaded || !(window as any).Razorpay) {
        throw new Error('Razorpay checkout could not be loaded. Please try again.');
      }

      const durationInDays = recent?.durationInDays ||
        (subscription?.billingCycle === 'YEARLY' ? 365 : subscription?.billingCycle === 'HALF_YEARLY' ? 180 : 30);
      const checkout = new (window as any).Razorpay({
        key: paymentDetails.keyId,
        subscription_id: paymentDetails.subscriptionId,
        name: data?.restaurant?.name || 'EZ-Restaurant',
        description: `${recent?.planName || subscription?.plan.name || 'Restaurant'} — ${getDurationLabel(durationInDays)} auto-renewal`,
        prefill: {
          ...paymentDetails.customer,
          contact: normalizedBillingPhone,
        },
        theme: { color: '#f97316' },
        handler: (response: any) => {
          verifyPaymentMutation.mutate({
            planId,
            razorpaySubscriptionId: response.razorpay_subscription_id || paymentDetails.subscriptionId,
            razorpayPaymentId: response.razorpay_payment_id,
            razorpaySignature: response.razorpay_signature,
          });
        },
        modal: {
          ondismiss: () => toast.info('Payment was not completed. Your plan remains pending; you can retry it.'),
        },
      });
      checkout.on('payment.failed', (resp: any) => {
        const message = resp.error?.description || 'Transaction declined';
        setPaymentFailureMessage(message);
        toast.error(`Payment failed: ${message}`);
        refetch();
      });
      checkout.open();
    } catch (err: any) {
      toast.error(err.response?.data?.error || err.response?.data?.message || err.message || 'Could not open Razorpay. Please try again.');
    } finally {
      setIsOpeningCheckout(false);
    }
  };

  const paymentFailed = data?.pendingSubscription?.paymentStatus === 'FAILED' || Boolean(paymentFailureMessage);

  return (
    <div className="flex h-screen bg-background overflow-hidden">
      <OwnerSidebar mobileOpen={sidebarOpen} onMobileClose={() => setSidebarOpen(false)} />

      <main className="flex-1 flex flex-col overflow-hidden">
        {/* Top Header */}
        <header className="flex items-center justify-between px-4 sm:px-6 py-3.5 border-b border-border bg-background/95 backdrop-blur-sm gap-2">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-2 rounded-xl text-muted-foreground hover:bg-muted"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div>
              <h1 className="text-base sm:text-xl font-bold font-display flex items-center gap-2">
                <CreditCard className="w-5 h-5 text-primary" />
                Subscription Plans & Billing
              </h1>
              <p className="text-xs text-muted-foreground hidden sm:block">
                Choose a plan to power your restaurant, unlock management tools, and keep ordering active.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => refetch()}
              className="p-2 rounded-xl text-muted-foreground hover:bg-muted transition-colors"
              title="Refresh"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            <ThemeToggle size="sm" />
          </div>
        </header>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8 space-y-6 max-w-6xl w-full mx-auto">
          {/* Suspended Alert Banner */}
          {isSuspended && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              className="p-4 sm:p-5 rounded-2xl bg-red-500/10 border border-red-500/20 text-red-700 dark:text-red-400 flex items-start gap-3 shadow-md"
            >
              <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
              <div className="flex-1 text-xs sm:text-sm">
                <p className="font-extrabold text-sm sm:text-base">Restaurant Suspended due to Inactive / Expired Subscription</p>
                <p className="mt-1 leading-relaxed opacity-90">
                  Your restaurant is currently suspended and customers cannot place orders. Please select and subscribe to any of the plans below to instantly reactivate your restaurant and reopen your digital ordering portal.
                </p>
              </div>
            </motion.div>
          )}

          {/* Pending Payment Alert Banner */}
          {(data?.pendingSubscription || recentInitiatedOrder) && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              className="p-4 sm:p-5 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-sm"
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-amber-500/20 text-amber-500 flex items-center justify-center font-bold shrink-0">
                  {paymentFailed ? <AlertTriangle className="w-5 h-5" /> : <Clock className="w-5 h-5 animate-pulse" />}
                </div>
                <div>
                  <h4 className="text-sm font-bold text-foreground flex items-center gap-2">
                    {paymentFailed
                      ? 'Payment Failed'
                      : recentInitiatedOrder
                        ? 'Payment Not Completed'
                        : 'Pending Subscription Payment'}
                    <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-600 border border-amber-500/30">
                      {paymentFailed
                        ? 'Retry Required'
                        : recentInitiatedOrder
                          ? 'Retry Available'
                          : 'Awaiting Confirmation'}
                    </span>
                  </h4>
                  <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                    {paymentFailed
                      ? `The last payment attempt failed${data?.pendingSubscription?.plan?.name ? ` for ${data.pendingSubscription.plan.name}` : ''}${paymentFailureMessage ? `: ${paymentFailureMessage}` : '.'} Retry it securely with Razorpay.`
                      : recentInitiatedOrder
                      ? `Checkout for ${recentInitiatedOrder.planName} was closed before completion. Your plan remains pending; retry ₹${recentInitiatedOrder.amount.toLocaleString('en-IN')} every ${getDurationLabel(recentInitiatedOrder.durationInDays)} when ready.`
                      : `Razorpay subscription for ${data?.pendingSubscription?.plan?.name || 'your plan'} is awaiting authorization.`}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => handlePayNow(data?.pendingSubscription, recentInitiatedOrder)}
                  disabled={isOpeningCheckout || verifyPaymentMutation.isPending}
                  className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-semibold text-xs flex items-center gap-1.5 transition-all shadow-md active:scale-95 disabled:opacity-50"
                >
                  {isOpeningCheckout || verifyPaymentMutation.isPending ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Opening Razorpay...
                    </>
                  ) : (
                    <>
                      <CreditCard className="w-3.5 h-3.5" />
                      Pay Now
                    </>
                  )}
                </button>
                {recentInitiatedOrder && (
                  <button
                    onClick={() => setRecentInitiatedOrder(null)}
                    className="p-2 text-muted-foreground hover:text-foreground rounded-lg transition-colors"
                    title="Dismiss"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </motion.div>
          )}

          {/* Active Subscription Status Banner */}
          {activeSub ? (
            <div className="p-5 sm:p-6 rounded-3xl bg-card border border-border shadow-sm relative overflow-hidden">
              <div className="absolute top-0 right-0 w-36 h-36 bg-primary/5 rounded-bl-full pointer-events-none" />
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-primary text-primary-foreground flex items-center justify-center shadow-lg shadow-primary/25 shrink-0">
                    <Award className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Current Tier</span>
                      <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full border ${activeSub.status === 'CANCELLED'
                        ? 'bg-amber-500/10 text-amber-600 border-amber-500/20'
                        : 'bg-green-500/10 text-green-600 border-green-500/20'
                        }`}>
                        {activeSub.status === 'CANCELLED' ? 'Cancels at period end' : '🟢 Active'}
                      </span>
                    </div>
                    <h2 className="text-xl sm:text-2xl font-black font-display text-foreground mt-0.5">
                      {activeSub.plan.name} Tier
                    </h2>
                    <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                      {restaurant?.platformType === 'DUAL' ? (
                        <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-500 border border-amber-500/30">
                          🌟 Dual Plan Active (Restaurant + Hotel)
                        </span>
                      ) : restaurant?.platformType === 'HOTEL' ? (
                        <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-blue-500/10 text-blue-500 border border-blue-500/30">
                          🏨 Hotel Mode Active
                        </span>
                      ) : (
                        <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-500 border border-emerald-500/30">
                          🍽️ Restaurant Mode Active
                        </span>
                      )}
                      <span className="text-[11px] text-muted-foreground font-medium">
                        • Max {restaurant?.maxLogins ?? 1} concurrent device login(s)
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-4 text-xs sm:text-sm">
                  <div className="p-3 rounded-2xl bg-muted/30 border border-border">
                    <span className="text-muted-foreground block text-[11px] font-semibold">Remaining Validity</span>
                    <span className="font-extrabold text-primary text-base">
                      {daysRemaining} {daysRemaining === 1 ? 'day' : 'days'}
                    </span>
                  </div>
                  <div className="p-3 rounded-2xl bg-muted/30 border border-border">
                    <span className="text-muted-foreground block text-[11px] font-semibold">Renewal Expiration</span>
                    <span className="font-bold text-foreground">
                      {new Date(activeSub.expiresAt).toLocaleDateString()}
                    </span>
                  </div>
                </div>
              </div>
              {activeSub.razorpaySubscriptionId && activeSub.status !== 'CANCELLED' && (
                <div className="mt-4 flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm('Cancel automatic renewal? Your plan stays active until the current billing period ends.')) {
                        cancelSubscriptionMutation.mutate(activeSub.id);
                      }
                    }}
                    disabled={cancelSubscriptionMutation.isPending}
                    className="px-3 py-2 rounded-xl border border-border text-xs font-semibold text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-50"
                  >
                    {cancelSubscriptionMutation.isPending ? 'Cancelling...' : 'Cancel automatic renewal'}
                  </button>
                </div>
              )}
              {activeSub.razorpaySubscriptionId && activeSub.status === 'CANCELLED' && (
                <p className="mt-3 text-right text-xs font-medium text-amber-600">
                  Automatic renewal is cancelled. Your access remains active until the current billing period ends.
                </p>
              )}
            </div>
          ) : !isSuspended && (
            <div className="p-4 sm:p-5 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-400 flex items-center justify-between gap-3 text-xs sm:text-sm">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="w-5 h-5 shrink-0" />
                <span>You are currently on a <strong>Free Starter Trial</strong>. Upgrade to a paid plan below to unlock full restaurant capabilities!</span>
              </div>
              {restaurant && (
                <span className="text-xs font-bold text-muted-foreground hidden sm:block">
                  Max logins: {restaurant.maxLogins ?? 1} device
                </span>
              )}
            </div>
          )}

          <div className="p-4 sm:p-5 rounded-2xl bg-card border border-border shadow-sm flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-foreground">Owner payment contact</h3>
              <p className="max-w-xl text-xs text-muted-foreground">
                Enter the restaurant owner’s mobile number. This saved owner-profile number is used to prefill Razorpay; no platform or restaurant fallback number is sent.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
              <label className="space-y-1">
                <span className="block text-[11px] font-semibold text-muted-foreground">Owner mobile number</span>
                <span className="flex items-center rounded-xl border border-border bg-muted/30 focus-within:ring-2 focus-within:ring-primary/30">
                  <span className="px-3 text-sm text-muted-foreground">+91</span>
                  <input
                    type="tel"
                    inputMode="numeric"
                    autoComplete="tel-national"
                    maxLength={10}
                    value={billingPhone}
                    onChange={(event) => setBillingPhone(event.target.value.replace(/\D/g, '').slice(0, 10))}
                    placeholder="10-digit mobile"
                    className="w-full sm:w-44 rounded-r-xl bg-transparent py-2.5 pr-3 text-sm text-foreground outline-none"
                  />
                </span>
              </label>
              <button
                type="button"
                onClick={() => saveBillingPhoneMutation.mutate()}
                disabled={!isBillingPhoneValid || saveBillingPhoneMutation.isPending || isBillingPhoneSaved}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-xs font-bold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50"
              >
                {saveBillingPhoneMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                {isBillingPhoneSaved && isBillingPhoneValid ? 'Saved' : 'Save number'}
              </button>
            </div>
          </div>

          {/* Pending Free Trial Request Alert Banner */}
          {data?.trialStatus?.hasPendingTrial && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              className="p-4 sm:p-5 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-800 dark:text-amber-300 flex items-start gap-3 shadow-sm"
            >
              <Clock className="w-5 h-5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
              <div className="flex-1 text-xs sm:text-sm">
                <p className="font-extrabold text-sm sm:text-base">⏳ Free Trial Request Pending Admin Approval</p>
                <p className="mt-1 leading-relaxed opacity-90">
                  Your 30-day Free Trial request has been submitted to the platform administrator. Once approved, your restaurant ordering system will be instantly activated for 30 days!
                </p>
              </div>
            </motion.div>
          )}

          {/* Pricing Tiers Section */}
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
              <div>
                <h2 className="font-display font-extrabold text-lg sm:text-xl text-foreground">
                  Available Subscription Plans
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Select your preferred restaurant package to power dine-in ordering, waiter calls, and restaurant management tools.
                </p>
              </div>

              {/* Platform category selector tabs */}
              <div className="flex items-center gap-1.5 flex-wrap">
                {(() => {
                  const freePlansCount = data?.plans?.filter((p) => p.price === 0 && p.platformType === 'RESTAURANT' && !p.name.toLowerCase().includes('hotel') && !p.name.toLowerCase().includes('dual')).length || 0;
                  const tabs = [
                    { id: 'ALL', label: 'All Plans' },
                    ...(freePlansCount > 0 ? [{ id: 'FREE', label: `🎁 Free Trial` }] : []),
                    { id: 'PAID', label: '💼 Paid Plans' },
                    { id: 'ENTERPRISE', label: '🏢 Enterprise' },
                  ];
                  return tabs.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setSelectedPlatformFilter(cat.id as any)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${selectedPlatformFilter === cat.id
                          ? 'bg-primary text-primary-foreground shadow-sm'
                          : 'bg-card border border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
                        }`}
                    >
                      {cat.label}
                    </button>
                  ));
                })()}
              </div>
            </div>

            {isLoading ? (
              <div className="grid md:grid-cols-3 gap-5">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-96 rounded-3xl bg-card border border-border animate-pulse p-6" />
                ))}
              </div>
            ) : (
              <div className="grid md:grid-cols-3 gap-6 items-stretch">
                {data?.plans
                  ?.filter((plan) => {
                    // Strictly exclude hotel and dual plans (pure restaurant only)
                    if (plan.platformType !== 'RESTAURANT' || plan.name.toLowerCase().includes('hotel') || plan.name.toLowerCase().includes('dual')) return false;
                    const isFree = plan.price === 0;
                    const isEnt = plan.name.toLowerCase().includes('enterprise');
                    if (selectedPlatformFilter === 'FREE') return isFree;
                    if (selectedPlatformFilter === 'PAID') return !isFree && !isEnt;
                    if (selectedPlatformFilter === 'ENTERPRISE') return isEnt;
                    return true;
                  })
                  ?.map((plan) => {
                    const isCurrentPlan = activeSub?.planId === plan.id && activeSub.isActive;
                    const isFree = plan.price === 0;
                    const isEnterprise = plan.name.toLowerCase().includes('enterprise');
                    const isHighlighted = isEnterprise || plan.name.toLowerCase().includes('pro');

                    // Normalize features list using formatPlanFeatures
                    const features = formatPlanFeatures(plan.features, plan.platformType, plan.name);
                    const duration = isFree ? 30 : selectedDuration[plan.id] || 30;

                    return (
                      <motion.div
                        key={plan.id}
                        initial={{ opacity: 0, y: 15 }}
                        animate={{ opacity: 1, y: 0 }}
                        className={`rounded-3xl p-6 sm:p-7 flex flex-col justify-between transition-all relative overflow-hidden border shadow-sm ${isEnterprise
                            ? 'bg-card border-indigo-500/50 ring-2 ring-indigo-500/20 shadow-lg shadow-indigo-500/10'
                            : isHighlighted
                              ? 'bg-card border-primary ring-2 ring-primary/20 shadow-lg shadow-primary/5'
                              : 'bg-card border-border hover:border-primary/40'
                          }`}
                      >
                        {isEnterprise ? (
                          <div className="absolute top-4 right-4 px-2.5 py-0.5 rounded-full bg-indigo-600 text-white text-[10px] font-extrabold uppercase tracking-wider shadow-sm flex items-center gap-1">
                            <Sparkles className="w-2.5 h-2.5" />
                            Customizable
                          </div>
                        ) : isFree && isCurrentPlan ? (
                          <div className="absolute top-4 right-4 px-2.5 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-extrabold uppercase tracking-wider shadow-sm flex items-center gap-1">
                            <CheckCircle2 className="w-2.5 h-2.5" />
                            Active Free Trial
                          </div>
                        ) : isHighlighted ? (
                          <div className="absolute top-4 right-4 px-2.5 py-0.5 rounded-full bg-primary text-primary-foreground text-[10px] font-extrabold uppercase tracking-wider shadow-sm">
                            RECOMMENDED
                          </div>
                        ) : null}

                        <div>
                          <div className="mb-4">
                            {isEnterprise ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-extrabold px-2.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-500 border border-indigo-500/30 mb-2">
                                🏢 Restaurant Enterprise Tier
                              </span>
                            ) : isFree ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-extrabold px-2.5 py-0.5 rounded-full bg-purple-500/15 text-purple-600 dark:text-purple-400 border border-purple-500/30 mb-2">
                                🎁 1 Month Free Trial
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[10px] font-extrabold px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-500 border border-emerald-500/30 mb-2">
                                🍽️ Restaurant Pro
                              </span>
                            )}
                            <h3 className="font-display font-extrabold text-xl text-foreground">{plan.name}</h3>
                            <p className="text-xs text-muted-foreground mt-1">
                              {isEnterprise
                                ? `Custom configured for ${enterpriseConfig.tables} tables with high-volume order processing.`
                                : plan.price === 0
                                  ? '1 month full-feature free trial to get your restaurant up and running.'
                                  : 'Designed to accelerate growing restaurants & cafes'}
                            </p>
                          </div>

                          {/* Price */}
                          {(() => {
                            const enterprisePricing = isEnterprise ? calculateEnterprisePricing(enterpriseConfig) : null;
                            const effectiveMonthlyPrice = enterprisePricing ? enterprisePricing.monthlyTotal : plan.price;
                            const cyclePrice = getPlanPriceForDuration(effectiveMonthlyPrice, duration);
                            return (
                              <div className="my-5 pb-5 border-b border-border">
                                <div className="flex items-baseline gap-1.5 flex-wrap">
                                  <span className="text-3xl sm:text-4xl font-black font-display text-foreground transition-all">
                                    ₹{cyclePrice.toLocaleString('en-IN')}
                                  </span>
                                  <span className="text-xs text-muted-foreground font-semibold">
                                    / {getDurationLabel(duration)}
                                  </span>
                                </div>
                                {isEnterprise && (
                                  <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                                    <span className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400">
                                      Base ₹{enterprisePricing?.basePrice.toLocaleString('en-IN')} + customized quotas
                                    </span>
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-500 font-bold">
                                      ₹{effectiveMonthlyPrice.toLocaleString('en-IN')}/mo
                                    </span>
                                  </div>
                                )}
                                {!isFree && (
                                  <p className="mt-1.5 text-[11px] text-muted-foreground">
                                    Auto-renews every {getDurationLabel(duration)} until cancelled.
                                  </p>
                                )}
                              </div>
                            );
                          })()}

                          {/* Billing period */}
                          <div className="mb-5">
                            <label className="text-[11px] font-bold text-muted-foreground block mb-2 uppercase tracking-wider">
                              {isFree ? 'Trial Period' : 'Billing Period'}
                            </label>
                            {isFree ? (
                              <div className="py-2.5 px-3 rounded-xl bg-purple-500/10 border border-purple-500/25 flex items-center justify-between text-xs font-bold text-purple-600 dark:text-purple-400">
                                <span>1 Month (30 Days)</span>
                                <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-purple-500/20 text-purple-700 dark:text-purple-300 font-extrabold">
                                  30 Days Free
                                </span>
                              </div>
                            ) : (
                              <div className="grid grid-cols-3 gap-1.5">
                                {[
                                  { days: 30, label: '1 Month' },
                                  { days: 180, label: '6 Months' },
                                  { days: 365, label: '1 Year' },
                                ].map(({ days, label }) => (
                                  <button
                                    key={days}
                                    type="button"
                                    onClick={() => setSelectedDuration({ ...selectedDuration, [plan.id]: days })}
                                    className={`py-2.5 px-1 rounded-xl text-[11px] font-bold transition-all border ${duration === days
                                      ? 'bg-primary text-primary-foreground border-primary shadow-sm'
                                      : 'bg-muted/40 border-border text-muted-foreground hover:bg-muted'
                                      }`}
                                  >
                                    {label}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>

                          {/* Feature List */}
                          <div className="space-y-3 mb-6">
                            <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">What's Included:</p>
                            {(() => {
                              if (isEnterprise) {
                                const entList: string[] = [];
                                entList.push(`${enterpriseConfig.tables} Dine-In Tables with Smart QR Tags`);
                                entList.push('Dine-In Waiter Call Bell Service');
                                entList.push(enterpriseConfig.maxOrders === -1 ? 'Unlimited Monthly Orders' : `${enterpriseConfig.maxOrders.toLocaleString()} Orders / Month`);
                                entList.push('Unlimited Menu Items & Categories');
                                entList.push('AI Upselling & Smart Suggestions');
                                entList.push('Real-Time Analytics & Reporting');
                                if (enterpriseConfig.dedicatedManager) entList.push('Dedicated 24/7 Account Manager & SLA');
                                return entList.map((feature, idx) => (
                                  <div key={idx} className="flex items-start gap-2.5 text-xs text-muted-foreground leading-relaxed">
                                    <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                                    <span className="text-foreground">{feature}</span>
                                  </div>
                                ));
                              }

                              return features.map((feature, idx) => (
                                <div key={idx} className="flex items-start gap-2.5 text-xs text-muted-foreground leading-relaxed">
                                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                                  <span className="text-foreground">{String(feature)}</span>
                                </div>
                              ));
                            })()}
                          </div>
                        </div>

                        {/* CTA Action Button */}
                        <div className="pt-4 border-t border-border space-y-2">
                          {isEnterprise && (
                            <button
                              type="button"
                              onClick={() => setShowEnterpriseModal(plan)}
                              className="w-full py-2.5 px-4 rounded-xl font-bold text-xs bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 border border-indigo-500/30 flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                            >
                              <Sparkles className="w-3.5 h-3.5" />
                              <span>Customize Plan Quotas &amp; Tables</span>
                            </button>
                          )}

                          {(() => {
                            const enterprisePricing = isEnterprise ? calculateEnterprisePricing(enterpriseConfig) : null;
                            const effectiveMonthlyPrice = enterprisePricing ? enterprisePricing.monthlyTotal : plan.price;
                            const cyclePrice = getPlanPriceForDuration(effectiveMonthlyPrice, duration);
                            const isActiveThisTrial = isFree && isCurrentPlan;
                            const pendingSubscription = data?.pendingSubscription;
                            const hasActiveRecurring = Boolean(
                              activeSub?.razorpaySubscriptionId && new Date(activeSub.expiresAt) > new Date()
                            );
                            const hasPendingSubscription = Boolean(
                              pendingSubscription?.razorpaySubscriptionId || recentInitiatedOrder?.subscriptionId
                            );
                            const pendingPlanId = recentInitiatedOrder?.planId || pendingSubscription?.planId;
                            const isPayNowPlan = hasPendingSubscription && pendingPlanId === plan.id;
                            const isBillingBlocked = hasActiveRecurring || (hasPendingSubscription && !isPayNowPlan);

                            if (isFree) {
                              if (isActiveThisTrial) {
                                return (
                                  <button
                                    disabled
                                    className="w-full py-3 px-4 rounded-2xl font-bold text-xs sm:text-sm flex items-center justify-center gap-2 bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 cursor-not-allowed shadow-sm"
                                  >
                                    <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                                    <span>🟢 Free Trial Active · 30 Days</span>
                                  </button>
                                );
                              }

                              return (
                                <button
                                  onClick={() => handleBuy(plan, duration)}
                                  disabled={buySubscriptionMutation.isPending || !!data?.trialStatus?.hasActiveTrial}
                                  className="w-full py-3 px-4 rounded-2xl font-bold text-xs sm:text-sm flex items-center justify-center gap-2 bg-gradient-to-r from-purple-600 to-indigo-600 hover:opacity-95 text-white shadow-md shadow-purple-600/20 cursor-pointer transition-all active:scale-98"
                                >
                                  {subscribingPlanId === plan.id ? (
                                    <>
                                      <Loader2 className="w-4 h-4 animate-spin" />
                                      <span>Activating 1 Month Free Trial...</span>
                                    </>
                                  ) : (
                                    <>
                                      <Zap className="w-4 h-4" />
                                      <span>Claim 1 Month Free Trial (30 Days)</span>
                                    </>
                                  )}
                                </button>
                              );
                            }

                            return (
                              <button
                                onClick={() => isPayNowPlan
                                  ? handlePayNow(pendingSubscription, recentInitiatedOrder)
                                  : handleBuy(plan, duration)}
                                disabled={buySubscriptionMutation.isPending || verifyPaymentMutation.isPending || isBillingBlocked || (isPayNowPlan && isOpeningCheckout)}
                                className={`w-full py-3 px-4 rounded-2xl font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-all shadow-md cursor-pointer active:scale-98 ${isCurrentPlan
                                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                                    : isEnterprise
                                      ? 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-indigo-600/25'
                                      : isHighlighted
                                        ? 'bg-primary hover:bg-primary/95 text-primary-foreground shadow-primary/20'
                                        : 'bg-foreground text-background hover:opacity-90'
                                  }`}
                              >
                                {isBillingBlocked ? (
                                  <span>
                                    {hasActiveRecurring
                                      ? activeSub?.status === 'CANCELLED'
                                        ? 'Automatic renewal cancelled'
                                        : 'Auto-renewing subscription already active'
                                      : 'Pay pending plan above'}
                                  </span>
                                ) : isPayNowPlan ? (
                                  <>
                                    <CreditCard className="w-4 h-4" />
                                    <span>Pay Now</span>
                                  </>
                                ) : subscribingPlanId === plan.id ? (
                                  <>
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                    <span>Opening Checkout...</span>
                                  </>
                                ) : isCurrentPlan ? (
                                  <>
                                    <RefreshCw className="w-4 h-4" />
                                    <span>Renew every {getDurationLabel(duration)} · ₹{cyclePrice.toLocaleString('en-IN')}</span>
                                  </>
                                ) : (
                                  <>
                                    <Zap className="w-4 h-4" />
                                    <span>Subscribe · ₹{cyclePrice.toLocaleString('en-IN')} / {getDurationLabel(duration)}</span>
                                  </>
                                )}
                              </button>
                            );
                          })()}
                        </div>
                      </motion.div>
                    );
                  })}
              </div>
            )}
          </div>

          {/* Past Subscription History Table */}
          {data?.subscriptions && (
            <div className="p-5 sm:p-6 rounded-3xl bg-card border border-border shadow-sm space-y-4">
              <h3 className="font-display font-bold text-base flex items-center gap-2">
                <Calendar className="w-4 h-4 text-primary" /> Subscription & Renewal History
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border text-muted-foreground text-left">
                      <th className="pb-3 font-semibold">Tier Plan</th>
                      <th className="pb-3 font-semibold">Amount</th>
                      <th className="pb-3 font-semibold">Start Date</th>
                      <th className="pb-3 font-semibold">Expiration Date</th>
                      <th className="pb-3 font-semibold">Payment Activity</th>
                      <th className="pb-3 font-semibold text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data.subscriptions.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-muted-foreground">
                          No subscription or payment history recorded yet.
                        </td>
                      </tr>
                    )}
                    {data.subscriptions.map((sub) => {
                      const cycleLabel = sub.billingCycle === 'YEARLY'
                        ? 'Yearly'
                        : sub.billingCycle === 'HALF_YEARLY'
                          ? 'Every 6 months'
                          : 'Monthly';
                      const isExpired = sub.status === 'EXPIRED' ||
                        (!sub.isActive && new Date(sub.expiresAt).getTime() <= Date.now());
                      const statusLabel = sub.paymentStatus === 'FAILED'
                        ? 'Payment Failed'
                        : sub.status === 'HALTED'
                          ? 'Payment Halted'
                          : sub.paymentStatus === 'PENDING'
                            ? 'Payment Pending'
                            : sub.paymentStatus === 'TRIAL_PENDING'
                              ? 'Awaiting Approval'
                              : sub.status === 'CANCELLED'
                                ? 'Cancelled'
                                : isExpired
                                  ? 'Expired'
                                  : sub.isActive
                                    ? 'Active'
                                    : 'Inactive';
                      const statusClass = sub.paymentStatus === 'FAILED' || sub.status === 'HALTED'
                        ? 'bg-red-500/10 text-red-600 border border-red-500/20'
                        : sub.paymentStatus === 'PENDING' || sub.paymentStatus === 'TRIAL_PENDING'
                          ? 'bg-amber-500/10 text-amber-600 border border-amber-500/20'
                          : sub.isActive && !isExpired
                            ? 'bg-green-500/10 text-green-600 border border-green-500/20'
                            : 'bg-muted text-muted-foreground border border-border';
                      return (
                        <tr key={sub.id} className="hover:bg-muted/20">
                          <td className="py-3 font-bold text-foreground">
                            {sub.plan.name}
                            <span className="text-[10px] text-muted-foreground font-normal ml-1.5">({cycleLabel})</span>
                          </td>
                          <td className="py-3 font-semibold text-foreground">
                            ₹{(sub.amount ?? 0).toLocaleString('en-IN')}
                          </td>
                          <td className="py-3 text-muted-foreground">{new Date(sub.startsAt).toLocaleDateString()}</td>
                          <td className="py-3 text-muted-foreground">{new Date(sub.expiresAt).toLocaleDateString()}</td>
                          <td className="py-3">
                            {sub.transactions?.length ? (
                              <div className="max-h-24 min-w-[180px] space-y-1 overflow-y-auto">
                                {sub.transactions.map((transaction) => (
                                  <div key={transaction.id} className="rounded-lg border border-border/70 px-2 py-1">
                                    <div className="flex items-center justify-between gap-2">
                                      <span className={`text-[10px] font-bold ${
                                        transaction.status === 'SUCCESS'
                                          ? 'text-green-600'
                                          : transaction.status === 'FAILED'
                                            ? 'text-red-600'
                                            : 'text-amber-600'
                                      }`}>
                                        {transaction.status}
                                      </span>
                                      <span className="font-semibold text-foreground">
                                        {transaction.currency === 'INR' ? '₹' : `${transaction.currency} `}
                                        {transaction.amount.toLocaleString('en-IN')}
                                      </span>
                                    </div>
                                    <div className="text-[10px] text-muted-foreground">
                                      {new Date(transaction.paidAt || transaction.createdAt).toLocaleString()}
                                    </div>
                                    {transaction.razorpayPaymentId && (
                                      <div className="max-w-[200px] truncate font-mono text-[10px] text-muted-foreground" title={transaction.razorpayPaymentId}>
                                        {transaction.razorpayPaymentId}
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <div className="text-[10px] text-muted-foreground">
                                <span className="font-semibold text-foreground">{sub.paymentStatus || 'UNKNOWN'}</span>
                                {' · '}₹{(sub.amount ?? 0).toLocaleString('en-IN')}
                                {sub.razorpayPaymentId && (
                                  <div className="max-w-[200px] truncate font-mono" title={sub.razorpayPaymentId}>
                                    {sub.razorpayPaymentId}
                                  </div>
                                )}
                                {sub.paymentStatus === 'PENDING' && <div>No payment attempt recorded yet</div>}
                              </div>
                            )}
                          </td>
                          <td className="py-3 text-right">
                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${statusClass}`}>
                              {statusLabel}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </main>

      {/* Enterprise Customizer Modal */}
      <AnimatePresence>
        {showEnterpriseModal && (() => {
          const enterprisePricing = calculateEnterprisePricing(enterpriseConfig);
          const duration = selectedDuration[showEnterpriseModal.id] || 30;
          const cyclePrice = getPlanPriceForDuration(enterprisePricing.monthlyTotal, duration);

          return (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/70 backdrop-blur-xs overflow-y-auto">
              <motion.div
                initial={{ opacity: 0, scale: 0.95, y: 15 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 15 }}
                className="bg-card border border-border rounded-3xl p-5 sm:p-7 max-w-xl w-full shadow-2xl space-y-5 my-6 max-h-[90vh] overflow-y-auto"
              >
                {/* Header */}
                <div className="flex items-start justify-between border-b border-border pb-4">
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <span className="text-[10px] font-extrabold px-2.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 border border-indigo-500/30 flex items-center gap-1">
                        <Sparkles className="w-3 h-3" /> Enterprise Level Customizer
                      </span>
                    </div>
                    <h3 className="font-display font-extrabold text-xl text-foreground">
                      Customize Your Plan & Capacity
                    </h3>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Pricing automatically recalculates based on your platform type and selected capacity.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowEnterpriseModal(null)}
                    className="p-1.5 rounded-xl hover:bg-muted text-muted-foreground transition-colors cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                {/* 1. Platform Type Selector */}
                <div>
                  <label className="text-xs font-bold text-foreground block mb-2">
                    1. Venue Type
                  </label>
                  <div className="p-3.5 rounded-2xl bg-indigo-500/10 border border-indigo-500/30 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <span className="text-2xl">🍽️</span>
                      <div>
                        <div className="text-xs font-black text-foreground">Restaurant Plan</div>
                        <div className="text-[10px] text-muted-foreground">Smart QR Dine-In Tables &amp; Waiter Calling</div>
                      </div>
                    </div>
                    <span className="text-xs font-bold text-indigo-600 dark:text-indigo-400">
                      Base ₹2,499/mo
                    </span>
                  </div>
                </div>

                {/* 2. Tables Capacity Slider */}
                <div className="space-y-4 p-4 rounded-2xl bg-muted/20 border border-border">
                  <div className="text-xs font-bold text-foreground flex items-center justify-between">
                    <span>2. Configure Table Capacity</span>
                    <span className="text-[10px] font-semibold text-muted-foreground">
                      Dine-in Tables
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex justify-between items-center text-xs font-bold">
                      <span className="text-foreground flex items-center gap-1.5">
                        <span>🍽️</span> Dine-In Tables Capacity
                      </span>
                      <span className="px-2 py-0.5 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-black">
                        {enterpriseConfig.tables} Tables
                        {enterpriseConfig.tables > 20 && (
                          <span className="font-normal text-[10px] ml-1">
                            (+₹{(Math.max(0, enterpriseConfig.tables - 20) * 25).toLocaleString('en-IN')})
                          </span>
                        )}
                      </span>
                    </div>
                    <input
                      type="range"
                      min="10"
                      max="250"
                      step="5"
                      value={enterpriseConfig.tables}
                      onChange={(e) => setEnterpriseConfig({ ...enterpriseConfig, tables: parseInt(e.target.value, 10) })}
                      className="w-full accent-primary cursor-pointer"
                    />
                    <div className="flex justify-between text-[10px] text-muted-foreground">
                      <span>Min: 10 tables</span>
                      <span>20 tables included in base (₹25/extra table)</span>
                      <span>Max: 250+</span>
                    </div>
                  </div>
                </div>

                {/* 3. Monthly Orders Volume */}
                <div>
                  <label className="text-xs font-bold text-foreground block mb-2">
                    3. Monthly Orders Volume
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 text-xs">
                    {[
                      { val: 2500, label: '2,500 Orders', cost: 'Included' },
                      { val: 5000, label: '5,000 Orders', cost: '+₹299/mo' },
                      { val: 10000, label: '10,000 Orders', cost: '+₹599/mo' },
                      { val: 25000, label: '25,000 Orders', cost: '+₹1,199/mo' },
                      { val: -1, label: 'Unlimited Orders', cost: '+₹1,999/mo' },
                    ].map((item) => (
                      <button
                        key={item.val}
                        type="button"
                        onClick={() => setEnterpriseConfig({ ...enterpriseConfig, maxOrders: item.val })}
                        className={`p-2 rounded-xl border text-center transition-all cursor-pointer ${enterpriseConfig.maxOrders === item.val
                            ? 'bg-primary text-primary-foreground border-primary font-bold shadow-xs'
                            : 'bg-muted/30 border-border text-muted-foreground hover:bg-muted'
                          }`}
                      >
                        <div className="text-[11px] font-bold">{item.label}</div>
                        <div className="text-[10px] opacity-80">{item.cost}</div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* 4. Enterprise Add-ons */}
                <div className="p-3.5 rounded-2xl bg-muted/40 border border-border space-y-2 text-xs">
                  <div className="font-bold text-foreground mb-1 text-xs">4. Enterprise Modules & Add-Ons</div>
                  <label className="flex items-center justify-between cursor-pointer font-medium text-foreground py-1">
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={enterpriseConfig.dedicatedManager}
                        onChange={(e) => setEnterpriseConfig({ ...enterpriseConfig, dedicatedManager: e.target.checked })}
                        className="rounded accent-primary"
                      />
                      <span>Dedicated Account Manager & Priority Phone SLA</span>
                    </span>
                    <span className="text-[10px] font-bold text-muted-foreground">+₹699/mo</span>
                  </label>
                </div>

                {/* 5. Live Price Calculation Breakdown Card */}
                <div className="p-4 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 text-xs space-y-2">
                  <div className="flex items-center justify-between pb-2 border-b border-indigo-500/20">
                    <span className="font-bold text-indigo-900 dark:text-indigo-200">
                      Live Calculated Price Breakdown:
                    </span>
                    <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-indigo-600 text-white uppercase tracking-wider">
                      Dynamic Calculation
                    </span>
                  </div>

                  <div className="space-y-1 text-muted-foreground text-[11px]">
                    <div className="flex justify-between">
                      <span>Base Restaurant Platform:</span>
                      <span className="font-bold text-foreground">₹{enterprisePricing.basePrice.toLocaleString('en-IN')}/mo</span>
                    </div>

                    {enterprisePricing.tablesCost > 0 && (
                      <div className="flex justify-between">
                        <span>Extra Tables Capacity ({enterpriseConfig.tables - 20} tables @ ₹25):</span>
                        <span className="font-bold text-foreground">+₹{enterprisePricing.tablesCost.toLocaleString('en-IN')}/mo</span>
                      </div>
                    )}

                    {enterprisePricing.ordersCost > 0 && (
                      <div className="flex justify-between">
                        <span>High-Throughput Order Volume Tier:</span>
                        <span className="font-bold text-foreground">+₹{enterprisePricing.ordersCost.toLocaleString('en-IN')}/mo</span>
                      </div>
                    )}

                    {enterprisePricing.addonsCost > 0 && (
                      <div className="flex justify-between">
                        <span>Selected Enterprise Modules:</span>
                        <span className="font-bold text-foreground">+₹{enterprisePricing.addonsCost.toLocaleString('en-IN')}/mo</span>
                      </div>
                    )}
                  </div>

                  <div className="pt-2 border-t border-indigo-500/20 flex items-baseline justify-between">
                    <div>
                      <div className="text-sm font-black text-indigo-900 dark:text-indigo-100">
                        Monthly Rate: ₹{enterprisePricing.monthlyTotal.toLocaleString('en-IN')}/month
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        Renews every {getDurationLabel(duration)} until cancelled.
                      </div>
                    </div>
                    <div className="text-right">
                      <span className="text-2xl font-black font-display text-indigo-600 dark:text-indigo-400">
                        ₹{enterprisePricing.monthlyTotal.toLocaleString('en-IN')}
                      </span>
                      <span className="text-[10px] text-muted-foreground font-semibold">/mo</span>
                    </div>
                  </div>
                </div>

                {/* Actions */}
                <div className="pt-2 flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setShowEnterpriseModal(null)}
                    className="flex-1 py-2.5 px-4 rounded-xl border border-border font-bold text-xs hover:bg-muted transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const planToBuy = showEnterpriseModal;
                      setShowEnterpriseModal(null);
                      toast.success(
                        `Enterprise configuration applied: ₹${enterprisePricing.monthlyTotal.toLocaleString('en-IN')}/mo for Restaurant`
                      );
                      if (planToBuy) {
                        handleBuy(planToBuy, selectedDuration[planToBuy.id] || 30);
                      }
                    }}
                    disabled={buySubscriptionMutation.isPending}
                    className="flex-2 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-md shadow-indigo-600/20 transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Zap className="w-4 h-4" />
                    <span>Apply & Subscribe (₹{cyclePrice.toLocaleString('en-IN')} / {getDurationLabel(duration)})</span>
                  </button>
                </div>
              </motion.div>
            </div>
          );
        })()}
      </AnimatePresence>
    </div>
  );
}
