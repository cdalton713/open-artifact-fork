// An Open Artifacts site on Azure Container Apps: one host, its catalog in Azure Database for PostgreSQL and its artifacts
// in Azure Blob Storage, both reached with a managed identity. docs/hosting-azure.md goes through it step by step, and
// deploy/azure/README.md says what it creates. It uses catalog-user.bicep beside it.
//
//   az deployment group create --resource-group <group> --template-file deploy/azure/open-artifacts-host.bicep \
//     --parameters registry=<registry> image=open-artifacts-host:<tag> appHost=<name> contentHost='{id}.<domain>' ...

targetScope = 'resourceGroup'

@description('What the resources are called after: lower-case letters, digits and single dashes, from a letter to a letter or digit.')
@minLength(4)
@maxLength(24)
param name string = 'open-artifacts'

param location string = resourceGroup().location

@description('The Azure Container Registry in this resource group that has the image.')
param registry string

@description('The image in that registry, with its tag.')
param image string

@description('The app\'s host name, such as artifacts.example.com.')
param appHost string

@description('The artifacts\' host names: {id} first, on another registrable domain than the app, such as {id}.example.net.')
param contentHost string

@description('OA_SIGNING_KEYS: secrets of at least 32 characters, comma-separated. Keep them: a restored site needs the same.')
@secure()
@minLength(32)
param signingKeys string

@description('OA_OWNER_KEY: the owner\'s sign-in secret, at least 24 characters.')
@secure()
@minLength(24)
param ownerKey string

@description('OA_AUTH: the sign-in methods as a JSON array, which may hold client secrets. Empty: the owner key only.')
@secure()
param auth string = ''

@description('More settings of the host that are no secrets: [{ name: \'OA_OWNERS\', value: \'ada@example.com\' }].')
param settings array = []

@description('The token of a Cloudflare Tunnel that leads to http://localhost:4900. The app then has no ingress of its own.')
@secure()
param tunnelToken string = ''

@description('Without a tunnel: the addresses (CIDR) of the reverse proxy in front, the only ones the app\'s ingress lets in.')
param proxyAddresses array = []

@description('The cloudflared image. Pin a version you have looked at.')
param tunnelImage string = 'docker.io/cloudflare/cloudflared:latest'

@description('Processors of the host, in steps of 0.25: 4 at most, 3.75 with a tunnel, whose container takes 0.25.')
param cpu string = '1'
@description('Memory of the host: twice its processors, in Gi.')
param memory string = '2Gi'

@description('How much of the container\'s disk copies of artifacts in use may take, in MB. The disk has 1 GiB with 0.25 processors, 2 with 0.5, 4 with 1, and 8 with more.')
param cacheMb int = 1024

@description('Another database server to use than the one made here: a restored one, <name>.postgres.database.azure.com.')
param databaseHost string = ''

param postgresVersion string = '17'
param postgresSku object = { name: 'Standard_B1ms', tier: 'Burstable' }
@description('Point-in-time restore needs a standard account.')
@allowed(['Standard_LRS', 'Standard_ZRS', 'Standard_GRS', 'Standard_GZRS', 'Standard_RAGRS', 'Standard_RAGZRS'])
param storageSku string = 'Standard_LRS'

@description('How many days back the database and the artifacts can be restored.')
@minValue(7)
@maxValue(35)
param backupDays int = 14

var tunnel = !empty(tunnelToken)
var database = 'open_artifacts'
var container = 'artifacts'
// With no proxy named, nobody gets in: the host believes what a proxy says about the name that was asked for.
var letIn = [for (address, i) in (empty(proxyAddresses) ? ['255.255.255.255/32'] : proxyAddresses): {
  name: 'proxy-${i}'
  action: 'Allow'
  ipAddressRange: address
}]
var unique = uniqueString(resourceGroup().id, name)
// Azure's own roles, the same in every tenant.
var blobContributor = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'ba92f5b4-2d11-453d-a403-e96b0029c9fe')
var acrPull = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '7f951dda-4ed3-4680-a7ca-43fe172d538d')

// ---- who the host is ------------------------------------------------------------------------------------------------

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2024-11-30' = {
  name: name
  location: location
}

resource acr 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: registry
}

resource pull 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: acr
  name: guid(acr.id, identity.id, acrPull)
  properties: {
    roleDefinitionId: acrPull
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

// ---- the artifacts --------------------------------------------------------------------------------------------------

resource storage 'Microsoft.Storage/storageAccounts@2026-09-01' = {
  name: 'oa${unique}'
  location: location
  kind: 'StorageV2'
  sku: { name: storageSku }
  properties: {
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
    allowBlobPublicAccess: false
    // The managed identity only: there is no key to leak.
    allowSharedKeyAccess: false
  }
}

// What a point-in-time restore of the blobs needs. Deleted data has to stay a day longer than the days it covers.
resource blobs 'Microsoft.Storage/storageAccounts/blobServices@2026-09-01' = {
  parent: storage
  name: 'default'
  properties: {
    deleteRetentionPolicy: { enabled: true, days: backupDays + 1 }
    containerDeleteRetentionPolicy: { enabled: true, days: backupDays + 1 }
    isVersioningEnabled: true
    changeFeed: { enabled: true }
    restorePolicy: { enabled: true, days: backupDays }
  }
}

resource artifacts 'Microsoft.Storage/storageAccounts/blobServices/containers@2026-09-01' = {
  parent: blobs
  name: container
}

// Every save leaves a version of what it replaced, and a deleted artifact one of each file: they go in the end. The age
// counts from when a version was written, so one that was replaced today may go at once; it is then still a deleted one,
// kept for the days above.
resource cleanup 'Microsoft.Storage/storageAccounts/managementPolicies@2026-09-01' = {
  parent: storage
  name: 'default'
  dependsOn: [blobs]
  properties: {
    policy: {
      rules: [
        {
          name: 'old-versions'
          enabled: true
          type: 'Lifecycle'
          definition: {
            filters: { blobTypes: ['blockBlob'] }
            actions: { version: { delete: { daysAfterCreationGreaterThan: backupDays + 1 } } }
          }
        }
      ]
    }
  }
}

resource mayWrite 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: artifacts
  name: guid(artifacts.id, identity.id, blobContributor)
  properties: {
    roleDefinitionId: blobContributor
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

// ---- the catalog ----------------------------------------------------------------------------------------------------

resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2026-10-01' = {
  name: '${name}-${unique}'
  location: location
  sku: postgresSku
  properties: {
    version: postgresVersion
    storage: { storageSizeGB: 32, autoGrow: 'Enabled' }
    backup: { backupRetentionDays: backupDays, geoRedundantBackup: 'Disabled' }
    highAvailability: { mode: 'Disabled' }
    authConfig: { activeDirectoryAuth: 'Enabled', passwordAuth: 'Disabled', tenantId: tenant().tenantId }
  }
}

// The server takes one change at a time: each of these waits for the one before.
resource fromAzure 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2026-10-01' = {
  parent: postgres
  // Any address inside Azure, other customers' too: what keeps them out is that only the identity can sign in.
  name: 'azure'
  properties: { startIpAddress: '0.0.0.0', endIpAddress: '0.0.0.0' }
}

resource catalog 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2026-10-01' = {
  parent: postgres
  name: database
  dependsOn: [fromAzure]
  properties: { charset: 'UTF8', collation: 'en_US.utf8' }
}

module catalogUser 'catalog-user.bicep' = {
  name: '${name}-catalog-user'
  dependsOn: [catalog]
  params: { server: postgres.name, principalId: identity.properties.principalId, principalName: identity.name }
}

// ---- the host -------------------------------------------------------------------------------------------------------

resource logs 'Microsoft.OperationalInsights/workspaces@2026-03-01' = {
  name: name
  location: location
  properties: { sku: { name: 'PerGB2018' }, retentionInDays: 30 }
}

resource space 'Microsoft.App/managedEnvironments@2026-07-01' = {
  name: name
  location: location
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: { customerId: logs.properties.customerId, sharedKey: logs.listKeys().primarySharedKey }
    }
    workloadProfiles: [{ name: 'Consumption', workloadProfileType: 'Consumption' }]
  }
}

resource app 'Microsoft.App/containerApps@2026-07-01' = {
  name: name
  location: location
  // It does not start before it may read its image, its catalog and its artifacts.
  dependsOn: [pull, mayWrite, catalogUser]
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${identity.id}': {} } }
  properties: {
    environmentId: space.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: tunnel ? null : {
        external: true
        targetPort: 4900
        transport: 'auto'
        allowInsecure: false
        ipSecurityRestrictions: letIn
      }
      registries: [{ server: acr.properties.loginServer, identity: identity.id }]
      secrets: concat([
        { name: 'signing-keys', value: signingKeys }
        { name: 'owner-key', value: ownerKey }
      ], empty(auth) ? [] : [{ name: 'auth', value: auth }], tunnel ? [{ name: 'tunnel-token', value: tunnelToken }] : [])
    }
    template: {
      // A host that is told to stop saves what is not saved yet, and only then lets the next one take over.
      terminationGracePeriodSeconds: 120
      // One host is active at a time. A second replica would wait for the first to end, and serve nobody.
      scale: { minReplicas: 1, maxReplicas: 1 }
      volumes: [{ name: 'data', storageType: 'EmptyDir' }]
      containers: concat([
        {
          name: 'host'
          image: '${acr.properties.loginServer}/${image}'
          resources: { cpu: json(cpu), memory: memory }
          volumeMounts: [{ volumeName: 'data', mountPath: '/data' }]
          env: concat([
            { name: 'OA_APP_ORIGIN', value: 'https://${appHost}' }
            { name: 'OA_CONTENT_ORIGIN', value: 'https://${contentHost}' }
            { name: 'OA_SIGNING_KEYS', secretRef: 'signing-keys' }
            { name: 'OA_OWNER_KEY', secretRef: 'owner-key' }
            { name: 'OA_DATABASE_URL', value: 'postgres://${uriComponent(identity.name)}@${empty(databaseHost) ? postgres.properties.fullyQualifiedDomainName : databaseHost}:5432/${database}' }
            { name: 'OA_DATABASE_AUTH', value: 'azure' }
            { name: 'OA_ARTIFACTS_URL', value: '${storage.properties.primaryEndpoints.blob}${container}' }
            { name: 'OA_ARTIFACTS_CACHE_MB', value: string(cacheMb) }
            // Which identity to be: a container app may have several.
            { name: 'AZURE_CLIENT_ID', value: identity.properties.clientId }
          ], empty(auth) ? [] : [{ name: 'OA_AUTH', secretRef: 'auth' }], tunnel ? [] : [{ name: 'OA_TRUST_PROXY', value: '1' }], settings)
          probes: [
            { type: 'Startup', tcpSocket: { port: 4900 }, initialDelaySeconds: 1, periodSeconds: 5, failureThreshold: 10 }
            // Healthy while it waits for the old host to end, too: that is what makes Azure end the old one.
            { type: 'Readiness', httpGet: { path: '/__open-artifacts/health', port: 4900 }, periodSeconds: 5, timeoutSeconds: 5, failureThreshold: 3 }
            // Not the health check: a host whose database is away for a moment must not be restarted for it.
            { type: 'Liveness', tcpSocket: { port: 4900 }, periodSeconds: 30, failureThreshold: 3 }
          ]
        }
      ], tunnel ? [
        {
          name: 'tunnel'
          image: tunnelImage
          args: ['tunnel', '--no-autoupdate', '--metrics', '0.0.0.0:2000', 'run']
          env: [{ name: 'TUNNEL_TOKEN', secretRef: 'tunnel-token' }]
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          probes: [
            // A new revision whose tunnel does not connect must not replace one whose tunnel does.
            { type: 'Readiness', httpGet: { path: '/ready', port: 2000 }, periodSeconds: 5, failureThreshold: 3 }
            { type: 'Liveness', httpGet: { path: '/ready', port: 2000 }, periodSeconds: 10, failureThreshold: 6 }
          ]
        }
      ] : [])
    }
  }
}

output appOrigin string = 'https://${appHost}'
@description('Where a reverse proxy sends requests, with this name as the Host and the one asked for in X-Forwarded-Host.')
output proxyTarget string = app.properties.configuration.?ingress.?fqdn ?? ''
output storageAccount string = storage.name
output databaseServer string = postgres.properties.fullyQualifiedDomainName
