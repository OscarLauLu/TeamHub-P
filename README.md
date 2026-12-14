# TeamHub — Productividad y Finanzas del Equipo

Implementación completa de la propuesta **TeamHub v2.1** (requerimientos, diseño, arquitectura de microservicios, modelo de datos y UI/UX).
Sistema web con inicio de sesión (credenciales, MFA y **SSO con Microsoft, Google u otro proveedor OIDC/SAML**). Tiene dos módulos en el menú lateral, **Productividad** y **Finanzas**, cada uno con pestañas superiores: Dashboard, registros y catálogos.

![Dashboard de Finanzas](docs/img/dashboard-finanzas.jpg)

| | |
|---|---|
| ![Kanban](docs/img/kanban.jpg) | ![Registrar gasto](docs/img/registrar-gasto.jpg) |
| ![Dashboard productividad](docs/img/dashboard-productividad.jpg) | ![Tema oscuro](docs/img/tema-oscuro.jpg) |

---

## 1. Inicio rápido (sin Docker, ~2 minutos)

Requisitos: **Node.js 24+** y **pnpm**. No necesitas instalar PostgreSQL ni RabbitMQ: en modo desarrollo se usa PostgreSQL embebido (PGlite) y un bus de eventos en memoria. El código es el mismo que en producción.

```bash
pnpm install                     # dependencias del backend
pnpm --dir frontend install      # dependencias del frontend
pnpm dev                         # 9 componentes: gateway :8080 + 7 microservicios + scheduler
# en otra terminal:
pnpm dev:web                     # interfaz en http://localhost:5173
# opcional, con pnpm dev activo:
pnpm seed                        # datos de demostración (equipo, actividades, 6 meses de finanzas)
```

| Usuario | Contraseña | Rol |
|---|---|---|
| `admin@teamhub.local` | `TeamHub#Admin2026` | Administrador y líder de "Operaciones TI" |
| `ana.torres@teamhub.local`, `luis.perez@…`, `rosa.diaz@…` | `Demo#TeamHub2026` | Colaboradores |
| `carla.ruiz@teamhub.local` | `Demo#TeamHub2026` | Colaboradora + Responsable financiero |

En desarrollo los correos (invitaciones, restablecimientos, alertas) no se envían: quedan en el **buzón de desarrollo**, en `http://localhost:8080/api/v1/dev/mailbox`.

## 2. Con Docker (microservicios reales + PostgreSQL + RabbitMQ)

```bash
cp .env.example .env              # cambia los secretos
docker compose up -d --build
```
- Aplicación: http://localhost:8088 (Nginx sirve la SPA y hace de proxy de `/api` al gateway)
- RabbitMQ: http://localhost:15672 (`teamhub` / `teamhub`) · Correos (Mailpit): http://localhost:8025

## 3. Azure (producción)

`infra/azure/main.bicep` despliega Container Apps (7 microservicios + gateway + scheduler + web), PostgreSQL Flexible con alta disponibilidad zonal y una base de datos por servicio, Service Bus (tópico y una suscripción por servicio), Blob Storage ZRS con versionado y soft delete, Key Vault, Log Analytics y Application Insights.

```bash
az deployment group create -g rg-teamhub -f infra/azure/main.bicep \
  -p acrServer=<acr>.azurecr.io imageTag=<tag> publicUrl=https://teamhub.empresa.com.pe \
     pgAdminPassword=… internalToken=… appEncryptionKey=… urlSigningKey=…
```
El código detecta los adaptadores automáticamente: con `SERVICEBUS_CONNECTION_STRING` usa Service Bus y con `AZURE_STORAGE_CONNECTION_STRING` usa Blob Storage. Coloca **Front Door + WAF** delante del contenedor `web`.

---

## 4. Arquitectura

```
Navegador / PWA ──HTTPS──► web (Nginx: SPA + /api) ──► API Gateway :8080  (JWT RS256 vía JWKS, rate limit, cabeceras)
                                                         ├─ auth          :4001  auth_db      login, MFA, SSO OIDC/SAML/OAuth2, tokens
                                                         ├─ user          :4002  org_db       usuarios, equipos, roles, parámetros, auditoría central
                                                         ├─ productivity  :4003  prod_db      actividades, RRULE, ocurrencias, pendientes, tiempo
                                                         ├─ finance       :4004  fin_db       transacciones, categorías, presupuestos, importación
                                                         ├─ document      :4005  doc_db+Blob  boletas: URL firmada, hash, antivirus, duplicados
                                                         ├─ analytics     :4006  ana_db       proyecciones CQRS, KPIs, búsqueda, exportaciones
                                                         └─ notification  :4007  notif_db     in-app (SSE), correo, resumen diario
  scheduler :4008 ── jobs idempotentes (ocurrencias, recurrentes, recordatorios, vencidos, archivado, resumen)
  Eventos de dominio CloudEvents · patrón Outbox · consumo idempotente (inbox) en orden FIFO por servicio
  Bus: memoria (dev) | RabbitMQ (Docker) | Azure Service Bus (Azure)
```

- **Base de datos por servicio** (ADR-01). Ningún servicio lee tablas de otro; los datos entre contextos viajan por eventos.
- **Outbox transaccional** (ADR-02). Si el bus falla no se pierde ningún evento.
- **JWT de 15 minutos más refresh token rotativo** en una cookie `HttpOnly`/`SameSite=Strict`, con detección de reutilización (ADR-03).
- **Carga directa de boletas** mediante una URL firmada de 5 minutos, equivalente a una SAS de Azure (ADR-04).
- **CQRS**: los dashboards leen proyecciones precalculadas en `analytics` (ADR-05).
- **SSO multiproveedor** basado en estándares y configurable sin código (ADR-10).

## 5. SSO con Microsoft, Google y otros proveedores

1. Ingresa como administrador y ve a **Configuración › Proveedores SSO**.
2. Elige el proveedor. Copia la **URL de retorno** que muestra el sistema (`{PUBLIC_URL}/api/v1/auth/sso/{id}/callback`) y regístrala en el proveedor:
   - **Microsoft Entra ID**: Registros de aplicaciones › Nueva › Web › URI de redirección. Indica el Client ID, un secreto y el *tenant* (o `common`).
   - **Google**: Cloud Console › Credenciales › ID de cliente OAuth (Aplicación web) › URI de redirección autorizada.
   - **Okta, Auth0, Keycloak, Ping** (OIDC genérico): indica el *issuer*. La configuración se lee de `/.well-known/openid-configuration`.
   - **ADFS, Okta SAML, Entra SAML** (SAML 2.0): indica la URL de SSO y el certificado X.509. Entity ID del SP: `teamhub`.
   - **GitHub** (OAuth 2.0) y **Apple** (OIDC con form_post) también están soportados.
3. Pulsa **Probar conexión** y luego habilita el proveedor. El botón aparece en el inicio de sesión.
4. Opciones adicionales: dominios permitidos, aprovisionamiento automático con un rol por defecto y *SSO obligatorio* por dominio, que desactiva la contraseña local.

Los usuarios pueden vincular varias cuentas desde **Perfil › Seguridad**. El flujo completo (PKCE, `state`, `nonce`, vínculo con el navegador y validación de dominio) está probado en `tests/sso-oidc.mjs` con un proveedor simulado.

## 6. Pruebas

```bash
pnpm test                # unitarias: máquina de estados, RRULE, parsers, Argon2id, TOTP, firmas
pnpm smoke               # 38 pruebas E2E de API sobre todas las épicas (requiere pnpm dev)
pnpm test:sso            # 7 pruebas E2E del SSO OIDC con un IdP simulado
pnpm --dir frontend build        # verificación de tipos de TypeScript y compilación de producción
```
Estas pruebas se verificaron en dos modos: con PostgreSQL embebido (PGlite) y con un **PostgreSQL 16 real**. El pipeline `.github/workflows/ci.yml` las ejecuta en cada *pull request*.

## 7. Interfaz (sección 5 de la propuesta)

- **Shell**: menú lateral izquierdo (Inicio, Productividad, Finanzas, Configuración) que se puede contraer y es animado; barra superior con búsqueda global (`Ctrl+K`), notificaciones en tiempo real y menú de usuario.
- **Pestañas superiores** por módulo, con URL propia, subrayado animado y transición entre páginas.
- **Retroalimentación visual en cada interacción**: botones con ondulación y efecto de presión, hover con elevación, paneles laterales con animación de resorte, menús que se despliegan con escala y desvanecimiento, toasts con barra de tiempo y opción **Deshacer**, *skeletons* con brillo mientras carga, KPIs con conteo animado, campos inválidos que vibran, casillas con trazo animado, tarjetas del Kanban que se mueven con animación entre columnas, columnas que se resaltan en verde o rojo según la transición permitida, y campana que suena al llegar una notificación.
- Tema **claro, oscuro o del sistema**; opción para **reducir animaciones** (también respeta `prefers-reduced-motion`).
- **Responsive**: en móvil hay menú hamburguesa, barra inferior, botón flotante "+" y captura de boletas con la cámara; las tablas se convierten en tarjetas.
- **Accesibilidad (WCAG 2.1 AA)**: navegación completa por teclado, foco visible, ARIA en pestañas, diálogos y menús, `aria-live`, estados indicados con texto y no solo con color, y cada gráfico se puede ver como tabla.

![Móvil](docs/img/movil.jpg)

## 8. Estructura

```
packages/common/     núcleo compartido: BD (pg/PGlite), bus, outbox, HTTP/RFC 7807, RBAC, cliente con circuit breaker
services/<svc>/      un microservicio por carpeta (auth, user, productivity, finance, document, analytics, notification, scheduler, gateway)
frontend/            React 18 + TypeScript + Vite · TanStack Query · Framer Motion · ECharts · lucide
dev/                 lanzador todo-en-uno y datos de demostración
infra/               Bicep (Azure) e init de PostgreSQL · docker-compose.yml · Dockerfile(s)
tests/               unitarias, E2E de API y E2E de SSO
docs/                openapi.yaml (125 rutas, generado con `pnpm openapi`), TRAZABILIDAD.md, capturas
```

## 9. Decisiones de implementación respecto del documento

| Documento | Implementación | Motivo |
|---|---|---|
| NestJS | **Express 5** con arquitectura por capas (dominio en `logic.js`, rutas, adaptadores) | Menos código repetitivo y un solo stack JavaScript (ESM) sin compilación en el backend. |
| Fluent UI v9 | **Sistema de diseño propio** con los tokens de la sección 5.7 (colores, tipografía, radios y espaciado) | Control total de animaciones y del aspecto de los wireframes. |
| Exportar dashboard a PDF desde el servidor | **Impresión del navegador con hoja de estilos de impresión** (el dashboard se exporta limpio); las listas se exportan a Excel/CSV desde el servidor | Evita depender de un navegador headless en el servidor. |
| Tipo de cambio automático | Registro manual o por responsable financiero, con validación FIN-003 | La integración con SUNAT/BCRP queda para una fase posterior. |
| OCR, Gantt, Planner/Teams y app nativa | Fuera de alcance de R1 (según la propuesta) | Roadmap R2/R3. |

## 10. Seguridad

Argon2id (nativo de Node 24) · política de contraseñas de 12 o más caracteres, con verificación opcional en HIBP · bloqueo de 15 minutos tras 5 intentos · MFA TOTP con QR · cierre por inactividad con aviso previo · revocación de sesiones · CSRF mitigado (SameSite=Strict + cabecera) · rate limiting · Helmet y CSP · validación de tipo de archivo por firma mágica, verificación de hash y antivirus (hook EICAR/ClamAV) · secretos SSO cifrados con AES-256-GCM (o referencias `kv:` a Key Vault) · auditoría local y central de cambios, inicios de sesión, bloqueos y descargas · **las finanzas personales solo las ve su dueño (RN-13)**, ni siquiera el administrador.

Antes de producción: cambia todos los secretos de `.env`, activa `COOKIE_SECURE=true`, usa HTTPS y endpoints privados, y valida con Legal la retención de datos y el cumplimiento de la Ley N.° 29733.
