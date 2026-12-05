import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

export type Lang = "ar" | "en";

// [Arabic, English]
const dict = {
  appName: ["كور إنسايتس", "Core Insights"],
  login: ["تسجيل الدخول", "Sign in"],
  loginField: ["البريد الإلكتروني أو رقم الموبايل", "Email or mobile number"],
  password: ["كلمة المرور", "Password"],
  signIn: ["دخول", "Sign in"],
  signOut: ["تسجيل الخروج", "Sign out"],
  badLogin: ["بيانات الدخول غير صحيحة", "Wrong login or password"],
  locked: ["تم إيقاف الدخول مؤقتاً بسبب محاولات كثيرة. حاول بعد ١٥ دقيقة.", "Too many attempts. Try again in 15 minutes."],
  genericError: ["حدث خطأ، حاول مرة أخرى", "Something went wrong. Please try again."],
  loading: ["جارٍ التحميل…", "Loading…"],
  noData: ["لا توجد بيانات", "Nothing here yet"],
  chooseCompany: ["اختر الشركة", "Choose a company"],
  noCompanies: ["حسابك غير مرتبط بأي شركة بعد. اطلب دعوة من مالك الشركة.", "Your account is not in any company yet. Ask the owner for an invitation."],
  switchCompany: ["تغيير الشركة", "Switch company"],
  language: ["English", "العربية"],

  dashboard: ["لوحة التحكم", "Dashboard"],
  customers: ["العملاء", "Customers"],
  ar: ["أعمار الديون", "Receivables"],
  invoices: ["الفواتير", "Invoices"],
  receipts: ["التحصيلات", "Receipts"],
  inventory: ["المخزون", "Inventory"],
  team: ["الفريق", "Team"],

  from: ["من", "From"],
  to: ["إلى", "To"],
  asOf: ["في تاريخ", "As of"],
  search: ["بحث…", "Search…"],
  print: ["طباعة", "Print"],
  back: ["رجوع", "Back"],
  egp: ["ج.م", "EGP"],
  total: ["الإجمالي", "Total"],
  showing: ["عرض", "Showing"],
  rows: ["صف", "rows"],

  sales: ["صافي المبيعات", "Net sales"],
  collected: ["التحصيل", "Collected"],
  collectionRate: ["نسبة التحصيل", "Collection rate"],
  grossProfit: ["مجمل الربح", "Gross profit"],
  grossMargin: ["هامش الربح", "Gross margin"],
  arTotal: ["إجمالي المديونية", "Total receivables"],
  over90: ["أكثر من ٩٠ يوم", "Over 90 days"],
  stockValue: ["قيمة المخزون (بالتكلفة)", "Stock value (at cost)"],
  activeCustomers: ["عملاء نشطون", "Active customers"],
  salesVsCollections: ["المبيعات مقابل التحصيل شهرياً", "Monthly sales vs collections"],
  topDebtors: ["أكبر المديونيات", "Top debtors"],
  salesByProduct: ["المبيعات حسب المنتج", "Sales by product"],
  salesByRep: ["المبيعات حسب المندوب", "Sales by rep"],
  expiryAlerts: ["تنبيهات الصلاحية", "Expiry alerts"],
  reorderAlerts: ["منتجات تحت حد الطلب", "Below reorder level"],
  unassigned: ["بدون مندوب", "No rep"],

  code: ["الكود", "Code"],
  name: ["الاسم", "Name"],
  type: ["النوع", "Type"],
  phone: ["الموبايل", "Phone"],
  address: ["العنوان", "Address"],
  region: ["المنطقة", "Region"],
  territory: ["القطاع", "Territory"],
  brick: ["البريك", "Brick"],
  rep: ["المندوب", "Rep"],
  balance: ["الرصيد", "Balance"],
  creditLimit: ["حد الائتمان", "Credit limit"],
  terms: ["مدة السداد (يوم)", "Terms (days)"],
  lastOrder: ["آخر طلب", "Last order"],
  lastPayment: ["آخر دفعة", "Last payment"],
  openingBalance: ["رصيد أول المدة", "Opening balance"],
  closingBalance: ["الرصيد الختامي", "Closing balance"],
  statement: ["كشف الحساب", "Statement"],
  productsBought: ["المنتجات المشتراة", "Products bought"],
  debit: ["مدين", "Debit"],
  credit: ["دائن", "Credit"],
  doc: ["المستند", "Document"],
  note: ["ملاحظة", "Note"],
  invoice: ["فاتورة", "Invoice"],
  credit_note: ["إشعار دائن (مرتجع)", "Credit note (return)"],
  receipt: ["سند تحصيل", "Receipt"],

  d0_30: ["٠-٣٠", "0-30"],
  d31_60: ["٣١-٦٠", "31-60"],
  d61_90: ["٦١-٩٠", "61-90"],
  d90: ["+٩٠", "90+"],
  overdue: ["متأخر عن الاستحقاق", "Overdue"],
  status: ["الحالة", "Status"],
  action: ["الإجراء", "Action"],
  over_limit: ["تجاوز الحد", "Over limit"],
  near_limit: ["قريب من الحد", "Near limit"],
  ok: ["سليم", "OK"],
  collect_90: ["تحصيل عاجل +٩٠", "Collect 90+ now"],
  stop_credit: ["إيقاف الآجل", "Stop credit"],
  follow_up: ["متابعة السداد", "Follow up"],
  dormant: ["عميل خامل", "Dormant"],
  showZero: ["إظهار الأرصدة الصفرية", "Show zero balances"],

  number: ["الرقم", "No."],
  date: ["التاريخ", "Date"],
  dueDate: ["تاريخ الاستحقاق", "Due date"],
  customer: ["العميل", "Customer"],
  lines: ["البنود", "Lines"],
  product: ["المنتج", "Product"],
  batch: ["التشغيلة", "Batch"],
  expiry: ["الصلاحية", "Expiry"],
  qty: ["الكمية", "Qty"],
  unitPrice: ["سعر الوحدة", "Unit price"],
  discount: ["الخصم", "Discount"],
  net: ["الصافي", "Net"],
  vat: ["ض.ق.م", "VAT"],
  subtotal: ["الإجمالي قبل الضريبة", "Subtotal"],
  posted: ["مرحّلة", "Posted"],
  void: ["ملغاة", "Void"],
  taxInvoice: ["فاتورة مبيعات", "Sales invoice"],
  billTo: ["العميل", "Bill to"],
  method: ["طريقة الدفع", "Method"],
  amount: ["المبلغ", "Amount"],
  reference: ["المرجع", "Reference"],
  cash: ["نقدي", "Cash"],
  vf_cash: ["فودافون كاش", "Vodafone Cash"],
  instapay: ["إنستاباي", "InstaPay"],
  bank_transfer: ["تحويل بنكي", "Bank transfer"],
  cheque: ["شيك", "Cheque"],

  batches: ["التشغيلات", "Batches"],
  onHand: ["الرصيد", "On hand"],
  unitCost: ["تكلفة الوحدة", "Unit cost"],
  salePrice: ["سعر البيع", "Sale price"],
  value: ["القيمة", "Value"],
  daysToExpiry: ["أيام للانتهاء", "Days to expiry"],
  sold_out: ["نفدت", "Sold out"],
  expired: ["منتهية", "Expired"],
  critical: ["حرجة", "Critical"],
  expiring: ["تقترب", "Expiring"],
  reorderLevel: ["حد الطلب", "Reorder level"],
  avgMonthly: ["متوسط البيع الشهري", "Avg monthly sales"],
  monthsCover: ["تغطية (شهور)", "Months of cover"],
  out: ["نفد", "Out"],
  reorder: ["اطلب الآن", "Reorder"],
  units: ["وحدات", "Units"],

  members: ["الأعضاء", "Members"],
  role: ["الدور", "Role"],
  active: ["نشط", "Active"],
  inactive: ["موقوف", "Disabled"],
  deactivate: ["إيقاف", "Disable"],
  activate: ["تفعيل", "Enable"],
  invite: ["دعوة عضو", "Invite someone"],
  sendInvite: ["إنشاء الدعوة", "Create invitation"],
  pendingInvites: ["دعوات معلقة", "Open invitations"],
  revoke: ["إلغاء", "Revoke"],
  expires: ["تنتهي", "Expires"],
  inviteLink: ["رابط الدعوة — أرسله للشخص، يعمل مرة واحدة خلال ٧ أيام", "Invitation link — send it to them; it works once within 7 days"],
  copy: ["نسخ", "Copy"],
  copied: ["تم النسخ", "Copied"],
  owner: ["مالك", "Owner"],
  accountant: ["محاسب", "Accountant"],
  sales_manager: ["مدير مبيعات", "Sales manager"],
  warehouseRole: ["أمين مخزن", "Warehouse"],
  viewer: ["مشاهد", "Viewer"],
  repRole: ["مندوب", "Rep"],
  pharmacy: ["صيدلية", "Pharmacy"],
  distributor: ["موزع", "Distributor"],
  warehouse: ["مخزن أدوية", "Drug warehouse"],
  hospital: ["مستشفى", "Hospital"],
  other: ["أخرى", "Other"],
  pickRep: ["اختر المندوب", "Choose the rep"],
  save: ["حفظ", "Save"],
  you: ["أنت", "You"],
  invitedBy: ["بواسطة", "Invited by"],

  acceptInvite: ["قبول الدعوة", "Accept invitation"],
  invitedTo: ["تمت دعوتك للانضمام إلى", "You are invited to join"],
  as: ["بدور", "as"],
  fullName: ["الاسم بالكامل", "Full name"],
  newPassword: ["اختر كلمة مرور (١٠ أحرف على الأقل)", "Choose a password (10+ characters)"],
  inviteInvalid: ["رابط الدعوة غير صالح أو انتهت صلاحيته", "This invitation link is invalid or has expired"],
  signInFirst: ["لديك حساب بالفعل. سجّل الدخول بنفس الحساب ثم افتح الرابط مرة أخرى.", "You already have an account. Sign in as that account, then open the link again."],
  newInvoice: ["فاتورة جديدة", "New invoice"],
  newReceipt: ["تحصيل جديد", "New receipt"],
  pickCustomer: ["ابحث عن العميل بالاسم أو الكود…", "Search customer by name or code…"],
  change: ["تغيير", "Change"],
  addLine: ["+ إضافة صنف", "+ Add item"],
  remove: ["حذف", "Remove"],
  choose: ["اختر…", "Choose…"],
  available: ["متاح", "available"],
  autoBatch: ["تلقائي (الأقرب انتهاءً أولاً)", "Automatic (first expiry first)"],
  overrideReason: ["سبب اختيار تشغيلة أخرى", "Reason for choosing another batch"],
  discountPct: ["خصم %", "Discount %"],
  priceOptional: ["السعر (اختياري)", "Price (optional)"],
  notes: ["ملاحظات", "Notes"],
  summary: ["ملخص الفاتورة", "Invoice summary"],
  balanceNow: ["الرصيد الحالي", "Balance now"],
  balanceAfter: ["الرصيد بعد الفاتورة", "Balance after"],
  creditReason: ["سبب تجاوز حد الائتمان (يُسجَّل باسمك)", "Reason to exceed the credit limit (logged under your name)"],
  postInvoice: ["ترحيل الفاتورة", "Post invoice"],
  postReceipt: ["تسجيل التحصيل", "Record receipt"],
  posting: ["جارٍ الترحيل…", "Posting…"],
  nearExpiryWarn: ["تنتهي صلاحيتها قريباً", "expires soon"],
  openInvoices: ["فواتير مفتوحة (تُسدَّد الأقدم أولاً)", "Open invoices (oldest are settled first)"],
  open: ["المتبقي", "Open"],
  chequeNo: ["رقم الشيك", "Cheque no."],
  chequeBank: ["البنك", "Bank"],
  chequeDue: ["تاريخ استحقاق الشيك", "Cheque due date"],
  voidDoc: ["إلغاء المستند", "Void"],
  voidReason: ["سبب الإلغاء", "Reason for voiding"],
  confirmVoid: ["تأكيد الإلغاء", "Confirm void"],
  cancel: ["تراجع", "Cancel"],
  saved: ["تم الحفظ", "Saved"],
  receiptSaved: ["تم تسجيل التحصيل رقم {number} وتوزيعه على {allocated} ج.م من الفواتير", "Receipt {number} recorded; {allocated} EGP applied to invoices"],
  prob_bad_date: ["التاريخ غير صحيح", "The date is not valid"],
  prob_future_date: ["لا يمكن استخدام تاريخ مستقبلي", "The date cannot be in the future"],
  prob_customer_not_found: ["اختر العميل", "Choose a customer"],
  prob_customer_inactive: ["هذا العميل موقوف", "This customer is disabled"],
  prob_no_lines: ["أضف صنفاً واحداً على الأقل", "Add at least one item"],
  prob_too_many_lines: ["الحد الأقصى ٥٠ صنفاً", "At most 50 items"],
  prob_product_not_found: ["السطر {line}: اختر المنتج", "Line {line}: choose a product"],
  prob_bad_qty: ["السطر {line}: الكمية يجب أن تكون رقماً صحيحاً أكبر من صفر", "Line {line}: quantity must be a whole number above zero"],
  prob_bad_discount: ["السطر {line}: الخصم بين ٠ و ١٠٠٪", "Line {line}: discount must be 0–100%"],
  prob_bad_price: ["السطر {line}: السعر غير صحيح", "Line {line}: the price is not valid"],
  prob_batch_not_found: ["السطر {line}: التشغيلة غير متاحة", "Line {line}: that batch is not available"],
  prob_batch_expired: ["السطر {line}: التشغيلة {batchNo} منتهية الصلاحية", "Line {line}: batch {batchNo} has expired"],
  prob_insufficient_stock: ["السطر {line}: المتاح من {product} هو {available} فقط", "Line {line}: only {available} of {product} available"],
  prob_override_reason_required: ["السطر {line}: اكتب سبب اختيار التشغيلة {batchNo} بدل الأقرب انتهاءً", "Line {line}: give a reason for using batch {batchNo} instead of the earliest expiry"],
  prob_credit_limit: ["الرصيد بعد الفاتورة سيتجاوز حد الائتمان", "This invoice takes the customer over their credit limit"],
  prob_credit_override_forbidden: ["تجاوز حد الائتمان يحتاج مالك أو مدير مبيعات", "Only an owner or sales manager can exceed the credit limit"],
  prob_stock_changed: ["تغير المخزون أثناء الحفظ، راجع الكميات وحاول مرة أخرى", "Stock changed while saving; check the quantities and try again"],
  prob_bad_method: ["اختر طريقة الدفع", "Choose the payment method"],
  prob_bad_amount: ["المبلغ يجب أن يكون أكبر من صفر", "The amount must be above zero"],
  prob_cheque_no_required: ["اكتب رقم الشيك", "Enter the cheque number"],
  prob_cheque_due_required: ["اكتب تاريخ استحقاق الشيك", "Enter the cheque due date"],
  prob_reason_required: ["اكتب سبب الإلغاء", "Enter a reason"],
  prob_not_posted: ["المستند ملغى بالفعل", "This document is already void"],
  prob_has_payments_or_returns: ["لا يمكن إلغاء فاتورة عليها تحصيلات أو مرتجعات", "Cannot void an invoice that has payments or returns against it"],
  dataEntrySoon: ["إدخال الفواتير والتحصيلات من الشاشات قادم في المرحلة التالية.", "Entering invoices and receipts on screen comes in the next release."],
} as const satisfies Record<string, readonly [string, string]>;

export type Key = keyof typeof dict;

type Ctx = { lang: Lang; setLang: (l: Lang) => void; t: (k: Key) => string };
const I18n = createContext<Ctx>(null!);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem("ci_lang") as Lang) || "ar");
  useEffect(() => {
    localStorage.setItem("ci_lang", lang);
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  }, [lang]);
  const t = (k: Key) => dict[k]?.[lang === "ar" ? 0 : 1] ?? k;
  return <I18n.Provider value={{ lang, setLang, t }}>{children}</I18n.Provider>;
}

export const useI18n = () => useContext(I18n);

/** Dictionary key for a membership role ("rep" and "warehouse" clash with other words). */
export const roleKey = (role: string): Key =>
  role === "rep" ? "repRole" : role === "warehouse" ? "warehouseRole" : (role as Key);

/** Turns API problems ({code, line, …}) into readable sentences. */
export const useProblems = () => {
  const { t } = useI18n();
  return (problems: { code: string; [k: string]: unknown }[] | undefined) =>
    (problems ?? []).map((p) => {
      const key = `prob_${p.code}`;
      const text = key in dict ? t(key as Key) : p.code;
      return text.replace(/\{(\w+)\}/g, (_, k) => String(p[k] ?? ""));
    });
};

/** Translate a value that matches a dictionary key (statuses, methods…), else show it as is. */
export const useLabel = () => {
  const { t } = useI18n();
  return (v: string | null | undefined) => (v && v in dict ? t(v as Key) : v ?? "—");
};
