export interface OrderLookupResult {
  exists: boolean;
  paid: boolean;
  refundable: boolean;
  invoiceable: boolean;
}

export interface TrackingLookupResult {
  exists: boolean;
  state: "DELAYED" | "LOST" | "UNKNOWN";
  highRisk: boolean;
}

const missingOrder: OrderLookupResult = {
  exists: false,
  paid: false,
  refundable: false,
  invoiceable: false,
};

const missingTracking: TrackingLookupResult = {
  exists: false,
  state: "UNKNOWN",
  highRisk: false,
};

const orders: Readonly<Record<string, OrderLookupResult>> = Object.freeze({
  "ORD-1001": { exists: true, paid: true, refundable: true, invoiceable: true },
  "ORD-2002": { exists: true, paid: true, refundable: false, invoiceable: true },
  "ORD-3003": { exists: true, paid: true, refundable: true, invoiceable: true },
  "ORD-4040": missingOrder,
});

const tracking: Readonly<Record<string, TrackingLookupResult>> = Object.freeze({
  SF123456: { exists: true, state: "DELAYED", highRisk: false },
  SF999999: { exists: true, state: "LOST", highRisk: true },
  SF000000: missingTracking,
});

export function lookupOrderFixture(orderId: string): OrderLookupResult {
  return structuredClone(orders[orderId] ?? missingOrder);
}

export function lookupTrackingFixture(trackingNo: string): TrackingLookupResult {
  return structuredClone(tracking[trackingNo] ?? missingTracking);
}
