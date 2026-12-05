import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { I18nProvider } from "./i18n";
import { Layout } from "./Layout";
import { Ar } from "./pages/Ar";
import { Companies } from "./pages/Companies";
import { CustomerCard } from "./pages/CustomerCard";
import { Customers } from "./pages/Customers";
import { Dashboard } from "./pages/Dashboard";
import { Inventory } from "./pages/Inventory";
import { Invite } from "./pages/Invite";
import { InvoiceView } from "./pages/InvoiceView";
import { Invoices } from "./pages/Invoices";
import { Login } from "./pages/Login";
import { NewInvoice } from "./pages/NewInvoice";
import { NewReceipt } from "./pages/NewReceipt";
import { Receipts } from "./pages/Receipts";
import { Team } from "./pages/Team";
import { SessionProvider } from "./session";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <SessionProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/invite" element={<Invite />} />
            <Route path="/" element={<Companies />} />
            <Route path="/c/:companyId" element={<Layout />}>
              <Route index element={<Navigate to="dashboard" replace />} />
              <Route path="dashboard" element={<Dashboard />} />
              <Route path="customers" element={<Customers />} />
              <Route path="customers/:customerId" element={<CustomerCard />} />
              <Route path="ar" element={<Ar />} />
              <Route path="invoices" element={<Invoices />} />
              <Route path="invoices/new" element={<NewInvoice />} />
              <Route path="receipts/new" element={<NewReceipt />} />
              <Route path="invoices/:invoiceId" element={<InvoiceView />} />
              <Route path="receipts" element={<Receipts />} />
              <Route path="inventory" element={<Inventory />} />
              <Route path="team" element={<Team />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </SessionProvider>
    </I18nProvider>
  </StrictMode>,
);
