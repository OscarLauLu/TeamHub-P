// TeamHub en Azure (ADR-07): Container Apps + PostgreSQL Flexible + Service Bus + Blob Storage + Key Vault + Log Analytics.
// Despliegue: az deployment group create -g rg-teamhub -f infra/azure/main.bicep -p acrServer=<acr>.azurecr.io imageTag=<tag> pgAdminPassword=<secreto> ...
targetScope = 'resourceGroup'

@description('Prefijo de nombres')
param prefix string = 'teamhub'
param location string = resourceGroup().location
@description('Registro de contenedores (p. ej. miacr.azurecr.io)')
param acrServer string
param imageTag string = 'latest'
@secure()
param pgAdminPassword string
@secure()
param internalToken string
@secure()
param appEncryptionKey string
@secure()
param urlSigningKey string
@description('Dominio público del frontend, p. ej. https://teamhub.empresa.com.pe')
param publicUrl string
param bootstrapAdminEmail string = 'admin@empresa.com.pe'

var services = [
  { name: 'auth', port: 4001, db: 'auth_db', dbEnv: 'AUTH_DATABASE_URL' }
  { name: 'user', port: 4002, db: 'org_db', dbEnv: 'ORG_DATABASE_URL' }
  { name: 'productivity', port: 4003, db: 'productivity_db', dbEnv: 'PROD_DATABASE_URL' }
  { name: 'finance', port: 4004, db: 'finance_db', dbEnv: 'FIN_DATABASE_URL' }
  { name: 'document', port: 4005, db: 'document_db', dbEnv: 'DOC_DATABASE_URL' }
  { name: 'analytics', port: 4006, db: 'analytics_db', dbEnv: 'ANA_DATABASE_URL' }
  { name: 'notification', port: 4007, db: 'notification_db', dbEnv: 'NOTIF_DATABASE_URL' }
]

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: '${prefix}-logs'
  location: location
  properties: { sku: { name: 'PerGB2018' }, retentionInDays: 90 }
}

resource appi 'Microsoft.Insights/components@2020-02-02' = {
  name: '${prefix}-appi'
  location: location
  kind: 'web'
  properties: { Application_Type: 'web', WorkspaceResourceId: logs.id }
}

resource kv 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: '${prefix}-kv-${uniqueString(resourceGroup().id)}'
  location: location
  properties: { tenantId: subscription().tenantId, sku: { family: 'A', name: 'standard' }, enableRbacAuthorization: true, enableSoftDelete: true, enablePurgeProtection: true }
}

resource pg 'Microsoft.DBforPostgreSQL/flexibleServers@2023-06-01-preview' = {
  name: '${prefix}-pg-${uniqueString(resourceGroup().id)}'
  location: location
  sku: { name: 'Standard_D2ds_v5', tier: 'GeneralPurpose' }
  properties: {
    version: '16'
    administratorLogin: 'teamhubadmin'
    administratorLoginPassword: pgAdminPassword
    storage: { storageSizeGB: 128, autoGrow: 'Enabled' }
    backup: { backupRetentionDays: 35, geoRedundantBackup: 'Enabled' }
    highAvailability: { mode: 'ZoneRedundant' }
  }
}
resource pgDbs 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2023-06-01-preview' = [for s in services: {
  parent: pg
  name: s.db
  properties: { charset: 'UTF8', collation: 'en_US.utf8' }
}]
resource pgAzure 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2023-06-01-preview' = {
  parent: pg
  name: 'AllowAzureServices'
  properties: { startIpAddress: '0.0.0.0', endIpAddress: '0.0.0.0' } // Reemplazar por VNet + endpoint privado en producción
}

resource sb 'Microsoft.ServiceBus/namespaces@2022-10-01-preview' = {
  name: '${prefix}-sb-${uniqueString(resourceGroup().id)}'
  location: location
  sku: { name: 'Standard', tier: 'Standard' }
}
resource topic 'Microsoft.ServiceBus/namespaces/topics@2022-10-01-preview' = {
  parent: sb
  name: 'teamhub-events'
  properties: { defaultMessageTimeToLive: 'P7D', requiresDuplicateDetection: true, duplicateDetectionHistoryTimeWindow: 'PT10M' }
}
resource subs 'Microsoft.ServiceBus/namespaces/topics/subscriptions@2022-10-01-preview' = [for s in services: {
  parent: topic
  name: s.name
  properties: { maxDeliveryCount: 5, deadLetteringOnMessageExpiration: true, lockDuration: 'PT1M' }
}]
resource sbRule 'Microsoft.ServiceBus/namespaces/AuthorizationRules@2022-10-01-preview' = {
  parent: sb
  name: 'teamhub-app'
  properties: { rights: ['Listen', 'Send'] }
}

resource st 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: take('${prefix}st${uniqueString(resourceGroup().id)}', 24)
  location: location
  sku: { name: 'Standard_ZRS' }
  kind: 'StorageV2'
  properties: { minimumTlsVersion: 'TLS1_2', allowBlobPublicAccess: false, supportsHttpsTrafficOnly: true, encryption: { services: { blob: { enabled: true } }, keySource: 'Microsoft.Storage' } }
}
resource blobSvc 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: st
  name: 'default'
  properties: { deleteRetentionPolicy: { enabled: true, days: 30 }, isVersioningEnabled: true }
}
resource receipts 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobSvc
  name: 'receipts'
  properties: { publicAccess: 'None' }
}

resource env 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: '${prefix}-env'
  location: location
  properties: {
    appLogsConfiguration: { destination: 'log-analytics', logAnalyticsConfiguration: { customerId: logs.properties.customerId, sharedKey: logs.listKeys().primarySharedKey } }
    zoneRedundant: false
  }
}

var pgHost = pg.properties.fullyQualifiedDomainName
var sbConn = sbRule.listKeys().primaryConnectionString
var stConn = 'DefaultEndpointsProtocol=https;AccountName=${st.name};AccountKey=${st.listKeys().keys[0].value};EndpointSuffix=${environment().suffixes.storage}'
var secrets = [
  { name: 'internal-token', value: internalToken }
  { name: 'enc-key', value: appEncryptionKey }
  { name: 'url-key', value: urlSigningKey }
  { name: 'sb-conn', value: sbConn }
  { name: 'st-conn', value: stConn }
]
// Cadenas de conexión por servicio como secretos (la contraseña debe ser segura para URL o venir codificada).
var dbSecrets = [for s in services: { name: 'db-${s.name}', value: 'postgres://teamhubadmin:${pgAdminPassword}@${pgHost}:5432/${s.db}?sslmode=require' }]
var commonEnv = [
  { name: 'NODE_ENV', value: 'production' }
  { name: 'LOG_FORMAT', value: 'json' }
  { name: 'PUBLIC_URL', value: publicUrl }
  { name: 'COOKIE_SECURE', value: 'true' }
  { name: 'BOOTSTRAP_ADMIN_EMAIL', value: bootstrapAdminEmail }
  { name: 'INTERNAL_TOKEN', secretRef: 'internal-token' }
  { name: 'APP_ENCRYPTION_KEY', secretRef: 'enc-key' }
  { name: 'URL_SIGNING_KEY', secretRef: 'url-key' }
  { name: 'SERVICEBUS_CONNECTION_STRING', secretRef: 'sb-conn' }
  { name: 'AZURE_STORAGE_CONNECTION_STRING', secretRef: 'st-conn' }
  { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: appi.properties.ConnectionString }
  { name: 'AUTH_SERVICE_URL', value: 'http://${prefix}-auth' }
  { name: 'USER_SERVICE_URL', value: 'http://${prefix}-user' }
  { name: 'PRODUCTIVITY_SERVICE_URL', value: 'http://${prefix}-productivity' }
  { name: 'FINANCE_SERVICE_URL', value: 'http://${prefix}-finance' }
  { name: 'DOCUMENT_SERVICE_URL', value: 'http://${prefix}-document' }
  { name: 'ANALYTICS_SERVICE_URL', value: 'http://${prefix}-analytics' }
  { name: 'NOTIFICATION_SERVICE_URL', value: 'http://${prefix}-notification' }
]

// Microservicios internos (ingreso solo dentro del entorno), 2–6 réplicas con escalado por HTTP.
resource apps 'Microsoft.App/containerApps@2024-03-01' = [for s in services: {
  name: '${prefix}-${s.name}'
  location: location
  properties: {
    managedEnvironmentId: env.id
    configuration: { ingress: { external: false, targetPort: s.port, transport: 'http' }, secrets: concat(secrets, dbSecrets) }
    template: {
      containers: [{
        name: s.name
        image: '${acrServer}/teamhub-backend:${imageTag}'
        resources: { cpu: json('0.5'), memory: '1Gi' }
        env: concat(commonEnv, [
          { name: 'SERVICE', value: s.name }
          { name: 'PORT', value: string(s.port) }
          { name: s.dbEnv, secretRef: 'db-${s.name}' }
        ])
        probes: [{ type: 'Liveness', httpGet: { path: '/health', port: s.port }, periodSeconds: 20 }]
      }]
      scale: { minReplicas: 2, maxReplicas: 6, rules: [{ name: 'http', http: { metadata: { concurrentRequests: '50' } } }] }
    }
  }
  dependsOn: [pgDbs, subs, receipts]
}]

resource scheduler 'Microsoft.App/containerApps@2024-03-01' = {
  name: '${prefix}-scheduler'
  location: location
  properties: {
    managedEnvironmentId: env.id
    configuration: { secrets: secrets }
    template: {
      containers: [{ name: 'scheduler', image: '${acrServer}/teamhub-backend:${imageTag}', resources: { cpu: json('0.25'), memory: '0.5Gi' }, env: concat(commonEnv, [{ name: 'SERVICE', value: 'scheduler' }, { name: 'PORT', value: '4008' }]) }]
      scale: { minReplicas: 1, maxReplicas: 1 } // jobs idempotentes; una sola réplica
    }
  }
}

resource gateway 'Microsoft.App/containerApps@2024-03-01' = {
  name: '${prefix}-gateway'
  location: location
  properties: {
    managedEnvironmentId: env.id
    configuration: { ingress: { external: false, targetPort: 8080 }, secrets: secrets }
    template: {
      containers: [{ name: 'gateway', image: '${acrServer}/teamhub-backend:${imageTag}', resources: { cpu: json('0.5'), memory: '1Gi' }, env: concat(commonEnv, [{ name: 'SERVICE', value: 'gateway' }, { name: 'PORT', value: '8080' }]) }]
      scale: { minReplicas: 2, maxReplicas: 6 }
    }
  }
}

// Frontend (Nginx) con ingreso público; colocar Azure Front Door + WAF delante (sección 3.7).
resource web 'Microsoft.App/containerApps@2024-03-01' = {
  name: '${prefix}-web'
  location: location
  properties: {
    managedEnvironmentId: env.id
    configuration: { ingress: { external: true, targetPort: 80, allowInsecure: false } }
    template: {
      containers: [{ name: 'web', image: '${acrServer}/teamhub-web:${imageTag}', resources: { cpu: json('0.25'), memory: '0.5Gi' } }]
      scale: { minReplicas: 2, maxReplicas: 4 }
    }
  }
}

output webUrl string = 'https://${web.properties.configuration.ingress.fqdn}'
output keyVault string = kv.name
