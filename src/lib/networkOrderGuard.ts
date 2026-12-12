import { db, Customer, NetworkOrder, Order, normalizePersianText } from './db';

export const CUSTOMER_TIER_LABELS: Record<NonNullable<Customer['tier']>, string> = {
  bronze: 'برنزی',
  silver: 'نقره‌ای',
  gold: 'طلایی',
  vip: 'VIP ویژه'
};

export function normalizePhoneDigits(value?: string | null): string {
  if (!value) return '';
  const persianDigits = '۰۱۲۳۴۵۶۷۸۹';
  const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
  return String(value)
    .replace(/[۰-۹]/g, (d) => String(persianDigits.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(arabicDigits.indexOf(d)))
    .replace(/[\s\-()]/g, '')
    .trim();
}

export function filterCustomersByQuery(
  customers: Customer[] = [],
  query: string = '',
  limit = 20
): Customer[] {
  if (!Array.isArray(customers) || customers.length === 0) return [];
  const normalizeSearchText = (val?: string | null): string =>
    normalizePhoneDigits(normalizePersianText(val || ''))
      .replace(/\u0626/g, '\u06CC')
      .replace(/\u200c/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const normText = normalizeSearchText(query);
  const normDigits = normalizePhoneDigits(query).toLowerCase();

  if (!normText && !normDigits) {
    return [...customers]
      .sort((a, b) => (Number(b.orderCount ?? b.OrderCount ?? 0) - Number(a.orderCount ?? a.OrderCount ?? 0)) || (b.id || 0) - (a.id || 0))
      .slice(0, limit);
  }

  const scored: { customer: Customer; score: number }[] = [];
  for (const c of customers) {
    if (!c) continue;
    const normName = normalizeSearchText(c.name);
    const normNameCompact = normName.replace(/\s+/g, '');
    const normTextCompact = normText.replace(/\s+/g, '');
    const normSub = normalizeSearchText(c.subscriptionCode);
    const normSubDigits = normalizePhoneDigits(c.subscriptionCode || '').toLowerCase();
    const normPhone = normalizePhoneDigits(c.phone || '').toLowerCase();

    let score = 0;
    if (normDigits && (normSubDigits === normDigits || normPhone === normDigits)) {
      score = 100;
    } else if (normText && (normName === normText || normSub === normText)) {
      score = 95;
    } else if (normDigits && (normSubDigits.startsWith(normDigits) || normPhone.startsWith(normDigits))) {
      score = 80;
    } else if (normText && (normName.startsWith(normText) || normSub.startsWith(normText))) {
      score = 75;
    } else if (
      (normText && (
        normName.includes(normText) ||
        normNameCompact.includes(normTextCompact) ||
        normSub.includes(normText) ||
        normPhone.includes(normText)
      )) ||
      (normDigits && (normSubDigits.includes(normDigits) || normPhone.includes(normDigits)))
    ) {
      score = 50;
    }

    if (score > 0) {
      scored.push({ customer: c, score });
    }
  }

  return scored
    .sort((a, b) => b.score - a.score || (b.customer.id || 0) - (a.customer.id || 0))
    .slice(0, limit)
    .map((entry) => entry.customer);
}

export function findFinalizedOrderForNetwork(
  netOrder: NetworkOrder | undefined | null,
  allOrders: Order[]
): Order | undefined {
  if (!netOrder || !Array.isArray(allOrders) || allOrders.length === 0) return undefined;

  const activeOrders = allOrders.filter((o) => o && o.status !== 'cancelled');

  if (netOrder.completedOrderId) {
    const byId = activeOrders.find((o) => o.id === netOrder.completedOrderId);
    if (byId) return byId;
  }

  if (netOrder.tempId) {
    const byTemp = activeOrders.find(
      (o) => o.networkOrderTempId && o.networkOrderTempId === netOrder.tempId
    );
    if (byTemp) return byTemp;
  }

  if (netOrder.completedInvoiceNumber) {
    const byInv = activeOrders.find((o) => o.invoiceNumber === netOrder.completedInvoiceNumber);
    if (byInv) return byInv;
  }

  return undefined;
}

export function isNetworkOrderInvoiced(
  netOrder: NetworkOrder | undefined | null,
  finalOrder?: Order | null
): boolean {
  if (finalOrder && finalOrder.status !== 'cancelled') return true;
  if (!netOrder) return false;
  return (
    netOrder.status === 'completed' ||
    !!netOrder.completedOrderId ||
    !!netOrder.completedInvoiceNumber
  );
}

export function getFinalInvoiceNumber(
  netOrder: NetworkOrder | undefined | null,
  finalOrder?: Order | null
): number | undefined {
  return finalOrder?.invoiceNumber || netOrder?.completedInvoiceNumber || undefined;
}

export interface ResolvedOrderCustomer {
  hasCustomer: boolean;
  isClubMember: boolean;
  isClubApproved: boolean;
  name: string;
  phone: string;
  subscriptionCode: string;
  address: string;
  tier?: Customer['tier'];
  tierLabel?: string;
  walletBalance: number;
  loyaltyPoints: number;
  cashbackPercent?: number;
  defaultDiscountType?: 'none' | 'percent' | 'amount';
  defaultDiscountValue?: number;
  orderCount: number;
  customer?: Customer;
}

export function getCustomerDefaultDiscount(
  customer?: Customer | null
): { discountType: 'percent' | 'amount'; discountValue: number } | null {
  if (!customer) return null;
  const type = customer.defaultDiscountType;
  const val = Number(customer.defaultDiscountValue || 0);
  if ((type === 'percent' || type === 'amount') && val > 0) {
    return {
      discountType: type,
      discountValue: type === 'percent' ? Math.min(100, val) : val
    };
  }
  return null;
}

export function resolveCustomerDetailsForOrder(
  netOrder: NetworkOrder | undefined | null,
  finalOrder: Order | undefined | null,
  customers: Customer[] = []
): ResolvedOrderCustomer {
  const rawPhone = (finalOrder?.customerPhone || netOrder?.customerPhone || '').trim();
  const normPhone = normalizePhoneDigits(rawPhone);
  const rawSub = (finalOrder?.customerSubscriptionCode || netOrder?.customerSubscriptionCode || '').trim();
  const rawName = (finalOrder?.customerName || netOrder?.customerName || '').trim();
  const rawAddress = (finalOrder?.customerAddress || '').trim();

  let matched: Customer | undefined;
  if (finalOrder?.customerId) {
    matched = customers.find((c) => c.id === finalOrder.customerId);
  }
  if (!matched && normPhone) {
    matched = customers.find((c) => normalizePhoneDigits(c.phone) === normPhone);
  }
  if (!matched && rawSub) {
    matched = customers.find(
      (c) => c.subscriptionCode && c.subscriptionCode.trim().toLowerCase() === rawSub.toLowerCase()
    );
  }

  const name = matched?.name || rawName || '';
  const phone = matched?.phone || rawPhone || '';
  const subscriptionCode = matched?.subscriptionCode || rawSub || '';
  const address = matched?.address || rawAddress || '';
  const isClubMember = Boolean(matched);
  const isClubApproved = Boolean(matched?.isClubApproved === true);
  const hasCustomer = Boolean(matched || name || phone || subscriptionCode || address);
  const tier = matched?.tier;

  return {
    hasCustomer,
    isClubMember,
    isClubApproved,
    name,
    phone,
    subscriptionCode,
    address,
    tier,
    tierLabel: tier ? CUSTOMER_TIER_LABELS[tier] : undefined,
    walletBalance: Number(matched?.walletBalance || 0),
    loyaltyPoints: Number(matched?.loyaltyPoints || 0),
    cashbackPercent: matched?.cashbackPercent,
    defaultDiscountType: matched?.defaultDiscountType,
    defaultDiscountValue: matched?.defaultDiscountValue,
    orderCount: Number(matched?.orderCount ?? matched?.OrderCount ?? 0),
    customer: matched
  };
}

export async function checkNetworkOrderInvoicedInDb(
  tempId?: string,
  netId?: number
): Promise<{
  alreadyInvoiced: boolean;
  invoiceNumber?: number;
  finalOrder?: Order;
  networkOrder?: NetworkOrder;
}> {
  if (!tempId && !netId) {
    return { alreadyInvoiced: false };
  }

  let networkOrder: NetworkOrder | undefined;
  try {
    if (tempId) {
      networkOrder = await db.networkOrders.where('tempId').equals(tempId).first();
    }
    if (!networkOrder && netId) {
      networkOrder = await db.networkOrders.get(netId);
    }
  } catch {}

  let finalOrder: Order | undefined;
  try {
    const allOrders = await db.orders.toArray();
    if (networkOrder) {
      finalOrder = findFinalizedOrderForNetwork(networkOrder, allOrders);
    } else if (tempId) {
      finalOrder = allOrders.find(
        (o) => o && o.status !== 'cancelled' && o.networkOrderTempId === tempId
      );
    }
  } catch {}

  const alreadyInvoiced = isNetworkOrderInvoiced(networkOrder, finalOrder);
  const invoiceNumber = getFinalInvoiceNumber(networkOrder, finalOrder);

  return {
    alreadyInvoiced,
    invoiceNumber,
    finalOrder,
    networkOrder
  };
}
