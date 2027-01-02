// Makes the host's identity the administrator of its database server. A module of open-artifacts-host.bicep: this resource
// is named after the identity's principal, which is not known when the deployment starts, and only a module can be told it
// later.

param server string
param principalId string
param principalName string

resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2026-10-01' existing = {
  name: server
}

resource user 'Microsoft.DBforPostgreSQL/flexibleServers/administrators@2026-10-01' = {
  parent: postgres
  name: principalId
  properties: { principalName: principalName, principalType: 'ServicePrincipal', tenantId: tenant().tenantId }
}
