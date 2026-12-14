'use client';

import { hasWords, matchWords } from '@/lib/searchWords';
import React, { useState, useEffect, useMemo, useRef, useDeferredValue, useCallback } from 'react';
import { useDb, SalespersonCartItem } from '@/context/DbContext';
import { useRouter } from 'next/navigation';
import { useUrlStep } from '@/lib/useUrlStep';
import { 
  Search, ShoppingCart, Plus, Minus, User, History, ArrowRight, RotateCcw, 
  Package, Check, X, ShieldAlert, CheckCircle, Percent, Store, Sparkles,
  Eye, FileText, Lock, ShieldCheck, Layers, Building, Tag, ChevronRight, ChevronLeft,
  Info, ExternalLink, Calendar, MapPin, AlertCircle, ArrowLeft, Clock
} from 'lucide-react';
import { Product, Retailer, Order, formatQuantityDisplay, splitBaseQuantity, calculateItemAmounts, PendingOrderItemWarning, getProductTradeMode, isWalkInRetailerId, computeFreeStockByProduct, flowCustomerStatus, isCustomerParty } from '@/lib/db';
import LastBillingRatesModal from '@/components/LastBillingRatesModal';
import SmartSearchBar from '@/components/SmartSearchBar';
import CatalogSearchWindow from '@/components/CatalogSearchWindow';
import AddRetailerModal from '@/components/AddRetailerModal';
import PendingItemWarningCard, { CartPendingSummaryBanner } from '@/components/orders/PendingItemWarningCard';
import PendingDeliveryWarningModal from '@/components/orders/PendingDeliveryWarningModal';
import OrderReviewModal from '@/components/orders/OrderReviewModal';
import DutyBar from '@/components/tracking/DutyBar';
import { recordOrderLocation } from '@/lib/salesTracking';

export default function SalesDashboard() {
  const { 
    currentUser, setCurrentUser, logout, products, batches, retailers: allParties, orders, placeOrder, inventory, profiles,
    companies, categories, productCategories,
    salespersonCart: cart, setSalespersonCart: setCart,
    getAssignedCategoriesForSalesperson, getAssignedCategoriesForRetailer,
    isProductVisibleToSalesperson, isProductVisibleToRetailer,
    getScopedOrdersForSalesperson, getScopedOrderByIdForSalesperson,
    getPendingItemsForRetailer, logPendingOrderProceedActivity
  } = useDb();
  // supplier-only parties are not shops for the salesman
  const retailers = useMemo(() => allParties.filter(isCustomerParty), [allParties]);
  
  const router = useRouter();

  // (Removed: the page used to silently switch any visitor into a salesperson account.
  //  Access is now checked on the server by src/proxy.ts.)

  // Mounted check to prevent SSR hydration mismatches
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);

  // View States
  // Tab and step are kept in the URL so the phone Back button goes to the previous screen
  const [activeTab, setActiveTab] = useUrlStep<'order' | 'history'>('tab', 'order', ['order', 'history']);
  const [orderStep, setOrderStep] = useUrlStep<'retailer' | 'catalog' | 'cart' | 'confirm' | 'success'>('step', 'retailer', ['retailer', 'catalog', 'cart', 'confirm', 'success']);
  const [orderNote, setOrderNote] = useState('');
  
  // Selection States
  const [selectedRetailerId, setSelectedRetailerId] = useState('');
  const [retailerSearch, setRetailerSearch] = useState('');
  const [productSearch, setProductSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [selectedProductMrp, setSelectedProductMrp] = useState<{ [productId: string]: number }>({});
  const [showPendingWarningModal, setShowPendingWarningModal] = useState(false);
  const [pendingWarningsForOrder, setPendingWarningsForOrder] = useState<PendingOrderItemWarning[]>([]);

  // Scoped Order History & Modals State
  const [selectedOrderForModal, setSelectedOrderForModal] = useState<Order | null>(null);
  const [orderForReview, setOrderForReview] = useState<Order | null>(null);
  const [viewRetailerOrdersId, setViewRetailerOrdersId] = useState<string | null>(null);
  const [historySearch, setHistorySearch] = useState('');
  const [historyFilterRetailer, setHistoryFilterRetailer] = useState('ALL');

  // Success Message
  const [latestOrderNum, setLatestOrderNum] = useState('');
  const [rateHistoryProduct, setRateHistoryProduct] = useState<Product | null>(null);

  // New Retailer Registration Modal State
  const [addRetailerModalOpen, setAddRetailerModalOpen] = useState(false);
  const [salesToast, setSalesToast] = useState<{ message: string; type: 'success' | 'info' } | null>(null);

  // 1. Target Retailer object
  const selectedRetailer = retailers.find(r => r.id === selectedRetailerId);

  // A step that needs a shop (e.g. page reopened on ?step=cart) falls back to choosing the shop
  useEffect(() => {
    if (orderStep !== 'retailer' && orderStep !== 'success' && !selectedRetailer && retailers.length > 0) {
      setOrderStep('retailer', { replace: true });
    }
  }, [orderStep, selectedRetailer, retailers.length, setOrderStep]);

  // 2. Filter Retailers based on search
  // The shop counter's walk-in record is not a real shop: salesmen never order for it
  // With over a thousand parties, drawing every card on each keystroke made typing and selecting slow.
  // So: search a deferred copy of the text, show name matches first, and draw at most 40 cards.
  const RETAILER_CARDS_MAX = 40;
  const deferredRetailerSearch = useDeferredValue(retailerSearch);
  const retailerMatches = useMemo(() => {
    const q = deferredRetailerSearch.trim();
    const active = retailers.filter(r => !isWalkInRetailerId(r.id) && r.active !== false);
    if (!q) return active;
    const found = active.filter(r =>
      matchWords(q, (r.shop_name || ''), (r.owner_name || ''), (r.retailer_code || ''), (r.city || ''))
    );
    const byName = found.filter(r => matchWords(q, r.shop_name || ''));
    return byName.length === found.length ? found : [...byName, ...found.filter(r => !matchWords(q, r.shop_name || ''))];
  }, [retailers, deferredRetailerSearch]);
  const filteredRetailers = retailerMatches.slice(0, RETAILER_CARDS_MAX);

  // 3. Filter products & categories based on salesperson category assignment
  const isCompanySalesperson = currentUser?.role === 'sales_co' || currentUser?.sales_role_type === 'COMPANY' || currentUser?.trade_scope === 'RESTRICTED';
  const companyIdFilter = currentUser?.company_id;

  const assignedCompanyIds = currentUser?.assigned_company_ids?.length 
    ? currentUser.assigned_company_ids 
    : (currentUser?.company_id ? [currentUser.company_id] : []);

  const assignedCompanies = currentUser
    ? assignedCompanyIds.map(cid => companies.find(c => c.id === cid)?.name).filter(Boolean)
    : [];

  const assignedCategories = currentUser 
    ? getAssignedCategoriesForSalesperson(currentUser.id)
    : categories.filter(c => c.active);

  const categoriesList = assignedCategories.length > 0
    ? ['All', ...assignedCategories.map(c => c.name)]
    : ['All', ...Array.from(new Set(products.map(p => p.category)))];

  // PERFORMANCE: lookups built once per data change (not once per product, per render)
  const productById = useMemo(() => new Map(products.map(p => [p.id, p])), [products]);
  const batchesByProduct = useMemo(() => {
    const m = new Map<string, typeof batches>();
    batches.forEach(b => {
      if (!(b.quantity > 0)) return;
      const list = m.get(b.product_id);
      if (list) list.push(b); else m.set(b.product_id, [b]);
    });
    return m;
  }, [batches]);
  const productCats = useMemo(() => {
    const catById = new Map(categories.map(c => [c.id, c]));
    const m = new Map<string, { ids: string[]; cats: typeof categories }>();
    productCategories.forEach(pc => {
      const e = m.get(pc.product_id) || { ids: [], cats: [] };
      e.ids.push(pc.category_id);
      const c = catById.get(pc.category_id);
      if (c) e.cats.push(c);
      m.set(pc.product_id, e);
    });
    return m;
  }, [categories, productCategories]);
  const activeCategoryCount = useMemo(() => categories.filter(c => c.active).length, [categories]);

  // Same rules as db.isProductVisibleToSalesperson / isProductVisibleToRetailer, worked out once
  const salesVisible = useMemo(() => {
    const profile = currentUser ? profiles.find(x => x.id === currentUser.id) : undefined;
    if (!currentUser || !profile || profile.role === 'admin') return (_p: any) => true;
    const companyScope = profile.role === 'sales_co' || profile.sales_role_type === 'COMPANY' || profile.trade_scope === 'RESTRICTED';
    const allowedCompanies = new Set<string>(
      Array.isArray(profile.assigned_company_ids) && profile.assigned_company_ids.length > 0
        ? profile.assigned_company_ids
        : (profile.company_id ? [profile.company_id] : [])
    );
    const allowedCats = getAssignedCategoriesForSalesperson(currentUser.id);
    const allowedIds = new Set(allowedCats.map(c => c.id));
    const allowedNames = new Set(allowedCats.map(c => c.name.toLowerCase()));
    const fullAccess = profile.category_access_mode !== 'custom' && allowedCats.length === activeCategoryCount;
    return (p: any) => {
      if (companyScope && allowedCompanies.size > 0 && (!p.company_id || !allowedCompanies.has(p.company_id))) return false;
      return (productCats.get(p.id)?.ids || []).some(id => allowedIds.has(id)) ||
        allowedNames.has((p.category || '').toLowerCase()) || fullAccess;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser, profiles, categories, productCats, activeCategoryCount]);
  const retailerVisible = useMemo(() => {
    if (!selectedRetailer) return (_p: any) => true;
    const allowedCats = getAssignedCategoriesForRetailer(selectedRetailer.id);
    const allowedIds = new Set(allowedCats.map(c => c.id));
    const allowedNames = new Set(allowedCats.map(c => c.name.toLowerCase()));
    const fullAccess = selectedRetailer.category_access_mode !== 'custom' && allowedCats.length === activeCategoryCount;
    return (p: any) =>
      (productCats.get(p.id)?.ids || []).some(id => allowedIds.has(id)) ||
      allowedNames.has((p.category || '').toLowerCase()) || fullAccess;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRetailer, categories, retailers, productCats, activeCategoryCount]);

  const deferredProductSearch = useDeferredValue(productSearch);
  // For the order status shown in the Order Book (packed / waiting for stock / billed)
  const freeStockForStatus = useMemo(() => computeFreeStockByProduct(batches, orders), [batches, orders]);
  const filteredProducts = useMemo(() => {
    const q = deferredProductSearch.trim().toLowerCase();
    return products.filter(p => {
      // Salesperson category assignment check
      if (!salesVisible(p)) return false;
      // Retailer category assignment check if retailer is selected
      if (!retailerVisible(p)) return false;

      const matchCompany = !isCompanySalesperson ||
        (assignedCompanyIds.length > 0 ? (p.company_id && assignedCompanyIds.includes(p.company_id)) : (!companyIdFilter || p.company_id === companyIdFilter));
      if (!matchCompany) return false;

      let matchCat = selectedCategory === 'All';
      if (!matchCat) {
        const prodCats = productCats.get(p.id)?.cats || [];
        if (prodCats.length > 0) {
          matchCat = prodCats.some(c => c.active && c.name === selectedCategory);
        } else {
          matchCat = p.category === selectedCategory;
        }
      }
      if (!matchCat) return false;

      return q === '' ||
        matchWords(q, (p.name || ''), (p.brand || ''), (p.product_code || ''));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products, salesVisible, retailerVisible, isCompanySalesperson, companyIdFilter, assignedCompanyIds.join(','), selectedCategory, productCats, deferredProductSearch]);

  // Show products in steps while scrolling (all products stay available)
  const PAGE_STEP = 40;
  const [visibleCount, setVisibleCount] = useState(PAGE_STEP);
  useEffect(() => { setVisibleCount(PAGE_STEP); }, [deferredProductSearch, selectedCategory, selectedRetailerId]);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) setVisibleCount(c => c + PAGE_STEP);
    }, { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  });
  const visibleProducts = filteredProducts.slice(0, visibleCount);

  const getProductMrpLots = (productId: string) => {
    const prod = productById.get(productId);
    const prodBatches = batchesByProduct.get(productId) || [];
    if (prodBatches.length === 0) {
      return [{
        mrp: prod?.mrp || 0,
        selling_price: prod?.selling_price || 0,
        purchase_rate: prod?.purchase_price || 0,
        available_qty: 0
      }];
    }

    const mrpMap: { [mrp: number]: { mrp: number; selling_price: number; purchase_rate: number; available_qty: number } } = {};
    prodBatches.forEach(b => {
      if (!mrpMap[b.mrp]) {
        mrpMap[b.mrp] = {
          mrp: b.mrp,
          selling_price: b.selling_price || prod?.selling_price || 0,
          purchase_rate: b.purchase_rate,
          available_qty: 0
        };
      }
      mrpMap[b.mrp].available_qty += b.quantity;
    });

    return Object.values(mrpMap).sort((a, b) => a.mrp - b.mrp);
  };

  const getCartItem = (cartKey: string): SalespersonCartItem => {
    const [prodId] = cartKey.includes('__mrp_') ? cartKey.split('__mrp_') : [cartKey, ''];
    const prod = products.find(p => p.id === prodId);
    void prod;
    // No discount any more: the salesperson types the rate for the party. Empty rate = listed rate.
    const raw = cart[cartKey];
    if (!raw) return { cartonQty: 0, looseQty: 0, cartonDiscount: 0, looseDiscount: 0 };
    return {
      cartonQty: Number(raw.cartonQty ?? raw.quantity ?? 0),
      looseQty: Number(raw.looseQty ?? 0),
      cartonDiscount: 0,
      looseDiscount: 0,
      cartonRate: raw.cartonRate != null ? Number(raw.cartonRate) : undefined,
      looseRate: raw.looseRate != null ? Number(raw.looseRate) : undefined
    };
  };

  const handleUpdateQty = (cartKey: string, type: 'carton' | 'loose', delta: number) => {
    const current = getCartItem(cartKey);
    const newCarton = type === 'carton' ? Math.max(0, current.cartonQty + delta) : current.cartonQty;
    const newLoose = type === 'loose' ? Math.max(0, current.looseQty + delta) : current.looseQty;

    const updated = { ...cart };
    if (newCarton === 0 && newLoose === 0) {
      delete updated[cartKey];
    } else {
      updated[cartKey] = {
        ...current,
        cartonQty: newCarton,
        looseQty: newLoose
      };
    }
    setCart(updated);
  };

  const handleSetQty = (cartKey: string, type: 'carton' | 'loose', val: number) => {
    const current = getCartItem(cartKey);
    const validVal = Math.max(0, Math.floor(val || 0));
    const newCarton = type === 'carton' ? validVal : current.cartonQty;
    const newLoose = type === 'loose' ? validVal : current.looseQty;

    const updated = { ...cart };
    if (newCarton === 0 && newLoose === 0) {
      delete updated[cartKey];
    } else {
      updated[cartKey] = {
        ...current,
        cartonQty: newCarton,
        looseQty: newLoose
      };
    }
    setCart(updated);
  };

  /** Rate typed by the salesperson (per carton or per piece). undefined = back to the listed rate. */
  const handleUpdateRate = (cartKey: string, type: 'carton' | 'loose', rate: number | undefined) => {
    const current = getCartItem(cartKey);
    const updated = { ...cart };
    updated[cartKey] = {
      ...current,
      [type === 'carton' ? 'cartonRate' : 'looseRate']: rate === undefined || isNaN(rate) ? undefined : Math.max(0, rate)
    };
    setCart(updated);
  };

  const round2 = (n: number) => Math.round(n * 100) / 100;
  /** Rates used for a cart line: the typed rate if there is one, else the listed rate. */
  const effRates = (cItem: SalespersonCartItem, prod: Product, lot: { selling_price?: number }) => {
    const units = prod.units_per_box_carton || 1;
    const listCarton = lot.selling_price || prod.selling_price;
    const manualLoose = prod.loose_price_mode === 'manual' && prod.loose_selling_price != null;
    const listLoose = manualLoose ? (prod.loose_selling_price as number) : listCarton / units;
    const cEnt = cItem.cartonRate != null && cItem.cartonRate > 0;
    const lEnt = cItem.looseRate != null && cItem.looseRate > 0;
    const cartonRate = cEnt ? round2(cItem.cartonRate as number) : listCarton;
    const looseRate = lEnt ? round2(cItem.looseRate as number) : (cEnt && !manualLoose ? round2(cartonRate / units) : listLoose);
    return { cartonRate, looseRate, entered: cEnt || lEnt };
  };

  // PERFORMANCE: stable helpers (always use the latest cart) so unchanged cards are not redrawn
  const lotsCache = useMemo(() => new Map<string, SalesLot[]>(), [productById, batchesByProduct]);
  const getLotsCached = (productId: string): SalesLot[] => {
    let v = lotsCache.get(productId);
    if (!v) { v = getProductMrpLots(productId) as SalesLot[]; lotsCache.set(productId, v); }
    return v;
  };
  const latest = useRef({ getCartItem, handleUpdateQty, handleSetQty, handleUpdateRate });
  latest.current = { getCartItem, handleUpdateQty, handleSetQty, handleUpdateRate };
  const getCartItemStable = useCallback((k: string) => latest.current.getCartItem(k), []);
  const handleUpdateQtyStable = useCallback((k: string, t: 'carton' | 'loose', d: number) => latest.current.handleUpdateQty(k, t, d), []);
  const handleSetQtyStable = useCallback((k: string, t: 'carton' | 'loose', v: number) => latest.current.handleSetQty(k, t, v), []);
  const handleUpdateRateStable = useCallback((k: string, t: 'carton' | 'loose', v: number | undefined) => latest.current.handleUpdateRate(k, t, v), []);

  // Cart aggregate metrics
  const cartItemKeys = Object.keys(cart).filter(k => {
    const it = getCartItem(k);
    return it.cartonQty > 0 || it.looseQty > 0;
  });
  const cartTotalItemCount = cartItemKeys.length;
  
  const getCartTotals = () => {
    let subtotal = 0;
    let discountTotal = 0;
    let gstTotal = 0;

    cartItemKeys.forEach(cartKey => {
      const [prodId, mrpPart] = cartKey.includes('__mrp_') ? cartKey.split('__mrp_') : [cartKey, ''];
      const prod = products.find(p => p.id === prodId);
      if (!prod) return;

      const targetMrp = mrpPart ? parseFloat(mrpPart) : prod.mrp;
      const lots = getProductMrpLots(prodId);
      const lot = lots.find(l => l.mrp === targetMrp) || { mrp: targetMrp, selling_price: prod.selling_price, purchase_rate: prod.purchase_price };
      const unitsPerPack = prod.units_per_box_carton || 1;
      const { cartonRate, looseRate } = effRates(getCartItem(cartKey), prod, lot);

      const cItem = getCartItem(cartKey);
      const amounts = calculateItemAmounts(
        cItem.cartonQty,
        cItem.looseQty,
        cartonRate,
        looseRate,
        0,
        0,
        prod.gst_percent
      );

      subtotal += amounts.grossAmount;
      discountTotal += amounts.discountAmount;
      gstTotal += amounts.gstAmount;
    });

    const grand = Math.round(subtotal - discountTotal + gstTotal);
    return { subtotal, discountTotal, gstTotal, grand };
  };

  const { subtotal, discountTotal, gstTotal, grand } = getCartTotals();
  const hasZeroRate = cartItemKeys.some(k => {
    const c = getCartItem(k);
    return (c.cartonRate != null && c.cartonRate <= 0) || (c.looseRate != null && c.looseRate <= 0);
  });

  // Dynamic Pending Order Warnings check
  const currentCartToCheck = cartItemKeys.map(cartKey => {
    const [prodId, mrpPart] = cartKey.includes('__mrp_') ? cartKey.split('__mrp_') : [cartKey, ''];
    const prod = products.find(p => p.id === prodId);
    const targetMrp = mrpPart ? parseFloat(mrpPart) : prod?.mrp;
    const cItem = getCartItem(cartKey);
    return {
      productId: prodId,
      cartonQty: cItem.cartonQty,
      looseQty: cItem.looseQty,
      packSize: prod?.pack_size,
      selectedMrp: targetMrp
    };
  });

  const cartPendingWarnings = selectedRetailer
    ? getPendingItemsForRetailer(selectedRetailer.id, currentCartToCheck)
    : [];

  const handlePlaceOrderClick = () => {
    if (!selectedRetailer || hasZeroRate) return;

    const warnings = getPendingItemsForRetailer(selectedRetailer.id, currentCartToCheck);
    if (warnings.length > 0) {
      setPendingWarningsForOrder(warnings);
      setShowPendingWarningModal(true);
    } else {
      executePlaceOrder();
    }
  };

  const executePlaceOrder = () => {
    if (!selectedRetailer) return;

    const items = cartItemKeys.map(cartKey => {
      const [prodId, mrpPart] = cartKey.includes('__mrp_') ? cartKey.split('__mrp_') : [cartKey, ''];
      const prod = products.find(p => p.id === prodId)!;
      const targetMrp = mrpPart ? parseFloat(mrpPart) : prod.mrp;
      const lots = getProductMrpLots(prodId);
      const lot = lots.find(l => l.mrp === targetMrp) || { mrp: targetMrp, selling_price: prod.selling_price, purchase_rate: prod.purchase_price };
      const cItem = getCartItem(cartKey);

      const unitsPerPack = prod.units_per_box_carton || 1;
      const { cartonRate, looseRate } = effRates(getCartItem(cartKey), prod, lot);

      const baseQty = (cItem.cartonQty * unitsPerPack) + cItem.looseQty;
      const amounts = calculateItemAmounts(
        cItem.cartonQty,
        cItem.looseQty,
        cartonRate,
        looseRate,
        0,
        0,
        prod.gst_percent
      );

      return {
        id: `oi-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
        order_id: '',
        product_id: prodId,
        selected_mrp: targetMrp,
        purchase_rate: lot.purchase_rate,
        quantity: baseQty,
        carton_qty: cItem.cartonQty,
        loose_qty: cItem.looseQty,
        base_qty: baseQty,
        trading_unit: prod.trading_unit,
        base_unit: prod.base_unit || 'Piece',
        units_per_box_carton: unitsPerPack,
        carton_rate: cartonRate,
        loose_rate: looseRate,
        carton_discount: 0,
        loose_discount: 0,
        base_price: cartonRate,
        discount: 0,
        discount_amount: amounts.discountAmount,
        final_price: amounts.finalRate,
        gst_percent: prod.gst_percent,
        gst_amount: amounts.gstAmount,
        total_amount: amounts.netTotal,
        sales_entered_rate: effRates(cItem, prod, lot).entered || undefined
      };
    });

    const ord = placeOrder({
      retailer_id: selectedRetailer.id,
      source: currentUser.role === 'sales_dist' ? 'distributor_salesperson' : 'company_salesperson',
      channel: currentUser.role === 'sales_co' ? 'Company Salesperson' : 'Distributor Salesperson',
      created_by: currentUser.id,
      total_amount: grand,
      order_notes: orderNote.trim() || undefined,
      items
    });

    // Record activity log if placed with pending item warnings
    const relevantWarnings = pendingWarningsForOrder.length > 0 ? pendingWarningsForOrder : cartPendingWarnings;
    if (relevantWarnings.length > 0) {
      logPendingOrderProceedActivity(selectedRetailer.id, relevantWarnings, ord.order_number);
    }

    // Save where this order was taken (only if the salesman agreed to location sharing)
    void recordOrderLocation(ord.id, `${ord.order_number} · ${selectedRetailer.shop_name}`);

    setLatestOrderNum(ord.order_number);
    setCart({});
    setOrderNote('');
    setShowPendingWarningModal(false);
    setOrderStep('success', { replace: true });
  };

  const handleRepeatOrder = (pastOrder: Order) => {
    const repeatedCart: typeof cart = {};
    const visibleItems = isCompanySalesperson && currentUser
      ? (pastOrder.items || []).filter(item => isProductVisibleToSalesperson(item.product_id, currentUser.id))
      : (pastOrder.items || []);

    visibleItems.forEach(item => {
      const prod = products.find(p => p.id === item.product_id);
      if (prod) {
        const k = item.selected_mrp ? `${item.product_id}__mrp_${item.selected_mrp}` : item.product_id;
        const unitsPerPack = item.units_per_box_carton || prod.units_per_box_carton || 1;

        let cQty = item.carton_qty != null ? item.carton_qty : 0;
        let lQty = item.loose_qty != null ? item.loose_qty : 0;
        if (cQty === 0 && lQty === 0 && (item.base_qty || item.quantity)) {
          const split = splitBaseQuantity(item.base_qty || item.quantity, unitsPerPack);
          cQty = split.cartonQty;
          lQty = split.looseQty;
        }

        repeatedCart[k] = {
          cartonQty: cQty,
          looseQty: lQty,
          cartonDiscount: 0,
          looseDiscount: 0,
          ...((item as any).sales_entered_rate ? { cartonRate: item.carton_rate ?? undefined, looseRate: item.loose_rate ?? undefined } : {})
        };
      }
    });
    setCart(repeatedCart);
    setSelectedRetailerId(pastOrder.retailer_id);
    setSelectedOrderForModal(null);
    setViewRetailerOrdersId(null);
    setOrderStep('cart');
    setActiveTab('order');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setSalesToast({
      message: `Loaded ${Object.keys(repeatedCart).length} scoped item(s) from order ${pastOrder.order_number} into cart!`,
      type: 'success'
    });
  };

  // Scoped orders query directly from DB engine enforcing Brand / Category scope
  const scopedOrders = currentUser 
    ? getScopedOrdersForSalesperson(currentUser.id) 
    : orders;

  const getRetailerScopedOrders = (retId: string) => {
    if (!currentUser) return orders.filter(o => o.retailer_id === retId);
    return getScopedOrdersForSalesperson(currentUser.id, { retailerId: retId });
  };

  const salesHistory = scopedOrders
    .filter(o => {
      const matchSearch = !historySearch.trim() || 
        matchWords(historySearch, o.order_number, retailers.find(r => r.id === o.retailer_id)?.shop_name);
      const matchRet = historyFilterRetailer === 'ALL' || o.retailer_id === historyFilterRetailer;
      return matchSearch && matchRet;
    })
    .sort((a, b) => new Date(b.order_date).getTime() - new Date(a.order_date).getTime());

  if (!mounted) {
    return (
      <div className="flex-1 flex flex-col min-h-screen bg-slate-50 items-center justify-center p-6 text-center">
        <div className="w-12 h-12 rounded-2xl bg-cyan-600 flex items-center justify-center text-white mb-3 shadow-md animate-pulse">
          <Package className="w-6 h-6" />
        </div>
        <h2 className="text-sm font-black text-slate-800 uppercase tracking-wider">Loading Salesperson Portal...</h2>
        <p className="text-xs text-slate-400 mt-1">Initializing role &amp; catalog permissions</p>
      </div>
    );
  }

  const salespersonDisplayName = currentUser?.name ? currentUser.name.split(' ')[0] : 'Salesperson';

  return (
    <div className="flex-1 flex flex-col min-h-screen bg-slate-50 relative pb-20">
      
      {/* Top Header */}
      <header className="sticky top-0 z-30 flex items-center justify-between px-4 py-3 bg-slate-900 text-white shadow-md">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-cyan-600 flex items-center justify-center">
            <Package className="w-4 h-4 text-white" />
          </div>
          <div>
            <h1 className="text-sm font-black leading-none">{salespersonDisplayName} (Sales)</h1>
            <span className="text-xs text-cyan-300 font-bold uppercase tracking-wider block mt-0.5">
              {currentUser?.role === 'sales_dist' ? 'Distributor Agent' : 'Company Agent'}
            </span>
          </div>
        </div>
        <button 
          onClick={async () => {
            await logout();
          }} 
          className="text-xs text-slate-300 font-bold border border-slate-700 px-3 py-1.5 rounded hover:bg-slate-800 cursor-pointer"
        >
          LOGOUT
        </button>
      </header>

      {/* Main Container */}
      <main className="flex-1 p-4 space-y-4 max-w-md mx-auto w-full">
        {currentUser && (currentUser.role === 'sales_dist' || currentUser.role === 'sales_co') && (
          <DutyBar userId={currentUser.id} />
        )}
        
        {/* Toggle between Take Order and Order History */}
        {orderStep !== 'success' && (
          <div className="flex border border-slate-200 rounded-lg overflow-hidden bg-white text-xs font-semibold shadow-xs flex-shrink-0">
            <button
              onClick={() => setActiveTab('order')}
              className={`flex-1 py-2.5 text-center border-r border-slate-200 transition-colors cursor-pointer ${
                activeTab === 'order' ? 'bg-cyan-600 text-white font-bold' : 'hover:bg-slate-50 text-slate-600'
              }`}
            >
              Take Order
            </button>
            <button
              onClick={() => setActiveTab('history')}
              className={`flex-1 py-2.5 text-center transition-colors cursor-pointer ${
                activeTab === 'history' ? 'bg-cyan-600 text-white font-bold' : 'hover:bg-slate-50 text-slate-600'
              }`}
            >
              Order Book ({salesHistory.length})
            </button>
          </div>
        )}

        {/* ========================================================
            TAB 1: TAKE ORDER (STEPS)
            ======================================================== */}
        {activeTab === 'order' && (
          <div className="space-y-4">
            
            {/* STEP 1: SELECT RETAILER */}
            {orderStep === 'retailer' && (
              <div className="space-y-4">
                <div className="erp-card bg-white p-4 space-y-3 shadow-xs">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-extrabold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                      <User className="w-4 h-4 text-cyan-600" />
                      <span>Select Party Shop</span>
                    </h3>
                    <button
                      type="button"
                      onClick={() => setAddRetailerModalOpen(true)}
                      className="px-2.5 py-1 bg-cyan-50 hover:bg-cyan-100 text-cyan-700 border border-cyan-200 rounded-lg text-xs font-bold transition-all flex items-center gap-1 cursor-pointer shadow-xs"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>+ Register New Shop</span>
                    </button>
                  </div>
                </div>

                <CatalogSearchWindow
                  value={retailerSearch}
                  onChange={setRetailerSearch}
                  placeholder="Search shop name, code, owner, city..."
                  kind="shop"
                  entityFilter={['retailer']}
                  resultCount={retailerMatches.length}
                >
                <div className="space-y-2.5 md:max-h-[380px] md:overflow-y-auto md:pr-1">
                  {filteredRetailers.length === 0 ? (
                    <div className="p-6 text-center bg-white rounded-xl border border-slate-200 space-y-3">
                      <div className="w-10 h-10 rounded-full bg-cyan-50 text-cyan-600 flex items-center justify-center mx-auto">
                        <Store className="w-5 h-5" />
                      </div>
                      <div>
                        <p className="text-xs font-bold text-slate-700">No matching shop found</p>
                        <p className="text-[11px] text-slate-400 mt-0.5">Is this a new store on your field route?</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setAddRetailerModalOpen(true)}
                        className="px-4 py-2 bg-cyan-600 hover:bg-cyan-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs flex items-center gap-1.5 mx-auto cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Register This Shop Now</span>
                      </button>
                    </div>
                  ) : (
                    filteredRetailers.map(r => {
                      const rScopedCount = getRetailerScopedOrders(r.id).length;
                      return (
                        <div
                          key={r.id}
                          className="w-full text-left p-3.5 bg-white border border-slate-150 hover:border-cyan-300 hover:bg-cyan-50/15 rounded-xl shadow-xs transition-all flex flex-col gap-1.5 group"
                        >
                          <div 
                            onClick={() => {
                              setSelectedRetailerId(r.id);
                              setOrderStep('catalog');
                            }}
                            className="cursor-pointer"
                          >
                            <div className="flex justify-between items-center w-full">
                              <span className="font-extrabold text-slate-900 text-sm group-hover:text-cyan-800 transition-colors">{r.shop_name}</span>
                              <span className="text-xs bg-slate-100 px-2 py-0.5 rounded font-bold text-slate-600">{r.retailer_code}</span>
                            </div>
                            <div className="flex justify-between text-xs text-slate-500 font-medium w-full mt-1">
                              <span>Owner: {r.owner_name} &bull; <strong className="text-slate-700">{r.city}</strong></span>
                              <span>Outstanding: <strong className={r.outstanding > 0 ? 'text-red-500 font-bold' : 'text-slate-600'}>₹{r.outstanding.toLocaleString()}</strong></span>
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-2 mt-0.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setViewRetailerOrdersId(r.id);
                              }}
                              className="px-2.5 py-1 bg-slate-100 hover:bg-cyan-50 hover:text-cyan-800 hover:border-cyan-200 border border-slate-200 text-slate-700 rounded-lg text-xs font-bold transition-all flex items-center gap-1 cursor-pointer"
                              title="View past orders for this shop"
                            >
                              <History className="w-3.5 h-3.5 text-cyan-600" />
                              <span>Past Orders ({rScopedCount})</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedRetailerId(r.id);
                                setOrderStep('catalog');
                              }}
                              className="text-xs font-bold text-cyan-600 hover:text-cyan-800 flex items-center gap-0.5 cursor-pointer"
                            >
                              <span>Take Order</span>
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                  {retailerMatches.length > RETAILER_CARDS_MAX && (
                    <p className="text-center text-[11px] font-semibold text-slate-500 py-2">
                      Showing {RETAILER_CARDS_MAX} of {retailerMatches.length} shops. Type more of the name to narrow down.
                    </p>
                  )}
                </div>
                </CatalogSearchWindow>
              </div>
            )}

            {/* STEP 2: CATALOGUE ORDER TAKING */}
            {orderStep === 'catalog' && selectedRetailer && (
              <div className="space-y-4">
                
                {/* Active Retailer Bar with Scoped Past Orders Shortcut */}
                <div className="p-3.5 bg-slate-900 text-white rounded-xl flex items-center justify-between shadow-sm gap-2">
                  <div className="min-w-0 flex-1">
                    <span className="text-xs font-bold text-cyan-400 uppercase tracking-wider block">Target Customer</span>
                    <span className="text-sm font-black leading-normal block truncate">{selectedRetailer.shop_name}</span>
                    <span className="text-xs text-slate-300 font-medium block truncate">
                      {selectedRetailer.city} &bull; Outstanding: ₹{selectedRetailer.outstanding.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setViewRetailerOrdersId(selectedRetailer.id)}
                      className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-cyan-300 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer transition-colors"
                      title="View past orders for this customer"
                    >
                      <History className="w-3.5 h-3.5" />
                      <span className="hidden xs:inline">Past Orders ({getRetailerScopedOrders(selectedRetailer.id).length})</span>
                      <span className="xs:hidden">Orders</span>
                    </button>
                    <button
                      onClick={() => setOrderStep('retailer')}
                      className="px-2.5 py-1.5 border border-slate-700 rounded-lg text-xs font-bold hover:bg-slate-800 cursor-pointer"
                    >
                      Change
                    </button>
                  </div>
                </div>

                <CatalogSearchWindow
                  value={productSearch}
                  onChange={setProductSearch}
                  placeholder="Search catalog products..."
                  cartCount={cartTotalItemCount}
                  resultCount={filteredProducts.length}
                  toolbar={
                  <select
                    value={selectedCategory}
                    onChange={(e) => setSelectedCategory(e.target.value)}
                    className="w-full h-11 border border-slate-200 bg-white rounded-lg px-2.5 text-sm font-semibold text-slate-700 outline-none"
                  >
                    {categoriesList.map(cat => (
                      <option key={cat} value={cat}>{cat}</option>
                    ))}
                  </select>
                  }
                >
                <div className="space-y-3">
                  {visibleProducts.map(p => {
                    const lots = getLotsCached(p.id);
                    const cartSig = lots.map(l => {
                      const c = getCartItem(`${p.id}__mrp_${l.mrp}`);
                      return `${l.mrp}:${c.cartonQty}:${c.looseQty}:${c.cartonRate ?? ''}:${c.looseRate ?? ''}`;
                    }).join('|');
                    return (
                      <SalesProductCard
                        key={p.id}
                        p={p}
                        lots={lots}
                        selectedMrp={selectedProductMrp[p.id]}
                        cartSig={cartSig}
                        getCartItem={getCartItemStable}
                        handleUpdateQty={handleUpdateQtyStable}
                        handleSetQty={handleSetQtyStable}
                        handleUpdateRate={handleUpdateRateStable}
                        setSelectedProductMrp={setSelectedProductMrp}
                        setRateHistoryProduct={setRateHistoryProduct}
                      />
                    );
                  })}
                  {visibleProducts.length < filteredProducts.length && (
                    <div ref={loadMoreRef} className="py-6 text-center text-xs font-semibold text-slate-500">
                      Showing {visibleProducts.length} of {filteredProducts.length} products. Scroll to see more.
                    </div>
                  )}
                </div>
                </CatalogSearchWindow>
              </div>
            )}

            {/* STEP 3: REVIEW CART */}
            {orderStep === 'cart' && selectedRetailer && (
              <div className="erp-card bg-white p-5 space-y-5 border-slate-100 shadow-sm">
                <div className="flex justify-between items-center border-b border-slate-100 pb-2">
                  <h3 className="text-sm font-bold text-slate-800 uppercase tracking-wide flex items-center gap-1.5">
                    <ShoppingCart className="w-4 h-4 text-cyan-600" />
                    <span>Selected Items Basket ({cartTotalItemCount})</span>
                  </h3>
                  <button
                    onClick={() => setOrderStep('catalog')}
                    className="text-xs text-indigo-600 font-bold hover:underline cursor-pointer"
                  >
                    Add More Items
                  </button>
                </div>

                {cartItemKeys.length === 0 ? (
                  <div className="text-center py-12 text-xs text-slate-400 font-semibold">Your basket is empty.</div>
                ) : (
                  <div className="space-y-4">
                    <div className="divide-y divide-slate-100 border border-slate-100 rounded-xl bg-slate-50/20 px-3">
                      {cartItemKeys.map(cartKey => {
                        const [prodId, mrpPart] = cartKey.includes('__mrp_') ? cartKey.split('__mrp_') : [cartKey, ''];
                        const prod = products.find(p => p.id === prodId)!;
                        const targetMrp = mrpPart ? parseFloat(mrpPart) : prod.mrp;
                        const lots = getProductMrpLots(prodId);
                        const lot = lots.find(l => l.mrp === targetMrp) || { mrp: targetMrp, selling_price: prod.selling_price, purchase_rate: prod.purchase_price };
                        const unitsPerPack = prod.units_per_box_carton || 1;
                        const { cartonRate, looseRate } = effRates(getCartItem(cartKey), prod, lot);
                        const tradeModeInfo = getProductTradeMode(prod);
                        const allowCarton = tradeModeInfo.allowCarton;
                        const allowPieces = tradeModeInfo.allowPieces;
                        const isPieceOnly = !allowCarton && allowPieces;

                        const cItem = getCartItem(cartKey);
                        const baseQty = (cItem.cartonQty * unitsPerPack) + cItem.looseQty;
                        const amounts = calculateItemAmounts(
                          cItem.cartonQty,
                          cItem.looseQty,
                          cartonRate,
                          looseRate,
                          0,
                          0,
                          prod.gst_percent
                        );

                        return (
                          <div key={cartKey} className="py-3.5 space-y-2.5 text-xs">
                            <div className="flex justify-between items-start gap-3">
                              <div className="flex-1">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-extrabold text-slate-900 text-sm block leading-tight">{prod.name}</span>
                                  <span className="px-2 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-300 rounded text-xs font-black">MRP ₹{targetMrp}</span>
                                </div>
                                <div className="flex flex-wrap items-center gap-2 mt-1">
                                  <span className="text-xs text-slate-500 font-medium">Packing: {isPieceOnly ? `1 ${prod.base_unit || 'Piece'}` : prod.pack_size}</span>
                                  <span className="text-xs font-bold text-indigo-700 bg-indigo-50 px-2.5 py-0.5 rounded border border-indigo-100">
                                    Total: {formatQuantityDisplay(baseQty, unitsPerPack, prod.trading_unit, prod.base_unit)}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => setRateHistoryProduct(prod)}
                                  className="mt-1 inline-flex items-center gap-1 text-xs text-cyan-700 hover:text-cyan-900 font-bold hover:underline cursor-pointer"
                                >
                                  <History className="w-3.5 h-3.5 text-cyan-600" />
                                  <span>View Last 5 Billing Rates</span>
                                </button>
                              </div>
                              <div className="text-right">
                                <span className="font-black text-slate-900 text-base block">₹{amounts.netTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                                {amounts.discountAmount > 0 && (
                                  <span className="text-xs text-red-500 font-bold block mt-0.5">
                                    -₹{amounts.discountAmount.toFixed(2)} disc
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Dual in-cart steppers & direct numeric entry */}
                            <div className={`grid ${allowCarton && allowPieces ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'} gap-2 bg-white p-2 rounded-lg border border-slate-150`}>
                              {allowCarton && (
                                <div className="flex items-center justify-between">
                                  <span className="text-xs font-bold text-slate-600 uppercase">{prod.trading_unit}s:</span>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateQty(cartKey, 'carton', -1)}
                                      className="w-9 h-9 sm:w-6 sm:h-6 bg-slate-100 hover:bg-slate-200 rounded flex items-center justify-center text-slate-700 font-bold cursor-pointer"
                                      title="Decrease 1 carton"
                                    >
                                      <Minus className="w-3.5 h-3.5" />
                                    </button>
                                    <input
                                      type="number"
                                      min="0"
                                      placeholder="0"
                                      value={cItem.cartonQty || ''}
                                      onChange={(e) => handleSetQty(cartKey, 'carton', parseInt(e.target.value) || 0)}
                                      className="w-12 border border-slate-300 bg-white rounded text-center py-0.5 font-black text-xs text-cyan-700 focus:border-cyan-500 focus:outline-none"
                                      title="Type carton quantity directly"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateQty(cartKey, 'carton', 1)}
                                      className="w-9 h-9 sm:w-6 sm:h-6 bg-cyan-600 text-white hover:bg-cyan-700 rounded flex items-center justify-center font-bold cursor-pointer"
                                      title="Increase 1 carton"
                                    >
                                      <Plus className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>
                              )}

                              {allowPieces && (
                                <div className="flex items-center justify-between">
                                  <span className="text-xs font-bold text-emerald-800 uppercase">{isPieceOnly ? (prod.base_unit || 'Pieces') : `Loose (${prod.base_unit || 'Pc'}):`}</span>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateQty(cartKey, 'loose', -1)}
                                      className="w-9 h-9 sm:w-6 sm:h-6 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 rounded flex items-center justify-center font-bold cursor-pointer"
                                      title="Decrease 1 loose unit"
                                    >
                                      <Minus className="w-3.5 h-3.5" />
                                    </button>
                                    <input
                                      type="number"
                                      min="0"
                                      placeholder="0"
                                      value={cItem.looseQty || ''}
                                      onChange={(e) => handleSetQty(cartKey, 'loose', parseInt(e.target.value) || 0)}
                                      className="w-12 border border-emerald-300 bg-white rounded text-center py-0.5 font-black text-xs text-emerald-700 focus:border-emerald-500 focus:outline-none"
                                      title="Type loose quantity directly"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateQty(cartKey, 'loose', 1)}
                                      className="w-9 h-9 sm:w-6 sm:h-6 bg-emerald-600 text-white hover:bg-emerald-700 rounded flex items-center justify-center font-bold cursor-pointer"
                                      title="Increase 1 loose unit"
                                    >
                                      <Plus className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>

                            {/* Inline Pending Warning Card in Sales Cart */}
                            {(() => {
                              const itemWarning = cartPendingWarnings.find(w => w.productId === prodId);
                              if (!itemWarning) return null;
                              return (
                                <PendingItemWarningCard
                                  warning={itemWarning}
                                  mode="inline"
                                />
                              );
                            })()}
                          </div>
                        );
                      })}
                    </div>

                    {/* Calculations Summary */}
                    <div className="p-3.5 bg-slate-50 border border-slate-100 rounded-xl space-y-2 text-xs font-semibold text-slate-600">
                      <div className="flex justify-between">
                        <span>Items Base Total</span>
                        <span>₹{subtotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                      </div>
                      {discountTotal > 0 && (
                        <div className="flex justify-between text-red-500 font-bold">
                          <span>Total Discount Deducted</span>
                          <span>-₹{discountTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                        </div>
                      )}
                      <div className="flex justify-between">
                        <span>GST Tax Amount</span>
                        <span>₹{gstTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                      </div>
                      <div className="flex justify-between border-t border-slate-200 pt-2 font-black text-slate-900 text-base">
                        <span>Grand Bill Total</span>
                        <span>₹{grand.toLocaleString('en-IN')}</span>
                      </div>
                    </div>

                    {hasZeroRate && <p className="text-xs font-bold text-red-600 text-center">A rate must be more than 0. Fix the highlighted rate, or clear it to use the listed rate.</p>}
                    <button
                      disabled={hasZeroRate}
                      onClick={() => setOrderStep('confirm')}
                      className="w-full py-3 disabled:opacity-50 disabled:cursor-not-allowed bg-cyan-600 hover:bg-cyan-700 text-white rounded-xl text-xs font-bold shadow-md shadow-cyan-900/10 transition-all text-center cursor-pointer"
                    >
                      Go to Order Confirmation
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* STEP 4: REVIEW & CONFIRM */}
            {orderStep === 'confirm' && selectedRetailer && (
              <div className="erp-card bg-white p-5 space-y-5 border-slate-100 shadow-sm text-xs font-semibold text-slate-600">
                <h3 className="text-sm font-bold text-slate-800 uppercase tracking-wider border-b border-slate-100 pb-3">Final Order Review</h3>
                
                {/* Pre-submit Multi-item Pending Order Warning Banner */}
                {cartPendingWarnings.length > 0 && (
                  <CartPendingSummaryBanner
                    warnings={cartPendingWarnings}
                    onReviewItems={() => setOrderStep('cart')}
                  />
                )}

                <div className="p-4 bg-slate-50 border border-slate-100 rounded-xl space-y-2">
                  <span className="text-xs font-bold text-slate-500 uppercase tracking-wide block">Selected Customer Details</span>
                  <p className="font-extrabold text-slate-900 text-sm">{selectedRetailer.shop_name}</p>
                  <p className="text-xs text-slate-500 mt-1">Delivery Address: {selectedRetailer.address}, {selectedRetailer.city}</p>
                  <p className="text-xs text-slate-500 mt-0.5">Mobile Phone: {selectedRetailer.mobile}</p>
                </div>

                <div className="p-4 bg-slate-50 border border-slate-100 rounded-xl space-y-2">
                  <span className="text-xs font-bold text-slate-500 uppercase tracking-wide block">Order Value metrics</span>
                  <div className="flex justify-between text-xs mt-1">
                    <span>Base Value</span>
                    <span>₹{subtotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                  </div>
                  {discountTotal > 0 && (
                    <div className="flex justify-between text-xs text-red-500 font-bold">
                      <span>Invoice Discount</span>
                      <span>-₹{discountTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-xs">
                    <span>GST Taxes</span>
                    <span>₹{gstTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                  </div>
                  <div className="flex justify-between border-t border-slate-200 pt-2 text-sm font-extrabold text-slate-900">
                    <span>Grand Total</span>
                    <span>₹{grand.toLocaleString('en-IN')}</span>
                  </div>
                </div>

                <div className="space-y-2">
                  <span className="text-xs font-bold text-slate-500 uppercase tracking-wide">Fulfillment items list</span>
                  <div className="border border-slate-100 rounded-xl divide-y divide-slate-100 px-3">
                    {cartItemKeys.map(cartKey => {
                      const [prodId, mrpPart] = cartKey.includes('__mrp_') ? cartKey.split('__mrp_') : [cartKey, ''];
                      const prod = products.find(p => p.id === prodId)!;
                      const targetMrp = mrpPart ? parseFloat(mrpPart) : prod.mrp;
                      const lots = getProductMrpLots(prodId);
                      const lot = lots.find(l => l.mrp === targetMrp) || { mrp: targetMrp, selling_price: prod.selling_price, purchase_rate: prod.purchase_price };
                      const unitsPerPack = prod.units_per_box_carton || 1;
                      const { cartonRate, looseRate } = effRates(getCartItem(cartKey), prod, lot);

                      const cItem = getCartItem(cartKey);
                      const baseQty = (cItem.cartonQty * unitsPerPack) + cItem.looseQty;
                      const amounts = calculateItemAmounts(
                        cItem.cartonQty,
                        cItem.looseQty,
                        cartonRate,
                        looseRate,
                        0,
                        0,
                        prod.gst_percent
                      );

                      return (
                        <div key={cartKey} className="py-2.5 flex justify-between items-center text-slate-700">
                          <div>
                            <div className="flex items-center gap-1.5">
                              <span className="font-bold text-slate-900 text-xs">{prod.name}</span>
                              <span className="px-1.5 py-0.2 bg-emerald-50 text-emerald-800 border border-emerald-300 rounded text-xs font-black">MRP ₹{targetMrp}</span>
                            </div>
                            <span className="text-xs text-cyan-800 font-bold block mt-0.5">
                              {formatQuantityDisplay(baseQty, unitsPerPack, prod.trading_unit, prod.base_unit)}
                            </span>
                          </div>
                          <span className="font-bold text-slate-900 text-sm">₹{amounts.netTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label htmlFor="order-note" className="text-xs font-bold text-slate-700">Note for this order <span className="font-normal text-slate-500">(optional)</span></label>
                  <textarea
                    id="order-note"
                    value={orderNote}
                    onChange={(e) => setOrderNote(e.target.value.slice(0, 500))}
                    rows={3}
                    placeholder="For example: deliver after 4 pm, send fresh stock, call before delivery"
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-800 outline-none focus:border-cyan-500 focus:ring-2 focus:ring-cyan-100 resize-y"
                  />
                  <span className="text-[11px] text-slate-500">The packer, the biller and the office will see this note.</span>
                </div>

                <div className="flex gap-3 pt-2">
                  <button
                    onClick={() => setOrderStep('cart')}
                    className="flex-1 py-2.5 border border-slate-250 hover:bg-slate-50 text-slate-600 rounded-lg font-bold text-center cursor-pointer text-xs"
                  >
                    Edit Cart
                  </button>
                  <button
                    onClick={handlePlaceOrderClick}
                    className="flex-1 py-2.5 bg-cyan-600 hover:bg-cyan-700 text-white rounded-lg font-bold shadow-md shadow-cyan-900/10 active:scale-95 transition-all text-center cursor-pointer text-xs"
                  >
                    CONFIRM &amp; PLACE ORDER
                  </button>
                </div>
              </div>
            )}

          </div>
        )}

        {/* ========================================================
            TAB 2: SALES BOOK / ORDERS HISTORY (ROLE-SCOPED)
            ======================================================== */}
        {activeTab === 'history' && orderStep !== 'success' && (
          <div className="space-y-3.5">
            {/* Header & Role Scope Banner */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-1">
              <h3 className="text-xs font-black text-slate-800 uppercase tracking-wide flex items-center gap-1.5">
                <History className="w-4 h-4 text-cyan-600" />
                <span>Booked Sales Orders ({salesHistory.length})</span>
              </h3>
              
              {isCompanySalesperson ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-black px-2.5 py-0.5 bg-purple-50 text-purple-800 border border-purple-200 rounded-md shrink-0">
                  <Lock className="w-3 h-3 text-purple-600" />
                  <span>Scoped: {assignedCompanies.join(', ') || 'Company Brand'}</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[11px] font-black px-2.5 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-md shrink-0">
                  <ShieldCheck className="w-3 h-3 text-emerald-600" />
                  <span>Full Distributor Access</span>
                </span>
              )}
            </div>

            {/* Scope Explanation Banner */}
            {isCompanySalesperson && (
              <div className="p-2.5 bg-purple-50/80 border border-purple-200 rounded-xl text-xs text-purple-900 flex items-start gap-2">
                <Info className="w-4 h-4 text-purple-600 shrink-0 mt-0.5" />
                <div className="text-[11px] leading-relaxed">
                  <strong>Brand Scope Active:</strong> Displaying only orders and line items for <strong className="underline">{assignedCompanies.join(', ') || 'your assigned company'}</strong>. Competing products and other manufacturer sales figures are hidden.
                </div>
              </div>
            )}

            {/* Filter toolbar */}
            <div className="flex gap-2">
              <div className="flex-1">
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="Filter by Order # or Shop name..."
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-cyan-500 shadow-2xs"
                />
              </div>
              <select
                value={historyFilterRetailer}
                onChange={(e) => setHistoryFilterRetailer(e.target.value)}
                className="bg-white border border-slate-200 rounded-xl px-2.5 py-2 text-xs font-bold text-slate-700 focus:outline-none cursor-pointer max-w-[140px] truncate shadow-2xs"
              >
                <option value="ALL">All Parties</option>
                {retailers.filter(r => !isWalkInRetailerId(r.id)).map(r => (
                  <option key={r.id} value={r.id}>{r.shop_name}</option>
                ))}
              </select>
            </div>

            {salesHistory.length === 0 ? (
              <div className="text-center py-12 bg-white border border-slate-150 rounded-xl text-xs text-slate-400 space-y-2 p-4">
                <Package className="w-8 h-8 text-slate-300 mx-auto" />
                <p className="font-bold text-slate-600">No scoped orders found</p>
                <p className="text-[11px]">
                  {isCompanySalesperson 
                    ? `There are no orders booked containing products from ${assignedCompanies.join(', ') || 'your assigned brand'}.`
                    : 'No orders have been recorded in this session yet.'}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {salesHistory.map(ord => {
                  const retObj = retailers.find(r => r.id === ord.retailer_id);
                  const isScopedOrder = ord.is_scoped_view;
                  const visibleItemCount = ord.items?.length || 0;
                  const totalOriginal = ord.total_original_items_count || visibleItemCount;
                  const shopStatus = flowCustomerStatus(ord, freeStockForStatus);
                  const isUnconfirmed = shopStatus.tone === 'blue';

                  return (
                    <div 
                      key={ord.id} 
                      className={`erp-card bg-white p-3.5 space-y-2.5 text-xs transition-all cursor-pointer shadow-xs group ${
                        isUnconfirmed ? 'border-indigo-300 ring-1 ring-indigo-100 hover:border-indigo-400' : 'hover:border-cyan-400'
                      }`}
                      onClick={() => setOrderForReview(ord)}
                    >
                      <div className="flex justify-between items-start gap-2">
                        <div>
                          <span className="font-black text-slate-900 text-sm block group-hover:text-cyan-700 transition-colors">{ord.order_number}</span>
                          <span className="text-[11px] text-slate-500 font-medium block mt-0.5">
                            Shop: <strong className="text-slate-800 font-bold">{retObj?.shop_name || 'Party'}</strong> &bull; {retObj?.city || ''}
                          </span>
                        </div>
                        <span className={`px-2 py-0.5 rounded-[4px] text-[10px] font-black uppercase tracking-wider shrink-0 ${
                          shopStatus.tone === 'blue' ? 'bg-indigo-100 text-indigo-900 border border-indigo-300' :
                          shopStatus.tone === 'sky' ? 'bg-sky-100 text-sky-900 border border-sky-300' :
                          shopStatus.tone === 'green' ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' :
                          shopStatus.tone === 'amber' ? 'bg-amber-100 text-amber-900 border border-amber-300' :
                          'badge-cancelled'
                        }`}>
                          {shopStatus.label}
                        </span>
                      </div>

                      {/* Scoped Brand Tag & Recalculated Values */}
                      <div className="flex items-center justify-between bg-slate-50 p-2 rounded-lg border border-slate-150 text-xs">
                        <div className="flex items-center gap-1.5">
                          {isScopedOrder ? (
                            <span className="px-1.5 py-0.5 bg-purple-100 text-purple-800 rounded font-black text-[10px] flex items-center gap-1">
                              <Lock className="w-3 h-3" />
                              <span>{visibleItemCount} Brand Item{visibleItemCount !== 1 ? 's' : ''}</span>
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 bg-slate-200 text-slate-700 rounded font-black text-[10px]">
                              {visibleItemCount} Total Line Items
                            </span>
                          )}
                          {isScopedOrder && totalOriginal > visibleItemCount && (
                            <span className="text-[10px] text-slate-400 font-medium">
                              ({totalOriginal - visibleItemCount} other items masked)
                            </span>
                          )}
                        </div>
                        <div className="text-right">
                          <span className="text-[10px] text-slate-400 uppercase font-bold block">{isScopedOrder ? 'Brand Subtotal' : 'Order Total'}</span>
                          <span className="font-black text-slate-900 text-sm">₹{ord.total_amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                        </div>
                      </div>

                      {/* Line items with dual quantity format */}
                      {ord.items && ord.items.length > 0 && (
                        <div className="pt-1 space-y-1">
                          {ord.items.slice(0, 3).map((it, idx) => {
                            const p = products.find(prod => prod.id === it.product_id);
                            const unitsPerPack = it.units_per_box_carton || p?.units_per_box_carton || 1;
                            const totalBase = it.base_qty || it.quantity || 0;
                            return (
                              <div key={idx} className="flex justify-between text-[11px] text-slate-600">
                                <span className="break-words min-w-0 pr-2">
                                  &bull; {p?.name || it.product_name || 'Product'} ({formatQuantityDisplay(totalBase, unitsPerPack, it.trading_unit || p?.trading_unit, it.base_unit || p?.base_unit)})
                                </span>
                                <span className="font-bold text-slate-800 shrink-0">₹{it.total_amount?.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                              </div>
                            );
                          })}
                          {ord.items.length > 3 && (
                            <p className="text-[10px] text-cyan-700 font-bold italic pt-0.5">
                              + {ord.items.length - 3} more items in this order (click to view)
                            </p>
                          )}
                        </div>
                      )}

                      <div className="flex justify-between items-center border-t border-slate-100 pt-2 text-xs">
                        <span className="text-slate-400 text-[11px]">📅 {new Date(ord.order_date).toLocaleDateString('en-IN')}</span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOrderForReview(ord);
                            }}
                            className="px-2.5 py-1 rounded text-[11px] font-bold flex items-center gap-1 transition-colors cursor-pointer text-slate-700 hover:text-cyan-700 hover:underline"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Details</span>
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRepeatOrder(ord);
                            }}
                            className="px-2.5 py-1 bg-cyan-50 hover:bg-cyan-100 text-cyan-800 border border-cyan-200 rounded text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Repeat</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* STEP 5: SUCCESS STATE VIEW */}
        {orderStep === 'success' && (
          <div className="erp-card bg-white p-8 text-center max-w-md mx-auto space-y-6 border-slate-100 shadow-lg mt-6">
            <div className="inline-flex items-center justify-center p-3 bg-amber-50 text-amber-600 rounded-full">
              <Clock className="w-12 h-12" />
            </div>
            
            <div className="space-y-1">
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-100 text-amber-800 border border-amber-300 inline-block mb-1">
                Order received
              </span>
              <h3 className="text-lg font-black text-slate-800 uppercase tracking-wide">SALES ORDER BOOKED</h3>
              <p className="text-xs text-slate-500">The order has been sent for packing and billing. You can track it in the Order Book.</p>
            </div>

            <div className="p-4 bg-slate-50 border border-slate-100 rounded-xl font-mono text-xs">
              <span className="text-slate-400 block text-xs uppercase font-bold">Sales Order Reference ID</span>
              <strong className="text-slate-800 text-sm mt-1 block">{latestOrderNum}</strong>
            </div>

            <button
              type="button"
              onClick={() => {
                const target = orders.find(o => o.order_number === latestOrderNum) || orderForReview;
                if (target) setOrderForReview(target);
              }}
              className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black uppercase tracking-wide shadow-md shadow-emerald-900/10 flex items-center justify-center gap-2 cursor-pointer transition-all active:scale-95"
            >
              <CheckCircle className="w-4 h-4" />
              <span>View Order</span>
            </button>

            <div className="flex gap-3">
              <button
                onClick={() => {
                  setOrderStep('retailer');
                  setActiveTab('history');
                }}
                className="flex-1 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold shadow-sm transition-all cursor-pointer"
              >
                View Booked Orders
              </button>
              <button
                onClick={() => {
                  setOrderStep('retailer');
                  setActiveTab('order');
                }}
                className="flex-1 py-2.5 bg-cyan-600 hover:bg-cyan-700 text-white rounded-lg text-xs font-bold shadow-sm transition-all cursor-pointer"
              >
                Start New Order
              </button>
            </div>
          </div>
        )}

      </main>

      {/* Floating cart bar for Catalogue ordering step */}
      {activeTab === 'order' && orderStep === 'catalog' && cartTotalItemCount > 0 && (
        <div className="fixed bottom-0 left-0 right-0 z-40 bg-slate-900 text-white p-4 border-t border-slate-800 rounded-t-2xl shadow-2xl flex flex-col gap-3 max-w-md mx-auto no-print">
          <div className="flex justify-between items-center text-xs font-semibold">
            <div>
              <span className="font-medium text-slate-400 block text-xs">Basket: {cartTotalItemCount} item types</span>
              <span className="text-base font-black text-white mt-0.5 block">₹{grand.toLocaleString('en-IN')} (incl. GST)</span>
            </div>
            <button
              onClick={() => setOrderStep('cart')}
              className="flex items-center justify-center gap-2 px-5 py-3 bg-cyan-600 hover:bg-cyan-700 text-white rounded-xl text-xs font-bold shadow-md active:scale-95 transition-all cursor-pointer"
            >
              <span>Review Order Cart</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Last 5 Billing Rates Modal */}
      {rateHistoryProduct && selectedRetailer && (
        <LastBillingRatesModal
          isOpen={!!rateHistoryProduct}
          onClose={() => setRateHistoryProduct(null)}
          retailerId={selectedRetailer.id}
          productId={rateHistoryProduct.id}
          tradingUnit={rateHistoryProduct.trading_unit}
        />
      )}

      {/* Register New Shop Modal for Salesperson */}
      <AddRetailerModal
        isOpen={addRetailerModalOpen}
        onClose={() => setAddRetailerModalOpen(false)}
        isQuickAdd={true}
        title="Register New Shop (Field Booking)"
        defaultCity={selectedRetailer?.city || 'Khachrod'}
        salesmanId={currentUser?.id || null}
        onSuccess={(newRetailer, info) => {
          setSelectedRetailerId(newRetailer.id);
          setOrderStep('catalog');
          setSalesToast({
            message: `Shop "${newRetailer.shop_name}" registered! Starting order booking.${info ? ` ${info}` : ''}`,
            type: 'success'
          });
        }}
      />

      {/* Modal 1: RETAILER PAST ORDERS HISTORY MODAL (z-50) */}
      {viewRetailerOrdersId && (
        <div 
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto animate-in fade-in duration-200"
          onClick={(e) => {
            if (e.target === e.currentTarget) setViewRetailerOrdersId(null);
          }}
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden my-auto">
            {/* Modal Header */}
            {(() => {
              const targetRet = retailers.find(r => r.id === viewRetailerOrdersId);
              const retailerScopedOrders = getRetailerScopedOrders(viewRetailerOrdersId);

              return (
                <>
                  <div className="px-5 py-4 border-b border-slate-150 flex items-center justify-between bg-slate-50/80 sticky top-0 z-10">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-lg bg-cyan-600 text-white flex items-center justify-center font-bold">
                        <Store className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-black text-slate-900">{targetRet?.shop_name || 'Party Orders'}</h3>
                          {targetRet?.retailer_code && (
                            <span className="px-1.5 py-0.5 bg-slate-100 text-slate-600 font-mono text-[10px] font-bold rounded">
                              {targetRet.retailer_code}
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] text-slate-500 font-medium">
                          {targetRet?.city || ''} &bull; Past Orders in your scope ({retailerScopedOrders.length})
                        </span>
                      </div>
                    </div>
                    <button
                      onClick={() => setViewRetailerOrdersId(null)}
                      className="w-8 h-8 rounded-lg hover:bg-slate-200 flex items-center justify-center text-slate-400 hover:text-slate-700 transition-colors cursor-pointer"
                      title="Close window"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Modal Body */}
                  <div className="p-5 space-y-3 overflow-y-auto flex-1">
                    {/* Scope Indicator */}
                    {isCompanySalesperson ? (
                      <div className="p-2.5 bg-purple-50 border border-purple-200 rounded-xl text-xs text-purple-900 flex items-center gap-2">
                        <Lock className="w-4 h-4 text-purple-700 shrink-0" />
                        <span className="text-[11px] leading-tight">
                          Displaying orders containing products for <strong>{assignedCompanies.join(', ') || 'your assigned company'}</strong>. Competing brand orders are filtered out.
                        </span>
                      </div>
                    ) : (
                      <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-900 flex items-center gap-2">
                        <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                        <span className="text-[11px]">
                          <strong>Full Access:</strong> Showing all past orders for this party across all brands.
                        </span>
                      </div>
                    )}

                    {/* Orders List */}
                    {retailerScopedOrders.length === 0 ? (
                      <div className="text-center py-10 bg-slate-50 border border-slate-150 rounded-xl text-xs text-slate-400 space-y-2 p-4">
                        <Package className="w-8 h-8 text-slate-300 mx-auto" />
                        <p className="font-bold text-slate-600">No past orders in your brand scope</p>
                        <p className="text-[11px]">
                          {isCompanySalesperson
                            ? `This party has no past orders containing items from ${assignedCompanies.join(', ') || 'your brand'}.`
                            : 'This party has no booked orders yet.'}
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {retailerScopedOrders.map(ord => {
                          const isScoped = ord.is_scoped_view;
                          const visibleCount = ord.items?.length || 0;
                          return (
                            <div
                              key={ord.id}
                              className="p-3 bg-white border border-slate-200 hover:border-cyan-400 rounded-xl space-y-2 shadow-2xs transition-all cursor-pointer group"
                              onClick={() => {
                                setSelectedOrderForModal(ord);
                              }}
                            >
                              <div className="flex justify-between items-start">
                                <div>
                                  <div className="flex items-center gap-2">
                                    <span className="font-bold text-slate-900 group-hover:text-cyan-700 transition-colors">{ord.order_number}</span>
                                    {isScoped && (
                                      <span className="px-1.5 py-0.2 bg-purple-100 text-purple-800 rounded text-[10px] font-black flex items-center gap-0.5">
                                        <Lock className="w-2.5 h-2.5" />
                                        <span>Scoped</span>
                                      </span>
                                    )}
                                  </div>
                                  <span className="text-[11px] text-slate-400 font-medium block mt-0.5">
                                    📅 {new Date(ord.order_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
                                  </span>
                                </div>
                                <span className={`px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-wider ${
                                  ord.status === 'Submitted' ? 'badge-submitted' :
                                  ord.status === 'Under Review' ? 'badge-under-review' :
                                  ord.status === 'Confirmed' ? 'badge-confirmed' :
                                  ord.status === 'Partially Confirmed' ? 'badge-partially-confirmed' :
                                  ord.status === 'Packed' ? 'bg-amber-100 text-amber-800 border border-amber-300' :
                                  ord.status === 'Dispatched' ? 'badge-dispatched' :
                                  ord.status === 'Delivered' ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' :
                                  'badge-cancelled'
                                }`}>
                                  {ord.status}
                                </span>
                              </div>

                              <div className="flex justify-between items-center text-xs pt-1 border-t border-slate-100">
                                <span className="text-slate-500 font-medium text-[11px]">
                                  {visibleCount} visible line item{visibleCount !== 1 ? 's' : ''}
                                </span>
                                <div className="text-right">
                                  <span className="font-mono font-black text-slate-900 text-sm">
                                    ₹{ord.total_amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                                  </span>
                                </div>
                              </div>

                              <div className="flex justify-end gap-2 pt-1">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedOrderForModal(ord);
                                  }}
                                  className="px-2.5 py-1 bg-cyan-600 hover:bg-cyan-700 text-white rounded text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors shadow-2xs"
                                >
                                  <Eye className="w-3 h-3" />
                                  <span>View Breakdown</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleRepeatOrder(ord);
                                    setViewRetailerOrdersId(null);
                                  }}
                                  className="px-2.5 py-1 bg-cyan-50 hover:bg-cyan-100 text-cyan-800 border border-cyan-200 rounded text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  <span>Repeat</span>
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Modal Footer */}
                  <div className="px-5 py-3.5 border-t border-slate-150 bg-slate-50 flex gap-2.5 justify-between">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedRetailerId(viewRetailerOrdersId);
                        setOrderStep('catalog');
                        setActiveTab('order');
                        setViewRetailerOrdersId(null);
                      }}
                      className="px-4 py-2 bg-cyan-600 hover:bg-cyan-700 text-white rounded-xl font-bold text-xs flex items-center gap-1.5 shadow-sm active:scale-95 transition-all cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Book New Order for this Shop</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewRetailerOrdersId(null)}
                      className="px-4 py-2 border border-slate-250 hover:bg-slate-100 text-slate-700 rounded-xl font-bold text-xs cursor-pointer transition-colors"
                    >
                      Close
                    </button>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* Modal 2: SCOPED ORDER DETAILS BREAKDOWN MODAL (z-[70] - Top Layer) */}
      {selectedOrderForModal && (
        <div 
          className="fixed inset-0 z-[70] bg-slate-900/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto animate-in fade-in duration-200"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedOrderForModal(null);
          }}
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden my-auto animate-in zoom-in-95 duration-150">
            {/* Modal Header */}
            <div className="px-5 py-4 border-b border-slate-150 flex items-center justify-between bg-slate-50/90 sticky top-0 z-10">
              <div className="flex items-center gap-2.5">
                {viewRetailerOrdersId && (
                  <button
                    type="button"
                    onClick={() => setSelectedOrderForModal(null)}
                    className="px-2.5 py-1.5 bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer transition-colors mr-1 shadow-2xs"
                    title="Return to Party Orders List"
                  >
                    <ArrowLeft className="w-3.5 h-3.5 text-slate-600" />
                    <span>Back</span>
                  </button>
                )}
                <div className="w-8 h-8 rounded-lg bg-cyan-100 text-cyan-800 flex items-center justify-center font-black shrink-0">
                  <FileText className="w-4 h-4" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-black text-slate-900">{selectedOrderForModal.order_number}</h3>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-wider ${
                      selectedOrderForModal.status === 'Submitted' ? 'badge-submitted' :
                      selectedOrderForModal.status === 'Under Review' ? 'badge-under-review' :
                      selectedOrderForModal.status === 'Confirmed' ? 'badge-confirmed' :
                      selectedOrderForModal.status === 'Partially Confirmed' ? 'badge-partially-confirmed' :
                      selectedOrderForModal.status === 'Packed' ? 'bg-amber-100 text-amber-800 border border-amber-300' :
                      selectedOrderForModal.status === 'Dispatched' ? 'badge-dispatched' :
                      selectedOrderForModal.status === 'Delivered' ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' :
                      'badge-cancelled'
                    }`}>
                      {selectedOrderForModal.status}
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-500 font-medium">
                    📅 {new Date(selectedOrderForModal.order_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
                  </span>
                </div>
              </div>
              <button
                onClick={() => setSelectedOrderForModal(null)}
                className="w-8 h-8 rounded-lg hover:bg-slate-200 flex items-center justify-center text-slate-400 hover:text-slate-700 transition-colors cursor-pointer"
                title="Close Breakdown"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 space-y-4 overflow-y-auto flex-1">
              {/* Retailer Info Header */}
              {(() => {
                const ret = retailers.find(r => r.id === selectedOrderForModal.retailer_id);
                return (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs">
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Customer / Shop</span>
                      <strong className="text-slate-900 text-sm">{ret?.shop_name || 'Party'}</strong>
                      <span className="text-slate-500 block text-[11px] mt-0.5">{ret?.owner_name} &bull; {ret?.city || ''} {ret?.mobile ? `(${ret.mobile})` : ''}</span>
                    </div>
                    {ret?.retailer_code && (
                      <span className="self-start sm:self-auto px-2 py-1 bg-white border border-slate-200 rounded font-mono text-[11px] font-bold text-slate-700">
                        {ret.retailer_code}
                      </span>
                    )}
                  </div>
                );
              })()}

              {/* Role Scope Notice Banner */}
              {isCompanySalesperson || selectedOrderForModal.is_scoped_view ? (
                <div className="p-3 bg-purple-50 border border-purple-200 rounded-xl text-xs text-purple-900 space-y-1">
                  <div className="flex items-center gap-1.5 font-bold">
                    <Lock className="w-3.5 h-3.5 text-purple-700 shrink-0" />
                    <span>Company Salesperson Scope Active: {assignedCompanies.join(', ') || 'Assigned Brand'}</span>
                  </div>
                  <p className="text-[11px] text-purple-800 leading-relaxed pl-5">
                    Showing ONLY the items and invoice values for your assigned manufacturer. Other company items ({selectedOrderForModal.total_original_items_count ? selectedOrderForModal.total_original_items_count - (selectedOrderForModal.items?.length || 0) : 0} items) are strictly masked.
                  </p>
                </div>
              ) : (
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-900 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span className="text-[11px] font-medium">
                    <strong>Distributor Full Access:</strong> Displaying complete order breakdown across all product brands and categories.
                  </span>
                </div>
              )}

              {/* Line items table */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-black text-slate-700 uppercase tracking-wider">
                    Line Items ({selectedOrderForModal.items?.length || 0})
                  </span>
                  <span className="text-[11px] text-slate-400 font-medium">
                    Prices inclusive of applicable GST
                  </span>
                </div>

                <div className="border border-slate-200 rounded-xl overflow-hidden shadow-2xs">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                        <th className="py-2.5 px-3">#</th>
                        <th className="py-2.5 px-3">Product Name</th>
                        <th className="py-2.5 px-3 text-center">Quantity</th>
                        <th className="py-2.5 px-3 text-right">Rate</th>
                        <th className="py-2.5 px-3 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {selectedOrderForModal.items && selectedOrderForModal.items.length > 0 ? (
                        selectedOrderForModal.items.map((it, idx) => {
                          const prod = products.find(p => p.id === it.product_id);
                          const unitsPerPack = it.units_per_box_carton || prod?.units_per_box_carton || 1;
                          const totalBase = it.base_qty ?? it.quantity ?? 0;
                          const tradingUnit = it.trading_unit || prod?.trading_unit || 'Carton';
                          const baseUnit = it.base_unit || prod?.base_unit || 'Piece';
                          const targetMrp = it.selected_mrp || prod?.mrp;

                          return (
                            <tr key={idx} className="hover:bg-slate-50/70 transition-colors">
                              <td className="py-2.5 px-3 font-mono text-[11px] text-slate-400">{idx + 1}</td>
                              <td className="py-2.5 px-3">
                                <div className="font-bold text-slate-900 text-xs">{prod?.name || it.product_name || 'Product'}</div>
                                <div className="flex items-center gap-1.5 mt-0.5">
                                  {targetMrp && (
                                    <span className="text-[10px] font-bold px-1.5 py-0.2 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded">
                                      MRP ₹{targetMrp}
                                    </span>
                                  )}
                                  {prod?.brand && (
                                    <span className="text-[10px] text-slate-500 font-medium">Brand: {prod.brand}</span>
                                  )}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 text-center">
                                <span className="font-bold text-cyan-900 block text-xs">
                                  {formatQuantityDisplay(totalBase, unitsPerPack, tradingUnit, baseUnit)}
                                </span>
                                {(it.carton_qty || 0) > 0 && (it.loose_qty || 0) > 0 && (
                                  <span className="text-[10px] text-slate-400 block mt-0.5">
                                    {it.carton_qty} Ctn + {it.loose_qty} Loose
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono text-slate-700">
                                ₹{(it.rate || it.carton_rate || it.loose_rate || prod?.selling_price || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                                ₹{(it.total_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                              </td>
                            </tr>
                          );
                        })
                      ) : (
                        <tr>
                          <td colSpan={5} className="py-6 text-center text-slate-400 italic">
                            No visible items in your assigned brand scope for this order.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Order Scope Summary Stats */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center pb-2 border-b border-slate-200">
                  <div className="p-2 bg-white rounded-lg border border-slate-150">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block">Visible Items</span>
                    <strong className="text-slate-900 text-sm">
                      {selectedOrderForModal.total_visible_items || selectedOrderForModal.items?.length || 0}
                    </strong>
                  </div>
                  <div className="p-2 bg-white rounded-lg border border-slate-150">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block">Total Pieces</span>
                    <strong className="text-slate-900 text-sm">
                      {selectedOrderForModal.total_visible_pieces || selectedOrderForModal.items?.reduce((sum, it) => sum + (it.base_qty ?? it.quantity ?? 0), 0) || 0}
                    </strong>
                  </div>
                  <div className="p-2 bg-white rounded-lg border border-slate-150">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block">Cartons / Boxes</span>
                    <strong className="text-slate-900 text-sm">
                      {selectedOrderForModal.total_visible_cartons || selectedOrderForModal.items?.reduce((sum, it) => sum + (it.carton_qty || 0), 0) || 0}
                    </strong>
                  </div>
                  <div className="p-2 bg-white rounded-lg border border-slate-150">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block">Loose Units</span>
                    <strong className="text-slate-900 text-sm">
                      {selectedOrderForModal.total_visible_loose || selectedOrderForModal.items?.reduce((sum, it) => sum + (it.loose_qty || 0), 0) || 0}
                    </strong>
                  </div>
                </div>

                <div className="flex justify-between items-center pt-1 text-slate-900">
                  <div>
                    <span className="text-xs font-black uppercase tracking-wide block">
                      {isCompanySalesperson || selectedOrderForModal.is_scoped_view ? 'Scoped Brand Total' : 'Order Invoice Total'}
                    </span>
                    {(isCompanySalesperson || selectedOrderForModal.is_scoped_view) && (
                      <span className="text-[10px] text-purple-700 font-semibold">
                        Calculated exclusively on visible brand items
                      </span>
                    )}
                  </div>
                  <span className="text-base font-black text-cyan-900 font-mono">
                    ₹{selectedOrderForModal.total_amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                  </span>
                </div>
              </div>
            </div>

            {/* Modal Footer Actions */}
            <div className="px-5 py-3.5 border-t border-slate-150 bg-slate-50 flex gap-2.5 justify-end">
              <button
                type="button"
                onClick={() => setSelectedOrderForModal(null)}
                className="px-4 py-2 border border-slate-250 hover:bg-slate-100 text-slate-700 rounded-xl font-bold text-xs cursor-pointer transition-colors"
              >
                {viewRetailerOrdersId ? 'Back to Orders List' : 'Close'}
              </button>
              <button
                type="button"
                onClick={() => {
                  handleRepeatOrder(selectedOrderForModal);
                  setSelectedOrderForModal(null);
                  setViewRetailerOrdersId(null);
                }}
                className="px-4 py-2 bg-cyan-600 hover:bg-cyan-700 text-white rounded-xl font-bold text-xs flex items-center gap-1.5 shadow-sm active:scale-95 transition-all cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Repeat Order (Visible Items)</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pending Delivery Warning Confirmation Modal */}
      {showPendingWarningModal && (
        <PendingDeliveryWarningModal
          warnings={pendingWarningsForOrder}
          retailerName={selectedRetailer?.shop_name}
          retailerCode={selectedRetailer?.retailer_code}
          onReviewOrder={() => setShowPendingWarningModal(false)}
          onProceedWithOrder={executePlaceOrder}
        />
      )}

      {/* Mandatory Order Review Modal */}
      {orderForReview && (
        <OrderReviewModal
          orderId={orderForReview.id}
          isOpen={!!orderForReview}
          onClose={() => setOrderForReview(null)}
          onOrderConfirmed={(confirmed) => {
            setOrderForReview(null);
            setSalesToast({ message: `Order ${confirmed.order_number} confirmed successfully!`, type: 'success' });
          }}
          onOrderUpdated={(updated) => {
            setOrderForReview(updated);
          }}
          onOrderCancelled={() => {
            setOrderForReview(null);
            setSalesToast({ message: 'Order cancelled.', type: 'info' });
          }}
          role={currentUser?.role || 'sales_dist'}
        />
      )}

      {/* Toast Notification */}
      {salesToast && (
        <div className="fixed bottom-24 left-3 right-3 sm:left-auto sm:bottom-6 sm:right-6 z-50 flex items-center gap-3 px-4 py-3 rounded-xl bg-slate-900 text-white border border-slate-700 shadow-2xl text-xs font-bold animate-in slide-in-from-bottom-3 duration-200 sm:max-w-sm">
          <div className="w-2.5 h-2.5 rounded-full bg-emerald-400 flex-shrink-0" />
          <span className="flex-1">{salesToast.message}</span>
          <button onClick={() => setSalesToast(null)} className="text-slate-400 hover:text-white p-1">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

// PERFORMANCE: one catalogue card. Re-renders only when its own data or cart lines change.
type SalesLot = { mrp: number; selling_price: number; purchase_rate: number; available_qty: number };
interface SalesCardProps {
  p: Product;
  lots: SalesLot[];
  selectedMrp?: number;
  cartSig: string;
  getCartItem: (cartKey: string) => SalespersonCartItem;
  handleUpdateQty: (cartKey: string, type: 'carton' | 'loose', delta: number) => void;
  handleSetQty: (cartKey: string, type: 'carton' | 'loose', val: number) => void;
  handleUpdateRate: (cartKey: string, type: 'carton' | 'loose', rate: number | undefined) => void;
  setSelectedProductMrp: React.Dispatch<React.SetStateAction<{ [productId: string]: number }>>;
  setRateHistoryProduct: (p: Product) => void;
}
const SalesProductCard = React.memo(function SalesProductCard({
  p, lots, selectedMrp, getCartItem, handleUpdateQty, handleSetQty, handleUpdateRate, setSelectedProductMrp, setRateHistoryProduct
}: SalesCardProps) {
                    const activeMrp = selectedMrp || lots[0]?.mrp || p.mrp;
                    const activeLot = lots.find(l => l.mrp === activeMrp) || lots[0] || {
                      mrp: p.mrp,
                      selling_price: p.selling_price,
                      purchase_rate: p.purchase_price,
                      available_qty: 0
                    };
                    const cartKey = `${p.id}__mrp_${activeMrp}`;
                    const cItem = getCartItem(cartKey);
                    const unitsPerPack = p.units_per_box_carton || 1;
                    const cartonRate = activeLot.selling_price || p.selling_price;
                    const looseRate = p.loose_price_mode === 'manual' && p.loose_selling_price != null
                      ? p.loose_selling_price
                      : (cartonRate / unitsPerPack);
                    
                    const tradeModeInfo = getProductTradeMode(p);
                    const allowCarton = tradeModeInfo.allowCarton;
                    const allowPieces = tradeModeInfo.allowPieces;
                    const isCartonOnly = allowCarton && !allowPieces;
                    const isPieceOnly = !allowCarton && allowPieces;
                    const isBoth = allowCarton && allowPieces;
                    
                    const stock = activeLot.available_qty;
                    const hasCart = cItem.cartonQty > 0 || cItem.looseQty > 0;
                    
                    return (
                      <div className="erp-card bg-white p-4 space-y-3 shadow-xs border-slate-150 relative">
                        <div className="flex justify-between items-start gap-4">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs bg-slate-100 text-slate-600 font-bold px-2 py-0.5 rounded uppercase tracking-wider">{p.brand}</span>
                              {isCartonOnly && (
                                <span className="px-2 py-0.5 bg-amber-50 text-amber-800 border border-amber-300 rounded text-xs font-bold">
                                  {p.trading_unit || 'Carton'} Only
                                </span>
                              )}
                              {isPieceOnly && (
                                <span className="px-2 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-300 rounded text-xs font-bold">
                                  {p.base_unit || 'Pieces'} Only
                                </span>
                              )}
                              {isBoth && (
                                <span className="px-2 py-0.5 bg-cyan-50 text-cyan-800 border border-cyan-300 rounded text-xs font-bold">
                                  Carton &amp; Pieces
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 flex-wrap mt-1">
                              <h4 className="font-extrabold text-slate-900 text-sm block leading-snug break-words">{p.name}</h4>
                              <span className="px-2 py-0.5 rounded text-xs font-black bg-emerald-50 text-emerald-800 border border-emerald-300">
                                MRP ₹{activeMrp || p.mrp}
                              </span>
                            </div>
                            <span className="text-xs text-slate-500 block mt-0.5 font-medium">
                              Packing: <strong className="text-slate-700 font-bold">{isPieceOnly ? `1 ${p.base_unit || 'Piece'}` : (p.pack_size || `${unitsPerPack} ${p.base_unit || 'Pcs'}/${p.trading_unit || 'Box'}`)}</strong>
                            </span>
                            
                            {lots.length > 1 ? (
                              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                <span className="text-xs font-bold text-slate-600 mr-1">Stock Lots:</span>
                                {lots.map(l => (
                                  <button
                                    key={l.mrp}
                                    type="button"
                                    onClick={() => setSelectedProductMrp(prev => ({ ...prev, [p.id]: l.mrp }))}
                                    className={`px-2.5 py-1 rounded text-xs font-bold transition-colors cursor-pointer border ${
                                      activeMrp === l.mrp
                                        ? 'bg-cyan-600 text-white border-cyan-600 shadow-xs'
                                        : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                                    }`}
                                  >
                                    MRP ₹{l.mrp} ({formatQuantityDisplay(l.available_qty, unitsPerPack, p.trading_unit, p.base_unit)})
                                  </button>
                                ))}
                              </div>
                            ) : (
                              <div className="mt-1 flex items-center gap-2">
                                <span className="text-xs font-bold text-slate-600">Printed MRP: <strong className="text-slate-800">₹{activeLot.mrp}</strong></span>
                              </div>
                            )}

                            <button
                              type="button"
                              onClick={() => setRateHistoryProduct(p)}
                              className="mt-1.5 inline-flex items-center gap-1 text-xs text-cyan-700 hover:text-cyan-900 font-bold hover:underline cursor-pointer"
                            >
                              <History className="w-3.5 h-3.5 text-cyan-600" />
                              <span>View Last 5 Billing Rates</span>
                            </button>
                          </div>
                          
                          <div className="text-right flex-shrink-0">
                            {allowCarton && (
                              <div>
                                <span className="text-sm font-black text-slate-900 block">₹{cartonRate.toFixed(2)}/{p.trading_unit}</span>
                              </div>
                            )}
                            {allowPieces && (
                              <div>
                                <span className={`text-xs font-bold text-emerald-700 block ${allowCarton ? 'mt-0.5' : 'text-sm font-black text-slate-900'}`}>
                                  ₹{looseRate.toFixed(2)}/{p.base_unit || 'Pc'}
                                </span>
                              </div>
                            )}
                            <span className={`text-xs font-bold block mt-1 ${stock > 0 ? 'text-slate-600' : 'text-red-500'}`}>
                              {stock > 0 ? formatQuantityDisplay(stock, unitsPerPack, p.trading_unit, p.base_unit) : 'Out of Stock'}
                            </span>
                          </div>
                        </div>

                        {/* Dual Steppers & Rate Inputs with Direct Numeric Entry */}
                        <div className="border-t border-slate-100 pt-2.5 space-y-2">
                          {/* Cartons row - Only display if allowCarton */}
                          {allowCarton && (
                            <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 p-2 rounded-lg border border-slate-150">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-bold text-slate-700 uppercase">{p.trading_unit}s:</span>
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleUpdateQty(cartKey, 'carton', -1)}
                                    className="w-9 h-9 sm:w-6 sm:h-6 bg-white hover:bg-slate-200 border border-slate-200 rounded flex items-center justify-center text-slate-700 font-bold cursor-pointer"
                                    title="Decrease 1 carton"
                                  >
                                    <Minus className="w-3.5 h-3.5" />
                                  </button>
                                  <input
                                    type="number"
                                    min="0"
                                    placeholder="0"
                                    value={cItem.cartonQty || ''}
                                    onChange={(e) => handleSetQty(cartKey, 'carton', parseInt(e.target.value) || 0)}
                                    className="w-12 border border-slate-300 bg-white rounded text-center py-0.5 font-black text-xs text-cyan-700 focus:border-cyan-500 focus:outline-none"
                                    title="Type carton quantity directly"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => handleUpdateQty(cartKey, 'carton', 1)}
                                    className="w-9 h-9 sm:w-6 sm:h-6 bg-cyan-600 text-white hover:bg-cyan-700 rounded flex items-center justify-center font-bold cursor-pointer"
                                    title="Increase 1 carton"
                                  >
                                    <Plus className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>

                              {cItem.cartonQty > 0 && (
                                <label className="flex items-center gap-1.5 min-w-0 ml-auto">
                                  <span className="text-xs font-bold text-slate-600 whitespace-nowrap">Rate (₹/{p.trading_unit}):</span>
                                  <input
                                    type="number"
                                    inputMode="decimal"
                                    min="0"
                                    step="any"
                                    placeholder={cartonRate.toFixed(2)}
                                    value={cItem.cartonRate ?? ''}
                                    onChange={(e) => handleUpdateRate(cartKey, 'carton', e.target.value === '' ? undefined : parseFloat(e.target.value))}
                                    className={`w-24 sm:w-20 h-10 sm:h-7 border bg-white rounded text-center font-black text-base sm:text-xs text-slate-900 focus:outline-none focus:border-cyan-500 ${cItem.cartonRate != null && cItem.cartonRate <= 0 ? 'border-red-400' : 'border-slate-300'}`}
                                  />
                                </label>
                              )}
                            </div>
                          )}

                          {/* Loose Pieces row - Only display if allowPieces */}
                          {allowPieces && (
                            <div className="flex flex-wrap items-center justify-between gap-2 bg-emerald-50/60 p-2 rounded-lg border border-emerald-100">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-bold text-emerald-800 uppercase">{isPieceOnly ? (p.base_unit || 'Pieces') : `Loose (${p.base_unit || 'Pc'}):`}</span>
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleUpdateQty(cartKey, 'loose', -1)}
                                    className="w-9 h-9 sm:w-6 sm:h-6 bg-white hover:bg-emerald-100 border border-emerald-200 text-emerald-800 rounded flex items-center justify-center font-bold cursor-pointer"
                                    title="Decrease 1 loose unit"
                                  >
                                    <Minus className="w-3.5 h-3.5" />
                                  </button>
                                  <input
                                    type="number"
                                    min="0"
                                    placeholder="0"
                                    value={cItem.looseQty || ''}
                                    onChange={(e) => handleSetQty(cartKey, 'loose', parseInt(e.target.value) || 0)}
                                    className="w-12 border border-emerald-300 bg-white rounded text-center py-0.5 font-black text-xs text-emerald-700 focus:border-emerald-500 focus:outline-none"
                                    title="Type loose quantity directly"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => handleUpdateQty(cartKey, 'loose', 1)}
                                    className="w-9 h-9 sm:w-6 sm:h-6 bg-emerald-600 text-white hover:bg-emerald-700 rounded flex items-center justify-center font-bold cursor-pointer"
                                    title="Increase 1 loose unit"
                                  >
                                    <Plus className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>

                              {cItem.looseQty > 0 && (
                                <label className="flex items-center gap-1.5 min-w-0 ml-auto">
                                  <span className="text-xs font-bold text-emerald-800 whitespace-nowrap">Rate (₹/{p.base_unit || 'Pc'}):</span>
                                  <input
                                    type="number"
                                    inputMode="decimal"
                                    min="0"
                                    step="any"
                                    placeholder={looseRate.toFixed(2)}
                                    value={cItem.looseRate ?? ''}
                                    onChange={(e) => handleUpdateRate(cartKey, 'loose', e.target.value === '' ? undefined : parseFloat(e.target.value))}
                                    className={`w-24 sm:w-20 h-10 sm:h-7 border bg-white rounded text-center font-black text-base sm:text-xs text-slate-900 focus:outline-none focus:border-emerald-500 ${cItem.looseRate != null && cItem.looseRate <= 0 ? 'border-red-400' : 'border-emerald-200'}`}
                                  />
                                </label>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
});
