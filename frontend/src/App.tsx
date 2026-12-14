import React, { Suspense, lazy } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { BarChart3, CheckSquare, Clock, FolderTree, KeyRound, LayoutDashboard, ListTodo, PiggyBank, Receipt, ScrollText, Settings2, Shield, TrendingDown, TrendingUp, Users, UsersRound } from 'lucide-react';
import { useAuth } from './auth/AuthContext';
import Shell, { ModuleLayout } from './layout/Shell';
import { LoginPage, ForgotPage, ResetPage, InvitePage, AuthCompletePage } from './pages/auth/AuthPages';
import { Spinner } from './ui/core';
import { FinanceScopeSwitch } from './ui/pickers';
import { ForcedRequirement } from './pages/Profile';

const Home = lazy(() => import('./pages/Home'));
const ProdDashboard = lazy(() => import('./pages/productivity/Dashboard'));
const Activities = lazy(() => import('./pages/productivity/Activities'));
const Tasks = lazy(() => import('./pages/productivity/Tasks'));
const TimePage = lazy(() => import('./pages/productivity/Time'));
const FinDashboard = lazy(() => import('./pages/finance/Dashboard'));
const Transactions = lazy(() => import('./pages/finance/Transactions'));
const Receipts = lazy(() => import('./pages/finance/Receipts'));
const Budget = lazy(() => import('./pages/finance/Budget'));
const Categories = lazy(() => import('./pages/finance/Categories'));
const AdminUsers = lazy(() => import('./pages/admin/Users'));
const AdminTeams = lazy(() => import('./pages/admin/Teams'));
const AdminRoles = lazy(() => import('./pages/admin/Roles'));
const AdminSso = lazy(() => import('./pages/admin/Sso'));
const AdminSettings = lazy(() => import('./pages/admin/Settings'));
const AdminAudit = lazy(() => import('./pages/admin/Audit'));
const Profile = lazy(() => import('./pages/Profile'));

const Loading = () => <div style={{ display: 'grid', placeItems: 'center', padding: 60 }}><Spinner size={28} /></div>;

function Protected({ children }: { children: React.ReactNode }) {
  const { status, requirement } = useAuth();
  const loc = useLocation();
  if (status === 'loading') return <div style={{ height: '100%', display: 'grid', placeItems: 'center' }}><Spinner size={32} /></div>;
  if (status === 'anon') return <Navigate to={`/login${loc.pathname !== '/' && loc.pathname !== '/inicio' ? `?next=${encodeURIComponent(loc.pathname + loc.search)}` : ''}`} replace />;
  if (requirement) return <ForcedRequirement />;
  return <>{children}</>;
}
function PublicOnly({ children }: { children: React.ReactNode }) {
  const { status } = useAuth();
  if (status === 'loading') return <div style={{ height: '100%', display: 'grid', placeItems: 'center' }}><Spinner size={32} /></div>;
  if (status === 'auth') return <Navigate to="/inicio" replace />;
  return <>{children}</>;
}

export default function App() {
  const { can, isAdmin, me } = useAuth();
  const defaultModule = me?.preferences?.defaultModule === 'finanzas' ? '/finanzas/dashboard' : me?.preferences?.defaultModule === 'productividad' ? '/productividad/dashboard' : '/inicio';
  return (
    <Suspense fallback={<Loading />}>
      <Routes>
        <Route path="/login" element={<PublicOnly><LoginPage /></PublicOnly>} />
        <Route path="/recuperar" element={<PublicOnly><ForgotPage /></PublicOnly>} />
        <Route path="/restablecer" element={<ResetPage />} />
        <Route path="/invitacion" element={<InvitePage />} />
        <Route path="/auth/completar" element={<AuthCompletePage />} />
        <Route element={<Protected><Shell /></Protected>}>
          <Route path="/" element={<Navigate to={defaultModule} replace />} />
          <Route path="/inicio" element={<Suspense fallback={<Loading />}><Home /></Suspense>} />
          <Route path="/productividad" element={<ModuleLayout title="Productividad" tabs={[
            { to: '/productividad/dashboard', label: 'Dashboard', icon: LayoutDashboard },
            { to: '/productividad/actividades', label: 'Actividades', icon: CheckSquare },
            { to: '/productividad/pendientes', label: 'Pendientes', icon: ListTodo },
            { to: '/productividad/tiempo', label: 'Registro de tiempo', icon: Clock },
          ]} />}>
            <Route index element={<Navigate to="dashboard" replace />} />
            <Route path="dashboard" element={<Suspense fallback={<Loading />}><ProdDashboard /></Suspense>} />
            <Route path="actividades" element={<Suspense fallback={<Loading />}><Activities /></Suspense>} />
            <Route path="pendientes" element={<Suspense fallback={<Loading />}><Tasks /></Suspense>} />
            <Route path="tiempo" element={<Suspense fallback={<Loading />}><TimePage /></Suspense>} />
          </Route>
          <Route path="/finanzas" element={<ModuleLayout title="Finanzas" right={<FinanceScopeSwitch />} tabs={[
            { to: '/finanzas/dashboard', label: 'Dashboard', icon: BarChart3 },
            { to: '/finanzas/gastos', label: 'Gastos', icon: TrendingDown },
            { to: '/finanzas/ingresos', label: 'Ingresos', icon: TrendingUp },
            { to: '/finanzas/boletas', label: 'Boletas', icon: Receipt },
            { to: '/finanzas/presupuesto', label: 'Presupuesto', icon: PiggyBank },
            { to: '/finanzas/categorias', label: 'Categorías y cuentas', icon: FolderTree },
          ]} />}>
            <Route index element={<Navigate to="dashboard" replace />} />
            <Route path="dashboard" element={<Suspense fallback={<Loading />}><FinDashboard /></Suspense>} />
            <Route path="gastos" element={<Suspense fallback={<Loading />}><Transactions type="EXPENSE" /></Suspense>} />
            <Route path="ingresos" element={<Suspense fallback={<Loading />}><Transactions type="INCOME" /></Suspense>} />
            <Route path="boletas" element={<Suspense fallback={<Loading />}><Receipts /></Suspense>} />
            <Route path="presupuesto" element={<Suspense fallback={<Loading />}><Budget /></Suspense>} />
            <Route path="categorias" element={<Suspense fallback={<Loading />}><Categories /></Suspense>} />
          </Route>
          <Route path="/configuracion" element={<ModuleLayout title="Configuración" tabs={[
            { to: '/configuracion/usuarios', label: 'Usuarios', icon: Users, show: isAdmin || can('admin:users') },
            { to: '/configuracion/equipos', label: 'Equipos', icon: UsersRound, show: isAdmin || can('admin:users') },
            { to: '/configuracion/roles', label: 'Roles y permisos', icon: Shield, show: isAdmin || can('admin:roles') },
            { to: '/configuracion/sso', label: 'Proveedores SSO', icon: KeyRound, show: isAdmin || can('admin:sso') },
            { to: '/configuracion/parametros', label: 'Parámetros', icon: Settings2, show: isAdmin || can('admin:settings') },
            { to: '/configuracion/auditoria', label: 'Auditoría', icon: ScrollText, show: isAdmin || can('admin:audit:read') },
          ]} />}>
            <Route index element={<Navigate to={isAdmin || can('admin:users') ? 'usuarios' : 'auditoria'} replace />} />
            <Route path="usuarios" element={<Suspense fallback={<Loading />}><AdminUsers /></Suspense>} />
            <Route path="equipos" element={<Suspense fallback={<Loading />}><AdminTeams /></Suspense>} />
            <Route path="roles" element={<Suspense fallback={<Loading />}><AdminRoles /></Suspense>} />
            <Route path="sso" element={<Suspense fallback={<Loading />}><AdminSso /></Suspense>} />
            <Route path="parametros" element={<Suspense fallback={<Loading />}><AdminSettings /></Suspense>} />
            <Route path="auditoria" element={<Suspense fallback={<Loading />}><AdminAudit /></Suspense>} />
          </Route>
          <Route path="/perfil/:tab?" element={<Suspense fallback={<Loading />}><Profile /></Suspense>} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
