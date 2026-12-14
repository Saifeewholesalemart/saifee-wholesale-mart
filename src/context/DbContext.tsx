'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { computeRetailerBalances } from '@/lib/retailerBalance';
import { 
  db, Profile, Retailer, Product, Inventory, InventoryBatch, StockLedgerEntry, 
  Order, OrderItem, OrderChannel, Fulfilment, Invoice, InvoiceItem, Purchase, Payment, SalesReturn, PurchaseReturn, Company, Supplier,
  BillingRateAuditLog, BillingRateRecord, DeliveryChallan, FifoBatchSuggestion, BatchAllocation,
  Category, ProductCategory, ItemActivityLog, VyaparImportBatch, InvoiceAuditLog, CustomerCreditProfile, CustomerLedgerEntry,
  BusinessCompany, CompanyMember, Godown, StockTransfer, StockTransferItem,
  calculateBaseQuantity, splitBaseQuantity, formatQuantityDisplay, formatItemQuantityDisplay, formatTradingQuantity, formatUnitName, calculateItemAmounts,
  calculateItemQuantities, calculateOrderQuantities, deriveOrderChannel,
  OrderItemQuantities, OrderQuantities, OrderComputedStatus,
  getPendingItemsForRetailer, checkSingleItemPendingWarning, PendingOrderItemWarning, PendingOrderRef, CartItemToCheck,
  CashFlowTransaction, CompanyOpeningBalance, CashFlowType, CashFlowPaymentMode, CashFlowSource, CashFlowStatus,
  TradeMode, formatAutoBoxQuantity, formatProductStockDisplay, getProductTradeMode, AutoBoxResult,
  DatabaseBackupSnapshot, isWalkInRetailerId
} from '@/lib/db';
import { 
  pushCloudSnapshot, 
  fetchCloudSnapshot, 
  isCloudSyncAvailable, 
  CloudSyncStatus 
} from '@/lib/supabaseSyncEngine';
import {
  startCloudSession,
  stopCloudSession,
  subscribeCloudStatus,
  getCloudStatus,
  flushOutbox,
  pullCloudChanges,
  waitForCloudSave,
  getPendingCount,
  refreshMasterTables,
  allowBulkDeleteFor,
  CloudStatus
} from '@/lib/cloudWriteThrough';

export type { PendingOrderItemWarning, PendingOrderRef, CartItemToCheck, CashFlowTransaction, CompanyOpeningBalance, CustomerCreditProfile, CustomerLedgerEntry, TradeMode, AutoBoxResult, DatabaseBackupSnapshot, CloudSyncStatus, CloudStatus };

export interface RetailerCartItem {
  cartonQty: number;
  looseQty: number;
}

export interface SalespersonCartItem {
  cartonQty: number;
  looseQty: number;
  cartonDiscount: number;
  looseDiscount: number;
  /** Rate typed by the salesperson (empty = listed rate) */
  cartonRate?: number;
  looseRate?: number;
}

interface DbContextType {
  // Multi-Company / Multi-Business Tenant Context
  activeCompanyId: string;
  activeCompany: BusinessCompany;
  authorizedCompanies: BusinessCompany[];
  isSwitchingCompany: boolean;
  switchCompany: (companyId: string) => Promise<void>;
  createBusinessCompany: (data: Parameters<typeof db.createBusinessCompany>[0]) => BusinessCompany;
  updateBusinessCompany: (id: string, updates: Parameters<typeof db.updateBusinessCompany>[1]) => BusinessCompany | null;

  // Multi-Godown & Warehouses Management
  godowns: Godown[];
  selectedGodownId: string;
  setSelectedGodownId: (godownId: string) => void;
  stockTransfers: StockTransfer[];
  getConsolidatedInventory: () => (Inventory & {
    godownBreakdown: {
      [godownId: string]: {
        physical: number;
        reserved: number;
        available: number;
        damaged: number;
        expired: number;
      };
    };
  })[];
  getGodowns: (targetBusinessId?: string) => Godown[];
  getDefaultGodown: (targetBusinessId?: string) => Godown | undefined;
  createGodown: (data: Omit<Godown, 'id' | 'created_at' | 'updated_at'>) => Godown;
  updateGodown: (id: string, updates: Partial<Godown>) => Godown | null;
  setDefaultGodown: (id: string) => Godown | null;
  toggleGodownStatus: (id: string) => Godown | null;
  getStockTransfers: () => StockTransfer[];
  createStockTransfer: (data: Parameters<typeof db.createStockTransfer>[0]) => StockTransfer;
  dispatchStockTransfer: (transferId: string) => StockTransfer;
  receiveStockTransfer: (transferId: string, itemReceipts?: Parameters<typeof db.receiveStockTransfer>[1]) => StockTransfer;
  cancelStockTransfer: (transferId: string) => StockTransfer;

  currentUser: Profile;
  setCurrentUser: (id: string, profile?: Profile) => void;
  isAuthenticated: boolean;
  isAuthLoading: boolean;
  logout: () => Promise<void>;
  profiles: Profile[];
  companies: Company[];
  suppliers: Supplier[];
  retailers: Retailer[];
  products: Product[];
  categories: Category[];
  productCategories: ProductCategory[];
  inventory: Inventory[];
  batches: InventoryBatch[];
  ledger: StockLedgerEntry[];
  orders: Order[];
  fulfilments: Fulfilment[];
  invoices: Invoice[];
  deliveryChallans: DeliveryChallan[];
  purchases: Purchase[];
  payments: Payment[];
  salesReturns: SalesReturn[];
  /** debit notes to suppliers (purchase returns) */
  purchaseReturns: PurchaseReturn[];
  createDebitNote: (data: Parameters<typeof db.createDebitNote>[0]) => PurchaseReturn;
  auditLogs: BillingRateAuditLog[];
  invoiceAuditLogs: InvoiceAuditLog[];
  itemActivityLogs: ItemActivityLog[];
  vyaparImports: VyaparImportBatch[];
  refreshState: () => void;
  
  // Cart states
  retailerCart: { [cartKey: string]: any };
  setRetailerCart: React.Dispatch<React.SetStateAction<{ [cartKey: string]: any }>>;
  salespersonCart: { [cartKey: string]: any };
  setSalespersonCart: React.Dispatch<React.SetStateAction<{ [cartKey: string]: any }>>;

  // Rate History & Manual Overrides
  getLastBillingRates: (retailerId: string, productId: string, tradingUnit?: string, limit?: number, companyId?: string) => BillingRateRecord[];
  getAllRetailersLastBillingRates: (productId: string, tradingUnit?: string, limit?: number, companyId?: string) => BillingRateRecord[];
  getFifoBatchSuggestions: (productId: string, requiredQty: number, selectedGodown?: string, targetMrp?: number) => FifoBatchSuggestion[];
  getCustomerCreditProfile: (retailerId: string, companyId?: string) => CustomerCreditProfile;
  postSalesInvoiceAtomic: (payload: Parameters<typeof db.postSalesInvoiceAtomic>[0]) => ReturnType<typeof db.postSalesInvoiceAtomic>;
  saveBillingRateAuditLog: (log: Omit<BillingRateAuditLog, 'id' | 'created_at'>) => BillingRateAuditLog;
  getBillingRateAuditLogs: () => BillingRateAuditLog[];
  getInvoiceAuditLogs: (invoiceId?: string) => InvoiceAuditLog[];
  updateInvoice: (
    invoiceId: string,
    updatedData: {
      date?: string;
      place_of_supply?: string;
      items: InvoiceItem[];
      paid_amount?: number;
    },
    reason: string,
    adminUser?: { id: string; name: string }
  ) => ReturnType<typeof db.updateInvoice>;
  updateFulfilmentItemManualRate: (fulfilmentId: string, fulfilmentItemId: string, manualRate: number | null | undefined, reason?: string) => boolean;

  // Single Order Direct Workflow
  updateOrderStatus: (orderId: string, status: Order['status'], notes?: string) => Order | null;
  cancelOrder: (orderId: string, reason?: string, user?: { id: string; name: string }) => Order | null;
  updateOrder: (orderId: string, updates: { notes?: string; items?: OrderItem[] }, user?: { id: string; name: string }) => Order | null;
  confirmOrderQuantities: (orderId: string, itemConfirms: { itemId: string; confirmedQty: number }[]) => Order | null;
  updateOrderItemRate: (orderId: string, itemId: string, newRate: number, flatDiscount?: number, reason?: string, adminUser?: { id: string; name: string }) => Order | null;
  fullyConfirmOrder: (orderId: string, adminUser?: { id: string; name: string }) => Order | null;
  confirmOrder: (orderId: string, itemConfirms: { itemId: string; confirmedCartons?: number; confirmedQty?: number; pendingReason?: string }[], adminUser?: { id: string; name: string }) => Order | null;
  clearAllOrders: () => void;
  clearDummyOrders: () => { clearedCount: number };
  updateOrderItemFulfillment: (
    orderId: string,
    itemId: string,
    data: {
      confirmed_qty?: number;
      pending_reason?: string;
      cancel_qty?: number;
      cancel_reason?: string;
      backordered?: boolean;
    },
    adminUser?: { id: string; name: string }
  ) => Order | null;
  cancelOrderItemQuantity: (
    orderId: string,
    itemId: string,
    cancelQty: number,
    cancelReason: string,
    adminUser?: { id: string; name: string }
  ) => Order | null;
  addOrderItemToOrder: (
    orderId: string,
    itemData: {
      productId: string;
      selectedMrp?: number;
      pieceQty?: number;
      cartonQty: number;
      looseQty?: number;
      unitRate?: number;
      notes?: string;
    },
    adminUser?: { id: string; name: string }
  ) => Order | null;
  shortCloseBackorderItem: (
    orderId: string,
    itemId: string,
    reason: string,
    adminUser?: { id: string; name: string }
  ) => Order | null;
  splitOrderAndCreateBackorder: (
    orderId: string,
    packedItems: {
      itemId: string;
      packedQty: number;
      reason?: string;
    }[],
    adminUser?: { id: string; name: string }
  ) => { packedOrder: Order; backorder: Order | null } | null;
  saveConsolidatedRetailerPacking: (
    retailerId: string,
    orderIds: string[],
    backorderIds: string[],
    packedAllocationsBySku: {
      productId: string;
      totalPackedQty: number;
      reason?: string;
    }[],
    adminUser?: { id: string; name: string }
  ) => {
    packedOrders: Order[];
    fulfilledBackorders: Order[];
    rolledBackorder: Order | null;
  } | null;
  updateOrderFinancialOverrides: (
    orderId: string,
    itemOverrides: {
      itemId: string;
      billedQty?: number;
      rate?: number;
      discount?: number;
      reason?: string;
    }[],
    adminUser?: { id: string; name: string }
  ) => Order | null;
  mergeBackorderIntoNewOrder: (
    retailerId: string,
    sourceOrderIds: string[],
    adminUser?: { id: string; name: string }
  ) => Order | null;
  cancelBackorder: (
    orderId: string,
    reason: string,
    adminUser?: { id: string; name: string }
  ) => Order | null;
  allocateAndPackOrder: (
    orderId: string,
    allocations: {
      orderItemId: string;
      batchAllocations: BatchAllocation[];
    }[]
  ) => Order | null;
  dispatchOrder: (
    orderId: string,
    dispatchInfo?: {
      transportMode?: string;
      vehicleNumber?: string;
      deliveryPerson?: string;
      notes?: string;
      dispatchDate?: string;
      dispatchGodown?: string;
      generateChallan?: boolean;
    },
    adminUser?: { id: string; name: string }
  ) => { order: Order; invoice: Invoice; challan?: DeliveryChallan } | null;
  dispatchRetailerPackingLot: (
    lotData: {
      retailerId: string;
      sourceOrderIds: string[];
      items: {
        originOrderId: string;
        originItemId: string;
        productId: string;
        productName: string;
        sku: string;
        mrp: number;
        unitsPerPack: number;
        tradingUnit: string;
        baseUnit: string;
        orderedCartons: number;
        orderedLoose?: number;
        packedCartons: number;
        packedLoose?: number;
        unitRate: number;
        purchaseCost: number;
        hsn?: string;
      }[];
    },
    dispatchInfo?: {
      transportMode?: string;
      vehicleNumber?: string;
      deliveryPerson?: string;
      notes?: string;
      dispatchDate?: string;
      generateChallan?: boolean;
      paymentMode?: string;
      amountReceived?: number;
      paymentReference?: string;
      bankName?: string;
    },
    adminUser?: { id: string; name: string }
  ) => { invoice: Invoice; challan?: DeliveryChallan; updatedOrders: Order[] } | null;
  saveLotPackingProgress: (
    lotData: {
      retailerId: string;
      sourceOrderIds: string[];
      items: {
        originOrderId: string;
        originItemId: string;
        productId: string;
        packedPieces: number;
        packedCartons?: number;
        packedLoose?: number;
        unitRate?: number;
        notes?: string;
      }[];
      markAsSealed?: boolean;
    },
    adminUser?: { id: string; name: string }
  ) => { updatedOrders: Order[] } | null;
  continuePackingPendingItems: (
    lotData: {
      retailerId: string;
      items: {
        originOrderId: string;
        originItemId: string;
        productId: string;
        newlyPackedPieces: number;
        newlyPackedCartons?: number;
        newlyPackedLoose?: number;
        unitRate?: number;
        notes?: string;
      }[];
    },
    packerUser?: { id: string; name: string }
  ) => { updatedOrders: Order[] } | null;
  generateInvoiceForPackedLot: (
    lotData: {
      retailerId: string;
      sourceOrderIds: string[];
      items: {
        originOrderId: string;
        originItemId: string;
        productId: string;
        productName?: string;
        sku?: string;
        mrp?: number;
        unitsPerPack?: number;
        tradingUnit?: string;
        baseUnit?: string;
        packedCartons: number;
        packedLoose?: number;
        packedPieces?: number;
        unitRate: number;
        flatDiscount?: number;
        purchaseCost?: number;
        hsn?: string;
      }[];
    },
    billingInfo?: {
      date?: string;
      notes?: string;
      paymentMode?: string;
      amountReceived?: number;
      paymentReference?: string;
      bankName?: string;
      generateChallan?: boolean;
    },
    billerUser?: { id: string; name: string }
  ) => { invoice: Invoice; challan?: DeliveryChallan; updatedOrders: Order[] } | null;
  completeOrder: (orderId: string, adminUser?: { id: string; name: string }) => Order | null;
  recordOrderPayment: (
    orderId: string,
    invoiceId: string,
    amount: number,
    method: Payment['method'],
    refNumber?: string,
    notes?: string,
    adminUser?: { id: string; name: string }
  ) => Payment | { id: string; type: 'credit_confirmed'; invoice_id: string } | null;
  getDeliveryChallans: () => DeliveryChallan[];
  getDeliveryChallanByOrderId: (orderId: string) => DeliveryChallan | undefined;
  getDeliveryChallanById: (challanId: string) => DeliveryChallan | undefined;

  // Conversion & formatting helpers
  calculateBaseQuantity: (cartonQty?: number, looseQty?: number, unitsPerTradingUnit?: number) => number;
  splitBaseQuantity: (totalBaseQty?: number, unitsPerTradingUnit?: number) => { cartonQty: number; looseQty: number };
  formatQuantityDisplay: (totalBaseQty?: number, unitsPerTradingUnit?: number, tradingUnit?: string, baseUnit?: string, includeTotalBadge?: boolean) => string;
  formatItemQuantityDisplay: typeof formatItemQuantityDisplay;
  formatTradingQuantity: typeof formatTradingQuantity;
  formatUnitName: typeof formatUnitName;
  calculateItemAmounts: (cartonQty?: number, looseQty?: number, cartonRate?: number, looseRate?: number, cartonDiscount?: number, looseDiscount?: number, gstPercent?: number) => {
    grossAmount: number;
    discountAmount: number;
    taxableAmount: number;
    gstAmount: number;
    totalAmount: number;
    finalRate?: number;
    netTotal?: number;
  };
  calculateItemQuantities: typeof calculateItemQuantities;
  calculateOrderQuantities: typeof calculateOrderQuantities;
  deriveOrderChannel: typeof deriveOrderChannel;

  // Pending Item / Duplicate Order Warning System
  getPendingItemsForRetailer: (retailerId: string, cartItems: CartItemToCheck[], companyId?: string, excludeOrderId?: string) => PendingOrderItemWarning[];
  checkSingleItemPendingWarning: (retailerId: string, productId: string, cartonQty?: number, looseQty?: number, packSize?: string, selectedMrp?: number, companyId?: string, excludeOrderId?: string) => PendingOrderItemWarning | null;
  logPendingOrderProceedActivity: (retailerId: string, warnings: PendingOrderItemWarning[], newOrderNumber?: string) => void;

  // Consolidated Transactions
  placeOrder: (order: Omit<Order, 'id' | 'order_number' | 'status' | 'order_date'>) => Order;
  deleteOrder: (orderId: string) => boolean;
  removeOrderItem: (orderId: string, itemId: string) => Order | null;
  updateOrderItemQuantity: (orderId: string, itemId: string, cartonQty: number, looseQty: number) => Order | null;
  consolidateOrders: (retailerId: string, orderIds: string[]) => Fulfilment;
  getOrCreateActiveFulfilment: (retailerId: string) => Fulfilment;
  confirmConsolidation: (
    fulfilmentId: string,
    itemConfirms: {
      itemId: string;
      confirmedQty: number;
      manualRate?: number | null;
      rateReason?: string;
      discount?: number;
      cartonRate?: number;
      looseRate?: number;
      cartonDiscount?: number;
      looseDiscount?: number;
    }[]
  ) => Fulfilment | null;
  packConsolidation: (
    fulfilmentId: string,
    itemsWithAllocations: {
      fulfilmentItemId: string;
      batch_allocations: BatchAllocation[];
    }[]
  ) => Fulfilment | null;
  dispatchConsolidation: (
    fulfilmentId: string,
    dispatchInfo?: {
      transportMode?: string;
      vehicleNumber?: string;
      deliveryPerson?: string;
      notes?: string;
      dispatchDate?: string;
      dispatchGodown?: string;
    }
  ) => Invoice | null;
  deliverConsolidation: (fulfilmentId: string) => Fulfilment | null;
  cancelConsolidation: (fulfilmentId: string) => Fulfilment | null;
  fulfilPendingItem: (orderId: string, orderItemId: string, confirmedQty: number) => Fulfilment | null;
  cancelPendingItem: (orderId: string, orderItemId: string, quantityToCancel: number, reason: string) => boolean;
  makeCounterSale: (
    retailerId: string,
    items: {
      productId: string;
      quantity?: number;
      cartonQty?: number;
      looseQty?: number;
      discount?: number;
      cartonDiscount?: number;
      looseDiscount?: number;
    }[],
    paymentMethod: 'Cash' | 'UPI' | 'Bank Transfer' | 'Cheque' | 'Credit' | 'Other'
  ) => Invoice;
  makePurchase: (purchase: Omit<Purchase, 'id' | 'status' | 'created_at'>) => Purchase;
  deletePurchase: (purchaseId: string) => boolean;
  updatePurchase: (purchaseId: string, updatedData: Partial<Purchase>) => Purchase | null;
  payInvoice: (retailerId: string, amount: number, method: Payment['method'], refNum?: string, notes?: string) => Payment;
  createDirectSalesReturn: (data: Parameters<typeof db.createDirectSalesReturn>[0]) => SalesReturn;
  returnSales: (
    invoiceId: string,
    items: {
      productId: string;
      quantity?: number;
      cartonQty?: number;
      looseQty?: number;
      tradingUnit?: 'Box' | 'Carton' | string;
      condition: 'Sellable' | 'Damaged';
    }[],
    reason: string
  ) => SalesReturn;
  createSupplier: (name: string, gstin: string, address: string) => Supplier;
  /** Parties (customers and suppliers in one list): add or change one */
  saveParty: (data: Parameters<typeof db.saveParty>[0]) => Retailer;
  importParties: (rows: Parameters<typeof db.importParties>[0]) => ReturnType<typeof db.importParties>;
  createCompany: (name: string, code?: string) => Company;
  deleteCompany: (id: string, options?: { handleLinkedProducts?: 'unlink' | 'cascade' | 'error' }) => { success: boolean; message?: string; affectedProducts?: number };
  createRetailer: (data: Parameters<typeof db.createRetailer>[0]) => Retailer;
  updateRetailer: (id: string, updates: Partial<Retailer>) => Retailer | null;
  bulkUpdateMasters: (changes: Parameters<typeof db.bulkUpdateMasters>[0]) => ReturnType<typeof db.bulkUpdateMasters>;
  createRetailerProfile: (data: Parameters<typeof db.createRetailerProfile>[0]) => { retailer: Retailer; profile: Profile };
  createSalespersonProfile: (data: Parameters<typeof db.createSalespersonProfile>[0]) => Profile;
  updateSalespersonProfile: (id: string, updates: Parameters<typeof db.updateSalespersonProfile>[1]) => Profile | null;
  createStaffProfile: (data: Parameters<typeof db.createStaffProfile>[0]) => Profile;
  updateStaffProfile: (id: string, updates: Parameters<typeof db.updateStaffProfile>[1]) => Profile | null;
  updateRetailerProfile: (retailerId: string, updates: Parameters<typeof db.updateRetailerProfile>[1]) => { retailer: Retailer; profile: Profile | null } | null;
  resetProfilePassword: (profileId: string, newPassword: string) => boolean;
  toggleProfileStatus: (profileId: string, forcedStatus?: boolean) => Profile | null;
  /** Permanently deletes a login (and, for a shop without history, the shop record). */
  deleteProfilePermanently: (target: { profileId?: string; retailerId?: string; removeShop?: boolean }) => Promise<{ ok: boolean; message: string; shopRemoved?: boolean }>;
  updateProfile: (id: string, updates: Partial<Profile>) => Profile | null;
  createProduct: (...args: Parameters<typeof db.createProduct>) => Product;
  createFullProduct: (productData: Parameters<typeof db.createFullProduct>[0]) => Product;
  createProductVariant: (parentProductId: string, variantData: Parameters<typeof db.createProductVariant>[1]) => Product;
  updateRetailerCreditLimit: (id: string, limit: number) => void;

  // Item Master Direct Control
  updateProduct: (productId: string, updates: Partial<Product>) => Product | null;
  deleteProduct: (productId: string) => boolean;
  bulkUpdateProducts: (
    productIds: string[],
    updates: Partial<Product>,
    categoryIds?: string[]
  ) => { updatedCount: number; products: Product[] };
  bulkDeleteProducts: (
    productIds: string[]
  ) => { deletedCount: number; deletedIds: string[] };
  toggleProductStatus: (productId: string) => Product | null;
  adjustStock: (
    productId: string,
    adjustmentQty: number,
    direction: 'IN' | 'OUT',
    reason: string,
    notes?: string,
    batchNumber?: string,
    godown?: string,
    cartonQty?: number,
    looseQty?: number,
    godownId?: string
  ) => Inventory | null;
  getItemActivityLogs: (productId?: string) => ItemActivityLog[];
  addItemActivityLog: (log: Omit<ItemActivityLog, 'id' | 'created_at'>) => ItemActivityLog;

  // Category Management & Multi-Category Assignments
  createCategory: (name: string, description?: string, active?: boolean) => Category;
  updateCategory: (id: string, data: { name?: string; description?: string; active?: boolean }) => Category | null;
  toggleCategoryStatus: (id: string) => Category | null;
  deleteCategory: (id: string) => boolean;
  assignCategoriesToProduct: (productId: string, categoryIds: string[]) => ProductCategory[];
  removeCategoryFromProduct: (productId: string, categoryId: string) => boolean;
  setProductCategories: (productId: string, categoryIds: string[]) => ProductCategory[];
  bulkAddCategoriesToProducts: (productIds: string[], categoryIds: string[]) => void;
  bulkReplaceCategoriesForProducts: (productIds: string[], categoryIds: string[]) => void;
  bulkRemoveCategoriesFromProducts: (productIds: string[], categoryIds: string[]) => void;
  bulkRemoveProductsFromCategory: (categoryId: string, productIds: string[]) => void;
  getCategoriesForProduct: (productId: string) => Category[];
  getCategoryIdsForProduct: (productId: string) => string[];
  getProductsForCategory: (categoryId: string) => Product[];
  getProductCountForCategory: (categoryId: string) => number;
  updateProductWithCategories: (productId: string, updates: Partial<Product>, categoryIds?: string[]) => Product | null;

  // Category Access Permissions & Assignments (Retailers & Salespersons)
  updateCategoryAssignments: (id: string, data: {
    salesperson_access_type?: 'all' | 'restricted';
    assigned_salesperson_ids?: string[];
    retailer_access_type?: 'all' | 'restricted';
    assigned_retailer_ids?: string[];
  }) => Category | null;
  updateSalespersonCategoryAssignments: (profileId: string, categoryIds: string[], accessMode?: 'all' | 'custom') => Profile | null;
  updateRetailerCategoryAssignments: (retailerId: string, categoryIds: string[], accessMode?: 'all' | 'custom') => Retailer | null;
  getAssignedCategoriesForSalesperson: (salespersonId: string) => Category[];
  getAssignedCategoriesForRetailer: (retailerId: string) => Category[];
  isProductVisibleToSalesperson: (productId: string, salespersonId: string) => boolean;
  isProductVisibleToRetailer: (productId: string, retailerId: string) => boolean;
  getScopedOrdersForSalesperson: (salespersonId: string, options?: { retailerId?: string; orderId?: string }) => Order[];
  getScopedOrderByIdForSalesperson: (orderId: string, salespersonId: string) => Order | null;

  // Vyapar Product & Stock Import
  getVyaparImports: () => VyaparImportBatch[];
  executeVyaparBatchImport: (
    rowsToImport: any[],
    meta: {
      file_name: string;
      file_size?: number;
      column_mapping: Record<string, string>;
      user_id?: string;
      user_name?: string;
      import_opening_stock?: boolean;
    }
  ) => { importId: string; batch: VyaparImportBatch };
  rollbackVyaparImport: (importId: string, reason?: string, userName?: string) => { success: boolean; message: string };

  // Catalog Purge & State Operations
  purgeAllDemoProductsAndInventory: () => void;

  // Cash Flow Financial Module
  cashFlowTransactions: CashFlowTransaction[];
  companyOpeningBalance: CompanyOpeningBalance;
  createCashFlowTransaction: (
    data: Omit<CashFlowTransaction, 'id' | 'transaction_number' | 'status' | 'created_at'>,
    adminUser?: { id: string; name: string }
  ) => CashFlowTransaction;
  updateCashFlowTransaction: (
    id: string,
    updates: Partial<CashFlowTransaction>,
    reason: string,
    adminUser?: { id: string; name: string }
  ) => CashFlowTransaction | null;
  voidCashFlowTransaction: (
    id: string,
    reason: string,
    adminUser?: { id: string; name: string }
  ) => CashFlowTransaction | null;
  updateCompanyOpeningBalance: (
    balance: CompanyOpeningBalance
  ) => void;
  refreshCashFlow: () => void;

  // Database Backup & Restore Utility
  exportFullDatabaseBackup: () => DatabaseBackupSnapshot;
  restoreFullDatabaseBackup: (backup: any) => { success: boolean; message: string; counts: Record<string, number> };

  // Supabase Live Cloud Database Synchronization
  cloudSyncStatus: CloudSyncStatus;
  /** Cloud-only storage status (saving / saved / offline / setup required) */
  cloudStatus: CloudStatus;
  /** Waits until every change is confirmed saved in cloud. Returns false if not saved. */
  waitForCloudSave: (timeoutMs?: number) => Promise<boolean>;
  /** Retry connecting / loading cloud data (used by the cloud gate screen) */
  retryCloudConnection: () => void;
  /** Simple order flow: packer finished packing (itemId -> packed pieces) */
  flowPackOrder: (orderId: string, packedQty: Record<string, number>) => { packedPieces: number; backorderPieces: number };
  /** Simple order flow: biller generates the invoice for the packed quantity */
  flowBillOrder: (
    orderId: string,
    options: { rates?: Record<string, number>; paymentMode: 'Cash' | 'UPI' | 'Credit'; generateChallan?: boolean }
  ) => { invoice: Invoice; challan?: DeliveryChallan; shortfall: string };
  /** Simple order flow: pack several orders of one shop at once */
  flowPackOrders: (entries: { orderId: string; packedQty: Record<string, number> }[]) => { packedPieces: number; backorderPieces: number };
  /** Simple order flow: one invoice for all packed orders of one shop */
  flowBillShop: (
    orderIds: string[],
    options: { rates?: Record<string, number>; paymentMode: 'Cash' | 'UPI' | 'Credit'; generateChallan?: boolean }
  ) => { invoice: Invoice; challan?: DeliveryChallan; shortfall: string };
  /** Bill packed orders from the billing terminal (with the biller's changes) */
  flowBillShopFromTerminal: (
    orderIds: string[],
    data: Parameters<typeof db.flowBillShopFromTerminal>[1]
  ) => { invoice: Invoice; challan?: DeliveryChallan; shortfall: string };
  /** Edit one batch (name, MRP, rates, expiry, stock) */
  updateBatch: (batchId: string, updates: { batch_number?: string; mrp?: number; purchase_rate?: number; selling_price?: number; expiry_date?: string; quantity?: number }) => import('@/lib/db').InventoryBatch;
  /** One-time wipe of items, stock and all bills/orders/purchases (parties are kept) */
  wipeItemsAndHistoryKeepParties: () => Record<string, number>;
  /** Clear backorder pieces that were billed on another bill */
  flowClearBackorder: (matches: import('@/lib/db').FlowBackorderMatch[], invoiceNumber: string) => number;
  /** Admin: edit the unbilled part of an order */
  flowEditOrder: (orderId: string, lines: { itemId?: string; productId: string; qty: number; rate: number }[]) => { changes: string[] };
  /** Admin: revise a bill that is already made */
  flowReviseInvoice: (invoiceId: string, lines: { lineId?: string; productId: string; qty: number; rate: number }[], reason: string) => { invoice: Invoice; changes: string[] };
  /** Cancel everything not billed yet on an order (cancel order / close short) */
  flowCancelRemaining: (orderId: string, reason: string) => void;
  flowSendToPacking: (orderId: string) => void;
  syncWithCloud: () => Promise<{ action: string; message: string }>;
  forcePushToCloud: () => Promise<string>;
  forcePullFromCloud: () => Promise<void>;
  isCloudSyncConfigured: boolean;
}

const DbContext = createContext<DbContextType | undefined>(undefined);

/**
 * Cloud (Supabase) se login hue user ko local store me daalta hai, taaki
 * db.getCurrentUser() use dhundh sake. Warna app use "guest" maan leta hai
 * aur login page par wapas bhej deta hai.
 */
function ensureLocalProfile(user: Profile | null | undefined): void {
  if (!user || !user.id) return;
  try {
    const list = db.getProfiles();
    const exists = list.some((p) => p.id === user.id);
    db.saveProfiles(
      exists
        ? list.map((p) => (p.id === user.id ? { ...p, ...user } : p))
        : [...list, user]
    );
  } catch {
    // local store likhne me dikkat aaye to app ko na rokein
  }
}

/**
 * Profile ko cloud database me save karta hai (server par password hash hota hai).
 * Save hone ke baad local store se plain password hata deta hai.
 */
async function persistProfileToCloud(
  profile: Profile,
  password?: string
): Promise<{ ok: boolean; message?: string }> {
  try {
    const res = await fetch('/api/admin/profiles/upsert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profile: { ...profile, password: undefined, password_hash: undefined },
        password: password || undefined
      })
    });
    const data = await res.json().catch(() => ({} as any));
    if (!res.ok || !data.success) {
      return { ok: false, message: data.error || `HTTP ${res.status}` };
    }
    try {
      db.saveProfiles(
        db.getProfiles().map((p) =>
          p.id === profile.id ? { ...p, password: undefined, password_hash: undefined } : p
        )
      );
    } catch {}
    return { ok: true };
  } catch (e: any) {
    return { ok: false, message: e?.message || 'Network error. Please check your internet connection.' };
  }
}

function saveProfileToCloud(
  profile: Profile | null | undefined,
  options: { password?: string; rollbackOnFail?: boolean },
  afterDone: () => void
): void {
  if (!profile || !profile.id) return;
  void persistProfileToCloud(profile, options.password).then((r) => {
    if (!r.ok) {
      if (options.rollbackOnFail) {
        try {
          db.saveProfiles(db.getProfiles().filter((p) => p.id !== profile.id));
        } catch {}
      }
      if (typeof window !== 'undefined') {
        window.alert(
          `Profile could not be saved to the cloud: ${r.message || 'unknown error'}` +
            (options.rollbackOnFail ? '\n\nThe profile has been removed. Please try again.' : '')
        );
      }
    }
    afterDone();
  });
}

export function DbProvider({ children }: { children: React.ReactNode }) {
  // Supabase Cloud Sync State
  const [cloudStatus, setCloudStatus] = useState<CloudStatus>(() => getCloudStatus());
  const [isLocalCacheReady, setIsLocalCacheReady] = useState<boolean>(false);
  const [sessionBusinessId, setSessionBusinessId] = useState<string | null>(null);
  const [cloudRestartKey, setCloudRestartKey] = useState<number>(0);

  // Purane button/screens ke liye cloud status ko pehle wale format me bhi dete hain
  const cloudSyncStatus: CloudSyncStatus = {
    state:
      cloudStatus.state === 'saving' || cloudStatus.state === 'connecting'
        ? 'syncing'
        : cloudStatus.state === 'ready'
        ? 'synced'
        : cloudStatus.state === 'offline'
        ? 'offline'
        : cloudStatus.state === 'idle'
        ? 'idle'
        : 'error',
    lastSyncedAt: cloudStatus.lastSavedAt || cloudStatus.lastLoadedAt,
    message: cloudStatus.message,
    error: cloudStatus.error
  } as CloudSyncStatus;

  // Multi-Company Tenant State
  const [activeCompanyId, setActiveCompanyId] = useState<string>(() => db.getInitialActiveBusinessCompanyId());
  const [activeCompany, setActiveCompany] = useState<BusinessCompany>(() => db.getInitialBusinessCompanies()[0]);
  const [authorizedCompanies, setAuthorizedCompanies] = useState<BusinessCompany[]>(() => db.getInitialBusinessCompanies());
  const [isSwitchingCompany, setIsSwitchingCompany] = useState<boolean>(false);

  const [godowns, setGodowns] = useState<Godown[]>(() => db.getInitialGodowns());
  const [selectedGodownId, setSelectedGodownId] = useState<string>('all');
  const [stockTransfers, setStockTransfers] = useState<StockTransfer[]>(() => db.getInitialStockTransfers());

  const [currentUser, setCurrentUserState] = useState<Profile>(() => db.getInitialCurrentUser());
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [isAuthLoading, setIsAuthLoading] = useState<boolean>(true);
  const [profiles, setProfiles] = useState<Profile[]>(() => db.getInitialProfiles());
  const [companies, setCompanies] = useState<Company[]>(() => db.getInitialCompanies());
  const [suppliers, setSuppliers] = useState<Supplier[]>(() => db.getInitialSuppliers());
  const [retailersRaw, setRetailers] = useState<Retailer[]>(() => db.getInitialRetailers());
  const [products, setProducts] = useState<Product[]>(() => db.getInitialProducts());
  const [categories, setCategories] = useState<Category[]>(() => db.getInitialCategories());
  const [productCategories, setProductCategoriesState] = useState<ProductCategory[]>(() => db.getInitialProductCategories());
  const [inventory, setInventory] = useState<Inventory[]>(() => db.getInitialInventory());
  const [batches, setBatches] = useState<InventoryBatch[]>(() => db.getInitialBatches());
  const [ledger, setLedger] = useState<StockLedgerEntry[]>(() => db.getInitialLedger());
  const [orders, setOrders] = useState<Order[]>(() => db.getInitialOrders());
  const [fulfilments, setFulfilments] = useState<Fulfilment[]>(() => db.getInitialFulfilments());
  const [invoices, setInvoices] = useState<Invoice[]>(() => db.getInitialInvoices());
  const [deliveryChallans, setDeliveryChallans] = useState<DeliveryChallan[]>(() => db.getInitialDeliveryChallans());
  const [purchases, setPurchases] = useState<Purchase[]>(() => db.getInitialPurchases());
  const [payments, setPayments] = useState<Payment[]>(() => db.getInitialPayments());
  const [salesReturns, setSalesReturns] = useState<SalesReturn[]>(() => db.getInitialSalesReturns());
  const [purchaseReturns, setPurchaseReturns] = useState<PurchaseReturn[]>([]);
  const [auditLogs, setAuditLogs] = useState<BillingRateAuditLog[]>(() => db.getInitialAuditLogs());
  const [invoiceAuditLogs, setInvoiceAuditLogs] = useState<InvoiceAuditLog[]>(() => db.getInitialInvoiceAuditLogs());
  const [itemActivityLogs, setItemActivityLogs] = useState<ItemActivityLog[]>(() => db.getInitialItemActivityLogs());
  const [vyaparImports, setVyaparImports] = useState<VyaparImportBatch[]>(() => db.getInitialVyaparImports());
  const [cashFlowTransactions, setCashFlowTransactions] = useState<CashFlowTransaction[]>(() => db.getCashFlowTransactions());
  const [companyOpeningBalance, setCompanyOpeningBalance] = useState<CompanyOpeningBalance>(() => db.getCompanyOpeningBalance());

  // Shop balance always comes from its bills, payments and credit notes,
  // never from a stored number that another device may have overwritten.
  const retailers = useMemo<Retailer[]>(() => {
    const bal = computeRetailerBalances(retailersRaw, invoices, payments, salesReturns, products);
    return retailersRaw.map(r => {
      const b = bal.get(r.id) ?? 0;
      return r.outstanding === b ? r : { ...r, outstanding: b, outstanding_balance: b, current_balance: b } as Retailer;
    });
  }, [retailersRaw, invoices, payments, salesReturns, products]);

  // persistent cart states
  const [retailerCart, setRetailerCart] = useState<{ [prodId: string]: number }>({});
  const [salespersonCart, setSalespersonCart] = useState<{ [prodId: string]: { quantity: number; discount: number } }>({});

  const loadData = useCallback(() => {
    const activeId = db.getActiveBusinessCompanyId();
    setActiveCompanyId(activeId);
    setActiveCompany(db.getActiveBusinessCompany());
    setAuthorizedCompanies([...db.getUserAuthorizedBusinesses()]);
    setGodowns([...db.getGodowns(activeId)]);
    setStockTransfers([...db.getStockTransfers(activeId)]);
    setProfiles([...db.getProfiles()]);
    setCompanies([...db.getCompanies()]);
    setSuppliers([...db.getSuppliers(activeId)]);
    setRetailers([...db.getRetailers(activeId)]);
    setProducts([...db.getProducts(activeId)]);
    setCategories([...db.getCategories(activeId)]);
    setProductCategoriesState([...db.getProductCategories(activeId)]);
    setInventory([...db.getInventory(activeId)]);
    setBatches([...db.getBatches(activeId)]);
    setLedger([...db.getLedger(activeId)]);
    setOrders([...db.getOrders(activeId)]);
    setFulfilments([...db.getFulfilments(activeId)]);
    setInvoices([...db.getInvoices(activeId)]);
    setDeliveryChallans([...db.getDeliveryChallans(activeId)]);
    setPurchases([...db.getPurchases(activeId)]);
    setPayments([...db.getPayments(activeId)]);
    setSalesReturns([...db.getSalesReturns(activeId)]);
    setPurchaseReturns([...db.getPurchaseReturns(activeId)]);
    setAuditLogs([...db.getBillingRateAuditLogs(activeId)]);
    setInvoiceAuditLogs([...db.getInvoiceAuditLogs(undefined, activeId)]);
    setItemActivityLogs([...db.getItemActivityLogs(undefined, activeId)]);
    setVyaparImports([...db.getVyaparImports(activeId)]);
    setCashFlowTransactions([...db.getCashFlowTransactions(activeId)]);
    setCompanyOpeningBalance(db.getCompanyOpeningBalance(activeId));
    {
      // Cloud se login hue user ko "guest" se overwrite na karein
      const dbUser = db.getCurrentUser();
      setCurrentUserState((prev) => (dbUser.id ? dbUser : prev && prev.id ? prev : dbUser));
    }
  }, []);

  // Cross-tab / Cross-portal Real-time Synchronization Engine
  useEffect(() => {
    // 0. Device cache (IndexedDB) load karo taaki app jaldi khule. Asli data cloud se aata hai
    //    (startCloudSession neeche wale effect me, login ke baad).
    db.initIndexedDB().then(() => {
      loadData();
      setIsLocalCacheReady(true);
    });

    loadData();

    // 1. Storage Event Listener (triggers across browser tabs when localStorage changes)
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key && e.key.startsWith('fmcg_')) {
        loadData();
      }
    };
    window.addEventListener('storage', handleStorageChange);

    // 2. BroadcastChannel Listener (instant cross-window / cross-component sync)
    let syncChannel: BroadcastChannel | null = null;
    try {
      if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
        syncChannel = new BroadcastChannel('saifee_erp_sync');
        syncChannel.onmessage = (event) => {
          if (event.data?.type === 'DB_STATE_CHANGED') {
            loadData();
          }
        };
      }
    } catch {
      // ignore
    }

    // 3. Cloud-only storage status
    const unsubStatus = subscribeCloudStatus((status) => {
      setCloudStatus(status);
    });

    return () => {
      window.removeEventListener('storage', handleStorageChange);
      if (syncChannel) {
        syncChannel.close();
      }
      unsubStatus();
    };
  }, [loadData]);

  // Server-Side Session Verification & Hydration Effect
  useEffect(() => {
    let isMounted = true;

    async function hydrateSession() {
      try {
        // 1. Try server-side verification via secure HTTP-only cookie
        const res = await fetch('/api/auth/me');
        if (res.ok) {
          const data = await res.json();
          if (data.authenticated && data.user) {
            if (isMounted) {
              ensureLocalProfile(data.user);
              db.setCurrentUser(data.user.id);
              setCurrentUserState(data.user);
              setSessionBusinessId(data.user.business_id || null);
              setIsAuthenticated(true);
              setIsAuthLoading(false);
              try {
                localStorage.setItem('fmcg_cached_session', JSON.stringify({
                  user: data.user,
                  savedAt: Date.now()
                }));
              } catch {}
            }
            return;
          }
          // Server clearly said "not signed in" (expired or logged out): never fall back to the cached session
          try { localStorage.removeItem('fmcg_cached_session'); } catch {}
          if (isMounted) {
            db.setCurrentUser('');
            setCurrentUserState(db.getInitialCurrentUser());
            setIsAuthenticated(false);
            setIsAuthLoading(false);
          }
          return;
        }
      } catch (netErr) {
        // Device is offline or network error occurred
      }

      // 2. Offline Fallback: Check if device has a previously verified session
      try {
        const cachedRaw = typeof localStorage !== 'undefined' ? localStorage.getItem('fmcg_cached_session') : null;
        if (cachedRaw) {
          const cached = JSON.parse(cachedRaw);
          if (cached?.user?.id) {
            if (isMounted) {
              ensureLocalProfile(cached.user);
              db.setCurrentUser(cached.user.id);
              setCurrentUserState(cached.user);
              setSessionBusinessId(cached.user.business_id || null);
              setIsAuthenticated(true);
              setIsAuthLoading(false);
            }
            return;
          }
        }
      } catch {}

      // 3. Unauthenticated State: Do NOT silently default to Distributor Admin
      if (isMounted) {
        db.setCurrentUser('');
        setCurrentUserState(db.getInitialCurrentUser());
        setIsAuthenticated(false);
        setIsAuthLoading(false);
      }
    }

    hydrateSession();

    return () => {
      isMounted = false;
    };
  }, []);

  const logout = useCallback(async () => {
    // Jo changes abhi cloud tak nahi pahunche, pehle unhe save karne ki koshish
    if (getPendingCount() > 0) {
      const saved = await waitForCloudSave(10000);
      if (!saved && typeof window !== 'undefined') {
        const goAhead = window.confirm(
          `${getPendingCount()} change(s) have not been saved to the cloud yet. Please check your internet connection.\n\n` +
          'If you log out now, they will stay on this device and be saved the next time you log in.\nLog out anyway?'
        );
        if (!goAhead) return;
      }
    }
    stopCloudSession();

    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {}

    try {
      localStorage.removeItem('fmcg_cached_session');
      localStorage.removeItem('saifee_remembered_mobile');
      localStorage.removeItem('fmcg_last_route_v1');
      localStorage.removeItem('fmcg_counter_sale_draft_v1');
      localStorage.removeItem('fmcg_counter_sale_open_v1');
    } catch {}

    db.setCurrentUser('');
    setCurrentUserState(db.getInitialCurrentUser());
    setIsAuthenticated(false);
    setRetailerCart({});
    setSalespersonCart({});
    if (typeof window !== 'undefined') {
      window.location.href = '/';
    }
  }, []);

  const switchCompany = useCallback(async (companyId: string) => {
    setIsSwitchingCompany(true);
    // Purani company ke pending changes pehle cloud me
    await waitForCloudSave(10000);
    db.setActiveBusinessCompanyId(companyId);
    setActiveCompanyId(companyId);
    setActiveCompany(db.getActiveBusinessCompany());
    // Clear in-memory carts for clean separation between companies
    setRetailerCart({});
    setSalespersonCart({});
    loadData();
    // Nayi company ka data cloud se lao
    setCloudRestartKey((k) => k + 1);
    setTimeout(() => {
      setIsSwitchingCompany(false);
    }, 250);
  }, [loadData]);

  const createBusinessCompany = (data: Parameters<typeof db.createBusinessCompany>[0]) => {
    const res = db.createBusinessCompany(data);
    loadData();
    refreshState();
    return res;
  };

  const updateBusinessCompany = (id: string, updates: Parameters<typeof db.updateBusinessCompany>[1]) => {
    const res = db.updateBusinessCompany(id, updates);
    loadData();
    refreshState();
    return res;
  };

  const refreshState = () => {
    loadData();
    try {
      if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
        const channel = new BroadcastChannel('saifee_erp_sync');
        channel.postMessage({ type: 'DB_STATE_CHANGED', timestamp: Date.now() });
        channel.close();
      }
    } catch {
      // ignore
    }
    // Cloud save: har saveStore khud turant cloud me bhejta hai (cloudWriteThrough)
  };

  const syncWithCloud = useCallback(async () => {
    // 1. Pending changes cloud me
    const saved = await flushOutbox();
    // 2. Doosre devices ke changes + master tables (products etc.) refresh
    let pulled = await pullCloudChanges();
    pulled += await refreshMasterTables();
    loadData();
    const pending = getPendingCount();
    if (!saved && pending > 0) {
      throw new Error(`${pending} change(s) could not be saved to the cloud. ${getCloudStatus().message}`);
    }
    return {
      action: pulled > 0 ? 'pulled' : 'synced',
      message: pulled > 0 ? `${pulled} new change(s) loaded from the cloud` : 'Everything is up to date with the cloud'
    };
  }, [loadData]);

  // Login ke baad (aur company badalne par): cloud se data lao, phir har change cloud me save
  useEffect(() => {
    if (!isAuthenticated || !isLocalCacheReady) return;
    let cancelled = false;
    const activeBiz = db.getActiveBusinessCompanyId();
    const isRetailerLogin = currentUser?.role === 'retailer' || String(currentUser?.profile_type || '').toUpperCase() === 'RETAILER';
    startCloudSession({
      businessId: activeBiz,
      sessionBusinessId,
      onDataChanged: () => loadData(),
      retailerId: isRetailerLogin ? (currentUser?.retailer_id || '__no_retailer__') : null
    }).then((ok) => {
      if (ok && !cancelled && !isRetailerLogin) {
        // Ek baar: purane retailers ka galat default state (Maharashtra 27) theek karo
        const locationFixed = db.fixCompanyLocationDefaults(activeBiz);
        const fixed = db.fixLegacyRetailerStateCodes(activeBiz);
        if (locationFixed) loadData();
        if (fixed > 0) {
          console.info(`[GST] Updated the state code of ${fixed} retailer(s) to the home state.`);
          loadData();
        }
      }
      if (cancelled || ok) return;
      // Is company ka access nahi mila: apni login wali company par wapas
      const st = getCloudStatus();
      if (sessionBusinessId && activeBiz !== sessionBusinessId && /access/i.test(st.error || st.message)) {
        db.setActiveBusinessCompanyId(sessionBusinessId);
        loadData();
        setCloudRestartKey((k) => k + 1);
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, isLocalCacheReady, sessionBusinessId, cloudRestartKey, loadData, currentUser?.id]);

  const retryCloudConnection = useCallback(() => {
    setCloudRestartKey((k) => k + 1);
  }, []);

  const forcePushToCloud = useCallback(async () => {
    const snap = db.exportFullDatabaseBackup();
    const ts = await pushCloudSnapshot(snap);
    return ts;
  }, []);

  const forcePullFromCloud = useCallback(async () => {
    const remote = await fetchCloudSnapshot({ forceRefresh: true });
    if (remote?.snapshot) {
      db.restoreFullDatabaseBackup(remote.snapshot);
      loadData();
    }
  }, [loadData]);

  const setCurrentUser = (id: string, profile?: Profile) => {
    if (profile) ensureLocalProfile(profile);
    db.setCurrentUser(id);
    const u = db.getCurrentUser();
    setCurrentUserState(u);
    const bizOfUser = (profile as any)?.business_id || (u as any)?.business_id || null;
    if (bizOfUser) setSessionBusinessId(bizOfUser);
    setIsAuthenticated(Boolean(u.id && u.id !== ''));
    // Clear carts on user account switch to prevent cross-session cart bleeding
    setRetailerCart({});
    setSalespersonCart({});
  };

  const getLastBillingRates = (retailerId: string, productId: string, tradingUnit?: string, limit: number = 5, companyId?: string) => {
    return db.getLastBillingRates(retailerId, productId, tradingUnit, limit, companyId || activeCompany?.id);
  };

  const getAllRetailersLastBillingRates = (productId: string, tradingUnit?: string, limit: number = 5, companyId?: string) => {
    return db.getAllRetailersLastBillingRates(productId, tradingUnit, limit, companyId || activeCompany?.id);
  };

  const getFifoBatchSuggestions = (productId: string, requiredQty: number, selectedGodown?: string, targetMrp?: number) => {
    return db.getFifoBatchSuggestions(productId, requiredQty, selectedGodown, targetMrp);
  };

  const saveBillingRateAuditLog = (log: Omit<BillingRateAuditLog, 'id' | 'created_at'>) => {
    const res = db.saveBillingRateAuditLog(log);
    refreshState();
    return res;
  };

  const getBillingRateAuditLogs = () => {
    return db.getBillingRateAuditLogs();
  };

  const getInvoiceAuditLogs = (invoiceId?: string) => {
    return db.getInvoiceAuditLogs(invoiceId);
  };

  const updateInvoice = (
    invoiceId: string,
    updatedData: {
      date?: string;
      place_of_supply?: string;
      items: InvoiceItem[];
      paid_amount?: number;
    },
    reason: string,
    adminUser?: { id: string; name: string }
  ) => {
    const res = db.updateInvoice(invoiceId, updatedData, reason, adminUser);
    refreshState();
    return res;
  };

  const updateFulfilmentItemManualRate = (
    fulfilmentId: string,
    fulfilmentItemId: string,
    manualRate: number | null | undefined,
    reason?: string
  ) => {
    const res = db.updateFulfilmentItemManualRate(fulfilmentId, fulfilmentItemId, manualRate, reason);
    refreshState();
    return res;
  };

  // Direct Order Workflow Methods
  const updateOrderStatus = (orderId: string, status: Order['status'], notes?: string) => {
    const res = db.updateOrderStatus(orderId, status, notes);
    refreshState();
    return res;
  };

  const cancelOrder = (orderId: string, reason?: string, userPayload?: { id: string; name: string }) => {
    const user = userPayload || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.cancelOrder(orderId, reason, user);
    refreshState();
    return res;
  };

  const updateOrder = (orderId: string, updates: { notes?: string; items?: OrderItem[] }, userPayload?: { id: string; name: string }) => {
    const user = userPayload || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.updateOrder(orderId, updates, user);
    refreshState();
    return res;
  };

  const addOrderItemToOrder = (
    orderId: string,
    itemData: {
      productId: string;
      selectedMrp?: number;
      pieceQty?: number;
      cartonQty: number;
      looseQty?: number;
      unitRate?: number;
      notes?: string;
    },
    adminUser?: { id: string; name: string }
  ) => {
    const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.addOrderItemToOrder(orderId, itemData, user);
    refreshState();
    return res;
  };

  const shortCloseBackorderItem = (
    orderId: string,
    itemId: string,
    reason: string,
    adminUser?: { id: string; name: string }
  ) => {
    const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.shortCloseBackorderItem(orderId, itemId, reason, user);
    refreshState();
    return res;
  };

  const splitOrderAndCreateBackorder = (
    orderId: string,
    packedItems: {
      itemId: string;
      packedQty: number;
      reason?: string;
    }[],
    adminUser?: { id: string; name: string }
  ) => {
    const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.splitOrderAndCreateBackorder(orderId, packedItems, user);
    refreshState();
    return res;
  };

  const saveConsolidatedRetailerPacking = (
    retailerId: string,
    orderIds: string[],
    backorderIds: string[],
    packedAllocationsBySku: {
      productId: string;
      totalPackedQty: number;
      reason?: string;
    }[],
    adminUser?: { id: string; name: string }
  ) => {
    const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.saveConsolidatedRetailerPacking(retailerId, orderIds, backorderIds, packedAllocationsBySku, user);
    refreshState();
    return res;
  };

  const updateOrderFinancialOverrides = (
    orderId: string,
    itemOverrides: {
      itemId: string;
      billedQty?: number;
      rate?: number;
      discount?: number;
      reason?: string;
    }[],
    adminUser?: { id: string; name: string }
  ) => {
    const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.updateOrderFinancialOverrides(orderId, itemOverrides, user);
    refreshState();
    return res;
  };

  const mergeBackorderIntoNewOrder = (
    retailerId: string,
    sourceOrderIds: string[],
    adminUser?: { id: string; name: string }
  ) => {
    const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.mergeBackorderIntoNewOrder(retailerId, sourceOrderIds, user);
    refreshState();
    return res;
  };

  const cancelBackorder = (
    orderId: string,
    reason: string,
    adminUser?: { id: string; name: string }
  ) => {
    const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.cancelBackorder(orderId, reason, user);
    refreshState();
    return res;
  };

  const confirmOrderQuantities = (orderId: string, itemConfirms: { itemId: string; confirmedQty: number }[]) => {
    const res = db.confirmOrderQuantities(orderId, itemConfirms);
    refreshState();
    return res;
  };

  const allocateAndPackOrder = (
    orderId: string,
    allocations: {
      orderItemId: string;
      batchAllocations: BatchAllocation[];
    }[]
  ) => {
    const res = db.allocateAndPackOrder(orderId, allocations);
    refreshState();
    return res;
  };

  const dispatchOrder = (
    orderId: string,
    dispatchInfo?: {
      transportMode?: string;
      vehicleNumber?: string;
      deliveryPerson?: string;
      notes?: string;
      dispatchDate?: string;
      dispatchGodown?: string;
      generateChallan?: boolean;
    },
    adminUser?: { id: string; name: string }
  ) => {
    const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.dispatchOrder(orderId, dispatchInfo, user);
    refreshState();
    return res;
  };

  const dispatchRetailerPackingLot = (
    lotData: {
      retailerId: string;
      sourceOrderIds: string[];
      items: {
        originOrderId: string;
        originItemId: string;
        productId: string;
        productName: string;
        sku: string;
        mrp: number;
        unitsPerPack: number;
        tradingUnit: string;
        baseUnit: string;
        orderedCartons: number;
        orderedLoose?: number;
        packedCartons: number;
        packedLoose?: number;
        unitRate: number;
        purchaseCost: number;
        hsn?: string;
      }[];
    },
    dispatchInfo?: {
      transportMode?: string;
      vehicleNumber?: string;
      deliveryPerson?: string;
      notes?: string;
      dispatchDate?: string;
      generateChallan?: boolean;
    },
    adminUser?: { id: string; name: string }
  ) => {
    const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.dispatchRetailerPackingLot(lotData, dispatchInfo, user);
    refreshState();
    return res;
  };

  const saveLotPackingProgress = (
    lotData: {
      retailerId: string;
      sourceOrderIds: string[];
      items: {
        originOrderId: string;
        originItemId: string;
        productId: string;
        packedPieces: number;
        packedCartons?: number;
        packedLoose?: number;
        unitRate?: number;
        notes?: string;
      }[];
      markAsSealed?: boolean;
    },
    adminUser?: { id: string; name: string }
  ) => {
    const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.saveLotPackingProgress(lotData, user);
    refreshState();
    return res;
  };

  const continuePackingPendingItems = (
    lotData: {
      retailerId: string;
      items: {
        originOrderId: string;
        originItemId: string;
        productId: string;
        newlyPackedPieces: number;
        newlyPackedCartons?: number;
        newlyPackedLoose?: number;
        unitRate?: number;
        notes?: string;
      }[];
    },
    packerUser?: { id: string; name: string }
  ) => {
    const user = packerUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.continuePackingPendingItems(lotData, user);
    refreshState();
    return res;
  };

  const generateInvoiceForPackedLot = (
    lotData: {
      retailerId: string;
      sourceOrderIds: string[];
      items: {
        originOrderId: string;
        originItemId: string;
        productId: string;
        productName?: string;
        sku?: string;
        mrp?: number;
        unitsPerPack?: number;
        tradingUnit?: string;
        baseUnit?: string;
        packedCartons: number;
        packedLoose?: number;
        packedPieces?: number;
        unitRate: number;
        flatDiscount?: number;
        purchaseCost?: number;
        hsn?: string;
      }[];
    },
    billingInfo: {
      date?: string;
      notes?: string;
      paymentMode?: string;
      amountReceived?: number;
      paymentReference?: string;
      bankName?: string;
      generateChallan?: boolean;
    } = {},
    billerUser?: { id: string; name: string }
  ) => {
    const user = billerUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.generateInvoiceForPackedLot(lotData, billingInfo, user);
    refreshState();
    return res;
  };

  const completeOrder = (orderId: string, adminUser?: { id: string; name: string }) => {
    const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.completeOrder(orderId, user);
    refreshState();
    return res;
  };

  const recordOrderPayment = (
    orderId: string,
    invoiceId: string,
    amount: number,
    method: Payment['method'],
    refNumber?: string,
    notes?: string,
    adminUser?: { id: string; name: string }
  ) => {
    const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.recordOrderPayment(orderId, invoiceId, amount, method, refNumber, notes, user);
    refreshState();
    return res;
  };

  const getDeliveryChallans = () => {
    return db.getDeliveryChallans();
  };

  const getDeliveryChallanByOrderId = (orderId: string) => {
    return db.getDeliveryChallanByOrderId(orderId);
  };

  const getDeliveryChallanById = (challanId: string) => {
    return db.getDeliveryChallanById(challanId);
  };

  const placeOrder = (orderData: Omit<Order, 'id' | 'order_number' | 'status' | 'order_date'>) => {
    const res = db.createOrder(orderData);
    refreshState();
    return res;
  };

  const deleteOrder = (orderId: string) => {
    const res = db.deleteOrder(orderId);
    refreshState();
    return res;
  };

  const removeOrderItem = (orderId: string, itemId: string) => {
    const res = db.removeOrderItem(orderId, itemId);
    refreshState();
    return res;
  };

  const updateOrderItemQuantity = (orderId: string, itemId: string, cartonQty: number, looseQty: number) => {
    const res = db.updateOrderItemQuantity(orderId, itemId, cartonQty, looseQty);
    refreshState();
    return res;
  };

  const consolidateOrders = (retailerId: string, orderIds: string[]) => {
    const res = db.consolidateRetailerOrders(retailerId, orderIds);
    refreshState();
    return res;
  };

  const getOrCreateActiveFulfilment = (retailerId: string) => {
    const res = db.getOrCreateActiveFulfilment(retailerId);
    refreshState();
    return res;
  };

  const confirmConsolidation = (
    fulfilmentId: string,
    itemConfirms: {
      itemId: string;
      confirmedQty: number;
      manualRate?: number | null;
      rateReason?: string;
      discount?: number;
      cartonRate?: number;
      looseRate?: number;
      cartonDiscount?: number;
      looseDiscount?: number;
    }[]
  ) => {
    const res = db.confirmFulfilment(fulfilmentId, itemConfirms);
    refreshState();
    return res;
  };

  const packConsolidation = (
    fulfilmentId: string,
    itemsWithAllocations: {
      fulfilmentItemId: string;
      batch_allocations: BatchAllocation[];
    }[]
  ) => {
    const res = db.packFulfilment(fulfilmentId, itemsWithAllocations);
    refreshState();
    return res;
  };

  const dispatchConsolidation = (
    fulfilmentId: string,
    dispatchInfo?: {
      transportMode?: string;
      vehicleNumber?: string;
      deliveryPerson?: string;
      notes?: string;
      dispatchDate?: string;
      dispatchGodown?: string;
    }
  ) => {
    const res = db.dispatchFulfilment(fulfilmentId, dispatchInfo);
    refreshState();
    return res;
  };

  const deliverConsolidation = (fulfilmentId: string) => {
    const res = db.deliverFulfilment(fulfilmentId);
    refreshState();
    return res;
  };

  const cancelConsolidation = (fulfilmentId: string) => {
    const res = db.cancelFulfilment(fulfilmentId);
    refreshState();
    return res;
  };
  const updateOrderItemRate = (
    orderId: string,
    itemId: string,
    newRate: number,
    flatDiscount: number = 0,
    reason: string = 'Admin Approved Rate Override',
    adminUser?: { id: string; name: string }
  ) => {
    const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.updateOrderItemRate(orderId, itemId, newRate, flatDiscount, reason, user);
    refreshState();
    return res;
  };

  const fullyConfirmOrder = (orderId: string, adminUser?: { id: string; name: string }) => {
    const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.fullyConfirmOrder(orderId, user);
    refreshState();
    return res;
  };

  const confirmOrder = (
    orderId: string,
    itemConfirms: { itemId: string; confirmedCartons?: number; confirmedQty?: number; pendingReason?: string }[],
    adminUser?: { id: string; name: string }
  ) => {
    const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.confirmOrder(orderId, itemConfirms, user);
    refreshState();
    return res;
  };

  const clearAllOrders = useCallback(() => {
    allowBulkDeleteFor();
    db.clearAllOrders();
    refreshState();
  }, [refreshState]);

  const clearDummyOrders = useCallback(() => {
    allowBulkDeleteFor();
    const res = db.clearDummyOrders();
    refreshState();
    return res;
  }, [refreshState]);

  const updateOrderItemFulfillment = (
    orderId: string,
    itemId: string,
    data: {
      confirmed_qty?: number;
      pending_reason?: string;
      cancel_qty?: number;
      cancel_reason?: string;
      backordered?: boolean;
    },
    adminUser?: { id: string; name: string }
  ) => {
    const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.updateOrderItemFulfillment(orderId, itemId, data, user);
    refreshState();
    return res;
  };

  const cancelOrderItemQuantity = (
    orderId: string,
    itemId: string,
    cancelQty: number,
    cancelReason: string,
    adminUser?: { id: string; name: string }
  ) => {
    const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
    const res = db.cancelOrderItemQuantity(orderId, itemId, cancelQty, cancelReason, user);
    refreshState();
    return res;
  };

  const fulfilPendingItem = (orderId: string, orderItemId: string, confirmedQty: number) => {
    const res = db.fulfilPendingItem(orderId, orderItemId, confirmedQty);
    refreshState();
    return res;
  };

  const cancelPendingItem = (orderId: string, orderItemId: string, quantityToCancel: number, reason: string) => {
    const res = db.cancelPendingItem(orderId, orderItemId, quantityToCancel, reason);
    refreshState();
    return res;
  };

  const makeCounterSale = (
    retailerId: string,
    items: {
      productId: string;
      quantity?: number;
      cartonQty?: number;
      looseQty?: number;
      discount?: number;
      cartonDiscount?: number;
      looseDiscount?: number;
    }[],
    paymentMethod: 'Cash' | 'UPI' | 'Bank Transfer' | 'Cheque' | 'Credit' | 'Other'
  ) => {
    const res = db.createCounterSale(retailerId, items, paymentMethod);
    refreshState();
    return res;
  };

  const makePurchase = (purchaseData: Omit<Purchase, 'id' | 'status' | 'created_at'>) => {
    const res = db.confirmPurchase(purchaseData);
    refreshState();
    return res;
  };

  const deletePurchase = (purchaseId: string) => {
    const res = db.deletePurchase(purchaseId);
    refreshState();
    return res;
  };

  const updatePurchase = (purchaseId: string, updatedData: Partial<Purchase>) => {
    const res = db.updatePurchase(purchaseId, updatedData);
    refreshState();
    return res;
  };

  const payInvoice = (retailerId: string, amount: number, method: Payment['method'], refNum?: string, notes?: string) => {
    const res = db.recordPayment(retailerId, amount, method, refNum, notes);
    refreshState();
    return res;
  };

  const createDirectSalesReturn = (data: Parameters<typeof db.createDirectSalesReturn>[0]) => {
    const res = db.createDirectSalesReturn(data);
    refreshState();
    return res;
  };

  const returnSales = (
    invoiceId: string,
    items: {
      productId: string;
      quantity?: number;
      cartonQty?: number;
      looseQty?: number;
      tradingUnit?: 'Box' | 'Carton' | string;
      condition: 'Sellable' | 'Damaged';
    }[],
    reason: string
  ) => {
    const res = db.processSalesReturn(invoiceId, items, reason);
    refreshState();
    return res;
  };

  const createSupplier = (name: string, gstin: string, address: string) => {
    const res = db.createSupplier(name, gstin, address);
    // Timestamp lagao taaki cloud sync is naye supplier ko pehchan kar push kare
    try {
      const nowIso = new Date().toISOString();
      const stamped = db.getSuppliers().map((sp) =>
        sp.id === res.id ? ({ ...sp, created_at: nowIso, updated_at: nowIso } as typeof sp) : sp
      );
      db.saveSuppliers(stamped);
    } catch {}
    refreshState();
    return res;
  };

  const createDebitNote = (data: Parameters<typeof db.createDebitNote>[0]) => {
    const user = currentUser ? { id: currentUser.id, name: currentUser.name } : undefined;
    const res = db.createDebitNote(data, user);
    refreshState();
    return res;
  };

  const saveParty = (data: Parameters<typeof db.saveParty>[0]) => {
    const res = db.saveParty(data);
    refreshState();
    return res;
  };

  const importParties = (rows: Parameters<typeof db.importParties>[0]) => {
    const res = db.importParties(rows);
    if (res.added > 0) refreshState();
    return res;
  };

  // Old suppliers become parties (once, when the cloud data is loaded; safe to repeat)
  const partySyncTried = React.useRef('');
  useEffect(() => {
    if (cloudStatus.state !== 'ready' || !isAuthenticated) return;
    if (!(currentUser?.role === 'admin' || (currentUser as any)?.profile_type === 'ADMIN')) return;
    const ids = new Set(retailersRaw.map(r => r.id));
    const supIds = new Set(suppliers.map(sp => sp.id));
    const missingParties = suppliers.filter(sp => !sp.party_id || !ids.has(sp.party_id)).map(sp => sp.id);
    // Vyapar style: every party can be picked in purchases, so each party needs a supplier record
    const missingSuppliers = retailersRaw
      .filter(r => !isWalkInRetailerId(r.id) && (r as any).approval_status !== 'rejected' && (!r.linked_supplier_id || !supIds.has(r.linked_supplier_id)))
      .map(r => r.id);
    const missing = [...missingParties, '|', ...missingSuppliers].sort().join(',');
    if ((missingParties.length === 0 && missingSuppliers.length === 0) || partySyncTried.current === missing) return;
    partySyncTried.current = missing; // try each set of unlinked records once
    try {
      if (missingParties.length) db.syncSupplierParties();
      db.syncPartySuppliers();
      refreshState();
    } catch (e) {
      console.warn('Supplier parties could not be added:', e);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cloudStatus.state, isAuthenticated, currentUser?.id, suppliers, retailersRaw]);

  const createCompany = (name: string, code?: string) => {
    const res = db.createCompany(name, code);
    loadData();
    refreshState();
    return res;
  };

  const createProduct = (...args: Parameters<typeof db.createProduct>) => {
    const res = db.createProduct(...args);
    refreshState();
    return res;
  };

  const createFullProduct = (productData: Parameters<typeof db.createFullProduct>[0]) => {
    const res = db.createFullProduct(productData);
    refreshState();
    return res;
  };

  const createProductVariant = (parentProductId: string, variantData: Parameters<typeof db.createProductVariant>[1]) => {
    const res = db.createProductVariant(parentProductId, variantData);
    refreshState();
    return res;
  };

  const createRetailer = (data: Parameters<typeof db.createRetailer>[0]) => {
    const res = db.createRetailer(data);
    refreshState();
    return res;
  };

  const updateRetailer = (id: string, updates: Partial<Retailer>) => {
    const res = db.updateRetailer(id, updates);
    refreshState();
    return res;
  };

  // Bulk Update sheet: every edited cell saved in one go, screen refreshed once
  const bulkUpdateMasters = (changes: Parameters<typeof db.bulkUpdateMasters>[0]) => {
    const res = db.bulkUpdateMasters(changes);
    refreshState();
    return res;
  };

  const updateRetailerCreditLimit = (id: string, limit: number) => {
    const rets = db.getRetailers();
    const ret = rets.find(r => r.id === id);
    if (ret) {
      ret.credit_limit = limit;
      ret.updated_at = new Date().toISOString();
      db.saveRetailers(rets);
      refreshState();
    }
  };

  const createRetailerProfile = (data: Parameters<typeof db.createRetailerProfile>[0]) => {
    const res = db.createRetailerProfile(data);
    refreshState();
    saveProfileToCloud(res.profile, { password: data.password, rollbackOnFail: true }, refreshState);
    return res;
  };

  const createSalespersonProfile = (data: Parameters<typeof db.createSalespersonProfile>[0]) => {
    const res = db.createSalespersonProfile(data);
    refreshState();
    saveProfileToCloud(res, { password: data.password, rollbackOnFail: true }, refreshState);
    return res;
  };

  const updateSalespersonProfile = (id: string, updates: Parameters<typeof db.updateSalespersonProfile>[1]) => {
    const res = db.updateSalespersonProfile(id, updates);
    refreshState();
    saveProfileToCloud(res, { password: updates?.password }, refreshState);
    return res;
  };

  const createStaffProfile = (data: Parameters<typeof db.createStaffProfile>[0]) => {
    const res = db.createStaffProfile(data);
    refreshState();
    saveProfileToCloud(res, { password: data.password, rollbackOnFail: true }, refreshState);
    return res;
  };

  const updateStaffProfile = (id: string, updates: Parameters<typeof db.updateStaffProfile>[1]) => {
    const res = db.updateStaffProfile(id, updates);
    refreshState();
    saveProfileToCloud(res, { password: updates?.password }, refreshState);
    return res;
  };

  const updateRetailerProfile = (retailerId: string, updates: Parameters<typeof db.updateRetailerProfile>[1]) => {
    const res = db.updateRetailerProfile(retailerId, updates);
    refreshState();
    saveProfileToCloud(res?.profile, { password: updates?.password }, refreshState);
    return res;
  };

  const resetProfilePassword = (profileId: string, newPassword: string) => {
    const res = db.resetProfilePassword(profileId, newPassword);
    refreshState();
    if (res) {
      const target = db.getProfiles().find((p) => p.id === profileId || p.retailer_id === profileId);
      saveProfileToCloud(target, { password: newPassword }, refreshState);
    }
    return res;
  };

  const toggleProfileStatus = (profileId: string, forcedStatus?: boolean) => {
    const res = db.toggleProfileStatus(profileId, forcedStatus);
    refreshState();
    saveProfileToCloud(res, {}, refreshState);
    return res;
  };

  const deleteProfilePermanently = async (target: { profileId?: string; retailerId?: string; removeShop?: boolean }) => {
    try {
      const res = await fetch('/api/admin/profiles/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ profile_id: target.profileId || undefined, retailer_id: target.retailerId || undefined, remove_shop: !!target.removeShop })
      });
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok || !data.success) {
        return { ok: false, message: data.error || `Could not delete (HTTP ${res.status}).` };
      }
      // Remove from this device right away (other devices drop it on their next check)
      const gone = new Set<string>(Array.isArray(data.deletedProfileIds) ? data.deletedProfileIds : []);
      if (gone.size > 0) {
        try { db.saveProfiles(db.getProfiles().filter(p => !gone.has(p.id))); } catch {}
      }
      if (data.shopRemoved && data.retailerId) {
        try {
          const biz = db.getActiveBusinessCompanyId();
          db.saveRetailers(db.getRetailers(biz).filter(r => r.id !== data.retailerId), biz);
        } catch {}
      }
      refreshState();
      const msg = data.shopRemoved
        ? 'Login and shop deleted permanently.'
        : data.shopKeptReason || 'Login deleted permanently.';
      return { ok: true, message: msg, shopRemoved: !!data.shopRemoved };
    } catch (e: any) {
      return { ok: false, message: e?.message || 'No internet connection. Please try again.' };
    }
  };

  const updateProfile = (id: string, updates: Partial<Profile>) => {
    const res = db.updateProfile(id, updates);
    refreshState();
    return res;
  };

  // Category Management & Multi-Category Assignments
  const createCategory = (name: string, description?: string, active: boolean = true) => {
    const res = db.createCategory(name, description, active);
    refreshState();
    return res;
  };

  const updateCategory = (id: string, data: { name?: string; description?: string; active?: boolean }) => {
    const res = db.updateCategory(id, data);
    refreshState();
    return res;
  };

  const toggleCategoryStatus = (id: string) => {
    const res = db.toggleCategoryStatus(id);
    refreshState();
    return res;
  };

  const deleteCategory = (id: string) => {
    const res = db.deleteCategory(id);
    refreshState();
    return res;
  };

  const assignCategoriesToProduct = (productId: string, categoryIds: string[]) => {
    const res = db.assignCategoriesToProduct(productId, categoryIds);
    refreshState();
    return res;
  };

  const removeCategoryFromProduct = (productId: string, categoryId: string) => {
    const res = db.removeCategoryFromProduct(productId, categoryId);
    refreshState();
    return res;
  };

  const setProductCategories = (productId: string, categoryIds: string[]) => {
    const res = db.setProductCategories(productId, categoryIds);
    refreshState();
    return res;
  };

  const bulkAddCategoriesToProducts = (productIds: string[], categoryIds: string[]) => {
    db.bulkAddCategoriesToProducts(productIds, categoryIds);
    refreshState();
  };

  const bulkReplaceCategoriesForProducts = (productIds: string[], categoryIds: string[]) => {
    db.bulkReplaceCategoriesForProducts(productIds, categoryIds);
    refreshState();
  };

  const bulkRemoveCategoriesFromProducts = (productIds: string[], categoryIds: string[]) => {
    db.bulkRemoveCategoriesFromProducts(productIds, categoryIds);
    refreshState();
  };

  const bulkRemoveProductsFromCategory = (categoryId: string, productIds: string[]) => {
    db.bulkRemoveProductsFromCategory(categoryId, productIds);
    refreshState();
  };

  const getCategoriesForProduct = (productId: string) => {
    return db.getCategoriesForProduct(productId);
  };

  const getCategoryIdsForProduct = (productId: string) => {
    return db.getCategoryIdsForProduct(productId);
  };

  const getProductsForCategory = (categoryId: string) => {
    return db.getProductsForCategory(categoryId);
  };

  const getProductCountForCategory = (categoryId: string) => {
    return db.getProductCountForCategory(categoryId);
  };

  const updateCategoryAssignments = (id: string, data: {
    salesperson_access_type?: 'all' | 'restricted';
    assigned_salesperson_ids?: string[];
    retailer_access_type?: 'all' | 'restricted';
    assigned_retailer_ids?: string[];
  }) => {
    const res = db.updateCategoryAssignments(id, data);
    refreshState();
    return res;
  };

  const updateSalespersonCategoryAssignments = (profileId: string, categoryIds: string[], accessMode: 'all' | 'custom' = 'custom') => {
    const res = db.updateSalespersonCategoryAssignments(profileId, categoryIds, accessMode);
    refreshState();
    return res;
  };

  const updateRetailerCategoryAssignments = (retailerId: string, categoryIds: string[], accessMode: 'all' | 'custom' = 'custom') => {
    const res = db.updateRetailerCategoryAssignments(retailerId, categoryIds, accessMode);
    refreshState();
    return res;
  };

  const getAssignedCategoriesForSalesperson = (salespersonId: string) => {
    return db.getAssignedCategoriesForSalesperson(salespersonId);
  };

  const getAssignedCategoriesForRetailer = (retailerId: string) => {
    return db.getAssignedCategoriesForRetailer(retailerId);
  };

  const isProductVisibleToSalesperson = (productId: string, salespersonId: string) => {
    return db.isProductVisibleToSalesperson(productId, salespersonId);
  };

  const isProductVisibleToRetailer = (productId: string, retailerId: string) => {
    return db.isProductVisibleToRetailer(productId, retailerId);
  };

  const getScopedOrdersForSalesperson = (salespersonId: string, options?: { retailerId?: string; orderId?: string }) => {
    return db.getScopedOrdersForSalesperson(salespersonId, options);
  };

  const getScopedOrderByIdForSalesperson = (orderId: string, salespersonId: string) => {
    return db.getScopedOrderByIdForSalesperson(orderId, salespersonId);
  };

  const deleteCompany = (id: string, options?: { handleLinkedProducts?: 'unlink' | 'cascade' | 'error' }) => {
    const res = db.deleteCompany(id, options);
    if (res.success) {
      loadData();
      refreshState();
      try {
        fetch(`/api/admin/companies/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: options?.handleLinkedProducts || 'error' })
        }).catch(e => console.warn('[DbContext] API company delete sync:', e));
      } catch {}
    }
    return res;
  };

  const updateProduct = (productId: string, updates: Partial<Product>) => {
    const res = db.updateProduct(productId, updates);
    refreshState();
    return res;
  };

  const deleteProduct = (productId: string) => {
    const res = db.deleteProduct(productId);
    loadData();
    refreshState();
    return res;
  };

  const toggleProductStatus = (productId: string) => {
    const res = db.toggleProductStatus(productId);
    refreshState();
    return res;
  };

  const adjustStock = (
    productId: string,
    adjustmentQty: number,
    direction: 'IN' | 'OUT',
    reason: string,
    notes?: string,
    batchNumber?: string,
    godown?: string,
    cartonQty?: number,
    looseQty?: number,
    godownId?: string
  ) => {
    const res = db.adjustStock(productId, adjustmentQty, direction, reason, notes, batchNumber, godown, cartonQty, looseQty, godownId);
    refreshState();
    return res;
  };

  const getItemActivityLogs = (productId?: string) => {
    return db.getItemActivityLogs(productId);
  };

  const addItemActivityLog = (log: Omit<ItemActivityLog, 'id' | 'created_at'>) => {
    const res = db.addItemActivityLog(log);
    refreshState();
    return res;
  };

  const updateProductWithCategories = (productId: string, updates: Partial<Product>, categoryIds?: string[]) => {
    const res = db.updateProductWithCategories(productId, updates, categoryIds);
    refreshState();
    return res;
  };

  const bulkUpdateProducts = (
    productIds: string[],
    updates: Partial<Product>,
    categoryIds?: string[]
  ) => {
    const res = db.bulkUpdateProducts(productIds, updates, categoryIds);
    loadData();
    refreshState();
    return res;
  };

  const bulkDeleteProducts = (productIds: string[]) => {
    const res = db.bulkDeleteProducts(productIds);
    loadData();
    refreshState();
    return res;
  };


  const getPendingItemsForRetailerHelper = (
    retailerId: string,
    cartItems: CartItemToCheck[],
    companyId?: string,
    excludeOrderId?: string
  ): PendingOrderItemWarning[] => {
    const effectiveCompId = companyId || activeCompanyId;
    return getPendingItemsForRetailer(retailerId, orders, products, cartItems, effectiveCompId, excludeOrderId);
  };

  const checkSingleItemPendingWarningHelper = (
    retailerId: string,
    productId: string,
    cartonQty: number = 0,
    looseQty: number = 0,
    packSize?: string,
    selectedMrp?: number,
    companyId?: string,
    excludeOrderId?: string
  ): PendingOrderItemWarning | null => {
    const effectiveCompId = companyId || activeCompanyId;
    return checkSingleItemPendingWarning(
      retailerId,
      productId,
      orders,
      products,
      cartonQty,
      looseQty,
      packSize,
      selectedMrp,
      effectiveCompId,
      excludeOrderId
    );
  };

  const logPendingOrderProceedActivity = (
    retailerId: string,
    warnings: PendingOrderItemWarning[],
    newOrderNumber?: string
  ) => {
    if (!warnings || warnings.length === 0) return;
    const ret = retailers.find(r => r.id === retailerId);
    const retailerName = ret?.shop_name || 'Retailer';
    const activeBiz = activeCompanyId;

    warnings.forEach(w => {
      const prevOrderNums = Array.from(new Set(w.pendingOrders.map(p => p.orderNumber))).join(', ');
      const user = currentUser?.name || 'User';

      db.addItemActivityLog({
        product_id: w.productId,
        action: 'Pending Item Warning → User Proceeded With New Order',
        details: `Retailer: ${retailerName} (${ret?.retailer_code || 'RET'}) | Variant: ${w.packSize} | Existing Pending: ${w.totalPendingDisplay} (${prevOrderNums}) | New Order: ${w.newOrderDisplay}${newOrderNumber ? ` [${newOrderNumber}]` : ''} | Acknowledged & Proceeded by ${user}`,
        old_value: `Pending: ${w.totalPendingDisplay}`,
        new_value: `New Order: ${w.newOrderDisplay}`,
        user_id: currentUser?.id || 'system',
        user_name: user,
        business_id: activeBiz
      });
    });
    refreshState();
  };

  return (
    <DbContext.Provider
      value={{
        activeCompanyId,
        activeCompany,
        authorizedCompanies,
        isSwitchingCompany,
        switchCompany,
        createBusinessCompany,
        updateBusinessCompany,
        godowns,
        selectedGodownId,
        setSelectedGodownId,
        stockTransfers,
        getConsolidatedInventory: () => db.getConsolidatedInventory(activeCompanyId),
        getGodowns: (targetBiz?: string) => db.getGodowns(targetBiz || activeCompanyId),
        getDefaultGodown: (targetBiz?: string) => db.getDefaultGodown(targetBiz || activeCompanyId),
        createGodown: (data) => {
          const res = db.createGodown(data, activeCompanyId);
          loadData();
          return res;
        },
        updateGodown: (id, updates) => {
          const res = db.updateGodown(id, updates, activeCompanyId);
          loadData();
          return res;
        },
        setDefaultGodown: (id) => {
          const res = db.setDefaultGodown(id, activeCompanyId);
          loadData();
          return res;
        },
        toggleGodownStatus: (id) => {
          const res = db.toggleGodownStatus(id, activeCompanyId);
          loadData();
          return res;
        },
        getStockTransfers: () => db.getStockTransfers(activeCompanyId),
        createStockTransfer: (data) => {
          const res = db.createStockTransfer(data, activeCompanyId);
          loadData();
          return res;
        },
        dispatchStockTransfer: (transferId) => {
          const res = db.dispatchStockTransfer(transferId, activeCompanyId);
          loadData();
          return res;
        },
        receiveStockTransfer: (transferId, itemReceipts) => {
          const res = db.receiveStockTransfer(transferId, itemReceipts, activeCompanyId);
          loadData();
          return res;
        },
        cancelStockTransfer: (transferId) => {
          const res = db.cancelStockTransfer(transferId, activeCompanyId);
          loadData();
          return res;
        },
        currentUser,
        setCurrentUser,
        isAuthenticated,
        isAuthLoading,
        logout,
        profiles,
        companies,
        suppliers,
        retailers,
        products,
        categories,
        productCategories,
        inventory,
        batches,
        ledger,
        orders,
        fulfilments,
        invoices,
        deliveryChallans,
        purchases,
        payments,
        salesReturns,
        purchaseReturns,
        createDebitNote,
        auditLogs,
        itemActivityLogs,
        refreshState,
        retailerCart,
        setRetailerCart,
        salespersonCart,
        setSalespersonCart,
        calculateBaseQuantity,
        splitBaseQuantity,
        formatQuantityDisplay,
        formatItemQuantityDisplay,
        formatTradingQuantity,
        formatUnitName,
        calculateItemAmounts,
        calculateItemQuantities,
        calculateOrderQuantities,
        deriveOrderChannel,
        getPendingItemsForRetailer: getPendingItemsForRetailerHelper,
        checkSingleItemPendingWarning: checkSingleItemPendingWarningHelper,
        logPendingOrderProceedActivity,
        updateOrderItemRate,
        fullyConfirmOrder,
        confirmOrder,
        clearAllOrders,
        clearDummyOrders,
        updateOrderItemFulfillment,
        cancelOrderItemQuantity,
        addOrderItemToOrder,
        shortCloseBackorderItem,
        splitOrderAndCreateBackorder,
        saveConsolidatedRetailerPacking,
        updateOrderFinancialOverrides,
        mergeBackorderIntoNewOrder,
        cancelBackorder,
        getLastBillingRates,
        getAllRetailersLastBillingRates,
        getFifoBatchSuggestions,
        saveBillingRateAuditLog,
        getBillingRateAuditLogs,
        updateFulfilmentItemManualRate,
        updateOrderStatus,
        cancelOrder,
        updateOrder,
        confirmOrderQuantities,
        allocateAndPackOrder,
        dispatchOrder,
        dispatchRetailerPackingLot,
        saveLotPackingProgress,
        continuePackingPendingItems,
        generateInvoiceForPackedLot,
        completeOrder,
        recordOrderPayment,
        getDeliveryChallans,
        getDeliveryChallanByOrderId,
        getDeliveryChallanById,
        placeOrder,
        deleteOrder,
        removeOrderItem,
        updateOrderItemQuantity,
        consolidateOrders,
        getOrCreateActiveFulfilment,
        confirmConsolidation,
        packConsolidation,
        dispatchConsolidation,
        deliverConsolidation,
        cancelConsolidation,
        fulfilPendingItem,
        cancelPendingItem,
        makeCounterSale,
        makePurchase,
        deletePurchase,
        updatePurchase,
        payInvoice,
        createDirectSalesReturn,
        saveParty,
        importParties,
        returnSales,
        createSupplier,
        createCompany,
        deleteCompany,
        createRetailer,
        updateRetailer,
        bulkUpdateMasters,
        createRetailerProfile,
        createSalespersonProfile,
        updateSalespersonProfile,
        createStaffProfile,
        updateStaffProfile,
        updateRetailerProfile,
        resetProfilePassword,
        toggleProfileStatus,
        deleteProfilePermanently,
        updateProfile,
        createProduct,
        createFullProduct,
        createProductVariant,
        updateProduct,
        deleteProduct,
        toggleProductStatus,
        adjustStock,
        getItemActivityLogs,
        addItemActivityLog,
        updateRetailerCreditLimit,
        invoiceAuditLogs,
        getInvoiceAuditLogs,
        getCustomerCreditProfile: (retailerId, companyId) => db.getCustomerCreditProfile(retailerId, companyId || activeCompanyId),
        postSalesInvoiceAtomic: (payload) => {
          const res = db.postSalesInvoiceAtomic({
            ...payload,
            business_id: payload.business_id || payload.business_company_id || activeCompanyId,
            business_company_id: payload.business_company_id || payload.business_id || activeCompanyId
          });
          refreshState();
          return res;
        },
        updateInvoice,
        createCategory,
        updateCategory,
        toggleCategoryStatus,
        deleteCategory,
        assignCategoriesToProduct,
        removeCategoryFromProduct,
        setProductCategories,
        bulkAddCategoriesToProducts,
        bulkReplaceCategoriesForProducts,
        bulkRemoveCategoriesFromProducts,
        bulkRemoveProductsFromCategory,
        getCategoriesForProduct,
        getCategoryIdsForProduct,
        getProductsForCategory,
        getProductCountForCategory,
        updateProductWithCategories,
        bulkUpdateProducts,
        bulkDeleteProducts,
        updateCategoryAssignments,
        updateSalespersonCategoryAssignments,
        updateRetailerCategoryAssignments,
        getAssignedCategoriesForSalesperson,
        getAssignedCategoriesForRetailer,
        isProductVisibleToSalesperson,
        isProductVisibleToRetailer,
        getScopedOrdersForSalesperson,
        getScopedOrderByIdForSalesperson,
        vyaparImports,
        getVyaparImports: () => db.getVyaparImports(),
        executeVyaparBatchImport: (rowsToImport, meta) => {
          const res = db.executeVyaparBatchImport(rowsToImport, meta);
          loadData();
          return res;
        },
        rollbackVyaparImport: (importId, reason, userName) => {
          const res = db.rollbackVyaparImport(importId, reason, userName);
          loadData();
          return res;
        },
        purgeAllDemoProductsAndInventory: () => {
          db.purgeAllDemoProductsAndInventory();
          loadData();
        },

        // Cash Flow Module
        cashFlowTransactions,
        companyOpeningBalance,
        createCashFlowTransaction: (data, adminUser) => {
          const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
          const res = db.createCashFlowTransaction(data, user);
          refreshState();
          return res;
        },
        updateCashFlowTransaction: (id, updates, reason, adminUser) => {
          const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
          const res = db.updateCashFlowTransaction(id, updates, reason, user);
          refreshState();
          return res;
        },
        voidCashFlowTransaction: (id, reason, adminUser) => {
          const user = adminUser || (currentUser ? { id: currentUser.id, name: currentUser.name } : undefined);
          const res = db.voidCashFlowTransaction(id, reason, user);
          refreshState();
          return res;
        },
        updateCompanyOpeningBalance: (balance) => {
          db.saveCompanyOpeningBalance(balance);
          refreshState();
        },
        refreshCashFlow: () => {
          refreshState();
        },

        // Database Backup & Restore
        exportFullDatabaseBackup: () => db.exportFullDatabaseBackup(),
        restoreFullDatabaseBackup: (backup: any) => {
          allowBulkDeleteFor();
          const res = db.restoreFullDatabaseBackup(backup);
          loadData();
          refreshState();
          return res;
        },

        // Supabase Live Cloud Database Synchronization
        cloudSyncStatus,
        cloudStatus,
        waitForCloudSave,
        retryCloudConnection,
        flowPackOrder: (orderId, packedQty) => {
          const user = currentUser ? { id: currentUser.id, name: currentUser.name } : undefined;
          try {
            const res = db.flowPackOrder(orderId, packedQty, user);
            return { packedPieces: res.packedPieces, backorderPieces: res.backorderPieces };
          } finally {
            refreshState();
          }
        },
        flowBillOrder: (orderId, options) => {
          const user = currentUser ? { id: currentUser.id, name: currentUser.name } : undefined;
          try {
            return db.flowBillOrder(orderId, options, user);
          } finally {
            refreshState();
          }
        },
        flowPackOrders: (entries) => {
          const user = currentUser ? { id: currentUser.id, name: currentUser.name } : undefined;
          try { return db.flowPackOrders(entries, user); } finally { refreshState(); }
        },
        flowBillShop: (orderIds, options) => {
          const user = currentUser ? { id: currentUser.id, name: currentUser.name } : undefined;
          try { return db.flowBillShop(orderIds, options, user); } finally { refreshState(); }
        },
        flowBillShopFromTerminal: (orderIds, data) => {
          const user = currentUser ? { id: currentUser.id, name: currentUser.name } : undefined;
          try { return db.flowBillShopFromTerminal(orderIds, data, user); } finally { refreshState(); }
        },
        updateBatch: (batchId, updates) => {
          const user = currentUser ? { id: currentUser.id, name: currentUser.name } : undefined;
          try { return db.updateBatch(batchId, updates, user); } finally { refreshState(); }
        },
        wipeItemsAndHistoryKeepParties: () => {
          allowBulkDeleteFor(120000);
          try { return db.wipeItemsAndHistoryKeepParties(); } finally { refreshState(); }
        },
        flowClearBackorder: (matches, invoiceNumber) => {
          const user = currentUser ? { id: currentUser.id, name: currentUser.name } : undefined;
          try { return db.flowClearBackorder(matches, invoiceNumber, user); } finally { refreshState(); }
        },
        flowEditOrder: (orderId, lines) => {
          const user = currentUser ? { id: currentUser.id, name: currentUser.name } : undefined;
          try { return { changes: db.flowEditOrder(orderId, lines, user).changes }; } finally { refreshState(); }
        },
        flowReviseInvoice: (invoiceId, lines, reason) => {
          const user = currentUser ? { id: currentUser.id, name: currentUser.name } : undefined;
          try { return db.flowReviseInvoice(invoiceId, lines, reason, user); } finally { refreshState(); }
        },
        flowSendToPacking: (orderId) => {
          try { db.flowSendToPacking(orderId); } finally { refreshState(); }
        },
        flowCancelRemaining: (orderId, reason) => {
          const user = currentUser ? { id: currentUser.id, name: currentUser.name } : undefined;
          try { db.flowCancelRemaining(orderId, reason, user); } finally { refreshState(); }
        },
        syncWithCloud,
        forcePushToCloud,
        forcePullFromCloud,
        isCloudSyncConfigured: isCloudSyncAvailable()
      }}
    >
      {children}
    </DbContext.Provider>
  );
}

export function useDb() {
  const context = useContext(DbContext);
  if (context === undefined) {
    throw new Error('useDb must be used within a DbProvider');
  }
  return context;
}
