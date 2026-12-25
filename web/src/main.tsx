import "./appHistory"; // first: it must be in place before the router starts
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DialogHost } from "./components/dialog";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { I18nProvider } from "./i18n";
import { Layout } from "./Layout";
import { Home } from "./pages/Home";
import { MyRequests } from "./pages/MyRequests";
import { Approvals } from "./pages/Approvals";
import { HrDesk } from "./pages/HrDesk";
import { MyNumbers } from "./pages/MyNumbers";
import { CrmPlan, CrmTeam, CrmToday, Doctors } from "./pages/Crm";
import { TeamPlans } from "./pages/TeamPlans";
import { Activities } from "./pages/Activities";
import { CrmReports } from "./pages/CrmReports";
import { Payroll, PayrollRun } from "./pages/Payroll";
import { Ar } from "./pages/Ar";
import { Companies } from "./pages/Companies";
import { CustomerCard } from "./pages/CustomerCard";
import { Customers } from "./pages/Customers";
import { Dashboard } from "./pages/Dashboard";
import { Inventory } from "./pages/Inventory";
import { Invite } from "./pages/Invite";
import { Reset } from "./pages/Reset";
import { Account } from "./pages/Account";
import { Notifications } from "./pages/Notifications";
import { Transfers } from "./pages/Transfers";
import { MyStock } from "./pages/MyStock";
import { InvoiceView } from "./pages/InvoiceView";
import { DeliveryNoteView, DeliveryNotes, NewDeliveryNote } from "./pages/DeliveryNotes";
import { Invoices } from "./pages/Invoices";
import { Login } from "./pages/Login";
import { NewInvoice } from "./pages/NewInvoice";
import { SampleInvoices, SampleInvoiceView } from "./pages/SampleInvoices";
import { NewReceipt } from "./pages/NewReceipt";
import { Receipts } from "./pages/Receipts";
import { CustomerForm } from "./pages/CustomerForm";
import { CashBook, Cheques, Suppliers } from "./pages/Money";
import { Finance } from "./pages/Finance";
import { Products } from "./pages/Products";
import { Employees, OrgChart } from "./pages/People";
import { NewReturn, Returns } from "./pages/Returns";
import { SalesMap } from "./pages/SalesMap";
import { Settings } from "./pages/Settings";
import { ImportCenter } from "./pages/ImportCenter";
import { Adjustments, StockIn } from "./pages/StockIn";
import { SessionProvider } from "./session";
import "@fontsource-variable/cairo/wght.css";
import "./styles.css";
import { TargetById, TargetDetail, Targets } from "./pages/Targets";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <SessionProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/invite" element={<Invite />} />
            <Route path="/reset" element={<Reset />} />
            <Route path="/" element={<Companies />} />
            <Route path="/c/:companyId" element={<Layout />}>
              <Route index element={<Navigate to="home" replace />} />
              <Route path="home" element={<Home />} />
              <Route path="dashboard" element={<Dashboard />} />
              <Route path="customers" element={<Customers />} />
              <Route path="customers/new" element={<CustomerForm />} />
              <Route path="customers/:customerId" element={<CustomerCard />} />
              <Route path="customers/:customerId/edit" element={<CustomerForm />} />
              <Route path="ar" element={<Ar />} />
              <Route path="invoices" element={<Invoices />} />
              <Route path="invoices/new" element={<NewInvoice />} />
              <Route path="receipts/new" element={<NewReceipt />} />
              <Route path="receipts/:receiptId/edit" element={<NewReceipt />} />
              <Route path="invoices/:invoiceId" element={<InvoiceView />} />
              <Route path="invoices/:invoiceId/edit" element={<NewInvoice />} />
              <Route path="sample-invoices" element={<SampleInvoices />} />
              <Route path="sample-invoices/new" element={<NewInvoice sample />} />
              <Route path="sample-invoices/:sampleId" element={<SampleInvoiceView />} />
              <Route path="delivery-notes" element={<DeliveryNotes />} />
              <Route path="delivery-notes/new" element={<NewDeliveryNote />} />
              <Route path="delivery-notes/:noteId" element={<DeliveryNoteView />} />
              <Route path="receipts" element={<Receipts />} />
              <Route path="inventory" element={<Inventory />} />
              <Route path="returns" element={<Returns />} />
              <Route path="returns/new" element={<NewReturn />} />
              <Route path="products" element={<Products />} />
              <Route path="stock-in" element={<StockIn />} />
              <Route path="adjustments" element={<Adjustments />} />
              <Route path="stock-transfers" element={<Transfers />} />
              <Route path="my-stock" element={<MyStock />} />
              <Route path="cash-book" element={<CashBook />} />
              <Route path="cheques" element={<Cheques />} />
              <Route path="suppliers" element={<Suppliers />} />
              <Route path="pnl" element={<Finance />} />
              <Route path="sales-map" element={<SalesMap />} />
              <Route path="employees" element={<Employees />} />
              <Route path="org-chart" element={<OrgChart />} />
              <Route path="settings" element={<Settings />} />
              <Route path="import" element={<ImportCenter />} />
              <Route path="my-requests" element={<MyRequests />} />
              <Route path="approvals" element={<Approvals />} />
              <Route path="hr-desk" element={<HrDesk />} />
              <Route path="payroll" element={<Payroll />} />
              <Route path="payroll/:runId" element={<PayrollRun />} />
              <Route path="crm-today" element={<CrmToday />} />
              <Route path="my-numbers" element={<MyNumbers />} />
              <Route path="crm-plan" element={<CrmPlan />} />
              <Route path="crm-plan/:planId" element={<CrmPlan />} />
              <Route path="doctors" element={<Doctors />} />
              <Route path="crm-team" element={<CrmTeam />} />
              <Route path="team-plans" element={<TeamPlans />} />
              <Route path="targets" element={<Targets />} />
              <Route path="target/:targetId" element={<TargetById />} />
              <Route path="targets/:employeeId/:quarter" element={<TargetDetail />} />
              <Route path="crm-reports" element={<CrmReports />} />
              <Route path="account" element={<Account />} />
              <Route path="notifications" element={<Notifications />} />
              <Route path="crm-settings" element={<Navigate to="../settings?tab=crmTab" replace />} />
              <Route path="team" element={<Navigate to="../settings?tab=users" replace />} />
              <Route path="crm-activities" element={<Activities />} />
              <Route path="crm-activities/:activityId" element={<Activities />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
        <DialogHost />
      </SessionProvider>
    </I18nProvider>
  </StrictMode>,
);

// Installable app: cache the app shell so it opens without signal.
if ("serviceWorker" in navigator && location.hostname !== "localhost") {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}
