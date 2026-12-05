import { Link, Navigate } from "react-router-dom";
import { Loading } from "../components/ui";
import { roleKey, useI18n } from "../i18n";
import { useSession } from "../session";
import { AuthFrame } from "./Login";

export function Companies() {
  const { me, logout } = useSession();
  const { t, lang } = useI18n();
  if (me === undefined) return <Loading />;
  if (me === null) return <Navigate to="/login" replace />;
  if (me.companies.length === 1) return <Navigate to={`/c/${me.companies[0].id}/dashboard`} replace />;
  return (
    <AuthFrame>
      <h1>{t("chooseCompany")}</h1>
      {me.companies.length === 0 && <p>{t("noCompanies")}</p>}
      <div className="company-list">
        {me.companies.map((c) => (
          <Link key={c.id} to={`/c/${c.id}/dashboard`}>
            <b>{lang === "ar" ? c.nameAr : c.nameEn}</b>
            <span>{t(roleKey(c.role))}</span>
          </Link>
        ))}
      </div>
      <button className="link" onClick={logout}>{t("signOut")}</button>
    </AuthFrame>
  );
}
