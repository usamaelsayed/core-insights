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

/** Translate a value that matches a dictionary key (statuses, methods…), else show it as is. */
export const useLabel = () => {
  const { t } = useI18n();
  return (v: string | null | undefined) => (v && v in dict ? t(v as Key) : v ?? "—");
};
