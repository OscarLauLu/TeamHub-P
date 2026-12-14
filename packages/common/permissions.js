// Catálogo de permisos (módulo:recurso:acción) y roles de sistema (matriz RBAC, sección 1.2).
export const PERMISSIONS = [
  { code: 'productivity:activity:read', module: 'Productividad', label: 'Ver actividades del equipo' },
  { code: 'productivity:activity:write', module: 'Productividad', label: 'Crear y editar actividades propias' },
  { code: 'productivity:activity:manage', module: 'Productividad', label: 'Reasignar, cancelar, archivar; proyectos y etiquetas' },
  { code: 'productivity:read:all', module: 'Productividad', label: 'Ver actividades de todos los equipos' },
  { code: 'productivity:task:write', module: 'Productividad', label: 'Gestionar pendientes propios' },
  { code: 'productivity:time:write', module: 'Productividad', label: 'Registrar tiempo propio' },
  { code: 'productivity:time:approve', module: 'Productividad', label: 'Aprobar hojas de tiempo del equipo' },
  { code: 'finance:transaction:write', module: 'Finanzas', label: 'Registrar ingresos y gastos personales' },
  { code: 'finance:team:create', module: 'Finanzas', label: 'Registrar gastos del equipo (pendientes de revisión)' },
  { code: 'finance:team:write', module: 'Finanzas', label: 'Gestionar finanzas del equipo (aprobar, cerrar mes, importar)' },
  { code: 'finance:category:manage', module: 'Finanzas', label: 'Gestionar categorías del equipo' },
  { code: 'finance:budget:manage', module: 'Finanzas', label: 'Gestionar presupuesto del equipo' },
  { code: 'finance:read:all', module: 'Finanzas', label: 'Ver finanzas de equipo de toda la organización (solo lectura)' },
  { code: 'dashboard:productivity:team', module: 'Dashboards', label: 'Dashboard de productividad del equipo' },
  { code: 'dashboard:finance:team', module: 'Dashboards', label: 'Dashboard de finanzas del equipo' },
  { code: 'admin:users', module: 'Administración', label: 'Gestionar usuarios y equipos' },
  { code: 'admin:roles', module: 'Administración', label: 'Gestionar roles y permisos' },
  { code: 'admin:settings', module: 'Administración', label: 'Configurar parámetros' },
  { code: 'admin:sso', module: 'Administración', label: 'Configurar proveedores SSO' },
  { code: 'admin:audit:read', module: 'Administración', label: 'Consultar auditoría' },
];

const BASE_MEMBER = [
  'productivity:activity:read', 'productivity:activity:write', 'productivity:task:write', 'productivity:time:write',
  'finance:transaction:write', 'finance:team:create',
];

export const SYSTEM_ROLES = {
  ADMIN: { name: 'Administrador', permissions: PERMISSIONS.map((p) => p.code) },
  LEADER: { name: 'Líder de equipo', permissions: [...BASE_MEMBER, 'productivity:activity:manage', 'productivity:time:approve', 'dashboard:productivity:team'] },
  FIN_MANAGER: {
    name: 'Responsable financiero',
    permissions: ['productivity:activity:read', 'productivity:task:write', 'productivity:time:write', 'finance:transaction:write', 'finance:team:create', 'finance:team:write', 'finance:category:manage', 'finance:budget:manage', 'dashboard:finance:team'],
  },
  MEMBER: { name: 'Colaborador', permissions: BASE_MEMBER },
  AUDITOR: { name: 'Auditor / Lectura', permissions: ['productivity:activity:read', 'productivity:read:all', 'finance:read:all', 'dashboard:productivity:team', 'dashboard:finance:team', 'admin:audit:read'] },
};
