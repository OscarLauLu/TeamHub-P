# Matriz de trazabilidad: requerimiento → implementación

Leyenda de verificación: **E2E** = cubierto por `tests/smoke.mjs` o `tests/sso-oidc.mjs`; **U** = prueba unitaria (`tests/unit`); **UI** = verificado en la interfaz.

## E01 Identidad y acceso · E02 Administración · E03 Experiencia
| ID | Requerimiento | Backend | Frontend | Verif. |
|---|---|---|---|---|
| RF-001 | Login con correo y contraseña | `auth` POST /auth/login | `pages/auth/AuthPages.tsx` LoginPage | E2E, UI |
| RF-002 | SSO multiproveedor (Microsoft, Google, OIDC, SAML, GitHub, Apple) | `auth/sso.js`, /auth/sso/:id, /callback | Botones SSO, "Otro proveedor" | E2E (OIDC) |
| RF-002a | Configurar proveedores sin código | /admin/identity-providers (+ /test) | `admin/Sso.tsx` | E2E |
| RF-002b | Vincular por correo verificado; varias cuentas por usuario | callback (paso 7), /me/identities | Perfil › Seguridad | E2E |
| RF-002c | Dominios permitidos y SSO obligatorio | `allowed_domains`, `enforce_sso`, AUTH-005 | Sso.tsx | E2E |
| RF-003 | Bloqueo de 15 min tras 5 intentos | login → `locked_until` + correo | Mensaje AUTH-002 | E2E |
| RF-004 | Inactividad de 30 min y cierre en todos los dispositivos | refresh (idle) · /auth/logout {all} | AuthContext (aviso 60 s), Perfil | UI |
| RF-005 | Recuperar contraseña con enlace de un solo uso (30 min) | /auth/password/forgot · /reset | ForgotPage, ResetPage | UI |
| RF-006 | Contraseña de 12 o más caracteres y no comprometida | `auth/crypto.js` checkPasswordPolicy (+HIBP) | Medidor de fortaleza | U |
| RF-007 | MFA TOTP, obligatorio para administradores (parámetro) | /auth/mfa/* · `mfaSetupRequired` | MfaSetup, MfaStep, ForcedRequirement | E2E |
| RF-008 | Perfil y preferencias | user PATCH /me, /me/preferences | Profile.tsx | UI |
| RF-009 | Usuarios: alta, invitación, baja y reactivación | user /users · evento user.invited → auth | admin/Users.tsx | E2E |
| RF-010 | Equipos, líder y miembros | /teams, /teams/:id/members | admin/Teams.tsx | E2E |
| RF-011 | Roles y permisos editables | /roles, /roles/:code/permissions | admin/Roles.tsx (matriz) | UI |
| RF-012 | Parámetros de la organización | /settings | admin/Settings.tsx | E2E |
| RF-013 | Auditoría | `audit()` local + `audit.recorded` → central_audit | admin/Audit.tsx | E2E |
| RF-020/021/024 | Menú lateral, pestañas superiores, menú contraíble y hamburguesa | — | layout/Shell.tsx, ModuleLayout | UI |
| RF-022 | Pestañas con URL propia y filtros por sesión | — | Rutas + `useSessionState` | UI |
| RF-023 | Búsqueda global (Ctrl+K) | analytics /search (search_index) | CommandPalette | E2E, UI |

## E04 Actividades · E05 Pendientes · E06 Tiempo
| ID | Requerimiento | Backend | Frontend | Verif. |
|---|---|---|---|---|
| RF-030 | Crear actividad con todos los campos | productivity POST /activities | ActivityDrawer › ActivityForm | E2E |
| RF-031 | Recurrencia: diaria, semanal con días, mensual por día o último día hábil, anual; fin | `logic.js` normalizeRule (RRULE) | RecurrenceBuilder (vista previa y próximas 5 fechas) | U, E2E |
| RF-032 | Generar ocurrencias con ventana de 14 días | generateOccurrences + job del scheduler | — | E2E |
| RF-033 | A demanda con inicio y fin (fin ≥ inicio) | CHECK + ACT-001 | Formulario | E2E |
| RF-034/035 | Estados y Kanban con arrastrar y soltar | TRANSITIONS, /transitions {to} | Kanban (DnD, menú ⋮, optimista) | U, E2E, UI |
| RF-036 | Código ACT-0001 | `act_code_seq` | Tarjetas | E2E |
| RF-037 | Comentarios con @menciones y adjuntos | /comments, /attachments + document | Pestañas Comentarios y Adjuntos | E2E |
| RF-038/039 | Reasignar, cancelar, archivar; proyectos y etiquetas (líder) | canManage, /assignees, /archive, /projects, /tags | Menú de acciones, formulario | E2E |
| RF-040 | Pausar, reanudar y omitir ocurrencia | /pause, /resume, occurrence `skip` | Menú y pestaña Ocurrencias | UI |
| RF-041 | Historial de cambios | activity_history | Pestaña Historial | E2E |
| RF-050/051 | Pendiente rápido con atajos; subtareas, recordatorio, vínculo | /tasks/quick (parseQuickTask), /subtasks | QuickAdd, TaskDrawer | U, E2E |
| RF-052 | Completar, reabrir y reordenar | PATCH /tasks, PUT /tasks/order | Check animado + Deshacer, Reorder | UI |
| RF-053 | Mi día | GET /my-day | Tasks (grupos), Home | E2E |
| RF-054 | Recordatorios | job reminders → task.reminder | Notificaciones | — |
| RF-060/063 | Registrar tiempo con un máximo de 24 h/día | /time-entries (TIME-001) | TimeTab, Time.tsx | U, E2E |
| RF-061 | Temporizador | `source: TIMER` | useTimer (persistente) | UI |
| RF-062 | Aprobar o rechazar hojas semanales | /timesheets/* | Time › Aprobación del equipo | E2E |

## E07–E10 Finanzas · E09 Boletas
| ID | Requerimiento | Backend | Frontend | Verif. |
|---|---|---|---|---|
| RF-070–072 | Ingresos: registrar, programar recurrentes, editar y anular | finance /incomes, /recurring-templates, /void | Transactions(type=INCOME), TxDrawer | E2E |
| RF-073 | Cuentas y medios de pago con saldo | /accounts | Categorías y cuentas | UI |
| RF-080 | Gasto completo (monto, moneda, categoría, medio, comercio, RUC, boleta) | POST /expenses | TxDrawer | E2E, UI |
| RF-081/082 | Categorías predefinidas y subcategorías personales, de equipo o globales | seedCategories, /categories | CategoryPicker, Categories.tsx | E2E |
| RF-083 | Sugerencia de categoría por comercio | vendor_memory, /categories/suggest | "Sugerida por el comercio" | E2E |
| RF-084 | Recategorizar en lote | /expenses/bulk-recategorize | Selección múltiple | UI |
| RF-085 | Gastos recurrentes | `repeat: MONTHLY` + job | Switch "Repetir cada mes" | UI |
| RF-086 | Importar CSV o Excel con mapeo y vista previa | /imports, /imports/:id/confirm | ImportDialog (3 pasos) | E2E |
| RF-087 | USD con tipo de cambio | exchange_rates, FIN-003 | Campo T.C. + equivalente en S/ | E2E |
| RF-090/091 | Adjuntar boletas (10 MB) y cámara | document /receipts/upload-url + PUT firmado | Zona de arrastre y `capture="environment"` | E2E, UI |
| RF-092/093 | Repositorio con búsqueda; vista previa y descarga temporal | /receipts (filtros), /preview-url | Receipts.tsx (galería y modal) | E2E |
| RF-094 | Duplicados por hash o por RUC + serie + número | DOC-003 / DOC-012 | "Subir de todos modos" | E2E |
| RF-095 | Marcar gastos sin boleta | receipt_status, ?hasReceipt=false | Banners y chip "Falta" | E2E |
| RF-100–102 | Presupuesto mensual, copiar mes anterior, alertas 80/100 % | /budgets/*, analytics checkBudget → budget.threshold_reached | Budget.tsx + toast | E2E |
| RN-08 | Gasto de equipo sobre el umbral sin boleta → PENDING_SUPPORT | decideStatus / recheckSupport | Chip "Falta sustento" | E2E |
| RN-09 | Anular, nunca eliminar | /void, /restore | Anular + Deshacer | E2E |
| RN-10 | Cierre de mes del equipo | /periods/*/close | (API) | E2E |
| RN-13 | Finanzas personales solo visibles para el dueño | canReadTx, finScope | "Solo tú las ves" | E2E |

## E11–E13 Dashboards y notificaciones
| ID | Requerimiento | Backend | Frontend | Verif. |
|---|---|---|---|---|
| RF-110–112 | Dashboard de Productividad: KPIs, estado, horas, tendencia, vencimientos, carga, mapa de calor; filtros y drill-down | analytics /dashboards/productivity | productivity/Dashboard.tsx | E2E, UI |
| RF-120/121 | Dashboard de Finanzas: KPIs, categorías con subcategorías, 12 meses, presupuesto vs real, últimos gastos, top 5 y cobertura de boletas | /dashboards/finance | finance/Dashboard.tsx | E2E, UI |
| RF-122 | Exportar dashboards a PDF y listados a Excel/CSV | /exports/{lista}.xlsx/.csv | Menú Exportar + impresión | E2E |
| RF-130 | Notificaciones en tiempo real | notification SSE /notifications/stream | Campana animada + toast | E2E |
| RF-131/132 | Resumen diario y preferencias por tipo y canal | /internal/jobs/digest, /notification-preferences | Perfil › Notificaciones | UI |

## No funcionales (selección)
RNF-01 JWT RS256 + refresh rotativo + Argon2id · RNF-03 TLS (Nginx/Front Door), AES-GCM para secretos, URLs firmadas de 5 min · RNF-05 CQRS e índices · RNF-08 PITR/GRS en Bicep · RNF-10 WCAG (teclado, ARIA, tabla alternativa en gráficos) · RNF-11 PWA (manifest y service worker) · RNF-12 OpenAPI (`docs/openapi.yaml`) y pruebas · RNF-13 logs JSON con `X-Correlation-Id` · RNF-14 contenedores e IaC · RNF-16 formatos es-PE (S/ 1,234.50, dd/mm/aaaa, semana desde el lunes).
